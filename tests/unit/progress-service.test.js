const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "../..");
const { createMediaLibraryDomain } = require(path.join(REPO_ROOT, "媒体库/视图/领域/view.js"));
const { createProgressCommandService } = require(path.join(REPO_ROOT, "媒体库/视图/进度/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");

describe("ProgressCommandService Unit Tests (Phase 3.2.2)", () => {
  it("serializes concurrent incremental steps across all 5 media formats without lost updates", async () => {
    const domain = createMediaLibraryDomain();
    const prog = createProgressCommandService();
    const cases = [
      { format: "book", type: "book", field: "current_page", totalField: "page_count", start: 10, total: 300, step: 1, expected: 12 },
      { format: "series", type: "tv", field: "current_episode", totalField: "episode_count", start: 2, total: 12, step: 1, expected: 4 },
      { format: "movie", type: "movie", field: "current_minutes", totalField: "runtime_minutes", start: 20, total: 120, step: 10, expected: 40 },
      { format: "game", type: "game", field: "progress_percent", totalField: null, start: 35, total: 100, step: 5, expected: 45 },
      { format: "music", type: "music", field: "progress_percent", totalField: null, start: 50, total: 100, step: 5, expected: 60 }
    ];

    for (const c of cases) {
      const env = createMockObsidian({ processDelayMs: 6 });
      const fmInit = {
        note_type: "media", media_type: c.type, media_format: c.format, status: "进行中",
        experience_index: 1, started_at: "2026-01-01", [c.field]: c.start
      };
      if (c.totalField) fmInit[c.totalField] = c.total;
      const f = env.seedFile(`媒体库/作品/${c.format}.md`, fmInit);

      const [r1, r2] = await Promise.all([
        prog.stepProgress({ app: env.app, domain, workFile: f, delta: c.step, expectedExperienceIndex: 1, expectedFormat: c.format, expectedStatus: "进行中" }),
        prog.stepProgress({ app: env.app, domain, workFile: f, delta: c.step, expectedExperienceIndex: 1, expectedFormat: c.format, expectedStatus: "进行中" })
      ]);
      assert.equal(env.getFrontmatter(f.path)[c.field], c.expected, c.format);
      assert.equal(r1.saved.current, c.start + c.step);
      assert.equal(r2.saved.current, c.expected);
    }
  });

  it("distinguishes absolute edits, enforces requireBaseMatch conflict, revalidates live total, and preserves existing started_at", async () => {
    const domain = createMediaLibraryDomain();
    const prog = createProgressCommandService();
    const env = createMockObsidian();
    const f = env.seedFile("媒体库/作品/绝对值剧.md", {
      note_type: "media", media_type: "tv", media_format: "series", status: "进行中",
      experience_index: 1, current_episode: 5, episode_count: 24, started_at: "2025-10-10"
    });

    // Stale base conflict when requireBaseMatch is enabled
    await assert.rejects(
      prog.setProgress({
        app: env.app, domain, workFile: f, targetCurrent: 8,
        expectedBaseProgress: 2, requireBaseMatch: true,
        expectedExperienceIndex: 1, expectedFormat: "series", expectedStatus: "进行中"
      }),
      err => err.code === "STALE_PROGRESS_CONFLICT" && err.actualProgress === 5
    );

    // Valid absolute edit against updated live total (24) preserves existing started_at
    const res = await prog.setProgress({
      app: env.app, domain, workFile: f, targetCurrent: 18,
      expectedExperienceIndex: 1, expectedFormat: "series", expectedStatus: "进行中",
      fillMissingStartDate: true, today: "2026-11-30"
    });
    assert.equal(res.saved.current, 18);
    assert.equal(res.saved.total, 24);
    assert.equal(env.getFrontmatter(f.path).started_at, "2025-10-10", "must preserve existing started_at");
  });

  it("rejects stale experience_index, changed format, paused/abandoned status, and stale active modifying completed", async () => {
    const domain = createMediaLibraryDomain();
    const prog = createProgressCommandService();
    const env = createMockObsidian();
    const f = env.seedFile("媒体库/作品/守卫测试.md", {
      note_type: "media", media_type: "documentary", media_format: "series", status: "暂停",
      experience_index: 2, current_episode: 4, episode_count: 10
    });

    await assert.rejects(
      prog.stepProgress({ app: env.app, domain, workFile: f, delta: 1, expectedExperienceIndex: 1, expectedFormat: "series", expectedStatus: "进行中" }),
      err => err.code === "STALE_EXPERIENCE_INDEX"
    );
    await assert.rejects(
      prog.stepProgress({ app: env.app, domain, workFile: f, delta: 1, expectedExperienceIndex: 2, expectedFormat: "movie", expectedStatus: "进行中" }),
      err => err.code === "MEDIA_FORMAT_MISMATCH"
    );
    await assert.rejects(
      prog.stepProgress({ app: env.app, domain, workFile: f, delta: 1, expectedExperienceIndex: 2, expectedFormat: "series", expectedStatus: "进行中" }),
      err => err.code === "STATUS_CONFLICT"
    );

    // Stale active control cannot step/reopen a work completed elsewhere
    env.setFrontmatterDirect(f.path, { status: "已完成", current_episode: 10, finished_at: "2026-11-29" });
    await assert.rejects(
      prog.stepProgress({ app: env.app, domain, workFile: f, delta: -1, expectedExperienceIndex: 2, expectedFormat: "series", expectedStatus: "进行中", allowReopenFromCompleted: true }),
      err => err.code === "STATUS_CONFLICT"
    );

    // Intentional reopen from a control that KNOWS status is 已完成 succeeds
    const reopened = await prog.stepProgress({
      app: env.app, domain, workFile: f, delta: -1,
      expectedExperienceIndex: 2, expectedFormat: "series", expectedStatus: "已完成", allowReopenFromCompleted: true
    });
    assert.equal(reopened.reopened, true);
    assert.equal(reopened.saved.current, 9);
    assert.equal(env.getFrontmatter(f.path).status, "进行中");
    assert.equal(env.getFrontmatter(f.path).finished_at, null);
  });

  it("conditionalRollback preserves newer concurrent edits instead of blindly restoring stale values", async () => {
    const domain = createMediaLibraryDomain();
    const prog = createProgressCommandService();
    const env = createMockObsidian();
    const f = env.seedFile("媒体库/作品/回滚测试.md", {
      note_type: "media", media_type: "tv", media_format: "series", status: "已完成",
      experience_index: 1, current_episode: 12, episode_count: 12, finished_at: "2026-11-20"
    });

    const tx = await prog.stepProgress({
      app: env.app, domain, workFile: f, delta: -1,
      expectedExperienceIndex: 1, expectedFormat: "series", expectedStatus: "已完成", allowReopenFromCompleted: true
    });
    assert.equal(env.getFrontmatter(f.path).current_episode, 11);

    // Another pane updates current_episode to 8 concurrently before rollback runs
    env.setFrontmatterDirect(f.path, { current_episode: 8 });
    const rb = await prog.conditionalRollback(env.app, domain, f, tx.beforeSnapshot, tx.afterSnapshot);
    assert.ok(rb.conflicts.includes("current_episode"), "must detect concurrent edit on current_episode");
    assert.equal(env.getFrontmatter(f.path).current_episode, 8, "must preserve concurrent edit 8");
  });
});

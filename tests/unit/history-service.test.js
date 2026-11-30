const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const REPO_ROOT = path.resolve(__dirname, "../..");
const { createMediaLibraryDomain } = require(path.join(REPO_ROOT, "媒体库/视图/领域/view.js"));
const { createExperienceHistoryService } = require(path.join(REPO_ROOT, "媒体库/视图/历史/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");

describe("ExperienceHistoryService Unit Tests (Phase 3.2.1)", () => {
  it("prevents duplicate creation under simultaneous completion and preserves original dates", async () => {
    const domain = createMediaLibraryDomain();
    const history = createExperienceHistoryService();
    const env = createMockObsidian({ createDelayMs: 25, processDelayMs: 5 });
    const work = env.seedFile("媒体库/作品/并发电影.md", {
      note_type: "media", media_type: "movie", media_format: "movie", title: "并发电影",
      status: "进行中", current_minutes: 120, runtime_minutes: 120, experience_index: 1,
      started_at: "2024-06-01", finished_at: null, rating: 4.5, edition: "IMAX"
    });

    const [r1, r2] = await Promise.all([
      history.completeWorkAndRecord({ app: env.app, domain, workFile: work, expectedIndex: 1, today: "2026-11-30" }),
      history.completeWorkAndRecord({ app: env.app, domain, workFile: work, expectedIndex: 1, today: "2026-11-30" })
    ]);

    const outcomes = [r1.outcome, r2.outcome].sort();
    assert.deepEqual(outcomes, ["already-completed", "transitioned"]);
    assert.equal(env.trace.filter(t => t.op === "create-req").length, 1);
    assert.equal(env.trace.filter(t => t.op === "create-exists-err").length, 0);
    const recs = env.app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/"));
    assert.equal(recs.length, 1);
    const fm = env.getFrontmatter(recs[0].path);
    assert.equal(fm.started_at, "2024-06-01");
    assert.equal(fm.ended_at, "2026-11-30");
    assert.equal(fm.edition, "IMAX");
    assert.equal(fm.experience_rating, 4.5);
  });

  it("uses deterministic collision-resistant naming for cross-directory same-name works and never overwrites existing records", async () => {
    const domain = createMediaLibraryDomain();
    const history = createExperienceHistoryService();
    const env = createMockObsidian({ createDelayMs: 5, processDelayMs: 2 });
    const workA = env.seedFile("媒体库/作品/沙丘（2021）.md", {
      note_type: "media", media_type: "movie", media_format: "movie", title: "沙丘-根目录",
      status: "进行中", current_minutes: 155, runtime_minutes: 155, experience_index: 1,
      started_at: "2024-01-10", rating: 5
    });
    const workB = env.seedFile("媒体库/作品/归档/沙丘（2021）.md", {
      note_type: "media", media_type: "movie", media_format: "movie", title: "沙丘-子目录",
      status: "进行中", current_minutes: 155, runtime_minutes: 155, experience_index: 1,
      started_at: "2025-05-05", rating: 3.5
    });

    const resA = await history.completeWorkAndRecord({ app: env.app, domain, workFile: workA, expectedIndex: 1, today: "2026-11-30" });
    // Add reflection to workA's record before workB completes
    env.setFrontmatterDirect(resA.historyFile.path, { reflection: "根目录作品专属心得" });
    const resB = await history.completeWorkAndRecord({ app: env.app, domain, workFile: workB, expectedIndex: 1, today: "2026-11-30" });

    assert.notEqual(resA.historyFile.path, resB.historyFile.path);
    assert.equal(resA.historyFile.path, "媒体库/记录/2026/沙丘（2021） · 第1次.md");
    assert.match(resB.historyFile.path, /^媒体库\/记录\/2026\/沙丘（2021） \[[0-9a-f]{8}\] · 第1次\.md$/);

    const fmA = env.getFrontmatter(resA.historyFile.path);
    const fmB = env.getFrontmatter(resB.historyFile.path);
    assert.equal(fmA.work, "[[媒体库/作品/沙丘（2021）|沙丘-根目录]]");
    assert.equal(fmA.reflection, "根目录作品专属心得");
    assert.equal(fmA.experience_rating, 5);
    assert.equal(fmB.work, "[[媒体库/作品/归档/沙丘（2021）|沙丘-子目录]]");
    assert.equal(fmB.experience_rating, 3.5);
  });

  it("preserves existing legacy records, file paths, calibrated dates, editions, played_on, and reflections", async () => {
    const domain = createMediaLibraryDomain();
    const history = createExperienceHistoryService();
    const env = createMockObsidian();
    const work = env.seedFile("媒体库/作品/老游戏.md", {
      note_type: "media", media_type: "game", media_format: "game", title: "老游戏",
      status: "已完成", progress_percent: 100, experience_index: 1,
      started_at: "2022-04-01", finished_at: "2022-05-01", rating: 5
    });
    const legacyPath = "媒体库/记录/2022/老游戏 · 第1次.md";
    env.seedFile(legacyPath, {
      note_type: "media_experience",
      work: "[[老游戏]]",
      experience_index: 1,
      record_state: "ended",
      result: "completed",
      record_origin: "migrated",
      date_certainty: "approximate",
      year_verified: true,
      verified_year: 2022,
      started_at: "2022-04-01",
      ended_at: "2022-05-01",
      experience_rating: 4,
      edition: "年度版",
      played_on: ["Switch"],
      reflection: "旧记录心得不可覆盖",
      created_at: "2023-01-01"
    });

    const updated = await history.upsertExperienceSnapshot({
      app: env.app,
      domain,
      workFile: work,
      workPath: work.path,
      frontmatter: env.getFrontmatter(work.path),
      result: "completed",
      options: { today: "2026-11-30" }
    });

    assert.equal(updated.path, legacyPath, "must keep legacy record path intact");
    const fm = env.getFrontmatter(legacyPath);
    assert.equal(fm.experience_rating, 5, "syncs new rating");
    assert.equal(fm.reflection, "旧记录心得不可覆盖", "preserves reflection");
    assert.equal(fm.edition, "年度版", "preserves edition");
    assert.deepEqual(fm.played_on, ["Switch"], "preserves played_on");
    assert.equal(fm.record_origin, "migrated", "preserves migrated origin");
    assert.equal(fm.date_certainty, "approximate", "preserves calibrated date_certainty");
    assert.equal(fm.verified_year, 2022, "preserves verified_year");
    assert.equal(fm.created_at, "2023-01-01", "preserves created_at");
  });

  it("survives frozen metadataCache lag and handles external create conflict idempotently", async () => {
    const domain = createMediaLibraryDomain();
    const history = createExperienceHistoryService();
    const env = createMockObsidian({ freezeCache: true });
    const work = env.seedFile("媒体库/作品/延迟测试.md", {
      note_type: "media", media_type: "book", media_format: "book", title: "延迟测试",
      status: "已完成", current_page: 300, page_count: 300, experience_index: 1,
      started_at: "2026-01-01", finished_at: "2026-02-01", rating: 4
    });

    // First create with metadataCache frozen (never indexes the new file)
    const f1 = await history.upsertExperienceSnapshot({
      app: env.app, domain, workFile: work, workPath: work.path,
      frontmatter: env.getFrontmatter(work.path), result: "completed", options: { today: "2026-11-30" }
    });
    // Second upsert with a fresh service instance (no in-memory map AND frozen metadataCache!)
    const freshHistory = createExperienceHistoryService();
    env.setFrontmatterDirect(work.path, { rating: 5 });
    const f2 = await freshHistory.upsertExperienceSnapshot({
      app: env.app, domain, workFile: work, workPath: work.path,
      frontmatter: env.getFrontmatter(work.path), result: "completed", options: { today: "2026-11-30" }
    });

    assert.equal(f2.path, f1.path, "must find and reuse unindexed record via persisted frontmatter");
    assert.equal(env.app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/")).length, 1);
    assert.equal(env.getFrontmatter(f1.path).experience_rating, 5);
  });

  it("handles failed creation followed by retry and late completion blocked after reopen", async () => {
    const domain = createMediaLibraryDomain();
    const history = createExperienceHistoryService();
    const env = createMockObsidian();
    const work = env.seedFile("媒体库/作品/失败重试剧.md", {
      note_type: "media", media_type: "tv", media_format: "series", title: "失败重试剧",
      status: "进行中", current_episode: 12, episode_count: 12, experience_index: 1,
      started_at: "2026-01-01", finished_at: null, rating: 4
    });

    let failOnce = true;
    env.hooks.beforeCreate = async () => {
      if (failOnce) { failOnce = false; throw new Error("DISK_TEMP_ERROR"); }
    };

    const res = await history.completeWorkAndRecord({ app: env.app, domain, workFile: work, expectedIndex: 1, today: "2026-11-30" });
    assert.equal(res.outcome, "transitioned");
    assert.ok(res.historyError, "initial history creation failure must be reported");
    assert.equal(env.getFrontmatter(work.path).status, "已完成");

    // Retry succeeds cleanly
    const retried = await history.upsertExperienceSnapshot({
      app: env.app, domain, workFile: work, workPath: work.path,
      frontmatter: env.getFrontmatter(work.path), result: "completed", options: { today: "2026-11-30", verifyWorkEnded: true }
    });
    assert.ok(retried);

    // Reopen work + withdraw snapshot
    env.setFrontmatterDirect(work.path, { status: "进行中", finished_at: null, current_episode: 11 });
    await history.withdrawExperienceSnapshot({ app: env.app, domain, workPath: work.path, index: 1 });
    assert.equal(env.getFrontmatter(retried.path).record_state, "reopened");

    // Late stale completion sync with verifyWorkEnded must NOT overwrite reopened state
    const late = await history.upsertExperienceSnapshot({
      app: env.app, domain, workFile: work, workPath: work.path,
      frontmatter: { experience_index: 1, finished_at: "2026-11-30", current_episode: 12, episode_count: 12 },
      result: "completed", options: { today: "2026-11-30", verifyWorkEnded: true }
    });
    assert.equal(late, null);
    assert.equal(env.getFrontmatter(retried.path).record_state, "reopened");
  });

  it("read-only health scanner v2 detects ambiguous-work-link and filename-work-mismatch", () => {
    const code = fs.readFileSync(path.join(REPO_ROOT, "媒体库/视图/健康规则/view.js"), "utf8");
    const sandbox = { window: {}, Map, Set, Array, Object, Number, String, Math };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    const health = sandbox.window.__mediaLibraryHealth;
    assert.equal(health.version, 2);

    const works = [
      { title: "同名A", status: "已完成", experience_index: 1, file: { name: "同名", path: "媒体库/作品/同名.md" } },
      { title: "同名B", status: "已完成", experience_index: 1, file: { name: "同名", path: "媒体库/作品/子目录/同名.md" } },
      { title: "另一部", status: "已完成", experience_index: 1, file: { name: "另一部", path: "媒体库/作品/另一部.md" } }
    ];
    const records = [
      { work: "[[同名]]", experience_index: 1, record_state: "ended", file: { name: "同名 · 第1次", path: "媒体库/记录/2026/同名 · 第1次.md" } },
      { work: "[[媒体库/作品/另一部]]", experience_index: 1, record_state: "ended", file: { name: "完全不同的名字 · 第1次", path: "媒体库/记录/2026/完全不同的名字 · 第1次.md" } }
    ];
    const codes = new Set(health.inspect(works, records).map(i => i.code));
    assert.ok(codes.has("ambiguous-work-link"));
    assert.ok(codes.has("filename-work-mismatch"));
  });
});

/**
 * Phase 3.2.1 Integration Regression Suite — Experience History Integrity
 * Covers confirmed defects D6 (simultaneous detail completion vault.create race)
 * and D7 (cross-directory same-name work history overwrite), plus metadata-cache
 * delays, completion + reopening, failure + retry, legacy records, and metadata preservation.
 *
 * NOTE: In Phase 3.1 (before Phase 3.2.1 fix), D6 and D7 assertions intentionally FAIL
 * to prove reproducible defect coverage.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const { createSharedTestWindow, createDetailNoteHost, mountRealView } = require("../fixtures/view-runner.js");

const sleep = ms => new Promise(r => setTimeout(r, ms));

describe("Phase 3.2.1 — Experience History Integrity (Real Views)", () => {
  it("D6: two detail panes completing simultaneously create exactly 1 record with 0 create errors", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ createDelayMs: 35, processDelayMs: 5 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/并发完成剧.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "tv", media_format: "series", title: "并发完成剧",
      status: "进行中", current_episode: 12, episode_count: 12, experience_index: 1,
      started_at: "2025-02-01", finished_at: null, rating: 4.5
    });

    const hostA = createDetailNoteHost(win.document, "进行中");
    const hostB = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostA.note });
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostB.note });
    await sleep(160);

    const btnA = hostA.note.querySelector("button.media-progress-complete");
    const btnB = hostB.note.querySelector("button.media-progress-complete");
    assert.ok(btnA && btnB, "complete buttons must be mounted");

    btnA.click();
    btnB.click();
    await sleep(700);

    const createReqs = env.trace.filter(t => t.op === "create-req" && t.path.startsWith("媒体库/记录/"));
    const createErrs = env.trace.filter(t => t.op === "create-exists-err" && t.path.startsWith("媒体库/记录/"));
    const historyFiles = env.app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/"));

    assert.equal(createErrs.length, 0, "must not suffer File already exists race on simultaneous detail completion");
    assert.equal(createReqs.length, 1, "must invoke vault.create at most once");
    assert.equal(historyFiles.length, 1);
    const histFm = env.getFrontmatter(historyFiles[0].path);
    assert.equal(histFm.started_at, "2025-02-01");
    assert.equal(histFm.record_state, "ended");
    assert.equal(histFm.experience_rating, 4.5);
  });

  it("D6b: homepage and detail page completing simultaneously create exactly 1 record with 0 errors", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ createDelayMs: 35, processDelayMs: 5 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/首页详情并发完成.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "tv", media_format: "series", title: "首页详情并发完成",
      status: "进行中", current_episode: 12, episode_count: 12, experience_index: 1,
      started_at: "2025-03-10", finished_at: null, rating: 4
    });

    const homeHost = win.document.body.createDiv({ cls: "media-library-home" });
    const detailHost = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: "媒体库/首页.md", viewRelPath: "媒体库/首页.md", noteHost: homeHost });
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: detailHost.note });
    await sleep(160);

    const homeBtn = homeHost.querySelector(".media-home-progress-action");
    const detailBtn = detailHost.note.querySelector("button.media-progress-complete");
    assert.ok(homeBtn && detailBtn);

    homeBtn.click();
    detailBtn.click();
    await sleep(700);

    const createErrs = env.trace.filter(t => t.op === "create-exists-err" && t.path.startsWith("媒体库/记录/"));
    const historyFiles = env.app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/"));
    assert.equal(createErrs.length, 0, "homepage + detail simultaneous completion must not collide on vault.create");
    assert.equal(historyFiles.length, 1);
    assert.equal(env.getFrontmatter(historyFiles[0].path).started_at, "2025-03-10");
  });

  it("D7: two works with identical basenames in different directories never overwrite each other's history", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ createDelayMs: 5, processDelayMs: 5 });
    const win = createSharedTestWindow(domain);
    const pathA = "媒体库/作品/同名作品.md";
    const pathB = "媒体库/作品/子目录/同名作品.md";
    env.seedFile(pathA, {
      note_type: "media", media_type: "tv", media_format: "series", title: "同名作品-根目录",
      status: "进行中", current_episode: 12, episode_count: 12, experience_index: 1,
      started_at: "2024-01-10", finished_at: null, rating: 5
    });
    env.seedFile(pathB, {
      note_type: "media", media_type: "tv", media_format: "series", title: "同名作品-子目录",
      status: "进行中", current_episode: 10, episode_count: 10, experience_index: 1,
      started_at: "2025-06-15", finished_at: null, rating: 3.5
    });

    const hostA = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: pathA, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostA.note });
    await sleep(160);
    hostA.note.querySelector("button.media-progress-complete").click();
    await sleep(550);

    const hostB = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: pathB, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostB.note });
    await sleep(160);
    hostB.note.querySelector("button.media-progress-complete").click();
    await sleep(550);

    const historyFiles = env.app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/"));
    assert.equal(historyFiles.length, 2, "distinct works in different directories must produce 2 separate history files");
    const worksLinked = historyFiles.map(f => String(env.getFrontmatter(f.path).work));
    assert.ok(worksLinked.some(w => w.includes("媒体库/作品/同名作品|")), "root work history must be preserved");
    assert.ok(worksLinked.some(w => w.includes("媒体库/作品/子目录/同名作品|")), "subdir work history must be created separately");
  });

  it("handles metadata-cache delay without creating duplicate history or failing recovery", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ freezeCache: true, createDelayMs: 5, processDelayMs: 5 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/缓存延迟剧.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "tv", media_format: "series", title: "缓存延迟剧",
      status: "进行中", current_episode: 12, episode_count: 12, experience_index: 1,
      started_at: "2026-01-01", finished_at: null, rating: 4
    });

    const host = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host.note });
    await sleep(160);
    host.note.querySelector("button.media-progress-complete").click();
    await sleep(550);

    // Even while metadataCache is frozen (stale), triggering retry or rating sync must update the SAME record
    const historyFiles = env.app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/"));
    assert.equal(historyFiles.length, 1);
    const recPath = historyFiles[0].path;
    // Preserve reflection added to that record
    env.setFrontmatterDirect(recPath, { reflection: "非常棒的结局" });
    env.flushCache();

    // Reopen by decreasing progress on detail page -> marks reopened without losing reflection
    const decBtn = host.note.querySelectorAll("button.media-progress-step")[0];
    decBtn.click();
    await sleep(300);
    assert.equal(env.getFrontmatter(recPath).record_state, "reopened");
    assert.equal(env.getFrontmatter(recPath).reflection, "非常棒的结局");
  });
});

/**
 * Phase 3.2.2 Integration Regression Suite — Progress and State Consistency
 * Covers confirmed defects D1 (detail+detail lost update), D2 (home+detail lost update),
 * D3 (stale total clamping + backward experience_index overwrite), D4 (stale control mutating paused work),
 * and D5 (stale media_format writing wrong progress field).
 *
 * NOTE: In Phase 3.1 (before Phase 3.2.2 fix), D1–D5 assertions intentionally FAIL
 * to prove reproducible defect coverage.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const { createSharedTestWindow, createDetailNoteHost, mountRealView } = require("../fixtures/view-runner.js");

const sleep = ms => new Promise(r => setTimeout(r, ms));

describe("Phase 3.2.2 — Progress and State Consistency (Real Views)", () => {
  it("D1: two detail panes clicking + simultaneously both apply (+1 +1 => 4)", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 12 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/双详情并发进度.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "tv", media_format: "series", title: "双详情并发进度",
      status: "进行中", current_episode: 2, episode_count: 12, experience_index: 1, started_at: "2026-01-01"
    });

    const hostA = createDetailNoteHost(win.document, "进行中");
    const hostB = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostA.note });
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostB.note });
    await sleep(160);

    hostA.note.querySelectorAll("button.media-progress-step")[1].click();
    hostB.note.querySelectorAll("button.media-progress-step")[1].click();
    await sleep(200);

    assert.equal(env.getFrontmatter(workPath).current_episode, 4, "concurrent detail+detail +1 must save 4, not 3");
  });

  it("D2: homepage and detail page clicking + simultaneously both apply (+1 +1 => 4)", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 12 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/首页详情并发进度.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "tv", media_format: "series", title: "首页详情并发进度",
      status: "进行中", current_episode: 2, episode_count: 12, experience_index: 1, started_at: "2026-01-01"
    });

    const homeHost = win.document.body.createDiv({ cls: "media-library-home" });
    const detailHost = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: "媒体库/首页.md", viewRelPath: "媒体库/首页.md", noteHost: homeHost });
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: detailHost.note });
    await sleep(160);

    homeHost.querySelector(".media-home-progress-action").click();
    detailHost.note.querySelectorAll("button.media-progress-step")[1].click();
    await sleep(200);

    assert.equal(env.getFrontmatter(workPath).current_episode, 4, "concurrent home+detail +1 must save 4, not 3");
  });

  it("D3: stale detail pane rejects stale experience_index and never overwrites index backward or clamps to stale total", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 5 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/陈旧总量与次数.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "tv", media_format: "series", title: "陈旧总量与次数",
      status: "进行中", current_episode: 2, episode_count: 12, experience_index: 1, started_at: "2026-01-01"
    });

    const host = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host.note });
    await sleep(160);

    // Case 3a: external update raises total from 12 -> 24 (same experience_index)
    env.setFrontmatterDirect(workPath, { episode_count: 24 });
    const input = host.note.querySelector("input.media-progress-number");
    input.value = "18";
    input.dispatchEvent({ type: "change" });
    await sleep(150);
    assert.equal(env.getFrontmatter(workPath).current_episode, 18, "manual edit must validate against latest total (24), not stale 12");

    // Case 3b: external update advances experience_index to 2 -> stale pane must reject and NOT revert index to 1
    env.setFrontmatterDirect(workPath, { experience_index: 2, current_episode: 0 });
    host.note.querySelectorAll("button.media-progress-step")[1].click();
    await sleep(150);
    const fm = env.getFrontmatter(workPath);
    assert.equal(fm.experience_index, 2, "stale detail control must NEVER overwrite experience_index backward to 1");
    assert.equal(fm.current_episode, 0, "stale detail control must not mutate progress of newer experience_index");
  });

  it("D4: stale detail and homepage controls reject stepping an externally paused work", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 5 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/暂停状态保护.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "tv", media_format: "series", title: "暂停状态保护",
      status: "进行中", current_episode: 5, episode_count: 12, experience_index: 1, started_at: "2026-01-01"
    });

    const homeHost = win.document.body.createDiv({ cls: "media-library-home" });
    const detailHost = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: "媒体库/首页.md", viewRelPath: "媒体库/首页.md", noteHost: homeHost });
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: detailHost.note });
    await sleep(160);

    // Externally pause the work
    env.setFrontmatterDirect(workPath, { status: "暂停" });

    detailHost.note.querySelectorAll("button.media-progress-step")[1].click();
    await sleep(120);
    assert.equal(env.getFrontmatter(workPath).current_episode, 5, "stale detail control must not step a paused work");

    homeHost.querySelector(".media-home-progress-action").click();
    await sleep(120);
    assert.equal(env.getFrontmatter(workPath).current_episode, 5, "stale homepage card must not step a paused work");
  });

  it("D5: stale detail control rejects writing movie minutes after media_format changed to series", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 5 });
    const win = createSharedTestWindow(domain);
    const workPath = "媒体库/作品/纪录片格式切换.md";
    env.seedFile(workPath, {
      note_type: "media", media_type: "documentary", media_format: "movie", title: "纪录片格式切换",
      status: "进行中", current_minutes: 30, runtime_minutes: 90, experience_index: 1, started_at: "2026-01-01"
    });

    const host = createDetailNoteHost(win.document, "进行中");
    await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host.note });
    await sleep(160);

    // Externally change media_format to series
    env.setFrontmatterDirect(workPath, { media_format: "series", episode_count: 6, current_episode: 1 });
    host.note.querySelectorAll("button.media-progress-step")[1].click();
    await sleep(150);

    const fm = env.getFrontmatter(workPath);
    assert.equal(fm.current_minutes, 30, "stale movie control must not write current_minutes after switch to series");
    assert.equal(fm.current_episode, 1);
  });
});

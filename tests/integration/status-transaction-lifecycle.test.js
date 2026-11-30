/**
 * Phase 3.3.1 Regression Suite — Business Transactions vs. View Lifecycle
 * Verifies that closing or navigating away from a view immediately releases UI
 * resources WITHOUT silently interrupting an accepted status-change business transaction.
 *
 * Covers all 8 required scenarios:
 * 1. Immediate closure after completion
 * 2. Immediate closure after abandonment
 * 3. Immediate closure after pausing
 * 4. Rapid navigation following a status change
 * 5. Dataview refresh during a pending operation
 * 6. Concurrent status changes across panes
 * 7. History-write failure and retry
 * 8. Reopening during completion
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const {
  createSharedTestWindow,
  createDetailNoteHost,
  mountRealView
} = require("../fixtures/view-runner.js");

const sleep = ms => new Promise(r => setTimeout(r, ms));

const getHistoryFilesFor = (env, titleSubstr) =>
  env.app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/") && f.basename.includes(titleSubstr));

describe("Phase 3.3.1 — Business Transactions vs. View Lifecycle", () => {
  it("1. Immediate closure after completion commits status, full progress, finished_at, and ended history while releasing all UI resources", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/立刻关闭完成测试.md";
    env.seedFile(wPath, {
      note_type: "media",
      media_type: "tv",
      media_format: "series",
      title: "立刻关闭完成测试",
      status: "进行中",
      current_episode: 3,
      episode_count: 12,
      started_at: "2026-01-05",
      experience_index: 1
    });

    const { note, select } = createDetailNoteHost(win.document, "进行中");
    const detail = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
    await sleep(160);

    // User accepts status -> 已完成, then IMMEDIATELY closes the tab!
    select.value = "已完成";
    select.dispatchEvent({ type: "change" });
    detail.unmount();

    // UI resources must be released IMMEDIATELY on close
    assert.equal(win.__metrics.activeObservers.size, 0, "ResizeObserver released immediately");
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 0, "view scope released immediately");
    assert.equal(env.activeMountables.size, 0, "Meta Bind mountable unmounted immediately");

    // Wait for accepted business transaction to finish
    await sleep(220);

    const fm = env.getFrontmatter(wPath);
    assert.equal(fm.status, "已完成", "persisted status must be 已完成");
    assert.equal(fm.current_episode, 12, "progress must be filled to total (12)");
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(String(fm.finished_at || "")), "finished_at must be recorded");
    assert.equal(fm.started_at, "2026-01-05", "started_at preserved");

    const recs = getHistoryFilesFor(env, "立刻关闭完成测试");
    assert.equal(recs.length, 1, "exactly 1 experience history record created");
    const recFm = env.getFrontmatter(recs[0].path);
    assert.equal(recFm.record_state, "ended");
    assert.equal(recFm.result, "completed");
    assert.equal(recFm.progress_value, 12);
    assert.equal(win.__mediaLibraryHistory._debugPendingTransitions(), 0);
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("2. Immediate closure after abandonment commits status, clears finished_at, and creates abandoned history", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/立刻关闭弃置测试.md";
    env.seedFile(wPath, {
      note_type: "media",
      media_type: "tv",
      media_format: "series",
      title: "立刻关闭弃置测试",
      status: "进行中",
      current_episode: 4,
      episode_count: 12,
      started_at: "2026-02-01",
      experience_index: 1
    });

    const { note, select } = createDetailNoteHost(win.document, "进行中");
    const detail = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
    await sleep(160);

    select.value = "弃置";
    select.dispatchEvent({ type: "change" });
    detail.unmount();
    await sleep(220);

    const fm = env.getFrontmatter(wPath);
    assert.equal(fm.status, "弃置");
    assert.equal(fm.current_episode, 4, "abandoned work keeps actual progress");
    assert.equal(fm.finished_at, null, "abandoned work has no finished_at");
    const recs = getHistoryFilesFor(env, "立刻关闭弃置测试");
    assert.equal(recs.length, 1);
    const recFm = env.getFrontmatter(recs[0].path);
    assert.equal(recFm.record_state, "ended");
    assert.equal(recFm.result, "abandoned");
    assert.equal(recFm.progress_value, 4);
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 0);
    assert.equal(win.__mediaLibraryHistory._debugPendingTransitions(), 0);
  });

  it("3. Immediate closure after pausing commits paused status without corrupting progress, dates, or creating history", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/立刻关闭暂停测试.md";
    env.seedFile(wPath, {
      note_type: "media",
      media_type: "tv",
      media_format: "series",
      title: "立刻关闭暂停测试",
      status: "进行中",
      current_episode: 5,
      episode_count: 12,
      started_at: "2026-03-01",
      experience_index: 1
    });

    const { note, select } = createDetailNoteHost(win.document, "进行中");
    const detail = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
    await sleep(160);

    select.value = "暂停";
    select.dispatchEvent({ type: "change" });
    detail.unmount();
    await sleep(200);

    const fm = env.getFrontmatter(wPath);
    assert.equal(fm.status, "暂停");
    assert.equal(fm.current_episode, 5);
    assert.equal(fm.started_at, "2026-03-01");
    assert.equal(getHistoryFilesFor(env, "立刻关闭暂停测试").length, 0);
    assert.equal(win.__mediaLibraryHistory._debugPendingTransitions(), 0);
  });

  it("4. Rapid navigation after status change completes work A without affecting newly opened work B", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wA = "媒体库/作品/快速切换甲.md";
    const wB = "媒体库/作品/快速切换乙.md";
    env.seedFile(wA, { note_type: "media", media_type: "movie", media_format: "movie", title: "快速切换甲", status: "进行中", current_minutes: 40, runtime_minutes: 120, experience_index: 1 });
    env.seedFile(wB, { note_type: "media", media_type: "movie", media_format: "movie", title: "快速切换乙", status: "进行中", current_minutes: 15, runtime_minutes: 100, experience_index: 1 });

    const hostA = createDetailNoteHost(win.document, "进行中");
    const viewA = await mountRealView({ env, domain, sharedWindow: win, currentPath: wA, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostA.note });
    await sleep(160);

    hostA.select.value = "已完成";
    hostA.select.dispatchEvent({ type: "change" });
    viewA.unmount();

    // Immediately navigate to work B
    const hostB = createDetailNoteHost(win.document, "进行中");
    const viewB = await mountRealView({ env, domain, sharedWindow: win, currentPath: wB, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: hostB.note });
    await sleep(240);

    assert.equal(env.getFrontmatter(wA).status, "已完成");
    assert.equal(env.getFrontmatter(wA).current_minutes, 120);
    assert.equal(getHistoryFilesFor(env, "快速切换甲").length, 1);

    // Work B remains completely untouched
    assert.equal(env.getFrontmatter(wB).status, "进行中");
    assert.equal(env.getFrontmatter(wB).current_minutes, 15);
    assert.equal(getHistoryFilesFor(env, "快速切换乙").length, 0);

    viewB.unmount();
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 0);
  });

  it("5. Dataview refresh during a pending status transaction completes cleanly with 1 history record and 0 leaked scopes", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/刷新中断测试.md";
    env.seedFile(wPath, { note_type: "media", media_type: "tv", media_format: "series", title: "刷新中断测试", status: "进行中", current_episode: 6, episode_count: 10, experience_index: 1 });

    const { note, select } = createDetailNoteHost(win.document, "进行中");
    const detail = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
    await sleep(160);

    select.value = "已完成";
    select.dispatchEvent({ type: "change" });
    await sleep(20);
    // Dataview refreshes while transaction is settling
    await detail.rerender();
    await sleep(220);

    assert.equal(env.getFrontmatter(wPath).status, "已完成");
    assert.equal(env.getFrontmatter(wPath).current_episode, 10);
    assert.equal(getHistoryFilesFor(env, "刷新中断测试").length, 1);
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 1);

    detail.unmount();
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 0);
  });

  it("6. Concurrent status changes across two panes coalesce cleanly with latest-wins consistency", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 3 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/双窗格状态并发.md";
    env.seedFile(wPath, { note_type: "media", media_type: "tv", media_format: "series", title: "双窗格状态并发", status: "进行中", current_episode: 5, episode_count: 12, experience_index: 1 });

    const host1 = createDetailNoteHost(win.document, "进行中");
    const host2 = createDetailNoteHost(win.document, "进行中");
    const pane1 = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host1.note });
    const pane2 = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host2.note });
    await sleep(160);

    // Pane 1 sets 已完成, Pane 2 sets 暂停 25ms later (latest wins!)
    host1.select.value = "已完成";
    host1.select.dispatchEvent({ type: "change" });
    await sleep(25);
    host2.select.value = "暂停";
    host2.select.dispatchEvent({ type: "change" });

    pane1.unmount();
    pane2.unmount();
    await sleep(250);

    const fm = env.getFrontmatter(wPath);
    assert.equal(fm.status, "暂停", "latest concurrent status change (暂停) must win");
    assert.equal(fm.current_episode, 5, "superseded completion must NOT overwrite progress");
    assert.equal(getHistoryFilesFor(env, "双窗格状态并发").length, 0, "superseded completion must NOT leave ended history");
    assert.equal(win.__mediaLibraryHistory._debugPendingTransitions(), 0);
  });

  it("7. History-write failure leaves work state valid and recoverable via retry button upon reopening", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/历史失败重试测试.md";
    env.seedFile(wPath, { note_type: "media", media_type: "tv", media_format: "series", title: "历史失败重试测试", status: "进行中", current_episode: 8, episode_count: 12, experience_index: 1 });

    let shouldFailCreate = true;
    env.hooks.beforeCreate = async (p) => {
      if (shouldFailCreate && p.startsWith("媒体库/记录/")) {
        throw new Error("SIMULATED_HISTORY_CREATE_FAIL");
      }
    };

    const host1 = createDetailNoteHost(win.document, "进行中");
    const view1 = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host1.note });
    await sleep(160);

    host1.select.value = "已完成";
    host1.select.dispatchEvent({ type: "change" });
    view1.unmount();
    await sleep(240);

    // Work state MUST be consistent even though history creation failed
    const fm = env.getFrontmatter(wPath);
    assert.equal(fm.status, "已完成");
    assert.equal(fm.current_episode, 12);
    assert.ok(fm.finished_at);
    assert.equal(getHistoryFilesFor(env, "历史失败重试测试").length, 0);

    // Reopen work -> retry button recovers missing history cleanly!
    shouldFailCreate = false;
    const host2 = createDetailNoteHost(win.document, "已完成");
    const view2 = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host2.note });
    await sleep(160);
    const retryBtn = host2.note.querySelector("button.media-experience-retry");
    assert.ok(retryBtn, "retry button must be shown when ended history is missing");
    retryBtn.click();
    await sleep(200);

    const recs = getHistoryFilesFor(env, "历史失败重试测试");
    assert.equal(recs.length, 1, "retry must create the missing history record");
    assert.equal(env.getFrontmatter(recs[0].path).record_state, "ended");
    assert.equal(env.getFrontmatter(recs[0].path).result, "completed");

    view2.unmount();
  });

  it("8. Reopening during pending completion supersedes completion and leaves work active with no ended history", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/完成中重开测试.md";
    env.seedFile(wPath, { note_type: "media", media_type: "tv", media_format: "series", title: "完成中重开测试", status: "进行中", current_episode: 7, episode_count: 12, started_at: "2026-01-10", experience_index: 1 });

    const { note, select } = createDetailNoteHost(win.document, "进行中");
    const detail = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
    await sleep(160);

    // User clicks 已完成 then 25ms later immediately reopens to 进行中 and closes view
    select.value = "已完成";
    select.dispatchEvent({ type: "change" });
    await sleep(25);
    select.value = "进行中";
    select.dispatchEvent({ type: "change" });
    detail.unmount();
    await sleep(250);

    const fm = env.getFrontmatter(wPath);
    assert.equal(fm.status, "进行中", "reopen must override pending completion");
    assert.equal(fm.finished_at, null, "finished_at must remain cleared");
    assert.equal(fm.current_episode, 7, "superseded completion must not bump progress");
    assert.equal(getHistoryFilesFor(env, "完成中重开测试").length, 0, "no ended record left behind");

    // Also test reopen AFTER completion already persisted -> snapshot withdrawn to record_state: reopened
    const host2 = createDetailNoteHost(win.document, "进行中");
    const detail2 = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: host2.note });
    await sleep(160);
    host2.select.value = "已完成";
    host2.select.dispatchEvent({ type: "change" });
    await sleep(220);
    assert.equal(getHistoryFilesFor(env, "完成中重开测试").length, 1);

    host2.select.value = "进行中";
    host2.select.dispatchEvent({ type: "change" });
    detail2.unmount();
    await sleep(220);

    const fm2 = env.getFrontmatter(wPath);
    assert.equal(fm2.status, "进行中");
    assert.equal(fm2.finished_at, null);
    const recAfter = getHistoryFilesFor(env, "完成中重开测试");
    assert.equal(recAfter.length, 1);
    assert.equal(env.getFrontmatter(recAfter[0].path).record_state, "reopened");
    assert.equal(win.__mediaLibraryHistory._debugPendingTransitions(), 0);
  });
});

/**
 * Phase 3.3 Integration Regression Suite — Lifecycle Management & Memory Reliability
 * Covers confirmed defects:
 * - D10: 作品图库/view.js permanent gallery watcher & detached DOM leak, rename/delete residue,
 *        reopen stale binding, multi-pane synchronization, Dataview re-render duplication,
 *        and pending callback cancellation.
 * - D11: Meta Bind mountable lifecycle leak in 作品头图/view.js (1 mountable) and
 *        合集页/view.js (2 mountables), preserving unrelated plugin mountables.
 * - L1–L6: 合集关系索引 matchMedia listener, 作品头图 ResizeObserver & delayed write timers,
 *          modal document keydown listeners on view close, and 搜索 scroll/renderQueue cleanup.
 *
 * NOTE: Before Phase 3.3 fixes are implemented, these assertions intentionally FAIL
 * to prove reproducible defect coverage.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const {
  createSharedTestWindow,
  createSecondaryWindow,
  createDetailNoteHost,
  mountRealView
} = require("../fixtures/view-runner.js");

const sleep = ms => new Promise(r => setTimeout(r, ms));

describe("Phase 3.3 — Lifecycle Management & Memory Reliability (Real Views)", () => {
  it("D10a: 作品图库/view.js releases watchers & vault listeners on close, rename, delete, and Dataview re-render", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const w1 = "媒体库/作品/图库周期1.md";
    const w2 = "媒体库/作品/图库周期2.md";
    const w1Renamed = "媒体库/作品/图库周期1-重命名.md";
    env.seedFile(w1, { note_type: "media", media_type: "movie", title: "图库周期1", gallery: [] }, "## 图库\n");
    env.seedFile(w2, { note_type: "media", media_type: "movie", title: "图库周期2", gallery: [] }, "## 图库\n");

    const baseModify = env.listenerCount("modify");
    const baseRename = env.listenerCount("rename");
    const baseDelete = env.listenerCount("delete");

    // Open w1, trigger 3 Dataview re-renders (same dv.component!), verify NO duplicate subscriptions
    const v1 = await mountRealView({ env, domain, sharedWindow: win, currentPath: w1, viewRelPath: "媒体库/视图/作品图库/view.js" });
    await sleep(30);
    await v1.rerender();
    await v1.rerender();
    await v1.rerender();
    await sleep(30);

    const activeWatchersDuring = win.__mediaLibraryGalleryWatchers?.size || 0;
    assert.equal(activeWatchersDuring, 1, "re-rendering same view must keep exactly 1 watcher entry");
    assert.equal(env.listenerCount("modify") - baseModify, 1, "re-rendering must not duplicate vault modify listeners");

    // Rename w1 while mounted -> watcher key migrates, old key removed
    const f1 = env.app.vault.getAbstractFileByPath(w1);
    await env.app.fileManager.renameFile(f1, w1Renamed);
    await sleep(20);
    assert.equal(win.__mediaLibraryGalleryWatchers?.has(w1), false, "old path key must not remain after rename");

    // Close v1 -> returns completely to baseline 0
    v1.unmount();
    await sleep(20);
    assert.equal(win.__mediaLibraryGalleryWatchers?.size || 0, 0, "closing gallery view must release watcher");
    assert.equal(env.listenerCount("modify"), baseModify, "vault modify listener count must return to baseline");
    assert.equal(env.listenerCount("rename"), baseRename, "vault rename listener count must return to baseline");
    assert.equal(env.listenerCount("delete"), baseDelete, "vault delete listener count must return to baseline");

    // Open w2 and delete it while open -> releases watcher immediately
    const v2 = await mountRealView({ env, domain, sharedWindow: win, currentPath: w2, viewRelPath: "媒体库/视图/作品图库/view.js" });
    await sleep(30);
    await env.app.vault.delete(env.app.vault.getAbstractFileByPath(w2), true);
    await sleep(20);
    assert.equal(win.__mediaLibraryGalleryWatchers?.has(w2), false, "deleting work must release gallery watcher");
    v2.unmount();
    assert.equal(env.listenerCount("modify"), baseModify);
  });

  it("D10b: 作品图库/view.js keeps split panes synchronized, closing one preserves the other, and reopening binds to the new view", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);
    const popWin = createSecondaryWindow(win);

    const wPath = "媒体库/作品/双窗格图库.md";
    const imgPath = "媒体库/粘贴图片.png";
    env.seedFile(wPath, { note_type: "media", media_type: "movie", title: "双窗格图库", gallery: [] }, "## 图库\n");
    env.seedBinary(imgPath, new Uint8Array([1, 2, 3, 4]));

    // Mount two independent panes (main + popout) for the SAME work
    const pane1 = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品图库/view.js" });
    const pane2 = await mountRealView({
      env,
      domain,
      sharedWindow: win,
      targetDocument: popWin.document,
      currentPath: wPath,
      viewRelPath: "媒体库/视图/作品图库/view.js"
    });
    await sleep(30);

    // Must share a single background watcher (avoid redundant duplicate sync jobs!)
    assert.equal(env.listenerCount("modify"), 1, "two panes on same work must share 1 modify subscription");

    // Closing pane1 must NOT break pane2!
    pane1.unmount();
    await sleep(20);
    assert.equal(env.listenerCount("modify"), 1, "pane2 must keep watcher alive after pane1 closes");

    // Trigger note image paste -> pane2 must sync and update its DOM!
    const f = env.app.vault.getAbstractFileByPath(wPath);
    await env.app.vault.modify(f, "## 图库\n![[媒体库/粘贴图片.png]]\n");
    await sleep(750);
    assert.equal(pane2.container.querySelectorAll(".media-gallery-card:not(.is-add)").length, 1, "pane2 must sync pasted image after pane1 closed");

    // Close pane2 -> baseline 0
    pane2.unmount();
    await sleep(20);
    assert.equal(env.listenerCount("modify"), 0, "closing last pane must remove watcher");

    // Reopen work -> binds to fresh pane3 (NOT detached pane1/pane2)
    const imgPath2 = "媒体库/粘贴图片2.png";
    env.seedBinary(imgPath2, new Uint8Array([5, 6, 7, 8]));
    const pane3 = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品图库/view.js" });
    await sleep(30);
    await env.app.vault.modify(f, "## 图库\n![[媒体库/粘贴图片2.png]]\n");
    await sleep(750);
    assert.equal(pane3.container.querySelectorAll(".media-gallery-card:not(.is-add)").length, 2, "reopened pane3 must receive live sync updates");

    // Pending debounce timer cancelled on dispose: modify then immediately unmount -> ZERO writes!
    const imgPath3 = "媒体库/粘贴图片3.png";
    env.seedBinary(imgPath3, new Uint8Array([9, 10, 11, 12]));
    const traceBefore = env.trace.length;
    await env.app.vault.modify(f, "## 图库\n![[媒体库/粘贴图片3.png]]\n");
    pane3.unmount();
    await sleep(750);
    const writesAfterDispose = env.trace.slice(traceBefore + 1).filter(t => t.op === "modify" || t.op === "createBinary" || t.op === "processFrontMatter");
    assert.equal(writesAfterDispose.length, 0, "disposed gallery view must cancel pending debounce and perform 0 delayed writes");
  });

  it("D11: 作品头图/view.js and 合集页/view.js unmount all owned Meta Bind mountables while preserving unrelated plugin mountables", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    // Seed an unrelated plugin mountable — MUST NEVER be unmounted by media library!
    const externalMountable = env.seedExternalMountable("external/plugin.md");
    assert.equal(env.activeMountables.size, 1);

    const wPath = "媒体库/作品/头图挂载测试.md";
    const cPath = "媒体库/合集/合集挂载测试.md";
    env.seedFile(wPath, { note_type: "media", media_type: "movie", media_format: "movie", title: "头图挂载测试", status: "进行中", current_minutes: 10, runtime_minutes: 100, experience_index: 1 });
    env.seedFile(cPath, { note_type: "media_collection", collection_kind: "collection", title: "合集挂载测试", collections: [] });

    // Detail view mounts 1 Meta Bind cover control
    const { note } = createDetailNoteHost(win.document, "进行中");
    const detail = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
    assert.equal(env.activeMountables.size, 2, "detail view should mount 1 cover mountable (+1 external)");

    // Dataview re-render must unmount old mountable before mounting new one
    await detail.rerender();
    await detail.rerender();
    assert.equal(env.activeMountables.size, 2, "Dataview re-renders must not accumulate Meta Bind mountables");

    detail.unmount();
    assert.equal(env.activeMountables.size, 1, "closing detail view must unmount its Meta Bind mountable");
    assert.equal(externalMountable.isMounted(), true, "unrelated plugin mountable must stay mounted");

    // Collection view mounts 2 Meta Bind controls (cover + backdrop)
    const col = await mountRealView({ env, domain, sharedWindow: win, currentPath: cPath, viewRelPath: "媒体库/视图/合集页/view.js" });
    assert.equal(env.activeMountables.size, 3, "collection view should mount 2 mountables (+1 external)");

    await col.rerender();
    assert.equal(env.activeMountables.size, 3, "collection re-render must not accumulate Meta Bind mountables");

    col.unmount();
    assert.equal(env.activeMountables.size, 1, "closing collection view must unmount both Meta Bind mountables");
    assert.equal(externalMountable.isMounted(), true, "unrelated plugin mountable must remain untouched");
  });

  it("L1–L6: cleans up matchMedia, ResizeObserver, open modals, scroll listeners, and cancels delayed detail writes on dispose", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 2 });
    const win = createSharedTestWindow(domain);

    const wPath = "媒体库/作品/头图延迟写入测试.md";
    const cPath = "媒体库/合集/索引测试合集.md";
    env.seedFile(wPath, { note_type: "media", media_type: "tv", media_format: "series", title: "头图延迟写入测试", status: "进行中", current_episode: 3, episode_count: 12, experience_index: 1 });
    env.seedFile(cPath, { note_type: "media_collection", collection_kind: "collection", title: "索引测试合集", collections: [] });

    // L1: 合集关系索引 matchMedia listener cleanup
    const idxView = await mountRealView({ env, domain, sharedWindow: win, currentPath: cPath, viewRelPath: "媒体库/视图/合集关系索引/view.js" });
    assert.equal(win.__metrics.activeMediaQueryListeners.size, 1, "matchMedia listener active while mounted");
    await idxView.rerender();
    assert.equal(win.__metrics.activeMediaQueryListeners.size, 1, "rerender must not duplicate matchMedia listener");
    idxView.unmount();
    assert.equal(win.__metrics.activeMediaQueryListeners.size, 0, "closing 合集关系索引 must remove matchMedia listener");

    // L2 + L4: 作品头图 ResizeObserver + delayed write cancelled on dispose
    const { note, select } = createDetailNoteHost(win.document, "进行中");
    const detail = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
    await sleep(220); // allow mountInteractiveControls to attach
    assert.ok(win.__metrics.activeObservers.size >= 1, "ResizeObserver active while mounted");

    // Trigger status change to 已完成 (which schedules 80ms/360ms delayed writes), then IMMEDIATELY unmount!
    const traceBefore = env.trace.length;
    select.value = "已完成";
    select.dispatchEvent({ type: "change" });
    detail.unmount();
    await sleep(450);

    assert.equal(win.__metrics.activeObservers.size, 0, "closing detail view must disconnect ResizeObserver");
    assert.equal(win.__metrics.activeTimers.size, 0, "closing detail view must cancel pending timers");
    const delayedWrites = env.trace.slice(traceBefore).filter(t => t.op === "processFrontMatter" || t.op === "create-req");
    assert.equal(delayedWrites.length, 0, "disposed detail view must NOT execute delayed frontmatter/history writes");

    // L5: Modal open when parent view closes cleans up document keydown listener & overlay
    const relView = await mountRealView({ env, domain, sharedWindow: win, currentPath: wPath, viewRelPath: "媒体库/视图/作品关系/view.js" });
    const btns = relView.container.querySelectorAll("button.media-work-relation-action");
    btns[0].click(); // open series picker modal
    assert.equal(win.document._listenerCount("keydown"), 1, "modal adds keydown listener");
    assert.ok(win.document.querySelector(".media-work-relation-overlay"), "modal overlay mounted");
    relView.unmount();
    assert.equal(win.document._listenerCount("keydown"), 0, "closing parent view must remove modal keydown listener");
    assert.equal(win.document.querySelector(".media-work-relation-overlay"), null, "closing parent view must remove modal overlay");

    // L6: 搜索 view scroll listener & renderQueue timer cleanup
    const scroller = win.document.body.createDiv({ cls: "markdown-preview-view" });
    const searchView = await mountRealView({ env, domain, sharedWindow: win, currentPath: "媒体库/导航/搜索.md", viewRelPath: "媒体库/视图/搜索/view.js", noteHost: scroller });
    assert.equal(scroller._listenerCount("scroll"), 1, "scroll listener bound on scroller");
    const input = searchView.container.querySelector(".media-search-box input");
    input.value = "测试";
    input.dispatchEvent({ type: "input" });
    searchView.unmount();
    assert.equal(scroller._listenerCount("scroll"), 0, "closing search view must remove scroll listener immediately");
    assert.equal(win.__metrics.activeTimers.size, 0, "closing search view must cancel debounced render & focus timers");
  });
});

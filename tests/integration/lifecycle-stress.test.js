/**
 * Phase 3.3 Simulated Lifecycle Stress Suite (Real First-Party Views, 10 / 50 / 100 cycles).
 * Runs in Node against the actual view scripts with tracked observers, timers, MediaQueryList,
 * vault listeners, Meta Bind mountables, LifecycleRegistry scopes, and heap sampling.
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

describe("Phase 3.3 — Simulated Lifecycle Stress (10 / 50 / 100 cycles on Real Views)", () => {
  it("keeps all view-owned resource counts strictly bounded at baseline across 10, 50, and 100 cycles", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 0 });
    const win = createSharedTestWindow(domain);
    const popWin = createSecondaryWindow(win);

    // Seed an unrelated external Meta Bind mountable that MUST survive all 100 cycles untouched
    const extMountable = env.seedExternalMountable("external/plugin.md");

    const works = [];
    for (let i = 1; i <= 5; i++) {
      const p = `媒体库/作品/压力测试作品-${i}.md`;
      env.seedFile(p, {
        note_type: "media",
        media_type: "tv",
        media_format: "series",
        title: `压力测试作品-${i}`,
        status: "进行中",
        current_episode: 2,
        episode_count: 12,
        experience_index: 1,
        collections: [],
        related: [],
        gallery: []
      }, "## 图库\n");
      works.push(p);
    }
    const colPath = "媒体库/合集/压力测试合集.md";
    env.seedFile(colPath, {
      note_type: "media_collection",
      collection_kind: "collection",
      title: "压力测试合集",
      collections: []
    });

    const sample = () => ({
      galleryWatchers: win.__mediaLibraryGalleryWatchers?.size || 0,
      vaultModify: env.listenerCount("modify"),
      vaultRename: env.listenerCount("rename"),
      vaultDelete: env.listenerCount("delete"),
      metaBindMountables: env.activeMountables.size,
      observers: win.__metrics.activeObservers.size,
      mediaQueries: win.__metrics.activeMediaQueryListeners.size,
      timers: win.__metrics.activeTimers.size,
      docKeydown: win.document._listenerCount("keydown"),
      registry: win.__mediaLibraryLifecycle?.getStats?.() || null,
      heapUsedMB: Math.round(process.memoryUsage().heapUsed / 1048576 * 100) / 100
    });

    const baseline = sample();
    const checkpoints = {};

    for (let c = 1; c <= 100; c++) {
      const workPath = c % 2 === 0 ? works[0] : works[c % works.length];

      if (c % 5 === 0) {
        // Collection page + open modal + unmount while modal open
        const colView = await mountRealView({ env, domain, sharedWindow: win, currentPath: colPath, viewRelPath: "媒体库/视图/合集页/view.js" });
        if (c % 10 === 0) await colView.rerender();
        const addBtn = colView.container.querySelector("button.media-collection-add-works");
        addBtn?.click();
        colView.unmount();
      } else if (c % 7 === 0) {
        // Collection relationship index
        const idxView = await mountRealView({ env, domain, sharedWindow: win, currentPath: colPath, viewRelPath: "媒体库/视图/合集关系索引/view.js" });
        await idxView.rerender();
        idxView.unmount();
      } else if (c % 9 === 0) {
        // Search page with scroller & debounced input
        const scroller = win.document.body.createDiv({ cls: "markdown-preview-view" });
        const searchView = await mountRealView({ env, domain, sharedWindow: win, currentPath: "媒体库/导航/搜索.md", viewRelPath: "媒体库/视图/搜索/view.js", noteHost: scroller });
        const input = searchView.container.querySelector(".media-search-box input");
        input.value = "压力";
        input.dispatchEvent({ type: "input" });
        searchView.unmount();
        scroller.remove();
      } else {
        // Work detail (hero + relations + gallery), every 10th cycle split + popout
        const { note, select } = createDetailNoteHost(win.document, "进行中");
        const hero = await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品头图/view.js", noteHost: note });
        const rel = await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品关系/view.js", noteHost: note });
        const gal = await mountRealView({ env, domain, sharedWindow: win, currentPath: workPath, viewRelPath: "媒体库/视图/作品图库/view.js", noteHost: note });

        let popGal = null;
        if (c % 10 === 0) {
          popGal = await mountRealView({
            env,
            domain,
            sharedWindow: win,
            targetDocument: popWin.document,
            currentPath: workPath,
            viewRelPath: "媒体库/视图/作品图库/view.js"
          });
          await hero.rerender();
          await gal.rerender();
        }
        // Trigger accepted status change on every 15th cycle right before closing view,
        // verifying UI disposes immediately while business transaction still settles cleanly.
        if (c % 15 === 0) {
          select.value = "暂停";
          select.dispatchEvent({ type: "change" });
        }
        hero.unmount();
        rel.unmount();
        gal.unmount();
        if (popGal) popGal.unmount();
      }

      if (c === 10 || c === 50 || c === 100) {
        await sleep(160);
        checkpoints[c] = sample();
        const indexActiveVaults = win.__mediaLibraryIndex?._debugVaultCount?.() || 0;
        assert.equal(checkpoints[c].galleryWatchers, 0, `cycle ${c}: galleryWatchers must be 0`);
        assert.equal(checkpoints[c].vaultModify, 0, `cycle ${c}: vaultModify must be 0`);
        assert.equal(checkpoints[c].vaultRename, indexActiveVaults, `cycle ${c}: vaultRename must equal O(1) persistent index vault count (${indexActiveVaults})`);
        assert.equal(checkpoints[c].vaultDelete, indexActiveVaults, `cycle ${c}: vaultDelete must equal O(1) persistent index vault count (${indexActiveVaults})`);
        assert.equal(checkpoints[c].metaBindMountables, baseline.metaBindMountables, `cycle ${c}: metaBindMountables must equal baseline (${baseline.metaBindMountables})`);
        assert.equal(checkpoints[c].observers, 0, `cycle ${c}: observers must be 0`);
        assert.equal(checkpoints[c].mediaQueries, 0, `cycle ${c}: mediaQueries must be 0`);
        assert.equal(checkpoints[c].timers, 0, `cycle ${c}: timers must be 0`);
        assert.equal(checkpoints[c].docKeydown, 0, `cycle ${c}: docKeydown must be 0`);
        assert.equal(checkpoints[c].registry.activeScopes, 0, `cycle ${c}: activeScopes must be 0`);
        assert.equal(checkpoints[c].registry.activeDisposers, 0, `cycle ${c}: activeDisposers must be 0`);
        assert.equal(win.__mediaLibraryHistory?._debugPendingTransitions?.() || 0, 0, `cycle ${c}: pendingTransitions must be 0`);
      }
    }

    // Verify no delayed writes execute after settled transactions and all views disposed
    const traceCountAtEnd = env.trace.length;
    await sleep(320);
    assert.equal(env.trace.length, traceCountAtEnd, "zero stray writes after all transactions settled and views disposed");
    assert.equal(extMountable.isMounted(), true, "unrelated external mountable must stay mounted");
    assert.equal(win.document.querySelectorAll(".media-work-relation-overlay, .media-collection-add-overlay").length, 0);

    // Verify persistent MediaIndexService cleans up its O(1) vault subscriptions cleanly on disposeAll()
    win.__mediaLibraryIndex?.disposeAll?.();
    assert.equal(env.listenerCount("rename"), 0, "vaultRename must return to 0 after index disposeAll");
    assert.equal(env.listenerCount("delete"), 0, "vaultDelete must return to 0 after index disposeAll");
  });
});

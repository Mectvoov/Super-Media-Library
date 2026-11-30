#!/usr/bin/env node
/**
 * Phase 3.3 Live Obsidian Lifecycle Stress Test (Section 8).
 * Runs repeated open-close cycles (10, 50, 100), reopen same work, different works,
 * rapid navigation, Dataview refreshes, split panes, main + popout window,
 * simultaneous gallery views, rename & delete, modal open/close, init failure,
 * and pending callbacks during disposal inside a DISPOSABLE Obsidian vault.
 *
 * Strictly refuses to run against non-disposable vaults.
 *
 * Usage:
 *   node tests/live/lifecycle-stress.live.js --vault "<DisposableVaultName>" [--cycles 10,50,100]
 */
const assert = require("node:assert/strict");
const {
  parseCliArgs,
  resolveVaultName,
  resolveObsidianVault,
  evalInObsidian,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged,
  buildOwnedFixtureTrackerCode
} = require("../fixtures/obsidian-harness.js");

const args = parseCliArgs();
const vaultName = resolveVaultName();
const vaultInfo = resolveObsidianVault(vaultName, {
  expectedPath: args["vault-path"] || null,
  requireDisposable: true
});
const cyclesList = String(args.cycles || "10,50,100")
  .split(",")
  .map(s => Number(s.trim()))
  .filter(n => Number.isInteger(n) && n > 0);
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

const js = `(async () => {
  ${buildOwnedFixtureTrackerCode()}
  const tracker = createOwnedFixtureTracker(app);
  const cyclesList = ${JSON.stringify(cyclesList)};
  const id = "SML-TEST-STRESS-" + Date.now();
  const openedLeaves = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, timeout = 10000, step = 40) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  };
  const mb = app.plugins.getPlugin("obsidian-meta-bind-plugin");
  const sampleMetrics = () => ({
    galleryWatchers: window.__mediaLibraryGalleryWatchers?.size || 0,
    indexActiveVaults: window.__mediaLibraryIndex?._debugVaultCount?.() || 0,
    vaultModify: Array.isArray(app.vault._?.modify) ? app.vault._.modify.length : null,
    vaultRename: Array.isArray(app.vault._?.rename) ? app.vault._.rename.length : null,
    vaultDelete: Array.isArray(app.vault._?.delete) ? app.vault._.delete.length : null,
    metaBindMountables: mb?.mb?.mountableManager?.activeMountables?.size ?? null,
    registry: window.__mediaLibraryLifecycle?.getStats ? window.__mediaLibraryLifecycle.getStats() : null,
    heapUsedMB: typeof performance?.memory?.usedJSHeapSize === "number"
      ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 100) / 100
      : null
  });

  const makeWork = (title, extra = "") => \`---
note_type: media
media_type: tv
media_format: series
title: \${JSON.stringify(title)}
status: 进行中
current_episode: 2
episode_count: 12
experience_index: 1
collections: []
related: []
cssclasses:
  - media-library-note
---

\\\`\\\`\\\`dataviewjs
await dv.view("媒体库/视图/作品头图")
\\\`\\\`\\\`

> [!media-control]
> **状态** \\\`INPUT[inlineSelect(option(待体验), option(进行中), option(暂停), option(已完成), option(弃置)):status]\\\`
> **进度** <span class="media-progress-control"></span>
> **评分** <span class="media-rating-control"></span>

\\\`\\\`\\\`dataviewjs
await dv.view("媒体库/视图/作品关系")
\\\`\\\`\\\`

## 图库

\\\`\\\`\\\`dataviewjs
await dv.view("媒体库/视图/作品图库")
\\\`\\\`\\\`
\${extra}
\`;

  const makeCol = title => \`---
note_type: media_collection
collection_kind: collection
title: \${JSON.stringify(title)}
collections: []
cssclasses:
  - media-library-page
---

\\\`\\\`\\\`dataviewjs
await dv.view("媒体库/视图/合集页")
\\\`\\\`\\\`
\`;

  const report = { cycles: {}, scenarios: {} };
  try {
    // Seed a pool of 5 works + 1 collection
    const works = [];
    for (let i = 1; i <= 5; i++) {
      const p = "媒体库/作品/" + id + "-W" + i + ".md";
      const f = await tracker.createFile(p, makeWork(id + "-W" + i));
      works.push(f);
    }
    const colFile = await tracker.createFile("媒体库/合集/" + id + "-C1.md", makeCol(id + "-C1"));
    await waitFor(() => app.metadataCache.getFileCache(colFile)?.frontmatter?.note_type);
    await sleep(300);

    const baseline = sampleMetrics();
    report.baseline = baseline;

    // 1. Repeated open-close cycles (10, 50, 100) rotating across same work, different works, collection, search, index
    const navSearch = app.vault.getAbstractFileByPath("媒体库/导航/搜索.md");
    const navIndex = app.vault.getAbstractFileByPath("媒体库/导航/合集索引.md");
    const maxCycles = Math.max(...cyclesList);
    const checkpoints = new Set(cyclesList);
    for (let c = 1; c <= maxCycles; c++) {
      const target = (c % 5 === 0) ? colFile
        : (c % 7 === 0 && navIndex) ? navIndex
        : (c % 9 === 0 && navSearch) ? navSearch
        : (c % 2 === 0 ? works[0] : works[c % works.length]);
      const leaf = app.workspace.getLeaf("tab");
      openedLeaves.push(leaf);
      await leaf.openFile(target, { state: { mode: "preview" } });
      await waitFor(() => leaf.view?.containerEl?.querySelector(".markdown-preview-view .media-work-hero, .markdown-preview-view .media-collection-layout, .markdown-preview-view .media-search-app, .markdown-preview-view .media-collection-index-app"), 6000, 30);
      // Every 10th cycle trigger Dataview refresh while open
      if (c % 10 === 0) {
        app.workspace.trigger("dataview:refresh-views");
        await sleep(60);
      }
      leaf.detach();
      openedLeaves.pop();
      if (checkpoints.has(c)) {
        await sleep(220);
        report.cycles[String(c)] = sampleMetrics();
      }
    }

    // 2. Rapid navigation within a single leaf
    const rapidLeaf = app.workspace.getLeaf("tab");
    openedLeaves.push(rapidLeaf);
    for (const target of [works[0], works[1], colFile, works[0], navSearch, navIndex].filter(Boolean)) {
      await rapidLeaf.openFile(target, { state: { mode: "preview" } });
      await sleep(50);
    }
    rapidLeaf.detach();
    openedLeaves.pop();
    await sleep(200);
    report.scenarios.afterRapidNav = sampleMetrics();

    // 3. Split-pane + popout window simultaneous gallery & detail views
    const mainLeaf = app.workspace.getLeaf("tab");
    const splitLeaf = app.workspace.createLeafBySplit(mainLeaf, "vertical");
    let popLeaf = null;
    openedLeaves.push(mainLeaf, splitLeaf);
    await Promise.all([
      mainLeaf.openFile(works[0], { state: { mode: "preview" } }),
      splitLeaf.openFile(works[0], { state: { mode: "preview" } })
    ]);
    await waitFor(() => mainLeaf.view?.containerEl?.querySelector(".media-work-gallery")
      && splitLeaf.view?.containerEl?.querySelector(".media-work-gallery"), 8000);
    try {
      popLeaf = await app.workspace.getLeaf("window");
      openedLeaves.push(popLeaf);
      await popLeaf.openFile(works[0], { state: { mode: "preview" } });
      await waitFor(() => popLeaf.view?.containerEl?.querySelector(".media-work-gallery"), 8000);
    } catch (e) {
      report.scenarios.popoutNote = "Popout unavailable: " + String(e?.message || e);
    }
    const duringMultiPane = sampleMetrics();
    mainLeaf.detach();
    splitLeaf.detach();
    if (popLeaf) popLeaf.detach();
    openedLeaves.length = 0;
    await sleep(250);
    report.scenarios.multiPane = { during: duringMultiPane, after: sampleMetrics() };

    // 4. Modal open while closing leaf + accepted completion transaction during immediate close (Phase 3.3.1)
    const modalLeaf = app.workspace.getLeaf("tab");
    openedLeaves.push(modalLeaf);
    await modalLeaf.openFile(works[1], { state: { mode: "preview" } });
    const relBtn = await waitFor(() => modalLeaf.view?.containerEl?.querySelector(".media-work-relation-action"), 8000);
    await waitFor(() => modalLeaf.view?.containerEl?.querySelector('.callout[data-callout="media-control"] select[data-media-experience-sync="true"]'), 8000);
    if (relBtn) relBtn.click();
    await sleep(50);
    const select = modalLeaf.view?.containerEl?.querySelector('.callout[data-callout="media-control"] select');
    if (select) {
      select.value = "已完成";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    // Immediately close leaf right after accepting status -> 已完成!
    modalLeaf.detach();
    openedLeaves.pop();
    // Wait past Meta Bind syncInterval (200ms) + reconcileStatusTransition settle (280ms) + I/O
    await sleep(750);
    let persistedW2 = null;
    await app.fileManager.processFrontMatter(works[1], fm => { persistedW2 = JSON.parse(JSON.stringify(fm)); });
    const historyW2 = app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/") && f.basename.includes(works[1].basename));
    let historyW2Fm = null;
    if (historyW2[0]) {
      await app.fileManager.processFrontMatter(historyW2[0], fm => { historyW2Fm = JSON.parse(JSON.stringify(fm)); });
    }
    report.scenarios.modalAndPendingDispose = {
      remainingOverlays: document.querySelectorAll(".media-work-relation-overlay").length,
      persistedStatus: persistedW2?.status,
      persistedEpisode: persistedW2?.current_episode,
      persistedFinishedAt: persistedW2?.finished_at || null,
      historyRecordCount: historyW2.length,
      historyRecordState: historyW2Fm?.record_state || null,
      historyResult: historyW2Fm?.result || null,
      pendingTransitions: window.__mediaLibraryHistory?._debugPendingTransitions?.() ?? null,
      metrics: sampleMetrics()
    };

    // 5. Rename & delete while mounted
    const rdLeaf = app.workspace.getLeaf("tab");
    openedLeaves.push(rdLeaf);
    await rdLeaf.openFile(works[2], { state: { mode: "preview" } });
    await waitFor(() => rdLeaf.view?.containerEl?.querySelector(".media-work-gallery"), 8000);
    const renamedW3 = "媒体库/作品/" + id + "-W3-RENAMED.md";
    await tracker.renameOwned(works[2].path, renamedW3);
    await sleep(100);
    const oldKeyAfterRename = Boolean(window.__mediaLibraryGalleryWatchers?.has("媒体库/作品/" + id + "-W3.md"));
    await tracker.deleteOwned(renamedW3);
    await sleep(100);
    rdLeaf.detach();
    openedLeaves.pop();
    await sleep(200);
    report.scenarios.renameDelete = { oldKeyAfterRename, after: sampleMetrics() };

    report.final = sampleMetrics();
    const indexVaultDelta = Math.max(0, (report.final.indexActiveVaults || 0) - (baseline.indexActiveVaults || 0));
    report.assertions = {
      watchersAtBaseline: report.final.galleryWatchers === baseline.galleryWatchers,
      vaultModifyAtBaseline: report.final.vaultModify === baseline.vaultModify,
      vaultRenameAtBaseline: report.final.vaultRename === baseline.vaultRename + indexVaultDelta,
      vaultDeleteAtBaseline: report.final.vaultDelete === baseline.vaultDelete + indexVaultDelta,
      indexSubscriptionsBoundedO1: (report.final.indexActiveVaults || 0) <= 1,
      metaBindAtBaseline: report.final.metaBindMountables === baseline.metaBindMountables,
      registryScopesAtBaseline: !report.final.registry || !baseline.registry
        || report.final.registry.activeScopes === baseline.registry.activeScopes,
      registryObserversZero: !report.final.registry || report.final.registry.activeObservers === 0,
      registryTimersZero: !report.final.registry || report.final.registry.activeTimers === 0,
      noResidualOverlays: report.scenarios.modalAndPendingDispose.remainingOverlays === 0,
      acceptedCompletionCommittedStatus: report.scenarios.modalAndPendingDispose.persistedStatus === "已完成",
      acceptedCompletionFilledProgress: report.scenarios.modalAndPendingDispose.persistedEpisode === 12,
      acceptedCompletionRecordedFinishedAt: Boolean(report.scenarios.modalAndPendingDispose.persistedFinishedAt),
      acceptedCompletionCreatedHistory: report.scenarios.modalAndPendingDispose.historyRecordCount === 1
        && report.scenarios.modalAndPendingDispose.historyRecordState === "ended"
        && report.scenarios.modalAndPendingDispose.historyResult === "completed",
      pendingTransitionsZero: report.scenarios.modalAndPendingDispose.pendingTransitions === 0,
      noObsoleteRenameKey: oldKeyAfterRename === false
    };
  } finally {
    for (const l of openedLeaves) { try { l.detach(); } catch {} }
    document.querySelectorAll(".media-work-relation-overlay, .media-collection-add-overlay").forEach(el => el.remove());
    tracker.trackGeneratedFilesSinceStart(f => f.path.includes(id));
    report._cleanup = await tracker.cleanup();
  }
  return JSON.stringify(report);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 300000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify(out, null, 2));
assert.equal(out._cleanup.remaining, 0, "stress test owned fixtures must clean up to 0");
if (!args["allow-fail"]) {
  const failed = Object.entries(out.assertions || {}).filter(([, pass]) => pass !== true);
  assert.equal(failed.length, 0, "Lifecycle stress assertions failed: " + JSON.stringify(failed));
}

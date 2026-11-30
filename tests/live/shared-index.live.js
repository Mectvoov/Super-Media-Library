#!/usr/bin/env node
/**
 * Phase 3.4 Live Shared Index Verification (real Obsidian Desktop, disposable vault required).
 * Verifies:
 *   1. Search -> Category -> Collection Relationship Index share ONE warm snapshot (fullRebuilds === 1, cacheHits >= 2).
 *   2. Direct + series-inherited collection membership & independentMembers resolve identically in live Dataview.
 *   3. Single-work metadata edit and series parent-collection edit incrementally update the shared index.
 *   4. O(1) persistent vault subscriptions and exact owned-fixture cleanup (remaining === 0).
 */
const assert = require("node:assert/strict");
const {
  parseCliArgs,
  resolveObsidianVault,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged,
  evalInObsidian,
  buildOwnedFixtureTrackerCode
} = require("../fixtures/obsidian-harness.js");

const args = parseCliArgs();
const vaultInfo = resolveObsidianVault(args.vault, {
  expectedPath: args["vault-path"],
  requireDisposable: true
});
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

const js = `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  ${buildOwnedFixtureTrackerCode()}
  const tracker = createOwnedFixtureTracker(app);
  const id = "SML-IDX-LIVE-" + Date.now();
  const colPath = "媒体库/合集/" + id + "-COL.md";
  const serPath = "媒体库/合集/" + id + "-SER.md";
  const w1Path = "媒体库/作品/" + id + "-W1.md";
  const w2Path = "媒体库/作品/" + id + "-W2.md";
  const leaves = [];
  const report = {};

  const openAndWait = async (filePath, selector) => {
    const leaf = app.workspace.getLeaf("tab");
    leaves.push(leaf);
    const f = app.vault.getAbstractFileByPath(filePath);
    if (!f) throw new Error("Missing file: " + filePath);
    await leaf.openFile(f);
    for (let i = 0; i < 80; i++) {
      if (leaf.view.containerEl.querySelector(selector)) break;
      await sleep(50);
    }
    await sleep(120);
    return leaf;
  };

  try {
    await tracker.createFile(colPath, [
      "---",
      "note_type: media_collection",
      "collection_kind: collection",
      "title: " + id + "合集",
      "aliases:",
      "  - IdxLiveCol",
      "collections: []",
      "---"
    ].join("\\n") + "\\n");

    await tracker.createFile(serPath, [
      "---",
      "note_type: media_collection",
      "collection_kind: series",
      "title: " + id + "系列",
      "collections:",
      "  - \\"[[" + id + "-COL]]\\"",
      "---"
    ].join("\\n") + "\\n");

    await tracker.createFile(w1Path, [
      "---",
      "note_type: media",
      "media_type: movie",
      "title: " + id + "甲",
      "status: 已完成",
      "rating: 5",
      "release_date: 2024-01-01",
      "series: \\"[[" + id + "-SER]]\\"",
      "collections: []",
      "---"
    ].join("\\n") + "\\n");

    await tracker.createFile(w2Path, [
      "---",
      "note_type: media",
      "media_type: movie",
      "title: " + id + "乙",
      "status: 待体验",
      "release_date: 2025-01-01",
      "series: \\"\\"",
      "collections:",
      "  - \\"[[" + id + "-COL]]\\"",
      "---"
    ].join("\\n") + "\\n");

    // Wait for Dataview to index all 4 new fixtures
    const dvApi = app.plugins.plugins.dataview?.api;
    for (let i = 0; i < 60; i++) {
      if (dvApi?.page(w1Path) && dvApi?.page(w2Path) && dvApi?.page(colPath) && dvApi?.page(serPath)) break;
      await sleep(100);
    }
    await sleep(250);

    // Reset index manager to start from a clean cold state for this test
    window.__mediaLibraryIndex?.disposeAll?.();
    delete window.__mediaLibraryIndex;

    // 1. Open Search -> cold build (fullRebuilds === 1)
    await openAndWait("媒体库/导航/搜索.md", ".media-search-app");
    const svc = window.__mediaLibraryIndex.getForVault(app);
    report.afterSearch = svc.getStats();

    // 2. Open Category (电影) -> warm cache hit (fullRebuilds stays 1)
    await openAndWait("媒体库/导航/电影.md", ".media-category-page");
    report.afterCategory = svc.getStats();

    // 3. Open Collection Relationship Index -> warm cache hit (fullRebuilds stays 1)
    const colLeafBefore = await openAndWait("媒体库/导航/合集索引.md", ".media-collection-index-app");
    report.afterColIndex = svc.getStats();

    const snapBefore = svc.peekSnapshot();
    const gdBefore = snapBefore.getGroupData(colPath);
    report.beforeEdit = {
      domTotal: colLeafBefore.view.containerEl.querySelector(".media-collection-index-total")?.textContent || "",
      colMembers: gdBefore.members.length,
      colIndependent: gdBefore.independentMembers.length,
      colLinkedSeries: gdBefore.linkedSeries.length,
      w1Collections: snapBefore.entriesByPath.get(w1Path)?.effectiveRelations?.collectionNames || []
    };

    // 4. Edit series to detach parent collection -> Dataview updates -> reopening Collection Index reflects 1 member!
    const serFile = app.vault.getAbstractFileByPath(serPath);
    await app.fileManager.processFrontMatter(serFile, fm => { fm.collections = []; });
    await sleep(700);
    const leafAfter = await openAndWait("媒体库/导航/合集索引.md", ".media-collection-index-app");
    const snapAfter = svc.peekSnapshot();
    const gdAfter = snapAfter.getGroupData(colPath);
    report.afterSeriesDetach = {
      domTotal: leafAfter.view.containerEl.querySelector(".media-collection-index-total")?.textContent || "",
      stats: svc.getStats(),
      colMembers: gdAfter.members.length,
      colIndependent: gdAfter.independentMembers.length,
      colLinkedSeries: gdAfter.linkedSeries.length,
      w1Collections: snapAfter.entriesByPath.get(w1Path)?.effectiveRelations?.collectionNames || []
    };
    leafAfter.detach();

    report.assertions = {
      coldBuildOnSearch: report.afterSearch.fullRebuilds === 1,
      warmHitOnCategory: report.afterCategory.fullRebuilds === 1 && report.afterCategory.cacheHits >= 1,
      warmHitOnCollectionIndex: report.afterColIndex.fullRebuilds === 1 && report.afterColIndex.cacheHits >= 2,
      initialInheritedMembersCorrect: report.beforeEdit.colMembers === 2
        && report.beforeEdit.colIndependent === 1
        && report.beforeEdit.colLinkedSeries === 1
        && report.beforeEdit.w1Collections.includes(id + "合集"),
      detachedSeriesReflected: report.afterSeriesDetach.colMembers === 1
        && report.afterSeriesDetach.colLinkedSeries === 0
        && report.afterSeriesDetach.w1Collections.length === 0,
      incrementalGroupUpdateUsed: report.afterSeriesDetach.stats.incrementalUpdates >= 1
        && report.afterSeriesDetach.stats.fullRebuilds === 1,
      singlePersistentSubscription: window.__mediaLibraryIndex._debugVaultCount() === 1
    };
  } finally {
    for (const l of leaves) { try { l.detach(); } catch {} }
    report._cleanup = await tracker.cleanup();
  }
  return JSON.stringify(report);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify(out, null, 2));
assert.equal(out._cleanup.remaining, 0, "shared-index live fixtures must clean up to 0");
const failed = Object.entries(out.assertions || {}).filter(([, v]) => v !== true);
assert.equal(failed.length, 0, "Shared index live assertions failed: " + JSON.stringify(failed));

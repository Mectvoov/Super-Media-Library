#!/usr/bin/env node
/**
 * Enforceable Live Obsidian Lifecycle & Memory Regression Suite (Phase 3.3).
 * Verifies D10 (Gallery watcher & detached DOM leak), D11 (Meta Bind mountables in
 * 作品头图 & 合集页), and LifecycleRegistry baseline return across open/close/rename/delete/reopen/split.
 *
 * Strictly requires a disposable Obsidian test vault (created via disposable-vault.js).
 * Uses exact owned-fixture path tracking (never deletes by prefix scan).
 *
 * Usage:
 *   node tests/live/lifecycle-audit.live.js --vault "<DisposableVaultName>" [--vault-path "<Path>"]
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
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

const js = `(async () => {
  ${buildOwnedFixtureTrackerCode()}
  const tracker = createOwnedFixtureTracker(app);
  const id = "SML-TEST-LIFE-" + Date.now();
  const openedLeaves = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, timeout = 10000, step = 60) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const val = await fn();
      if (val) return val;
      await sleep(step);
    }
    return null;
  };
  const countVault = evt => (Array.isArray(app.vault._?.[evt]) ? app.vault._[evt].length : null);
  const mb = app.plugins.getPlugin("obsidian-meta-bind-plugin");
  const countMb = () => (mb?.mb?.mountableManager?.activeMountables?.size ?? null);
  const regStats = () => (window.__mediaLibraryLifecycle?.getStats ? window.__mediaLibraryLifecycle.getStats() : null);

  const makeWork = title => \`---
note_type: media
media_type: movie
media_format: movie
title: \${JSON.stringify(title)}
status: 进行中
current_minutes: 10
runtime_minutes: 100
experience_index: 1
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

## 图库

\\\`\\\`\\\`dataviewjs
await dv.view("媒体库/视图/作品图库")
\\\`\\\`\\\`
\`;

  const makeCollection = title => \`---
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

  const results = {};
  const workPaths = [];
  const renamedPath = "媒体库/作品/" + id + "-1-RENAMED.md";
  const colPath = "媒体库/合集/" + id + "-COL.md";

  try {
    // Baseline snapshot BEFORE opening any test views
    const before = {
      galleryWatchers: window.__mediaLibraryGalleryWatchers?.size || 0,
      vaultModify: countVault("modify"),
      vaultRename: countVault("rename"),
      vaultDelete: countVault("delete"),
      metaBindMountables: countMb(),
      registry: regStats()
    };
    results.before = before;

    // 1. Open and close 4 distinct works with 作品头图 + 作品图库
    let duringPeak = null;
    for (let i = 1; i <= 4; i++) {
      const p = "媒体库/作品/" + id + "-" + i + ".md";
      workPaths.push(p);
      const f = await tracker.createFile(p, makeWork(id + "-" + i));
      await waitFor(() => app.metadataCache.getFileCache(f)?.frontmatter?.note_type);
      const leaf = app.workspace.getLeaf("tab");
      openedLeaves.push(leaf);
      await leaf.openFile(f, { state: { mode: "preview" } });
      await waitFor(() => leaf.view?.containerEl?.querySelector(".markdown-preview-view .media-work-gallery")
        && leaf.view?.containerEl?.querySelector(".markdown-preview-view .media-work-hero"), 10000);
      await sleep(120);
      if (i === 1) {
        duringPeak = {
          galleryWatchers: window.__mediaLibraryGalleryWatchers?.size || 0,
          vaultModify: countVault("modify"),
          metaBindMountables: countMb(),
          registry: regStats()
        };
      }
      leaf.detach();
      await sleep(120);
    }

    // 2. Open and close a collection page (2 Meta Bind mountables: cover + backdrop)
    const cf = await tracker.createFile(colPath, makeCollection(id + "-COL"));
    await waitFor(() => app.metadataCache.getFileCache(cf)?.frontmatter?.note_type);
    const colLeaf = app.workspace.getLeaf("tab");
    openedLeaves.push(colLeaf);
    await colLeaf.openFile(cf, { state: { mode: "preview" } });
    await waitFor(() => colLeaf.view?.containerEl?.querySelector(".markdown-preview-view .media-collection-layout"), 10000);
    await sleep(120);
    const duringCollectionMb = countMb();
    colLeaf.detach();
    await sleep(150);

    // 3. Rename work 1 while open, then close; open work 2 and delete while open
    const leafR = app.workspace.getLeaf("tab");
    openedLeaves.push(leafR);
    await leafR.openFile(app.vault.getAbstractFileByPath(workPaths[0]), { state: { mode: "preview" } });
    await waitFor(() => leafR.view?.containerEl?.querySelector(".markdown-preview-view .media-work-gallery"), 10000);
    await tracker.renameOwned(workPaths[0], renamedPath);
    await sleep(150);
    const retainedAfterRename = Boolean(window.__mediaLibraryGalleryWatchers?.has(workPaths[0]));
    leafR.detach();
    await sleep(120);

    const leafD = app.workspace.getLeaf("tab");
    openedLeaves.push(leafD);
    await leafD.openFile(app.vault.getAbstractFileByPath(workPaths[1]), { state: { mode: "preview" } });
    await waitFor(() => leafD.view?.containerEl?.querySelector(".markdown-preview-view .media-work-gallery"), 10000);
    await tracker.deleteOwned(workPaths[1]);
    await sleep(150);
    const retainedAfterDelete = Boolean(window.__mediaLibraryGalleryWatchers?.has(workPaths[1]));
    leafD.detach();
    await sleep(150);

    // 4. Split-pane same work: both open -> close pane 1 -> pane 2 still active -> close pane 2 -> back to baseline
    const f3 = app.vault.getAbstractFileByPath(workPaths[2]);
    const leafS1 = app.workspace.getLeaf("tab");
    const leafS2 = app.workspace.createLeafBySplit(leafS1, "vertical");
    openedLeaves.push(leafS1, leafS2);
    await Promise.all([
      leafS1.openFile(f3, { state: { mode: "preview" } }),
      leafS2.openFile(f3, { state: { mode: "preview" } })
    ]);
    await waitFor(() => leafS1.view?.containerEl?.querySelector(".markdown-preview-view .media-work-gallery")
      && leafS2.view?.containerEl?.querySelector(".markdown-preview-view .media-work-gallery"), 10000);
    await sleep(120);
    const splitGroup = window.__mediaLibraryGalleryWatchers?.get(workPaths[2]);
    const splitWatcherCount = window.__mediaLibraryGalleryWatchers?.size || 0;
    const splitSubscriberCount = splitGroup?.subscribers?.size || 0;
    const splitModifyDelta = countVault("modify") - before.vaultModify;
    leafS1.detach();
    await sleep(120);
    const afterPane1CloseWatcherAlive = Boolean(window.__mediaLibraryGalleryWatchers?.has(workPaths[2]));
    leafS2.detach();
    await sleep(180);

    const after = {
      galleryWatchers: window.__mediaLibraryGalleryWatchers?.size || 0,
      vaultModify: countVault("modify"),
      vaultRename: countVault("rename"),
      vaultDelete: countVault("delete"),
      metaBindMountables: countMb(),
      registry: regStats()
    };

    results.during = { ...duringPeak, collectionMb: duringCollectionMb, splitWatcherCount, splitSubscriberCount, splitModifyDelta, afterPane1CloseWatcherAlive };
    results.after = after;
    results.deltas = {
      galleryWatchers: after.galleryWatchers - before.galleryWatchers,
      vaultModify: (before.vaultModify !== null && after.vaultModify !== null) ? after.vaultModify - before.vaultModify : null,
      vaultRename: (before.vaultRename !== null && after.vaultRename !== null) ? after.vaultRename - before.vaultRename : null,
      vaultDelete: (before.vaultDelete !== null && after.vaultDelete !== null) ? after.vaultDelete - before.vaultDelete : null,
      metaBindMountables: (before.metaBindMountables !== null && after.metaBindMountables !== null) ? after.metaBindMountables - before.metaBindMountables : null,
      registryScopes: (before.registry && after.registry) ? after.registry.activeScopes - before.registry.activeScopes : null
    };
    results.checks = {
      D10_watchersReturnedToBaseline: results.deltas.galleryWatchers === 0,
      D10_modifyListenersReturnedToBaseline: results.deltas.vaultModify === 0,
      D10_noObsoleteRenameKey: retainedAfterRename === false,
      D10_noObsoleteDeleteKey: retainedAfterDelete === false,
      D10_splitPaneSharedWatcher: splitWatcherCount === 1 && splitSubscriberCount >= 2 && splitModifyDelta <= 3,
      D10_splitPaneSurvivesClosingOne: afterPane1CloseWatcherAlive === true,
      D11_metaBindReturnedToBaseline: results.deltas.metaBindMountables === 0,
      registryReturnedToBaseline: results.deltas.registryScopes === null || results.deltas.registryScopes === 0
    };
  } finally {
    for (const l of openedLeaves) { try { l.detach(); } catch {} }
    tracker.trackGeneratedFilesSinceStart(f => f.path.includes(id));
    results._cleanup = await tracker.cleanup();
  }
  return JSON.stringify(results);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify(out, null, 2));
assert.equal(out._cleanup.remaining, 0, "owned fixture cleanup must leave 0 files");
if (!args["allow-fail"]) {
  const failed = Object.entries(out.checks || {}).filter(([, pass]) => pass !== true);
  assert.equal(failed.length, 0, "Lifecycle audit regression assertions failed: " + JSON.stringify(failed));
}

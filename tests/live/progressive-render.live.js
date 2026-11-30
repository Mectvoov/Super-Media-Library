#!/usr/bin/env node
/**
 * Phase 3.5 Live Progressive Rendering, Cmd+F Flush, Zero-Rebuild Layout Toggle & Partial Review Verification.
 * Runs exclusively against a verified DISPOSABLE Obsidian vault with exact fixture ownership.
 */
const assert = require("node:assert/strict");
const {
  parseCliArgs,
  resolveVaultName,
  resolveObsidianVault,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged,
  evalInObsidian,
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
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const id = "SML-P35-LIVE-" + Date.now();
  const folder = "媒体库/作品/" + id;
  const leaves = [];
  const res = {};
  try {
    await tracker.ensureOwnedFolder(folder);
    for (let start = 0; start < 200; start += 40) {
      const jobs = [];
      for (let i = start; i < Math.min(200, start + 40); i++) {
        const title = i === 199
          ? ("尾部检索针-" + id + "-NEEDLE999")
          : ("渐进渲染测试-" + id + "-" + String(i + 1).padStart(4, "0"));
        const added = i === 199 ? "2020-01-01" : "2026-01-01";
        jobs.push(tracker.createFile(folder + "/W-" + String(i + 1).padStart(4, "0") + ".md", [
          "---",
          "note_type: media",
          "media_type: movie",
          "title: " + JSON.stringify(title),
          "status: 待体验",
          "added_at: " + added,
          "release_date: 2024-06-01",
          "---"
        ].join("\\n") + "\\n"));
      }
      await Promise.all(jobs);
    }

    const dvApi = app.plugins.plugins.dataview?.api;
    for (let i = 0; i < 100; i++) {
      if ((dvApi?.pages('"' + folder + '"')?.length || 0) >= 200) break;
      await sleep(80);
    }
    await sleep(150);

    // 1. Open Search & verify Cmd+F flushes pending tail work NEEDLE999 synchronously into DOM
    window.localStorage.removeItem("media-library-search:" + app.vault.getName());
    const searchLeaf = app.workspace.getLeaf("tab");
    leaves.push(searchLeaf);
    await searchLeaf.openFile(app.vault.getAbstractFileByPath("媒体库/导航/搜索.md"), { state: { mode: "preview" } });
    let grid = null;
    for (let i = 0; i < 120; i++) {
      grid = searchLeaf.view?.containerEl?.querySelector(".media-search-results");
      if (grid && grid.children.length > 0) break;
      await sleep(4);
    }
    res.beforeCmdF = {
      mounted: grid.children.length,
      pending: grid.getAttribute("data-render-pending") === "true",
      needlePresent: grid.textContent.includes("NEEDLE999")
    };
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true }));
    res.afterCmdF = {
      mounted: grid.children.length,
      pending: grid.getAttribute("data-render-pending") === "true",
      needlePresent: grid.textContent.includes("NEEDLE999")
    };
    searchLeaf.detach();
    await sleep(60);

    // Compare the native command on a settled render and during hydration.
    const checkNativeFind = async hydrateFirst => {
      const leaf = app.workspace.getLeaf("tab");
      leaves.push(leaf);
      await leaf.openFile(app.vault.getAbstractFileByPath("媒体库/导航/搜索.md"), { state: { mode: "preview" } });
      app.workspace.setActiveLeaf(leaf, { focus: true });
      let grid;
      for (let i = 0; i < 120; i++) {
        grid = leaf.view?.containerEl?.querySelector(".media-search-results");
        if (grid?.children.length && (!hydrateFirst || !grid.hasAttribute("data-render-pending"))) break;
        await sleep(hydrateFirst ? 16 : 4);
      }
      const pendingBefore = grid?.hasAttribute("data-render-pending");
      const executed = app.commands.executeCommandById("editor:open-search");
      let input;
      for (let i = 0; i < 120; i++) {
        input = leaf.view?.containerEl?.querySelector(".document-search-container input");
        if (input && !grid?.hasAttribute("data-render-pending")) break;
        await sleep(8);
      }
      const focusedAfterOpen = !!input && input.ownerDocument.activeElement === input;
      if (input) {
        input.value = "NEEDLE999";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await sleep(180);
      const active = input?.ownerDocument.activeElement;
      const result = {
        pendingBefore, executed, focusedAfterOpen,
        mounted: grid?.children.length,
        tailPresent: grid?.textContent.includes("NEEDLE999"),
        focusAfterQuery: active === input && !!input,
        activeAfterQuery: active?.className || active?.tagName,
        // Only the tail card contains this needle inside the searched document.
        nativeMatchCounter: input?.closest(".document-search-container")?.innerText.trim()
      };
      leaf.detach();
      return result;
    };
    res.nativeFind = await checkNativeFind(false);
    res.nativeFindSettledControl = await checkNativeFind(true);

    // 2. Open Category (全部作品) & verify poster <-> list toggle preserves exact DOM card identities
    window.localStorage.removeItem("media-library-category:" + app.vault.getName() + ":全部作品");
    const catLeaf = app.workspace.getLeaf("tab");
    leaves.push(catLeaf);
    await catLeaf.openFile(app.vault.getAbstractFileByPath("媒体库/导航/全部作品.md"), { state: { mode: "preview" } });
    let gallery = null;
    for (let i = 0; i < 120; i++) {
      gallery = catLeaf.view?.containerEl?.querySelector(".media-category-gallery");
      if (gallery && gallery.children.length >= 200 && !gallery.getAttribute("data-render-pending")) break;
      await sleep(20);
    }
    const beforeCards = [...gallery.children];
    const listBtn = catLeaf.view.containerEl.querySelector(".media-category-view-switch button[aria-label='列表视图']");
    const gridBtn = catLeaf.view.containerEl.querySelector(".media-category-view-switch button[aria-label='海报视图']");
    const t0 = performance.now();
    listBtn.click();
    void gallery.offsetHeight;
    const switchToListLayoutMs = +(performance.now() - t0).toFixed(3);
    const sameAfterList = gallery.children.length === beforeCards.length
      && beforeCards.every((el, idx) => gallery.children[idx] === el);
    gridBtn.click();
    const sameAfterGrid = gallery.children.length === beforeCards.length
      && beforeCards.every((el, idx) => gallery.children[idx] === el);
    res.categoryToggle = {
      cardCount: beforeCards.length,
      switchToListLayoutMs,
      sameAfterList,
      sameAfterGrid
    };
    catLeaf.detach();
    await sleep(60);

    res.assertions = {
      cmdFMountedAll200: res.afterCmdF.mounted === 200 && res.afterCmdF.pending === false,
      cmdFFoundTailNeedle: res.afterCmdF.needlePresent === true,
      nativeFindStartedPending: res.nativeFind.pendingBefore === true && res.nativeFindSettledControl.pendingBefore === false,
      nativeFindHydratedTail: res.nativeFind.executed && res.nativeFind.mounted === 200 && res.nativeFind.tailPresent,
      nativeFindFocusRetained: res.nativeFind.focusedAfterOpen &&
        res.nativeFind.focusAfterQuery === res.nativeFindSettledControl.focusAfterQuery &&
        res.nativeFind.activeAfterQuery === res.nativeFindSettledControl.activeAfterQuery,
      nativeFindMatchedTail: res.nativeFind.nativeMatchCounter === "1 / 1" &&
        res.nativeFindSettledControl.nativeMatchCounter === "1 / 1",
      categoryZeroRebuildToggle: res.categoryToggle.sameAfterList && res.categoryToggle.sameAfterGrid
    };
  } finally {
    for (const l of leaves) { try { l.detach(); } catch {} }
    res._cleanup = await tracker.cleanup();
  }
  return JSON.stringify(res);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify(out, null, 2));
assert.equal(out._cleanup.remaining, 0);
assert.ok(out.assertions, "live script did not reach assertions");
const failed = Object.entries(out.assertions || {}).filter(([, v]) => v !== true);
assert.equal(failed.length, 0, "Phase 3.5 live progressive assertions failed: " + JSON.stringify(failed));

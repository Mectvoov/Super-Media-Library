#!/usr/bin/env node
/**
 * Live Obsidian Lifecycle & Memory Audit (recovered from Phase 3.0 phase3-lifecycle-audit.js).
 * Measures window.__mediaLibraryGalleryWatchers, app.vault._.modify, and Meta Bind activeMountables
 * across open/close/rename/delete cycles on isolated SML-TEST-LIFE-* fixtures.
 *
 * Usage: node tests/live/lifecycle-audit.live.js --vault "<VaultName>"
 */
const assert = require("node:assert/strict");
const {
  REPO_ROOT,
  resolveVaultName,
  evalInObsidian,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged
} = require("../fixtures/obsidian-harness.js");

const vaultName = resolveVaultName();
const beforeSnap = snapshotProtectedFiles(REPO_ROOT, "SML-TEST-");

const js = `(async () => {
  const id = "SML-TEST-LIFE-" + Date.now();
  const openedLeaves = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, timeout = 8000, step = 60) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const val = await fn();
      if (val) return val;
      await sleep(step);
    }
    return null;
  };
  const countModify = () => (Array.isArray(app.vault._?.modify) ? app.vault._.modify.length : null);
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

  const results = {};
  const paths = [];
  const renamedPath = "媒体库/作品/" + id + "-1-RENAMED.md";
  try {
    const w0 = window.__mediaLibraryGalleryWatchers?.size || 0;
    const m0 = countModify();
    const mb = app.plugins.getPlugin("obsidian-meta-bind-plugin");
    const mb0 = mb?.mb?.mountableManager?.activeMountables?.size ?? null;

    for (let i = 1; i <= 4; i++) {
      const p = "媒体库/作品/" + id + "-" + i + ".md";
      paths.push(p);
      const f = await app.vault.create(p, makeWork(id + "-" + i));
      await waitFor(() => app.metadataCache.getFileCache(f)?.frontmatter?.note_type);
      const leaf = app.workspace.getLeaf("tab");
      openedLeaves.push(leaf);
      await leaf.openFile(f, { state: { mode: "preview" } });
      await waitFor(() => leaf.view?.containerEl?.querySelector(".markdown-preview-view .media-gallery-section"), 8000);
      leaf.detach();
      await sleep(80);
    }

    const w1 = window.__mediaLibraryGalleryWatchers?.size || 0;
    const m1 = countModify();
    const mb1 = mb?.mb?.mountableManager?.activeMountables?.size ?? null;

    await app.fileManager.renameFile(app.vault.getAbstractFileByPath(paths[0]), renamedPath);
    await app.vault.delete(app.vault.getAbstractFileByPath(paths[1]), true);
    await sleep(150);

    results.galleryWatchers = {
      deltaWatchers: w1 - w0,
      deltaModifyListeners: (m0 !== null && m1 !== null) ? (m1 - m0) : null,
      retainedAfterRename: Boolean(window.__mediaLibraryGalleryWatchers?.has(paths[0])),
      retainedAfterDelete: Boolean(window.__mediaLibraryGalleryWatchers?.has(paths[1]))
    };
    results.metaBindMountables = {
      before: mb0,
      after: mb1,
      delta: (mb0 !== null && mb1 !== null) ? (mb1 - mb0) : null
    };

    // Dispose test watchers so running Obsidian stays clean
    for (const p of [...paths, renamedPath]) {
      const fn = window.__mediaLibraryGalleryWatchers?.get(p);
      if (typeof fn === "function") fn();
    }
  } finally {
    for (const l of openedLeaves) { try { l.detach(); } catch {} }
    for (const f of app.vault.getMarkdownFiles().filter(f => f.path.includes(id))) {
      try { await app.vault.delete(f, true); } catch {}
    }
    results._cleanup = { remaining: app.vault.getMarkdownFiles().filter(f => f.path.includes(id)).length };
  }
  return JSON.stringify(results);
})()`;

const out = evalInObsidian(vaultName, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, REPO_ROOT, "SML-TEST-");
assert.equal(out._cleanup.remaining, 0);
console.log(JSON.stringify(out, null, 2));

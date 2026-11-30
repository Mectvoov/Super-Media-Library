#!/usr/bin/env node
/**
 * Live Obsidian Data-Integrity Regression Suite (recovered from Phase 3.0 audit scripts).
 * Covers D1–D9 on isolated SML-TEST-* fixtures with personal-data SHA-256 protection.
 *
 * Usage:
 *   node tests/live/data-integrity.live.js --vault "<VaultName>"
 *   node tests/live/data-integrity.live.js --vault "<VaultName>" --phase 3.2.1|3.2.2|3.2.3|all
 */
const assert = require("node:assert/strict");
const {
  REPO_ROOT,
  parseCliArgs,
  resolveVaultName,
  evalInObsidian,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged
} = require("../fixtures/obsidian-harness.js");

const args = parseCliArgs();
const vaultName = resolveVaultName();
const phase = args.phase || "all";
const beforeSnap = snapshotProtectedFiles(REPO_ROOT, "SML-TEST-");

const js = `(async () => {
  const phase = ${JSON.stringify(phase)};
  const id = "SML-TEST-INT-" + Date.now();
  const results = {};
  const openedLeaves = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, timeout = 10000, step = 70) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const val = await fn();
      if (val) return val;
      await sleep(step);
    }
    return null;
  };
  const readFm = async (p) => {
    const f = app.vault.getAbstractFileByPath(p);
    if (!f) return null;
    let out = null;
    await app.fileManager.processFrontMatter(f, fm => { out = JSON.parse(JSON.stringify(fm)); });
    return out;
  };
  const makeWork = ({ title, type = "tv", format = "series", status = "进行中", currentField = "current_episode", current = 2, totalField = "episode_count", total = 12, collectionsYaml = "collections: []" }) => \`---
note_type: media
media_type: \${type}
media_format: \${format}
title: \${JSON.stringify(title)}
status: \${status}
\${currentField}: \${current}
\${totalField}: \${total}
experience_index: 1
started_at: 2026-01-02
finished_at:
last_activity_at: 2026-11-29
added_at: 2026-01-01
rating: 4
series:
\${collectionsYaml}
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
>
> \\\`\\\`\\\`dataviewjs
> await dv.view("媒体库/视图/作品关系")
> \\\`\\\`\\\`
\`;
  const makeCol = (title, kind = "collection") => \`---
note_type: media_collection
collection_kind: \${kind}
title: \${JSON.stringify(title)}
collections: []
cssclasses:
  - media-library-page
---

\\\`\\\`\\\`dataviewjs
await dv.view("媒体库/视图/合集页")
\\\`\\\`\\\`
\`;
  const createFile = async (p, content) => {
    const f = await app.vault.create(p, content);
    await waitFor(() => app.metadataCache.getFileCache(f)?.frontmatter?.note_type);
    return f;
  };
  const openPreview = async (p, split = false) => {
    const f = app.vault.getAbstractFileByPath(p);
    const leaf = split ? app.workspace.getLeaf("split") : app.workspace.getLeaf("tab");
    openedLeaves.push(leaf);
    await leaf.openFile(f, { state: { mode: "preview" } });
    return leaf;
  };
  const waitProgress = (leaf) => waitFor(() => {
    const pv = leaf.view?.containerEl?.querySelector(".markdown-preview-view");
    const ctrl = pv?.querySelector(".media-progress-control.is-ready");
    return ctrl && ctrl.querySelectorAll("button.media-progress-step").length === 2 ? ctrl : null;
  }, 10000);

  try {
    if (phase === "all" || phase === "3.2.1") {
      // H1: Simultaneous detail+detail completion
      const p1 = "媒体库/作品/" + id + "-H1.md";
      await createFile(p1, makeWork({ title: id + "-H1", current: 12, total: 12 }));
      const lA = await openPreview(p1, false);
      const lB = await openPreview(p1, true);
      const cA = await waitProgress(lA), cB = await waitProgress(lB);
      let createAttempts = 0, createErrors = [];
      const origCreate = app.vault.create.bind(app.vault);
      app.vault.create = async function(path, data, opts) {
        if (path.includes(id + "-H1")) { createAttempts++; await sleep(50); }
        try { return await origCreate(path, data, opts); }
        catch (err) { if (path.includes(id + "-H1")) createErrors.push(String(err.message || err)); throw err; }
      };
      try {
        cA.querySelector("button.media-progress-complete").click();
        cB.querySelector("button.media-progress-complete").click();
        await sleep(1100);
      } finally { app.vault.create = origCreate; }
      const h1Files = app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/") && f.path.includes(id + "-H1"));
      results.D6_detail_simultaneous_complete = { createAttempts, createErrors, historyFileCount: h1Files.length, pass: createErrors.length === 0 && h1Files.length === 1 };
      lA.detach(); lB.detach();

      // H2: Cross-directory same-name collision
      const subDir = "媒体库/作品/" + id + "-sub";
      await app.vault.createFolder(subDir);
      const pA = "媒体库/作品/" + id + "-SAME.md";
      const pB = subDir + "/" + id + "-SAME.md";
      await createFile(pA, makeWork({ title: id + "-ROOT", current: 12, total: 12 }));
      await createFile(pB, makeWork({ title: id + "-SUB", current: 12, total: 12 }));
      const l1 = await openPreview(pA, false);
      const ctrl1 = await waitProgress(l1);
      ctrl1.querySelector("button.media-progress-complete").click();
      await sleep(800);
      const l2 = await openPreview(pB, false);
      const ctrl2 = await waitProgress(l2);
      ctrl2.querySelector("button.media-progress-complete").click();
      await sleep(800);
      const h2Files = app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/") && f.path.includes(id + "-SAME"));
      const works = [];
      for (const hf of h2Files) works.push((await readFm(hf.path)).work);
      results.D7_cross_dir_collision = {
        historyFileCount: h2Files.length,
        works,
        pass: h2Files.length === 2 && works.some(w => String(w).includes(id + "-ROOT")) && works.some(w => String(w).includes(id + "-SUB"))
      };
      l1.detach(); l2.detach();
    }

    if (phase === "all" || phase === "3.2.2") {
      // D1: detail + detail concurrent +
      const p = "媒体库/作品/" + id + "-P1.md";
      await createFile(p, makeWork({ title: id + "-P1", current: 2, total: 12 }));
      const lA = await openPreview(p, false), lB = await openPreview(p, true);
      const cA = await waitProgress(lA), cB = await waitProgress(lB);
      cA.querySelectorAll("button.media-progress-step")[1].click();
      cB.querySelectorAll("button.media-progress-step")[1].click();
      await sleep(700);
      const fm1 = await readFm(p);
      results.D1_detail_detail_step = { actual: fm1.current_episode, expected: 4, pass: fm1.current_episode === 4 };
      lA.detach(); lB.detach();

      // D2: home + detail concurrent +
      const p2 = "媒体库/作品/" + id + "-P2.md";
      await createFile(p2, makeWork({ title: id + "-P2", current: 2, total: 12 }));
      app.workspace.trigger("dataview:refresh-views");
      await sleep(350);
      const lH = await openPreview("媒体库/首页.md", false), lD = await openPreview(p2, true);
      const cD = await waitProgress(lD);
      const homeRow = await waitFor(() => {
        const pv = lH.view?.containerEl?.querySelector(".markdown-preview-view");
        const more = pv?.querySelector(".media-home-resume-more");
        if (more) more.open = true;
        return [...(pv?.querySelectorAll(".media-home-active-item") || [])].find(el => el.textContent.includes(id + "-P2"));
      }, 10000);
      homeRow.querySelector(".media-home-progress-action").click();
      cD.querySelectorAll("button.media-progress-step")[1].click();
      await sleep(700);
      const fm2 = await readFm(p2);
      results.D2_home_detail_step = { actual: fm2.current_episode, expected: 4, pass: fm2.current_episode === 4 };
      lH.detach(); lD.detach();

      // D3: stale total + stale experience_index
      const p3 = "媒体库/作品/" + id + "-P3.md";
      const f3 = await createFile(p3, makeWork({ title: id + "-P3", current: 2, total: 12 }));
      const l3 = await openPreview(p3, false);
      const c3 = await waitProgress(l3);
      await app.fileManager.processFrontMatter(f3, fm => { fm.episode_count = 24; fm.experience_index = 2; fm.current_episode = 0; });
      await sleep(200);
      const inp3 = c3.querySelector("input.media-progress-number");
      inp3.value = "18";
      inp3.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(600);
      const fm3 = await readFm(p3);
      results.D3_stale_index_guard = { actualIndex: fm3.experience_index, actualEpisode: fm3.current_episode, pass: fm3.experience_index === 2 && fm3.current_episode === 0 };
      l3.detach();

      // D4: stale control on paused work
      const p4 = "媒体库/作品/" + id + "-P4.md";
      const f4 = await createFile(p4, makeWork({ title: id + "-P4", current: 5, total: 12 }));
      const l4 = await openPreview(p4, false);
      const c4 = await waitProgress(l4);
      await app.fileManager.processFrontMatter(f4, fm => { fm.status = "暂停"; });
      await sleep(200);
      c4.querySelectorAll("button.media-progress-step")[1].click();
      await sleep(600);
      const fm4 = await readFm(p4);
      results.D4_paused_guard = { status: fm4.status, episode: fm4.current_episode, pass: fm4.current_episode === 5 };
      l4.detach();

      // D5: stale media_format mismatch
      const p5 = "媒体库/作品/" + id + "-P5.md";
      const f5 = await createFile(p5, makeWork({ title: id + "-P5", type: "documentary", format: "movie", currentField: "current_minutes", current: 30, totalField: "runtime_minutes", total: 90 }));
      const l5 = await openPreview(p5, false);
      const c5 = await waitProgress(l5);
      await app.fileManager.processFrontMatter(f5, fm => { fm.media_format = "series"; fm.episode_count = 6; fm.current_episode = 1; });
      await sleep(200);
      c5.querySelectorAll("button.media-progress-step")[1].click();
      await sleep(600);
      const fm5 = await readFm(p5);
      results.D5_format_guard = { currentMinutes: fm5.current_minutes, currentEpisode: fm5.current_episode, pass: fm5.current_minutes === 30 && fm5.current_episode === 1 };
      l5.detach();
    }

    if (phase === "all" || phase === "3.2.3") {
      const colA = "媒体库/合集/" + id + "-COLA.md";
      const colB = "媒体库/合集/" + id + "-COLB.md";
      const colC = "媒体库/合集/" + id + "-COLC.md";
      const w1 = "媒体库/作品/" + id + "-R1.md";
      const w2 = "媒体库/作品/" + id + "-R2.md";
      await createFile(colA, makeCol(id + "-COLA"));
      await createFile(colB, makeCol(id + "-COLB"));
      await createFile(colC, makeCol(id + "-COLC"));
      const fw1 = await createFile(w1, makeWork({ title: id + "-R1", collectionsYaml: 'collections:\\n  - "[[' + id + '-COLA]]"' }));
      await createFile(w2, makeWork({ title: id + "-R2" }));
      app.workspace.trigger("dataview:refresh-views");
      await sleep(300);

      const lR = await openPreview(w1, false);
      const relEd = await waitFor(() => lR.view?.containerEl?.querySelector(".markdown-preview-view .media-work-relations-editor"), 10000);
      await app.fileManager.processFrontMatter(fw1, fm => { fm.collections = ["[[" + id + "-COLA]]", "[[" + id + "-COLB]]"]; });
      await sleep(150);

      let qCalls = 0;
      const origRun = window.__mediaLibraryDomain.runFileWrite;
      const origMulti = window.__mediaLibraryDomain.runMultiFileWrite;
      window.__mediaLibraryDomain.runFileWrite = function(...a) { qCalls++; return origRun.apply(this, a); };
      window.__mediaLibraryDomain.runMultiFileWrite = function(...a) { qCalls++; return origMulti.apply(this, a); };
      try {
        relEd.querySelectorAll("button.media-work-relation-action")[1].click();
        const optC = await waitFor(() => [...document.querySelectorAll(".media-work-relation-option")].find(e => e.textContent.includes(id + "-COLC")), 4000);
        optC.click();
        await sleep(500);
      } finally {
        window.__mediaLibraryDomain.runFileWrite = origRun;
        window.__mediaLibraryDomain.runMultiFileWrite = origMulti;
      }
      const fmCol = await readFm(w1);
      results.D8_relation_queue_and_merge = {
        queueCalls: qCalls,
        collections: fmCol.collections,
        pass: qCalls > 0 && JSON.stringify(fmCol.collections).includes(id + "-COLB") && JSON.stringify(fmCol.collections).includes(id + "-COLC")
      };

      // D9: conditional rollback
      const origPFM = app.fileManager.processFrontMatter.bind(app.fileManager);
      let injected = false;
      app.fileManager.processFrontMatter = async function(file, fn, opts) {
        if (!injected && file.path === w2) {
          injected = true;
          await origPFM(fw1, fm => { fm.related = [...(Array.isArray(fm.related) ? fm.related : []), "[[" + id + "-CONCURRENT]]"]; });
          throw new Error("INJECTED_R2_FAIL");
        }
        return origPFM(file, fn, opts);
      };
      try {
        relEd.querySelectorAll("button.media-work-relation-action")[2].click();
        const optW2 = await waitFor(() => [...document.querySelectorAll(".media-work-relation-option")].find(e => e.textContent.includes(id + "-R2")), 4000);
        optW2.click();
        await sleep(600);
      } finally {
        app.fileManager.processFrontMatter = origPFM;
        document.querySelectorAll(".media-work-relation-overlay").forEach(el => el.remove());
      }
      const fmRb = await readFm(w1);
      results.D9_conditional_rollback = {
        relatedAfterRollback: fmRb.related,
        pass: JSON.stringify(fmRb.related).includes(id + "-CONCURRENT")
      };
      lR.detach();
    }
  } finally {
    for (const leaf of openedLeaves) { try { leaf.detach(); } catch {} }
    document.querySelectorAll(".media-work-relation-overlay, .media-collection-add-overlay").forEach(el => el.remove());
    const leftover = app.vault.getMarkdownFiles().filter(f => f.path.includes(id));
    for (const f of leftover) { try { await app.vault.delete(f, true); } catch {} }
    const subFolder = app.vault.getAbstractFileByPath("媒体库/作品/" + id + "-sub");
    if (subFolder) { try { await app.vault.delete(subFolder, true); } catch {} }
    results._cleanup = { remaining: app.vault.getMarkdownFiles().filter(f => f.path.includes(id)).length };
  }
  return JSON.stringify(results);
})()`;

const out = evalInObsidian(vaultName, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, REPO_ROOT, "SML-TEST-");
console.log(JSON.stringify(out, null, 2));
assert.equal(out._cleanup.remaining, 0, "residual fixtures must be 0");
if (!args["allow-fail"]) {
  const failed = Object.entries(out).filter(([k, v]) => !k.startsWith("_") && v && v.pass === false);
  assert.equal(failed.length, 0, "Failed live integrity checks: " + JSON.stringify(failed));
}

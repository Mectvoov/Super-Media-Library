#!/usr/bin/env node
/**
 * Tier A: Live Obsidian End-to-End Scale Benchmark (100 / 500 / 1,000 works).
 * Recovered from Phase 3.0 scratch/phase3-bench-live.js with CLI flags & personal-data guard.
 * Recommended to run against a disposable Obsidian vault (`--vault`).
 *
 * Usage: node tests/bench/obsidian-live.bench.js --vault "<VaultName>" --scale 100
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
const scale = Number(args.scale || 100);
const beforeSnap = snapshotProtectedFiles(REPO_ROOT, "SML-BENCH");

const js = `(async () => {
  const N = ${scale};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, timeout = 20000, step = 40) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); }
    return null;
  };
  const stats = arr => {
    const s = [...arr].sort((a, b) => a - b), n = s.length;
    const median = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
    const p95 = s[Math.min(n - 1, Math.ceil(n * 0.95) - 1)];
    return { count: n, coldMs: +arr[0].toFixed(2), medianMs: +median.toFixed(2), p95Ms: +p95.toFixed(2) };
  };
  const ensureFolder = async p => {
    let cur = "";
    for (const part of p.split("/").filter(Boolean)) {
      cur = cur ? cur + "/" + part : part;
      if (!app.vault.getAbstractFileByPath(cur)) { try { await app.vault.createFolder(cur); } catch {} }
    }
  };
  const deleteTree = async p => { const f = app.vault.getAbstractFileByPath(p); if (f) try { await app.vault.delete(f, true); } catch {} };
  const benchFolders = ["媒体库/作品/SML-BENCH", "媒体库/合集/SML-BENCH", "媒体库/记录/SML-BENCH"];
  for (const f of benchFolders) await deleteTree(f);

  const openedLeaves = [];
  const results = { scale: N };
  try {
    for (const f of benchFolders) await ensureFolder(f);
    const TYPES = ["movie", "tv", "anime", "book", "game"];
    const STATUSES = ["已完成", "已完成", "待体验", "进行中", "暂停"];
    for (let start = 0; start < N; start += 25) {
      const jobs = [];
      for (let i = start; i < Math.min(N, start + 25); i++) {
        const type = TYPES[i % TYPES.length];
        const status = STATUSES[i % STATUSES.length];
        const p = "媒体库/作品/SML-BENCH/SML-BENCH-" + String(i + 1).padStart(5, "0") + ".md";
        jobs.push(app.vault.create(p, [
          "---", "note_type: media", "media_type: " + type, "media_format: " + (type === "tv" || type === "anime" ? "series" : type),
          'title: "合成基准测试作品 #' + (i + 1) + '"', "status: " + status, "experience_index: 1",
          "added_at: 2026-01-01", "release_date: 2024-01-01", "cssclasses: [media-library-note]", "---"
        ].join("\\n")));
      }
      await Promise.all(jobs);
    }
    const dvApi = app.plugins.plugins.dataview?.api;
    await waitFor(() => (dvApi?.pages('"媒体库/作品/SML-BENCH"')?.length || 0) >= N, 30000, 100);

    const measureOpen = async (notePath, sel, runs = 5) => {
      const times = []; let dom = 0;
      const f = app.vault.getAbstractFileByPath(notePath);
      for (let r = 0; r < runs; r++) {
        const leaf = app.workspace.getLeaf("tab"); openedLeaves.push(leaf);
        const t0 = performance.now();
        await leaf.openFile(f, { state: { mode: "preview" } });
        const pv = await waitFor(() => {
          const el = leaf.view?.containerEl?.querySelector(".markdown-preview-view");
          return el?.querySelector(sel) ? el : null;
        }, 20000, 16);
        times.push(performance.now() - t0);
        if (pv) dom = pv.querySelectorAll("*").length;
        leaf.detach();
        await sleep(60);
      }
      return { ...stats(times), domElements: dom };
    };

    results.homepage = await measureOpen("媒体库/首页.md", ".media-home-backlog-grid", 5);
    results.searchOpen = await measureOpen("媒体库/导航/搜索.md", ".media-search-card", 5);
    results.categoryAllOpen = await measureOpen("媒体库/导航/全部作品.md", ".media-category-card", 5);
  } finally {
    for (const l of openedLeaves) { try { l.detach(); } catch {} }
    for (const f of benchFolders) await deleteTree(f);
    app.workspace.trigger("dataview:refresh-views");
    await sleep(200);
    results._cleanup = { remaining: app.vault.getFiles().filter(f => f.path.includes("SML-BENCH")).length };
  }
  return JSON.stringify(results);
})()`;

const out = evalInObsidian(vaultName, js, 180000);
assertProtectedFilesUnchanged(beforeSnap, REPO_ROOT, "SML-BENCH");
assert.equal(out._cleanup.remaining, 0);
console.log(JSON.stringify(out, null, 2));

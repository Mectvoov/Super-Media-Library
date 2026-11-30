#!/usr/bin/env node
/**
 * Tier B: Production-Algorithm Scale Benchmark (100 / 500 / 1,000 / 5,000 / 10,000 works).
 * Recovered from Phase 3.0 scratch/phase3-bench-scale.js with zero hardcoded machine paths.
 * Completely isolated from any Obsidian Vault.
 *
 * Usage: node tests/bench/algorithm-scale.bench.js
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");
const { TYPES, TYPE_META, generateSyntheticDataset } = require("../fixtures/factory.js");

const REPO_ROOT = path.resolve(__dirname, "../..");

function loadProductionControllers() {
  const queryCode = fs.readFileSync(path.join(REPO_ROOT, "媒体库/视图/查询/view.js"), "utf8");
  const healthCode = fs.readFileSync(path.join(REPO_ROOT, "媒体库/视图/健康规则/view.js"), "utf8");
  const sandbox = {
    window: { localStorage: { getItem: () => null, setItem: () => {} }, setTimeout, clearTimeout },
    console, Map, Set, WeakMap, Array, Object, Number, String, Boolean, Math, Date, JSON, RegExp, Error, Promise
  };
  vm.createContext(sandbox);
  vm.runInContext(queryCode, sandbox);
  vm.runInContext(healthCode, sandbox);
  return { query: sandbox.window.__mediaLibraryQuery, health: sandbox.window.__mediaLibraryHealth };
}

function runSearchFilterSort(entries, queryCtrl, state) {
  const numberFrom = v => typeof v === "number" ? (Number.isFinite(v) ? v : 0) : Number(String(v ?? "").replaceAll(",", "").match(/\d+(?:\.\d+)?/)?.[0] || 0);
  const timestamp = v => !v ? 0 : (typeof v.toMillis === "function" ? v.toMillis() : (Number.isNaN(Date.parse(String(v))) ? 0 : Date.parse(String(v))));
  const titleFor = page => page.title || page.file.name;
  const matchesNonType = entry => {
    const { page } = entry;
    if (state.status !== "all" && page.status !== state.status) return false;
    const rating = numberFrom(page.rating);
    if (state.rating === "high" && rating < 4) return false;
    if (state.rating === "rated" && rating <= 0) return false;
    if (state.rating === "unrated" && rating > 0) return false;
    if (state.favorite && page.favorite !== true) return false;
    return queryCtrl.matches(entry, state.query);
  };
  const relevance = entry => {
    if (!state.query) return 0;
    const full = state.query, terms = full.split(" ").filter(Boolean);
    const scoreValues = (items, exact, prefix, contains) => {
      let best = 0;
      for (const item of items) {
        if (item === full) best = Math.max(best, exact);
        else if (item.startsWith(full)) best = Math.max(best, prefix);
        else if (item.includes(full)) best = Math.max(best, contains);
        for (const term of terms) {
          if (item === term) best = Math.max(best, exact * 0.7);
          else if (item.startsWith(term)) best = Math.max(best, prefix * 0.7);
          else if (item.includes(term)) best = Math.max(best, contains * 0.7);
        }
      }
      return best;
    };
    return scoreValues(entry.sections.titles, 120, 90, 64)
      + scoreValues(entry.sections.people, 48, 38, 28)
      + scoreValues(entry.sections.relations, 42, 32, 24)
      + scoreValues(entry.sections.categories, 26, 20, 14)
      + scoreValues(entry.sections.identifiers, 22, 16, 12);
  };
  const compareEntries = (left, right) => {
    const a = left.page, b = right.page;
    if (state.sort === "relevance" && state.query) return relevance(right) - relevance(left) || titleFor(a).localeCompare(titleFor(b), "zh-CN");
    if (state.sort === "title") return titleFor(a).localeCompare(titleFor(b), "zh-CN");
    return timestamp(b.added_at) - timestamp(a.added_at) || timestamp(b.file.mtime) - timestamp(a.file.mtime);
  };
  const candidates = entries.filter(matchesNonType);
  const visible = candidates.filter(e => state.type === "all" || e.page.media_type === state.type).sort(compareEntries);
  const counts = {};
  for (const key of ["all", ...TYPES]) counts[key] = key === "all" ? candidates.length : candidates.filter(e => e.page.media_type === key).length;
  return { visibleCount: visible.length, counts };
}

function runCollectionIndexAllGroups(allWorks, collections, series) {
  const toArray = v => !v ? [] : Array.isArray(v) ? v : [v];
  const linkPath = v => !v ? "" : String(v.path ?? v).replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].replace(/\.md$/i, "");
  const pointsTo = (value, targetPage) => {
    const target = linkPath(value);
    if (!target || !targetPage?.file) return false;
    const pagePath = targetPage.file.path.replace(/\.md$/i, "");
    return target === pagePath || target === targetPage.file.name || target.endsWith(`/${targetPage.file.name}`);
  };
  const releaseDateValue = v => !v ? "\uffff" : String(v);
  const titleOf = p => p?.title || p?.file?.name || "未命名";
  const sortByTitle = (l, r) => titleOf(l).localeCompare(titleOf(r), "zh-Hans-CN");
  const sortWorks = items => [...items].sort((l, r) => releaseDateValue(l.release_date).localeCompare(releaseDateValue(r.release_date)) || sortByTitle(l, r));
  const uniqueWorks = items => [...new Map(items.map(item => [item.file.path, item])).values()];

  const dataCache = new Map();
  const dataFor = group => {
    if (dataCache.has(group.file.path)) return dataCache.get(group.file.path);
    if (group.collection_kind === "series") {
      const members = sortWorks(allWorks.filter(w => pointsTo(w.series, group)));
      const parentCollections = collections.filter(c => toArray(group.collections).some(v => pointsTo(v, c)));
      const data = { members, parentCollections, linkedSeries: [], independentMembers: members };
      dataCache.set(group.file.path, data);
      return data;
    }
    const linkedSeries = series.filter(s => toArray(s.collections).some(v => pointsTo(v, group)));
    const directMembers = allWorks.filter(w => toArray(w.collections).some(v => pointsTo(v, group)));
    const inheritedMembers = linkedSeries.flatMap(s => allWorks.filter(w => pointsTo(w.series, s)));
    const members = sortWorks(uniqueWorks([...directMembers, ...inheritedMembers]));
    const data = { members, parentCollections: [], linkedSeries };
    dataCache.set(group.file.path, data);
    return data;
  };
  let totalMembers = 0;
  for (const g of [...collections, ...series]) totalMembers += dataFor(g).members.length;
  return { groupCount: collections.length + series.length, totalMembers };
}

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const n = s.length;
  const median = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  const p95 = s[Math.min(n - 1, Math.ceil(n * 0.95) - 1)];
  return { coldMs: +samples[0].toFixed(2), medianMs: +median.toFixed(2), p95Ms: +p95.toFixed(2) };
}

function measure(fn, runs) {
  const times = [];
  for (let i = 0; i < runs; i++) { const t0 = performance.now(); fn(); times.push(performance.now() - t0); }
  return stats(times);
}

const { query, health } = loadProductionControllers();
const SCALES = [100, 500, 1000, 5000, 10000];
const report = { nodeVersion: process.version, scales: {} };
for (const N of SCALES) {
  const ds = generateSyntheticDataset(N);
  const runs = N <= 1000 ? 11 : N === 5000 ? 5 : 3;
  let entries = null;
  report.scales[N] = {
    searchIndexBuild: measure(() => { entries = query.createIndex(ds.works, ds.groups, TYPE_META); }, runs),
    searchQuerySort: measure(() => runSearchFilterSort(entries, query, { query: query.normalize("星际 科幻"), type: "all", status: "all", rating: "all", favorite: false, sort: "relevance" }), runs),
    collectionIndexResolution: measure(() => runCollectionIndexAllGroups(ds.works, ds.collections, ds.series), N >= 5000 ? 3 : runs),
    healthInspect: measure(() => health.inspect(ds.works, ds.records), runs)
  };
}
console.log(JSON.stringify(report, null, 2));

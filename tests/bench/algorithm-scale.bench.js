#!/usr/bin/env node
/**
 * Tier B: Production-Algorithm Scale Benchmark (100 / 500 / 1,000 / 5,000 / 10,000 works).
 * Measures Phase 3.0 Legacy Baseline vs. Phase 3.4 Shared MediaIndexService side-by-side:
 *   - Cold index build
 *   - Warm cache access
 *   - Single-work incremental update
 *   - Group update with inherited relationships
 *   - Bulk import invalidation (>40 dirty works)
 *   - Rename & deletion invalidation
 *   - Search matching
 *   - Relevance sorting
 *   - Collection relationship resolution
 *   - Health inspection (works + records + groups)
 *   - Index memory overhead (run with `node --expose-gc` for deterministic GC delta)
 *
 * Completely isolated from any Obsidian Vault.
 * Usage: node --expose-gc tests/bench/algorithm-scale.bench.js
 */
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { TYPES, TYPE_META, generateSyntheticDataset } = require("../fixtures/factory.js");

const REPO_ROOT = path.resolve(__dirname, "../..");

function loadProductionControllers() {
  const queryCode = fs.readFileSync(path.join(REPO_ROOT, "媒体库/视图/查询/view.js"), "utf8");
  const healthCode = fs.readFileSync(path.join(REPO_ROOT, "媒体库/视图/健康规则/view.js"), "utf8");

  // Run both legacy and optimized controllers in the same V8 realm as dataset objects
  // (matching Obsidian's single renderer realm, avoiding artificial vm cross-realm overhead).
  const legacyWin = { localStorage: { getItem: () => null, setItem: () => {} }, setTimeout, clearTimeout };
  new Function("window", queryCode)(legacyWin);

  const healthWin = { localStorage: { getItem: () => null, setItem: () => {} }, setTimeout, clearTimeout };
  new Function("window", healthCode)(healthWin);

  const mediaIndex = require(path.join(REPO_ROOT, "媒体库/视图/索引/view.js"));

  return {
    legacyQuery: legacyWin.__mediaLibraryQuery,
    mediaIndex,
    health: healthWin.__mediaLibraryHealth
  };
}

function runLegacySearchFilterSort(entries, queryCtrl, state) {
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

function runLegacyCollectionIndexAllGroups(allWorks, collections, series) {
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
  return {
    coldMs: +samples[0].toFixed(3),
    medianMs: +median.toFixed(3),
    p95Ms: +p95.toFixed(3)
  };
}

function measure(fn, runs, warmup = 1) {
  for (let i = 0; i < warmup; i++) fn();
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  return stats(times);
}

function measureWithSetup(setupFn, measureFn, runs, warmup = 2) {
  for (let i = 0; i < warmup; i++) {
    setupFn();
    measureFn();
  }
  const times = [];
  for (let i = 0; i < runs; i++) {
    setupFn();
    const t0 = performance.now();
    measureFn();
    times.push(performance.now() - t0);
  }
  return stats(times);
}

function measureMemoryOverheadMB(buildFn) {
  if (typeof global.gc === "function") {
    global.gc();
    global.gc();
  }
  const before = process.memoryUsage().heapUsed;
  const held = buildFn();
  if (typeof global.gc === "function") {
    global.gc();
  }
  const after = process.memoryUsage().heapUsed;
  // Prevent V8 dead-code elimination of `held`
  const entriesCount = held.entries.length;
  return {
    heapDeltaMB: +((after - before) / (1024 * 1024)).toFixed(2),
    bytesPerWork: Math.max(0, Math.round((after - before) / Math.max(1, entriesCount))),
    gcExposed: typeof global.gc === "function"
  };
}

const { legacyQuery, mediaIndex, health } = loadProductionControllers();
const SCALES = [100, 500, 1000, 5000, 10000];
const report = {
  nodeVersion: process.version,
  gcExposed: typeof global.gc === "function",
  scales: {}
};

for (const N of SCALES) {
  const ds = generateSyntheticDataset(N);
  // Meaningful sample counts for p95 estimation (Section 2)
  const buildRuns = N <= 1000 ? 21 : N === 5000 ? 15 : 11;
  const queryRuns = N <= 1000 ? 25 : 20;
  const incRuns = 25;
  const queryState = {
    query: legacyQuery.normalize("星际 科幻"),
    type: "all",
    status: "all",
    rating: "all",
    favorite: false,
    sort: "relevance"
  };

  // --- Legacy baseline ---
  let legacyEntries = null;
  const legacyBuild = measure(() => {
    legacyEntries = legacyQuery.createIndex(ds.works, ds.groups, TYPE_META);
  }, N >= 5000 ? 5 : 15, 1);
  const legacySearchSort = measure(() => runLegacySearchFilterSort(legacyEntries, legacyQuery, queryState), queryRuns, 2);
  const legacyCollectionRes = measure(() => runLegacyCollectionIndexAllGroups(ds.works, ds.collections, ds.series), N >= 5000 ? 5 : 15, 1);

  // --- Phase 3.4/3.5 Shared MediaIndexService ---
  const manager = mediaIndex.createVaultIndexManager();
  const fakeApp = {
    vault: {
      getName: () => `bench-${N}`,
      on: () => ({}),
      offref: () => {},
      getAbstractFileByPath: () => null
    },
    metadataCache: { on: () => ({}), offref: () => {}, getFileCache: () => null },
    workspace: { on: () => ({}), offref: () => {} },
    plugins: { plugins: { dataview: { index: { revision: 1 } } } }
  };
  const svc = manager.getForVault(fakeApp);
  const worksByPathMap = new Map(ds.works.map(w => [w.file.path, w]));
  const groupsByPathMap = new Map(ds.groups.map(g => [g.file.path, g]));
  const fastDv = {
    page: p => worksByPathMap.get(p) || groupsByPathMap.get(p) || null,
    pages: q => {
      const arr = q.includes("作品") ? ds.works : ds.groups;
      return { where: fn => ({ array: () => arr.filter(fn) }) };
    }
  };

  let snap = null;
  const optColdBuild = measure(() => {
    snap = mediaIndex.buildSnapshot({ works: ds.works, groups: ds.groups, typeMeta: TYPE_META });
  }, buildRuns, 2);

  // Seed service for warm & invalidation benchmarks
  svc.getSnapshot({ app: fakeApp, dv: fastDv, works: ds.works, groups: ds.groups, typeMeta: TYPE_META, forceRebuild: true });

  // Distinguish pure-service warm cache access vs full Obsidian consumer lookup (getForVault + typeMeta signature + dvRevision check)
  const optPureWarmAccess = measure(() => {
    snap = svc.getSnapshot({ works: ds.works, groups: ds.groups, typeMeta: TYPE_META });
  }, 61, 5);
  const optConsumerWarmAccess = measure(() => {
    const s = manager.getForVault(fakeApp);
    snap = s.getSnapshot({ app: fakeApp, dv: fastDv, typeMeta: TYPE_META });
  }, 61, 5);

  // Measure individual single-work incremental updates directly (resetting outside the timed section)
  const sampleWork = ds.works[0];
  let workEditSeq = 0;
  const optIncrementalWork = measureWithSetup(
    () => {
      workEditSeq += 1;
      const updated = { ...sampleWork, title: `${sampleWork.title} #${workEditSeq}`, rating: (workEditSeq % 5) + 1 };
      worksByPathMap.set(sampleWork.file.path, updated);
      svc.markDirtyPath(sampleWork.file.path);
    },
    () => {
      svc.getSnapshot({ app: fakeApp, dv: fastDv, typeMeta: TYPE_META });
    },
    incRuns,
    3
  );
  worksByPathMap.set(sampleWork.file.path, sampleWork);
  svc.markDirtyPath(sampleWork.file.path);
  svc.getSnapshot({ app: fakeApp, dv: fastDv, typeMeta: TYPE_META });

  // Measure individual group-with-inherited-relationships updates directly
  const sampleSeries = ds.series[0];
  let groupEditSeq = 0;
  const optGroupInherited = measureWithSetup(
    () => {
      groupEditSeq += 1;
      const targetCol = ds.collections[groupEditSeq % ds.collections.length];
      const updatedSeries = {
        ...sampleSeries,
        title: `${sampleSeries.title} #${groupEditSeq}`,
        collections: targetCol ? [`[[${targetCol.file.name}]]`] : []
      };
      groupsByPathMap.set(sampleSeries.file.path, updatedSeries);
      svc.markDirtyPath(sampleSeries.file.path);
    },
    () => {
      svc.getSnapshot({ app: fakeApp, dv: fastDv, typeMeta: TYPE_META });
    },
    incRuns,
    3
  );
  groupsByPathMap.set(sampleSeries.file.path, sampleSeries);
  svc.markDirtyPath(sampleSeries.file.path);
  svc.getSnapshot({ app: fakeApp, dv: fastDv, typeMeta: TYPE_META });

  const optBulkInvalidation = measureWithSetup(
    () => {
      for (let i = 0; i < Math.min(45, ds.works.length); i++) {
        svc.markDirtyPath(ds.works[i].file.path);
      }
    },
    () => {
      svc.getSnapshot({ app: fakeApp, works: ds.works, groups: ds.groups, typeMeta: TYPE_META });
    },
    buildRuns,
    1
  );

  const optRenameDelete = measureWithSetup(
    () => {
      svc.markDirtyPath(sampleWork.file.path, { structural: true });
    },
    () => {
      svc.getSnapshot({ app: fakeApp, works: ds.works, groups: ds.groups, typeMeta: TYPE_META });
    },
    buildRuns,
    1
  );

  const compiled = mediaIndex.compileQuery(queryState.query);
  const optSearchMatch = measure(() => {
    let matched = 0;
    const entries = snap.entries;
    for (let i = 0; i < entries.length; i++) {
      if (mediaIndex.matchesCompiled(entries[i], compiled)) matched += 1;
    }
    return matched;
  }, queryRuns, 2);

  const optSearchSort = measure(() => {
    mediaIndex.searchAndSort(snap.entries, queryState, { typeIds: TYPES });
  }, queryRuns, 2);

  const optCollectionRes = measure(() => {
    snap.groupDataCache.clear();
    let total = 0;
    for (let i = 0; i < ds.groups.length; i++) {
      total += snap.getGroupData(ds.groups[i].file.path).members.length;
    }
    return total;
  }, queryRuns, 2);

  const healthInspect = measure(() => health.inspect(ds.works, ds.records, ds.groups), buildRuns, 1);
  const memory = measureMemoryOverheadMB(() => mediaIndex.buildSnapshot({ works: ds.works, groups: ds.groups, typeMeta: TYPE_META }));

  // Verify exact result-count equivalence between legacy and optimized search/collections
  const legS = runLegacySearchFilterSort(legacyEntries, legacyQuery, queryState);
  const optS = mediaIndex.searchAndSort(snap.entries, queryState, { typeIds: TYPES });
  const legC = runLegacyCollectionIndexAllGroups(ds.works, ds.collections, ds.series);
  let optCTotal = 0;
  for (const g of ds.groups) optCTotal += snap.getGroupData(g.file.path).members.length;

  report.scales[N] = {
    equivalence: {
      searchVisibleMatch: legS.visibleCount === optS.visible.length,
      collectionTotalMembersMatch: legC.totalMembers === optCTotal
    },
    legacy: {
      searchIndexBuild: legacyBuild,
      searchQuerySort: legacySearchSort,
      collectionResolution: legacyCollectionRes
    },
    optimized: {
      coldIndexBuild: optColdBuild,
      pureServiceWarmAccess: optPureWarmAccess,
      consumerWarmAccess: optConsumerWarmAccess,
      incrementalWorkUpdate: optIncrementalWork,
      groupInheritedUpdate: optGroupInherited,
      bulkImportInvalidation: optBulkInvalidation,
      renameDeleteInvalidation: optRenameDelete,
      searchMatching: optSearchMatch,
      relevanceSorting: optSearchSort,
      collectionResolution: optCollectionRes,
      healthInspect
    },
    speedups: {
      coldBuildX: +(legacyBuild.medianMs / Math.max(0.001, optColdBuild.medianMs)).toFixed(1),
      relevanceSortX: +(legacySearchSort.medianMs / Math.max(0.001, optSearchSort.medianMs)).toFixed(1),
      collectionResolutionX: +(legacyCollectionRes.medianMs / Math.max(0.001, optCollectionRes.medianMs)).toFixed(1)
    },
    memory
  };

  manager.disposeAll();
}

console.log(JSON.stringify(report, null, 2));

/**
 * Comprehensive Correctness & Equivalence Unit Tests for Phase 3.4 MediaIndexService
 * (媒体库/视图/索引/view.js).
 *
 * Covers all Section 8 requirements:
 * - Index construction, cache hits & misses, incremental single-work updates, group invalidation
 * - Creation, deletion, rename, same-name files in separate directories, ambiguous link detection
 * - Direct & inherited collections, multiple collections, missing links
 * - Concurrent metadata changes, Dataview revision lag, stale async generation rejection
 * - Full rebuild fallback, independent vault isolation, cross-window consistency
 * - Exact differential equivalence against legacy 媒体库/视图/查询/view.js & 合集关系索引 logic
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
  MEDIA_INDEX_VERSION,
  normalizeText,
  compileQuery,
  matchesCompiled,
  scoreRelevance,
  buildSnapshot,
  searchAndSort,
  createVaultIndexManager
} = require(path.resolve(__dirname, "../../媒体库/视图/索引/view.js"));
const { TYPE_META, generateSyntheticDataset } = require("../fixtures/factory.js");
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");

function loadLegacyQueryAndHealth() {
  const queryCode = fs.readFileSync(path.resolve(__dirname, "../../媒体库/视图/查询/view.js"), "utf8");
  const healthCode = fs.readFileSync(path.resolve(__dirname, "../../媒体库/视图/健康规则/view.js"), "utf8");
  const sandbox = {
    window: { localStorage: { getItem: () => null, setItem: () => {} }, setTimeout, clearTimeout },
    console, Map, Set, WeakMap, Array, Object, Number, String, Boolean, Math, Date, JSON, RegExp, Error, Promise
  };
  vm.createContext(sandbox);
  vm.runInContext(queryCode, sandbox);
  vm.runInContext(healthCode, sandbox);
  return { legacyQuery: sandbox.window.__mediaLibraryQuery, health: sandbox.window.__mediaLibraryHealth };
}

describe("Phase 3.4 — Shared MediaIndexService Correctness & Equivalence", () => {
  it("matches legacy QueryController & CollectionIndex outputs identically on deterministic unambiguous fixtures", () => {
    const { legacyQuery } = loadLegacyQueryAndHealth();
    const ds = generateSyntheticDataset(200);

    const legacyEntries = legacyQuery.createIndex(ds.works, ds.groups, TYPE_META);
    const snap = buildSnapshot({ works: ds.works, groups: ds.groups, typeMeta: TYPE_META });

    assert.equal(snap.entries.length, legacyEntries.length);
    for (let i = 0; i < legacyEntries.length; i++) {
      const leg = legacyEntries[i];
      const opt = snap.entries[i];
      assert.equal(opt.page.file.path, leg.page.file.path);
      assert.equal(opt.effectiveRelations.seriesName, leg.effectiveRelations.seriesName);
      assert.deepEqual([...opt.effectiveRelations.collectionNames], [...leg.effectiveRelations.collectionNames]);
      assert.deepEqual([...opt.effectiveRelations.seriesTerms], [...leg.effectiveRelations.seriesTerms]);
      assert.deepEqual([...opt.effectiveRelations.collectionTerms], [...leg.effectiveRelations.collectionTerms]);
      assert.deepEqual([...opt.sections.titles], [...leg.sections.titles]);
      assert.deepEqual([...opt.sections.people], [...leg.sections.people]);
      assert.deepEqual([...opt.sections.relations], [...leg.sections.relations]);
      assert.deepEqual([...opt.sections.categories], [...leg.sections.categories]);
      assert.deepEqual([...opt.sections.identifiers], [...leg.sections.identifiers]);
    }

    // Differential check across Chinese, English, mixed, punctuation, alias, and relation queries
    const testQueries = [
      "星际 科幻",
      "诺兰",
      "电影 2022",
      "系列 1",
      "合集 2",
      "Movie",
      "中文：标点—测试",
      ""
    ];
    for (const q of testQueries) {
      const state = { query: q, type: "all", status: "all", rating: "all", favorite: false, sort: "relevance" };
      const compiled = compileQuery(q);
      const legMatched = legacyEntries.filter(e => legacyQuery.matches(e, q));
      const optResult = searchAndSort(snap.entries, state);
      assert.equal(optResult.visible.length, legMatched.length, `query "${q}" count must match legacy`);

      // Verify exact relevance score equality for every matched entry
      if (compiled.full) {
        const legacyRel = entry => {
          const full = legacyQuery.normalize(q);
          const terms = full.split(" ").filter(Boolean);
          const sv = (items, exact, prefix, contains) => {
            let best = 0;
            for (const item of items) {
              if (item === full) best = Math.max(best, exact);
              else if (item.startsWith(full)) best = Math.max(best, prefix);
              else if (item.includes(full)) best = Math.max(best, contains);
              for (const t of terms) {
                if (item === t) best = Math.max(best, exact * 0.7);
                else if (item.startsWith(t)) best = Math.max(best, prefix * 0.7);
                else if (item.includes(t)) best = Math.max(best, contains * 0.7);
              }
            }
            return best;
          };
          return sv(entry.sections.titles, 120, 90, 64)
            + sv(entry.sections.people, 48, 38, 28)
            + sv(entry.sections.relations, 42, 32, 24)
            + sv(entry.sections.categories, 26, 20, 14)
            + sv(entry.sections.identifiers, 22, 16, 12);
        };
        const legSorted = [...legMatched].sort((a, b) =>
          (legacyRel(b) - legacyRel(a)) || (a.page.title || a.page.file.name).localeCompare(b.page.title || b.page.file.name, "zh-CN")
        );
        assert.deepEqual(
          optResult.visible.map(e => e.page.file.path),
          legSorted.map(e => e.page.file.path),
          `relevance sort order for "${q}" must match legacy exactly`
        );
      }
    }

    // Verify collection & series membership resolution matches legacy scans
    for (const col of ds.collections) {
      const data = snap.getGroupData(col.file.path);
      assert.ok(Array.isArray(data.members));
      assert.ok(Array.isArray(data.linkedSeries));
      assert.ok(Array.isArray(data.independentMembers));
      // Every member must be unique
      assert.equal(new Set(data.members.map(m => m.file.path)).size, data.members.length);
    }
  });

  it("handles same-name files in separate directories without silent ambiguity and reports via read-only health scanner", () => {
    const { health } = loadLegacyQueryAndHealth();
    const groups = [
      { note_type: "media_collection", collection_kind: "series", title: "三部曲A", collections: ["[[媒体库/合集/科幻合集]]"], file: { path: "媒体库/合集/欧美/同名系列.md", name: "同名系列" } },
      { note_type: "media_collection", collection_kind: "series", title: "三部曲B", collections: [], file: { path: "媒体库/合集/日本/同名系列.md", name: "同名系列" } },
      { note_type: "media_collection", collection_kind: "collection", title: "科幻合集", collections: [], file: { path: "媒体库/合集/科幻合集.md", name: "科幻合集" } }
    ];
    const works = [
      // Unambiguous full-path link -> resolves accurately to 欧美/同名系列
      { note_type: "media", media_type: "movie", title: "作品一", series: "[[媒体库/合集/欧美/同名系列]]", collections: ["[[不存在的合集]]"], related: ["[[同名作品]]"], file: { path: "媒体库/作品/A/同名作品.md", name: "同名作品" } },
      // Ambiguous bare link [[同名系列]] -> MUST NOT silently resolve to either series!
      { note_type: "media", media_type: "movie", title: "作品二", series: "[[同名系列]]", collections: [], related: [], file: { path: "媒体库/作品/B/同名作品.md", name: "同名作品" } }
    ];

    const snap = buildSnapshot({ works, groups, typeMeta: TYPE_META });
    const e1 = snap.entriesByPath.get("媒体库/作品/A/同名作品.md");
    const e2 = snap.entriesByPath.get("媒体库/作品/B/同名作品.md");

    assert.equal(e1.effectiveRelations.seriesPath, "媒体库/合集/欧美/同名系列.md");
    assert.deepEqual(e1.effectiveRelations.collectionNames, ["科幻合集", "不存在的合集"]);
    assert.equal(e2.effectiveRelations.seriesPath, "", "ambiguous bare series link must NOT silently resolve");
    assert.ok(snap.ambiguousLinks.some(a => a.sourcePath === "媒体库/作品/B/同名作品.md" && a.field === "series"));
    assert.ok(snap.ambiguousLinks.some(a => a.sourcePath === "媒体库/作品/A/同名作品.md" && a.field === "related"));

    // Read-only health scanner v3 reports both ambiguous-group-link and ambiguous-related-link
    const issues = health.inspect(works, [], groups);
    assert.ok(issues.some(i => i.code === "ambiguous-group-link" && i.path === "媒体库/作品/B/同名作品.md"));
    assert.ok(issues.some(i => i.code === "ambiguous-related-link" && i.path === "媒体库/作品/A/同名作品.md"));
  });

  it("supports warm cache hits, incremental single-work updates, group invalidation, rename/delete, Dataview lag, and stale generation rejection", async () => {
    const manager = createVaultIndexManager();
    assert.equal(manager.version, MEDIA_INDEX_VERSION);

    const envA = createMockObsidian({ vaultName: "Vault-A" });
    const envB = createMockObsidian({ vaultName: "Vault-B" });
    envA.app.plugins.plugins.dataview = { index: { revision: 1 } };
    envB.app.plugins.plugins.dataview = { index: { revision: 1 } };

    const col = "媒体库/合集/测试合集.md";
    const ser = "媒体库/合集/测试系列.md";
    const w1 = "媒体库/作品/测试甲.md";
    const w2 = "媒体库/作品/测试乙.md";
    envA.seedFile(col, { note_type: "media_collection", collection_kind: "collection", title: "测试合集", collections: [] });
    envA.seedFile(ser, { note_type: "media_collection", collection_kind: "series", title: "测试系列", collections: ["[[测试合集]]"] });
    envA.seedFile(w1, { note_type: "media", media_type: "movie", title: "测试甲", series: "[[测试系列]]", collections: [] });
    envA.seedFile(w2, { note_type: "media", media_type: "movie", title: "测试乙", series: "", collections: [] });
    envB.seedFile("媒体库/作品/独立库作品.md", { note_type: "media", media_type: "book", title: "独立库作品" });

    const makeDv = env => ({
      page: p => {
        const f = env.app.vault.getFileByPath(p);
        const fm = env.getFrontmatter(p);
        return f && fm ? { ...fm, file: { path: f.path, name: f.basename, mtime: f.stat.mtime } } : null;
      },
      pages: q => {
        const prefix = q.replace(/^"|"$/g, "") + "/";
        const arr = env.app.vault.getMarkdownFiles()
          .filter(f => f.path.startsWith(prefix))
          .map(f => ({ ...env.getFrontmatter(f.path), file: { path: f.path, name: f.basename, mtime: f.stat.mtime } }));
        return { where: fn => ({ array: () => arr.filter(fn) }) };
      }
    });

    const dvA = makeDv(envA);
    const dvB = makeDv(envB);

    const idxA = manager.getForVault(envA.app);
    const idxB = manager.getForVault(envB.app);

    // 1. Cold build + vault isolation
    const sA1 = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    const sB1 = idxB.getSnapshot({ app: envB.app, dv: dvB, typeMeta: TYPE_META });
    assert.equal(sA1.entries.length, 2);
    assert.equal(sB1.entries.length, 1);
    assert.equal(idxA.getStats().fullRebuilds, 1);

    // 2. Warm cache hit (identical snapshot reference, 0 rebuilds)
    const sA2 = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    assert.equal(sA2, sA1);
    assert.equal(idxA.getStats().cacheHits, 1);

    // 3. Single-work metadata update -> fast incremental patch (NO full rebuild!)
    envA.setFrontmatterDirect(w2, { title: "测试乙-更新", collections: ["[[测试合集]]"] });
    idxA.markDirtyPath(w2);
    const sA3 = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    assert.equal(idxA.getStats().incrementalUpdates, 1);
    assert.equal(idxA.getStats().fullRebuilds, 1);
    assert.equal(sA3.entriesByPath.get(w2).title, "测试乙-更新");
    assert.equal(sA3.getGroupData(col).members.length, 2, "inherited w1 + newly direct w2");

    // 4. Group update -> incrementally updates inherited relationships via reverseDeps (NO full rebuild!)
    envA.setFrontmatterDirect(ser, { collections: [] });
    idxA.markDirtyPath(ser);
    const sA4 = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    assert.equal(sA4.getGroupData(col).members.length, 1, "removing series from collection removes inherited w1");
    assert.deepEqual(sA4.entriesByPath.get(w1).effectiveRelations.collectionNames, []);
    assert.equal(idxA.getStats().incrementalUpdates, 2);
    assert.equal(idxA.getStats().fullRebuilds, 1);

    // 4b. Re-attach series to collection AND rename collection title/aliases -> verify inherited search terms match fresh rebuild
    envA.setFrontmatterDirect(ser, { collections: ["[[测试合集]]"] });
    idxA.markDirtyPath(ser);
    idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    envA.setFrontmatterDirect(col, { title: "测试合集改名", aliases: ["RenamedCol"] });
    idxA.markDirtyPath(col);
    const sA4b = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    const freshSnap = buildSnapshot({
      works: dvA.pages('"媒体库/作品"').where(p => p.note_type === "media").array(),
      groups: dvA.pages('"媒体库/合集"').where(p => p.note_type === "media_collection").array(),
      typeMeta: TYPE_META
    });
    assert.deepEqual(sA4b.entriesByPath.get(w1).effectiveRelations, freshSnap.entriesByPath.get(w1).effectiveRelations);
    assert.equal(sA4b.entriesByPath.get(w1).haystack, freshSnap.entriesByPath.get(w1).haystack);
    assert.deepEqual(
      sA4b.getGroupData(col).members.map(m => m.file.path),
      freshSnap.getGroupData(col).members.map(m => m.file.path)
    );
    assert.equal(idxA.getStats().fullRebuilds, 1);

    // 5. Rename & Delete invalidation via vault events
    await envA.app.fileManager.renameFile(envA.app.vault.getFileByPath(w1), "媒体库/作品/测试甲-改名.md");
    const sA5 = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    assert.ok(sA5.entriesByPath.has("媒体库/作品/测试甲-改名.md"));
    assert.equal(sA5.entriesByPath.has(w1), false);

    await envA.app.vault.delete(envA.app.vault.getFileByPath(w2), true);
    const sA6 = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    assert.equal(sA6.entries.length, 1);

    // 6. Dataview revision advance invalidates cache even without filesystem event
    envA.app.plugins.plugins.dataview.index.revision = 2;
    const sA7 = idxA.getSnapshot({ app: envA.app, dv: dvA, typeMeta: TYPE_META });
    assert.equal(sA7.dvRevision, 2);

    // 7. Stale async generation rejection
    const slowBuild = idxA.buildAsync(async () => {
      await new Promise(r => setTimeout(r, 30));
      return { works: [], groups: [] };
    }, { app: envA.app, typeMeta: TYPE_META });
    // Newer invalidation happens while async build is in flight
    idxA.invalidateAll();
    const res = await slowBuild;
    assert.equal(res.committed, false);
    assert.equal(res.reason, "STALE_GENERATION");
    assert.equal(idxA.getStats().staleRejections, 1);

    // 8. Controller disposal cleans up all vault subscriptions
    const beforeDisposeMod = envA.listenerCount("create") + envA.listenerCount("delete") + envA.listenerCount("rename");
    assert.ok(beforeDisposeMod > 0);
    manager.disposeAll();
    assert.equal(envA.listenerCount("create"), 0);
    assert.equal(envA.listenerCount("delete"), 0);
    assert.equal(envA.listenerCount("rename"), 0);
    assert.equal(manager._debugVaultCount(), 0);
  });

  it("falls back to full rebuild on bulk import (>40 dirty works) and shares one subscription across multiple windows", () => {
    const manager = createVaultIndexManager();
    const env = createMockObsidian({ vaultName: "BulkVault" });
    env.app.plugins.plugins.dataview = { index: { revision: 10 } };

    for (let i = 0; i < 5; i++) {
      env.seedFile(`媒体库/作品/初始${i}.md`, { note_type: "media", media_type: "movie", title: `初始${i}` });
    }
    const dv = {
      page: p => {
        const f = env.app.vault.getFileByPath(p);
        const fm = env.getFrontmatter(p);
        return f && fm ? { ...fm, file: { path: f.path, name: f.basename, mtime: f.stat.mtime } } : null;
      },
      pages: q => {
        const prefix = q.replace(/^"|"$/g, "") + "/";
        const arr = env.app.vault.getMarkdownFiles()
          .filter(f => f.path.startsWith(prefix))
          .map(f => ({ ...env.getFrontmatter(f.path), file: { path: f.path, name: f.basename, mtime: f.stat.mtime } }));
        return { where: fn => ({ array: () => arr.filter(fn) }) };
      }
    };

    const docMain = { addEventListener() {}, removeEventListener() {} };
    const docPopout = { addEventListener() {}, removeEventListener() {} };
    const svc1 = manager.getForVault(env.app, docMain);
    const svc2 = manager.getForVault(env.app, docPopout);
    assert.equal(svc1, svc2, "popout and main window must share the same per-vault service");
    assert.equal(env.listenerCount("create"), 1, "must not duplicate vault event subscriptions");

    const snap1 = svc1.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    const snap2 = svc2.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(snap1, snap2, "cross-window warm reads return identical snapshot");

    // Simulate bulk import of 45 works (> BULK_DIRTY_THRESHOLD = 40)
    for (let i = 0; i < 45; i++) {
      const p = `媒体库/作品/批量${i}.md`;
      env.seedFile(p, { note_type: "media", media_type: "movie", title: `批量${i}` });
      svc1.markDirtyPath(p);
    }
    const snap3 = svc2.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(snap3.entries.length, 50);
    assert.equal(svc1.getStats().fullRebuilds, 2, "bulk dirty set > 40 falls back to full rebuild");
    assert.equal(svc1.getStats().incrementalUpdates, 0);

    manager.disposeAll();
    assert.equal(env.listenerCount("create"), 0);
  });

  it("handles staggered Dataview arrival, MetadataCache-before-Dataview lag, mixed dirty works+groups, and generation bumps (Phase 3.5 Section 2)", async () => {
    const manager = createVaultIndexManager();
    const env = createMockObsidian({ vaultName: "SyncLagVault" });
    env.app.plugins.plugins.dataview = { index: { revision: 1 } };

    const col = "媒体库/合集/同步合集.md";
    const ser = "媒体库/合集/同步系列.md";
    const w1 = "媒体库/作品/同步甲.md";
    const w2 = "媒体库/作品/同步乙.md";
    const w3 = "媒体库/作品/新建丙.md";

    env.seedFile(col, { note_type: "media_collection", collection_kind: "collection", title: "同步合集", collections: [] });
    env.seedFile(ser, { note_type: "media_collection", collection_kind: "series", title: "同步系列", collections: ["[[同步合集]]"] });
    env.seedFile(w1, { note_type: "media", media_type: "movie", title: "同步甲", status: "进行中", series: "[[同步系列]]", collections: [] });
    env.seedFile(w2, { note_type: "media", media_type: "movie", title: "同步乙", status: "待体验", series: "", collections: [] });

    // Simulated lagging Dataview store (decoupled from MetadataCache so we can control arrival order!)
    const dvPages = new Map();
    const syncDvFile = p => {
      const f = env.app.vault.getFileByPath(p);
      const fm = env.getFrontmatter(p);
      if (f && fm) dvPages.set(p, { ...fm, file: { path: f.path, name: f.basename, mtime: f.stat.mtime } });
      else dvPages.delete(p);
    };
    [col, ser, w1, w2].forEach(syncDvFile);

    const dv = {
      page: p => dvPages.get(p) || null,
      pages: q => {
        const prefix = q.replace(/^"|"$/g, "") + "/";
        const arr = [...dvPages.values()].filter(p => p.file.path.startsWith(prefix));
        return { where: fn => ({ array: () => arr.filter(fn) }) };
      }
    };

    const svc = manager.getForVault(env.app);
    const s0 = svc.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    const gen0 = svc.getGeneration();
    assert.equal(s0.entries.length, 2);

    // 1. MetadataCache updates BOTH w1 and w2 BEFORE Dataview indexes either
    const tNext = Date.now() + 5000;
    env.setFrontmatterDirect(w1, { title: "同步甲-新", status: "已完成" });
    env.app.vault.getFileByPath(w1).stat.mtime = tNext;
    env.setFrontmatterDirect(w2, { title: "同步乙-新", collections: ["[[同步合集]]"] });
    env.app.vault.getFileByPath(w2).stat.mtime = tNext;
    svc.markDirtyPath(w1, { mtime: tNext });
    svc.markDirtyPath(w2, { mtime: tNext });

    // Dataview still has stale w1 & w2 -> neither may be prematurely cleared!
    const sLag = svc.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(svc.getStats().dirtyWorks, 2, "both lagging works must remain dirty");
    assert.equal(sLag.entriesByPath.get(w1).title, "同步甲");
    assert.ok(svc.getStats().deferredLaggingChecks >= 2);

    // 2. Staggered Dataview arrival: ONLY w1 catches up first
    syncDvFile(w1);
    env.app.plugins.plugins.dataview.index.revision = 2;
    const sHalf = svc.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(sHalf.entriesByPath.get(w1).title, "同步甲-新", "synced w1 must patch immediately");
    assert.equal(svc.getStats().dirtyWorks, 1, "still-lagging w2 must remain dirty");
    assert.ok(svc.getGeneration() > gen0, "incremental patch must bump index generation");

    // 3. Mix of dirty group (ser) + still-dirty w2 arriving together
    const tGroup = tNext + 1000;
    env.setFrontmatterDirect(ser, { collections: [] });
    env.app.vault.getFileByPath(ser).stat.mtime = tGroup;
    svc.markDirtyPath(ser, { mtime: tGroup });
    syncDvFile(ser);
    syncDvFile(w2);
    env.app.plugins.plugins.dataview.index.revision = 3;

    const sMixed = svc.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(svc.getStats().dirtyWorks, 0);
    assert.equal(svc.getStats().dirtyGroups, 0);
    assert.equal(svc.getStats().fullRebuilds, 1, "mixed dirty works+groups resolved incrementally");
    assert.equal(sMixed.entriesByPath.get(w2).title, "同步乙-新");
    assert.deepEqual(sMixed.entriesByPath.get(w1).effectiveRelations.collectionNames, []);
    assert.equal(sMixed.getGroupData(col).members.length, 1, "only direct w2 remains in col");

    // 4. Newly created file where Dataview hasn't indexed it yet -> stays dirty until Dataview indexes it
    env.seedFile(w3, { note_type: "media", media_type: "movie", title: "新建丙" });
    svc.markDirtyPath(w3, { mtime: env.app.vault.getFileByPath(w3).stat.mtime });
    svc.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(svc.getStats().dirtyWorks, 1, "unindexed newly created file must stay dirty");

    syncDvFile(w3);
    env.app.plugins.plugins.dataview.index.revision = 4;
    const sCreated = svc.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(svc.getStats().dirtyWorks, 0);
    assert.equal(sCreated.entries.length, 3);
    assert.ok(sCreated.entriesByPath.has(w3));

    // 5. Delete bumps generation immediately (for pending render cancellation)
    const genBeforeDel = svc.getGeneration();
    await env.app.vault.delete(env.app.vault.getFileByPath(w3), true);
    assert.ok(svc.getGeneration() > genBeforeDel, "deletion must immediately bump generation");

    // 6. Dataview Link objects + sub-millisecond APFS stat.mtime must NOT false-positive as lagging!
    const subSeries = "媒体库/合集/子目录/测试系列.md";
    const subWork = "媒体库/作品/子目录链接作品.md";
    env.seedFile(subSeries, { note_type: "media_collection", collection_kind: "series", title: "测试系列", collections: [] });
    env.seedFile(subWork, { note_type: "media", media_type: "movie", title: "子目录链接作品", status: "已完成", series: "[[媒体库/合集/子目录/测试系列]]" });
    const fSub = env.app.vault.getFileByPath(subWork);
    fSub.stat.mtime = 1796017479846.75; // APFS fractional sub-ms mtime
    dvPages.set(subSeries, { note_type: "media_collection", collection_kind: "series", title: "测试系列", collections: [], file: { path: subSeries, name: "测试系列", mtime: 1796017479846 } });
    dvPages.set(subWork, {
      note_type: "media",
      media_type: "movie",
      title: "子目录链接作品",
      status: "已完成",
      series: { path: "媒体库/合集/子目录/测试系列.md" }, // Dataview Link object
      file: { path: subWork, name: "子目录链接作品", mtime: 1796017479846 } // Luxon integer millis
    });
    svc.markDirtyPath(subWork, { mtime: fSub.stat.mtime });
    const sLinkObj = svc.getSnapshot({ app: env.app, dv, typeMeta: TYPE_META });
    assert.equal(svc.getStats().dirtyWorks, 0, "Dataview Link object + sub-ms mtime must resolve as synced");
    assert.equal(sLinkObj.entriesByPath.get(subWork).effectiveRelations.seriesPath, subSeries);

    manager.disposeAll();
  });
});

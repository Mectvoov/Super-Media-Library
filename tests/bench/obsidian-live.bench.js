#!/usr/bin/env node
/**
 * Tier A: Phase 3.5 Live Obsidian End-to-End Rendering & Interaction Benchmark.
 * Runs exclusively against a verified DISPOSABLE Obsidian vault with exact fixture ownership.
 *
 * Measures median & p95 across 100 / 500 / 1,000 / 5,000 (or custom --scale):
 *   - Search page opening (first usable content + complete render + DOM count + image stats)
 *   - Search query typing response (first usable + complete)
 *   - Search filter change & sort change (actual layout + paint via double rAF)
 *   - Category page opening (first usable + complete)
 *   - Category poster <-> list switch (layout + paint via double rAF)
 *   - Annual Review opening (first usable + complete) & filter changes (type / month / year)
 *   - Scroll frame intervals & long frames (> 50ms) during active scroll sweep
 *   - Heap usage & repeated navigation resource cleanup
 *
 * Usage:
 *   node tests/bench/obsidian-live.bench.js --vault "sml-disposable-live-vault" --vault-path "/tmp/sml-disposable-live-vault" --scale 1000 [--runs 7] [--with-covers]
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
const scale = Number(args.scale || 100);
const runs = Number(args.runs || (scale <= 1000 ? 7 : 5));
const withCovers = args["with-covers"] !== false && args["with-covers"] !== "false";
const rendererModes = args["renderer-modes"] === true;
const reviewOnly = args["review-only"] === true;
assert.ok(!reviewOnly || !rendererModes, "--review-only and --renderer-modes are mutually exclusive");
assert.ok(Number.isSafeInteger(scale) && scale > 0 && scale <= 5000, "--scale must be an integer between 1 and 5000");
assert.ok(Number.isSafeInteger(runs) && runs > 0, "--runs must be a positive integer");
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

// Tiny valid 1x1 Klein-blue PNG (68 bytes) used for local disposable cover image tests
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const js = `(async () => {
  ${buildOwnedFixtureTrackerCode()}
  const tracker = createOwnedFixtureTracker(app);
  const N = ${scale};
  const RUNS = ${runs};
  const RENDERER_MODES = ${rendererModes};
  const REVIEW_ONLY = ${reviewOnly};
  const WITH_COVERS = ${JSON.stringify(withCovers)};
  const PNG_B64 = ${JSON.stringify(TINY_PNG_BASE64)};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const nextPaint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const waitFor = async (fn, timeout = 30000, step = 16) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  };
  const stats = arr => {
    if (!arr.length) return { count: 0, coldMs: 0, medianMs: 0, p95Ms: 0 };
    const s = [...arr].sort((a, b) => a - b);
    const n = s.length;
    const median = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
    const p95 = s[Math.min(n - 1, Math.ceil(n * 0.95) - 1)];
    return {
      count: n,
      coldMs: +arr[0].toFixed(2),
      medianMs: +median.toFixed(2),
      p95Ms: +p95.toFixed(2),
      samplesMs: arr.map(x => +x.toFixed(2))
    };
  };
  const heapMB = () => typeof performance?.memory?.usedJSHeapSize === "number"
    ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(2)
    : null;

  const runId = "SML-BENCH35-" + Date.now();
  const workFolder = "媒体库/作品/" + runId;
  const recordFolder = "媒体库/记录/" + runId;
  const coverFolder = "媒体库/作品/封面/" + runId;
  const colFolder = "媒体库/合集/" + runId;
  const openedLeaves = [];
  const results = {
    scale: N,
    runs: RUNS,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    heapBeforeMB: heapMB(),
    metrics: {}
  };

  try {
    await tracker.ensureOwnedFolder(workFolder);
    await tracker.ensureOwnedFolder(recordFolder);
    await tracker.ensureOwnedFolder(colFolder);
    if (WITH_COVERS) await tracker.ensureOwnedFolder(coverFolder);

    // Create 8 lightweight local PNG cover files shared across synthetic works to benchmark real <img> loading
    const coverNames = [];
    if (WITH_COVERS) {
      const bin = Uint8Array.from(atob(PNG_B64), c => c.charCodeAt(0)).buffer;
      for (let c = 0; c < 8; c++) {
        const cp = coverFolder + "/cover-" + c + ".png";
        await tracker.createBinary(cp, bin);
        coverNames.push(cp);
      }
    }

    // Create collections & series
    const colCount = Math.max(4, Math.min(20, Math.floor(N / 50)));
    const serCount = Math.max(8, Math.min(60, Math.floor(N / 20)));
    for (let c = 0; c < colCount; c++) {
      const p = colFolder + "/COL-" + c + ".md";
      await tracker.createFile(p, [
        "---", "note_type: media_collection", "collection_kind: collection",
        'title: "基准合集 ' + c + '"', "collections: []", "---"
      ].join("\\n"));
    }
    for (let s = 0; s < serCount; s++) {
      const p = colFolder + "/SER-" + s + ".md";
      await tracker.createFile(p, [
        "---", "note_type: media_collection", "collection_kind: series",
        'title: "基准系列 ' + s + '"',
        'collections: ["[[' + colFolder + '/COL-' + (s % colCount) + ']]"]', "---"
      ].join("\\n"));
    }

    const TYPES = ["movie", "tv", "anime", "book", "game"];
    const STATUSES = ["已完成", "已完成", "待体验", "进行中", "暂停"];
    const GENRES = ["科幻", "剧情", "悬疑", "动作", "冒险"];
    const curYear = new Date().getFullYear();
    const recordTarget = Math.min(N, Math.max(40, Math.floor(N * 0.4)));
    let createdRecords = 0;

    for (let start = 0; start < N; start += 40) {
      const jobs = [];
      for (let i = start; i < Math.min(N, start + 40); i++) {
        const type = TYPES[i % TYPES.length];
        const status = STATUSES[i % STATUSES.length];
        const rating = status === "已完成" ? ((i % 5) + 1) : 0;
        const wPath = workFolder + "/W-" + String(i + 1).padStart(5, "0") + ".md";
        const coverLine = WITH_COVERS ? ('cover: "[[' + coverNames[i % coverNames.length] + ']]"') : 'cover: ""';
        const seriesLine = i % 2 === 0 ? ('series: "[[' + colFolder + '/SER-' + (i % serCount) + ']]"') : 'series: ""';
        const colLine = i % 5 === 0 ? ('collections: ["[[' + colFolder + '/COL-' + (i % colCount) + ']]"]') : "collections: []";
        jobs.push(tracker.createFile(wPath, [
          "---",
          "note_type: media",
          "media_type: " + type,
          "media_format: " + (type === "tv" || type === "anime" ? "series" : type),
          'title: "星际档案馆测试作品 #' + (i + 1) + '"',
          'original_title: "Bench Work ' + (i + 1) + '"',
          "status: " + status,
          "rating: " + rating,
          "favorite: " + (i % 7 === 0 ? "true" : "false"),
          "experience_index: 1",
          coverLine,
          seriesLine,
          colLine,
          'genres: ["' + GENRES[i % GENRES.length] + '", "剧情"]',
          "added_at: 2026-01-" + String((i % 28) + 1).padStart(2, "0"),
          "release_date: " + (2000 + (i % 26)) + "-06-15",
          "cssclasses: [media-library-note]",
          "---"
        ].join("\\n")));

        if (createdRecords < recordTarget) {
          createdRecords += 1;
          const month = String((i % 12) + 1).padStart(2, "0");
          const recYear = i % 4 === 0 ? (curYear - 1) : curYear;
          const rPath = recordFolder + "/R-" + String(i + 1).padStart(5, "0") + ".md";
          jobs.push(tracker.createFile(rPath, [
            "---",
            "note_type: media_experience",
            'work: "[[' + wPath.replace(/\\.md$/, "") + ']]"',
            "experience_index: 1",
            "record_state: ended",
            "result: " + (i % 8 === 0 ? "abandoned" : "completed"),
            "year_verified: true",
            "verified_year: " + recYear,
            "date_certainty: exact",
            "started_at: " + recYear + "-" + month + "-01",
            "ended_at: " + recYear + "-" + month + "-15",
            "experience_rating: " + ((i % 5) + 1),
            "progress_value: " + (type === "movie" ? 120 : 12),
            "progress_total: " + (type === "movie" ? 120 : 12),
            "progress_unit: " + (type === "movie" ? "minute" : "episode"),
            "---"
          ].join("\\n")));
        }
      }
      await Promise.all(jobs);
    }

    const dvApi = app.plugins.plugins.dataview?.api;
    const tIdxWait0 = performance.now();
    await waitFor(() => (dvApi?.pages('"' + workFolder + '"')?.length || 0) >= N
      && (dvApi?.pages('"' + recordFolder + '"')?.length || 0) >= createdRecords, 90000, 120);
    results.dataviewFixtureIndexMs = +(performance.now() - tIdxWait0).toFixed(1);
    await sleep(300);

    // 1. Measure phase breakdown (data retrieval + index build + search/sort)
    const indexSvc = window.__mediaLibraryIndex?.getForVault?.(app);
    const tData0 = performance.now();
    const rawWorks = dvApi.pages('"媒体库/作品"').where(p => p.note_type === "media").array();
    const rawGroups = dvApi.pages('"媒体库/合集"').where(p => p.note_type === "media_collection").array();
    const dataRetrievalMs = +(performance.now() - tData0).toFixed(2);
    let coldIndexMs = null;
    let searchSortMs = null;
    if (window.__mediaLibraryIndex) {
      const tB0 = performance.now();
      const snap = window.__mediaLibraryIndex.buildSnapshot({ works: rawWorks, groups: rawGroups, typeMeta: {} });
      coldIndexMs = +(performance.now() - tB0).toFixed(2);
      const tS0 = performance.now();
      window.__mediaLibraryIndex.searchAndSort(snap.entries, { query: "星际 科幻", sort: "relevance" });
      searchSortMs = +(performance.now() - tS0).toFixed(2);
    }
    results.phaseBreakdown = {
      worksCount: rawWorks.length,
      groupsCount: rawGroups.length,
      recordsCount: createdRecords,
      dataRetrievalMs,
      coldIndexMs,
      searchSortMs
    };

    // Reset persisted search/category filter state so every scale benchmarks the full N-work dataset
    try {
      const vn = app.vault.getName();
      window.localStorage.removeItem("media-library-search:" + vn);
      window.localStorage.removeItem("media-library-category:" + vn + ":全部作品");
    } catch {}

    // Observe the same card selector before opening the note. An 8ms setTimeout
    // poll may not run until tens of ms after the card has already been painted.
    const observePreviewPaint = (leaf, cardSel) => {
      const host = leaf.containerEl;
      let first = null, second = null, timer = null;
      let stop;
      const ready = new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
          const preview = host.querySelector(".markdown-preview-view");
          if (!preview?.isConnected || !preview.querySelector(cardSel)) return;
          observer.disconnect();
          first = requestAnimationFrame(() => {
            second = requestAnimationFrame(() => {
              if (document.hidden || !preview.isConnected || !preview.querySelector(cardSel)) {
                stop();
                reject(new Error("Review preview disconnected or became hidden before paint"));
                return;
              }
              const time = performance.now();
              const count = preview.querySelectorAll("*").length;
              stop();
              resolve({ preview, time, count, pending: !!preview.querySelector("[data-render-pending='true']") });
            });
          });
        });
        stop = () => {
          observer.disconnect();
          if (first !== null) cancelAnimationFrame(first);
          if (second !== null) cancelAnimationFrame(second);
          clearTimeout(timer);
        };
        observer.observe(host, { childList: true, subtree: true });
        timer = setTimeout(() => {
          stop();
          reject(new Error("No painted Review record before timeout"));
        }, 30000);
      });
      return { ready, stop: () => stop() };
    };

    // Helper: open a view and capture BOTH first-usable AND complete-render timings + DOM/img stats
    const measurePageOpen = async (notePath, cardSel, expectedCompleteCount, runsCount) => {
      const firstUsableTimes = [];
      const completeTimes = [];
      const firstDomCounts = [];
      const finalDomCounts = [];
      let imgStats = { total: 0, lazy: 0, asyncDecode: 0, complete: 0 };
      const f = app.vault.getAbstractFileByPath(notePath);

      for (let r = 0; r < runsCount; r++) {
        const leaf = app.workspace.getLeaf("tab");
        openedLeaves.push(leaf);
        const isReview = cardSel === ".media-review-record";
        if (isReview && document.hidden) throw new Error("Review benchmark requires a visible Obsidian window");
        const t0 = performance.now();
        let pv, tFirst, firstCount, hadPending;
        if (isReview) {
          const observer = observePreviewPaint(leaf, cardSel);
          try {
            const [, stage] = await Promise.all([
              leaf.openFile(f, { active: true, state: { mode: "preview" } }),
              observer.ready
            ]);
            pv = stage.preview;
            tFirst = stage.time - t0;
            firstCount = stage.count;
            hadPending = stage.pending;
          } finally {
            observer.stop();
          }
        } else {
          await leaf.openFile(f, { state: { mode: "preview" } });
          pv = await waitFor(() => {
            const el = leaf.view?.containerEl?.querySelector(".markdown-preview-view");
            return el?.querySelector(cardSel) ? el : null;
          }, 30000, 8);
          await nextPaint();
          tFirst = performance.now() - t0;
          firstCount = pv?.querySelectorAll("*").length;
          hadPending = !!pv?.querySelector("[data-render-pending='true']");
        }
        firstUsableTimes.push(tFirst);
        if (pv) firstDomCounts.push(firstCount);

        // Complete render: only wait further if progressive rendering is actually still pending
        let tComplete = tFirst;
        if (hadPending) {
          const settled = await waitFor(() => !pv.querySelector("[data-render-pending='true']"), 60000, 16);
          if (isReview && !settled) throw new Error("Review hydration did not finish");
          await nextPaint();
          tComplete = performance.now() - t0;
        }
        completeTimes.push(tComplete);
        if (pv) {
          finalDomCounts.push(pv.querySelectorAll("*").length);
          const imgs = [...pv.querySelectorAll("img")];
          imgStats = {
            total: imgs.length,
            lazy: imgs.filter(i => i.getAttribute("loading") === "lazy").length,
            asyncDecode: imgs.filter(i => i.getAttribute("decoding") === "async").length,
            complete: imgs.filter(i => i.complete && i.naturalWidth > 0).length
          };
        }
        leaf.detach();
        await sleep(60);
      }

      return {
        firstUsable: stats(firstUsableTimes),
        completeRender: stats(completeTimes),
        firstDomNodes: firstDomCounts[firstDomCounts.length - 1] || 0,
        finalDomNodes: finalDomCounts[finalDomCounts.length - 1] || 0,
        images: imgStats,
        firstUsableBoundary: cardSel === ".media-review-record" ? "observer-first-record + 2 rAF" : "poll-first-card + 2 rAF"
      };
    };

    // Compare actual Search cards in a disposable vault, not cloned markup.
    const measureRendererModes = async () => {
      const rendererFile = app.vault.getAbstractFileByPath("媒体库/视图/渲染/view.js");
      new Function("window", await app.vault.read(rendererFile))(window);
      const original = window.__mediaLibraryRender;
      const note = app.vault.getAbstractFileByPath("媒体库/导航/搜索.md");
      const modes = N <= 500 ? ["progressive", "sync", "adaptive-120"] : ["progressive", "flush"];
      const samples = Object.fromEntries(modes.map(mode => [mode, { first: [], complete: [], render: [], flush: [] }]));
      let active = null;
      window.__mediaLibraryRender = {
        ...original,
        createListRenderer(options) {
          const sample = active;
          if (!sample || !options.container.matches(".media-search-results")) return original.createListRenderer(options);
          const instance = original.createListRenderer({ ...options, syncInitialLimit: 0 });
          return {
            ...instance,
            render(items, renderOptions) {
              const forceSync = sample.mode === "sync" || (sample.mode === "adaptive-120" && items.length <= 120);
              const t = performance.now();
              const outcome = instance.render(items, { ...renderOptions, immediate: forceSync });
              if (sample.render === undefined) {
                sample.render = performance.now() - t;
                sample.total = outcome.total;
                sample.pending = outcome.pending;
                if (sample.mode === "flush" && outcome.pending) {
                  const tFlush = performance.now();
                  if (!instance.flushAll()) throw new Error("Expected pending renderer to flush");
                  sample.flush = performance.now() - tFlush;
                }
              }
              return outcome;
            }
          };
        }
      };
      try {
        // Rotate modes to limit warm-up bias.
        for (let run = 0; run < RUNS; run++) {
          for (let i = 0; i < modes.length; i++) {
            const mode = modes[(run + i) % modes.length];
            const sample = active = { mode };
            const leaf = app.workspace.getLeaf("tab");
            openedLeaves.push(leaf);
            const started = performance.now();
            await leaf.openFile(note, { state: { mode: "preview" } });
            const grid = await waitFor(() => {
              const el = leaf.view?.containerEl?.querySelector(".media-search-results");
              return el?.children.length ? el : null;
            }, 30000, 4);
            if (!grid || sample.total !== N) throw new Error("Unexpected Search fixture count: " + sample.total + " expected " + N);
            await nextPaint();
            const first = performance.now() - started;
            const done = await waitFor(() => !grid.hasAttribute("data-render-pending"), 60000, 8);
            if (!done || grid.children.length !== N) throw new Error("Incomplete Search hydration: " + grid.children.length);
            await nextPaint();
            const result = samples[mode];
            result.first.push(first);
            result.complete.push(performance.now() - started);
            result.render.push(sample.render);
            if (mode === "flush") {
              if (!sample.pending || sample.flush === undefined) throw new Error("No pending Search cards to flush");
              result.flush.push(sample.flush);
            }
            leaf.detach();
            await sleep(35);
          }
        }
      } finally {
        active = null;
        window.__mediaLibraryRender = original;
      }
      return Object.fromEntries(Object.entries(samples).map(([mode, data]) => [
        mode, Object.fromEntries(Object.entries(data).map(([key, values]) => [key, stats(values)]))
      ]));
    };
    if (RENDERER_MODES) {
      results.metrics.rendererModes = await measureRendererModes();
    } else if (REVIEW_ONLY) {
      results.reviewEnvironment = { visible: !document.hidden, width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
        frozenCss: app.customCss.enabledSnippets.has("media-library") };
      if (!results.reviewEnvironment.frozenCss) throw new Error("Review benchmark requires media-library CSS");
      results.metrics.reviewOpen = await measurePageOpen("媒体库/导航/回顾.md", ".media-review-record", 1, RUNS);
    } else {
    // 2. Search open + interactive benchmarks (typing, filtering, sorting, scrolling)
    results.metrics.searchOpen = await measurePageOpen("媒体库/导航/搜索.md", ".media-search-card", N, RUNS);

    const searchLeaf = app.workspace.getLeaf("tab");
    openedLeaves.push(searchLeaf);
    await searchLeaf.openFile(app.vault.getAbstractFileByPath("媒体库/导航/搜索.md"), { state: { mode: "preview" } });
    const searchRoot = await waitFor(() => searchLeaf.view?.containerEl?.querySelector(".media-search-app"), 20000, 16);
    await waitFor(() => !searchRoot.querySelector("[data-render-pending='true']") && searchRoot.querySelectorAll(".media-search-card").length > 0, 20000, 16);
    await nextPaint();

    const searchInput = searchRoot.querySelector("input[type='search']");
    const sortSelect = searchRoot.querySelector(".media-search-sort select");
    const statusSelect = searchRoot.querySelector(".media-search-secondary-filters select");

    // 2a. Search sort interaction (measured through actual layout & paint via double rAF!)
    const sortModes = ["rating", "year", "title", "recent", "relevance"];
    const sortFirstTimes = [];
    const sortCompleteTimes = [];
    for (let r = 0; r < RUNS; r++) {
      sortSelect.value = sortModes[r % sortModes.length];
      const t0 = performance.now();
      sortSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await nextPaint();
      const tFirst = performance.now() - t0;
      sortFirstTimes.push(tFirst);
      let tComplete = tFirst;
      if (searchRoot.querySelector("[data-render-pending='true']")) {
        await waitFor(() => !searchRoot.querySelector("[data-render-pending='true']"), 20000, 16);
        await nextPaint();
        tComplete = performance.now() - t0;
      }
      sortCompleteTimes.push(tComplete);
    }
    results.metrics.searchSort = {
      firstUsable: stats(sortFirstTimes),
      completeRender: stats(sortCompleteTimes)
    };

    // 2b. Search filter interaction
    const statuses = ["已完成", "待体验", "进行中", "all"];
    const filterFirstTimes = [];
    const filterCompleteTimes = [];
    for (let r = 0; r < RUNS; r++) {
      statusSelect.value = statuses[r % statuses.length];
      const t0 = performance.now();
      statusSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await nextPaint();
      const tFirst = performance.now() - t0;
      filterFirstTimes.push(tFirst);
      let tComplete = tFirst;
      if (searchRoot.querySelector("[data-render-pending='true']")) {
        await waitFor(() => !searchRoot.querySelector("[data-render-pending='true']"), 20000, 16);
        await nextPaint();
        tComplete = performance.now() - t0;
      }
      filterCompleteTimes.push(tComplete);
    }
    statusSelect.value = "all";
    statusSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await nextPaint();
    results.metrics.searchFilter = {
      firstUsable: stats(filterFirstTimes),
      completeRender: stats(filterCompleteTimes)
    };

    // 2c. Search typing response (including 120ms debounce -> measure after debounce OR direct query switch)
    const queries = ["科幻", "剧情", "星际 #10", ""];
    const queryFirstTimes = [];
    const queryCompleteTimes = [];
    for (let r = 0; r < RUNS; r++) {
      const q = queries[r % queries.length];
      searchInput.value = q;
      const t0 = performance.now();
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(130); // debounce settle
      await nextPaint();
      const tFirst = performance.now() - t0 - 120;
      queryFirstTimes.push(tFirst);
      let tComplete = tFirst;
      if (searchRoot.querySelector("[data-render-pending='true']")) {
        await waitFor(() => !searchRoot.querySelector("[data-render-pending='true']"), 20000, 16);
        await nextPaint();
        tComplete = performance.now() - t0 - 120;
      }
      queryCompleteTimes.push(tComplete);
    }
    // Reset query to empty before scroll sweep so we scroll the FULL N-work list!
    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(150);
    await waitFor(() => !searchRoot.querySelector("[data-render-pending='true']"), 20000, 16);
    await nextPaint();
    results.metrics.searchTypingNetOfDebounce = {
      firstUsable: stats(queryFirstTimes.map(x => Math.max(0, x))),
      completeRender: stats(queryCompleteTimes.map(x => Math.max(0, x)))
    };

    // 2d. Scroll frame intervals & long frames (> 50ms) during active scroll sweep
    const scroller = searchRoot.closest(".markdown-preview-view, .cm-scroller");
    const frameDeltas = [];
    if (scroller) {
      let prevTs = performance.now();
      for (let step = 0; step < 30; step++) {
        scroller.scrollTop = step * 350;
        await new Promise(r => requestAnimationFrame(ts => {
          frameDeltas.push(ts - prevTs);
          prevTs = ts;
          r();
        }));
      }
      scroller.scrollTop = 0;
    }
    results.metrics.searchScrollFrames = {
      ...stats(frameDeltas),
      longFramesOver50ms: frameDeltas.filter(d => d > 50).length,
      totalFrames: frameDeltas.length
    };
    searchLeaf.detach();
    await sleep(60);

    // 3. Category All Works open + poster <-> list switch (measuring actual layout + paint via double rAF!)
    results.metrics.categoryAllOpen = await measurePageOpen("媒体库/导航/全部作品.md", ".media-category-card", N, RUNS);

    const catLeaf = app.workspace.getLeaf("tab");
    openedLeaves.push(catLeaf);
    await catLeaf.openFile(app.vault.getAbstractFileByPath("媒体库/导航/全部作品.md"), { state: { mode: "preview" } });
    const catRoot = await waitFor(() => catLeaf.view?.containerEl?.querySelector(".media-category-page"), 20000, 16);
    await waitFor(() => !catRoot.querySelector("[data-render-pending='true']") && catRoot.querySelectorAll(".media-category-card").length > 0, 20000, 16);
    await nextPaint();

    const gridBtn = catRoot.querySelector(".media-category-view-switch button[aria-label='海报视图']");
    const listBtn = catRoot.querySelector(".media-category-view-switch button[aria-label='列表视图']");
    const switchTimes = [];
    const switchLayoutTimes = [];
    for (let r = 0; r < Math.max(RUNS, 8); r++) {
      const btn = r % 2 === 0 ? listBtn : gridBtn;
      const t0 = performance.now();
      btn.click();
      void catRoot.offsetHeight; // force synchronous style + layout commit
      switchLayoutTimes.push(performance.now() - t0);
      await nextPaint(); // actual paint commit (double rAF)
      switchTimes.push(performance.now() - t0);
    }
    results.metrics.posterListSwitch = stats(switchTimes);
    results.metrics.posterListSwitchLayoutCommit = stats(switchLayoutTimes);
    catLeaf.detach();
    await sleep(60);

    // 4. Annual Review open + filter changes (type / month / year)
    results.metrics.reviewOpen = await measurePageOpen("媒体库/导航/回顾.md", ".media-review-record", 1, RUNS);

    const revLeaf = app.workspace.getLeaf("tab");
    openedLeaves.push(revLeaf);
    await revLeaf.openFile(app.vault.getAbstractFileByPath("媒体库/导航/回顾.md"), { state: { mode: "preview" } });
    const revRoot = await waitFor(() => revLeaf.view?.containerEl?.querySelector(".media-review-app"), 20000, 16);
    await nextPaint();

    const revFilterTimes = [];
    const revTypes = ["movie", "tv", "book", "all"];
    for (let r = 0; r < RUNS; r++) {
      const sel = revRoot.querySelector(".media-review-filters select");
      if (!sel) break;
      sel.value = revTypes[r % revTypes.length];
      const t0 = performance.now();
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      await nextPaint();
      revFilterTimes.push(performance.now() - t0);
    }
    results.metrics.reviewFilterChange = stats(revFilterTimes);

    const revMonthTimes = [];
    for (let r = 0; r < Math.min(RUNS, 6); r++) {
      const monthBtns = [...revRoot.querySelectorAll(".media-review-month:not(:disabled)")];
      if (!monthBtns.length) break;
      const btn = monthBtns[r % monthBtns.length];
      const t0 = performance.now();
      btn.click();
      await nextPaint();
      revMonthTimes.push(performance.now() - t0);
    }
    results.metrics.reviewMonthClick = stats(revMonthTimes);
    revLeaf.detach();
    await sleep(80);

    }
    results.heapAfterMB = heapMB();
    results.registryAfter = window.__mediaLibraryLifecycle?.getStats?.() || null;
  } finally {
    for (const l of openedLeaves) { try { l.detach(); } catch {} }
    results._cleanup = await tracker.cleanup();
    app.workspace.trigger("dataview:refresh-views");
    await sleep(250);
  }
  return JSON.stringify(results);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 300000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
assert.equal(out._cleanup.remaining, 0, "live bench owned fixtures must clean up to 0");
if (rendererModes) assert.ok(out.metrics.rendererModes, "renderer-mode benchmark did not finish");
console.log(JSON.stringify(out, null, 2));

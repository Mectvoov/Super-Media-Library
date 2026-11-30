const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const {
  createSharedTestWindow,
  mountRealView
} = require("../fixtures/view-runner.js");

const domain = createMediaLibraryDomain();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function seedLargeLibrary(env, count = 110) {
  env.app.plugins.plugins.dataview = { index: { revision: 1 } };
  const types = ["movie", "tv", "book"];
  const statuses = ["已完成", "进行中", "待体验", "暂停"];
  const curYear = new Date().getFullYear();

  env.seedFile("媒体库/作品/封面/sample.png", { _binary: true });
  for (let i = 0; i < count; i++) {
    const id = String(i + 1).padStart(4, "0");
    const mt = types[i % types.length];
    const st = statuses[i % statuses.length];
    const wPath = `媒体库/作品/作品-${id}.md`;
    env.seedFile(wPath, {
      note_type: "media",
      media_type: mt,
      media_format: mt === "tv" ? "series" : mt,
      title: i === 0 ? "超长中文标题测试：银河铁道之夜与时间尽头的档案馆完全典藏修订版" : `测试作品 ${id}`,
      status: st,
      rating: (i % 5) + 1,
      favorite: i % 5 === 0,
      cover: "[[媒体库/作品/封面/sample.png]]",
      release_date: `${2000 + (i % 25)}-06-15`,
      added_at: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      genres: [i % 2 === 0 ? "科幻" : "剧情"]
    });

    if (i < 60) {
      const m = String((i % 12) + 1).padStart(2, "0");
      const yr = i % 5 === 0 ? curYear - 1 : curYear;
      env.seedFile(`媒体库/记录/记录-${id}.md`, {
        note_type: "media_experience",
        work: `[[${wPath.replace(/\.md$/, "")}]]`,
        experience_index: 1,
        record_state: "ended",
        result: i % 6 === 0 ? "abandoned" : "completed",
        year_verified: true,
        verified_year: yr,
        date_certainty: "exact",
        started_at: `${yr}-${m}-01`,
        ended_at: `${yr}-${m}-15`,
        experience_rating: (i % 5) + 1,
        progress_value: mt === "movie" ? 120 : 12,
        progress_total: mt === "movie" ? 120 : 12,
        progress_unit: mt === "movie" ? "minute" : "episode"
      });
    }
  }
  env.seedFile("媒体库/导航/搜索.md", { note_type: "navigation", title: "搜索" });
  env.seedFile("媒体库/导航/全部作品.md", { note_type: "navigation", title: "全部作品" });
  env.seedFile("媒体库/导航/回顾.md", { note_type: "navigation", title: "回顾" });
}

describe("Phase 3.5 — Incremental Rendering Views Integration (Search, Category, Annual Review)", () => {
  it("progressively renders Search, reuses keyed cards on sort, cancels rapid queries, and flushes on Cmd+F", async () => {
    // Keep the Phase 3.5 assertions above the new 120-card synchronous boundary.
    const env = createMockObsidian({ vaultName: "disposable-test-vault" });
    seedLargeLibrary(env, 130);
    const win = createSharedTestWindow(domain);

    const view = await mountRealView({
      viewRelPath: "媒体库/视图/搜索/view.js",
      env,
      domain,
      sharedWindow: win,
      currentPath: "媒体库/导航/搜索.md"
    });

    const grid = view.container.querySelector(".media-search-results");
    // Initial synchronous batch mounts 48 cards, NOT all 130!
    assert.equal(grid.children.length, 48, "initial synchronous Search batch must be 48 cards");
    assert.equal(grid.getAttribute("data-render-pending"), "true");

    // Verify lazy + async decoding on mounted images
    const imgs = grid.querySelectorAll("img");
    assert.ok(imgs.length > 0);
    assert.ok(imgs.every(img => img.getAttribute("loading") === "lazy" && img.getAttribute("decoding") === "async"));

    // Wait for progressive rAF hydration to complete all 130 cards
    await sleep(120);
    assert.equal(grid.children.length, 130);
    assert.equal(grid.getAttribute("data-render-pending"), null);

    // Snapshot DOM node identity map -> sort by rating -> exact keyed nodes reused!
    const beforeNodes = new Map(grid.children.map(el => [el.getAttribute("data-href"), el]));
    const sortSelect = view.container.querySelector(".media-search-sort select");
    sortSelect.value = "rating";
    sortSelect.dispatchEvent({ type: "change" });
    await sleep(80);
    assert.equal(grid.children.length, 130);
    let reusedCount = 0;
    for (const el of grid.children) {
      if (beforeNodes.get(el.getAttribute("data-href")) === el) reusedCount += 1;
    }
    assert.equal(reusedCount, 130, "all 130 keyed Search card DOM nodes must be reused across sort");

    // Rapid consecutive query changes -> only final query cards remain
    const searchInput = view.container.querySelector("input");
    searchInput.value = "科幻";
    searchInput.dispatchEvent({ type: "input" });
    await sleep(30);
    searchInput.value = "银河铁道之夜";
    searchInput.dispatchEvent({ type: "input" });
    await sleep(180);
    assert.equal(grid.children.length, 1);
    assert.ok(grid.children[0].textContent.includes("银河铁道之夜"));

    // Image error fallback cleanly removes broken image and inserts fallback span
    const img0 = grid.children[0].querySelector("img");
    assert.ok(img0);
    img0.dispatchEvent({ type: "error" });
    assert.equal(grid.children[0].querySelector("img"), null);
    assert.ok(grid.children[0].querySelector(".media-search-cover-fallback"));

    view.unmount();
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 0);
    win.__mediaLibraryIndex.disposeAll();
  });

  it("switches Category between poster and list mode via pure CSS class toggle with zero card recreation", async () => {
    const env = createMockObsidian({ vaultName: "disposable-test-vault" });
    seedLargeLibrary(env, 100);
    const win = createSharedTestWindow(domain);

    const view = await mountRealView({
      viewRelPath: "媒体库/视图/类别页/view.js",
      env,
      domain,
      sharedWindow: win,
      currentPath: "媒体库/导航/全部作品.md"
    });

    const gallery = view.container.querySelector(".media-category-gallery");
    assert.equal(gallery.children.length, 48, "initial synchronous Category batch must be 48 cards");
    await sleep(120);
    assert.equal(gallery.children.length, 100);

    const originalCards = [...gallery.children];
    const buttons = view.container.querySelectorAll(".media-category-view-switch button");
    const gridBtn = buttons[0];
    const listBtn = buttons[1];

    // Toggle to list view -> ZERO card recreation, exact same 100 DOM nodes!
    listBtn.dispatchEvent({ type: "click" });
    assert.equal(gallery.classList.contains("is-list"), true);
    assert.equal(gallery.children.length, 100);
    for (let i = 0; i < 100; i++) {
      assert.equal(gallery.children[i], originalCards[i], "poster->list switch must preserve exact card DOM nodes");
    }

    // Toggle back to poster view -> ZERO card recreation!
    gridBtn.dispatchEvent({ type: "click" });
    assert.equal(gallery.classList.contains("is-list"), false);
    for (let i = 0; i < 100; i++) {
      assert.equal(gallery.children[i], originalCards[i], "list->poster switch must preserve exact card DOM nodes");
    }

    view.unmount();
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 0);
    win.__mediaLibraryIndex.disposeAll();
  });

  it("updates Annual Review records partially without rebuilding summary/charts/selects and uses native lazy images", async () => {
    const env = createMockObsidian({ vaultName: "disposable-test-vault" });
    seedLargeLibrary(env, 90);
    const win = createSharedTestWindow(domain);

    const view = await mountRealView({
      viewRelPath: "媒体库/视图/回顾/view.js",
      env,
      domain,
      sharedWindow: win,
      currentPath: "媒体库/导航/回顾.md"
    });

    await sleep(120);

    const summaryEl = view.container.querySelector(".media-review-summary");
    const monthsEl = view.container.querySelector(".media-review-months");
    const typeSelect = view.container.querySelector(".media-review-filters select");
    const recordList = view.container.querySelector(".media-review-record-list");
    assert.ok(summaryEl && monthsEl && typeSelect && recordList);

    const initialCount = recordList.children.length;
    assert.ok(initialCount > 0);

    // Verify native lazy <img> instead of eager style.backgroundImage
    const coverImgs = view.container.querySelectorAll(".media-review-record-cover img, .media-review-highlight-cover img, .media-review-ongoing-cover img");
    assert.ok(coverImgs.length > 0, "Review covers must mount native <img> tags");
    assert.ok(coverImgs.every(img => img.getAttribute("loading") === "lazy" && img.getAttribute("decoding") === "async"));
    const recordCovers = view.container.querySelectorAll(".media-review-record-cover");
    assert.ok(recordCovers.every(c => !c.style.backgroundImage), "no eager CSS backgroundImage on record covers");

    // Change type filter -> summary, month chart, and <select> DOM nodes MUST remain identical!
    typeSelect.value = "movie";
    typeSelect.dispatchEvent({ type: "change" });
    await sleep(80);
    assert.equal(view.container.querySelector(".media-review-summary"), summaryEl, "summary must not be rebuilt on filter change");
    assert.equal(view.container.querySelector(".media-review-months"), monthsEl, "month chart must not be rebuilt on filter change");
    assert.equal(view.container.querySelector(".media-review-filters select"), typeSelect, "filter select must stay mounted to preserve focus");
    assert.ok(recordList.children.length > 0 && recordList.children.length < initialCount);

    // Click an active month button -> summary & selects STILL preserved, active class updated, records filtered!
    const monthBtn = view.container.querySelector(".media-review-month.has-records");
    monthBtn.dispatchEvent({ type: "click" });
    await sleep(80);
    assert.equal(view.container.querySelector(".media-review-summary"), summaryEl, "summary must not be rebuilt on month click");
    assert.equal(monthBtn.classList.contains("is-active"), true);
    const clearBtn = view.container.querySelector(".media-review-clear-month");
    assert.equal(clearBtn.hidden, false);

    // Clear month filter
    clearBtn.dispatchEvent({ type: "click" });
    await sleep(80);
    assert.equal(monthBtn.classList.contains("is-active"), false);
    assert.equal(clearBtn.hidden, true);

    view.unmount();
    assert.equal(win.__mediaLibraryLifecycle.getStats().activeScopes, 0);
    win.__mediaLibraryIndex.disposeAll();
  });
});

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const {
  createSharedTestWindow,
  createSecondaryWindow,
  mountRealView
} = require("../fixtures/view-runner.js");

const domain = createMediaLibraryDomain();

function seedSharedLibrary(env) {
  env.app.plugins.plugins.dataview = { index: { revision: 1 } };

  env.seedFile("媒体库/合集/诺兰宇宙.md", {
    note_type: "media_collection",
    collection_kind: "collection",
    title: "诺兰宇宙",
    aliases: ["NolanVerse"],
    collections: []
  });
  env.seedFile("媒体库/合集/黑暗骑士三部曲.md", {
    note_type: "media_collection",
    collection_kind: "series",
    title: "黑暗骑士三部曲",
    aliases: ["TDK"],
    collections: ["[[诺兰宇宙]]"]
  });
  env.seedFile("媒体库/作品/蝙蝠侠：侠影之谜.md", {
    note_type: "media",
    media_type: "movie",
    title: "蝙蝠侠：侠影之谜",
    original_title: "Batman Begins",
    status: "已完成",
    rating: 4.5,
    favorite: true,
    release_date: "2005-06-15",
    added_at: "2025-01-10",
    directors: ["克里斯托弗·诺兰"],
    genres: ["动作", "犯罪"],
    series: "[[黑暗骑士三部曲]]",
    collections: []
  });
  env.seedFile("媒体库/作品/蝙蝠侠：黑暗骑士.md", {
    note_type: "media",
    media_type: "movie",
    title: "蝙蝠侠：黑暗骑士",
    original_title: "The Dark Knight",
    status: "已完成",
    rating: 5,
    favorite: true,
    release_date: "2008-07-18",
    added_at: "2025-01-20",
    directors: ["克里斯托弗·诺兰"],
    genres: ["动作", "剧情"],
    series: "[[黑暗骑士三部曲]]",
    collections: []
  });
  env.seedFile("媒体库/作品/星际穿越.md", {
    note_type: "media",
    media_type: "movie",
    title: "星际穿越",
    original_title: "Interstellar",
    status: "待体验",
    rating: 0,
    favorite: false,
    release_date: "2014-11-07",
    added_at: "2025-02-01",
    directors: ["克里斯托弗·诺兰"],
    genres: ["科幻"],
    series: "",
    collections: ["[[诺兰宇宙]]"]
  });
  env.seedFile("媒体库/作品/绝命毒师.md", {
    note_type: "media",
    media_type: "tv",
    title: "绝命毒师",
    original_title: "Breaking Bad",
    status: "进行中",
    rating: 4.8,
    favorite: false,
    release_date: "2008-01-20",
    added_at: "2025-02-15",
    directors: ["文斯·吉里根"],
    genres: ["犯罪", "剧情"],
    series: "",
    collections: []
  });
  env.seedFile("媒体库/导航/搜索.md", { note_type: "navigation", title: "搜索" });
  env.seedFile("媒体库/导航/电影.md", { note_type: "navigation", title: "电影" });
  env.seedFile("媒体库/导航/全部作品.md", { note_type: "navigation", title: "全部作品" });
}

describe("Phase 3.4.2 — Search & Category Shared Index Integration", () => {
  it("shares a single MediaIndexService snapshot across Search, Category, and popout windows without duplicating listeners", async () => {
    const env = createMockObsidian({ vaultName: "disposable-test-vault" });
    seedSharedLibrary(env);
    const sharedWindow = createSharedTestWindow(domain);
    const popoutWin = createSecondaryWindow(sharedWindow);

    // 1. Mount Search in main window (cold build -> fullRebuilds = 1)
    const searchView = await mountRealView({
      viewRelPath: "媒体库/视图/搜索/view.js",
      env,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/搜索.md"
    });

    const svc = sharedWindow.__mediaLibraryIndex.getForVault(env.app);
    assert.equal(svc.getStats().fullRebuilds, 1);
    assert.equal(svc.getStats().cacheHits, 0);
    assert.equal(env.listenerCount("create"), 1, "single vault create listener");
    assert.equal(env.listenerCount("delete"), 1, "single vault delete listener");

    // Verify all 4 works rendered initially
    const initialCards = searchView.container.querySelectorAll(".media-search-card");
    assert.equal(initialCards.length, 4);

    // 2. Filter Search by inherited collection alias ("NolanVerse") -> matches 2 TDK movies + Interstellar = 3
    const searchInput = searchView.container.querySelector("input");
    searchInput.value = "NolanVerse";
    searchInput.dispatchEvent({ type: "input" });
    await new Promise(r => setTimeout(r, 150));

    const nolanCards = searchView.container.querySelectorAll(".media-search-card");
    assert.equal(nolanCards.length, 3, "inherited series->collection alias + direct collection match");
    const titles = nolanCards.map(c => c.querySelector(".media-search-card-title").textContent);
    assert.ok(titles.includes("蝙蝠侠：黑暗骑士"));
    assert.ok(titles.includes("蝙蝠侠：侠影之谜"));
    assert.ok(titles.includes("星际穿越"));

    // 3. Mount Category (电影) in main window -> WARM cache hit (fullRebuilds stays 1!)
    const movieCat = await mountRealView({
      viewRelPath: "媒体库/视图/类别页/view.js",
      env,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/电影.md"
    });
    assert.equal(svc.getStats().fullRebuilds, 1, "Category must reuse warm snapshot without rebuild");
    assert.equal(svc.getStats().cacheHits, 1);
    assert.equal(env.listenerCount("create"), 1, "no duplicate vault subscriptions");
    assert.equal(movieCat.container.querySelectorAll(".media-category-card").length, 3);

    // Category text filter on inherited series alias "TDK" -> 2 movies
    const catInput = movieCat.container.querySelector("input");
    catInput.value = "TDK";
    catInput.dispatchEvent({ type: "input" });
    await new Promise(r => setTimeout(r, 150));
    assert.equal(movieCat.container.querySelectorAll(".media-category-card").length, 2);

    // 4. Mount Category (全部作品) in a secondary popout window -> STILL warm cache hit!
    const allCatPopout = await mountRealView({
      viewRelPath: "媒体库/视图/类别页/view.js",
      env,
      domain,
      sharedWindow,
      targetDocument: popoutWin.document,
      currentPath: "媒体库/导航/全部作品.md"
    });
    assert.equal(svc.getStats().fullRebuilds, 1);
    assert.equal(svc.getStats().cacheHits, 2);
    assert.equal(env.listenerCount("create"), 1);
    assert.equal(allCatPopout.container.querySelectorAll(".media-category-card").length, 4);

    // 5. Modify a series's parent collection -> incremental update -> remount Search reflects removal!
    env.setFrontmatterDirect("媒体库/合集/黑暗骑士三部曲.md", { collections: [] });
    svc.markDirtyPath("媒体库/合集/黑暗骑士三部曲.md");
    searchView.unmount();
    const searchAfterEdit = await mountRealView({
      viewRelPath: "媒体库/视图/搜索/view.js",
      env,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/搜索.md"
    });
    // Persisted state still has query="nolanverse", so now ONLY Interstellar (direct) should match!
    const afterCards = searchAfterEdit.container.querySelectorAll(".media-search-card");
    assert.equal(afterCards.length, 1, "removing series from collection removes inherited works from search");
    assert.equal(afterCards[0].querySelector(".media-search-card-title").textContent, "星际穿越");
    assert.equal(svc.getStats().incrementalUpdates, 1);
    assert.equal(svc.getStats().fullRebuilds, 1, "incremental group patch avoided full rebuild");

    movieCat.unmount();
    allCatPopout.unmount();
    searchAfterEdit.unmount();
    sharedWindow.__mediaLibraryIndex.disposeAll();
  });

  it("isolates shared index state across different vaults", async () => {
    const envA = createMockObsidian({ vaultName: "vault-alpha" });
    const envB = createMockObsidian({ vaultName: "vault-beta" });
    seedSharedLibrary(envA);
    envB.app.plugins.plugins.dataview = { index: { revision: 1 } };
    envB.seedFile("媒体库/作品/仅B库作品.md", {
      note_type: "media",
      media_type: "movie",
      title: "仅B库作品",
      status: "待体验"
    });
    envB.seedFile("媒体库/导航/搜索.md", { note_type: "navigation", title: "搜索" });

    const sharedWindow = createSharedTestWindow(domain);
    const viewA = await mountRealView({
      viewRelPath: "媒体库/视图/搜索/view.js",
      env: envA,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/搜索.md"
    });
    const viewB = await mountRealView({
      viewRelPath: "媒体库/视图/搜索/view.js",
      env: envB,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/搜索.md"
    });

    assert.equal(viewA.container.querySelectorAll(".media-search-card").length, 4);
    assert.equal(viewB.container.querySelectorAll(".media-search-card").length, 1);
    assert.equal(
      viewB.container.querySelector(".media-search-card-title").textContent,
      "仅B库作品"
    );

    viewA.unmount();
    viewB.unmount();
    sharedWindow.__mediaLibraryIndex.disposeAll();
  });

  it("reuses shared MediaIndexService in Collection Relationship Index and Collection Page with accurate direct/inherited/independent members", async () => {
    const env = createMockObsidian({ vaultName: "disposable-test-vault" });
    seedSharedLibrary(env);
    env.seedFile("媒体库/导航/合集索引.md", { note_type: "navigation", title: "合集索引" });
    const sharedWindow = createSharedTestWindow(domain);

    // Warm the index via Search first
    const searchView = await mountRealView({
      viewRelPath: "媒体库/视图/搜索/view.js",
      env,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/搜索.md"
    });
    const svc = sharedWindow.__mediaLibraryIndex.getForVault(env.app);
    assert.equal(svc.getStats().fullRebuilds, 1);

    // Mount Collection Relationship Index -> MUST be a warm cache hit!
    const colIndexView = await mountRealView({
      viewRelPath: "媒体库/视图/合集关系索引/view.js",
      env,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/合集索引.md"
    });
    assert.equal(svc.getStats().fullRebuilds, 1, "合集关系索引 must reuse warm snapshot");
    assert.equal(svc.getStats().cacheHits, 1);

    // Default selected group is 诺兰宇宙 (collection): 3 total works (2 inherited + 1 independent)
    assert.equal(colIndexView.container.querySelector(".media-collection-index-total").textContent, "共 3 部作品");
    const relRows = colIndexView.container.querySelectorAll(".media-collection-index-relation-title");
    assert.equal(relRows.length, 1);
    assert.equal(relRows[0].textContent, "黑暗骑士三部曲");
    const indepWorks = colIndexView.container.querySelectorAll(".media-collection-index-work");
    assert.equal(indepWorks.length, 1, "only Interstellar is an independent member of 诺兰宇宙");
    assert.ok(indepWorks[0].textContent.includes("星际穿越"));

    // Click linked series row -> switches panel to 黑暗骑士三部曲 (2 works ordered 2005 -> 2008)
    colIndexView.container.querySelector(".media-collection-index-relation").dispatchEvent({ type: "click" });
    assert.equal(colIndexView.container.querySelector(".media-collection-index-total").textContent, "共 2 部作品");
    const seriesWorks = colIndexView.container.querySelectorAll(".media-collection-index-work");
    assert.equal(seriesWorks.length, 2);
    assert.ok(seriesWorks[0].textContent.includes("侠影之谜"));
    assert.ok(seriesWorks[1].textContent.includes("黑暗骑士"));

    // Mount Collection Page (合集页) -> ALSO warm cache hit!
    const colPage = await mountRealView({
      viewRelPath: "媒体库/视图/合集页/view.js",
      env,
      domain,
      sharedWindow,
      currentPath: "媒体库/合集/诺兰宇宙.md"
    });
    assert.equal(svc.getStats().fullRebuilds, 1, "合集页 must reuse warm snapshot");
    assert.equal(svc.getStats().cacheHits, 2);
    assert.ok(colPage.container.textContent.includes("诺兰宇宙"));
    assert.ok(colPage.container.textContent.includes("星际穿越"));
    assert.ok(colPage.container.textContent.includes("蝙蝠侠：黑暗骑士"));

    // Remove series from collection -> incremental update -> remount 合集关系索引 shows 1 work
    env.setFrontmatterDirect("媒体库/合集/黑暗骑士三部曲.md", { collections: [] });
    svc.markDirtyPath("媒体库/合集/黑暗骑士三部曲.md");
    colIndexView.unmount();
    const colIndexAfter = await mountRealView({
      viewRelPath: "媒体库/视图/合集关系索引/view.js",
      env,
      domain,
      sharedWindow,
      currentPath: "媒体库/导航/合集索引.md"
    });
    assert.equal(colIndexAfter.container.querySelector(".media-collection-index-total").textContent, "共 1 部作品");
    assert.equal(colIndexAfter.container.querySelectorAll(".media-collection-index-relation").length, 0);
    assert.equal(svc.getStats().incrementalUpdates, 1);
    assert.equal(svc.getStats().fullRebuilds, 1);

    searchView.unmount();
    colPage.unmount();
    colIndexAfter.unmount();
    sharedWindow.__mediaLibraryIndex.disposeAll();
  });
});

it("refreshes an already mounted Search after a status change and releases its refresh listener", async () => {
  const env = createMockObsidian({ vaultName: "disposable-search-refresh" });
  seedSharedLibrary(env);
  const workspace = env.app.workspace;
  const handlers = new Set();
  workspace.on = (event, callback) => {
    const ref = { event, callback };
    handlers.add(ref);
    return ref;
  };
  workspace.offref = ref => handlers.delete(ref);
  workspace.trigger = (event, ...args) => {
    for (const ref of [...handlers]) if (ref.event === event) ref.callback(...args);
  };
  const sharedWindow = createSharedTestWindow(domain);
  const view = await mountRealView({
    viewRelPath: "媒体库/视图/搜索/view.js", env, domain, sharedWindow, currentPath: "媒体库/导航/搜索.md"
  });
  const needle = "绝命毒师";
  const cards = () => view.container.querySelectorAll(".media-search-card");
  const showsChangedWork = () => cards().some(card => card.textContent.includes(needle));
  const select = view.container.querySelector('select[aria-label="状态筛选"]');
  select.value = "已完成";
  select.dispatchEvent({ type: "change" });
  assert.equal(showsChangedWork(), false);
  env.setFrontmatterDirect("媒体库/作品/绝命毒师.md", { status: "已完成" });
  env.app.plugins.plugins.dataview.index.revision += 1;
  workspace.trigger("dataview:refresh-views");
  await new Promise(resolve => setTimeout(resolve, 170));
  assert.equal(showsChangedWork(), true, "open Search must use the new index after Dataview refresh");
  const listenerCount = handlers.size;
  view.component.unload();
  assert.equal(handlers.size, listenerCount - 1, "closing Search removes its refresh handler only");
});

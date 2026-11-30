await dv.view("媒体库/视图/主题");
await dv.view("媒体库/视图/生命周期");
await dv.view("媒体库/视图/索引");
await dv.view("媒体库/视图/渲染");
await dv.view("媒体库/视图/查询");

const indexController = window.__mediaLibraryIndex;
const renderController = window.__mediaLibraryRender;
const queryController = window.__mediaLibraryQuery;
const viewDoc = dv.container?.ownerDocument || document;
const viewWin = viewDoc?.defaultView || window;
const scope = window.__mediaLibraryLifecycle.acquire({
  component: dv.component,
  container: dv.container,
  viewId: "media-category",
  win: viewWin
});

const current = dv.current();
const currentName = current?.file?.name || "";

const typeController = window.__mediaLibraryTypeControllers?.get(app.vault.getName());
const typeDefinitions = typeController?.getTypes() || [];
const typeMeta = Object.fromEntries(typeDefinitions.map(item => [item.label, { ...item, type: item.id }]));
const typeMetaById = Object.fromEntries(typeDefinitions.map(item => [item.id, item]));

const libraryMeta = {
  全部作品: {
    mode: "all",
    label: "全部作品",
    unit: "部",
    subtitle: "在同一处浏览、搜索和筛选媒体库中的所有作品。",
    pending: "待体验",
    active: "进行中"
  },
  待体验: {
    mode: "pending",
    label: "待体验",
    unit: "部",
    subtitle: "从还没有开始的作品中，找到下一部想读、想看或想玩的内容。",
    pending: "待体验",
    active: "进行中"
  },
  暂停中: {
    mode: "paused",
    label: "暂停中",
    unit: "部",
    subtitle: "打开作品，把状态改回进行中，即可继续本次体验。",
    pending: "待体验",
    active: "进行中"
  }
};

const meta = typeMeta[currentName] || libraryMeta[currentName];
if (!meta) {
  dv.paragraph("无法识别当前媒体类别。");
  return;
}

await dv.view("媒体库/视图/导航栏", {
  section: ["pending", "paused"].includes(meta.mode) ? "backlog" : "library",
  showSections: true
});
await dv.view("媒体库/视图/作品卡片");
const artwork = window.__mediaLibraryCardArtwork;

const metaForPage = page => {
  const item = typeMetaById[page.media_type];
  return item ? { ...item, type: item.id } : {
    type: page.media_type || "media",
    label: "作品",
    active: "进行中"
  };
};

const toArray = value => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.array === "function") return value.array();
  return [value];
};

const plainText = value => {
  if (value === null || value === undefined || value === "") return "";
  if (value.path) return value.path.split("/").pop();
  return String(value).replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0];
};

const timestamp = value => {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? 0 : parsed;
};

const numberFrom = value => {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const match = String(value ?? "").replaceAll(",", "").match(/\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : 0;
};

const yearFor = page => {
  if (!page.release_date) return "未知年份";
  if (typeof page.release_date.toFormat === "function") return page.release_date.toFormat("yyyy");
  return String(page.release_date).slice(0, 4);
};

const titleFor = page => page.title || page.file.name;

const coverUrlCache = new Map();
const coverUrl = page => {
  const raw = page.cover?.path ?? String(page.cover || "");
  if (!raw) return "";
  const cacheKey = `${page.file.path}|${raw}`;
  if (coverUrlCache.has(cacheKey)) return coverUrlCache.get(cacheKey);
  const linkPath = raw.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0];
  if (!linkPath) {
    coverUrlCache.set(cacheKey, "");
    return "";
  }
  const file = app.metadataCache.getFirstLinkpathDest(linkPath, page.file.path);
  const resolved = file ? app.vault.getResourcePath(file) : "";
  coverUrlCache.set(cacheKey, resolved);
  return resolved;
};

const progressFor = page => {
  const mediaType = typeController?.progressType(page) || page.media_type || meta.type;
  if (mediaType === "book") {
    const currentPage = numberFrom(page.current_page);
    const total = numberFrom(page.page_count);
    return {
      percent: total > 0 ? Math.min(100, currentPage / total * 100) : 0,
      label: `${currentPage} / ${total || "?"} 页`,
      known: total > 0
    };
  }
  if (mediaType === "series") {
    const currentEpisode = numberFrom(page.current_episode);
    const total = numberFrom(page.episode_count);
    return {
      percent: total > 0 ? Math.min(100, currentEpisode / total * 100) : 0,
      label: `${currentEpisode} / ${total || "?"} 集`,
      known: total > 0
    };
  }
  if (mediaType === "movie") {
    const currentMinutes = numberFrom(page.current_minutes);
    const total = numberFrom(page.runtime_minutes);
    return {
      percent: total > 0 ? Math.min(100, currentMinutes / total * 100) : 0,
      label: `${currentMinutes} / ${total || "?"} 分`,
      known: total > 0
    };
  }
  if (["game", "music"].includes(mediaType)) {
    const percent = Math.max(0, Math.min(100, numberFrom(page.progress_percent)));
    return { percent, label: `${percent}%`, known: true };
  }
  return { percent: 0, label: "", known: false };
};

const addInternalLink = (parent, path, text, cls = "") => {
  const link = parent.createEl("a", { cls: `internal-link ${cls}`.trim(), text });
  link.setAttr("data-href", path);
  link.setAttr("href", path.endsWith(".md") ? path : `${path}.md`);
  return link;
};

const setAppIcon = (element, name) => {
  try {
    const iconSetter = typeof setIcon === "function"
      ? setIcon
      : (typeof require === "function" ? require("obsidian").setIcon : null);
    if (iconSetter) iconSetter(element, name);
    return Boolean(iconSetter);
  } catch (error) {
    return false;
  }
};

const indexService = indexController.getForVault(app, viewDoc);
const selectCategoryEntries = snap => snap.entries.filter(({ page }) =>
  (!meta.type || page.media_type === meta.type)
  && (meta.mode !== "pending" || page.status === "待体验")
  && (meta.mode !== "paused" || page.status === "暂停")
);
let snapshot = indexService.getSnapshot({ app, dv, typeMeta: typeMetaById });
let categoryEntries = selectCategoryEntries(snapshot);
const allItems = categoryEntries.map(entry => entry.page);
const browsableTypeDefinitions = typeController?.getBrowsableTypes(allItems)
  || typeDefinitions.filter(item => allItems.some(page => page.media_type === item.id));

const stateKey = `media-library-category:${app.vault.getName()}:${currentName}`;
const state = queryController.readState(stateKey, {
  filter: "all",
  query: "",
  sort: "recent",
  view: "grid",
  scrollTop: 0
});
const persistState = () => queryController.saveState(stateKey, state);

const root = dv.container.createDiv({ cls: `media-category-page is-${meta.type || meta.mode}` });
const header = root.createDiv({ cls: "media-category-header" });
const headerCopy = header.createDiv({ cls: "media-category-header-copy" });
addInternalLink(headerCopy, "媒体库/首页", "← 媒体库", "media-category-back");

const titleRow = headerCopy.createDiv({ cls: "media-category-title-row" });
titleRow.createEl("h1", { text: meta.label });
headerCopy.createDiv({ cls: "media-category-subtitle", text: meta.subtitle });

const headerActions = header.createDiv({ cls: "media-category-header-actions" });
headerActions.createSpan({ cls: "media-category-count", text: `${allItems.length} ${meta.unit}` });
if (meta.quickAddChoiceId && typeController?.isEnabled(meta.type)) {
  const addButton = headerActions.createEl("button", { cls: "media-category-add", attr: { type: "button" } });
  const addIcon = addButton.createSpan({ cls: "media-category-add-icon" });
  setAppIcon(addIcon, "plus");
  addButton.createSpan({ text: meta.add });
  addButton.addEventListener("click", () => {
    typeController?.launch(meta.type);
  });
}

const toolbar = root.createDiv({ cls: "media-category-toolbar" });
const filters = toolbar.createDiv({ cls: "media-category-filters", attr: { role: "group", "aria-label": "筛选作品" } });
const filterDefs = meta.mode === "pending" || meta.mode === "paused"
  ? [
      ["all", "全部", () => true],
      ...browsableTypeDefinitions.map(item => [item.id, item.label, page => page.media_type === item.id])
    ]
  : [
      ["all", "全部", () => true],
      ["pending", meta.pending, page => page.status === "待体验"],
      ["active", meta.active, page => page.status === "进行中"],
      ["paused", "暂停", page => page.status === "暂停"],
      ["finished", "已完成", page => page.status === "已完成"],
      ["high", "高分", page => typeof page.rating === "number" && page.rating >= 4]
    ];
if (!filterDefs.some(([key]) => key === state.filter)) state.filter = "all";
if (!["recent", "rating", "year", "title"].includes(state.sort)) state.sort = "recent";
if (!["grid", "list"].includes(state.view)) state.view = "grid";
state.query = queryController.normalize(state.query);

const tools = toolbar.createDiv({ cls: "media-category-tools" });
const searchWrap = tools.createDiv({ cls: "media-category-search" });
const searchIcon = searchWrap.createSpan({ cls: "media-category-tool-icon" });
setAppIcon(searchIcon, "search");
const search = searchWrap.createEl("input", {
  attr: { type: "search", placeholder: `搜索${meta.label}`, "aria-label": `搜索${meta.label}` }
});
search.value = state.query;

const sortWrap = tools.createDiv({ cls: "media-category-sort" });
sortWrap.createSpan({ text: "排序：" });
const sort = sortWrap.createEl("select", { attr: { "aria-label": "排序方式" } });
for (const [value, label] of [["recent", "最近加入"], ["rating", "评分最高"], ["year", "发行时间"], ["title", "标题"]]) {
  sort.createEl("option", { text: label, attr: { value } });
}
sort.value = state.sort;

const viewSwitch = tools.createDiv({ cls: "media-category-view-switch", attr: { "aria-label": "显示方式" } });
const gridButton = viewSwitch.createEl("button", { cls: "is-active", attr: { type: "button", "aria-label": "海报视图", "aria-pressed": "true" } });
const listButton = viewSwitch.createEl("button", { attr: { type: "button", "aria-label": "列表视图", "aria-pressed": "false" } });
gridButton.toggleClass("is-active", state.view === "grid");
gridButton.setAttr("aria-pressed", state.view === "grid" ? "true" : "false");
listButton.toggleClass("is-active", state.view === "list");
listButton.setAttr("aria-pressed", state.view === "list" ? "true" : "false");
if (setAppIcon(gridButton, "layout-grid") && setAppIcon(listButton, "list")) {
} else {
  gridButton.setText("海报");
  listButton.setText("列表");
}

const gallery = root.createDiv({ cls: "media-category-gallery" });
const empty = root.createDiv({ cls: "media-category-empty" });

const filterPredicates = new Map(filterDefs.map(([key, , predicate]) => [key, predicate]));
const zhCnCollator = typeof Intl !== "undefined" && typeof Intl.Collator === "function"
  ? new Intl.Collator("zh-CN")
  : null;
const compareTitle = (a, b) => (zhCnCollator ? zhCnCollator.compare(a, b) : a.localeCompare(b, "zh-CN"));

const compareEntries = (a, b) => {
  if (state.sort === "rating") {
    return (Number(b.page.rating || 0) - Number(a.page.rating || 0)) || compareTitle(a.title, b.title);
  }
  if (state.sort === "year") {
    return (b.releaseMs - a.releaseMs) || compareTitle(a.title, b.title);
  }
  if (state.sort === "title") return compareTitle(a.title, b.title);
  return (b.addedAtMs - a.addedAtMs) || (b.mtimeMs - a.mtimeMs);
};

const cardSignature = entry => {
  const { page } = entry;
  return `${entry.title}|${page.media_type || ""}|${page.status || ""}|${page.rating ?? ""}|${page.release_date || ""}|${plainText(page.cover)}|${page.current_page ?? ""}|${page.page_count ?? ""}|${page.current_episode ?? ""}|${page.episode_count ?? ""}|${page.current_minutes ?? ""}|${page.runtime_minutes ?? ""}|${page.progress_percent ?? ""}|${entry.mtimeMs || 0}`;
};

const createCardElement = (entry, index = 0) => {
  const { page } = entry;
  const itemMeta = metaForPage(page);
  const title = titleFor(page);
  const card = viewDoc.createElement("a");
  card.addClass("media-category-card", "internal-link", `is-${itemMeta.type}`);
  card.setAttr("data-href", page.file.path);
  card.setAttr("href", page.file.path);
  card.setAttr("aria-label", `打开 ${title}`);

  const cover = card.createDiv({ cls: "media-category-cover" });
  artwork.mount(cover, {
    url: coverUrl(page), alt: `${title}封面`,
    label: itemMeta.label,
    fallbackClass: "media-category-cover-fallback",
    priority: index < 8 ? "high" : "low"
  });

  if (page.status === "进行中") cover.createSpan({ cls: "media-category-cover-state", text: itemMeta.active });

  const copy = card.createDiv({ cls: "media-category-card-copy" });
  copy.createDiv({ cls: "media-category-card-title", text: title, attr: { title } });

  const genres = toArray(page.genres).map(plainText).filter(Boolean).slice(0, 2);
  const secondary = [yearFor(page), genres.join(" / ")].filter(Boolean).join(" · ");
  copy.createDiv({ cls: "media-category-card-secondary", text: secondary });

  const statusRow = copy.createDiv({ cls: "media-category-card-status" });
  const status = statusRow.createSpan({ cls: `media-category-status is-${page.status || "unset"}` });
  status.createSpan({ cls: "media-category-status-dot" });
  status.createSpan({ text: page.status === "进行中" ? itemMeta.active : (page.status || "未设置") });
  if (typeof page.rating === "number" && page.rating > 0) {
    statusRow.createSpan({ cls: "media-category-rating", text: `★ ${page.rating.toFixed(1)}` });
  } else if (page.status === "进行中") {
    statusRow.createSpan({ cls: "media-category-rating is-empty", text: "未评分" });
  }

  if (page.status === "进行中") {
    const progress = progressFor(page);
    if (progress.label) {
      const progressRow = copy.createDiv({ cls: "media-category-progress" });
      const track = progressRow.createDiv({ cls: "media-category-progress-track" });
      track.toggleClass("is-unknown", !progress.known);
      const fill = track.createDiv({ cls: "media-category-progress-fill" });
      fill.style.width = `${progress.percent}%`;
      progressRow.createSpan({ cls: "media-category-progress-label", text: progress.label });
    }
  }
  return card;
};

gallery.toggleClass("is-list", state.view === "list");

let initialRender = true;
const listRenderer = renderController.createListRenderer({
  container: gallery,
  scope,
  win: viewWin,
  indexService,
  getKey: entry => entry.path,
  getSignature: cardSignature,
  createNode: createCardElement,
  initialBatchSize: 48,
  batchBudgetMs: 8,
  minBatchSize: 24,
  maxBatchSize: 96,
  syncReorderLimit: 120,
  onStaleIndex: () => {
    if (scope.isDisposed() || !root.isConnected) return;
    snapshot = indexService.getSnapshot({ app, dv, typeMeta: typeMetaById });
    categoryEntries = selectCategoryEntries(snapshot);
    render();
  }
});

const refresh = queryController.createRenderQueue(root, () => render(), scope);
const render = () => {
  refresh.cancel();
  const predicate = filterPredicates.get(state.filter);
  const compiled = state.query ? indexController.compileQuery(state.query) : null;
  const visible = [];
  for (let i = 0; i < categoryEntries.length; i++) {
    const entry = categoryEntries[i];
    if (predicate && !predicate(entry.page)) continue;
    if (compiled && !indexController.matchesCompiled(entry, compiled)) continue;
    visible.push(entry);
  }
  if (visible.length > 1) visible.sort(compareEntries);
  gallery.toggleClass("is-list", state.view === "list");
  empty.toggleClass("is-visible", visible.length === 0);
  const emptyLabel = meta.mode ? "作品" : meta.label;
  empty.setText(state.query ? `没有找到与“${search.value.trim()}”匹配的${emptyLabel}。` : `这里暂时没有${emptyLabel}。`);

  const batchSize = initialRender && state.scrollTop > 400
    ? Math.min(160, Math.max(48, Math.ceil(state.scrollTop / 90) + 48))
    : 48;
  initialRender = false;
  listRenderer.render(visible, { initialBatchSize: batchSize });
  persistState();
};

for (const [key, label, predicate] of filterDefs) {
  const count = allItems.filter(predicate).length;
  const button = filters.createEl("button", {
    cls: key === state.filter ? "is-active" : "",
    attr: { type: "button", "aria-pressed": key === state.filter ? "true" : "false" }
  });
  button.createSpan({ text: label });
  button.createSpan({ cls: "media-category-filter-count", text: String(count) });
  button.addEventListener("click", () => {
    state.filter = key;
    for (const sibling of filters.querySelectorAll("button")) {
      const selected = sibling === button;
      sibling.toggleClass("is-active", selected);
      sibling.setAttr("aria-pressed", selected ? "true" : "false");
    }
    render();
  });
}

search.addEventListener("input", () => {
  const query = queryController.normalize(search.value);
  if (query === state.query) return;
  state.query = query;
  persistState();
  refresh.schedule();
});

sort.addEventListener("change", () => {
  state.sort = sort.value;
  render();
});

// Poster <-> list switch uses pure CSS class toggling without destroying or recreating cards
const applyViewMode = nextView => {
  if (state.view === nextView) return;
  state.view = nextView;
  const isList = nextView === "list";
  gridButton.toggleClass("is-active", !isList);
  listButton.toggleClass("is-active", isList);
  gridButton.setAttr("aria-pressed", isList ? "false" : "true");
  listButton.setAttr("aria-pressed", isList ? "true" : "false");
  gallery.toggleClass("is-list", isList);
  persistState();
};

gridButton.addEventListener("click", () => applyViewMode("grid"));
listButton.addEventListener("click", () => applyViewMode("list"));

render();
queryController.bindScroll(root, state, persistState, scope);

// Keep Obsidian's own history and note paths; layer only library navigation on top.
const currentPath = dv.current()?.file?.path || "";
const section = input?.section;
const vaultName = app.vault.getName();

// Mount the nav shell at the top of dv.container before any async view awaits
// so callers that render into dv.container never appear above the navigation bar.
const shell = dv.container.createDiv({ cls: "media-library-nav-shell" });
if (dv.container.firstChild !== shell) dv.container.prepend(shell);

if (!window.__mediaLibraryTypeControllers?.has(vaultName)) await dv.view("媒体库/视图/主题");
await dv.view("媒体库/视图/入口动作");

const destinations = [
  ["home", "首页", "媒体库/首页.md"],
  ["library", "资料库", "媒体库/导航/全部作品.md"],
  ["backlog", "待体验", "媒体库/导航/待体验.md"],
  ["review", "回顾", "媒体库/导航/回顾.md"],
  ["settings", "设置", "媒体库/导航/设置.md"],
];

const createLink = (parent, label, path, selected = false) => parent.createEl("a", {
  cls: "internal-link media-library-nav-link",
  text: label,
  attr: {
    href: path,
    "data-href": path,
    ...(selected ? { "aria-current": path === currentPath ? "page" : "location" } : {}),
  },
});

const main = shell.createDiv({ cls: "media-library-nav-row" });
const nav = main.createEl("nav", {
  cls: "media-library-primary-nav",
  attr: { "aria-label": "媒体库导航" },
});
for (const [id, label, path] of destinations) createLink(nav, label, path, id === section);

if (section !== "home") {
  const actions = main.createDiv({ cls: "media-library-nav-actions", attr: { role: "group", "aria-label": "作品快捷操作" } });
  if (currentPath !== "媒体库/导航/搜索.md") createLink(actions, "搜索作品", "媒体库/导航/搜索.md");
  const add = actions.createEl("button", { cls: "mod-cta media-library-nav-add", text: "新增作品", attr: { type: "button" } });
  add.addEventListener("click", () => window.__mediaLibraryEntryActions.get(vaultName).openTypePicker());
}

const secondary = section === "library" ? [
  ["全部作品", "媒体库/导航/全部作品.md"],
  ["合集与系列", "媒体库/导航/合集索引.md"],
] : section === "backlog" ? [
  ["待体验", "媒体库/导航/待体验.md"],
  ["暂停中", "媒体库/导航/暂停中.md"],
] : [];
if (input?.showSections && secondary.length) {
  const subnav = shell.createEl("nav", { cls: "media-library-secondary-nav", attr: { "aria-label": "当前分区" } });
  for (const [label, path] of secondary) createLink(subnav, label, path, currentPath === path || input?.subsection === path);
}

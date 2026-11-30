#!/usr/bin/env node
"use strict";

/**
 * Desktop browser simulation using actual Obsidian preview DOM and app CSS.
 * Run with PLAYWRIGHT_MODULE pointing to an installed playwright package if
 * it isn't resolvable from this repo. Optional --artifacts is an absolute dir.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseCliArgs, resolveVaultName, resolveObsidianVault, evalInObsidian,
  buildOwnedFixtureTrackerCode, snapshotProtectedFiles, assertProtectedFilesUnchanged } =
  require("../fixtures/obsidian-harness");

const args = parseCliArgs();
const info = resolveObsidianVault(resolveVaultName(), { requireDisposable: true, expectedPath: args["vault-path"] });
const protectedFiles = snapshotProtectedFiles(info.path);
const root = path.resolve(__dirname, "../..");
const read = rel => fs.readFileSync(path.join(root, rel), "utf8");

async function collect() {
  const baseMobile = read("媒体库/视图/主题/mobile.css");
  const result = evalInObsidian(info.name, `(async () => {
    ${buildOwnedFixtureTrackerCode()}
    const tracker = createOwnedFixtureTracker(app), { workspace: w, vault: v } = app;
    const previous = w.getMostRecentLeaf(), leaf = w.getLeaf("tab");
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const until = async (fn, label) => {
      for (let i = 0; i < 100; i++) { const val = fn(); if (val) return val; await wait(50); }
      throw new Error("Preview not ready: " + label);
    };
    const stamps = ["长标题续看检测：在城市尽头寻找春天", "下一站是银河", "海风小剧场"];
    const ident = "SML-TEST-MOBILE-" + Date.now();
    const targets = [
      ["首页", "媒体库/首页.md", ".media-home-dashboard .media-home-active-item"],
      ...[
        "全部作品","搜索","电影","电视剧","动漫","图书","游戏","短剧","纪录片","综艺","音乐",
        "合集索引","待体验","暂停中","回顾","设置","数据健康"
      ].map(label => [label, "媒体库/导航/" + label + ".md", ".media-library-nav-shell nav"])
    ];
    const pages = {};
    let modal, emittedCss;
    const body = document.body, styleId = "media-library-mobile-layout";
    const savedStyle = document.getElementById(styleId);
    if (body.classList.contains("is-mobile")) throw new Error("This harness is desktop-only");
    savedStyle?.remove();
    try {
      if (app.plugins.plugins["albus-imagine"] || app.plugins.plugins["realclaudian"])
        throw new Error("Run in a disposable vault without desktop-only plugins");
      const art = ${JSON.stringify(fixtureArt)};
      for (const [i, title] of stamps.entries()) {
        const cover = "媒体库/作品/封面/" + ident + "-" + i + ".svg";
        await tracker.createBinary(cover, new TextEncoder().encode(decodeURIComponent(art[i].split(",")[1])).buffer);
        const file = await tracker.createFile("媒体库/作品/" + ident + "-" + i + ".md", [
          "---", "note_type: media", "media_type: tv", "media_format: series",
          "title: " + JSON.stringify(title), "status: 进行中", "current_episode: " + (i * 7 + 2),
          "episode_count: 24", "cover: " + JSON.stringify("[[" + cover + "]]"), "experience_index: 1", "rating: 8", "cssclasses: [media-library-note]", "---",
          "", "\`\`\`dataviewjs", 'await dv.view("媒体库/视图/作品头图")',
          'await dv.view("媒体库/视图/作品图库")', "\`\`\`"
        ].join("\\n"));
        if (!i) targets.push(["作品详情", file.path, ".media-work-hero"]);
      }
      await until(() => stamps.every((_, i) => app.plugins.plugins.dataview?.index.pages.has(
        "媒体库/作品/" + ident + "-" + i + ".md")), "Dataview fixture index");
      w.setActiveLeaf(leaf, { focus: false });
      for (const [label, rel, ready] of targets) {
        const file = v.getAbstractFileByPath(rel);
        if (!file) throw new Error("Missing target " + rel);
        if (label === "首页") body.classList.add("is-mobile");
        await leaf.openFile(file, { state: { mode: "preview" } });
        const preview = await until(() => {
          const node = leaf.view?.containerEl.querySelector(".markdown-preview-view");
          return node?.querySelector(ready) && node;
        }, label);
        await wait(125);
        if (label === "首页") {
          emittedCss = (await until(() => document.getElementById(styleId), "mobile stylesheet auto-load")).textContent;
          if (document.querySelectorAll("#" + styleId).length !== 1) throw new Error("Duplicate mobile style");
          const posters = [...preview.querySelectorAll(".media-home-active-cover img")].slice(0, 3);
          await Promise.all(posters.map(img => img.decode()));
          if (posters.length !== 3 || posters.some(img => !img.naturalWidth))
            throw new Error("Local Obsidian poster fixture did not load");
          body.classList.remove("is-mobile");
        }
        const clone = preview.cloneNode(true);
        clone.removeAttribute("style");
        // Remove resource URLs: desktop app:// attachments don't resolve in a separate browser.
        for (const img of clone.querySelectorAll('img[src^="app:"],img[src^="file:"]')) img.removeAttribute("src");
        pages[label] = { html: clone.outerHTML, errors: clone.querySelectorAll(".dataview-error").length };
        if (label === "首页") {
          preview.querySelector(".media-home-main-action.is-add").click();
          modal = await until(() => document.querySelector(".modal.media-type-picker-modal"), "Add Work modal");
          pages["新增作品弹窗"] = { html: modal.closest(".modal-container").outerHTML, errors: 0 };
          modal.querySelector(".modal-close-button")?.click();
          modal = null;
          preview.querySelector(".media-home-main-action.is-search").click();
          await until(() => w.getActiveFile()?.path === "媒体库/导航/搜索.md", "Search button opens Search");
        }
      }
      return JSON.stringify({ pages, emittedCss, nativeCss: await (await fetch("app://obsidian.md/app.css")).text() });
    } finally {
      modal?.querySelector(".modal-close-button")?.click();
      body.classList.remove("is-mobile");
      document.getElementById(styleId)?.remove();
      if (savedStyle) document.head.appendChild(savedStyle);
      leaf.detach();
      if (previous) w.setActiveLeaf(previous, { focus: false });
      const cleanup = await tracker.cleanup();
      if (cleanup.remaining) throw new Error("Owned fixtures not fully cleaned");
    }
  })()`, 120000);
  assertProtectedFilesUnchanged(protectedFiles, info.path);
  assert.equal(Object.keys(result.pages || {}).length, 20, typeof result === "string" ? result : "19 pages + Add Work modal");
  assert.equal(result.emittedCss, baseMobile, "Obsidian theme view did not mount the current overlay");
  return result;
}

const sizes = [[320,568],[375,667],[390,844],[393,852],[402,874],[414,896],[430,932],[852,393],[768,1024]];
const fixtureArt = ["#2d31a9", "#107d8b", "#8c3884"].map(color => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="88" height="132" viewBox="0 0 88 132"><rect width="88" height="132" fill="${color}"/><circle cx="53" cy="52" r="23" fill="#ffe09a"/><path d="M0 114 31 69 52 95 70 76 88 101v31H0z" fill="#101741" opacity=".72"/></svg>`
));
const rail = '<div class="mobile-navbar" aria-hidden="true"><div class="mobile-navbar-actions">' +
  ["‹", "⌕", "⊞", "⋯"].map(s => '<span class="mobile-navbar-action">' + s + '</span>').join("") + "</div></div>";

async function measure() {
  const all = sel => [...document.querySelectorAll(sel)].filter(e => e.getBoundingClientRect().width > 0);
  const first = sel => all(sel)[0];
  const box = e => e?.getBoundingClientRect();
  const round = n => Math.round(n * 10) / 10;
  const controls = ":is(button,a[href],summary,[role=button],[role=tab])";
  const owned = '[class*="media-"]';
  const targets = all(`${owned} ${controls}`).filter(e => !e.disabled);
  const short = targets.filter(e => box(e).height < 43.5 || box(e).width < 43.5).length;
  const relevant = all(".media-library-nav-shell,.media-library-nav-actions,.media-home-active-item,.media-search-filters,.media-review-overview,.media-review-record,.media-collection-index-sidebar,.media-collection-index-panel,.media-collection-layout,.media-library-nav-row,.media-library-primary-nav,.media-library-secondary-nav,.media-search-app,.media-category-page,.media-collection-index-app,.media-review-app,.media-health-page,.media-library-settings,.media-work-hero,.media-work-gallery,.media-home-dashboard,.modal");
  const overflow = relevant.map(e => [e.classList[0], round(Math.max(box(e).right - innerWidth, -box(e).left))])
    .filter(([, excess]) => excess > 1).map(([cls]) => cls);
  const clipped = all(owned).filter(e => {
    if (e.childElementCount || e.clientWidth <= 0) return false;
    const style = getComputedStyle(e);
    return (style.textOverflow === "ellipsis" && e.scrollWidth - e.clientWidth > 2) ||
      (Number(style.webkitLineClamp) > 0 && e.scrollHeight - e.clientHeight > 2);
  }).length;
  const scroll = document.querySelector(".markdown-preview-view");
  const actions = all(".media-home-main-action");
  const header = first(".media-home-header"), heading = first(".media-home-active .media-home-section-heading");
  const identity = first(".media-home-identity"), row = first(".media-home-active-item");
  const hero = box(header), next = box(heading), i = box(identity);
  const overlaps = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 &&
     a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  const siblingControls = targets.filter(e => !e.closest("label"));
  const overlapPairs = siblingControls.flatMap((e, idx) => siblingControls.slice(idx + 1)
    .filter(f => e.parentElement === f.parentElement && !e.contains(f) && !f.contains(e) && overlaps(box(e), box(f)))
    .map(f => [e.classList[0] || e.tagName, f.classList[0] || f.tagName].join(" + ")));
  const toolbar = first(".mobile-navbar");
  const nav = first(".media-library-nav-shell");
  const modal = first(".modal");
  const inputs = all('input:not([type=hidden]):not([type=checkbox]):not([type=range]):not([type=radio]),textarea,select');
  const group = all(".media-home-progress-controls button,.media-home-resume-open");
  const badTargets = group.filter(e => box(e).height < 43.5 || box(e).width < 43.5).length;
  const last = targets.filter(e => !toolbar?.contains(e)).sort((a,b) => box(b).bottom - box(a).bottom)[0];
  if (scroll) scroll.scrollTop = scroll.scrollHeight;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const scrollBottomClearance = last && toolbar ? round(box(toolbar).top - box(last).bottom) : null;
  const lastReachable = last && toolbar ? (() => {
    const r = box(last);
    // A landscape poster may be taller than the remaining visible area.
    const visibleTop = Math.max(r.top, box(scroll).top, 0);
    return scrollBottomClearance >= 0 && r.bottom > visibleTop &&
      last.contains(document.elementFromPoint((r.left + r.right) / 2, (visibleTop + r.bottom) / 2));
  })() : null;
  if (scroll) scroll.scrollTop = 0;
  const navLinks = all(".media-library-primary-nav .media-library-nav-link");
  const navSingleRow = navLinks.length === 5 && navLinks.every(e =>
    Math.abs(box(e).top - box(navLinks[0]).top) < 1 &&
    box(e).width >= 44 && box(e).height >= 44 &&
    box(e).left >= 0 && box(e).right <= innerWidth);
  return {
    overflow, overlapPairs, short, clipped, inputsBelow16: inputs.filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).length,
    scrollable: !!scroll && scroll.scrollHeight > scroll.clientHeight + 1,
    modalInViewport: modal ? box(modal).top >= 0 && box(modal).bottom <= innerHeight + 1 : null,
    gallery: !!first(".media-work-gallery"), imagineAction: !!first(".media-work-gallery .media-gallery-imagine"),
    images: all(".media-home-active-cover img").map(e => e.complete && e.naturalWidth > 0),
    home: !hero ? null : {
      width: round(hero.width), height: round(hero.height), row: round(box(row).height),
      gap: round(next.top - hero.bottom), identityGap: round(Math.min(...actions.map(e => box(e).top)) - i.bottom),
      navBeforeHero: box(nav).bottom <= hero.top + 1,
      actionPositions: actions.map(e => getComputedStyle(e).position),
      actionsInside: actions.length === 2 && actions.every(e => {
        const a = box(e);
        return header.contains(e) && a.top >= hero.top && a.bottom <= hero.bottom + 1 &&
          a.left >= hero.left - 1 && a.right <= hero.right + 1;
      }),
      overlap: actions.some(e => overlaps(box(e), next)) || overlaps(hero, next),
      controlOverlap: group.some((e, idx) => group.slice(idx + 1).some(f => overlaps(box(e), box(f)))),
      badTargets, scrollBottomClearance, lastReachable, navSingleRow,
      trackVisible: all(".media-home-progress-track").every(e => box(e).width > 0 && box(e).height >= 4),
      mobileApplied: getComputedStyle(header).display === "grid",
      actionTargets: actions.every(e => box(e).width >= 44 && box(e).height >= 44)
    }
  };
}

async function main() {
  const { pages, nativeCss, emittedCss: mobile } = await collect();
  const css = read(".obsidian/snippets/media-library.css");
  const { [args.engine || "chromium"]: engine } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
  const browser = await engine.launch(args.engine === "webkit" ? {} : { channel: "chrome" });
  const browserPage = await browser.newPage({ isMobile: true, hasTouch: true });
  const rows = [];
  const desktop = [];
  const baseline = {};
  const variant = async (label, theme, width, height, mobileClass, overlay, shoot) => {
    await browserPage.setViewportSize({ width, height });
    const hasPhone = width < 768 || height < 500;
    const bodyClass = `theme-${theme} obsidian-app` + (mobileClass ? ` is-mobile is-floating-nav ${hasPhone ? "is-phone" : "is-tablet"}` : "");
    const host = label.endsWith("弹窗") ? pages[label].html : '<div class="workspace-leaf-content" data-type="markdown"><div class="view-content">' + pages[label].html + '</div></div>';
    await browserPage.setContent('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>' +
      nativeCss + "\n" + css + "\n" + overlay + '\n.view-content{height:100dvh}.markdown-preview-view{height:100%;overflow-y:auto}' +
      '</style></head><body class="' + bodyClass + '" data-media-library-theme="' + theme +
      '">' + host + (mobileClass ? rail : "") + '</body></html>', { waitUntil: "domcontentloaded" });
    if (label === "首页") await browserPage.evaluate(async art => {
      await Promise.all([...document.querySelectorAll(".media-home-active-cover")].map(async (cover, i) => {
        const image = new Image();
        image.alt = "";
        image.src = art[i % art.length];
        cover.replaceChildren(image);
        await image.decode();
      }));
    }, fixtureArt);
    const measured = await browserPage.evaluate(measure);
    if (shoot && args.artifacts) await browserPage.screenshot({ path: path.join(args.artifacts, shoot), animations: "disabled" });
    return measured;
  };
  if (args.artifacts) fs.mkdirSync(args.artifacts, { recursive: true });
  try {
    for (const theme of ["light", "dark"]) for (const [width,height] of sizes) {
      const sample = width === 393;
      const before = await variant("首页", theme, width, height, true, "", sample && `home-before-${theme}.png`);
      baseline[`${theme}-${width}x${height}`] = before.home;
      for (const label of Object.keys(pages)) {
        if (args["home-only"] && label !== "首页") continue;
        const m = await variant(label, theme, width, height, true, mobile,
          sample && label === "首页" && `home-after-${theme}.png`);
        rows.push({ label, theme, width, height, errors: pages[label].errors, ...m });
      }
    }
    // Confirm mobile markers don't leak to narrow or wide desktop panes.
    for (const theme of ["light","dark"]) for (const [width,height] of [[393,852],[1280,900]]) {
      const before = await variant("首页", theme, width, height, false, "");
      const after = await variant("首页", theme, width, height, false, mobile);
      assert.deepEqual(after, before, "desktop geometry and hit areas changed at " + width);
      desktop.push({ theme, width, height, unchanged: true });
    }
  } finally { await browser.close(); }
  const report = { engine: args.engine || "chromium", baseline, desktop, rows };
  if (args.artifacts) fs.writeFileSync(path.join(args.artifacts,"metrics.json"), JSON.stringify(report, null, 2));
  else console.log(JSON.stringify(report));
  assert(rows.every(r => r.errors === 0), "Dataview failures in the disposable preview");
  assert(rows.filter(r => r.label === "作品详情").every(r => r.gallery && !r.imagineAction),
    "Native gallery fallback not rendered without Imagine");
  for (const r of rows.filter(r => r.home)) {
    const label = `${r.theme}/${r.width}x${r.height}`;
    const b = baseline[`${r.theme}-${r.width}x${r.height}`];
    assert(r.home.actionsInside && !r.home.overlap && !r.home.controlOverlap && r.home.navBeforeHero, label + " has escaped or overlapping content");
    assert(r.home.navSingleRow && (r.width === 768 || r.home.lastReachable), label + " navigation or final action is inaccessible");
    assert(r.home.actionTargets && r.home.badTargets === 0 && r.home.trackVisible, label + " has inadequate work controls");
    assert(r.images.length === 3 && r.images.every(Boolean), label + " cannot decode fixture posters");
    assert(r.home.mobileApplied && r.home.height <= 156 && r.home.row < b.row &&
      r.home.gap >= 0 && (r.width === 768 || (r.home.scrollBottomClearance !== null && r.home.scrollBottomClearance >= 0)), label + " isn't compact or scroll-clear");
    assert.deepEqual(r.overflow, [], label + " has homepage overflow");
  }
  console.log(`Obsidian desktop simulation: ${rows.length} page/modal layouts; ${desktop.length} unchanged desktop controls`);
}
main().catch(err => { console.error(err); process.exitCode = 1; });

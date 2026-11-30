#!/usr/bin/env node
/**
 * Recovered & sanitized visual layout-matrix audit (from /tmp/sml-visual-audit.js).
 * Audits core media library pages across 320–1200px in light & dark modes for overflow.
 * Usage: node tests/visual/layout-matrix.live.js --vault "<VaultName>"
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
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

const js = `(async () => {
  ${buildOwnedFixtureTrackerCode()}
  const tracker = createOwnedFixtureTracker(app);
  const w = app.workspace, v = app.vault, old = w.getMostRecentLeaf(), l = w.getLeaf("tab");
  const theme = window.__mediaLibraryThemeControllers.get(v.getName());
  const oldMode = theme.getMode();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const widths = [320, 375, 420, 560, 768, 900, 1200];
  const out = [];
  const named = ['全部作品','搜索','电影','电视剧','动漫','图书','游戏','短剧','纪录片','综艺','音乐','合集索引','待体验','暂停中','回顾','设置','数据健康'];
  const id = "SML-TEST-VIS-" + Date.now();
  const boxes = (node, sel) => [...node.querySelectorAll(sel)].filter(e => e.getBoundingClientRect().width > 0);
  const rect = e => e.getBoundingClientRect();
  const rnd = x => Math.round(x * 10) / 10;
  const measureRules = document.createElement("style");
  measureRules.textContent = '.media-work-hero[data-sml-measure-content]::before { content: none !important; }';
  const rawInner = el => el.scrollWidth - el.clientWidth;
  const contentInner = el => {
    if (!el.matches(".media-work-hero")) return rawInner(el);
    const backdrop = getComputedStyle(el, "::before");
    // Only isolate the known, absolutely positioned negative-inset atmosphere.
    // Keep the original outer-box check and measure every real descendant.
    if (getComputedStyle(el).overflowX !== "hidden" || backdrop.display === "none"
      || backdrop.content === "none" || backdrop.position !== "absolute"
      || !(Number(backdrop.zIndex) < 0) || !(parseFloat(backdrop.right) < 0)) return rawInner(el);
    el.setAttribute("data-sml-measure-content", "");
    try { return rawInner(el); }
    finally { el.removeAttribute("data-sml-measure-content"); }
  };
  const report = {};

  try {
    if (!app.customCss.enabledSnippets.has("media-library")) throw new Error("media-library snippet must be active");
    document.head.append(measureRules);
    const sampleWork = await tracker.createFile("媒体库/作品/" + id + ".md", [
      "---", "note_type: media", "media_type: tv", "media_format: series",
      "title: " + JSON.stringify(id + "-视觉测试剧"), "status: 进行中",
      "current_episode: 3", "episode_count: 12", "experience_index: 1",
      "cssclasses: [media-library-note]", "---", "",
      "\`\`\`dataviewjs", 'await dv.view("媒体库/视图/作品头图")', "\`\`\`"
    ].join("\\n"));
    await sleep(300);

    const targets = [
      v.getAbstractFileByPath("媒体库/首页.md"),
      ...named.map(x => v.getAbstractFileByPath("媒体库/导航/" + x + ".md")),
      sampleWork
    ].filter(Boolean);

    const selectors = ".media-library-nav-row,.media-library-secondary-nav,.media-review-overview,.media-review-months,.media-review-investment,.media-review-record,.media-category-page,.media-search-app,.media-home-dashboard,.media-home-active-item,.media-collection-layout,.media-collection-member,.media-library-settings,.media-review-filters,.media-work-hero";
    let totalIssues = 0;
    let realOverflowDetected = false;

    for (const f of targets) {
      await l.openFile(f, { state: { mode: "preview" } });
      w.setActiveLeaf(l, { focus: true });
      const page = l.containerEl.querySelector(".markdown-preview-view");
      const ready = f === sampleWork ? ".media-work-hero" : ".media-library-nav-shell nav,.dataview-error";
      for (let i = 0; i < 80 && !page?.querySelector(ready); i++) await sleep(35);
      if (!page?.querySelector(ready)) throw new Error("Layout fixture did not render: " + f.path);
      const host = page?.querySelector(".markdown-preview-sizer");
      if (!host) continue;
      const issues = {};
      for (const mode of ["light", "dark"]) {
        theme.setMode(mode);
        for (const width of widths) {
          for (const k of ["width", "min-width", "max-width"]) host.style.setProperty(k, width + "px", "important");
          host.style.setProperty("padding-inline", "0", "important");
          const measured = rect(host), found = [];
          for (const e of boxes(page, selectors)) {
            const b = rect(e), outward = Math.max(b.right - measured.right, measured.left - b.left);
            const inner = contentInner(e);
            if (outward > 2 || inner > 3) found.push([e.classList[0], rnd(outward), inner]);
            if (!realOverflowDetected && e.matches(".media-work-hero")) {
              // Negative control: the neutralized pseudo-element must not mask real content overflow.
              const over = document.createElement("button");
              over.textContent = "Layout sentinel";
              Object.assign(over.style, { position: "absolute", left: "100%", minWidth: "40px", top: "0" });
              e.append(over);
              try { realOverflowDetected = contentInner(e) >= 40; }
              finally { over.remove(); }
            }
          }
          if (found.length) { issues[mode + width] = found; totalIssues += found.length; }
        }
      }
      for (const k of ["width", "min-width", "max-width", "padding-inline"]) host.style.removeProperty(k);
      out.push({ path: f.path, issueCount: Object.keys(issues).length, issues });
    }
    Object.assign(report, { checkedPages: out.length, totalIssues, realOverflowDetected, pagesWithIssues: out.filter(p => p.issueCount > 0) });
  } finally {
    measureRules.remove();
    theme.setMode(oldMode);
    l.detach();
    w.setActiveLeaf(old, { focus: false });
    report.cleanup = await tracker.cleanup();
  }
  return JSON.stringify(report);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify(out, null, 2));
assert.equal(out.cleanup.remaining, 0);
assert.equal(out.realOverflowDetected, true, "measurement must still detect real content overflow");
assert.equal(out.totalIssues, 0, "Visual layout matrix must have 0 overflow issues");

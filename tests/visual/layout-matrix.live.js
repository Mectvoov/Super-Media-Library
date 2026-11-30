#!/usr/bin/env node
/**
 * Recovered & sanitized visual layout-matrix audit (from /tmp/sml-visual-audit.js).
 * Audits core media library pages across 320–1200px in light & dark modes for overflow.
 * Usage: node tests/visual/layout-matrix.live.js --vault "<VaultName>"
 */
const assert = require("node:assert/strict");
const {
  REPO_ROOT,
  resolveVaultName,
  evalInObsidian,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged
} = require("../fixtures/obsidian-harness.js");

const vaultName = resolveVaultName();
const beforeSnap = snapshotProtectedFiles(REPO_ROOT, "SML-TEST-");

const js = `(async () => {
  const w = app.workspace, v = app.vault, old = w.getMostRecentLeaf(), l = w.getLeaf("tab");
  const theme = window.__mediaLibraryThemeControllers.get(v.getName());
  const oldMode = theme.getMode();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const widths = [320, 375, 420, 560, 768, 900, 1200];
  const out = [];
  const named = ['全部作品','搜索','电影','电视剧','动漫','图书','游戏','短剧','纪录片','综艺','音乐','合集索引','待体验','暂停中','回顾','设置','数据健康'];
  const id = "SML-TEST-VIS-" + Date.now();
  const created = [];
  const boxes = (node, sel) => [...node.querySelectorAll(sel)].filter(e => e.getBoundingClientRect().width > 0);
  const rect = e => e.getBoundingClientRect();
  const rnd = x => Math.round(x * 10) / 10;

  try {
    const sampleWork = await v.create("媒体库/作品/" + id + ".md", [
      "---", "note_type: media", "media_type: tv", "media_format: series",
      "title: " + JSON.stringify(id + "-视觉测试剧"), "status: 进行中",
      "current_episode: 3", "episode_count: 12", "experience_index: 1",
      "cssclasses: [media-library-note]", "---", "",
      "\`\`\`dataviewjs", 'await dv.view("媒体库/视图/作品头图")', "\`\`\`"
    ].join("\\n"));
    created.push(sampleWork);
    await sleep(300);

    const targets = [
      v.getAbstractFileByPath("媒体库/首页.md"),
      ...named.map(x => v.getAbstractFileByPath("媒体库/导航/" + x + ".md")),
      sampleWork
    ].filter(Boolean);

    const selectors = ".media-library-nav-row,.media-library-secondary-nav,.media-review-overview,.media-review-months,.media-review-investment,.media-review-record,.media-category-page,.media-search-app,.media-home-dashboard,.media-home-active-item,.media-collection-layout,.media-collection-member,.media-library-settings,.media-review-filters,.media-work-hero";
    let totalIssues = 0;

    for (const f of targets) {
      await l.openFile(f, { state: { mode: "preview" } });
      w.setActiveLeaf(l, { focus: true });
      const page = l.containerEl.querySelector(".markdown-preview-view");
      for (let i = 0; i < 35 && !page?.querySelector(".media-library-nav-shell,.media-work-hero,.dataview-error"); i++) await sleep(35);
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
            const inner = e.scrollWidth - e.clientWidth;
            if (outward > 2 || inner > 3) found.push([e.classList[0], rnd(outward), inner]);
          }
          if (found.length) { issues[mode + width] = found; totalIssues += found.length; }
        }
      }
      for (const k of ["width", "min-width", "max-width", "padding-inline"]) host.style.removeProperty(k);
      out.push({ path: f.path, issueCount: Object.keys(issues).length, issues });
    }
    return JSON.stringify({ checkedPages: out.length, totalIssues, pagesWithIssues: out.filter(p => p.issueCount > 0) });
  } finally {
    theme.setMode(oldMode);
    l.detach();
    w.setActiveLeaf(old, { focus: false });
    for (const f of created) { try { await v.delete(f, true); } catch {} }
  }
})()`;

const out = evalInObsidian(vaultName, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, REPO_ROOT, "SML-TEST-");
console.log(JSON.stringify(out, null, 2));
assert.equal(out.totalIssues, 0, "Visual layout matrix must have 0 overflow issues");

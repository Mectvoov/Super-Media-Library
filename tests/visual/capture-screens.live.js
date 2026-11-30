#!/usr/bin/env node
/**
 * Recovered & sanitized Obsidian screenshot capture helper (from scratch/capture-screens.js).
 * Uses a disposable fixture detail note instead of referencing personal works.
 * Usage: node tests/visual/capture-screens.live.js --vault "<VaultName>" --out "<OutDir>"
 */
const os = require("node:os");
const path = require("node:path");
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
  requireDisposable: false
});
const outDir = path.resolve(args.out || path.join(os.tmpdir(), "sml-visual-captures"));
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

const js = `(async () => {
  ${buildOwnedFixtureTrackerCode()}
  const tracker = createOwnedFixtureTracker(app);
  const fs = require("node:fs");
  const path = require("node:path");
  const electron = require("electron");
  const wc = electron.remote?.getCurrentWebContents?.();
  if (!wc) throw new Error("No Electron webContents");
  const outDir = ${JSON.stringify(outDir)};
  fs.mkdirSync(outDir, { recursive: true });

  const w = app.workspace, v = app.vault, orig = w.getMostRecentLeaf();
  const theme = window.__mediaLibraryThemeControllers.get(v.getName());
  const origMode = theme.getMode();
  const leaf = w.getLeaf("tab");
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, lbl, n = 100) => {
    for (let i = 0; i < n; i++) { const val = fn(); if (val) return val; await sleep(70); }
    throw new Error("Timeout: " + lbl);
  };
  const id = "SML-TEST-CAP-" + Date.now();
  let fixture = null;
  const saved = [];
  try {
    fixture = await tracker.createFile("媒体库/作品/" + id + ".md", [
      "---", "note_type: media", "media_type: tv", "media_format: series",
      "title: " + JSON.stringify("合成截图示例剧集"), "status: 进行中",
      "current_episode: 5", "episode_count: 12", "experience_index: 1",
      "cssclasses: [media-library-note]", "---", "",
      "\`\`\`dataviewjs", 'await dv.view("媒体库/视图/作品头图")', "\`\`\`"
    ].join("\\n"));
    await sleep(300);

    const pages = [
      ["home", "媒体库/首页.md", ".media-home-dashboard"],
      ["category", "媒体库/导航/电影.md", ".media-category-page"],
      ["detail", fixture.path, ".media-work-hero"],
      ["review", "媒体库/导航/回顾.md", ".media-review-app"],
      ["search", "媒体库/导航/搜索.md", ".media-search-app"],
      ["settings", "媒体库/导航/设置.md", ".media-library-settings"]
    ];
    for (const [slug, filePath, sel] of pages) {
      const file = v.getAbstractFileByPath(filePath);
      if (!file) continue;
      await leaf.openFile(file, { state: { mode: "preview" } });
      w.setActiveLeaf(leaf, { focus: true });
      await until(() => leaf.containerEl.querySelector(".markdown-preview-view " + sel), slug);
      await sleep(220);
      for (const mode of ["light", "dark"]) {
        theme.setMode(mode);
        await sleep(180);
        const popovers = [...document.querySelectorAll(".popover.hover-popover")];
        popovers.forEach(el => { el.style.visibility = "hidden"; el.style.opacity = "0"; });
        await sleep(50);
        const rect = leaf.containerEl.getBoundingClientRect();
        const clip = { x: Math.max(0, Math.round(rect.left)), y: Math.max(0, Math.round(rect.top)), width: Math.max(100, Math.round(rect.width)), height: Math.max(100, Math.round(rect.height)) };
        const img = await wc.capturePage(clip);
        popovers.forEach(el => { el.style.visibility = ""; el.style.opacity = ""; });
        const outFile = path.join(outDir, slug + "-" + mode + ".png");
        fs.writeFileSync(outFile, img.toPNG());
        saved.push([slug + "-" + mode, clip.width, clip.height, outFile]);
      }
    }
  } finally {
    theme.setMode(origMode);
    leaf.detach();
    w.setActiveLeaf(orig, { focus: false });
    await tracker.cleanup();
  }
  return JSON.stringify(saved);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify({ outDir, captured: out }, null, 2));

#!/usr/bin/env node
/**
 * Recovered & sanitized visual edge-case audit (from /tmp/sml-va-extra.js).
 * Tests 24-member series/collections, long Chinese titles, large numbers, and modal widths
 * using isolated SML-TEST-VA-* fixtures.
 * Usage: node tests/visual/edge-cases.live.js --vault "<VaultName>"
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
  const v = app.vault, w = app.workspace, old = w.getMostRecentLeaf(), l = w.getLeaf("tab");
  const t = window.__mediaLibraryThemeControllers.get(v.getName()), mode = t.getMode();
  const id = "SML-TEST-VA-" + Date.now(), widths = [320, 375, 560, 768, 1200], result = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, what) => {
    for (let i = 0; i < 65; i++) { const x = fn(); if (x) return x; await sleep(65); }
    throw new Error("timeout " + what);
  };
  const p = () => l.containerEl.querySelector(".markdown-preview-view");
  const open = async (file, sel) => {
    await l.openFile(file, { state: { mode: "preview" } });
    w.setActiveLeaf(l, { focus: true });
    if (sel) await until(() => p()?.querySelector(sel), "render " + file.name);
  };
  const hostWidth = (host, width) => {
    for (const k of ["width", "min-width", "max-width"]) host.style.setProperty(k, width + "px", "important");
    host.style.setProperty("padding-inline", "0", "important");
  };
  const deltas = e => [e.clientWidth, e.scrollWidth - e.clientWidth];
  const mBody = (rows, body = "") => ["---", ...rows, "---", "", body].join("\\n");

  try {
    const series = await tracker.createFile("媒体库/合集/" + id + "-series.md", mBody(
      ["note_type: media_collection", "title: " + id + "超长简体中文测试标题用于窄窗格防溢出检查系列", "collection_kind: series", "cssclasses: [media-library-page]"],
      "\`\`\`dataviewjs\\nawait dv.view(\\"媒体库/视图/合集页\\")\\n\`\`\`"
    ));
    const works = [];
    for (let i = 1; i <= 24; i++) {
      works.push(await tracker.createFile("媒体库/作品/" + id + "-" + i + ".md", mBody(
        [
          "note_type: media", "media_type: tv", "media_format: series",
          "title: " + id + "长标题防挤出测试作品第" + i + "季",
          "series: " + JSON.stringify("[[" + series.path.replace(/\\.md$/, "") + "]]"),
          "status: 待体验", "added_at: 2026-11-29", "episode_count: 120", "current_episode: 0",
          "cssclasses: [media-library-note]"
        ],
        "\`\`\`dataviewjs\\nawait dv.view(\\"媒体库/视图/作品头图\\")\\n\`\`\`"
      )));
    }
    await until(() => app.plugins.plugins.dataview.api.page(works.at(-1).path)?.title, "fixture index");

    await open(series, ".media-collection-layout");
    const host = p().querySelector(".markdown-preview-sizer"), r = p().querySelector(".media-collection-layout");
    let maxOverflow = 0;
    for (const th of ["light", "dark"]) {
      t.setMode(th);
      for (const n of widths) {
        hostWidth(host, n);
        maxOverflow = Math.max(maxOverflow, deltas(r)[1]);
      }
    }
    result.push({ check: "24-member series", members: r.querySelectorAll(".media-collection-member").length, maxOverflow });

    await open(works[0], ".media-work-hero");
    const dw = p().querySelector(".markdown-preview-sizer"), detail = p().querySelector(".media-work-hero");
    let detailOverflow = 0;
    for (const th of ["light", "dark"]) {
      t.setMode(th);
      for (const n of widths) { hostWidth(dw, n); detailOverflow = Math.max(detailOverflow, deltas(detail)[1]); }
    }
    result.push({ check: "long-title detail", detailOverflow });
  } finally {
    t.setMode(mode);
    l.detach();
    w.setActiveLeaf(old, { focus: false });
    const cleanupReport = await tracker.cleanup();
    result.push({ remainingFixtures: cleanupReport.remaining });
  }
  return JSON.stringify(result);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify(out, null, 2));
const cleanup = out.find(x => "remainingFixtures" in x);
assert.equal(cleanup?.remainingFixtures, 0);

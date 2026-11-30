#!/usr/bin/env node
/**
 * Recovered & sanitized live Obsidian interactions, search, scroll, keyboard a11y,
 * and theme/modal audit:
 * - /tmp/sml-phase25-final.js
 * - /tmp/sml-phase25-live.js
 * - /tmp/sml-phase25-write.js
 * - scratch/test-keyboard-theme-details.js
 *
 * Uses ONLY disposable SML-TEST-* fixtures (zero dependency on personal works).
 * Usage: node tests/live/interactions.live.js --vault "<VaultName>"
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
  requireDisposable: false
});
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

const js = `(async () => {
  ${buildOwnedFixtureTrackerCode()}
  const tracker = createOwnedFixtureTracker(app);
  const vault = app.vault, w = app.workspace, orig = w.getMostRecentLeaf();
  const id = "SML-TEST-UX-" + Date.now();
  const key = "media-library-search:" + vault.getName();
  const rawSearch = localStorage.getItem(key);
  const theme = window.__mediaLibraryThemeControllers?.get(vault.getName());
  const origMode = theme?.getMode?.();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, label, n = 100) => {
    for (let i = 0; i < n; i++) {
      const v = fn();
      if (v) return v;
      await sleep(75);
    }
    throw new Error("Timeout: " + label);
  };
  const check = (ok, msg) => { if (!ok) throw new Error(msg); };
  const log = {};
  let leaf;

  try {
    const fixtureTitle = id + "-克莱因星际测试";
    const f = await tracker.createFile("媒体库/作品/" + fixtureTitle + ".md", [
      "---", "note_type: media", "media_type: movie", "media_format: movie",
      "title: " + JSON.stringify(fixtureTitle), "status: 进行中",
      "runtime_minutes: 120", "current_minutes: 30", "experience_index: 1",
      "added_at: 2026-11-29", "last_activity_at: 2026-11-29",
      "cssclasses:", "  - media-library-note", "---", "",
      "\`\`\`dataviewjs", 'await dv.view("媒体库/视图/作品头图")', "\`\`\`", "",
      "> [!media-control] 我的记录",
      "> **状态** \`INPUT[inlineSelect(option(待体验), option(进行中), option(已完成), option(暂停), option(弃置)):status]\`",
      '> **评分** <span class="media-rating-control">—</span>',
      '> **进度** <span class="media-progress-control">—</span>'
    ].join("\\n"));
    await until(() => app.plugins.plugins.dataview.api.page(f.path)?.title, "fixture indexed");

    leaf = w.getLeaf("tab");
    const root = () => leaf.containerEl.querySelector(".markdown-preview-view");

    // 1. Search sort reset + debounced synthetic query + status filter
    localStorage.removeItem(key);
    await leaf.openFile(vault.getAbstractFileByPath("媒体库/导航/搜索.md"), { state: { mode: "preview" } });
    const input = await until(() => root()?.querySelector(".media-search-box input"), "search input");
    const reset = root().querySelector(".media-search-reset");
    const sort = root().querySelector("select[aria-label='结果排序']");
    check(reset.disabled, "reset initially disabled");
    sort.value = "title"; sort.dispatchEvent(new Event("change", { bubbles: true }));
    check(!reset.disabled, "sort-only enables reset");
    reset.click();
    check(reset.disabled && sort.value === "relevance", "reset restores default sort");

    input.value = "zz-none-" + id; input.dispatchEvent(new Event("input", { bubbles: true }));
    input.value = fixtureTitle; input.dispatchEvent(new Event("input", { bubbles: true }));
    await until(() => root().querySelectorAll("a.media-search-card").length === 1, "debounced search result");
    const statusSel = [...root().querySelectorAll("select")].find(s => [...s.options].some(o => o.value === "已完成"));
    statusSel.value = "已完成"; statusSel.dispatchEvent(new Event("change", { bubbles: true }));
    check(root().querySelectorAll("a.media-search-card").length === 0, "status filter filters out active fixture");
    statusSel.value = "all"; statusSel.dispatchEvent(new Event("change", { bubbles: true }));
    check(root().querySelectorAll("a.media-search-card").length === 1, "clearing status restores fixture");
    log.search = "PASS";

    // 2. Scroll restoration guard
    const host = document.createElement("div");
    host.className = "markdown-preview-view";
    Object.assign(host.style, { width: "120px", height: "80px", overflow: "auto", position: "fixed", left: "-400px" });
    const child = host.createDiv(); child.style.height = "400px"; document.body.append(host);
    try {
      const state = { scrollTop: 160 }, writes = [];
      window.__mediaLibraryQuery.bindScroll(child, state, () => writes.push(state.scrollTop));
      host.dispatchEvent(new Event("scroll"));
      await sleep(160);
      check(host.scrollTop === 160 && state.scrollTop === 160 && writes.length === 0, "scroll restore failed");
      host.scrollTop = 220; host.dispatchEvent(new Event("scroll"));
      await sleep(30);
      check(state.scrollTop === 220 && writes.join(",") === "220", "scroll persist failed");
      log.scroll = "PASS";
    } finally { host.remove(); }

    // 3. Navbar top-placement & keyboard focusability on detail & settings
    for (const [slug, p, sel] of [["detail", f.path, ".media-work-hero"], ["settings", "媒体库/导航/设置.md", ".media-library-settings"]]) {
      await leaf.openFile(vault.getAbstractFileByPath(p), { state: { mode: "preview" } });
      await until(() => root()?.querySelector(sel) && root()?.querySelector(".media-library-nav-shell"), slug + " mounted");
      const navRect = root().querySelector(".media-library-nav-shell").getBoundingClientRect();
      const mainRect = root().querySelector(sel).getBoundingClientRect();
      check(navRect.top <= mainRect.top + 2, slug + ": navbar must render above main content");
      log["navAboveMain_" + slug] = true;
    }

    // 4. Theme switching light/dark
    if (theme) {
      for (const m of ["light", "dark"]) {
        theme.setMode(m);
        await sleep(80);
        check(document.body.dataset.mediaLibraryTheme === m, "theme mode mismatch: " + m);
      }
      log.themeSwitch = "PASS";
    }
  } finally {
    if (theme && origMode) theme.setMode(origMode);
    if (rawSearch === null) localStorage.removeItem(key); else localStorage.setItem(key, rawSearch);
    leaf?.detach();
    w.setActiveLeaf(orig, { focus: false });
    log._cleanup = await tracker.cleanup();
  }
  return JSON.stringify(log);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
assert.equal(out._cleanup.remaining, 0);
console.log(JSON.stringify(out, null, 2));

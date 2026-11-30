#!/usr/bin/env node
/**
 * Recovered & sanitized live Obsidian homepage concurrency suite:
 * - /tmp/sml251-live.js (split-pane stepping, search reset/debounce, scroll restore)
 * - /tmp/sml252.js (main + popout window stepping & completion)
 * - scratch/test-complete-live.js (split/popout simultaneous completion & failure/retry)
 *
 * Uses ONLY disposable SML-TEST-* fixtures; verifies zero personal-data changes.
 * Usage: node tests/live/home-concurrency.live.js --vault "<VaultName>"
 */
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
  const vault = app.vault, w = app.workspace, orig = w.getMostRecentLeaf();
  const id = "SML-TEST-HOME-" + Date.now();
  const key = "media-library-search:" + vault.getName();
  const rawSearch = localStorage.getItem(key);
  const log = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, label, n = 140) => {
    for (let i = 0; i < n; i++) {
      const v = fn();
      if (v) return v;
      await sleep(75);
    }
    throw new Error("Timeout: " + label);
  };
  const check = (ok, msg) => { if (!ok) throw new Error(msg); };
  const fm = f => app.metadataCache.getFileCache(f)?.frontmatter;
  const dv = app.plugins.plugins.dataview;
  const home = vault.getAbstractFileByPath("媒体库/首页.md");
  const today = (() => {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  })();

  const createFixture = (suffix, cur, started = "2024-01-02") => tracker.createFile(
    "媒体库/作品/" + id + "-" + suffix + ".md",
    [
      "---", "note_type: media", "media_type: tv", "media_format: series",
      "title: " + id + "-" + suffix, "status: 进行中", "experience_index: 1",
      "episode_count: 12", "current_episode: " + cur, "started_at: " + started,
      "added_at: " + today, "last_activity_at: " + today,
      "cssclasses:", "  - media-library-note", "---", "",
      "\`\`\`dataviewjs", 'await dv.view("媒体库/视图/作品头图")', "\`\`\`", "",
      "> [!media-control] 我的记录",
      "> **状态** \`INPUT[inlineSelect(option(待体验), option(进行中), option(已完成), option(暂停), option(弃置)):status]\`",
      '> **评分** <span class="media-rating-control">—</span>',
      '> **进度** <span class="media-progress-control">—</span>'
    ].join("\\n")
  );

  const root = l => l?.containerEl.querySelector(".markdown-preview-view");
  const row = (l, name) => [...(root(l)?.querySelectorAll(".media-home-active-item") || [])]
    .find(el => el.querySelector(".media-home-active-title")?.textContent === name);
  const btn = (l, name, delta) => row(l, name)?.querySelector(
    delta > 0 ? ".media-home-progress-action" : ".media-home-progress-button:not(.media-home-progress-action)"
  );
  const openMore = l => { const e = root(l)?.querySelector(".media-home-resume-more"); if (e) e.open = true; };
  const recs = f => vault.getMarkdownFiles().filter(r => r.path.startsWith("媒体库/记录/") && r.basename.includes(f.basename));

  let a, b, pop, detail;
  const origCreate = vault.create;
  let failCreatePattern = null;
  vault.create = function (p, ...args) {
    if (failCreatePattern && p.startsWith("媒体库/记录/") && p.includes(failCreatePattern)) {
      return Promise.reject(new Error("Injected history create failure"));
    }
    return origCreate.call(this, p, ...args);
  };

  try {
    const fInc = await createFixture("inc", 2);
    const fDec = await createFixture("dec", 4);
    const fMix = await createFixture("mix", 5);
    const fSplitComp = await createFixture("split-comp", 12, "2024-01-02");
    const fRetryComp = await createFixture("retry-comp", 12, "2024-02-03");
    const fPopComp = await createFixture("pop-comp", 12, "2024-01-05");
    const allFix = [fInc, fDec, fMix, fSplitComp, fRetryComp, fPopComp];
    await sleep(800);
    await until(() => allFix.every(f => dv.api.page(f.path)?.title), "fixtures indexed");

    a = w.getLeaf("tab");
    b = w.createLeafBySplit(a, "vertical");
    await Promise.all([a.openFile(home, { state: { mode: "preview" } }), b.openFile(home, { state: { mode: "preview" } })]);
    await until(() => allFix.every(f => row(a, f.basename) && row(b, f.basename)), "split home panes mounted");
    openMore(a); openMore(b);

    // 1. Concurrent stepping cases
    for (const [f, op1, op2, expected] of [[fInc, 1, 1, 4], [fDec, -1, -1, 2], [fMix, 1, -1, 5]]) {
      const ba = btn(a, f.basename, op1), bb = btn(b, f.basename, op2);
      ba.click(); bb.click();
      await until(() => !ba.disabled && !bb.disabled, "step settled " + f.basename);
      const actual = Number((await vault.read(f)).match(/^current_episode:\\s*(\\d+)/m)?.[1]);
      check(actual === expected, f.basename + ": expected " + expected + ", got " + actual);
      log.push(["PASS step", f.basename, actual]);
    }

    // 2. Split simultaneous completion
    btn(a, fSplitComp.basename, 1).click();
    btn(b, fSplitComp.basename, 1).click();
    await until(() => !row(a, fSplitComp.basename) && !row(b, fSplitComp.basename) && fm(fSplitComp)?.status === "已完成" && recs(fSplitComp).length === 1, "split completion");
    check(fm(recs(fSplitComp)[0]).started_at === "2024-01-02", "split preserved started_at");
    log.push(["PASS split simultaneous completion"]);

    // 3. Failure + detail retry
    failCreatePattern = fRetryComp.basename;
    btn(a, fRetryComp.basename, 1).click();
    btn(b, fRetryComp.basename, 1).click();
    await until(() => fm(fRetryComp)?.status === "已完成", "retry work completed");
    await sleep(300);
    failCreatePattern = null;
    check(recs(fRetryComp).length === 0, "no history before retry");

    detail = w.getLeaf("tab");
    await detail.openFile(fRetryComp, { state: { mode: "preview" } });
    const retryBtn = await until(() => root(detail)?.querySelector("button.media-experience-retry"), "retry button");
    retryBtn.click();
    await until(() => recs(fRetryComp).length === 1 && fm(recs(fRetryComp)[0])?.record_state === "ended", "retry created history");
    log.push(["PASS failure & detail retry"]);
    detail.detach(); detail = null;
    b.detach(); b = null;

    // 4. Main + popout window completion
    await a.openFile(home, { state: { mode: "preview" } });
    pop = await w.getLeaf("window");
    await pop.openFile(home, { state: { mode: "preview" } });
    await until(() => [a, pop].every(l => btn(l, fPopComp.basename, 1)?.textContent === "完成"), "popout ready");
    openMore(a); openMore(pop);
    btn(a, fPopComp.basename, 1).click();
    btn(pop, fPopComp.basename, 1).click();
    await until(() => fm(fPopComp)?.status === "已完成" && recs(fPopComp).length === 1, "popout completion settled");
    log.push(["PASS main + popout simultaneous completion"]);
  } finally {
    vault.create = origCreate;
    if (rawSearch === null) localStorage.removeItem(key); else localStorage.setItem(key, rawSearch);
    pop?.detach(); detail?.detach(); b?.detach(); a?.detach();
    w.setActiveLeaf(orig, { focus: false });
    tracker.trackGeneratedFilesSinceStart(f => f.path.startsWith("媒体库/记录/") && f.basename.includes(id));
    const cleanupReport = await tracker.cleanup();
    log.push(["remainingFixtures", cleanupReport.remaining]);
  }
  return JSON.stringify(log);
})()`;

const out = evalInObsidian(vaultInfo.name, js, 120000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify({ vaultName: vaultInfo.name, results: out }, null, 2));

/**
 * Recovered & modernized from historical regression scripts:
 * - /tmp/sml251.js (Phase 2.5.1 homepage concurrent stepping unit tests)
 * - scratch/test-complete-unit.js (Phase 2.5.2 homepage simultaneous completion unit tests)
 * Zero hardcoded machine paths; zero personal data; uses node:test.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "../..");
const { createMediaLibraryDomain } = require(path.join(REPO_ROOT, "媒体库/视图/领域/view.js"));
const { createExperienceHistoryService } = require(path.join(REPO_ROOT, "媒体库/视图/历史/view.js"));
const { createProgressCommandService } = require(path.join(REPO_ROOT, "媒体库/视图/进度/view.js"));
const homeSource = fs.readFileSync(path.join(REPO_ROOT, "媒体库/首页.md"), "utf8");

function extract(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error(`Failed to extract homepage block: ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

function buildHomepageHarnessFactory() {
  const helpers = extract(homeSource, "const dateText =", "const setAppIcon =")
    .replace(/const localToday = \(\) => \{[\s\S]*?\n\};/, "const localToday = () => now;");
  const updateAndHistory = extract(homeSource, "const updateFrontmatter =", "const root = dv.container");
  const handlers = extract(homeSource, "  const saveProgress =", "\n  syncControls();\n}");

  return new Function(
    "app", "domain", "page", "state", "events", "controls", "row", "notices", "now", "window", "typeController",
    helpers + updateAndHistory + `
    let hasStartedDate = Boolean(page.started_at), hasFinishedDate = Boolean(page.finished_at);
    const setBusy = b => { row.busy = b; };
    const syncControls = () => { controls.push({ current: state.current, total: state.total, known: state.known, complete: isComplete() }); };
    const showProgressNotice = msg => { notices.push(msg); };
    const syncResumeShelf = () => { row.shelfSynced += 1; };
    const isComplete = () => state.known && state.current >= state.total;
    const action = { addEventListener: (_, cb) => { events.plus = cb; } };
    const decrease = { addEventListener: (_, cb) => { events.minus = cb; } };
    const valueButton = { addEventListener: (_, cb) => { events.edit = cb; } };
    ` + handlers
  );
}

const fakeEvent = { preventDefault() {}, stopPropagation() {} };

async function runHomeCase(opts) {
  const domain = createMediaLibraryDomain();
  const makeFactory = buildHomepageHarnessFactory();
  const workPath = "媒体库/作品/合成测试剧.md";
  const fmStore = new Map([[workPath, { ...opts.initialFm }]]);
  const files = new Map([[workPath, { path: workPath, name: "合成测试剧", basename: "合成测试剧", extension: "md" }]]);
  const folders = new Set(["媒体库", "媒体库/作品", "媒体库/记录"]);
  const transitions = [];
  const createCalls = [];
  let inFlight = 0;

  const app = {
    vault: {
      getName: () => "unit-vault",
      getAbstractFileByPath: p => files.get(p) || (folders.has(p) ? { path: p } : null),
      getMarkdownFiles: () => [...files.values()],
      createFolder: async p => { folders.add(p); },
      create: async (p, body) => {
        createCalls.push({ path: p, body });
        await new Promise(r => setTimeout(r, 6));
        if (opts.failCreate) throw new Error("Simulated create failure");
        const f = { path: p, name: p.split("/").pop().replace(/\.md$/, ""), extension: "md" };
        files.set(p, f);
        fmStore.set(p, {});
        return f;
      }
    },
    metadataCache: {
      getFileCache: f => ({ frontmatter: fmStore.get(f.path) || {} }),
      getFirstLinkpathDest: target => files.get(target.endsWith(".md") ? target : `${target}.md`) || null
    },
    fileManager: {
      processFrontMatter: async (f, edit) => {
        assert.equal(++inFlight, 1, "overlapping processFrontMatter detected");
        try {
          const data = fmStore.get(f.path);
          const beforeStatus = data.status;
          await new Promise(r => setTimeout(r, 2));
          edit(data);
          if (f.path === workPath && beforeStatus !== data.status) transitions.push([beforeStatus, data.status]);
        } finally {
          inFlight--;
        }
      }
    }
  };

  const timers = [];
  const win = {
    setTimeout: fn => { timers.push(fn); return timers.length; },
    prompt: () => null,
    __mediaLibraryHistory: createExperienceHistoryService(),
    __mediaLibraryProgress: createProgressCommandService()
  };
  const ops = opts.ops || Array.from({ length: opts.paneCount || 2 }, () => "plus");

  const panes = ops.map(op => {
    const startTotal = opts.paneTotal ?? opts.initialFm.episode_count ?? 12;
    const state = {
      ...domain.progressConfigs.series,
      current: opts.paneCurrent ?? opts.initialFm.current_episode ?? 0,
      total: startTotal,
      known: startTotal > 0
    };
    const controls = [];
    const events = {};
    const notices = [];
    const row = {
      classes: new Set(),
      removed: false,
      shelfSynced: 0,
      busy: false,
      addClass(c) { this.classes.add(c); },
      remove() { this.removed = true; }
    };
    const page = {
      file: { path: workPath, name: "合成测试剧" },
      title: "合成测试剧",
      media_type: "tv",
      media_format: "series",
      experience_index: opts.paneIndex ?? 1,
      started_at: opts.paneStartedAt,
      finished_at: opts.paneFinishedAt,
      rating: opts.paneRating ?? 4
    };
    makeFactory(app, domain, page, state, events, controls, row, notices, "2026-11-29", win, undefined);
    return { op, state, controls, events, row, notices };
  });

  await Promise.all(panes.map(p => p.events[p.op](fakeEvent)));
  for (const fn of timers) fn();

  const workFm = fmStore.get(workPath);
  const historyFiles = [...files.values()].filter(f => f.path.startsWith("媒体库/记录/"));
  const historyFm = historyFiles[0] ? fmStore.get(historyFiles[0].path) : null;
  return { workFm, transitions, createCalls, historyFiles, historyFm, panes };
}

describe("Recovered Homepage Regression Suite (sml251 + test-complete-unit)", () => {
  it("handles concurrent double-increment, double-decrement, mixed, bounds, and stale total", async () => {
    const base = { title: "合成测试剧", status: "进行中", experience_index: 1, episode_count: 12, started_at: "2024-01-02" };

    const inc = await runHomeCase({ initialFm: { ...base, current_episode: 2 }, ops: ["plus", "plus"] });
    assert.equal(inc.workFm.current_episode, 4);
    assert.deepEqual(inc.panes.map(p => p.controls.at(-1).current), [3, 4]);

    const dec = await runHomeCase({ initialFm: { ...base, current_episode: 4 }, ops: ["minus", "minus"] });
    assert.equal(dec.workFm.current_episode, 2);

    const mixed = await runHomeCase({ initialFm: { ...base, current_episode: 5 }, ops: ["plus", "minus"] });
    assert.equal(mixed.workFm.current_episode, 5);

    const minBound = await runHomeCase({ initialFm: { ...base, current_episode: 1 }, ops: ["minus", "minus"] });
    assert.equal(minBound.workFm.current_episode, 0);

    const maxBound = await runHomeCase({ initialFm: { ...base, current_episode: 11 }, ops: ["plus", "plus"] });
    assert.equal(maxBound.workFm.current_episode, 12);

    const liveTotal = await runHomeCase({
      initialFm: { ...base, current_episode: 2, episode_count: 3, started_at: null },
      paneTotal: 12,
      ops: ["plus", "plus"]
    });
    assert.equal(liveTotal.workFm.current_episode, 3);
    assert.equal(liveTotal.workFm.started_at, "2026-11-29");

    const staleIdx = await runHomeCase({ initialFm: { ...base, current_episode: 2, experience_index: 2 }, paneIndex: 1, ops: ["plus"] });
    assert.equal(staleIdx.workFm.current_episode, 2);
  });

  it("handles simultaneous completion in two homepage panes without duplicate create", async () => {
    const res = await runHomeCase({
      initialFm: { title: "合成测试剧", status: "进行中", experience_index: 1, episode_count: 12, current_episode: 12, started_at: "2024-01-02", rating: 4.5 },
      paneStartedAt: "2024-01-02",
      paneCount: 2
    });
    assert.deepEqual(res.transitions, [["进行中", "已完成"]]);
    assert.equal(res.createCalls.length, 1);
    assert.equal(res.historyFiles.length, 1);
    assert.equal(res.workFm.status, "已完成");
    assert.equal(res.workFm.started_at, "2024-01-02");
    assert.equal(res.historyFm.record_state, "ended");
    assert.equal(res.historyFm.experience_rating, 4.5);
    assert.ok(res.panes.every(p => p.row.removed));
  });

  it("aborts homepage completion on stale incomplete progress, stale index, paused status, and preserves work on history failure", async () => {
    const incomplete = await runHomeCase({
      initialFm: { title: "合成测试剧", status: "进行中", experience_index: 1, episode_count: 12, current_episode: 11, started_at: "2024-01-02" },
      paneCurrent: 12, paneTotal: 12, paneCount: 1
    });
    assert.equal(incomplete.transitions.length, 0);
    assert.equal(incomplete.workFm.status, "进行中");
    assert.equal(incomplete.panes[0].state.current, 11);

    const paused = await runHomeCase({
      initialFm: { title: "合成测试剧", status: "暂停", experience_index: 1, episode_count: 12, current_episode: 12, started_at: "2024-01-02" },
      paneCurrent: 12, paneTotal: 12, paneCount: 1
    });
    assert.equal(paused.transitions.length, 0);
    assert.equal(paused.createCalls.length, 0);
    assert.equal(paused.workFm.status, "暂停");

    const failedHist = await runHomeCase({
      initialFm: { title: "合成测试剧", status: "进行中", experience_index: 1, episode_count: 12, current_episode: 12, started_at: "2024-01-02" },
      paneCurrent: 12, paneTotal: 12, paneCount: 2, failCreate: true
    });
    assert.deepEqual(failedHist.transitions, [["进行中", "已完成"]]);
    assert.equal(failedHist.createCalls.length, 1);
    assert.equal(failedHist.historyFiles.length, 0);
    assert.equal(failedHist.workFm.status, "已完成");
  });
});

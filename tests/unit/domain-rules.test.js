const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const REPO_ROOT = path.resolve(__dirname, "../..");
const { createMediaLibraryDomain } = require(path.join(REPO_ROOT, "媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");

function loadViewScript(relPath, extraGlobals = {}) {
  const code = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
  const win = {
    localStorage: { getItem: () => null, setItem: () => {} },
    setTimeout,
    clearTimeout,
    ...extraGlobals.window
  };
  const sandbox = {
    window: win,
    console, Map, Set, WeakMap, Array, Object, Number, String, Boolean, Math, Date, JSON, RegExp, Error, Promise,
    ...extraGlobals
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.window;
}

describe("Domain Rules, Query Controller, Health Rules & Scroll Recovery", () => {
  it("infers media_format accurately across all 9 media types and flexible formats", () => {
    const domain = createMediaLibraryDomain();
    assert.equal(domain.formatFor({ media_type: "book" }), "book");
    assert.equal(domain.formatFor({ media_type: "movie" }), "movie");
    assert.equal(domain.formatFor({ media_type: "tv" }), "series");
    assert.equal(domain.formatFor({ media_type: "anime" }), "series");
    assert.equal(domain.formatFor({ media_type: "short_drama" }), "series");
    assert.equal(domain.formatFor({ media_type: "game" }), "game");
    assert.equal(domain.formatFor({ media_type: "music" }), "music");
    assert.equal(domain.formatFor({ media_type: "documentary", episode_count: 6 }), "series");
    assert.equal(domain.formatFor({ media_type: "documentary", runtime_minutes: 90 }), "movie");
    assert.equal(domain.formatFor({ media_type: "variety", media_format: "movie" }), "movie");
  });

  it("saveReflection enforces scope and optimistic-lock conflict detection", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian();
    const rec = env.seedFile("媒体库/记录/2026/测试作品 · 第1次.md", {
      note_type: "media_experience",
      reflection: "旧心得"
    });
    const wrong = env.seedFile("媒体库/作品/测试作品.md", { note_type: "media" });

    await assert.rejects(domain.saveReflection(env.app, wrong, "内容", ""), /只能在体验记录/);
    await assert.rejects(domain.saveReflection(env.app, rec, "新心得", "过期内容"), /已在其他窗口修改/);
    await domain.saveReflection(env.app, rec, "新心得", "旧心得");
    assert.equal(env.getFrontmatter(rec.path).reflection, "新心得");
  });

  it("query.bindScroll ignores early 0px layout scroll and persists subsequent user scroll (recovered from sml-phase25-scroll.js)", async () => {
    const win = loadViewScript("媒体库/视图/查询/view.js");
    const query = win.__mediaLibraryQuery;
    assert.equal(query.version, 5);

    const listeners = new Map();
    const host = {
      scrollTop: 0,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
      dispatchScroll() { listeners.get("scroll")?.(); }
    };
    const container = { isConnected: true, closest: () => host };
    const state = { scrollTop: 160 };
    const writes = [];

    query.bindScroll(container, state, () => writes.push(state.scrollTop));
    // Early layout scroll event at 0px must NOT overwrite saved 160px
    host.scrollTop = 0;
    host.dispatchScroll();
    await new Promise(r => setTimeout(r, 110));

    assert.equal(host.scrollTop, 160, "scrollTop must be restored to 160px");
    assert.equal(state.scrollTop, 160, "state.scrollTop must remain 160px");
    assert.equal(writes.length, 0, "early layout scroll must not persist 0px");

    // Normal user scroll after restoration must persist
    host.scrollTop = 220;
    host.dispatchScroll();
    assert.equal(state.scrollTop, 220);
    assert.deepEqual(writes, [220]);
  });

  it("query.createIndex resolves direct and series-inherited collections and AND multi-term matching", () => {
    const win = loadViewScript("媒体库/视图/查询/view.js");
    const query = win.__mediaLibraryQuery;

    const groups = [
      { note_type: "media_collection", collection_kind: "collection", title: "周末影单", file: { name: "周末影单", path: "媒体库/合集/周末影单.md" } },
      { note_type: "media_collection", collection_kind: "series", title: "科幻系列", collections: ["[[周末影单]]"], file: { name: "科幻系列", path: "媒体库/合集/科幻系列.md" } }
    ];
    const pages = [
      {
        note_type: "media", media_type: "movie", title: "星际测试", status: "已完成",
        series: "[[科幻系列]]", collections: [], genres: ["科幻"], release_date: "2024-05-01",
        file: { name: "星际测试（2024）", path: "媒体库/作品/星际测试（2024）.md" }
      }
    ];
    const index = query.createIndex(pages, groups, { movie: { label: "电影" } });
    assert.equal(index.length, 1);
    assert.deepEqual([...index[0].effectiveRelations.collectionNames], ["周末影单"]);
    assert.equal(query.matches(index[0], "星际 周末影单"), true);
    assert.equal(query.matches(index[0], "星际 不存在"), false);
  });

  it("health.inspect detects orphan, duplicate-experience, reopened-ended, and date-order issues read-only", () => {
    const win = loadViewScript("媒体库/视图/健康规则/view.js");
    const health = win.__mediaLibraryHealth;
    const works = [
      { title: "测试A", status: "已完成", experience_index: 1, started_at: "2026-05-02", finished_at: "2026-05-01", file: { name: "测试A", path: "媒体库/作品/测试A.md" } }
    ];
    const records = [
      { work: "[[媒体库/作品/不存在]]", experience_index: 1, record_state: "ended", file: { name: "孤儿", path: "媒体库/记录/2026/孤儿.md" } },
      { work: "[[媒体库/作品/测试A]]", experience_index: 1, record_state: "reopened", file: { name: "A1", path: "媒体库/记录/2026/A1.md" } },
      { work: "[[媒体库/作品/测试A]]", experience_index: 1, record_state: "ended", file: { name: "A1-dup", path: "媒体库/记录/2026/A1-dup.md" } }
    ];
    const codes = new Set(health.inspect(works, records).map(i => i.code));
    assert.ok(codes.has("orphan-record"));
    assert.ok(codes.has("duplicate-experience"));
    assert.ok(codes.has("reopened-ended"));
    assert.ok(codes.has("work-date-order"));
  });
});

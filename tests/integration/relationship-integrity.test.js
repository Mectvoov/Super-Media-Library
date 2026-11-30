/**
 * Phase 3.2.3 Integration Regression Suite — Relationship Integrity
 * Covers confirmed defects D8 (bypassing domain.runFileWrite + stale collection snapshot overwrite)
 * and D9 (unconditional rollback clobbering concurrent edits on partial multi-file failure)
 * across 媒体库/视图/作品关系/view.js and 媒体库/视图/合集页/view.js.
 *
 * NOTE: In Phase 3.1 (before Phase 3.2.3 fix), D8 and D9 assertions intentionally FAIL
 * to prove reproducible defect coverage.
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const { createSharedTestWindow, mountRealView } = require("../fixtures/view-runner.js");

const sleep = ms => new Promise(r => setTimeout(r, ms));

describe("Phase 3.2.3 — Relationship Integrity (Real Views)", () => {
  it("D8: 作品关系/view.js routes writes via domain coordinator and preserves concurrent collection additions", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 5 });
    const win = createSharedTestWindow(domain);

    env.seedFile("媒体库/合集/合集A.md", { note_type: "media_collection", collection_kind: "collection", title: "合集A", collections: [] });
    env.seedFile("媒体库/合集/合集B.md", { note_type: "media_collection", collection_kind: "collection", title: "合集B", collections: [] });
    env.seedFile("媒体库/合集/合集C.md", { note_type: "media_collection", collection_kind: "collection", title: "合集C", collections: [] });
    const w1 = "媒体库/作品/关系测试1.md";
    env.seedFile(w1, { note_type: "media", media_type: "movie", title: "关系测试1", collections: ["[[合集A]]"], related: [] });

    let queueCalls = 0;
    const origRun = domain.runFileWrite;
    const origMulti = domain.runMultiFileWrite;
    domain.runFileWrite = (...args) => { queueCalls++; return origRun(...args); };
    domain.runMultiFileWrite = (...args) => { queueCalls++; return origMulti(...args); };

    const host = win.document.body.createDiv();
    await mountRealView({ env, domain, sharedWindow: win, currentPath: w1, viewRelPath: "媒体库/视图/作品关系/view.js", noteHost: host });

    // Concurrent external addition of 合集B
    env.setFrontmatterDirect(w1, { collections: ["[[合集A]]", "[[合集B]]"] });

    // Stale detail UI adds 合集C
    const actionBtns = host.querySelectorAll("button.media-work-relation-action");
    actionBtns[1].click(); // direct collections "添加"
    await sleep(40);
    const optC = win.document.querySelectorAll(".media-work-relation-option").find(el => el.textContent.includes("合集C"));
    assert.ok(optC, "合集C option must be listed");
    optC.click();
    await sleep(100);

    assert.ok(queueCalls > 0, "relationship writes must go through shared write coordinator");
    const cols = env.getFrontmatter(w1).collections;
    assert.ok(cols.includes("[[合集A]]"), "must keep 合集A");
    assert.ok(cols.includes("[[合集B]]"), "must preserve concurrent addition 合集B (not wipe via stale snapshot)");
    assert.ok(cols.includes("[[合集C]]"), "must add 合集C");
  });

  it("D9a: 作品关系/view.js bidirectional partial failure uses conditional CAS rollback and preserves concurrent edits", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 5 });
    const win = createSharedTestWindow(domain);

    const w1 = "媒体库/作品/关联甲.md";
    const w2 = "媒体库/作品/关联乙.md";
    env.seedFile(w1, { note_type: "media", media_type: "movie", title: "关联甲", collections: [], related: [] });
    env.seedFile(w2, { note_type: "media", media_type: "movie", title: "关联乙", collections: [], related: [] });

    const host = win.document.body.createDiv();
    await mountRealView({ env, domain, sharedWindow: win, currentPath: w1, viewRelPath: "媒体库/视图/作品关系/view.js", noteHost: host });

    let injected = false;
    env.hooks.beforeProcess = async (file) => {
      if (!injected && file.path === w2) {
        injected = true;
        // Concurrent edit modifies w1's related field before w2 fails
        env.setFrontmatterDirect(w1, { related: ["[[关联乙]]", "[[并发新增作品]]"] });
        throw new Error("INJECTED_SECOND_FILE_FAIL");
      }
    };

    const actionBtns = host.querySelectorAll("button.media-work-relation-action");
    actionBtns[2].click(); // related works "添加"
    await sleep(40);
    const optW2 = win.document.querySelectorAll(".media-work-relation-option").find(el => el.textContent.includes("关联乙"));
    assert.ok(optW2);
    optW2.click();
    await sleep(120);

    assert.equal(injected, true);
    const relAfter = env.getFrontmatter(w1).related;
    assert.ok(relAfter.includes("[[并发新增作品]]"), "conditional rollback must NOT clobber concurrent edit [[并发新增作品]]");
  });

  it("D9b: 合集页/view.js multi-file add routes via coordinator and preserves concurrent edits on partial-failure rollback", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian({ processDelayMs: 5 });
    const win = createSharedTestWindow(domain);

    const col = "媒体库/合集/测试合集X.md";
    const w1 = "媒体库/作品/成员1.md";
    const w2 = "媒体库/作品/成员2.md";
    env.seedFile(col, { note_type: "media_collection", collection_kind: "collection", title: "测试合集X", collections: [] });
    env.seedFile(w1, { note_type: "media", media_type: "movie", title: "成员1", collections: [], related: [] });
    env.seedFile(w2, { note_type: "media", media_type: "movie", title: "成员2", collections: [], related: [] });

    let queueCalls = 0;
    const origMulti = domain.runMultiFileWrite;
    const origRun = domain.runFileWrite;
    domain.runFileWrite = (...args) => { queueCalls++; return origRun(...args); };
    domain.runMultiFileWrite = (...args) => { queueCalls++; return origMulti(...args); };

    const host = win.document.body.createDiv();
    await mountRealView({ env, domain, sharedWindow: win, currentPath: col, viewRelPath: "媒体库/视图/合集页/view.js", noteHost: host });

    let injected = false;
    env.hooks.beforeProcess = async (file) => {
      if (!injected && file.path === w2) {
        injected = true;
        env.setFrontmatterDirect(w1, { collections: ["[[测试合集X]]", "[[并发合集Y]]"] });
        throw new Error("INJECTED_COL_BATCH_FAIL");
      }
    };

    const addBtn = host.querySelector("button.media-collection-add-works");
    assert.ok(addBtn);
    addBtn.click();
    await sleep(40);
    const items = win.document.querySelectorAll(".media-collection-add-item");
    for (const item of items) {
      const cb = item.querySelector("input");
      cb.checked = true;
      cb.dispatchEvent({ type: "change" });
    }
    const confirmBtn = win.document.querySelector(".media-collection-add-footer-actions button.mod-cta");
    confirmBtn.click();
    await sleep(120);

    assert.ok(queueCalls > 0, "合集页 batch writes must go through shared write coordinator");
    assert.equal(injected, true);
    const cols1 = env.getFrontmatter(w1).collections;
    assert.ok(cols1.includes("[[并发合集Y]]"), "合集页 conditional rollback must NOT clobber concurrent [[并发合集Y]]");
  });
});

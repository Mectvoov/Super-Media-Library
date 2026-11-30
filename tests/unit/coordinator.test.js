const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { DOMAIN_VERSION, createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");

describe("Shared Write Coordinator (媒体库/视图/领域/view.js)", () => {
  it("exports version 3 with full coordinator API", () => {
    const domain = createMediaLibraryDomain();
    assert.equal(domain.version, DOMAIN_VERSION);
    assert.equal(domain.version, 3);
    assert.equal(typeof domain.runFileWrite, "function");
    assert.equal(typeof domain.runMultiFileWrite, "function");
    assert.equal(typeof domain.updateFrontmatter, "function");
    assert.equal(typeof domain.applyFrontmatterBatch, "function");
    assert.equal(typeof domain.saveReflection, "function");
  });

  it("serializes concurrent writes to the same file and cleans up queue on success", async () => {
    const domain = createMediaLibraryDomain();
    const order = [];
    let active = 0;

    const makeTask = (id, delay) => () => new Promise(resolve => {
      assert.equal(++active, 1, `concurrent execution detected on task ${id}`);
      order.push(`start:${id}`);
      setTimeout(() => {
        order.push(`end:${id}`);
        active--;
        resolve(id);
      }, delay);
    });

    const results = await Promise.all([
      domain.runFileWrite("v1", "媒体库/作品/A.md", makeTask(1, 15)),
      domain.runFileWrite("v1", "媒体库/作品/A.md", makeTask(2, 5)),
      domain.runFileWrite("v1", "媒体库/作品/A.md", makeTask(3, 5))
    ]);

    assert.deepEqual(results, [1, 2, 3]);
    assert.deepEqual(order, ["start:1", "end:1", "start:2", "end:2", "start:3", "end:3"]);
    assert.equal(domain._debugQueueSize(), 0, "queue must be empty after completion");
  });

  it("propagates errors clearly, keeps subsequent tasks running, and cleans up queue", async () => {
    const domain = createMediaLibraryDomain();
    const boom = new Error("DISK_FULL");
    boom.code = "ENOSPC";

    const p1 = domain.runFileWrite("v1", "媒体库/作品/A.md", async () => {
      await new Promise(r => setTimeout(r, 5));
      throw boom;
    });
    const p2 = domain.runFileWrite("v1", "媒体库/作品/A.md", async () => "recovered");

    await assert.rejects(p1, err => err === boom && err.code === "ENOSPC");
    assert.equal(await p2, "recovered");
    assert.equal(domain._debugQueueSize(), 0, "queue must be empty after failure");
  });

  it("prevents AB-BA deadlocks via deterministic lock ordering across concurrent multi-file writes", async () => {
    const domain = createMediaLibraryDomain();
    const trace = [];
    let overlap = 0;

    const batchAB = domain.runMultiFileWrite("v1", ["媒体库/作品/B.md", "媒体库/作品/A.md"], async () => {
      assert.equal(++overlap, 1);
      trace.push("AB:start");
      await new Promise(r => setTimeout(r, 15));
      trace.push("AB:end");
      overlap--;
      return "AB";
    });
    const batchBA = domain.runMultiFileWrite("v1", ["媒体库/作品/A.md", "媒体库/作品/B.md", "媒体库/作品/A.md"], async () => {
      assert.equal(++overlap, 1);
      trace.push("BA:start");
      await new Promise(r => setTimeout(r, 5));
      trace.push("BA:end");
      overlap--;
      return "BA";
    });

    const out = await Promise.all([batchAB, batchBA]);
    assert.deepEqual(out, ["AB", "BA"]);
    assert.deepEqual(trace, ["AB:start", "AB:end", "BA:start", "BA:end"]);
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("rejects nested acquisition of the same lock instead of deadlocking", async () => {
    const domain = createMediaLibraryDomain();
    await assert.rejects(
      domain.runFileWrite("v1", "媒体库/作品/A.md", async () => {
        return domain.runFileWrite("v1", "媒体库/作品/A.md", async () => "never");
      }),
      err => err.code === "NESTED_LOCK_ACQUISITION"
    );

    await assert.rejects(
      domain.runMultiFileWrite("v1", ["媒体库/作品/A.md", "媒体库/作品/B.md"], async () => {
        return domain.runFileWrite("v1", "媒体库/作品/B.md", async () => "never");
      }),
      err => err.code === "NESTED_LOCK_ACQUISITION"
    );
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("validates experience_index, media_format, status, CAS fields, and blocks index regression", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian();
    const file = env.seedFile("媒体库/作品/W.md", {
      note_type: "media",
      media_type: "tv",
      media_format: "series",
      status: "进行中",
      experience_index: 2,
      current_episode: 5,
      episode_count: 12
    });

    // Stale experience_index
    await assert.rejects(
      domain.updateFrontmatter(env.app, file, { expectedExperienceIndex: 1 }, fm => { fm.current_episode = 6; }),
      err => err.code === "STALE_EXPERIENCE_INDEX"
    );

    // Media format mismatch
    await assert.rejects(
      domain.updateFrontmatter(env.app, file, { expectedMediaFormat: "movie" }, fm => { fm.current_minutes = 30; }),
      err => err.code === "MEDIA_FORMAT_MISMATCH"
    );

    // Status transition conflict
    await assert.rejects(
      domain.updateFrontmatter(env.app, file, { allowedStatuses: ["已完成"] }, fm => { fm.current_episode = 12; }),
      err => err.code === "STATUS_CONFLICT"
    );

    // CAS mismatch
    await assert.rejects(
      domain.updateFrontmatter(env.app, file, { expectedFields: { current_episode: 4 } }, fm => { fm.current_episode = 6; }),
      err => err.code === "CAS_CONFLICT"
    );

    // Backward experience_index blocked
    await assert.rejects(
      domain.updateFrontmatter(env.app, file, {}, fm => { fm.experience_index = 1; }),
      err => err.code === "INDEX_REGRESSION_BLOCKED"
    );
    assert.equal(env.getFrontmatter(file.path).experience_index, 2);

    // Valid transaction succeeds
    const res = await domain.updateFrontmatter(
      env.app,
      file,
      { expectedExperienceIndex: 2, expectedMediaFormat: "series", allowedStatuses: ["进行中"], expectedFields: { current_episode: 5 } },
      fm => { fm.current_episode = 6; return fm.current_episode; }
    );
    assert.equal(res, 6);
    assert.equal(env.getFrontmatter(file.path).current_episode, 6);
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("applyFrontmatterBatch rolls back clean files and preserves concurrent edits via CAS conditional rollback", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian();
    const f1 = env.seedFile("媒体库/作品/W1.md", { note_type: "media", related: ["[[W0]]"] });
    const f2 = env.seedFile("媒体库/作品/W2.md", { note_type: "media", related: [] });
    const f3 = env.seedFile("媒体库/作品/W3.md", { note_type: "media", related: [] });

    // Inject concurrent modification on f1 AND failure on f3
    env.hooks.beforeProcess = async (file) => {
      if (file.path === f3.path) {
        env.setFrontmatterDirect(f1.path, { related: ["[[W0]]", "[[W3]]", "[[CONCURRENT_NEW]]"] });
        throw new Error("INJECTED_F3_WRITE_FAIL");
      }
    };

    let caught = null;
    try {
      await domain.applyFrontmatterBatch(env.app, [
        { file: f1, field: "related", label: "W1", update: fm => { fm.related = ["[[W0]]", "[[W3]]"]; } },
        { file: f2, field: "related", label: "W2", update: fm => { fm.related = ["[[W1]]"]; } },
        { file: f3, field: "related", label: "W3", update: fm => { fm.related = ["[[W1]]"]; } }
      ], { failureLabel: "相关作品保存失败", checkHint: "相关作品属性" });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught, "batch must throw on failure");
    assert.equal(caught.code, "BATCH_WRITE_FAILED");
    // f2 had NO concurrent modification -> cleanly rolled back to []
    assert.deepEqual(env.getFrontmatter(f2.path).related, []);
    // f1 HAD a concurrent modification -> NOT clobbered!
    assert.deepEqual(env.getFrontmatter(f1.path).related, ["[[W0]]", "[[W3]]", "[[CONCURRENT_NEW]]"]);
    assert.equal(caught.conflicts.length, 1);
    assert.equal(caught.conflicts[0].label, "W1");
    assert.match(caught.userMessage, /并发新修改/);
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("applyFrontmatterBatch reports rollback write failures explicitly", async () => {
    const domain = createMediaLibraryDomain();
    const env = createMockObsidian();
    const f1 = env.seedFile("媒体库/作品/W1.md", { note_type: "media", collections: [] });
    const f2 = env.seedFile("媒体库/作品/W2.md", { note_type: "media", collections: [] });

    let f1Calls = 0;
    env.hooks.beforeProcess = async (file) => {
      if (file.path === f1.path) {
        f1Calls++;
        if (f1Calls === 2) throw new Error("ROLLBACK_IO_ERROR");
      }
      if (file.path === f2.path) throw new Error("SECOND_FILE_ERROR");
    };

    let caught = null;
    try {
      await domain.applyFrontmatterBatch(env.app, [
        { file: f1, field: "collections", label: "W1", update: fm => { fm.collections = ["[[C1]]"]; } },
        { file: f2, field: "collections", label: "W2", update: fm => { fm.collections = ["[[C1]]"]; } }
      ], { failureLabel: "合集保存失败", checkHint: "合集属性" });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught);
    assert.equal(caught.rollbackFailures.length, 1);
    assert.equal(caught.rollbackFailures[0].label, "W1");
    assert.match(caught.userMessage, /恢复写入失败/);
    assert.equal(domain._debugQueueSize(), 0);
  });
});

it("rejects a synchronous nested write without Node AsyncLocalStorage", async () => {
  const { readFileSync } = require("node:fs");
  const { runInNewContext } = require("node:vm");
  const browser = { window: {} };
  runInNewContext(readFileSync(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"), "utf8"), browser);
  const domain = browser.window.__mediaLibraryDomain;
  const write = task => domain.runFileWrite("v", "媒体库/作品/A.md", task);
  let timeout;
  try {
    await assert.rejects(Promise.race([
      write(() => write(() => "nested task must not execute")),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("nested browser write deadlocked")), 50);
      })
    ]), { code: "NESTED_LOCK_ACQUISITION" });
    assert.equal(await write(() => "recovered"), "recovered");
    assert.equal(domain._debugQueueSize(), 0);
  } finally {
    clearTimeout(timeout);
  }
});

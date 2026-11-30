/**
 * Unit tests for Phase 3.2.3 Shared RelationshipService (媒体库/视图/关系/view.js)
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));
const { createRelationshipService } = require(path.resolve(__dirname, "../../媒体库/视图/关系/view.js"));
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");

const makePage = (filePath, title) => ({
  file: { path: filePath, name: path.basename(filePath, ".md") },
  title
});

describe("Phase 3.2.3 — RelationshipService unit tests", () => {
  it("preserves concurrent direct collection additions and removes only the targeted collection", async () => {
    const domain = createMediaLibraryDomain();
    const rel = createRelationshipService();
    const env = createMockObsidian({ processDelayMs: 5 });

    const colA = makePage("媒体库/合集/合集A.md", "合集A");
    const colB = makePage("媒体库/合集/合集B.md", "合集B");
    const colC = makePage("媒体库/合集/合集C.md", "合集C");
    const allGroups = [colA, colB, colC];
    const wf = env.seedFile("媒体库/作品/测试作品.md", {
      note_type: "media",
      collections: ["[[合集A]]"]
    });

    // Concurrent additions of 合集B and 合集C on the same work file
    await Promise.all([
      rel.addDirectCollection({ app: env.app, domain, workFile: wf, collectionGroup: colB, allGroups }),
      rel.addDirectCollection({ app: env.app, domain, workFile: wf, collectionGroup: colC, allGroups })
    ]);
    assert.deepEqual(env.getFrontmatter(wf.path).collections, ["[[合集A]]", "[[合集B]]", "[[合集C]]"]);

    // Concurrent external addition + removal of 合集A preserves both existing and new collections
    env.setFrontmatterDirect(wf.path, { collections: ["[[合集A]]", "[[合集B]]", "[[合集C]]", "[[合集D]]"] });
    const removed = await rel.removeDirectCollection({
      app: env.app,
      domain,
      workFile: wf,
      targetLink: "[[合集A]]",
      allGroups
    });
    assert.deepEqual(removed.collections, ["[[合集B]]", "[[合集C]]", "[[合集D]]"]);
    assert.deepEqual(env.getFrontmatter(wf.path).collections, ["[[合集B]]", "[[合集C]]", "[[合集D]]"]);
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("maintains bidirectional related links while preserving unrelated concurrent additions", async () => {
    const domain = createMediaLibraryDomain();
    const rel = createRelationshipService();
    const env = createMockObsidian({ processDelayMs: 5 });

    const w1Path = "媒体库/作品/甲.md";
    const w2Path = "媒体库/作品/乙.md";
    const w3Path = "媒体库/作品/丙.md";
    env.seedFile(w1Path, { note_type: "media", title: "甲", related: [] });
    env.seedFile(w2Path, { note_type: "media", title: "乙", related: [] });
    env.seedFile(w3Path, { note_type: "media", title: "丙", related: [] });

    const w1 = makePage(w1Path, "甲");
    const w2 = makePage(w2Path, "乙");
    const w3 = makePage(w3Path, "丙");
    const allWorks = [w1, w2, w3];

    // Add甲<->乙 and 甲<->丙 concurrently (deterministic lock order prevents deadlocks)
    await Promise.all([
      rel.addRelatedWork({ app: env.app, domain, sourceWork: w1, targetWork: w2, allWorks }),
      rel.addRelatedWork({ app: env.app, domain, sourceWork: w3, targetWork: w1, allWorks })
    ]);

    const r1 = env.getFrontmatter(w1Path).related;
    assert.ok(r1.includes("[[乙]]") && r1.includes("[[丙]]"), "both concurrent relations on 甲 must survive");
    assert.deepEqual(env.getFrontmatter(w2Path).related, ["[[甲]]"]);
    assert.deepEqual(env.getFrontmatter(w3Path).related, ["[[甲]]"]);

    // Remove 甲<->乙 while preserving 甲<->丙
    const afterRemove = await rel.removeRelatedWork({
      app: env.app,
      domain,
      sourceWork: w1,
      targetWork: w2,
      allWorks
    });
    assert.deepEqual(afterRemove.related, ["[[丙]]"]);
    assert.deepEqual(env.getFrontmatter(w1Path).related, ["[[丙]]"]);
    assert.deepEqual(env.getFrontmatter(w2Path).related, []);
    assert.deepEqual(env.getFrontmatter(w3Path).related, ["[[甲]]"]);
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("rejects concurrent series overwrite with SERIES_CONFLICT and rolls back earlier clean files", async () => {
    const domain = createMediaLibraryDomain();
    const rel = createRelationshipService();
    const env = createMockObsidian({ processDelayMs: 3 });

    const seriesX = makePage("媒体库/合集/系列X.md", "系列X");
    const w1Path = "媒体库/作品/成员A.md";
    const w2Path = "媒体库/作品/成员B.md";
    env.seedFile(w1Path, { note_type: "media", title: "成员A", series: "" });
    env.seedFile(w2Path, { note_type: "media", title: "成员B", series: "[[系列Y]]" });

    let caught = null;
    try {
      await rel.addWorksToGroup({
        app: env.app,
        domain,
        groupPage: seriesX,
        isSeries: true,
        works: [makePage(w1Path, "成员A"), makePage(w2Path, "成员B")]
      });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught, "must reject series overwrite");
    assert.equal(caught.code, "BATCH_WRITE_FAILED");
    assert.equal(caught.cause?.code, "SERIES_CONFLICT");
    assert.match(caught.userMessage, /系列Y/);
    assert.equal(env.getFrontmatter(w1Path).series, "", "earlier clean work A must roll back to empty series");
    assert.equal(env.getFrontmatter(w2Path).series, "[[系列Y]]", "conflicting work B must remain in 系列Y");
    assert.equal(domain._debugQueueSize(), 0);
  });

  it("handles updateCollectionSeries and removeWorksFromGroup with conditional CAS rollback on partial failure", async () => {
    const domain = createMediaLibraryDomain();
    const rel = createRelationshipService();
    const env = createMockObsidian({ processDelayMs: 3 });

    const col = makePage("媒体库/合集/总合集.md", "总合集");
    const s1Path = "媒体库/合集/系列1.md";
    const s2Path = "媒体库/合集/系列2.md";
    env.seedFile(s1Path, { note_type: "media_collection", collection_kind: "series", title: "系列1", collections: [] });
    env.seedFile(s2Path, { note_type: "media_collection", collection_kind: "series", title: "系列2", collections: [] });

    // Partial failure with concurrent edit on s1
    let injected = false;
    env.hooks.beforeProcess = async file => {
      if (!injected && file.path === s2Path) {
        injected = true;
        env.setFrontmatterDirect(s1Path, { collections: ["[[总合集]]", "[[并发合集]]"] });
        throw new Error("INJECTED_SERIES_FAIL");
      }
    };

    let caught = null;
    try {
      await rel.updateCollectionSeries({
        app: env.app,
        domain,
        collectionPage: col,
        seriesChanges: [
          { group: makePage(s1Path, "系列1"), shouldLink: true },
          { group: makePage(s2Path, "系列2"), shouldLink: true }
        ]
      });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught);
    assert.equal(caught.conflicts.length, 1);
    assert.deepEqual(env.getFrontmatter(s1Path).collections, ["[[总合集]]", "[[并发合集]]"]);
    assert.deepEqual(env.getFrontmatter(s2Path).collections, []);

    // Normal removeWorksFromGroup for both series and collection
    env.hooks.beforeProcess = null;
    const wPath = "媒体库/作品/移除测试.md";
    env.seedFile(wPath, { note_type: "media", title: "移除测试", series: "[[系列1]]", collections: ["[[总合集]]", "[[保留合集]]"] });
    await rel.removeWorksFromGroup({
      app: env.app,
      domain,
      groupPage: col,
      isSeries: false,
      works: [makePage(wPath, "移除测试")]
    });
    assert.deepEqual(env.getFrontmatter(wPath).collections, ["[[保留合集]]"]);
    assert.equal(env.getFrontmatter(wPath).series, "[[系列1]]");

    await rel.removeWorksFromGroup({
      app: env.app,
      domain,
      groupPage: makePage(s1Path, "系列1"),
      isSeries: true,
      works: [makePage(wPath, "移除测试")]
    });
    assert.equal(env.getFrontmatter(wPath).series, "");
    assert.equal(domain._debugQueueSize(), 0);
  });
});

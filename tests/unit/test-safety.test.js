/**
 * Unit tests for Phase 3.3 Test Safety Harness & Disposable Vault Isolation.
 * Verifies:
 * - Exact vault name + filesystem path resolution and mismatch rejection
 * - Disposable-vault enforcement for destructive/concurrency/stress suites
 * - Exact-vault SHA-256 protection (never silently defaults to REPO_ROOT)
 * - Exact created-path fixture ownership (never deletes unowned files even if they share a prefix)
 * - Cleanup verification in failure paths
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createDisposableVault, DISPOSABLE_MARKER } = require("../fixtures/disposable-vault.js");
const {
  resolveObsidianVault,
  isDisposableVault,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged,
  createOwnedFixtureTracker
} = require("../fixtures/obsidian-harness.js");
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");

function makeMockCliRunner({ vaults, infoName, infoPath, evalName, evalPath }) {
  return (cliArgs) => {
    if (cliArgs[0] === "vaults" && cliArgs[1] === "verbose") {
      return Object.entries(vaults).map(([k, v]) => `${k}\t${v}`).join("\n");
    }
    if (cliArgs[1] === "vault" && cliArgs[2] === "info=name") {
      return `${infoName}\n`;
    }
    if (cliArgs[1] === "vault" && cliArgs[2] === "info=path") {
      return `${infoPath}\n`;
    }
    if (cliArgs[1] === "eval") {
      return `=> ${JSON.stringify({ name: evalName, basePath: evalPath })}\n`;
    }
    throw new Error(`Unexpected CLI args: ${JSON.stringify(cliArgs)}`);
  };
}

describe("Phase 3.3 — Test Safety & Disposable Vault Isolation", () => {
  it("creates a disposable vault with marker, views, and zero personal media records", () => {
    const dv = createDisposableVault({ prefix: "sml-safety-test-" });
    try {
      assert.equal(isDisposableVault(dv.dir), true);
      assert.equal(fs.existsSync(path.join(dv.dir, DISPOSABLE_MARKER)), true);
      assert.equal(fs.existsSync(path.join(dv.dir, "媒体库/视图/领域/view.js")), true);
      assert.equal(fs.existsSync(path.join(dv.dir, ".obsidian/appearance.json")), false);
      assert.deepEqual(fs.readdirSync(path.join(dv.dir, "媒体库/作品")).filter(f => f.endsWith(".md")), []);
      assert.deepEqual(fs.readdirSync(path.join(dv.dir, "媒体库/记录")), []);
    } finally {
      dv.cleanup();
    }
    assert.equal(fs.existsSync(dv.dir), false);
  });

  it("rejects vault name/path mismatches and enforces disposable requirement", () => {
    const dv = createDisposableVault({ prefix: "sml-resolve-disp-" });
    const nonDisp = fs.mkdtempSync(path.join(os.tmpdir(), "sml-resolve-personal-"));
    try {
      // Valid disposable vault resolves cleanly
      const okRunner = makeMockCliRunner({
        vaults: { "DisposableTest": dv.dir, "PersonalVault": nonDisp },
        infoName: "DisposableTest",
        infoPath: dv.dir,
        evalName: "DisposableTest",
        evalPath: dv.dir
      });
      const resolved = resolveObsidianVault("DisposableTest", {
        expectedPath: dv.dir,
        requireDisposable: true,
        cliRunner: okRunner
      });
      assert.equal(resolved.name, "DisposableTest");
      assert.equal(resolved.isDisposable, true);
      assert.equal(resolved.path, fs.realpathSync(dv.dir));

      // Rejects mismatch between CLI path and running Obsidian basePath
      const mismatchRunner = makeMockCliRunner({
        vaults: { "DisposableTest": dv.dir },
        infoName: "DisposableTest",
        infoPath: dv.dir,
        evalName: "DisposableTest",
        evalPath: nonDisp
      });
      assert.throws(
        () => resolveObsidianVault("DisposableTest", { cliRunner: mismatchRunner }),
        err => err.code === "VAULT_PATH_MISMATCH"
      );

      // Rejects mismatch against explicit --vault-path
      assert.throws(
        () => resolveObsidianVault("DisposableTest", { expectedPath: nonDisp, cliRunner: okRunner }),
        err => err.code === "VAULT_PATH_MISMATCH"
      );

      // Rejects non-disposable vault when requireDisposable is true
      const personalRunner = makeMockCliRunner({
        vaults: { "PersonalVault": nonDisp },
        infoName: "PersonalVault",
        infoPath: nonDisp,
        evalName: "PersonalVault",
        evalPath: nonDisp
      });
      assert.throws(
        () => resolveObsidianVault("PersonalVault", { requireDisposable: true, cliRunner: personalRunner }),
        err => err.code === "DISPOSABLE_VAULT_REQUIRED"
      );
    } finally {
      dv.cleanup();
      fs.rmSync(nonDisp, { recursive: true, force: true });
    }
  });

  it("targets exact resolved vaultDir for SHA-256 protection and catches any stray or modified file", () => {
    assert.throws(() => snapshotProtectedFiles(), err => err.code === "MISSING_VAULT_DIR");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sml-hash-guard-"));
    try {
      fs.mkdirSync(path.join(dir, "媒体库/作品"), { recursive: true });
      const personalPath = path.join(dir, "媒体库/作品/SML-TEST-user-owned.md");
      fs.writeFileSync(personalPath, "user content even with SML-TEST prefix");

      const snap = snapshotProtectedFiles(dir);
      // Even a file starting with SML-TEST- MUST be protected if it existed before test!
      assert.equal(snap.has("媒体库/作品/SML-TEST-user-owned.md"), true);

      // Modifying it triggers PROTECTED_DATA_CHANGED
      fs.writeFileSync(personalPath, "tampered");
      assert.throws(() => assertProtectedFilesUnchanged(snap, dir), err => err.code === "PROTECTED_DATA_CHANGED");

      // Restoring passes
      fs.writeFileSync(personalPath, "user content even with SML-TEST prefix");
      assertProtectedFilesUnchanged(snap, dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("owned-fixture tracker deletes ONLY exact owned paths (never prefix scans) and cleans up on failure", async () => {
    const env = createMockObsidian();
    // Pre-existing file sharing the exact SML-TEST- prefix!
    env.seedFile("媒体库/作品/SML-TEST-preexisting.md", { note_type: "media", title: "Preexisting" });
    const tracker = createOwnedFixtureTracker(env.app);

    // Refuses to overwrite pre-existing file
    await assert.rejects(
      tracker.createFile("媒体库/作品/SML-TEST-preexisting.md", "---\n---"),
      err => err.code === "FIXTURE_PATH_EXISTS"
    );

    // Refuses to rename or delete unowned file
    await assert.rejects(
      tracker.renameOwned("媒体库/作品/SML-TEST-preexisting.md", "媒体库/作品/other.md"),
      err => err.code === "UNOWNED_FIXTURE_RENAME"
    );
    await assert.rejects(
      tracker.deleteOwned("媒体库/作品/SML-TEST-preexisting.md"),
      err => err.code === "UNOWNED_FIXTURE_DELETE"
    );

    // Simulate a test that creates files, renames one, then throws mid-test
    let caught = null;
    try {
      await tracker.createFile("媒体库/作品/SML-TEST-owned-1.md", "---\nnote_type: media\n---");
      await tracker.createFile("媒体库/作品/SML-TEST-owned-2.md", "---\nnote_type: media\n---");
      await tracker.renameOwned("媒体库/作品/SML-TEST-owned-1.md", "媒体库/作品/SML-TEST-owned-1-renamed.md");
      throw new Error("SIMULATED_MID_TEST_CRASH");
    } catch (err) {
      caught = err;
    } finally {
      const report = await tracker.cleanup();
      assert.equal(report.remaining, 0);
      assert.equal(report.deleted, 2);
      assert.deepEqual(report.failed, []);
    }

    assert.equal(caught?.message, "SIMULATED_MID_TEST_CRASH");
    // Pre-existing file with SML-TEST- prefix MUST remain completely intact!
    assert.ok(env.app.vault.getAbstractFileByPath("媒体库/作品/SML-TEST-preexisting.md"));
    assert.equal(env.app.vault.getAbstractFileByPath("媒体库/作品/SML-TEST-owned-1-renamed.md"), null);
    assert.equal(env.app.vault.getAbstractFileByPath("媒体库/作品/SML-TEST-owned-2.md"), null);
  });
});

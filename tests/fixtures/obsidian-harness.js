/**
 * Hardened Obsidian CLI live-test harness with:
 * - Exact Obsidian vault name + filesystem path resolution and mismatch rejection
 * - Disposable-vault enforcement for destructive, concurrency, and stress tests
 * - Exact-vault SHA-256 pre/post personal-file integrity verification
 * - Exact created-path fixture ownership tracking (never deletes by prefix scan)
 *
 * Never hardcodes machine paths or personal media names.
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { DISPOSABLE_MARKER } = require("./disposable-vault.js");

const REPO_ROOT = path.resolve(__dirname, "../..");

function createCodedError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) args[key] = true;
      else { args[key] = next; i++; }
    }
  }
  return args;
}

function resolveVaultName(argv) {
  const args = parseCliArgs(argv);
  const name = args.vault || process.env.SML_TEST_VAULT;
  if (!name) {
    throw createCodedError(
      "MISSING_VAULT_NAME",
      "Missing target Obsidian vault name. Pass --vault \"<VaultName>\" or set SML_TEST_VAULT."
    );
  }
  return name;
}

function canonicalPath(p) {
  if (!p) return "";
  const resolved = path.resolve(String(p));
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function defaultCliRunner(cliArgs, timeoutMs = 30000) {
  return execFileSync("obsidian", cliArgs, {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 25 * 1024 * 1024
  });
}

function evalInObsidian(vaultName, jsCode, timeoutMs = 120000, cliRunner = defaultCliRunner) {
  const out = cliRunner([`vault=${vaultName}`, "eval", `code=${jsCode}`], timeoutMs);
  const idx = out.lastIndexOf("=> ");
  if (idx === -1) throw createCodedError("UNEXPECTED_EVAL_OUTPUT", `Unexpected obsidian eval output:\n${out}`);
  const payload = out.slice(idx + 3).trim();
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

function listObsidianVaults(cliRunner = defaultCliRunner) {
  const raw = cliRunner(["vaults", "verbose"], 15000);
  const map = new Map();
  for (const line of String(raw || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tabIdx = line.indexOf("\t");
    if (tabIdx <= 0) continue;
    const name = line.slice(0, tabIdx).trim();
    const vaultPath = line.slice(tabIdx + 1).trim();
    if (name && vaultPath) map.set(name, canonicalPath(vaultPath));
  }
  return map;
}

function isDisposableVault(vaultDir) {
  if (!vaultDir) return false;
  const realDir = canonicalPath(vaultDir);
  const markerPath = path.join(realDir, DISPOSABLE_MARKER);
  if (fs.existsSync(markerPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(markerPath, "utf8"));
      if (parsed && parsed.disposable === true) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Resolves and strictly validates the selected Obsidian vault:
 * 1. Verifies vault registration via `obsidian vaults verbose`
 * 2. Cross-checks `obsidian vault=<name> vault info=path` and `info=name`
 * 3. Cross-checks live `app.vault.getName()` and `app.vault.adapter.basePath`
 * 4. Rejects any mismatch against `--vault-path` or across CLI/runtime sources
 * 5. Enforces disposable-vault isolation when `requireDisposable: true`
 */
function resolveObsidianVault(vaultName, options = {}) {
  const {
    expectedPath = null,
    requireDisposable = false,
    allowNonDisposable = false,
    cliRunner = defaultCliRunner
  } = options;

  if (!vaultName) {
    throw createCodedError("MISSING_VAULT_NAME", "Vault name is required.");
  }

  const knownVaults = listObsidianVaults(cliRunner);
  if (!knownVaults.has(vaultName)) {
    throw createCodedError(
      "VAULT_NOT_REGISTERED",
      `Obsidian vault "${vaultName}" is not registered. Known vaults: ${[...knownVaults.keys()].join(", ") || "(none)"}`
    );
  }
  const registeredPath = knownVaults.get(vaultName);

  const infoName = String(cliRunner([`vault=${vaultName}`, "vault", "info=name"], 15000) || "").trim();
  const infoPathRaw = String(cliRunner([`vault=${vaultName}`, "vault", "info=path"], 15000) || "").trim();
  if (infoName && infoName !== vaultName) {
    throw createCodedError(
      "VAULT_NAME_MISMATCH",
      `Requested vault "${vaultName}" does not match CLI vault info name "${infoName}".`
    );
  }
  const cliPath = canonicalPath(infoPathRaw);
  if (!cliPath || cliPath !== registeredPath) {
    throw createCodedError(
      "VAULT_PATH_MISMATCH",
      `Resolved CLI path "${cliPath}" disagrees with registered path "${registeredPath}" for vault "${vaultName}".`
    );
  }

  const runtime = evalInObsidian(
    vaultName,
    `JSON.stringify({ name: app.vault.getName(), basePath: app.vault.adapter?.basePath || "" })`,
    15000,
    cliRunner
  );
  if (!runtime || runtime.name !== vaultName) {
    throw createCodedError(
      "VAULT_NAME_MISMATCH",
      `Requested vault "${vaultName}" does not match running Obsidian vault "${runtime?.name}".`
    );
  }
  const runtimePath = canonicalPath(runtime.basePath);
  if (!runtimePath || runtimePath !== cliPath) {
    throw createCodedError(
      "VAULT_PATH_MISMATCH",
      `Running Obsidian basePath "${runtimePath}" disagrees with CLI path "${cliPath}" for vault "${vaultName}".`
    );
  }

  if (expectedPath) {
    const canonExpected = canonicalPath(expectedPath);
    if (canonExpected !== runtimePath) {
      throw createCodedError(
        "VAULT_PATH_MISMATCH",
        `Expected vault path "${canonExpected}" does not match resolved Obsidian vault path "${runtimePath}".`
      );
    }
  }

  if (!fs.existsSync(runtimePath)) {
    throw createCodedError(
      "VAULT_PATH_MISSING",
      `Resolved vault filesystem path does not exist: ${runtimePath}`
    );
  }

  const disposable = isDisposableVault(runtimePath);
  if (requireDisposable && !disposable && !allowNonDisposable) {
    throw createCodedError(
      "DISPOSABLE_VAULT_REQUIRED",
      [
        `Refusing to run destructive/concurrency/stress test against non-disposable vault "${vaultName}" (${runtimePath}).`,
        `Create a disposable test vault first:`,
        `  node tests/fixtures/disposable-vault.js --with-plugins`,
        `Open the generated folder in Obsidian, then rerun with --vault "<DisposableVaultName>".`
      ].join("\n"),
      { vaultName, resolvedPath: runtimePath }
    );
  }

  return {
    name: vaultName,
    path: runtimePath,
    isDisposable: disposable
  };
}

/**
 * Snapshots every existing protected file (all notes/media under 媒体库/作品, 媒体库/记录,
 * 媒体库/合集, 媒体库/图库 plus .obsidian/appearance.json) inside an EXPLICIT vaultDir.
 * Does NOT skip files merely because they contain a fixture prefix — excludes ONLY
 * paths explicitly listed in `ownedPaths`.
 */
function snapshotProtectedFiles(vaultDir, options = {}) {
  if (!vaultDir || typeof vaultDir !== "string" || !fs.existsSync(vaultDir)) {
    throw createCodedError("MISSING_VAULT_DIR", `snapshotProtectedFiles requires an existing vaultDir, got: ${vaultDir}`);
  }
  const ownedPaths = options instanceof Set
    ? options
    : (options?.ownedPaths instanceof Set ? options.ownedPaths : new Set());

  const map = new Map();
  const hashFile = absPath => crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");

  const appearance = path.join(vaultDir, ".obsidian/appearance.json");
  if (fs.existsSync(appearance)) map.set(".obsidian/appearance.json", hashFile(appearance));

  const walk = relDir => {
    const absDir = path.join(vaultDir, relDir);
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const rel = path.posix.join(relDir, entry.name);
      if (ownedPaths.has(rel)) continue;
      if (entry.isDirectory()) walk(rel);
      else map.set(rel, hashFile(path.join(vaultDir, rel)));
    }
  };
  walk("媒体库/作品");
  walk("媒体库/记录");
  walk("媒体库/合集");
  walk("媒体库/图库");
  return map;
}

function assertProtectedFilesUnchanged(beforeMap, vaultDir, options = {}) {
  const afterMap = snapshotProtectedFiles(vaultDir, options);
  const diffs = [];
  for (const [rel, hash] of beforeMap.entries()) {
    if (!afterMap.has(rel)) diffs.push(`DELETED: ${rel}`);
    else if (afterMap.get(rel) !== hash) diffs.push(`MODIFIED: ${rel}`);
  }
  for (const rel of afterMap.keys()) {
    if (!beforeMap.has(rel)) diffs.push(`UNEXPECTED_NEW: ${rel}`);
  }
  if (diffs.length) {
    throw createCodedError(
      "PROTECTED_DATA_CHANGED",
      `Protected vault files changed in ${vaultDir}:\n${diffs.join("\n")}`,
      { diffs }
    );
  }
}

/**
 * Exact owned-fixture tracker for both Node mocks and Obsidian runtime.
 * Never deletes files merely because their names match a prefix — only deletes
 * exact paths explicitly created, renamed, or newly generated during this run.
 */
function createOwnedFixtureTracker(app) {
  const preExistingFiles = new Set((app.vault.getFiles?.() || app.vault.getMarkdownFiles?.() || []).map(f => f.path));
  const ownedFiles = new Set();
  const ownedFolders = new Set();

  const ensureOwnedFolder = async folderPath => {
    const parts = String(folderPath || "").split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!app.vault.getAbstractFileByPath(cur)) {
        await app.vault.createFolder(cur);
        ownedFolders.add(cur);
      }
    }
  };

  const createFile = async (filePath, content) => {
    if (preExistingFiles.has(filePath) || app.vault.getAbstractFileByPath(filePath)) {
      throw createCodedError("FIXTURE_PATH_EXISTS", `Refusing to overwrite pre-existing path: ${filePath}`);
    }
    const parent = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
    if (parent) await ensureOwnedFolder(parent);
    ownedFiles.add(filePath);
    return app.vault.create(filePath, content);
  };

  const createBinary = async (filePath, buffer) => {
    if (preExistingFiles.has(filePath) || app.vault.getAbstractFileByPath(filePath)) {
      throw createCodedError("FIXTURE_PATH_EXISTS", `Refusing to overwrite pre-existing binary path: ${filePath}`);
    }
    const parent = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
    if (parent) await ensureOwnedFolder(parent);
    ownedFiles.add(filePath);
    return app.vault.createBinary(filePath, buffer);
  };

  const trackGeneratedFile = filePath => {
    if (!filePath || preExistingFiles.has(filePath)) return false;
    ownedFiles.add(filePath);
    return true;
  };

  const trackGeneratedFilesSinceStart = (filterFn = null) => {
    const all = app.vault.getFiles?.() || app.vault.getMarkdownFiles?.() || [];
    for (const f of all) {
      if (preExistingFiles.has(f.path)) continue;
      if (filterFn && !filterFn(f)) continue;
      ownedFiles.add(f.path);
    }
  };

  const renameOwned = async (oldPath, newPath) => {
    if (!ownedFiles.has(oldPath)) {
      throw createCodedError("UNOWNED_FIXTURE_RENAME", `Refusing to rename unowned path: ${oldPath}`);
    }
    if (preExistingFiles.has(newPath) || app.vault.getAbstractFileByPath(newPath)) {
      throw createCodedError("FIXTURE_PATH_EXISTS", `Refusing to rename onto existing path: ${newPath}`);
    }
    const file = app.vault.getAbstractFileByPath(oldPath);
    if (!file) throw createCodedError("FIXTURE_MISSING", `Missing owned fixture: ${oldPath}`);
    ownedFiles.add(newPath);
    await app.fileManager.renameFile(file, newPath);
    ownedFiles.delete(oldPath);
    return file;
  };

  const deleteOwned = async filePath => {
    if (!ownedFiles.has(filePath)) {
      throw createCodedError("UNOWNED_FIXTURE_DELETE", `Refusing to delete unowned path: ${filePath}`);
    }
    const file = app.vault.getAbstractFileByPath(filePath);
    if (file) await app.vault.delete(file, true);
    ownedFiles.delete(filePath);
  };

  const cleanup = async () => {
    const attempted = [];
    const deleted = [];
    const failed = [];
    for (const filePath of [...ownedFiles]) {
      if (preExistingFiles.has(filePath)) continue;
      attempted.push(filePath);
      const file = app.vault.getAbstractFileByPath(filePath);
      if (!file) {
        ownedFiles.delete(filePath);
        continue;
      }
      try {
        await app.vault.delete(file, true);
        deleted.push(filePath);
        ownedFiles.delete(filePath);
      } catch (err) {
        failed.push({ path: filePath, error: String(err?.message || err) });
      }
    }
    const sortedFolders = [...ownedFolders].sort((a, b) => b.length - a.length);
    for (const folderPath of sortedFolders) {
      const folder = app.vault.getAbstractFileByPath(folderPath);
      if (!folder) {
        ownedFolders.delete(folderPath);
        continue;
      }
      if (Array.isArray(folder.children) && folder.children.length > 0) continue;
      try {
        await app.vault.delete(folder, true);
        ownedFolders.delete(folderPath);
      } catch (err) {
        failed.push({ path: folderPath, error: String(err?.message || err) });
      }
    }
    const remainingPaths = [...ownedFiles].filter(p => Boolean(app.vault.getAbstractFileByPath(p)));
    return {
      attempted: attempted.length,
      deleted: deleted.length,
      failed,
      remainingPaths,
      remaining: remainingPaths.length
    };
  };

  return {
    preExistingFiles,
    ownedFiles,
    ownedFolders,
    ensureOwnedFolder,
    createFile,
    createBinary,
    trackGeneratedFile,
    trackGeneratedFilesSinceStart,
    renameOwned,
    deleteOwned,
    cleanup
  };
}

/**
 * Generates an inline JS function definition string `createOwnedFixtureTracker(app)`
 * for Obsidian `eval` scripts so live tests NEVER delete files by prefix scan.
 */
function buildOwnedFixtureTrackerCode() {
  return `const createOwnedFixtureTracker = (app) => {
    const preExistingFiles = new Set((app.vault.getFiles ? app.vault.getFiles() : app.vault.getMarkdownFiles()).map(f => f.path));
    const ownedFiles = new Set();
    const ownedFolders = new Set();
    const ensureOwnedFolder = async (folderPath) => {
      const parts = String(folderPath || "").split("/").filter(Boolean);
      let cur = "";
      for (const part of parts) {
        cur = cur ? cur + "/" + part : part;
        if (!app.vault.getAbstractFileByPath(cur)) {
          await app.vault.createFolder(cur);
          ownedFolders.add(cur);
        }
      }
    };
    const createFile = async (filePath, content) => {
      if (preExistingFiles.has(filePath) || app.vault.getAbstractFileByPath(filePath)) {
        throw new Error("Refusing to overwrite pre-existing path: " + filePath);
      }
      const parent = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
      if (parent) await ensureOwnedFolder(parent);
      ownedFiles.add(filePath);
      return app.vault.create(filePath, content);
    };
    const createBinary = async (filePath, buffer) => {
      if (preExistingFiles.has(filePath) || app.vault.getAbstractFileByPath(filePath)) {
        throw new Error("Refusing to overwrite pre-existing binary path: " + filePath);
      }
      const parent = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
      if (parent) await ensureOwnedFolder(parent);
      ownedFiles.add(filePath);
      return app.vault.createBinary(filePath, buffer);
    };
    const trackGeneratedFilesSinceStart = (filterFn) => {
      const all = app.vault.getFiles ? app.vault.getFiles() : app.vault.getMarkdownFiles();
      for (const f of all) {
        if (preExistingFiles.has(f.path)) continue;
        if (filterFn && !filterFn(f)) continue;
        ownedFiles.add(f.path);
      }
    };
    const renameOwned = async (oldPath, newPath) => {
      if (!ownedFiles.has(oldPath)) throw new Error("Refusing to rename unowned path: " + oldPath);
      if (preExistingFiles.has(newPath) || app.vault.getAbstractFileByPath(newPath)) {
        throw new Error("Refusing to rename onto existing path: " + newPath);
      }
      const file = app.vault.getAbstractFileByPath(oldPath);
      if (!file) throw new Error("Missing owned fixture: " + oldPath);
      ownedFiles.add(newPath);
      await app.fileManager.renameFile(file, newPath);
      ownedFiles.delete(oldPath);
      return file;
    };
    const deleteOwned = async (filePath) => {
      if (!ownedFiles.has(filePath)) throw new Error("Refusing to delete unowned path: " + filePath);
      const file = app.vault.getAbstractFileByPath(filePath);
      if (file) await app.vault.delete(file, true);
      ownedFiles.delete(filePath);
    };
    const cleanup = async () => {
      const attempted = [];
      const deleted = [];
      const failed = [];
      for (const filePath of [...ownedFiles]) {
        if (preExistingFiles.has(filePath)) continue;
        attempted.push(filePath);
        const file = app.vault.getAbstractFileByPath(filePath);
        if (!file) { ownedFiles.delete(filePath); continue; }
        try {
          await app.vault.delete(file, true);
          deleted.push(filePath);
          ownedFiles.delete(filePath);
        } catch (err) {
          failed.push({ path: filePath, error: String(err?.message || err) });
        }
      }
      const sortedFolders = [...ownedFolders].sort((a, b) => b.length - a.length);
      for (const folderPath of sortedFolders) {
        const folder = app.vault.getAbstractFileByPath(folderPath);
        if (!folder) { ownedFolders.delete(folderPath); continue; }
        if (Array.isArray(folder.children) && folder.children.length > 0) continue;
        try {
          await app.vault.delete(folder, true);
          ownedFolders.delete(folderPath);
        } catch (err) {
          failed.push({ path: folderPath, error: String(err?.message || err) });
        }
      }
      const remainingPaths = [...ownedFiles].filter(p => Boolean(app.vault.getAbstractFileByPath(p)));
      return { attempted: attempted.length, deleted: deleted.length, failed, remainingPaths, remaining: remainingPaths.length };
    };
    return { preExistingFiles, ownedFiles, ownedFolders, ensureOwnedFolder, createFile, createBinary, trackGeneratedFilesSinceStart, renameOwned, deleteOwned, cleanup };
  };`;
}

module.exports = {
  REPO_ROOT,
  DISPOSABLE_MARKER,
  parseCliArgs,
  resolveVaultName,
  canonicalPath,
  listObsidianVaults,
  isDisposableVault,
  resolveObsidianVault,
  evalInObsidian,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged,
  createOwnedFixtureTracker,
  buildOwnedFixtureTrackerCode
};

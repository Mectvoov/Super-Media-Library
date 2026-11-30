/**
 * Safe Obsidian CLI live-test harness with fixture prefix enforcement and
 * pre/post personal-file integrity verification.
 * Never hardcodes machine paths or personal media names.
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const crypto = require("node:crypto");
const fs = require("node:fs");

const REPO_ROOT = path.resolve(__dirname, "../..");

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
    throw new Error(
      "Missing target Obsidian vault name. Pass --vault \"<VaultName>\" or set SML_TEST_VAULT."
    );
  }
  return name;
}

function evalInObsidian(vaultName, jsCode, timeoutMs = 120000) {
  const out = execFileSync("obsidian", [`vault=${vaultName}`, "eval", `code=${jsCode}`], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 25 * 1024 * 1024
  });
  const idx = out.lastIndexOf("=> ");
  if (idx === -1) throw new Error(`Unexpected obsidian eval output:\n${out}`);
  const payload = out.slice(idx + 3).trim();
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

/**
 * Snapshot all non-fixture markdown files & .obsidian/appearance.json inside a vault directory
 * so live tests can assert zero accidental modification to personal media records or settings.
 */
function snapshotProtectedFiles(vaultDir = REPO_ROOT, fixturePrefix = "SML-TEST-") {
  const map = new Map();
  const hashFile = (absPath) => {
    const buf = fs.readFileSync(absPath);
    return crypto.createHash("sha256").update(buf).digest("hex");
  };
  const appearance = path.join(vaultDir, ".obsidian/appearance.json");
  if (fs.existsSync(appearance)) map.set(".obsidian/appearance.json", hashFile(appearance));

  const walk = (relDir) => {
    const absDir = path.join(vaultDir, relDir);
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const rel = path.join(relDir, entry.name);
      if (rel.includes(fixturePrefix) || rel.includes("SML-BENCH") || rel.includes("SML-AUDIT")) continue;
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith(".md")) map.set(rel, hashFile(path.join(vaultDir, rel)));
    }
  };
  walk("媒体库/作品");
  walk("媒体库/记录");
  walk("媒体库/合集");
  return map;
}

function assertProtectedFilesUnchanged(beforeMap, vaultDir = REPO_ROOT, fixturePrefix = "SML-TEST-") {
  const afterMap = snapshotProtectedFiles(vaultDir, fixturePrefix);
  const diffs = [];
  for (const [rel, hash] of beforeMap.entries()) {
    if (!afterMap.has(rel)) diffs.push(`DELETED: ${rel}`);
    else if (afterMap.get(rel) !== hash) diffs.push(`MODIFIED: ${rel}`);
  }
  for (const rel of afterMap.keys()) {
    if (!beforeMap.has(rel)) diffs.push(`UNEXPECTED_NEW: ${rel}`);
  }
  if (diffs.length) {
    throw new Error(`Personal data protection check failed:\n${diffs.join("\n")}`);
  }
}

module.exports = {
  REPO_ROOT,
  parseCliArgs,
  resolveVaultName,
  evalInObsidian,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged
};

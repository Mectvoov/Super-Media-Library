#!/usr/bin/env node
/**
 * Materializes an isolated disposable Obsidian test vault inside os.tmpdir()
 * (or a specified target directory) containing ONLY first-party application
 * views, templates, config, navigation, homepage, and CSS snippet — ZERO
 * personal works, records, credentials, workspace state, or appearance settings.
 *
 * Writes a `.sml-disposable-vault.json` marker so the live-test harness can
 * verify disposable isolation before executing destructive, concurrency, or
 * stress tests.
 *
 * Usage:
 *   node tests/fixtures/disposable-vault.js [--with-plugins] [--dir <path>]
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "../..");
const DISPOSABLE_MARKER = ".sml-disposable-vault.json";
const ALLOWED_PLUGINS = [
  "dataview",
  "obsidian-meta-bind-plugin",
  "quickadd"
];
const ALLOWED_OBSIDIAN_CONFIG = [
  ".obsidian/app.json",
  ".obsidian/core-plugins.json"
];

function copyTree(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}

function syncAppFilesIntoVault(dir, { withPlugins = false } = {}) {
  const includeFiles = [
    "媒体库/首页.md",
    ".obsidian/snippets/media-library.css"
  ];
  const includeDirs = [
    "媒体库/视图",
    "媒体库/导航",
    "媒体库/模板",
    "媒体库/配置"
  ];

  for (const rel of includeFiles) {
    const src = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  for (const rel of includeDirs) {
    copyTree(path.join(REPO_ROOT, rel), path.join(dir, rel));
  }

  if (withPlugins) {
    for (const rel of ALLOWED_OBSIDIAN_CONFIG) {
      const src = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
    const enabledPlugins = [];
    for (const pluginId of ALLOWED_PLUGINS) {
      const src = path.join(REPO_ROOT, ".obsidian/plugins", pluginId);
      if (!fs.existsSync(src)) continue;
      copyTree(src, path.join(dir, ".obsidian/plugins", pluginId));
      enabledPlugins.push(pluginId);
    }
    const communityPluginsDst = path.join(dir, ".obsidian/community-plugins.json");
    fs.mkdirSync(path.dirname(communityPluginsDst), { recursive: true });
    fs.writeFileSync(communityPluginsDst, JSON.stringify(enabledPlugins, null, 2));
  }

  // Empty data directories — zero personal notes or records
  for (const emptyDir of [
    "媒体库/作品",
    "媒体库/作品/封面",
    "媒体库/作品/横幅",
    "媒体库/合集",
    "媒体库/记录",
    "媒体库/图库"
  ]) {
    fs.mkdirSync(path.join(dir, emptyDir), { recursive: true });
  }
}

function createDisposableVault(options = {}) {
  const opts = typeof options === "string" ? { prefix: options } : (options || {});
  const prefix = opts.prefix || "sml-disposable-vault-";
  const withPlugins = Boolean(opts.withPlugins);
  const dir = opts.targetDir
    ? path.resolve(opts.targetDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), prefix));

  if (opts.targetDir) {
    const realTarget = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
    const realRepo = fs.realpathSync(REPO_ROOT);
    if (realTarget === realRepo || realTarget.startsWith(realRepo + path.sep)) {
      throw new Error(`Refusing to materialize disposable vault inside source repository: ${dir}`);
    }
    fs.mkdirSync(dir, { recursive: true });
  }

  syncAppFilesIntoVault(dir, { withPlugins });

  const markerPath = path.join(dir, DISPOSABLE_MARKER);
  fs.writeFileSync(markerPath, JSON.stringify({
    disposable: true,
    createdAt: new Date().toISOString(),
    generator: "tests/fixtures/disposable-vault.js",
    withPlugins
  }, null, 2));

  return {
    dir,
    markerPath,
    syncFromRepo: () => syncAppFilesIntoVault(dir, { withPlugins }),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const withPlugins = argv.includes("--with-plugins");
  const dirIdx = argv.indexOf("--dir");
  const targetDir = dirIdx >= 0 ? argv[dirIdx + 1] : null;
  const vault = createDisposableVault({ withPlugins, targetDir });
  console.log(JSON.stringify({
    disposableVaultPath: vault.dir,
    marker: DISPOSABLE_MARKER,
    withPlugins
  }, null, 2));
}

module.exports = {
  DISPOSABLE_MARKER,
  createDisposableVault,
  syncAppFilesIntoVault
};

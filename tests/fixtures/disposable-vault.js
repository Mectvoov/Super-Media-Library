#!/usr/bin/env node
/**
 * Materializes an isolated disposable Obsidian test vault inside os.tmpdir()
 * containing ONLY first-party application views, templates, config, navigation,
 * homepage, and CSS snippet — ZERO personal works, records, credentials, or
 * appearance settings.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "../..");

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

function createDisposableVault(prefix = "sml-disposable-vault-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

if (require.main === module) {
  const vault = createDisposableVault();
  console.log(JSON.stringify({ disposableVaultPath: vault.dir }));
}

module.exports = { createDisposableVault };

#!/usr/bin/env node
/**
 * Recovered & sanitized Douban anime import session cleanup test
 * (from scratch/test-anime-douban.js and scratch/test-keyboard-theme-details.js).
 *
 * Offline by default: verifies Douban config check, session cancel cleanup,
 * and rejected-handle cleanup without requiring network access to www.douban.com.
 * Usage: node tests/live/douban-import.live.js --vault "<VaultName>"
 */
const assert = require("node:assert/strict");
const {
  parseCliArgs,
  resolveVaultName,
  resolveObsidianVault,
  evalInObsidian,
  snapshotProtectedFiles,
  assertProtectedFilesUnchanged
} = require("../fixtures/obsidian-harness.js");

const args = parseCliArgs();
const vaultName = resolveVaultName();
const vaultInfo = resolveObsidianVault(vaultName, {
  expectedPath: args["vault-path"] || null,
  requireDisposable: false
});
const beforeSnap = snapshotProtectedFiles(vaultInfo.path);

const js = `(async () => {
  const vault = app.vault, vaultName = vault.getName();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const doubanPlugin = app.plugins?.plugins?.["obsidian-douban-plugin"];
  const handler = doubanPlugin?.doubanExtractHandler;
  if (!doubanPlugin || !handler) {
    return JSON.stringify({ skipped: true, reason: "obsidian-douban-plugin not enabled" });
  }
  const scriptFile = vault.getAbstractFileByPath("媒体库/视图/主题/豆瓣分类导入.js");
  const modSrc = await vault.read(scriptFile);
  const origHandle = handler.handle;
  const origOpen = doubanPlugin.getDoubanTextForCreateNewNoteForType;
  const origExec = app.commands.executeCommandById;
  let capturedCtx = null;
  let rejectCalled = false;

  const mockHandle = function () {
    rejectCalled = true;
    return Promise.reject(new Error("Simulated offline Douban failure"));
  };
  handler.handle = mockHandle;
  doubanPlugin.getDoubanTextForCreateNewNoteForType = function (ctx) { capturedCtx = ctx; };
  app.commands.executeCommandById = function (cmdId) {
    if (cmdId.includes("obsidian-douban-plugin")) {
      doubanPlugin.getDoubanTextForCreateNewNoteForType({ mockCtx: true }, "movie");
      return true;
    }
    return origExec.call(this, cmdId);
  };

  try {
    const mod = { exports: {} };
    new Function("module", "exports", modSrc)(mod, mod.exports);
    await mod.exports.anime({ app, obsidian: window.__mediaLibraryObsidian });
    const session = window.__mediaLibraryDoubanImportSessions?.get(vaultName);
    const hadSession = Boolean(session);
    const hadNoEarlyListener = !session?.eventRef;
    await handler.handle({ id: "999999" }, capturedCtx).catch(() => {});
    await sleep(60);
    const clearedAfterFail = !window.__mediaLibraryDoubanImportSessions?.get(vaultName);
    const handleRestored = handler.handle === mockHandle;
    return JSON.stringify({
      pass: hadSession && hadNoEarlyListener && rejectCalled && clearedAfterFail && handleRestored,
      hadSession, hadNoEarlyListener, rejectCalled, clearedAfterFail, handleRestored
    });
  } finally {
    window.__mediaLibraryDoubanImportSessions?.get(vaultName)?.cancel?.();
    handler.handle = origHandle;
    doubanPlugin.getDoubanTextForCreateNewNoteForType = origOpen;
    app.commands.executeCommandById = origExec;
  }
})()`;

const out = evalInObsidian(vaultInfo.name, js, 60000);
assertProtectedFilesUnchanged(beforeSnap, vaultInfo.path);
console.log(JSON.stringify(out, null, 2));
if (!out.skipped) assert.equal(out.pass, true, "Douban offline session cleanup must pass");

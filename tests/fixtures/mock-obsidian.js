/**
 * Zero-dependency in-memory Obsidian mock for unit and integration tests.
 * Supports simulated frontmatter latency, metadataCache lag, fault injection,
 * concurrent external write hooks, folder trees, binary files, vault events,
 * and Meta Bind mountable lifecycle tracking without touching any real Vault files.
 */
const assert = require("node:assert/strict");

function deepClone(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") return value;
  return JSON.parse(JSON.stringify(value));
}

function createMockObsidian(options = {}) {
  const vaultName = options.vaultName || "disposable-test-vault";
  const files = new Map();       // path -> { path, name, basename, extension, parent, stat }
  const fmStore = new Map();     // path -> frontmatter object (persisted disk truth)
  const cacheStore = new Map();  // path -> frontmatter object (metadataCache view, can lag)
  const bodyStore = new Map();   // path -> markdown body string
  const binaryStore = new Map(); // path -> ArrayBuffer / Uint8Array
  const folders = new Set(["媒体库", "媒体库/作品", "媒体库/合集", "媒体库/记录", "媒体库/配置", "媒体库/图库"]);
  const listeners = { create: [], modify: [], delete: [], rename: [] };

  let cacheLagMs = options.cacheLagMs || 0;
  let processDelayMs = options.processDelayMs || 2;
  let createDelayMs = options.createDelayMs || 5;
  let freezeCache = Boolean(options.freezeCache);

  const trace = [];
  const hooks = {
    beforeCreate: null,         // async (path, body) => void (may throw)
    beforeProcess: null,        // async (file, fm) => void (may throw or inject concurrent edit)
    afterProcess: null          // async (file, fm) => void
  };

  // Realistic Meta Bind 1.5.1 mountable manager mock for D11 testing
  const activeMountables = new Map();
  let mountableSeq = 0;
  const createMetaBindMountable = (fieldType, declaration, filePath, ownerTag = "media-library") => {
    const uuid = `mb-${++mountableSeq}`;
    const unmountCbs = [];
    const mountable = {
      uuid,
      ownerTag,
      fieldType,
      declaration,
      filePath,
      mounted: false,
      targetEl: undefined,
      inputField: {
        unmounted: false,
        openModal() {},
        unmount() { this.unmounted = true; }
      },
      getUuid() { return uuid; },
      getFilePath() { return filePath; },
      isMounted() { return this.mounted; },
      getTargetEl() { return this.targetEl; },
      registerUnmountCb(cb) { unmountCbs.push(cb); },
      mount(el) {
        if (this.mounted || this.targetEl) return;
        this.mounted = true;
        this.targetEl = el;
        activeMountables.set(uuid, this);
      },
      unmount() {
        if (!this.mounted || !this.targetEl) return;
        this.mounted = false;
        activeMountables.delete(uuid);
        this.inputField?.unmount();
        for (const cb of [...unmountCbs]) cb();
        this.targetEl = undefined;
      }
    };
    return mountable;
  };

  const metaBindPlugin = {
    manifest: { version: "1.5.1" },
    mb: {
      mountableManager: {
        activeMountables,
        registerMountable(m) { activeMountables.set(m.getUuid(), m); },
        unregisterMountable(m) { activeMountables.delete(m.getUuid()); }
      }
    },
    api: {
      isInlineFieldDeclarationAndGetType(decl) {
        return String(decl || "").startsWith("INPUT[") ? "INPUT" : null;
      },
      createInlineFieldOfTypeFromString(fieldType, declaration, filePath) {
        return createMetaBindMountable(fieldType, declaration, filePath, "media-library");
      }
    }
  };

  const makeFileObj = (filePath) => {
    const parts = filePath.split("/");
    const fileName = parts.pop();
    const dotIdx = fileName.lastIndexOf(".");
    const extension = dotIdx >= 0 ? fileName.slice(dotIdx + 1) : "";
    const basename = dotIdx >= 0 ? fileName.slice(0, dotIdx) : fileName;
    const parentPath = parts.join("/");
    return {
      path: filePath,
      name: fileName,
      basename,
      extension,
      parent: { path: parentPath },
      stat: { ctime: Date.now(), mtime: Date.now(), size: 128 }
    };
  };

  const buildFolderObj = (folderPath) => {
    const parts = folderPath.split("/");
    const name = parts[parts.length - 1] || folderPath;
    const prefix = `${folderPath}/`;
    const children = [];
    for (const sub of folders) {
      if (!sub.startsWith(prefix)) continue;
      const rest = sub.slice(prefix.length);
      if (rest && !rest.includes("/")) children.push(buildFolderObj(sub));
    }
    for (const f of files.values()) {
      if (f.parent?.path === folderPath) children.push(f);
    }
    return { path: folderPath, name, children };
  };

  const ensureParentFolders = (filePath) => {
    const parts = filePath.split("/");
    parts.pop();
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      folders.add(cur);
    }
  };

  const parseSimpleYaml = (content) => {
    const m = String(content || "").match(/^---\n([\s\S]*?)\n---/);
    if (!m) return {};
    const out = {};
    let currentKey = null;
    for (const rawLine of m[1].split("\n")) {
      const listMatch = rawLine.match(/^\s+-\s+(.*)$/);
      if (listMatch && currentKey) {
        if (!Array.isArray(out[currentKey])) out[currentKey] = [];
        out[currentKey].push(parseScalar(listMatch[1].trim()));
        continue;
      }
      const kv = rawLine.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
      if (!kv) continue;
      const [, key, rawVal] = kv;
      currentKey = key;
      const trimmed = rawVal.trim();
      if (trimmed === "") out[key] = null;
      else if (trimmed === "[]") out[key] = [];
      else out[key] = parseScalar(trimmed);
    }
    return out;
  };

  const parseScalar = (s) => {
    if (s === "true") return true;
    if (s === "false") return false;
    if (s === "null") return null;
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      try { return JSON.parse(s); } catch { return s.slice(1, -1); }
    }
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  };

  const syncCacheFor = (filePath) => {
    if (freezeCache) return;
    const snapshot = deepClone(fmStore.get(filePath) || {});
    if (cacheLagMs > 0) {
      setTimeout(() => {
        if (fmStore.has(filePath)) cacheStore.set(filePath, deepClone(fmStore.get(filePath)));
      }, cacheLagMs);
    } else {
      cacheStore.set(filePath, snapshot);
    }
  };

  const seedFile = (filePath, frontmatter = {}, body = "") => {
    ensureParentFolders(filePath);
    const f = makeFileObj(filePath);
    files.set(filePath, f);
    fmStore.set(filePath, deepClone(frontmatter));
    cacheStore.set(filePath, deepClone(frontmatter));
    bodyStore.set(filePath, body);
    return f;
  };

  const seedBinary = (filePath, bytes = new Uint8Array([137, 80, 78, 71])) => {
    ensureParentFolders(filePath);
    const f = makeFileObj(filePath);
    files.set(filePath, f);
    binaryStore.set(filePath, bytes);
    return f;
  };

  const flushCache = () => {
    for (const [p, fm] of fmStore.entries()) {
      cacheStore.set(p, deepClone(fm));
    }
  };

  const vault = {
    getName: () => vaultName,
    adapter: {
      basePath: "/virtual/disposable-test-vault",
      getResourcePath: (p) => `app://local/${p}`
    },
    getAbstractFileByPath: (p) => files.get(p) || (folders.has(p) ? buildFolderObj(p) : null),
    getFileByPath: (p) => files.get(p) || null,
    getMarkdownFiles: () => [...files.values()].filter(f => f.extension === "md"),
    getFiles: () => [...files.values()],
    createFolder: async (p) => {
      let cur = "";
      for (const part of String(p || "").split("/").filter(Boolean)) {
        cur = cur ? `${cur}/${part}` : part;
        folders.add(cur);
      }
    },
    read: async (f) => bodyStore.get(f.path) || "",
    readBinary: async (f) => binaryStore.get(f.path) || new Uint8Array([137, 80, 78, 71]),
    createBinary: async (p, data) => {
      ensureParentFolders(p);
      const f = makeFileObj(p);
      files.set(p, f);
      binaryStore.set(p, data);
      trace.push({ op: "createBinary", path: p });
      for (const cb of [...listeners.create]) cb(f);
      return f;
    },
    modifyBinary: async (f, data) => {
      binaryStore.set(f.path, data);
      f.stat.mtime = Date.now();
      trace.push({ op: "modifyBinary", path: f.path });
      for (const cb of [...listeners.modify]) cb(f);
    },
    modify: async (f, text) => {
      bodyStore.set(f.path, text);
      f.stat.mtime = Date.now();
      trace.push({ op: "modify", path: f.path });
      for (const cb of [...listeners.modify]) cb(f);
    },
    create: async (p, content = "") => {
      trace.push({ op: "create-req", path: p });
      if (hooks.beforeCreate) await hooks.beforeCreate(p, content);
      if (createDelayMs > 0) await new Promise(r => setTimeout(r, createDelayMs));
      if (files.has(p)) {
        trace.push({ op: "create-exists-err", path: p });
        throw new Error("File already exists.");
      }
      ensureParentFolders(p);
      const f = makeFileObj(p);
      const parsedFm = parseSimpleYaml(content);
      files.set(p, f);
      fmStore.set(p, parsedFm);
      bodyStore.set(p, content);
      if (!freezeCache && cacheLagMs === 0) cacheStore.set(p, deepClone(parsedFm));
      else if (!freezeCache && cacheLagMs > 0) syncCacheFor(p);
      trace.push({ op: "create-ok", path: p });
      for (const cb of [...listeners.create]) cb(f);
      return f;
    },
    trash: async (f) => {
      files.delete(f.path);
      fmStore.delete(f.path);
      cacheStore.delete(f.path);
      bodyStore.delete(f.path);
      binaryStore.delete(f.path);
      trace.push({ op: "trash", path: f.path });
      for (const cb of [...listeners.delete]) cb(f);
    },
    delete: async (f) => {
      if (folders.has(f.path)) {
        folders.delete(f.path);
        trace.push({ op: "delete-folder", path: f.path });
        for (const cb of [...listeners.delete]) cb(f);
        return;
      }
      files.delete(f.path);
      fmStore.delete(f.path);
      cacheStore.delete(f.path);
      bodyStore.delete(f.path);
      binaryStore.delete(f.path);
      trace.push({ op: "delete", path: f.path });
      for (const cb of [...listeners.delete]) cb(f);
    },
    on: (evt, cb) => {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(cb);
      return { evt, cb };
    },
    offref: (ref) => {
      if (!ref || !listeners[ref.evt]) return;
      listeners[ref.evt] = listeners[ref.evt].filter(fn => fn !== ref.cb);
    },
    trigger: (evt, ...args) => {
      for (const cb of [...(listeners[evt] || [])]) cb(...args);
    },
    getResourcePath: (f) => `app://local/${f.path}`
  };

  const metadataCache = {
    getFileCache: (f) => {
      if (!f || !cacheStore.has(f.path)) return null;
      return { frontmatter: deepClone(cacheStore.get(f.path)) };
    },
    getFirstLinkpathDest: (linkpath, _sourcePath) => {
      const clean = String(linkpath || "").replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0];
      if (!clean) return null;
      const withExt = clean.endsWith(".md") ? clean : `${clean}.md`;
      if (files.has(withExt)) return files.get(withExt);
      if (files.has(clean)) return files.get(clean);
      const matches = [...files.values()].filter(f => f.basename === clean || f.name === clean || f.path.endsWith(`/${withExt}`));
      return matches.length === 1 ? matches[0] : (matches[0] || null);
    }
  };

  const fileManager = {
    processFrontMatter: async (f, updater) => {
      if (!f || !fmStore.has(f.path)) throw new Error(`File not found: ${f?.path}`);
      if (hooks.beforeProcess) await hooks.beforeProcess(f, fmStore.get(f.path));
      if (processDelayMs > 0) await new Promise(r => setTimeout(r, processDelayMs));
      const working = deepClone(fmStore.get(f.path));
      const before = deepClone(working);
      updater(working);
      fmStore.set(f.path, working);
      f.stat.mtime = Date.now();
      trace.push({ op: "processFrontMatter", path: f.path, before, after: deepClone(working) });
      syncCacheFor(f.path);
      if (hooks.afterProcess) await hooks.afterProcess(f, working);
    },
    renameFile: async (f, newPath) => {
      if (files.has(newPath)) throw new Error(`Destination exists: ${newPath}`);
      const oldPath = f.path;
      ensureParentFolders(newPath);
      const fm = fmStore.get(oldPath);
      const cache = cacheStore.get(oldPath);
      const body = bodyStore.get(oldPath);
      const bin = binaryStore.get(oldPath);
      files.delete(oldPath); fmStore.delete(oldPath); cacheStore.delete(oldPath); bodyStore.delete(oldPath); binaryStore.delete(oldPath);
      const updated = makeFileObj(newPath);
      Object.assign(f, updated);
      files.set(newPath, f);
      if (fm !== undefined) fmStore.set(newPath, fm);
      if (cache !== undefined) cacheStore.set(newPath, cache);
      if (body !== undefined) bodyStore.set(newPath, body);
      if (bin !== undefined) binaryStore.set(newPath, bin);
      trace.push({ op: "rename", from: oldPath, to: newPath });
      for (const cb of [...listeners.rename]) cb(f, oldPath);
    },
    trashFile: async (f) => vault.trash(f)
  };

  const workspace = {
    trigger: (evt, ...args) => { trace.push({ op: "workspace.trigger", evt, args }); },
    openLinkText: async (target) => { trace.push({ op: "workspace.openLinkText", target }); }
  };

  const plugins = {
    plugins: {
      "obsidian-meta-bind-plugin": metaBindPlugin
    },
    getPlugin: (id) => (id === "obsidian-meta-bind-plugin" ? metaBindPlugin : null)
  };

  const app = { vault, metadataCache, fileManager, workspace, plugins };

  return {
    app,
    files,
    fmStore,
    cacheStore,
    bodyStore,
    binaryStore,
    folders,
    trace,
    hooks,
    metaBindPlugin,
    activeMountables,
    seedExternalMountable: (filePath = "external/note.md") => {
      const m = createMetaBindMountable("INPUT", "INPUT[text:external]", filePath, "unrelated-plugin");
      m.mount({ external: true });
      return m;
    },
    seedFile,
    seedBinary,
    flushCache,
    getFrontmatter: (p) => deepClone(fmStore.get(p)),
    setFrontmatterDirect: (p, patch) => {
      const cur = fmStore.get(p);
      assert.ok(cur, `Cannot patch missing file ${p}`);
      Object.assign(cur, deepClone(patch));
      syncCacheFor(p);
    },
    setFreezeCache: (val) => { freezeCache = Boolean(val); },
    setCacheLagMs: (ms) => { cacheLagMs = ms; },
    setProcessDelayMs: (ms) => { processDelayMs = ms; },
    setCreateDelayMs: (ms) => { createDelayMs = ms; },
    listenerCount: (evt) => (listeners[evt] || []).length
  };
}

module.exports = { createMockObsidian, deepClone };

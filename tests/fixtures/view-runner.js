/**
 * Lightweight DOM, Dataview component, and lifecycle telemetry runner for
 * executing real first-party view scripts in Node integration tests
 * (zero external dependencies like jsdom required).
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const REPO_ROOT = path.resolve(__dirname, "../..");

function createMiniElement(tagName, ownerDoc) {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  let ownText = "";
  const el = {
    tagName: String(tagName || "DIV").toUpperCase(),
    ownerDocument: ownerDoc,
    parentNode: null,
    children,
    style: {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; }
    },
    dataset: {},
    disabled: false,
    hidden: false,
    checked: false,
    value: "",
    scrollTop: 0,
    get textContent() {
      return children.length ? ownText + children.map(c => c.textContent).join("") : ownText;
    },
    set textContent(v) {
      ownText = String(v ?? "");
      if (children.length) {
        for (const c of children) c.parentNode = null;
        children.length = 0;
      }
    },
    options: [],
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === ownerDoc.body) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    get firstChild() { return children[0] || null; },
    get previousElementSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx > 0 ? this.parentNode.children[idx - 1] : null;
    },
    classList: {
      add(...cs) { cs.forEach(c => String(c).split(/\s+/).filter(Boolean).forEach(x => classes.add(x))); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, force) {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
      contains(c) { return classes.has(c); }
    },
    addClass(...cs) { this.classList.add(...cs); },
    removeClass(...cs) { this.classList.remove(...cs); },
    toggleClass(c, f) { this.classList.toggle(c, f); },
    setText(t) { this.textContent = String(t ?? ""); },
    setAttr(k, v) {
      if (v === null || v === undefined) attrs.delete(k);
      else attrs.set(k, String(v));
      if (k === "value") this.value = String(v);
      if (k === "disabled") this.disabled = true;
    },
    setAttribute(k, v) { this.setAttr(k, v); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    empty() {
      for (const c of children) c.parentNode = null;
      children.length = 0;
    },
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      children.push(child);
      if (this.tagName === "SELECT" && child.tagName === "OPTION") this.options.push(child);
      return child;
    },
    append(...nodes) { nodes.forEach(n => this.appendChild(n)); },
    prepend(child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      children.unshift(child);
    },
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      const idx = children.indexOf(ref);
      if (idx < 0) return this.appendChild(child);
      if (child.parentNode) {
        const old = child.parentNode.children.indexOf(child);
        if (old >= 0) child.parentNode.children.splice(old, 1);
      }
      child.parentNode = this;
      children.splice(idx, 0, child);
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
    createEl(tag, opts = {}) {
      const child = createMiniElement(tag, ownerDoc);
      if (typeof opts === "string") child.addClass(opts);
      else {
        if (opts.cls) child.addClass(opts.cls);
        if (opts.text !== undefined) child.setText(opts.text);
        if (opts.href) child.setAttr("href", opts.href);
        if (opts.attr) {
          for (const [k, v] of Object.entries(opts.attr)) child.setAttr(k, v);
        }
      }
      this.appendChild(child);
      return child;
    },
    createDiv(opts) { return this.createEl("div", opts); },
    createSpan(opts) { return this.createEl("span", opts); },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter(entry => entry.fn !== fn));
    },
    _listenerCount(type) {
      if (type) return (listeners.get(type) || []).length;
      let total = 0;
      for (const arr of listeners.values()) total += arr.length;
      return total;
    },
    dispatchEvent(event) {
      const ev = event || { type: "" };
      if (!ev.target) ev.target = this;
      if (!ev.preventDefault) ev.preventDefault = () => {};
      if (!ev.stopPropagation) ev.stopPropagation = () => {};
      const list = [...(listeners.get(ev.type) || [])];
      for (const entry of list) {
        if (entry.once) this.removeEventListener(ev.type, entry.fn);
        entry.fn(ev);
      }
      return true;
    },
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: "click", target: this, preventDefault() {}, stopPropagation() {} });
    },
    focus() { ownerDoc.activeElement = this; },
    blur() { this.dispatchEvent({ type: "blur", target: this }); },
    scrollTo(opts) { if (opts && typeof opts.top === "number") this.scrollTop = opts.top; },
    scrollIntoView() {},
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 40, right: 200, bottom: 40 }; },
    getClientRects() { return [this.getBoundingClientRect()]; },
    matches(selector) {
      return selector.split(",").some(raw => matchSingleSelector(this, raw.trim()));
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  };
  return el;
}

function matchSingleSelector(el, sel) {
  if (!sel) return false;
  const parts = sel.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (!matchSimple(el, last)) return false;
    let cur = el.parentNode;
    let idx = parts.length - 2;
    while (cur && idx >= 0) {
      if (matchSimple(cur, parts[idx])) idx--;
      cur = cur.parentNode;
    }
    return idx < 0;
  }
  return matchSimple(el, sel);
}

function matchSimple(el, simple) {
  let rest = simple;
  const notMatches = [...rest.matchAll(/:not\(([^)]+)\)/g)];
  for (const m of notMatches) {
    if (matchSimple(el, m[1])) return false;
    rest = rest.replace(m[0], "");
  }
  const attrMatches = [...rest.matchAll(/\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]/g)];
  for (const m of attrMatches) {
    const actual = el.getAttribute(m[1]);
    if (m[2] !== undefined) {
      if (actual !== m[2]) return false;
    } else if (actual === null) return false;
    rest = rest.replace(m[0], "");
  }
  const segs = rest.split(".");
  const tag = segs[0];
  if (tag && tag !== "*" && el.tagName !== tag.toUpperCase()) return false;
  for (let i = 1; i < segs.length; i++) {
    if (segs[i] && !el.classList.contains(segs[i])) return false;
  }
  return true;
}

function createMiniDocument(defaultView = null) {
  const docListeners = new Map();
  const doc = {
    defaultView,
    activeElement: null,
    createElement(tag) { return createMiniElement(tag, doc); },
    addEventListener(type, fn, opts) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, once: Boolean(opts?.once) });
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(type, docListeners.get(type).filter(entry => entry.fn !== fn));
    },
    _listenerCount(type) {
      if (type) return (docListeners.get(type) || []).length;
      let total = 0;
      for (const arr of docListeners.values()) total += arr.length;
      return total;
    },
    dispatchEvent(ev) {
      for (const entry of [...(docListeners.get(ev.type) || [])]) {
        if (entry.once) doc.removeEventListener(ev.type, entry.fn);
        entry.fn(ev);
      }
    },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
    querySelector(sel) { return doc.body.querySelector(sel); }
  };
  doc.body = createMiniElement("body", doc);
  return doc;
}

function createDvComponent() {
  const callbacks = [];
  const children = [];
  let unloaded = false;
  return {
    register(fn) {
      if (typeof fn !== "function") return;
      if (unloaded) { fn(); return; }
      callbacks.push(fn);
    },
    addChild(child) {
      children.push(child);
      if (typeof child?.load === "function") child.load();
      return child;
    },
    unload() {
      if (unloaded) return;
      unloaded = true;
      for (const child of children.splice(0)) {
        try { child?.unload?.(); } catch {}
      }
      for (const fn of callbacks.splice(0)) {
        try { fn(); } catch {}
      }
    },
    _registeredCount: () => callbacks.length,
    _isUnloaded: () => unloaded
  };
}

function buildDvPage(env, filePath) {
  const f = env.files.get(filePath);
  const fm = env.getFrontmatter(filePath);
  if (!f || !fm) return null;
  return {
    ...fm,
    file: {
      path: f.path,
      name: f.basename,
      mtime: f.stat.mtime
    }
  };
}

function makeDvPagesResult(items) {
  let arr = [...items];
  const api = {
    where(fn) { arr = arr.filter(fn); return api; },
    array() { return [...arr]; },
    get length() { return arr.length; }
  };
  return api;
}

/**
 * Mounts a real vault view script (or 媒体库/首页.md dataviewjs block) into a simulated note DOM.
 * Returns `{ host, container, dv, component, rerender, unmount }` where:
 * - `rerender()` simulates Dataview's real `DataviewJSRenderer.render()` (clears `container` and re-runs
 *   script on the SAME `dv.component` without calling `unload()`).
 * - `unmount()` simulates closing the leaf (`component.unload()` + detaching `host` from `document.body`).
 */
async function mountRealView({ env, domain, sharedWindow, currentPath, viewRelPath, noteHost, input, targetDocument }) {
  const doc = targetDocument || sharedWindow.document;
  const viewWin = doc.defaultView || sharedWindow;
  const host = noteHost || doc.body.createDiv({ cls: "media-library-note" });
  const container = host.createDiv({ cls: "dataview-container" });
  const component = createDvComponent();

  const dv = {
    container,
    currentFilePath: currentPath,
    component,
    current: () => buildDvPage(env, dv.currentFilePath),
    page: (target) => {
      const f = env.app.metadataCache.getFirstLinkpathDest(target, dv.currentFilePath);
      return f ? buildDvPage(env, f.path) : null;
    },
    pages: (query) => {
      const folderMatch = String(query || "").match(/^"([^"]+)"$/);
      const prefix = folderMatch ? `${folderMatch[1]}/` : "";
      const list = env.app.vault.getMarkdownFiles()
        .filter(f => !prefix || f.path.startsWith(prefix))
        .map(f => buildDvPage(env, f.path))
        .filter(Boolean);
      return makeDvPagesResult(list);
    },
    view: async (subViewPath, subInput) => {
      const normalized = subViewPath.replace(/\.js$/, "");
      if (normalized === "媒体库/视图/主题" || normalized === "媒体库/视图/导航栏" || normalized === "媒体库/视图/入口动作" || normalized === "媒体库/视图/接口") {
        return;
      }
      if (normalized === "媒体库/视图/领域") {
        sharedWindow.__mediaLibraryDomain = domain;
        return;
      }
      if (normalized === "媒体库/视图/生命周期") {
        if (!sharedWindow.__mediaLibraryLifecycle) {
          const { createLifecycleRegistry } = require(path.join(REPO_ROOT, "媒体库/视图/生命周期/view.js"));
          sharedWindow.__mediaLibraryLifecycle = createLifecycleRegistry();
        }
        return;
      }
      if (normalized === "媒体库/视图/历史") {
        if (!sharedWindow.__mediaLibraryHistory) {
          const { createExperienceHistoryService } = require(path.join(REPO_ROOT, "媒体库/视图/历史/view.js"));
          sharedWindow.__mediaLibraryHistory = createExperienceHistoryService();
        }
        return;
      }
      if (normalized === "媒体库/视图/进度") {
        if (!sharedWindow.__mediaLibraryProgress) {
          const { createProgressCommandService } = require(path.join(REPO_ROOT, "媒体库/视图/进度/view.js"));
          sharedWindow.__mediaLibraryProgress = createProgressCommandService();
        }
        return;
      }
      if (normalized === "媒体库/视图/关系") {
        if (!sharedWindow.__mediaLibraryRelations) {
          const { createRelationshipService } = require(path.join(REPO_ROOT, "媒体库/视图/关系/view.js"));
          sharedWindow.__mediaLibraryRelations = createRelationshipService();
        }
        return;
      }
      if (normalized === "媒体库/视图/索引") {
        if (!sharedWindow.__mediaLibraryIndex) {
          const { createVaultIndexManager } = require(path.join(REPO_ROOT, "媒体库/视图/索引/view.js"));
          sharedWindow.__mediaLibraryIndex = createVaultIndexManager();
        }
        return;
      }
      if (normalized === "媒体库/视图/渲染") {
        if (!sharedWindow.__mediaLibraryRender) {
          const renderMod = require(path.join(REPO_ROOT, "媒体库/视图/渲染/view.js"));
          sharedWindow.__mediaLibraryRender = Object.freeze({
            version: renderMod.MEDIA_RENDER_VERSION,
            createListRenderer: renderMod.createListRenderer
          });
        }
        return;
      }
      const absJs = path.join(REPO_ROOT, `${normalized}/view.js`);
      if (!fs.existsSync(absJs)) return;
      const subCode = fs.readFileSync(absJs, "utf8");
      const subSandbox = createSandbox(env, sharedWindow, viewWin, doc, dv, subInput);
      const fn = vm.runInContext(`(async () => {\n${subCode}\n})`, subSandbox);
      await fn();
    }
  };

  let code;
  const abs = path.join(REPO_ROOT, viewRelPath);
  if (viewRelPath.endsWith(".md")) {
    const md = fs.readFileSync(abs, "utf8");
    const m = md.match(/```dataviewjs\n([\s\S]*?)\n```/);
    if (!m) throw new Error(`No dataviewjs block found in ${viewRelPath}`);
    code = m[1];
  } else {
    code = fs.readFileSync(abs, "utf8");
  }

  const execute = async () => {
    const sandbox = createSandbox(env, sharedWindow, viewWin, doc, dv, input);
    const runner = vm.runInContext(`(async () => {\n${code}\n})`, sandbox);
    await runner();
  };

  await execute();

  const rerender = async () => {
    container.empty();
    await execute();
  };

  const unmount = () => {
    component.unload();
    host.remove();
  };

  return { host, container, dv, component, rerender, unmount };
}

function createSandbox(env, sharedWindow, viewWin, doc, dv, input) {
  const notices = sharedWindow.__testNotices || (sharedWindow.__testNotices = []);
  class Notice {
    constructor(msg) { this.message = msg; notices.push(String(msg)); }
  }
  const sandbox = {
    window: sharedWindow,
    document: doc,
    app: env.app,
    dv,
    input,
    Notice,
    Event: class { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } },
    CustomEvent: class { constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; } },
    setIcon: (el, name) => el.setText(name),
    ResizeObserver: viewWin.ResizeObserver,
    MutationObserver: viewWin.MutationObserver,
    IntersectionObserver: viewWin.IntersectionObserver,
    requestAnimationFrame: viewWin.requestAnimationFrame,
    cancelAnimationFrame: viewWin.cancelAnimationFrame,
    setTimeout: viewWin.setTimeout,
    clearTimeout: viewWin.clearTimeout,
    setInterval: viewWin.setInterval,
    clearInterval: viewWin.clearInterval,
    console: { ...console, error: (...a) => { (sharedWindow.__testErrors ||= []).push(a.map(String).join(" ")); }, warn: () => {}, debug: () => {} },
    Map, Set, WeakMap, Array, Object, Number, String, Boolean, Math, Date, JSON, RegExp, Error, Promise
  };
  return vm.createContext(sandbox);
}

function createWindowRuntime(metrics) {
  const doc = createMiniDocument();
  const winListeners = new Map();
  const mediaQueries = new Map();

  const trackedSetTimeout = (fn, delay, ...args) => {
    const handle = setTimeout(() => {
      metrics.activeTimers.delete(handle);
      fn(...args);
    }, delay);
    metrics.activeTimers.add(handle);
    return handle;
  };
  const trackedClearTimeout = (handle) => {
    if (handle === null || handle === undefined) return;
    metrics.activeTimers.delete(handle);
    clearTimeout(handle);
  };
  const trackedSetInterval = (fn, delay, ...args) => {
    const handle = setInterval(() => fn(...args), delay);
    metrics.activeIntervals.add(handle);
    return handle;
  };
  const trackedClearInterval = (handle) => {
    if (handle === null || handle === undefined) return;
    metrics.activeIntervals.delete(handle);
    clearInterval(handle);
  };
  const trackedRAF = (fn) => trackedSetTimeout(() => fn(Date.now()), 0);
  const trackedCancelRAF = (handle) => trackedClearTimeout(handle);

  class TrackedObserver {
    constructor(kind, cb) {
      this._kind = kind;
      this._cb = cb;
      this._active = false;
      this._targets = new Set();
    }
    observe(target) {
      this._active = true;
      this._targets.add(target);
      metrics.activeObservers.add(this);
    }
    unobserve(target) {
      this._targets.delete(target);
      if (this._targets.size === 0) this.disconnect();
    }
    disconnect() {
      this._active = false;
      this._targets.clear();
      metrics.activeObservers.delete(this);
    }
    _trigger(records = []) {
      if (this._active) this._cb(records, this);
    }
  }

  class ResizeObserver extends TrackedObserver {
    constructor(cb) { super("ResizeObserver", cb); }
  }
  class MutationObserver extends TrackedObserver {
    constructor(cb) { super("MutationObserver", cb); }
  }
  class IntersectionObserver extends TrackedObserver {
    constructor(cb) { super("IntersectionObserver", cb); }
  }

  const win = {
    document: doc,
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); }
    },
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    requestAnimationFrame: trackedRAF,
    cancelAnimationFrame: trackedCancelRAF,
    ResizeObserver,
    MutationObserver,
    IntersectionObserver,
    prompt: () => null,
    addEventListener(type, fn, opts) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, once: Boolean(opts?.once) });
    },
    removeEventListener(type, fn) {
      if (!winListeners.has(type)) return;
      winListeners.set(type, winListeners.get(type).filter(entry => entry.fn !== fn));
    },
    _listenerCount(type) {
      if (type) return (winListeners.get(type) || []).length;
      let total = 0;
      for (const arr of winListeners.values()) total += arr.length;
      return total;
    },
    matchMedia(query) {
      if (!mediaQueries.has(query)) {
        const mqlListeners = new Set();
        mediaQueries.set(query, {
          media: query,
          matches: false,
          addEventListener(type, fn) {
            if (type === "change") {
              mqlListeners.add(fn);
              metrics.activeMediaQueryListeners.add(fn);
            }
          },
          removeEventListener(type, fn) {
            if (type === "change") {
              mqlListeners.delete(fn);
              metrics.activeMediaQueryListeners.delete(fn);
            }
          },
          _trigger(matches) {
            this.matches = matches;
            for (const fn of [...mqlListeners]) fn({ matches, media: query });
          },
          _listenerCount: () => mqlListeners.size
        });
      }
      return mediaQueries.get(query);
    },
    __metrics: metrics
  };
  doc.defaultView = win;
  return win;
}

function createSharedTestWindow(domain) {
  const metrics = {
    activeTimers: new Set(),
    activeIntervals: new Set(),
    activeObservers: new Set(),
    activeMediaQueryListeners: new Set()
  };
  const win = createWindowRuntime(metrics);
  Object.assign(win, {
    __mediaLibraryDomain: domain,
    __mediaLibraryCardArtwork: { mount(host, { label }) { host.createSpan({ text: label || "作品" }); } },
    __mediaLibraryTypeControllers: new Map([
      ["disposable-test-vault", {
        getTypes: () => [
          { id: "book", label: "图书", unit: "本", path: "媒体库/导航/图书", format: "book" },
          { id: "tv", label: "电视剧", unit: "部", path: "媒体库/导航/电视剧", format: "series" },
          { id: "movie", label: "电影", unit: "部", path: "媒体库/导航/电影", format: "movie" },
          { id: "anime", label: "动漫", unit: "部", path: "媒体库/导航/动漫", format: "series" },
          { id: "game", label: "游戏", unit: "款", path: "媒体库/导航/游戏", format: "game" },
          { id: "documentary", label: "纪录片", unit: "部", path: "媒体库/导航/纪录片", format: "movie", flexibleFormat: true }
        ],
        getType: id => ({ id, label: id, flexibleFormat: id === "documentary" }),
        getBrowsableTypes: () => [
          { id: "movie", label: "电影" },
          { id: "tv", label: "电视剧" }
        ],
        isEnabled: () => true,
        progressType: page => domain.formatFor(page)
      }]
    ]),
    __mediaLibraryObsidian: {
      Notice: class { constructor(m) { (win.__testNotices ||= []).push(String(m)); } },
      setIcon: (el, name) => el.setText(name)
    },
    __testNotices: [],
    __testErrors: []
  });
  return win;
}

function createSecondaryWindow(sharedWindow) {
  return createWindowRuntime(sharedWindow.__metrics);
}

function createDetailNoteHost(doc, initialStatus = "进行中") {
  const note = doc.body.createDiv({ cls: "media-library-note" });
  const callout = note.createDiv({ cls: "callout", attr: { "data-callout": "media-control" } });
  const content = callout.createDiv({ cls: "callout-content" });
  const select = content.createEl("select");
  for (const st of ["待体验", "进行中", "暂停", "已完成", "弃置"]) {
    const opt = select.createEl("option", { text: st, attr: { value: st } });
    opt.value = st;
  }
  select.value = initialStatus;
  content.createSpan({ cls: "media-rating-control" });
  content.createSpan({ cls: "media-progress-control" });
  return { note, callout, content, select };
}

module.exports = {
  REPO_ROOT,
  createMiniDocument,
  createDvComponent,
  createSharedTestWindow,
  createSecondaryWindow,
  createDetailNoteHost,
  mountRealView
};

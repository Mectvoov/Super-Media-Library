/**
 * Lightweight DOM & Dataview runner for executing real first-party view scripts
 * in Node integration tests (zero external dependencies like jsdom required).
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
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter(f => f !== fn));
    },
    dispatchEvent(event) {
      const ev = event || { type: "" };
      if (!ev.target) ev.target = this;
      if (!ev.preventDefault) ev.preventDefault = () => {};
      if (!ev.stopPropagation) ev.stopPropagation = () => {};
      const list = [...(listeners.get(ev.type) || [])];
      for (const fn of list) fn(ev);
      return true;
    },
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: "click", target: this, preventDefault() {}, stopPropagation() {} });
    },
    focus() { ownerDoc.activeElement = this; },
    blur() { this.dispatchEvent({ type: "blur", target: this }); },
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
  // Support descendant combinator "A B"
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
  // Handle :not(.cls)
  let rest = simple;
  const notMatches = [...rest.matchAll(/:not\(([^)]+)\)/g)];
  for (const m of notMatches) {
    if (matchSimple(el, m[1])) return false;
    rest = rest.replace(m[0], "");
  }
  // Attribute selectors [k="v"] or [k]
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

function createMiniDocument() {
  const docListeners = new Map();
  const doc = {
    activeElement: null,
    createElement(tag) { return createMiniElement(tag, doc); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(type, docListeners.get(type).filter(f => f !== fn));
    },
    dispatchEvent(ev) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
    querySelector(sel) { return doc.body.querySelector(sel); }
  };
  doc.body = createMiniElement("body", doc);
  return doc;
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
 */
async function mountRealView({ env, domain, sharedWindow, currentPath, viewRelPath, noteHost, input }) {
  const doc = sharedWindow.document;
  const host = noteHost || doc.body.createDiv({ cls: "media-library-note" });
  const container = host.createDiv({ cls: "dataview-container" });

  const dv = {
    container,
    currentFilePath: currentPath,
    component: { register() {} },
    current: () => buildDvPage(env, currentPath),
    page: (target) => {
      const f = env.app.metadataCache.getFirstLinkpathDest(target, currentPath);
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
      const absJs = path.join(REPO_ROOT, `${normalized}/view.js`);
      if (!fs.existsSync(absJs)) return;
      const subCode = fs.readFileSync(absJs, "utf8");
      const subSandbox = createSandbox(env, sharedWindow, dv, subInput);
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

  const sandbox = createSandbox(env, sharedWindow, dv, input);
  const runner = vm.runInContext(`(async () => {\n${code}\n})`, sandbox);
  await runner();
  return { host, container, dv };
}

function createSandbox(env, sharedWindow, dv, input) {
  const notices = sharedWindow.__testNotices || (sharedWindow.__testNotices = []);
  class Notice {
    constructor(msg) { this.message = msg; notices.push(String(msg)); }
  }
  const sandbox = {
    window: sharedWindow,
    document: sharedWindow.document,
    app: env.app,
    dv,
    input,
    Notice,
    Event: class { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } },
    CustomEvent: class { constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; } },
    setIcon: (el, name) => el.setText(name),
    requestAnimationFrame: fn => setTimeout(fn, 0),
    setTimeout,
    clearTimeout,
    console: { ...console, error: (...a) => { (sharedWindow.__testErrors ||= []).push(a.map(String).join(" ")); }, warn: () => {}, debug: () => {} },
    Map, Set, WeakMap, Array, Object, Number, String, Boolean, Math, Date, JSON, RegExp, Error, Promise
  };
  return vm.createContext(sandbox);
}

function createSharedTestWindow(domain) {
  const doc = createMiniDocument();
  const win = {
    document: doc,
    localStorage: { getItem: () => null, setItem: () => {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    prompt: () => null,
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
  };
  return win;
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
  createSharedTestWindow,
  createDetailNoteHost,
  mountRealView
};

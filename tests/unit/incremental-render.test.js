const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createListRenderer, MEDIA_RENDER_VERSION } = require(path.resolve(__dirname, "../../媒体库/视图/渲染/view.js"));
const { createLifecycleRegistry } = require(path.resolve(__dirname, "../../媒体库/视图/生命周期/view.js"));
const { createMiniDocument, createDvComponent } = require("../fixtures/view-runner.js");

function makeWin(doc) {
  const rafQueue = [];
  let nextRafId = 1;
  const listeners = new Map();
  const win = {
    document: doc,
    requestAnimationFrame(fn) {
      const id = nextRafId++;
      rafQueue.push({ id, fn });
      return id;
    },
    cancelAnimationFrame(id) {
      const idx = rafQueue.findIndex(item => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      for (const fn of [...(listeners.get(evt.type) || [])]) fn(evt);
    },
    _flushNextFrame() {
      const next = rafQueue.shift();
      if (!next) return false;
      next.fn(Date.now());
      return true;
    },
    _flushAllFrames(limit = 500) {
      let ran = 0;
      while (rafQueue.length && ran < limit) {
        this._flushNextFrame();
        ran += 1;
      }
      return ran;
    },
    _pendingFrames: () => rafQueue.length,
    _listenerCount: type => (listeners.get(type)?.size || 0)
  };
  doc.defaultView = win;
  return win;
}

function makeItems(count, prefix = "W", ver = 1) {
  return Array.from({ length: count }, (_, i) => ({
    path: `媒体库/作品/${prefix}-${String(i + 1).padStart(4, "0")}.md`,
    title: `${prefix} 作品 #${i + 1}`,
    rating: (i % 5) + 1,
    ver
  }));
}

describe("Phase 3.5.2 — Shared IncrementalRenderService (媒体库/视图/渲染/view.js)", () => {
  it("progressively mounts large lists with exact order, zero duplicates, zero missing items, and zero retained pool after completion", () => {
    assert.equal(MEDIA_RENDER_VERSION, 2);
    const doc = createMiniDocument();
    const win = makeWin(doc);
    const registry = createLifecycleRegistry();
    const comp = createDvComponent();
    const container = doc.body.createDiv({ cls: "grid" });
    const scope = registry.acquire({ component: comp, container, viewId: "test-list", win });

    let completed = 0;
    const renderer = createListRenderer({
      container,
      scope,
      win,
      getKey: item => item.path,
      getSignature: item => `${item.title}|${item.rating}|${item.ver}`,
      createNode: item => {
        const el = doc.createElement("a");
        el.setAttribute("data-key", item.path);
        el.setText(item.title);
        return el;
      },
      updateNode: (el, item) => {
        el.setText(item.title);
      },
      initialBatchSize: 40,
      minBatchSize: 25,
      maxBatchSize: 40,
      batchBudgetMs: 100,
      onComplete: () => { completed += 1; }
    });

    const items = makeItems(150);
    const first = renderer.render(items);
    assert.equal(first.mounted, 40);
    assert.equal(first.total, 150);
    assert.equal(first.pending, true);
    assert.equal(container.children.length, 40);
    assert.equal(container.getAttribute("data-render-pending"), "true");
    assert.equal(renderer.isPending(), true);

    // Pump remaining frames
    const frames = win._flushAllFrames();
    assert.ok(frames >= 3, "should complete in multiple rAF frames");
    assert.equal(completed, 1);
    assert.equal(renderer.isPending(), false);
    assert.equal(container.getAttribute("data-render-pending"), null);
    assert.equal(container.children.length, 150);
    assert.equal(renderer.getRetainedPoolSize(), 0, "must not retain detached DOM nodes after completion");

    // Verify exact order and zero duplicates
    const renderedKeys = container.children.map(c => c.getAttribute("data-key"));
    assert.deepEqual(renderedKeys, items.map(i => i.path));

    comp.unload();
    assert.equal(win._listenerCount("keydown"), 0);
  });

  it("cancels obsolete generations on rapid consecutive renders so outdated items never append", () => {
    const doc = createMiniDocument();
    const win = makeWin(doc);
    const registry = createLifecycleRegistry();
    const comp = createDvComponent();
    const container = doc.body.createDiv({ cls: "grid" });
    const scope = registry.acquire({ component: comp, container, viewId: "rapid-search", win });

    const renderer = createListRenderer({
      container,
      scope,
      win,
      getKey: item => item.path,
      getSignature: item => item.title,
      createNode: item => {
        const el = doc.createElement("div");
        el.setAttribute("data-key", item.path);
        el.setText(item.title);
        return el;
      },
      initialBatchSize: 20,
      minBatchSize: 20,
      maxBatchSize: 20
    });

    const queryA = makeItems(100, "A");
    const queryB = makeItems(80, "B");
    const queryC = makeItems(35, "C");

    renderer.render(queryA);
    assert.equal(container.children.length, 20);
    win._flushNextFrame(); // now 40 of A
    assert.equal(container.children.length, 40);

    // Rapidly supersede with queryB, then queryC before queryB finishes
    renderer.render(queryB);
    assert.equal(container.children.length, 20);
    renderer.render(queryC);
    assert.equal(container.children.length, 20);

    win._flushAllFrames();
    assert.equal(container.children.length, 35);
    const keys = container.children.map(c => c.getAttribute("data-key"));
    assert.deepEqual(keys, queryC.map(i => i.path));
    assert.ok(keys.every(k => k.includes("/C-")), "no outdated A or B cards may remain");
    assert.equal(renderer.getStats().cancelledRenders, 2);

    comp.unload();
  });

  it("reuses keyed DOM nodes on sort/filter, updates changed metadata in-place, and handles empty <-> large transitions", () => {
    const doc = createMiniDocument();
    const win = makeWin(doc);
    const registry = createLifecycleRegistry();
    const comp = createDvComponent();
    const container = doc.body.createDiv({ cls: "grid" });
    const scope = registry.acquire({ component: comp, container, viewId: "keyed-reuse", win });

    let createCalls = 0;
    let updateCalls = 0;
    const renderer = createListRenderer({
      container,
      scope,
      win,
      getKey: item => item.path,
      getSignature: item => `${item.title}|${item.rating}`,
      createNode: item => {
        createCalls += 1;
        const el = doc.createElement("div");
        el.setAttribute("data-key", item.path);
        el.setText(`${item.title}:${item.rating}`);
        return el;
      },
      updateNode: (el, item) => {
        updateCalls += 1;
        el.setText(`${item.title}:${item.rating}`);
      },
      initialBatchSize: 30,
      syncReorderLimit: 100
    });

    const items = makeItems(50);
    renderer.render(items);
    win._flushAllFrames();
    assert.equal(createCalls, 50);
    const originalNodeMap = new Map(container.children.map(n => [n.getAttribute("data-key"), n]));

    // Reverse sort + modify rating on item #1 -> 0 new creates, 50 reuses, exactly 1 metadata update!
    const reversed = [...items].reverse().map(item =>
      item.path === items[0].path ? { ...item, rating: 99 } : item
    );
    const res = renderer.render(reversed);
    assert.equal(res.pending, false, "all-reusable list <= syncReorderLimit reorders synchronously");
    assert.equal(createCalls, 50, "must reuse all 50 existing nodes without recreating");
    assert.equal(updateCalls, 1, "only changed node metadata updated");
    assert.equal(container.children.length, 50);
    for (let i = 0; i < reversed.length; i++) {
      assert.equal(container.children[i], originalNodeMap.get(reversed[i].path), "exact DOM node identity preserved");
    }
    assert.equal(container.children[49].textContent, `${items[0].title}:99`);

    // Empty result set clears cleanly
    renderer.render([]);
    assert.equal(container.children.length, 0);
    assert.equal(renderer.getMountedCount(), 0);
    assert.equal(renderer.getRetainedPoolSize(), 0);

    // Back to large set works cleanly
    renderer.render(makeItems(120, "L"));
    win._flushAllFrames();
    assert.equal(container.children.length, 120);

    comp.unload();
  });

  it("flushes pending batches immediately on Cmd+F / Ctrl+F and cancels cleanly on index generation change or view disposal", () => {
    const doc = createMiniDocument();
    const win = makeWin(doc);
    const registry = createLifecycleRegistry();
    const comp = createDvComponent();
    const container = doc.body.createDiv({ cls: "grid" });
    const scope = registry.acquire({ component: comp, container, viewId: "find-and-dispose", win });

    let fakeIndexGen = 1;
    let staleTriggered = 0;
    const fakeIndex = { getGeneration: () => fakeIndexGen };

    const renderer = createListRenderer({
      container,
      scope,
      win,
      indexService: fakeIndex,
      onStaleIndex: () => { staleTriggered += 1; },
      getKey: item => item.path,
      createNode: item => {
        const el = doc.createElement("div");
        el.setAttribute("data-key", item.path);
        return el;
      },
      initialBatchSize: 25
    });

    // 1. Cmd+F flushes all remaining 75 items synchronously
    renderer.render(makeItems(100, "F"));
    assert.equal(container.children.length, 25);
    assert.equal(renderer.isPending(), true);
    win.dispatchEvent({ type: "keydown", key: "f", metaKey: true, ctrlKey: false });
    assert.equal(container.children.length, 100, "Cmd+F must flush all pending items for native find-in-page");
    assert.equal(renderer.isPending(), false);
    assert.equal(renderer.getStats().flushes, 1);

    // 2. Index generation bump while pending cancels obsolete batch and triggers onStaleIndex
    renderer.render(makeItems(100, "G"));
    assert.equal(container.children.length, 25);
    fakeIndexGen = 2;
    win._flushNextFrame();
    assert.equal(staleTriggered, 1, "index generation change must trigger onStaleIndex");
    assert.equal(container.children.length, 25, "stale batch must not append");
    assert.equal(renderer.isPending(), false);

    // 3. View disposal cancels pending frames, clears maps, and blocks future renders
    renderer.render(makeItems(100, "D"));
    assert.equal(win._pendingFrames(), 1);
    comp.unload();
    assert.equal(win._pendingFrames(), 0, "disposal must cancel pending rAF");
    assert.equal(renderer.getMountedCount(), 0);
    assert.equal(renderer.getRetainedPoolSize(), 0);
    assert.equal(win._listenerCount("keydown"), 0);
    const afterDispose = renderer.render(makeItems(10, "Z"));
    assert.equal(afterDispose.skipped, true, "disposed renderer must ignore future renders");
  });

  it("operates independently across main window and secondary pop-out window without interference", () => {
    const docMain = createMiniDocument();
    const winMain = makeWin(docMain);
    const docPop = createMiniDocument();
    const winPop = makeWin(docPop);
    const registry = createLifecycleRegistry();
    const compMain = createDvComponent();
    const compPop = createDvComponent();
    const cMain = docMain.body.createDiv({ cls: "grid" });
    const cPop = docPop.body.createDiv({ cls: "grid" });
    const scopeMain = registry.acquire({ component: compMain, container: cMain, viewId: "main-view", win: winMain });
    const scopePop = registry.acquire({ component: compPop, container: cPop, viewId: "pop-view", win: winPop });

    const rMain = createListRenderer({
      container: cMain,
      scope: scopeMain,
      win: winMain,
      getKey: i => i.path,
      createNode: i => { const el = docMain.createElement("div"); el.setText(i.title); return el; },
      initialBatchSize: 15
    });
    const rPop = createListRenderer({
      container: cPop,
      scope: scopePop,
      win: winPop,
      getKey: i => i.path,
      createNode: i => { const el = docPop.createElement("div"); el.setText(i.title); return el; },
      initialBatchSize: 10
    });

    rMain.render(makeItems(50, "M"));
    rPop.render(makeItems(40, "P"));

    // Dispose popout mid-render -> main window continues uninterrupted!
    compPop.unload();
    assert.equal(winPop._pendingFrames(), 0);
    assert.equal(winMain._pendingFrames(), 1);
    winMain._flushAllFrames();
    assert.equal(cMain.children.length, 50);

    compMain.unload();
    assert.equal(registry.getStats().activeScopes, 0);
  });
});

describe("Phase 3.6 — renderer stability", () => {
  function setup(options = {}) {
    const doc = createMiniDocument();
    const win = makeWin(doc);
    const reading = doc.body.createDiv({ cls: "markdown-reading-view" });
    const container = reading.createDiv();
    const renderer = createListRenderer({
      container, win, initialBatchSize: 2, syncReorderLimit: 2,
      getKey: item => item.path,
      createNode: item => {
        const node = doc.createElement("a");
        node.setText(item.title);
        return node;
      },
      ...options
    });
    return { doc, win, reading, container, renderer };
  }

  it("mounts a small cold result synchronously without changing the large-list batch", () => {
    const { win, container, renderer } = setup({ syncInitialLimit: 120, initialBatchSize: 48 });
    assert.equal(renderer.render(makeItems(120)).pending, false);
    assert.equal(container.children.length, 120);
    assert.equal(renderer.render(makeItems(121, "large")).pending, true);
    assert.equal(container.children.length, 48);
    win._flushAllFrames();
    assert.equal(container.children.length, 121);
    renderer.dispose();
  });

  it("moves an already queued frame to a timer when its document becomes hidden", async () => {
    let completed = 0;
    const { doc, win, container, renderer } = setup({ onComplete: () => { completed++; } });
    doc.hidden = false;
    try {
      renderer.render(makeItems(5));
      assert.equal(win._pendingFrames(), 1);
      doc.hidden = true;
      doc.dispatchEvent({ type: "visibilitychange" });
      assert.equal(win._pendingFrames(), 0, "hidden document cannot service its old rAF");
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(container.children.length, 5);
      assert.equal(completed, 1);
    } finally {
      renderer.dispose();
    }
    assert.equal(doc._listenerCount("visibilitychange"), 0);
  });

  it("flushes on native find focus without a shortcut and releases the window listeners on manual disposal", () => {
    const { doc, win, reading, container, renderer } = setup();
    const other = doc.body.createDiv({ cls: "markdown-reading-view" });
    const unrelated = other.createDiv({ cls: "document-search-container" }).createEl("input");
    renderer.render(makeItems(5));
    win.dispatchEvent({ type: "focusin", target: unrelated });
    assert.equal(container.children.length, 2);
    const find = reading.createDiv({ cls: "document-search-container" }).createEl("input");
    find.focus();
    win.dispatchEvent({ type: "focusin", target: find });
    assert.equal(container.children.length, 5);
    assert.ok(doc.activeElement === find);
    renderer.dispose();
    assert.equal(win._listenerCount("focusin"), 0);
    assert.equal(win._listenerCount("keydown"), 0);
  });

  it("flushes when a visible native find panel appears without moving focus", () => {
    const { doc, win, reading, container, renderer } = setup();
    let observer;
    win.MutationObserver = class {
      constructor(callback) { observer = this; this.callback = callback; }
      observe(root) { this.root = root; }
      disconnect() { this.root = null; }
    };
    renderer.render(makeItems(5));
    assert.ok(observer.root === reading);
    assert.equal(container.children.length, 2);
    const unrelatedControl = doc.body.createEl("button");
    unrelatedControl.focus();
    const panel = reading.createDiv({ cls: "document-search-container" });
    panel.hidden = true;
    observer.callback([{ target: reading }]);
    assert.equal(container.children.length, 2);
    panel.hidden = false;
    observer.callback([{ target: panel }]);
    assert.equal(container.children.length, 5);
    assert.ok(doc.activeElement === unrelatedControl);
    assert.equal(observer.root, null);
    renderer.dispose();
  });

  it("restores a reused focused node after a progressive reorder, but never steals focus from another control", () => {
    const { doc, win, container, renderer } = setup();
    const items = makeItems(8);
    renderer.render(items);
    win._flushAllFrames();
    const focus = container.children[0];
    const outside = doc.body.createEl("button");
    const empty = container.empty.bind(container);
    container.empty = () => {
      if (container.contains(doc.activeElement)) doc.body.focus();
      empty();
    };

    focus.focus();
    renderer.render([...items].reverse());
    win._flushAllFrames();
    assert.ok(doc.activeElement === focus, "focused card must regain focus");
    assert.ok(container.children.at(-1) === focus);

    focus.focus();
    renderer.render([...items].reverse());
    outside.focus();
    win.dispatchEvent({ type: "focusin", target: outside });
    win._flushAllFrames();
    assert.ok(doc.activeElement === outside);
    focus.focus();
    renderer.render(items.slice(1));
    win._flushAllFrames();
    assert.ok(doc.activeElement === doc.body, "a filtered-out card must not regain focus");
    renderer.dispose();
  });
});

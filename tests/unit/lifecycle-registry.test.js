/**
 * Unit tests for Phase 3.3 Shared LifecycleRegistry (媒体库/视图/生命周期/view.js).
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createLifecycleRegistry, LIFECYCLE_REGISTRY_VERSION } = require(
  path.resolve(__dirname, "../../媒体库/视图/生命周期/view.js")
);
const { createMockObsidian } = require("../fixtures/mock-obsidian.js");
const { createDvComponent, createSharedTestWindow, createSecondaryWindow } = require("../fixtures/view-runner.js");
const { createMediaLibraryDomain } = require(path.resolve(__dirname, "../../媒体库/视图/领域/view.js"));

const sleep = ms => new Promise(r => setTimeout(r, ms));

describe("Phase 3.3 — Shared LifecycleRegistry unit tests", () => {
  it("disposes Obsidian EventRefs, DOM listeners, observers, MediaQueryList, timers, intervals, debounce, and Meta Bind mountables", async () => {
    const registry = createLifecycleRegistry();
    assert.equal(registry.version, LIFECYCLE_REGISTRY_VERSION);

    const env = createMockObsidian();
    const win = createSharedTestWindow(createMediaLibraryDomain());
    const comp = createDvComponent();
    const container = win.document.body.createDiv();

    const scope = registry.acquire({ component: comp, container, viewId: "unit-test", win });

    let firedEvents = 0;
    scope.onEvent(env.app.vault, "modify", () => { firedEvents++; });
    assert.equal(env.listenerCount("modify"), 1);

    let domClicks = 0;
    const btn = container.createEl("button");
    scope.addDomListener(btn, "click", () => { domClicks++; });
    btn.click();
    assert.equal(domClicks, 1);

    const ro = new win.ResizeObserver(() => {});
    ro.observe(container);
    const mo = new win.MutationObserver(() => {});
    mo.observe(container);
    const io = new win.IntersectionObserver(() => {});
    io.observe(container);
    scope.addObserver(ro);
    scope.addObserver(mo);
    scope.addObserver(io);
    assert.equal(win.__metrics.activeObservers.size, 3);

    const mql = win.matchMedia("(max-width: 680px)");
    let mqChanges = 0;
    scope.addMediaQueryListener(mql, () => { mqChanges++; });
    mql._trigger(true);
    assert.equal(mqChanges, 1);

    let timerRan = 0;
    let intervalRan = 0;
    let debouncedRan = 0;
    scope.setTimeout(() => { timerRan++; }, 60);
    scope.setInterval(() => { intervalRan++; }, 25);
    const debounced = scope.debounce(() => { debouncedRan++; }, 50);
    debounced.call("x");

    const mountable = env.metaBindPlugin.api.createInlineFieldOfTypeFromString("INPUT", "INPUT[text:a]", "note.md");
    mountable.mount(container);
    scope.addMountable(mountable);
    assert.equal(env.activeMountables.size, 1);

    const during = registry.getStats();
    assert.equal(during.activeScopes, 1);
    assert.equal(during.activeObservers, 3);
    assert.equal(during.activeMountables, 1);
    assert.equal(during.activeEventRefs, 1);

    // Dispose via Obsidian Component unload
    comp.unload();
    // Idempotent repeated disposal
    scope.dispose();
    scope.dispose();

    // Trigger everything after disposal -> ZERO callbacks may run!
    env.app.vault.trigger("modify", { path: "any.md" });
    btn.click();
    mql._trigger(false);
    debounced.call("after-dispose");
    await sleep(100);

    assert.equal(firedEvents, 0);
    assert.equal(domClicks, 1);
    assert.equal(mqChanges, 1);
    assert.equal(timerRan, 0);
    assert.equal(intervalRan, 0);
    assert.equal(debouncedRan, 0);
    assert.equal(env.listenerCount("modify"), 0);
    assert.equal(win.__metrics.activeObservers.size, 0);
    assert.equal(win.__metrics.activeMediaQueryListeners.size, 0);
    assert.equal(win.__metrics.activeTimers.size, 0);
    assert.equal(win.__metrics.activeIntervals.size, 0);
    assert.equal(env.activeMountables.size, 0);
    assert.equal(mountable.isMounted(), false);

    const after = registry.getStats();
    assert.equal(after.activeScopes, 0);
    assert.equal(after.activeDisposers, 0);
    assert.equal(after.activeObservers, 0);
    assert.equal(after.activeTimers, 0);
    assert.equal(after.activeMountables, 0);
  });

  it("completes all cleanups even when one disposer throws and supports init failure recovery", () => {
    const registry = createLifecycleRegistry();
    const order = [];
    const scope = registry.acquire({ viewId: "error-resilience" });

    scope.addCleanup(() => order.push("first"));
    scope.addCleanup(() => {
      order.push("throwing");
      throw new Error("SIMULATED_DISPOSER_THROW");
    });
    scope.addCleanup(() => order.push("third"));

    const origErr = console.error;
    console.error = () => {};
    try {
      assert.doesNotThrow(() => scope.dispose());
    } finally {
      console.error = origErr;
    }
    // LIFO order and all cleanups ran despite middle failure
    assert.deepEqual(order, ["third", "throwing", "first"]);
    assert.equal(registry.getStats().activeScopes, 0);
  });

  it("handles Dataview re-rendering on the same component without leaking callbacks or duplicating resources", () => {
    const registry = createLifecycleRegistry();
    const win = createSharedTestWindow(createMediaLibraryDomain());
    const comp = createDvComponent();
    const container = win.document.body.createDiv();

    let disposedCount = 0;
    for (let i = 0; i < 20; i++) {
      const scope = registry.acquire({ component: comp, container, viewId: "work-hero", win });
      scope.addCleanup(() => { disposedCount++; });
    }

    // 19 previous renders were immediately disposed; only 1 active scope remains;
    // AND component.register was only called ONCE (zero growth on comp._events!)
    assert.equal(disposedCount, 19);
    assert.equal(registry.getStats().activeScopes, 1);
    assert.equal(comp._registeredCount(), 1);

    comp.unload();
    assert.equal(disposedCount, 20);
    assert.equal(registry.getStats().activeScopes, 0);
  });

  it("isolates independent panes (including secondary popout windows) showing the same work", () => {
    const registry = createLifecycleRegistry();
    const win = createSharedTestWindow(createMediaLibraryDomain());
    const popWin = createSecondaryWindow(win);

    const comp1 = createDvComponent();
    const comp2 = createDvComponent();
    const c1 = win.document.body.createDiv();
    const c2 = popWin.document.body.createDiv();

    const s1 = registry.acquire({ component: comp1, container: c1, viewId: "work-gallery", win });
    const s2 = registry.acquire({ component: comp2, container: c2, viewId: "work-gallery", win: popWin });

    assert.equal(registry.getStats().activeScopes, 2);

    // Closing pane 1 leaves pane 2 completely intact
    comp1.unload();
    assert.equal(s1.isDisposed(), true);
    assert.equal(s2.isDisposed(), false);
    assert.equal(registry.getStats().activeScopes, 1);

    // Closing pane 2 finishes cleanup
    comp2.unload();
    assert.equal(s2.isDisposed(), true);
    assert.equal(registry.getStats().activeScopes, 0);
  });
});

it("disposes view resources when Dataview removes a container without unloading its component", () => {
  const registry = createLifecycleRegistry();
  const observers = [];
  class LocalObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const win = { MutationObserver: LocalObserver };
  const doc = { documentElement: {}, defaultView: win };
  const a = { ownerDocument: doc, isConnected: true };
  const b = { ownerDocument: doc, isConnected: true };
  const one = registry.acquire({ container: a, win });
  const two = registry.acquire({ container: b, win });
  let released = 0;
  one.addCleanup(() => { released++; });
  assert.equal(observers.length, 1, "one connection observer per document");
  observers[0].callback([{ removedNodes: [a] }]);
  assert.equal(one.isDisposed(), false, "a node reparented before observer delivery stays alive");
  a.isConnected = false;
  observers[0].callback([{ removedNodes: [a] }]);
  assert.equal(one.isDisposed(), true);
  assert.equal(two.isDisposed(), false);
  assert.equal(released, 1);
  b.isConnected = false;
  observers[0].callback([{ removedNodes: [b] }]);
  assert.equal(registry.getStats().activeScopes, 0);
  assert.equal(observers[0].disconnected, true, "the last scope releases its shared observer");
});

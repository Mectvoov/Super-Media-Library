(() => {
  const LIFECYCLE_REGISTRY_VERSION = 1;

  const createLifecycleRegistry = () => {
    const activeScopes = new Set();
    const containerSlots = new WeakMap(); // container -> Map<viewId, Scope>
    const componentScopes = new WeakMap(); // Obsidian Component -> Set<Scope>
    const hookedComponents = new WeakSet();
    let scopeSeq = 0;

    const getDefaultWindow = container => {
      if (container?.ownerDocument?.defaultView) return container.ownerDocument.defaultView;
      if (typeof window !== "undefined") return window;
      return globalThis;
    };

    const disposeComponent = component => {
      const scopes = componentScopes.get(component);
      if (!scopes) return;
      for (const scope of [...scopes]) {
        scope.dispose();
      }
      componentScopes.delete(component);
    };

    // Dataview can remove a refreshed subtree (or finish an async view after
    // its leaf closes) without a matching Component.unload. A single observer
    // per document releases those scopes without allocating one per view.
    const connectionWatchers = new WeakMap();
    const watchConnection = (container, scopeWin, dispose) => {
      const doc = container?.ownerDocument;
      const Observer = doc?.defaultView?.MutationObserver || scopeWin?.MutationObserver;
      if (!doc?.documentElement || typeof Observer !== "function" || typeof container.isConnected !== "boolean") return null;
      let watcher = connectionWatchers.get(doc);
      if (!watcher) {
        const entries = new Set();
        const observer = new Observer(records => {
          if (!records.some(record => record.removedNodes?.length)) return;
          // Read current connectivity so synchronous reparenting is harmless.
          for (const entry of [...entries]) {
            if (!entry.container.isConnected) entry.dispose();
          }
        });
        watcher = { observer, entries };
        connectionWatchers.set(doc, watcher);
        observer.observe(doc.documentElement, { childList: true, subtree: true });
      }
      const entry = { container, dispose };
      watcher.entries.add(entry);
      // Late acquires may already be disconnected; give queued attachment one
      // task before deciding there is no live view to own the resources.
      const check = !container.isConnected
        ? (scopeWin?.setTimeout || setTimeout)(() => { if (!container.isConnected) dispose(); }, 0)
        : null;
      return () => {
        if (check !== null) (scopeWin?.clearTimeout || clearTimeout)(check);
        watcher.entries.delete(entry);
        if (!watcher.entries.size) {
          watcher.observer.disconnect();
          connectionWatchers.delete(doc);
        }
      };
    };

    const acquire = ({ component = null, container = null, viewId = "default", win = null } = {}) => {
      const slotKey = String(viewId || "default");
      const scopeWin = win || getDefaultWindow(container);

      // Dataview re-renders reuse the same dv.component and dv.container without calling
      // component.unload(). Dispose any prior scope mounted in this (container, viewId) slot first.
      if (container && typeof container === "object") {
        let slots = containerSlots.get(container);
        if (!slots) {
          slots = new Map();
          containerSlots.set(container, slots);
        }
        const existing = slots.get(slotKey);
        if (existing) existing.dispose();
      }

      let disposed = false;
      let unwatchContainer = null;
      const disposers = new Set();
      const timers = new Set();
      const intervals = new Set();
      const rafs = new Set();
      const observers = new Set();
      const mountables = new Set();
      const eventRefs = new Set();
      const scopeId = ++scopeSeq;

      const safeInvoke = (fn, label) => {
        try {
          fn();
        } catch (error) {
          console.error(`[LifecycleRegistry] 清理失败 (${slotKey}:${label || "cleanup"})`, error);
        }
      };

      const addCleanup = (fn, label = "cleanup") => {
        if (typeof fn !== "function") return () => {};
        if (disposed) {
          safeInvoke(fn, label);
          return () => {};
        }
        const entry = { fn, label };
        disposers.add(entry);
        return () => {
          if (!disposers.delete(entry)) return;
          safeInvoke(fn, label);
        };
      };

      const guard = fn => {
        if (typeof fn !== "function") return () => undefined;
        return function guardedCallback(...args) {
          if (disposed) return undefined;
          return fn.apply(this, args);
        };
      };

      const registerEvent = (emitter, eventRef) => {
        if (!emitter || !eventRef) return () => {};
        if (disposed) {
          safeInvoke(() => emitter.offref?.(eventRef), "eventRef");
          return () => {};
        }
        eventRefs.add(eventRef);
        return addCleanup(() => {
          eventRefs.delete(eventRef);
          emitter.offref?.(eventRef);
        }, "eventRef");
      };

      const onEvent = (emitter, eventName, handler) => {
        if (!emitter || typeof emitter.on !== "function" || typeof handler !== "function") return () => {};
        if (disposed) return () => {};
        const ref = emitter.on(eventName, guard(handler));
        return registerEvent(emitter, ref);
      };

      const addDomListener = (target, type, handler, options) => {
        if (!target || typeof target.addEventListener !== "function" || typeof handler !== "function") return () => {};
        if (disposed) return () => {};
        const wrapped = guard(handler);
        target.addEventListener(type, wrapped, options);
        return addCleanup(() => {
          target.removeEventListener?.(type, wrapped, options);
        }, `dom:${type}`);
      };

      const addObserver = observer => {
        if (!observer || typeof observer.disconnect !== "function") return () => {};
        if (disposed) {
          safeInvoke(() => observer.disconnect(), "observer");
          return () => {};
        }
        observers.add(observer);
        return addCleanup(() => {
          observers.delete(observer);
          observer.disconnect();
        }, "observer");
      };

      const addMediaQueryListener = (mql, handler) => {
        if (!mql || typeof handler !== "function") return () => {};
        if (disposed) return () => {};
        const wrapped = guard(handler);
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", wrapped);
          return addCleanup(() => mql.removeEventListener?.("change", wrapped), "mediaQuery");
        }
        if (typeof mql.addListener === "function") {
          mql.addListener(wrapped);
          return addCleanup(() => mql.removeListener?.(wrapped), "mediaQuery");
        }
        return () => {};
      };

      const clearTimerHandle = handle => {
        if (handle === null || handle === undefined) return;
        if (timers.delete(handle)) {
          (scopeWin?.clearTimeout || clearTimeout)(handle);
        }
      };

      const setScopeTimeout = (fn, delay = 0) => {
        if (disposed || typeof fn !== "function") return null;
        const setT = scopeWin?.setTimeout || setTimeout;
        let handle = null;
        handle = setT(() => {
          timers.delete(handle);
          if (disposed) return;
          fn();
        }, delay);
        timers.add(handle);
        return handle;
      };

      const clearIntervalHandle = handle => {
        if (handle === null || handle === undefined) return;
        if (intervals.delete(handle)) {
          (scopeWin?.clearInterval || clearInterval)(handle);
        }
      };

      const setScopeInterval = (fn, delay = 0) => {
        if (disposed || typeof fn !== "function") return null;
        const setI = scopeWin?.setInterval || setInterval;
        const handle = setI(() => {
          if (disposed) {
            clearIntervalHandle(handle);
            return;
          }
          fn();
        }, delay);
        intervals.add(handle);
        return handle;
      };

      const cancelScopeRAF = handle => {
        if (handle === null || handle === undefined) return;
        if (rafs.delete(handle)) {
          const cancel = scopeWin?.cancelAnimationFrame || scopeWin?.clearTimeout || clearTimeout;
          cancel(handle);
        }
      };

      const requestScopeRAF = fn => {
        if (disposed || typeof fn !== "function") return null;
        const raf = scopeWin?.requestAnimationFrame || (cb => (scopeWin?.setTimeout || setTimeout)(cb, 0));
        let handle = null;
        handle = raf(ts => {
          rafs.delete(handle);
          if (disposed) return;
          fn(ts);
        });
        rafs.add(handle);
        return handle;
      };

      const debounce = (fn, delay = 120) => {
        let timer = null;
        let lastArgs = null;
        const cancel = () => {
          if (timer !== null) {
            clearTimerHandle(timer);
            timer = null;
          }
          lastArgs = null;
        };
        const call = (...args) => {
          if (disposed) return;
          cancel();
          lastArgs = args;
          timer = setScopeTimeout(() => {
            const callArgs = lastArgs || [];
            timer = null;
            lastArgs = null;
            if (!disposed) fn(...callArgs);
          }, delay);
        };
        const flush = () => {
          if (disposed || timer === null) return;
          const callArgs = lastArgs || [];
          cancel();
          fn(...callArgs);
        };
        addCleanup(cancel, "debounce");
        return { call, cancel, flush };
      };

      const addMountable = mountable => {
        if (!mountable) return () => {};
        const unmountSafe = () => {
          mountables.delete(mountable);
          if (typeof mountable.unmount !== "function") return;
          const currentlyMounted = typeof mountable.isMounted === "function"
            ? mountable.isMounted()
            : mountable.mounted !== false;
          if (currentlyMounted) mountable.unmount();
        };
        if (disposed) {
          safeInvoke(unmountSafe, "mountable");
          return () => {};
        }
        mountables.add(mountable);
        return addCleanup(unmountSafe, "mountable");
      };

      const dispose = () => {
        if (disposed) return;
        disposed = true;
        activeScopes.delete(scope);
        unwatchContainer?.();
        unwatchContainer = null;

        if (container && typeof container === "object") {
          const slots = containerSlots.get(container);
          if (slots?.get(slotKey) === scope) {
            slots.delete(slotKey);
            if (slots.size === 0) containerSlots.delete(container);
          }
        }
        if (component && typeof component === "object") {
          const set = componentScopes.get(component);
          set?.delete(scope);
        }

        // Cancel all timers, intervals, and animation frames immediately
        const clearT = scopeWin?.clearTimeout || clearTimeout;
        for (const h of [...timers]) safeInvoke(() => clearT(h), "timeout");
        timers.clear();

        const clearI = scopeWin?.clearInterval || clearInterval;
        for (const h of [...intervals]) safeInvoke(() => clearI(h), "interval");
        intervals.clear();

        const cancelR = scopeWin?.cancelAnimationFrame || scopeWin?.clearTimeout || clearTimeout;
        for (const h of [...rafs]) safeInvoke(() => cancelR(h), "raf");
        rafs.clear();

        // Execute disposers in reverse (LIFO) order; errors in one never block others
        const entries = [...disposers].reverse();
        disposers.clear();
        for (const entry of entries) {
          safeInvoke(entry.fn, entry.label);
        }

        observers.clear();
        mountables.clear();
        eventRefs.clear();
      };

      const scope = {
        id: scopeId,
        viewId: slotKey,
        window: scopeWin,
        isDisposed: () => disposed,
        guard,
        addCleanup,
        onDispose: addCleanup,
        registerEvent,
        onEvent,
        addDomListener,
        addObserver,
        addMediaQueryListener,
        setTimeout: setScopeTimeout,
        clearTimeout: clearTimerHandle,
        setInterval: setScopeInterval,
        clearInterval: clearIntervalHandle,
        requestAnimationFrame: requestScopeRAF,
        cancelAnimationFrame: cancelScopeRAF,
        debounce,
        addMountable,
        dispose,
        _counts: () => ({
          disposers: disposers.size,
          timers: timers.size,
          intervals: intervals.size,
          rafs: rafs.size,
          observers: observers.size,
          mountables: mountables.size,
          eventRefs: eventRefs.size
        })
      };

      activeScopes.add(scope);

      if (container && typeof container === "object") {
        let slots = containerSlots.get(container);
        if (!slots) {
          slots = new Map();
          containerSlots.set(container, slots);
        }
        slots.set(slotKey, scope);
      }

      if (component && typeof component === "object") {
        let set = componentScopes.get(component);
        if (!set) {
          set = new Set();
          componentScopes.set(component, set);
        }
        set.add(scope);
        if (!hookedComponents.has(component) && typeof component.register === "function") {
          hookedComponents.add(component);
          component.register(() => disposeComponent(component));
        }
      }

      // If running inside a pop-out window, also dispose when that secondary window unloads.
      if (scopeWin && typeof window !== "undefined" && scopeWin !== window && typeof scopeWin.addEventListener === "function") {
        const onWindowUnload = () => dispose();
        scopeWin.addEventListener("unload", onWindowUnload, { once: true });
        addCleanup(() => scopeWin.removeEventListener?.("unload", onWindowUnload), "window:unload");
      }

      unwatchContainer = watchConnection(container, scopeWin, dispose);
      return scope;
    };

    const getStats = () => {
      let activeDisposers = 0;
      let activeTimers = 0;
      let activeIntervals = 0;
      let activeRafs = 0;
      let activeObservers = 0;
      let activeMountables = 0;
      let activeEventRefs = 0;
      const byViewId = {};
      for (const scope of activeScopes) {
        const c = scope._counts();
        activeDisposers += c.disposers;
        activeTimers += c.timers;
        activeIntervals += c.intervals;
        activeRafs += c.rafs;
        activeObservers += c.observers;
        activeMountables += c.mountables;
        activeEventRefs += c.eventRefs;
        byViewId[scope.viewId] = (byViewId[scope.viewId] || 0) + 1;
      }
      return {
        version: LIFECYCLE_REGISTRY_VERSION,
        activeScopes: activeScopes.size,
        activeDisposers,
        activeTimers,
        activeIntervals,
        activeRafs,
        activeObservers,
        activeMountables,
        activeEventRefs,
        byViewId
      };
    };

    const disposeAll = () => {
      for (const scope of [...activeScopes]) scope.dispose();
    };

    return {
      version: LIFECYCLE_REGISTRY_VERSION,
      acquire,
      disposeComponent,
      disposeAll,
      getStats,
      createLifecycleRegistry
    };
  };

  if (typeof window !== "undefined") {
    if (!window.__mediaLibraryLifecycle || window.__mediaLibraryLifecycle.version !== LIFECYCLE_REGISTRY_VERSION) {
      window.__mediaLibraryLifecycle = createLifecycleRegistry();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { LIFECYCLE_REGISTRY_VERSION, createLifecycleRegistry };
  }
})();

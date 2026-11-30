// Shared IncrementalRenderService: keyed DOM reconciliation, node reuse,
// DocumentFragment batching, time-budgeted rAF progressive rendering,
// generation-based cancellation, LifecycleRegistry integration, and Cmd+F flush support.
(() => {
  const MEDIA_RENDER_VERSION = 2;

  const defaultNow = () => (typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now());

  const createFragment = doc => {
    if (doc && typeof doc.createDocumentFragment === "function") {
      return doc.createDocumentFragment();
    }
    // Lightweight fallback for minimal test DOM harnesses without createDocumentFragment
    const nodes = [];
    return {
      __isPolyfillFragment: true,
      children: nodes,
      appendChild(child) {
        nodes.push(child);
        return child;
      }
    };
  };

  const appendFragment = (container, frag) => {
    if (!frag) return;
    if (frag.__isPolyfillFragment) {
      for (let i = 0; i < frag.children.length; i++) {
        container.appendChild(frag.children[i]);
      }
      frag.children.length = 0;
      return;
    }
    container.appendChild(frag);
  };

  const detachNode = node => {
    if (!node) return;
    if (typeof node.remove === "function") node.remove();
    else if (node.parentNode && typeof node.parentNode.removeChild === "function") {
      node.parentNode.removeChild(node);
    }
  };

  const clearContainer = container => {
    if (typeof container.empty === "function") {
      container.empty();
      return;
    }
    while (container.firstChild) detachNode(container.firstChild);
  };

  /**
   * Creates a view-scoped incremental keyed list renderer.
   * - Keeps only mounted DOM nodes in `mountedByKey` (never retains detached nodes after completion/disposal).
   * - Reuses existing compatible DOM nodes across sorts and filter updates (updating changed metadata via `updateNode`).
   * - Mounts the initial viewport batch synchronously via DocumentFragment, then hydrates remaining items
   *   in time-budgeted rAF frames while guarding against stale render generations, index generation changes,
   *   and view disposal.
   * - Flushes pending items immediately if the user invokes Cmd+F / Ctrl+F so native find-in-page remains complete.
   */
  const createListRenderer = ({
    container,
    scope = null,
    win = null,
    getKey,
    getSignature = null,
    createNode,
    updateNode = null,
    initialBatchSize = 48,
    batchBudgetMs = 8,
    minBatchSize = 24,
    maxBatchSize = 120,
    syncReorderLimit = 120,
    syncInitialLimit = 0,
    indexService = null,
    onStaleIndex = null,
    onBatchMounted = null,
    onComplete = null,
    enableFindFlush = true
  }) => {
    if (!container) throw new Error("createListRenderer requires a container element");
    if (typeof getKey !== "function") throw new Error("createListRenderer requires getKey(item)");
    if (typeof createNode !== "function") throw new Error("createListRenderer requires createNode(item, index)");

    const doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);
    const targetWin = win || doc?.defaultView || (typeof window !== "undefined" ? window : null);

    let disposed = false;
    let renderGen = 0;
    let pendingRaf = null;
    let pendingItems = null;
    let pendingCursor = 0;
    let pendingIndexGen = null;
    let focusToRestore = null;
    let findObserver = null;
    const listenerCleanups = [];

    // Live mounted nodes keyed by canonical path
    const mountedByKey = new Map();
    // Transient reuse pool active ONLY while a progressive render is in progress
    let reusePool = new Map();

    // Telemetry counters for testing and benchmarking
    let stats = {
      renders: 0,
      cancelledRenders: 0,
      staleIndexCancellations: 0,
      createdNodes: 0,
      reusedNodes: 0,
      updatedNodes: 0,
      flushes: 0,
      batchesRun: 0
    };

    const setPendingAttr = active => {
      if (active) container.setAttribute?.("data-render-pending", "true");
      else container.removeAttribute?.("data-render-pending");
    };

    const cancelPendingFrame = () => {
      if (pendingRaf === null) return;
      if (pendingRaf.kind === "timeout") {
        if (scope?.clearTimeout) scope.clearTimeout(pendingRaf.id);
        else (targetWin?.clearTimeout || clearTimeout)(pendingRaf.id);
      } else if (scope?.cancelAnimationFrame) {
        scope.cancelAnimationFrame(pendingRaf.id);
      } else {
        targetWin?.cancelAnimationFrame?.(pendingRaf.id);
      }
      pendingRaf = null;
    };

    const scheduleFrame = fn => {
      // Electron/Chromium pauses rAF when a window is occluded (document.hidden === true).
      // Fall back to a 0ms timer in hidden windows so progressive hydration still completes cleanly.
      if (doc?.hidden) {
        const id = scope?.setTimeout
          ? scope.setTimeout(fn, 0)
          : (targetWin?.setTimeout || setTimeout)(fn, 0);
        return { kind: "timeout", id };
      }
      if (scope?.requestAnimationFrame) return { kind: "raf", id: scope.requestAnimationFrame(fn) };
      if (targetWin && typeof targetWin.requestAnimationFrame === "function") {
        return { kind: "raf", id: targetWin.requestAnimationFrame(fn) };
      }
      return { kind: "timeout", id: setTimeout(fn, 0) };
    };

    const isAlive = myGen => {
      if (disposed || myGen !== renderGen) return false;
      if (scope?.isDisposed?.()) return false;
      if (container.isConnected === false) return false;
      if (indexService && pendingIndexGen !== null && indexService.getGeneration?.() !== pendingIndexGen) {
        stats.staleIndexCancellations += 1;
        return false;
      }
      return true;
    };

    const obtainNode = (item, index, pool) => {
      const key = getKey(item);
      const sig = getSignature ? getSignature(item) : "";
      let node = pool.get(key);
      if (node) {
        pool.delete(key);
        stats.reusedNodes += 1;
        if (node.__smlSig !== sig) {
          if (typeof updateNode === "function") {
            updateNode(node, item, index);
            node.__smlSig = sig;
            stats.updatedNodes += 1;
          } else {
            node = createNode(item, index);
            node.__smlKey = key;
            node.__smlSig = sig;
            stats.createdNodes += 1;
          }
        }
      } else {
        node = createNode(item, index);
        node.__smlKey = key;
        node.__smlSig = sig;
        stats.createdNodes += 1;
      }
      mountedByKey.set(key, node);
      return node;
    };

    const finishRender = () => {
      cancelPendingFrame();
      pendingItems = null;
      pendingCursor = 0;
      pendingIndexGen = null;
      // Drop any unconsumed detached nodes immediately so zero detached DOM references are retained
      reusePool.clear();
      focusToRestore = null;
      findObserver?.disconnect();
      findObserver = null;
      setPendingAttr(false);
    };

    const restoreFocus = () => {
      if (!focusToRestore || !container.contains?.(focusToRestore.element)) return;
      const { element } = focusToRestore;
      focusToRestore = null;
      if (!doc?.activeElement || doc.activeElement === doc.body) {
        element.focus?.({ preventScroll: true });
      }
    };

    const mountRange = (items, start, end, pool) => {
      const frag = createFragment(doc);
      for (let i = start; i < end; i++) {
        const node = obtainNode(items[i], i, pool);
        frag.appendChild(node);
      }
      appendFragment(container, frag);
      restoreFocus();
      stats.batchesRun += 1;
    };

    const pumpBatch = myGen => {
      if (!isAlive(myGen)) {
        if (!disposed && myGen === renderGen && indexService && pendingIndexGen !== null
          && indexService.getGeneration?.() !== pendingIndexGen) {
          finishRender();
          onStaleIndex?.();
        }
        return;
      }
      const items = pendingItems;
      if (!items) {
        finishRender();
        return;
      }

      const tStart = defaultNow();
      const total = items.length;
      let cursor = pendingCursor;
      const frag = createFragment(doc);
      let mountedThisFrame = 0;

      while (cursor < total) {
        const node = obtainNode(items[cursor], cursor, reusePool);
        frag.appendChild(node);
        cursor += 1;
        mountedThisFrame += 1;
        if (mountedThisFrame >= maxBatchSize) break;
        if (mountedThisFrame >= minBatchSize && (defaultNow() - tStart) >= batchBudgetMs) break;
      }

      appendFragment(container, frag);
      restoreFocus();
      pendingCursor = cursor;
      stats.batchesRun += 1;
      onBatchMounted?.({ mounted: cursor, total, generation: myGen });

      if (cursor < total) {
        queueBatch(myGen);
      } else {
        finishRender();
        onComplete?.({ mounted: total, total, generation: myGen });
      }
    };

    const queueBatch = myGen => {
      const frame = scheduleFrame(() => {
        if (pendingRaf !== frame) return;
        pendingRaf = null;
        pumpBatch(myGen);
      });
      pendingRaf = frame;
    };

    const findSelector = ".document-search-container";
    const readingView = () => container.closest?.(".markdown-reading-view");
    const findIsOpen = root => {
      const panel = root?.querySelector?.(findSelector);
      return Boolean(panel && !panel.hidden && panel.getClientRects?.().length
        && targetWin?.getComputedStyle?.(panel)?.visibility !== "hidden");
    };
    const watchFindPanel = () => {
      if (!enableFindFlush) return;
      const root = readingView();
      if (!root || !targetWin?.MutationObserver) return;
      findObserver = new targetWin.MutationObserver(records => {
        // Ignore changes produced by the renderer itself.
        if (records.some(record => !container.contains?.(record.target)) && findIsOpen(root)) flushAll();
      });
      findObserver.observe(root, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ["class", "style", "hidden", "aria-hidden"]
      });
    };

    /**
     * Synchronously flushes any pending progressive batches into the DOM
     * (used for Cmd+F find-in-page compatibility and deterministic tests).
     */
    const flushAll = () => {
      if (disposed || !pendingItems || pendingCursor >= pendingItems.length) return false;
      if (scope?.isDisposed?.() || container.isConnected === false) return false;
      const myGen = renderGen;
      if (indexService && pendingIndexGen !== null && indexService.getGeneration?.() !== pendingIndexGen) {
        stats.staleIndexCancellations += 1;
        finishRender();
        onStaleIndex?.();
        return false;
      }
      cancelPendingFrame();
      const items = pendingItems;
      mountRange(items, pendingCursor, items.length, reusePool);
      const total = items.length;
      stats.flushes += 1;
      finishRender();
      onComplete?.({ mounted: total, total, generation: myGen, flushed: true });
      return true;
    };

    /**
     * Renders `items` into `container` with keyed reuse and time-budgeted progressive batching.
     */
    const render = (items = [], options = {}) => {
      if (disposed || scope?.isDisposed?.()) {
        return { mounted: 0, total: 0, pending: false, generation: renderGen, skipped: true };
      }

      if (pendingItems && pendingCursor < pendingItems.length) {
        stats.cancelledRenders += 1;
      }
      cancelPendingFrame();
      findObserver?.disconnect();
      findObserver = null;
      renderGen += 1;
      const myGen = renderGen;
      stats.renders += 1;

      const list = Array.isArray(items) ? items : [];
      const total = list.length;

      // Collect all currently reusable nodes (both previously mounted and any leftover from cancelled render)
      const nextPool = new Map();
      if (total > 0) {
        const desiredKeys = new Set();
        for (let i = 0; i < total; i++) desiredKeys.add(getKey(list[i]));
        for (const [k, node] of mountedByKey.entries()) {
          if (desiredKeys.has(k)) nextPool.set(k, node);
        }
        for (const [k, node] of reusePool.entries()) {
          if (desiredKeys.has(k) && !nextPool.has(k)) nextPool.set(k, node);
        }
      }
      const active = doc?.activeElement;
      if (active && container.contains?.(active)) {
        let card = active;
        while (card && card.parentNode !== container) card = card.parentNode;
        focusToRestore = card && nextPool.get(card.__smlKey) === card
          ? { key: card.__smlKey, element: active }
          : null;
      } else if ((active && active !== doc?.body) || !nextPool.has(focusToRestore?.key)) {
        focusToRestore = null;
      }
      mountedByKey.clear();
      reusePool.clear();

      // Clear container before mounting fresh ordered batch (reused nodes are preserved in nextPool)
      clearContainer(container);

      if (total === 0) {
        pendingItems = null;
        pendingCursor = 0;
        pendingIndexGen = null;
        setPendingAttr(false);
        onComplete?.({ mounted: 0, total: 0, generation: myGen });
        return { mounted: 0, total: 0, pending: false, generation: myGen };
      }

      const forceImmediate = options.immediate === true || total <= syncInitialLimit
        || (enableFindFlush && findIsOpen(readingView()));
      const allReusable = nextPool.size === total;
      const firstCount = forceImmediate
        ? total
        : (allReusable && total <= syncReorderLimit
          ? total
          : Math.min(total, Math.max(1, options.initialBatchSize || initialBatchSize)));

      mountRange(list, 0, firstCount, nextPool);
      onBatchMounted?.({ mounted: firstCount, total, generation: myGen });

      if (firstCount < total) {
        pendingItems = list;
        pendingCursor = firstCount;
        pendingIndexGen = indexService ? indexService.getGeneration?.() : null;
        reusePool = nextPool;
        setPendingAttr(true);
        watchFindPanel();
        queueBatch(myGen);
        return { mounted: firstCount, total, pending: true, generation: myGen };
      }

      // Completed synchronously — drop pool immediately
      nextPool.clear();
      focusToRestore = null;
      pendingItems = null;
      pendingCursor = 0;
      pendingIndexGen = null;
      setPendingAttr(false);
      onComplete?.({ mounted: total, total, generation: myGen });
      return { mounted: total, total, pending: false, generation: myGen };
    };

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      renderGen += 1;
      finishRender();
      mountedByKey.clear();
      for (const cleanup of listenerCleanups.splice(0)) cleanup?.();
    };

    const listen = (target, type, handler, options) => {
      if (typeof target?.addEventListener !== "function") return;
      if (scope?.addEventListener) {
        listenerCleanups.push(scope.addEventListener(target, type, handler, options));
      } else {
        target.addEventListener(type, handler, options);
        listenerCleanups.push(() => target.removeEventListener(type, handler, options));
      }
    };

    listen(doc, "visibilitychange", () => {
      if (doc.hidden && pendingRaf?.kind === "raf") {
        cancelPendingFrame();
        queueBatch(renderGen);
      }
    });
    listen(targetWin, "focusin", event => {
      // User interaction while an off-screen focused card is still hydrating
      // must take precedence over restoring that card.
      if (focusToRestore?.element !== event.target) focusToRestore = null;
      const panel = event.target?.closest?.(findSelector);
      const root = enableFindFlush && pendingItems && readingView();
      if (panel && root?.contains?.(panel)) flushAll();
    }, { capture: true });
    if (enableFindFlush) {
      listen(targetWin, "keydown", event => {
        if ((event.metaKey || event.ctrlKey) && String(event.key || "").toLowerCase() === "f") flushAll();
      }, { capture: true });
    }

    if (scope?.addCleanup) {
      scope.addCleanup(dispose, "render:incremental-list");
    }

    return {
      render,
      flushAll,
      dispose,
      isPending: () => Boolean(!disposed && pendingItems && pendingCursor < pendingItems.length),
      getMountedCount: () => mountedByKey.size,
      getRetainedPoolSize: () => reusePool.size,
      getGeneration: () => renderGen,
      getStats: () => ({ ...stats, mounted: mountedByKey.size, retainedPool: reusePool.size, pending: Boolean(pendingItems) })
    };
  };

  const api = Object.freeze({
    version: MEDIA_RENDER_VERSION,
    createListRenderer
  });

  if (typeof window !== "undefined") {
    if (!window.__mediaLibraryRender || window.__mediaLibraryRender.version !== MEDIA_RENDER_VERSION) {
      window.__mediaLibraryRender = api;
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      MEDIA_RENDER_VERSION,
      createListRenderer
    };
  }
})();

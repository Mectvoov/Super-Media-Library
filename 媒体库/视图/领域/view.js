// Shared media domain rules and in-process write coordinator.
// NOTE: This in-memory coordinator serializes concurrent writes within a single
// Obsidian client process only. It does NOT provide cross-device synchronization
// (e.g., iCloud Drive / Obsidian Sync / Git conflicts) or OS-level atomic
// multi-file transactions. All commands must still validate latest frontmatter.
(() => {
  const DOMAIN_VERSION = 3;

  const createMediaLibraryDomain = (deps = {}) => {
    const AsyncLocalStorageCtor = deps.AsyncLocalStorage
      || (typeof require === "function"
        ? (() => {
            try { return require("node:async_hooks").AsyncLocalStorage; }
            catch { return null; }
          })()
        : null);
    const lockStorage = AsyncLocalStorageCtor ? new AsyncLocalStorageCtor() : null;

    const progressConfigs = Object.freeze({
      book: Object.freeze({ field: "current_page", totalField: "page_count", unit: "页", historyUnit: "page", step: 1 }),
      series: Object.freeze({ field: "current_episode", totalField: "episode_count", unit: "集", historyUnit: "episode", step: 1 }),
      movie: Object.freeze({ field: "current_minutes", totalField: "runtime_minutes", unit: "分", historyUnit: "minute", step: 10 }),
      game: Object.freeze({ field: "progress_percent", totalField: null, unit: "%", historyUnit: "percent", step: 5, fixedTotal: 100 }),
      music: Object.freeze({ field: "progress_percent", totalField: null, unit: "%", historyUnit: "percent", step: 5, fixedTotal: 100 })
    });

    const numberFrom = value => {
      if (typeof value === "number") return Number.isFinite(value) ? value : 0;
      const match = String(value ?? "").replaceAll(",", "").match(/\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : 0;
    };

    const experienceIndexFrom = value => Math.max(1, Math.round(numberFrom(value)) || 1);

    const formatFor = (page, typeController) => {
      const explicit = String(page?.media_format || "");
      if (progressConfigs[explicit]) return explicit;
      const inferred = typeController?.progressType?.(page);
      if (progressConfigs[inferred]) return inferred;
      const type = String(page?.media_type || "");
      if (["book", "movie", "game", "music"].includes(type)) return type;
      if (["tv", "anime", "short_drama"].includes(type)) return "series";
      if (Number(page?.episode_count || 0) > 0 || Number(page?.current_episode || 0) > 0) return "series";
      if (Number(page?.runtime_minutes || 0) > 0 || Number(page?.current_minutes || 0) > 0) return "movie";
      return type === "documentary" ? "movie" : "series";
    };

    const cloneValue = value => {
      if (value === undefined) return undefined;
      if (value === null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(cloneValue);
      return JSON.parse(JSON.stringify(value));
    };

    const valuesEqual = (left, right) => {
      if (left === right) return true;
      if (left === undefined || right === undefined) return false;
      return JSON.stringify(left) === JSON.stringify(right);
    };

    const snapshotField = (frontmatter, field) => ({
      exists: Object.prototype.hasOwnProperty.call(frontmatter, field),
      value: cloneValue(frontmatter[field])
    });

    const restoreField = (frontmatter, field, snapshot) => {
      if (snapshot.exists) frontmatter[field] = cloneValue(snapshot.value);
      else delete frontmatter[field];
    };

    const createCodedError = (code, message, extra = {}) => {
      const err = new Error(message);
      err.code = code;
      Object.assign(err, extra);
      return err;
    };

    // Per-file FIFO queues keyed by `${vaultName}:${path}`
    const queues = new Map();
    // Synchronous stack of currently executing lock keys (fallback when AsyncLocalStorage is unavailable)
    const syncHeldKeys = new Set();

    const getHeldKeys = scope => {
      const held = new Set(syncHeldKeys);
      const alsHeld = lockStorage?.getStore?.();
      if (alsHeld) for (const k of alsHeld) held.add(k);
      if (scope instanceof Set) for (const k of scope) held.add(k);
      return held;
    };

    const compareLockKeys = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

    const acquireSingle = (key, task, scope) => {
      const held = getHeldKeys(scope);
      if (held.has(key)) {
        return Promise.reject(createCodedError(
          "NESTED_LOCK_ACQUISITION",
          `检测到对同一文件锁的嵌套获取，已阻止死锁：${key}`,
          { lockKey: key }
        ));
      }
      const previous = queues.get(key) || Promise.resolve();
      const execute = () => {
        const nextHeld = new Set(held);
        nextHeld.add(key);
        const runBody = () => {
          syncHeldKeys.add(key);
          try {
            // Call inside the synchronous scope; awaiting callers in clients
            // without AsyncLocalStorage must pass nextHeld as lockScope.
            return task(nextHeld);
          } finally {
            syncHeldKeys.delete(key);
          }
        };
        return lockStorage ? lockStorage.run(nextHeld, runBody) : runBody();
      };
      const current = previous.catch(() => undefined).then(execute);
      queues.set(key, current);
      const release = () => {
        if (queues.get(key) === current) queues.delete(key);
      };
      current.then(release, release);
      return current;
    };

    const runFileWrite = (vaultName, path, task, options = {}) => {
      if (typeof task !== "function") {
        return Promise.reject(createCodedError("INVALID_TASK", "写入任务必须是函数"));
      }
      const key = `${vaultName}:${path}`;
      return acquireSingle(key, task, options.lockScope);
    };

    // Deterministic lexicographical multi-file lock acquisition prevents AB-BA deadlocks.
    const runMultiFileWrite = (vaultName, paths, task, options = {}) => {
      if (typeof task !== "function") {
        return Promise.reject(createCodedError("INVALID_TASK", "批量写入任务必须是函数"));
      }
      const uniqueSortedKeys = [...new Set((paths || []).filter(Boolean).map(p => `${vaultName}:${p}`))]
        .sort(compareLockKeys);
      if (!uniqueSortedKeys.length) {
        return Promise.resolve().then(() => task(getHeldKeys(options.lockScope)));
      }
      const held = getHeldKeys(options.lockScope);
      for (const key of uniqueSortedKeys) {
        if (held.has(key)) {
          return Promise.reject(createCodedError(
            "NESTED_LOCK_ACQUISITION",
            `检测到对文件锁的嵌套批量获取，已阻止死锁：${key}`,
            { lockKey: key, lockKeys: uniqueSortedKeys }
          ));
        }
      }
      const acquireNext = (index, currentScope) => {
        if (index >= uniqueSortedKeys.length) {
          return task(currentScope);
        }
        return acquireSingle(
          uniqueSortedKeys[index],
          nextScope => acquireNext(index + 1, nextScope),
          currentScope
        );
      };
      return acquireNext(0, options.lockScope);
    };

    // Single-file validated frontmatter transaction with CAS & guard rails.
    const updateFrontmatter = (app, file, options = {}, updater) => {
      if (typeof options === "function") {
        updater = options;
        options = {};
      }
      if (!file?.path) {
        return Promise.reject(createCodedError("FILE_NOT_FOUND", "找不到目标笔记文件"));
      }
      const vaultName = app.vault.getName();
      const executeUpdate = () => {
        let result;
        return app.fileManager.processFrontMatter(file, frontmatter => {
          const currentIndex = experienceIndexFrom(frontmatter.experience_index);
          if (options.expectedExperienceIndex !== undefined && options.expectedExperienceIndex !== null) {
            const expectedIndex = experienceIndexFrom(options.expectedExperienceIndex);
            if (currentIndex !== expectedIndex) {
              throw createCodedError(
                "STALE_EXPERIENCE_INDEX",
                "作品已切换到其他体验次数，请刷新后重试",
                { expectedExperienceIndex: expectedIndex, actualExperienceIndex: currentIndex }
              );
            }
          }
          if (options.expectedMediaFormat) {
            const actualFormat = formatFor(frontmatter, options.typeController);
            if (actualFormat !== options.expectedMediaFormat) {
              throw createCodedError(
                "MEDIA_FORMAT_MISMATCH",
                "作品记录方式已变更，请刷新后重试",
                { expectedMediaFormat: options.expectedMediaFormat, actualMediaFormat: actualFormat }
              );
            }
          }
          const currentStatus = String(frontmatter.status || "");
          if (options.expectedStatus !== undefined && currentStatus !== options.expectedStatus) {
            throw createCodedError(
              "STATUS_CONFLICT",
              "作品状态已变更，请刷新后重试",
              { expectedStatus: options.expectedStatus, actualStatus: currentStatus }
            );
          }
          if (Array.isArray(options.allowedStatuses) && !options.allowedStatuses.includes(currentStatus)) {
            throw createCodedError(
              "STATUS_CONFLICT",
              `当前状态“${currentStatus || "未设置"}”不允许执行此操作`,
              { allowedStatuses: [...options.allowedStatuses], actualStatus: currentStatus }
            );
          }
          if (options.expectedFields && typeof options.expectedFields === "object") {
            for (const [field, expected] of Object.entries(options.expectedFields)) {
              if (!valuesEqual(frontmatter[field], expected)) {
                throw createCodedError(
                  "CAS_CONFLICT",
                  `字段 ${field} 已被其他操作修改，请刷新后重试`,
                  { field, expected: cloneValue(expected), actual: cloneValue(frontmatter[field]) }
                );
              }
            }
          }
          result = updater?.(frontmatter);
          if (!options.allowIndexDecrement && Object.prototype.hasOwnProperty.call(frontmatter, "experience_index")) {
            const nextIndex = experienceIndexFrom(frontmatter.experience_index);
            if (nextIndex < currentIndex) {
              frontmatter.experience_index = currentIndex;
              throw createCodedError(
                "INDEX_REGRESSION_BLOCKED",
                "禁止将体验次数倒退到更早次数",
                { previousIndex: currentIndex, attemptedIndex: nextIndex }
              );
            }
          }
        }).then(() => result);
      };

      if (options.skipLock) return executeUpdate();
      return api.runFileWrite(vaultName, file.path, executeUpdate, { lockScope: options.lockScope });
    };

    // Multi-file transactional batch with deterministic lock order and conditional CAS rollback.
    const applyFrontmatterBatch = async (app, changes, options = {}) => {
      const list = Array.isArray(changes) ? changes : [];
      if (!list.length) return { applied: 0 };
      const vaultName = app.vault.getName();
      const failureLabel = options.failureLabel || "批量保存失败";
      const checkHint = options.checkHint || "相关属性";
      const paths = list.map(change => change?.file?.path).filter(Boolean);

      return api.runMultiFileWrite(vaultName, paths, async () => {
        const attempted = [];
        try {
          for (const change of list) {
            if (!change?.file?.path) {
              throw createCodedError("FILE_NOT_FOUND", `找不到目标文件：${change?.label || "未知"}`);
            }
            const trackedFields = Array.isArray(change.fields)
              ? change.fields
              : (change.field ? [change.field] : []);
            const entry = { change, fields: {} };
            let mutated = false;
            try {
              await app.fileManager.processFrontMatter(change.file, frontmatter => {
                if (typeof change.validate === "function") change.validate(frontmatter);
                for (const field of trackedFields) {
                  entry.fields[field] = { before: snapshotField(frontmatter, field), after: null };
                }
                change.update(frontmatter);
                mutated = true;
                for (const field of trackedFields) {
                  entry.fields[field].after = snapshotField(frontmatter, field);
                }
              });
            } catch (error) {
              if (mutated) attempted.push(entry);
              throw error;
            }
            attempted.push(entry);
          }
          return { applied: attempted.length };
        } catch (error) {
          const conflicts = [];
          const rollbackFailures = [];
          for (const entry of [...attempted].reverse()) {
            const label = entry.change.label || entry.change.file.path;
            try {
              await app.fileManager.processFrontMatter(entry.change.file, frontmatter => {
                for (const [field, snap] of Object.entries(entry.fields)) {
                  const current = snapshotField(frontmatter, field);
                  const expectedAfter = snap.after;
                  const matchesAfter = expectedAfter
                    && current.exists === expectedAfter.exists
                    && valuesEqual(current.value, expectedAfter.value);
                  if (!matchesAfter) {
                    conflicts.push({
                      path: entry.change.file.path,
                      label,
                      field,
                      reason: "CONCURRENT_MODIFICATION"
                    });
                    continue;
                  }
                  restoreField(frontmatter, field, snap.before);
                }
              });
            } catch (rollbackError) {
              rollbackFailures.push({
                path: entry.change.file.path,
                label,
                error: rollbackError
              });
              console.error(`恢复「${label}」失败`, rollbackError);
            }
          }

          const wrapped = createCodedError("BATCH_WRITE_FAILED", failureLabel, {
            cause: error,
            conflicts,
            rollbackFailures
          });
          const unresolvedLabels = [
            ...conflicts.map(c => `${c.label}（${c.field} 存在并发新修改，已保留新值）`),
            ...rollbackFailures.map(f => `${f.label}（恢复写入失败）`)
          ];
          const reasonPrefix = error?.userMessage || failureLabel;
          wrapped.userMessage = unresolvedLabels.length
            ? `${reasonPrefix}，部分项目未能自动撤销：${unresolvedLabels.join("、")}。请检查${checkHint}`
            : `${reasonPrefix}，本次修改已全部撤销`;
          throw wrapped;
        }
      }, { lockScope: options.lockScope });
    };

    const saveReflection = (app, file, next, expected) => {
      if (!file?.path?.startsWith("媒体库/记录/") || file.extension !== "md") {
        return Promise.reject(new Error("只能在体验记录中保存心得"));
      }
      return api.runFileWrite(app.vault.getName(), file.path, () => app.fileManager.processFrontMatter(file, fm => {
        if (fm.note_type !== "media_experience") throw new Error("当前文件不是体验记录");
        if (String(fm.reflection || "") !== expected) throw new Error("心得已在其他窗口修改，请重新打开记录后合并内容");
        fm.reflection = next;
      }));
    };

    const api = {
      version: DOMAIN_VERSION,
      progressConfigs,
      numberFrom,
      experienceIndexFrom,
      formatFor,
      cloneValue,
      valuesEqual,
      snapshotField,
      restoreField,
      runFileWrite,
      runMultiFileWrite,
      updateFrontmatter,
      applyFrontmatterBatch,
      saveReflection,
      createMediaLibraryDomain,
      _debugQueueSize: () => queues.size,
      _debugHeldSize: () => syncHeldKeys.size
    };
    return api;
  };

  if (typeof window !== "undefined") {
    if (!window.__mediaLibraryDomain || window.__mediaLibraryDomain.version !== DOMAIN_VERSION) {
      window.__mediaLibraryDomain = createMediaLibraryDomain();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { DOMAIN_VERSION, createMediaLibraryDomain };
  }
})();

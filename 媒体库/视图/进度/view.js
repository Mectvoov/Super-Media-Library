// Shared ProgressCommandService: unified incremental and absolute progress commands
// for both Homepage and Detail views. All reads, clamping, status/index/format checks,
// and date preservation execute against the latest persisted frontmatter inside
// domain.runFileWrite, with conditional CAS rollback support.
(() => {
  const PROGRESS_VERSION = 1;

  const createProgressCommandService = () => {
    const numberFrom = value => {
      if (typeof value === "number") return Number.isFinite(value) ? value : 0;
      const match = String(value ?? "").replaceAll(",", "").match(/\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : 0;
    };

    const experienceIndexFrom = value => Math.max(1, Math.round(numberFrom(value)) || 1);

    const dateText = value => {
      if (!value) return "";
      if (typeof value.toFormat === "function") return value.toFormat("yyyy-MM-dd");
      const match = String(value).match(/\d{4}-\d{2}-\d{2}/);
      return match ? match[0] : "";
    };

    const localToday = () => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    };

    const createCodedError = (code, message, extra = {}) => {
      const err = new Error(message);
      err.code = code;
      err.userMessage = message;
      Object.assign(err, extra);
      return err;
    };

    const readProgressFromFrontmatter = (domain, frontmatter, typeController) => {
      const format = domain.formatFor(frontmatter, typeController);
      const config = domain.progressConfigs[format];
      if (!config) return null;
      const total = config.fixedTotal ?? Math.max(0, Math.round(numberFrom(frontmatter[config.totalField])));
      const rawCurrent = Math.max(0, Math.round(numberFrom(frontmatter[config.field])));
      const known = total > 0;
      return {
        ...config,
        format,
        current: known ? Math.min(rawCurrent, total) : rawCurrent,
        total,
        known
      };
    };

    const validateGuards = ({ domain, frontmatter, expectedExperienceIndex, expectedFormat, expectedStatus, allowedStatuses, allowReopenFromCompleted, typeController }) => {
      const actualIndex = experienceIndexFrom(frontmatter.experience_index);
      if (expectedExperienceIndex !== undefined && expectedExperienceIndex !== null) {
        const expectedIdx = experienceIndexFrom(expectedExperienceIndex);
        if (actualIndex !== expectedIdx) {
          throw createCodedError(
            "STALE_EXPERIENCE_INDEX",
            "作品已切换到下一次体验，请刷新页面后重试",
            { expectedExperienceIndex: expectedIdx, actualExperienceIndex: actualIndex }
          );
        }
      }

      const actualFormat = domain.formatFor(frontmatter, typeController);
      if (expectedFormat && actualFormat !== expectedFormat) {
        throw createCodedError(
          "MEDIA_FORMAT_MISMATCH",
          "作品记录方式已变更，请刷新页面后重试",
          { expectedFormat, actualFormat }
        );
      }

      const actualStatus = String(frontmatter.status || "");
      if (Array.isArray(allowedStatuses) && !allowedStatuses.includes(actualStatus)) {
        throw createCodedError(
          "STATUS_CONFLICT",
          `作品当前状态为“${actualStatus || "未设置"}”，请刷新页面后重试`,
          { actualStatus, allowedStatuses: [...allowedStatuses] }
        );
      }

      // Stale active/pending control must never mutate a work that was paused, abandoned, or completed elsewhere
      if (expectedStatus !== undefined && expectedStatus !== null) {
        if ((actualStatus === "暂停" || actualStatus === "弃置") && expectedStatus !== actualStatus) {
          throw createCodedError(
            "STATUS_CONFLICT",
            `作品状态已变更为“${actualStatus}”，请刷新页面后重试`,
            { expectedStatus, actualStatus }
          );
        }
        if (actualStatus === "已完成" && expectedStatus !== "已完成") {
          throw createCodedError(
            "STATUS_CONFLICT",
            "作品已在其他窗口标记为已完成，请刷新页面后重试",
            { expectedStatus, actualStatus }
          );
        }
        if (actualStatus === "待体验" && expectedStatus === "进行中") {
          throw createCodedError(
            "STATUS_CONFLICT",
            "作品已退回待体验状态，请刷新页面后重试",
            { expectedStatus, actualStatus }
          );
        }
      }

      return { actualIndex, actualFormat, actualStatus, canReopen: actualStatus === "已完成" && expectedStatus === "已完成" && Boolean(allowReopenFromCompleted) };
    };

    const captureSnapshots = (domain, frontmatter, fields) => {
      const snap = {};
      for (const field of fields) snap[field] = domain.snapshotField(frontmatter, field);
      return snap;
    };

    /**
     * Conditional CAS rollback: restores ONLY fields whose current persisted value still
     * equals the value written by this transaction, never clobbering newer concurrent edits.
     */
    const conditionalRollback = async (app, domain, file, beforeSnapshot, afterSnapshot) => {
      if (!file || !beforeSnapshot || !afterSnapshot) return { restored: [], conflicts: [] };
      const restored = [];
      const conflicts = [];
      await domain.runFileWrite(app.vault.getName(), file.path, () => app.fileManager.processFrontMatter(file, frontmatter => {
        for (const [field, expectedAfter] of Object.entries(afterSnapshot)) {
          const current = domain.snapshotField(frontmatter, field);
          const matchesAfter = expectedAfter
            && current.exists === expectedAfter.exists
            && domain.valuesEqual(current.value, expectedAfter.value);
          if (!matchesAfter) {
            conflicts.push(field);
            continue;
          }
          domain.restoreField(frontmatter, field, beforeSnapshot[field]);
          restored.push(field);
        }
      }));
      return { restored, conflicts };
    };

    /**
     * Incremental progress step (+/- delta) computed strictly from latest persisted frontmatter.
     */
    const stepProgress = async ({
      app,
      domain,
      workFile,
      delta,
      expectedExperienceIndex,
      expectedFormat,
      expectedStatus,
      allowedStatuses,
      allowReopenFromCompleted = false,
      recordActivity = true,
      fillMissingStartDate = false,
      typeController,
      today
    }) => {
      if (!workFile) throw createCodedError("FILE_NOT_FOUND", "找不到目标作品文件");
      const nowStr = today || localToday();
      const stepDelta = Math.round(Number(delta) || 0);
      let out = null;

      await domain.runFileWrite(app.vault.getName(), workFile.path, () => app.fileManager.processFrontMatter(workFile, frontmatter => {
        const { actualIndex, actualStatus, canReopen } = validateGuards({
          domain, frontmatter, expectedExperienceIndex, expectedFormat, expectedStatus, allowedStatuses, allowReopenFromCompleted, typeController
        });
        const latest = readProgressFromFrontmatter(domain, frontmatter, typeController);
        if (!latest) throw createCodedError("UNSUPPORTED_FORMAT", "当前作品不支持进度调整");

        const stepped = Math.max(0, latest.current + stepDelta);
        const nextCurrent = latest.known ? Math.min(latest.total, stepped) : stepped;
        const changed = nextCurrent !== latest.current;
        const reopened = changed && canReopen && latest.known && nextCurrent < latest.total;

        const trackedFields = [latest.field, "status", "started_at", "finished_at", "last_activity_at", "experience_index"];
        const beforeSnapshot = captureSnapshots(domain, frontmatter, trackedFields);

        if (changed) {
          frontmatter[latest.field] = nextCurrent;
          if (recordActivity) frontmatter.last_activity_at = nowStr;
          if (fillMissingStartDate && !dateText(frontmatter.started_at)) {
            frontmatter.started_at = nowStr;
          }
          if (reopened) {
            frontmatter.status = "进行中";
            frontmatter.finished_at = null;
          }
        }

        const afterSnapshot = captureSnapshots(domain, frontmatter, trackedFields);
        out = {
          changed,
          reopened,
          saved: { ...latest, current: nextCurrent },
          status: String(frontmatter.status || actualStatus),
          startedAt: dateText(frontmatter.started_at),
          finishedAt: dateText(frontmatter.finished_at),
          experienceIndex: actualIndex,
          beforeSnapshot,
          afterSnapshot
        };
      }));

      return out;
    };

    /**
     * Explicit absolute-value progress edit (manual number input or current/total input).
     * Revalidates latest total, index, status, and format inside the write transaction,
     * with optional CAS check on expectedBaseProgress for stale-edit conflict detection.
     */
    const setProgress = async ({
      app,
      domain,
      workFile,
      targetCurrent,
      targetTotal,
      expectedBaseProgress,
      requireBaseMatch = false,
      expectedExperienceIndex,
      expectedFormat,
      expectedStatus,
      allowedStatuses,
      allowReopenFromCompleted = false,
      recordActivity = true,
      fillMissingStartDate = false,
      typeController,
      today
    }) => {
      if (!workFile) throw createCodedError("FILE_NOT_FOUND", "找不到目标作品文件");
      const nowStr = today || localToday();
      const rawCurrent = Math.max(0, Math.round(Number(targetCurrent) || 0));
      const hasTargetTotal = targetTotal !== undefined && targetTotal !== null;
      const rawTotal = hasTargetTotal ? Math.max(0, Math.round(Number(targetTotal) || 0)) : null;
      let out = null;

      await domain.runFileWrite(app.vault.getName(), workFile.path, () => app.fileManager.processFrontMatter(workFile, frontmatter => {
        const { actualIndex, actualStatus, canReopen } = validateGuards({
          domain, frontmatter, expectedExperienceIndex, expectedFormat, expectedStatus, allowedStatuses, allowReopenFromCompleted, typeController
        });
        const latest = readProgressFromFrontmatter(domain, frontmatter, typeController);
        if (!latest) throw createCodedError("UNSUPPORTED_FORMAT", "当前作品不支持进度编辑");

        if (requireBaseMatch && expectedBaseProgress !== undefined && expectedBaseProgress !== null) {
          const base = Math.max(0, Math.round(Number(expectedBaseProgress) || 0));
          if (latest.current !== base) {
            throw createCodedError(
              "STALE_PROGRESS_CONFLICT",
              `进度已在其他窗口更新为 ${latest.current}${latest.unit}，请确认后再修改`,
              { expectedBaseProgress: base, actualProgress: latest.current, actualTotal: latest.total }
            );
          }
        }

        const effectiveTotal = latest.fixedTotal ?? (hasTargetTotal && latest.totalField ? rawTotal : latest.total);
        const effectiveKnown = latest.fixedTotal ? true : effectiveTotal > 0;
        const clampedCurrent = effectiveKnown ? Math.min(rawCurrent, effectiveTotal) : rawCurrent;
        const totalChanged = Boolean(hasTargetTotal && latest.totalField && effectiveTotal !== latest.total);
        const changed = clampedCurrent !== latest.current || totalChanged;
        const reopened = changed && canReopen && effectiveKnown && clampedCurrent < effectiveTotal;

        const trackedFields = [latest.field, ...(latest.totalField ? [latest.totalField] : []), "status", "started_at", "finished_at", "last_activity_at", "experience_index"];
        const beforeSnapshot = captureSnapshots(domain, frontmatter, trackedFields);

        if (changed) {
          if (totalChanged && latest.totalField) frontmatter[latest.totalField] = effectiveTotal;
          frontmatter[latest.field] = clampedCurrent;
          if (recordActivity) frontmatter.last_activity_at = nowStr;
          if (fillMissingStartDate && !dateText(frontmatter.started_at)) {
            frontmatter.started_at = nowStr;
          }
          if (reopened) {
            frontmatter.status = "进行中";
            frontmatter.finished_at = null;
          }
        }

        const afterSnapshot = captureSnapshots(domain, frontmatter, trackedFields);
        out = {
          changed,
          reopened,
          saved: { ...latest, current: clampedCurrent, total: effectiveTotal, known: effectiveKnown },
          status: String(frontmatter.status || actualStatus),
          startedAt: dateText(frontmatter.started_at),
          finishedAt: dateText(frontmatter.finished_at),
          experienceIndex: actualIndex,
          beforeSnapshot,
          afterSnapshot
        };
      }));

      return out;
    };

    return {
      version: PROGRESS_VERSION,
      readProgressFromFrontmatter,
      stepProgress,
      setProgress,
      conditionalRollback,
      createProgressCommandService
    };
  };

  if (typeof window !== "undefined") {
    if (!window.__mediaLibraryProgress || window.__mediaLibraryProgress.version !== PROGRESS_VERSION) {
      window.__mediaLibraryProgress = createProgressCommandService();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { PROGRESS_VERSION, createProgressCommandService };
  }
})();

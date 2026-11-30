// Shared ExperienceHistoryService: single source of truth for locating, validating,
// creating, updating, finalizing, and reopening experience history records.
// Prevents duplicate creation, simultaneous completion races, cross-directory same-name
// collisions, and metadata-cache lag issues while preserving all existing records and metadata.
(() => {
  const HISTORY_VERSION = 3;

  const EXPERIENCE_NOUNS = Object.freeze({
    book: "阅读",
    tv: "观看",
    movie: "观看",
    anime: "观看",
    game: "游玩",
    variety: "观看",
    documentary: "观看",
    short_drama: "观看",
    music: "收听"
  });

  const createExperienceHistoryService = () => {
    // Vault-scoped in-memory map: `${vaultName}:${workPath}:${index}` -> recordFilePath
    // Bridges Obsidian's asynchronous metadataCache delay immediately after vault.create().
    const recentRecordPaths = new Map();
    // Bounded per-work status-transition coordinator (view-independent, holds zero DOM references).
    const pendingTransitions = new Map();
    const transitionSeqs = new Map();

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

    const stripMd = p => String(p || "").replace(/\.md$/i, "");

    const linkTarget = value => {
      const raw = value?.path ?? String(value || "");
      return raw.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].replace(/\.md$/i, "").trim();
    };

    // Deterministic 8-char FNV-1a hex hash of the full vault-relative work path
    // used ONLY when a collision occurs at the primary legacy filename.
    const pathHash = workPath => {
      let hash = 0x811c9dc5;
      const str = String(workPath || "");
      for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
      }
      return (hash >>> 0).toString(16).padStart(8, "0");
    };

    const sanitizeFileBase = name => String(name || "未命名作品").replace(/[\\/:*?"<>|#\[\]]/g, "-");

    const workBasenameFromPath = workPath => {
      const clean = stripMd(workPath);
      const parts = clean.split("/");
      return parts[parts.length - 1] || clean;
    };

    // Strict work-identity match: avoids false positives across different subdirectories
    // that happen to share the same basename.
    const workLinkMatchesPath = (app, workLinkValue, recordFilePath, targetWorkPath) => {
      const target = linkTarget(workLinkValue);
      if (!target || !targetWorkPath) return false;
      const targetNoExt = stripMd(targetWorkPath);
      // Full vault-relative path match (explicit & unambiguous)
      if (target.includes("/")) {
        return target === targetNoExt || `${target}.md` === targetWorkPath;
      }
      // Short wikilink (legacy records): resolve via Obsidian metadataCache if available
      const resolved = app?.metadataCache?.getFirstLinkpathDest?.(target, recordFilePath || "");
      if (resolved?.path) {
        return resolved.path === targetWorkPath;
      }
      // Fallback only if no ambiguity exists among works in vault
      const targetBase = workBasenameFromPath(targetWorkPath);
      if (target !== targetBase) return false;
      const sameBasenameWorks = (app?.vault?.getMarkdownFiles?.() || [])
        .filter(f => f.path.startsWith("媒体库/作品/") && stripMd(f.path).split("/").pop() === targetBase);
      return sameBasenameWorks.length <= 1;
    };

    const experienceBelongsToWork = (app, file, frontmatter, workPath) => {
      if (!frontmatter || frontmatter.note_type !== "media_experience") return false;
      return workLinkMatchesPath(app, frontmatter.work, file?.path || "", workPath);
    };

    const readPersistedFrontmatter = async (app, file, domain) => {
      if (!file) return null;
      const run = () => {
        let snap = null;
        return app.fileManager.processFrontMatter(file, fm => {
          snap = JSON.parse(JSON.stringify(fm));
        }).then(() => snap);
      };
      if (domain?.runFileWrite && file.path) {
        return domain.runFileWrite(app.vault.getName(), file.path, run);
      }
      return run();
    };

    const ensureFolder = async (app, folderPath) => {
      let current = "";
      for (const part of String(folderPath || "").split("/").filter(Boolean)) {
        current = current ? `${current}/${part}` : part;
        if (!app.vault.getAbstractFileByPath(current)) {
          try {
            await app.vault.createFolder(current);
          } catch (error) {
            if (!app.vault.getAbstractFileByPath(current)) throw error;
          }
        }
      }
    };

    const recordKey = (vaultName, workPath, index) => `${vaultName}:${workPath}:${index}`;

    const historyLockKey = (workPath, index) => `__history__:${workPath}:${index}`;

    // Synchronous cache-assisted lookup (for fast UI rendering in 作品头图).
    const findExperienceFileSync = (app, workPath, index) => {
      const idx = experienceIndexFrom(index);
      const vaultName = app.vault.getName();
      const cachedPath = recentRecordPaths.get(recordKey(vaultName, workPath, idx));
      if (cachedPath) {
        const cachedFile = app.vault.getAbstractFileByPath(cachedPath);
        if (cachedFile && cachedFile.extension === "md") return cachedFile;
        recentRecordPaths.delete(recordKey(vaultName, workPath, idx));
      }
      const files = app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/"));
      return files.find(file => {
        const fm = app.metadataCache.getFileCache(file)?.frontmatter;
        return fm
          && experienceIndexFrom(fm.experience_index) === idx
          && experienceBelongsToWork(app, file, fm, workPath);
      }) || null;
    };

    // Async authoritative lookup that survives metadataCache lag by checking
    // recentRecordPaths, metadataCache, AND persisted frontmatter of candidate paths.
    const findExperienceFileAuthoritative = async (app, workPath, index, candidateFolders = [], domain = null) => {
      const idx = experienceIndexFrom(index);
      const vaultName = app.vault.getName();
      const key = recordKey(vaultName, workPath, idx);

      const checkFileOwnership = async file => {
        if (!file || file.extension !== "md") return false;
        const cachedFm = app.metadataCache.getFileCache(file)?.frontmatter;
        if (cachedFm?.note_type === "media_experience") {
          return experienceIndexFrom(cachedFm.experience_index) === idx
            && experienceBelongsToWork(app, file, cachedFm, workPath);
        }
        // metadataCache may be lagging for a freshly created file -> read persisted frontmatter
        try {
          const persisted = await readPersistedFrontmatter(app, file, domain);
          return Boolean(persisted
            && persisted.note_type === "media_experience"
            && experienceIndexFrom(persisted.experience_index) === idx
            && experienceBelongsToWork(app, file, persisted, workPath));
        } catch {
          return false;
        }
      };

      const cachedPath = recentRecordPaths.get(key);
      if (cachedPath) {
        const f = app.vault.getAbstractFileByPath(cachedPath);
        if (f && await checkFileOwnership(f)) return f;
        recentRecordPaths.delete(key);
      }

      // Scan metadataCache-indexed records first
      const allRecords = app.vault.getMarkdownFiles().filter(f => f.path.startsWith("媒体库/记录/"));
      for (const file of allRecords) {
        const fm = app.metadataCache.getFileCache(file)?.frontmatter;
        if (fm?.note_type === "media_experience"
          && experienceIndexFrom(fm.experience_index) === idx
          && experienceBelongsToWork(app, file, fm, workPath)) {
          recentRecordPaths.set(key, file.path);
          return file;
        }
      }

      // Fallback for unindexed freshly-created records at deterministic candidate paths
      const safeName = sanitizeFileBase(workBasenameFromPath(workPath));
      const hash = pathHash(workPath);
      const foldersToProbe = [...new Set(candidateFolders.filter(Boolean))];
      for (const folder of foldersToProbe) {
        for (const path of [
          `${folder}/${safeName} · 第${idx}次.md`,
          `${folder}/${safeName} [${hash}] · 第${idx}次.md`
        ]) {
          const f = app.vault.getAbstractFileByPath(path);
          if (f && await checkFileOwnership(f)) {
            recentRecordPaths.set(key, f.path);
            return f;
          }
        }
      }

      // Last-resort check of any uncached record file whose basename mentions 第<idx>次
      for (const file of allRecords) {
        if (app.metadataCache.getFileCache(file)?.frontmatter) continue;
        if (!file.basename.includes(`第${idx}次`)) continue;
        if (await checkFileOwnership(file)) {
          recentRecordPaths.set(key, file.path);
          return file;
        }
      }

      return null;
    };

    const createExperienceContent = (workMeta, data) => {
      const label = EXPERIENCE_NOUNS[workMeta.mediaType] || "体验";
      const workNoExt = stripMd(workMeta.workPath);
      const title = workMeta.title || workBasenameFromPath(workMeta.workPath);
      const rating = numberFrom(data.experience_rating);
      return [
        "---",
        "note_type: media_experience",
        `work: ${JSON.stringify(`[[${workNoExt}|${title}]]`)}`,
        `experience_index: ${data.experience_index}`,
        `record_state: ${data.record_state || "ended"}`,
        `result: ${data.result}`,
        `record_origin: ${data.record_origin}`,
        `date_certainty: ${data.date_certainty}`,
        `year_verified: ${data.year_verified}`,
        `verified_year: ${data.verified_year || ""}`,
        `started_at: ${data.started_at || ""}`,
        `ended_at: ${data.ended_at || ""}`,
        `progress_value: ${data.progress_value}`,
        `progress_total: ${data.progress_total || ""}`,
        `progress_unit: ${data.progress_unit}`,
        `experience_rating: ${rating > 0 ? rating : "null"}`,
        `edition: ${data.edition ? JSON.stringify(String(data.edition)) : ""}`,
        "played_on: []",
        `created_at: ${data.created_at}`,
        "cssclasses:",
        "  - media-library-page",
        "---",
        "",
        `# ${title} · 第 ${data.experience_index} 次${label}`,
        "",
        `[[${workNoExt}|← 返回作品]]`,
        "",
        "## 本次记录",
        "",
        "```dataviewjs",
        'await dv.view("媒体库/视图/体验记录")',
        "```",
        "",
        ""
      ].join("\n");
    };

    const computeProgress = (domain, frontmatter, workMeta, typeController) => {
      if (workMeta.progress && typeof workMeta.progress.value === "number") {
        return workMeta.progress;
      }
      const format = workMeta.mediaFormat || domain.formatFor(frontmatter, typeController);
      const config = domain.progressConfigs[format];
      if (!config) return { value: 0, total: 0, unit: "percent" };
      const total = config.fixedTotal ?? Math.max(0, Math.round(numberFrom(frontmatter[config.totalField])));
      const value = Math.max(0, Math.round(numberFrom(frontmatter[config.field])));
      return {
        value: total > 0 ? Math.min(value, total) : value,
        total,
        unit: config.historyUnit
      };
    };

    // Resolve a collision-free path for a new record, never overwriting another work's record.
    const resolveCreateOrReuseTarget = async (app, folder, workPath, index, domain = null) => {
      const safeName = sanitizeFileBase(workBasenameFromPath(workPath));
      const hash = pathHash(workPath);
      const candidates = [
        `${folder}/${safeName} · 第${index}次.md`,
        `${folder}/${safeName} [${hash}] · 第${index}次.md`
      ];
      for (let seq = 2; seq <= 20; seq++) {
        candidates.push(`${folder}/${safeName} [${hash}-${seq}] · 第${index}次.md`);
      }

      for (const candidatePath of candidates) {
        const existing = app.vault.getAbstractFileByPath(candidatePath);
        if (!existing) {
          return { action: "create", path: candidatePath, file: null };
        }
        // Validate existing file ownership directly from persisted frontmatter
        const fm = await readPersistedFrontmatter(app, existing, domain);
        if (fm?.note_type === "media_experience"
          && experienceIndexFrom(fm.experience_index) === index
          && experienceBelongsToWork(app, existing, fm, workPath)) {
          return { action: "reuse", path: candidatePath, file: existing };
        }
        // Belongs to a DIFFERENT work (or non-matching index) -> NEVER overwrite, continue to next candidate
      }
      throw new Error(`无法为「${workPath}」第 ${index} 次体验分配不冲突的记录路径`);
    };

    const isAlreadyExistsError = err => /already exists|EEXIST/i.test(String(err?.message || err || ""));

    /**
     * Serialized, idempotent, collision-safe upsert of an experience history snapshot.
     */
    const upsertExperienceSnapshot = async ({
      app,
      domain,
      workFile,
      workPath,
      workTitle,
      mediaType,
      mediaFormat,
      frontmatter,
      result,
      options = {},
      typeController
    }) => {
      const resolvedWorkPath = workPath || workFile?.path;
      if (!resolvedWorkPath) throw new Error("缺少作品路径，无法保存体验历史");
      const vaultName = app.vault.getName();
      const index = experienceIndexFrom(frontmatter.experience_index);
      const today = typeof options.now === "function" ? options.now() : (options.today || localToday());
      const workMeta = {
        workPath: resolvedWorkPath,
        title: workTitle || frontmatter.title || workBasenameFromPath(resolvedWorkPath),
        mediaType: mediaType || frontmatter.media_type || "",
        mediaFormat: mediaFormat || frontmatter.media_format || "",
        progress: options.progress
      };

      return domain.runFileWrite(vaultName, historyLockKey(resolvedWorkPath, index), async () => {
        // Optional guard against late completion overwriting a newer reopen
        if (options.verifyWorkEnded && workFile) {
          const latestWork = await readPersistedFrontmatter(app, workFile, domain);
          const expectedStatus = result === "abandoned" ? "弃置" : "已完成";
          if (!latestWork
            || experienceIndexFrom(latestWork.experience_index) !== index
            || String(latestWork.status || "") !== expectedStatus) {
            return null;
          }
        }

        const progress = computeProgress(domain, frontmatter, workMeta, typeController);
        const endedAt = dateText(frontmatter.finished_at)
          || (result === "abandoned" ? today : "");
        const startedAt = dateText(frontmatter.started_at);
        const originFallback = options.origin || frontmatter.current_experience_origin
          || (Object.prototype.hasOwnProperty.call(frontmatter, "experience_index") ? "tracked" : "migrated");
        const candidateYear = originFallback !== "migrated" && /^\d{4}/.test(endedAt) ? endedAt.slice(0, 4) : "待确认";
        const candidateFolder = `媒体库/记录/${candidateYear}`;

        let file = await findExperienceFileAuthoritative(app, resolvedWorkPath, index, [
          candidateFolder,
          endedAt ? `媒体库/记录/${endedAt.slice(0, 4)}` : "",
          "媒体库/记录/待确认"
        ], domain);
        let createdFile = false;

        if (!file) {
          await ensureFolder(app, candidateFolder);
          for (let attempt = 0; attempt < 3; attempt++) {
            const target = await resolveCreateOrReuseTarget(app, candidateFolder, resolvedWorkPath, index, domain);
            if (target.action === "reuse") {
              file = target.file;
              break;
            }
            const migrated = originFallback === "migrated";
            const initData = {
              experience_index: index,
              record_state: "ended",
              result,
              record_origin: originFallback,
              date_certainty: migrated ? (endedAt ? "approximate" : "unknown") : (endedAt ? "exact" : "unknown"),
              year_verified: !migrated && Boolean(endedAt),
              verified_year: migrated ? 0 : Number(endedAt.slice(0, 4)),
              started_at: startedAt,
              ended_at: endedAt,
              progress_value: progress.value,
              progress_total: progress.total,
              progress_unit: progress.unit,
              experience_rating: frontmatter.rating,
              edition: frontmatter.edition,
              created_at: today
            };
            try {
              file = await app.vault.create(target.path, createExperienceContent(workMeta, initData));
              createdFile = true;
              break;
            } catch (createErr) {
              if (!isAlreadyExistsError(createErr) || attempt === 2) throw createErr;
              // Re-loop to inspect whether the concurrently created file belongs to this work or another
            }
          }
        }

        if (!file) throw new Error("无法创建或定位体验历史记录文件");
        recentRecordPaths.set(recordKey(vaultName, resolvedWorkPath, index), file.path);

        await domain.runFileWrite(vaultName, file.path, () => app.fileManager.processFrontMatter(file, snapshot => {
          // Hard safety invariant: NEVER overwrite a history file belonging to another work!
          if (snapshot.note_type === "media_experience" && snapshot.work) {
            if (!workLinkMatchesPath(app, snapshot.work, file.path, resolvedWorkPath)) {
              const err = new Error(`检测到历史记录归属冲突，已拒绝覆盖：${file.path}`);
              err.code = "HISTORY_WORK_MISMATCH";
              throw err;
            }
          }

          const existingOrigin = snapshot.record_origin || originFallback;
          const migrated = existingOrigin === "migrated";
          const wasReopened = snapshot.record_state === "reopened";
          const effectiveEndedAt = dateText(frontmatter.finished_at)
            || (result === "abandoned" && (createdFile || wasReopened) ? today : dateText(snapshot.ended_at));

          snapshot.note_type = "media_experience";
          snapshot.work = `[[${stripMd(resolvedWorkPath)}|${workMeta.title}]]`;
          snapshot.experience_index = index;
          snapshot.result = result;
          snapshot.record_state = "ended";
          if (!snapshot.record_origin) snapshot.record_origin = existingOrigin;

          if (options.dateChange === "started_at") {
            snapshot.started_at = startedAt || null;
          } else if (options.dateChange === "finished_at") {
            snapshot.ended_at = dateText(frontmatter.finished_at) || null;
            snapshot.date_certainty = snapshot.ended_at ? "exact" : "unknown";
            snapshot.year_verified = Boolean(snapshot.ended_at);
            snapshot.verified_year = snapshot.ended_at ? Number(snapshot.ended_at.slice(0, 4)) : null;
          } else if (createdFile || wasReopened) {
            snapshot.date_certainty = migrated && !wasReopened
              ? (effectiveEndedAt ? "approximate" : "unknown")
              : (effectiveEndedAt ? "exact" : "unknown");
            snapshot.year_verified = (!migrated || wasReopened) && Boolean(effectiveEndedAt);
            snapshot.verified_year = (!migrated || wasReopened) && effectiveEndedAt
              ? Number(effectiveEndedAt.slice(0, 4))
              : null;
            snapshot.started_at = startedAt || snapshot.started_at || null;
            snapshot.ended_at = effectiveEndedAt || null;
          }

          snapshot.progress_value = progress.value;
          snapshot.progress_total = progress.total || null;
          snapshot.progress_unit = progress.unit;
          snapshot.experience_rating = numberFrom(frontmatter.rating) > 0 ? numberFrom(frontmatter.rating) : null;
          if (!Object.prototype.hasOwnProperty.call(snapshot, "edition")) snapshot.edition = frontmatter.edition || null;
          if (!Array.isArray(snapshot.played_on)) snapshot.played_on = [];
          if (!snapshot.created_at) snapshot.created_at = today;
          // Intentionally NEVER touch snapshot.reflection!
        }));

        return file;
      });
    };

    /**
     * Atomically marks an existing experience snapshot as reopened (preserving all metadata & reflection).
     */
    const withdrawExperienceSnapshot = async ({ app, domain, workPath, index }) => {
      const vaultName = app.vault.getName();
      const idx = experienceIndexFrom(index);
      return domain.runFileWrite(vaultName, historyLockKey(workPath, idx), async () => {
        const yearNow = String(new Date().getFullYear());
        const file = await findExperienceFileAuthoritative(app, workPath, idx, [
          `媒体库/记录/${yearNow}`,
          "媒体库/记录/待确认"
        ], domain);
        if (!file) return false;
        recentRecordPaths.set(recordKey(vaultName, workPath, idx), file.path);
        await domain.runFileWrite(vaultName, file.path, () => app.fileManager.processFrontMatter(file, snapshot => {
          if (snapshot.work && !workLinkMatchesPath(app, snapshot.work, file.path, workPath)) {
            const err = new Error(`检测到历史记录归属冲突，已拒绝撤销：${file.path}`);
            err.code = "HISTORY_WORK_MISMATCH";
            throw err;
          }
          snapshot.record_state = "reopened";
        }));
        return true;
      });
    };

    /**
     * Coordinated work completion + history creation used by both Homepage and Detail views.
     * Guarantees only the single transitioning transaction creates/updates history.
     */
    const completeWorkAndRecord = async ({
      app,
      domain,
      workFile,
      page,
      expectedIndex,
      requireInProgress = true,
      requireFullProgress = false,
      typeController,
      today
    }) => {
      const vaultName = app.vault.getName();
      const nowStr = today || localToday();
      let outcome = "";
      let snapshotData = null;
      let latestProgress = null;
      let started = false;
      let finished = false;
      let completionDate = "";
      let shouldRecordDate = false;

      await domain.runFileWrite(vaultName, workFile.path, () => app.fileManager.processFrontMatter(workFile, frontmatter => {
        const actualIndex = experienceIndexFrom(frontmatter.experience_index);
        if (expectedIndex !== undefined && expectedIndex !== null && actualIndex !== experienceIndexFrom(expectedIndex)) {
          const err = new Error("作品已切换到下一次体验，请刷新后重试");
          err.code = "STALE_EXPERIENCE_INDEX";
          throw err;
        }
        const status = String(frontmatter.status || "");
        const format = domain.formatFor(frontmatter, typeController);
        const config = domain.progressConfigs[format];
        const total = config ? (config.fixedTotal ?? Math.max(0, Math.round(numberFrom(frontmatter[config.totalField])))) : 0;
        const rawCur = config ? Math.max(0, Math.round(numberFrom(frontmatter[config.field]))) : 0;
        const known = total > 0;
        const current = known ? Math.min(rawCur, total) : rawCur;
        latestProgress = { current, total, known, config, format };

        started = Boolean(dateText(frontmatter.started_at));
        finished = Boolean(dateText(frontmatter.finished_at));

        if (status === "已完成") {
          outcome = "already-completed";
          completionDate = dateText(frontmatter.finished_at);
          return;
        }
        if (requireInProgress && status !== "进行中") {
          outcome = "status-changed";
          return;
        }
        if (requireFullProgress && !(known && current >= total)) {
          outcome = "incomplete";
          return;
        }

        if (!Object.prototype.hasOwnProperty.call(frontmatter, "experience_index")
          && !frontmatter.current_experience_origin) {
          frontmatter.current_experience_origin = "migrated";
        }
        const origin = frontmatter.current_experience_origin || "tracked";
        frontmatter.experience_index = actualIndex;
        frontmatter.status = "已完成";
        if (config && known) frontmatter[config.field] = total;

        const startedAt = dateText(frontmatter.started_at) || nowStr;
        const existingFinished = dateText(frontmatter.finished_at);
        shouldRecordDate = !existingFinished;
        completionDate = existingFinished || nowStr;
        if (!started) frontmatter.started_at = startedAt;
        if (!existingFinished) frontmatter.finished_at = completionDate;
        frontmatter.last_activity_at = dateText(frontmatter.last_activity_at) || completionDate;

        started = true;
        finished = true;
        outcome = "transitioned";
        snapshotData = {
          frontmatter: JSON.parse(JSON.stringify(frontmatter)),
          origin,
          format,
          title: frontmatter.title || page?.title || workBasenameFromPath(workFile.path),
          mediaType: frontmatter.media_type || page?.media_type || ""
        };
      }));

      let historyFile = null;
      let historyError = null;
      if (outcome === "transitioned" && snapshotData) {
        try {
          historyFile = await upsertExperienceSnapshot({
            app,
            domain,
            workFile,
            workPath: workFile.path,
            workTitle: snapshotData.title,
            mediaType: snapshotData.mediaType,
            mediaFormat: snapshotData.format,
            frontmatter: snapshotData.frontmatter,
            result: "completed",
            options: { origin: snapshotData.origin, today: nowStr, verifyWorkEnded: true },
            typeController
          });
        } catch (err) {
          historyError = err;
        }
      }

      return {
        outcome,
        latestProgress,
        started,
        finished,
        completionDate,
        shouldRecordDate,
        historyFile,
        historyError
      };
    };

    /**
     * View-independent, coalesced business transaction for accepted status changes
     * (e.g., Meta Bind inlineSelect changes to 已完成 / 弃置 / 进行中 / 暂停 / 待体验).
     * Holds ZERO DOM references so closing or navigating away from a view releases UI
     * resources immediately while the accepted business transaction still completes cleanly.
     */
    const reconcileStatusTransition = ({
      app,
      domain,
      workPath,
      expectedIndex,
      previousStatus = "",
      nextStatus,
      typeController = null,
      settleDelayMs = null,
      today = null
    }) => {
      if (!workPath || !nextStatus) {
        return Promise.resolve({ outcome: "invalid", status: nextStatus || "" });
      }
      const vaultName = app.vault.getName();
      const key = `${vaultName}::${workPath}`;
      const seq = (transitionSeqs.get(key) || 0) + 1;
      transitionSeqs.set(key, seq);

      // Supersede any pending settle timer for the same work so rapid toggles/reopens win cleanly.
      const prevPending = pendingTransitions.get(key);
      if (prevPending) {
        if (prevPending.timer !== null) {
          clearTimeout(prevPending.timer);
          prevPending.timer = null;
        }
        prevPending.resolveSuperseded?.();
      }

      const isLatest = () => transitionSeqs.get(key) === seq;
      const expectedIdx = expectedIndex !== undefined && expectedIndex !== null
        ? experienceIndexFrom(expectedIndex)
        : null;

      return new Promise((resolve, reject) => {
        const entry = {
          seq,
          timer: null,
          settled: false,
          resolveSuperseded: () => {
            if (entry.settled) return;
            entry.settled = true;
            if (pendingTransitions.get(key) === entry) pendingTransitions.delete(key);
            resolve({ outcome: "superseded", status: nextStatus });
          }
        };
        pendingTransitions.set(key, entry);

        const execute = async () => {
          entry.timer = null;
          if (!isLatest()) {
            entry.resolveSuperseded();
            return;
          }
          try {
            const workFile = app.vault.getAbstractFileByPath(workPath);
            if (!workFile) {
              if (!entry.settled) {
                entry.settled = true;
                if (pendingTransitions.get(key) === entry) pendingTransitions.delete(key);
                resolve({ outcome: "missing", status: nextStatus });
              }
              return;
            }

            const nowStr = today || localToday();
            const prevNorm = String(previousStatus || "");
            const nextNorm = String(nextStatus || "");
            let outcome = "noop";
            let snapshotData = null;
            let withdrawIndex = null;
            let persistedProgress = null;
            let persistedStartedAt = "";
            let persistedFinishedAt = "";
            let persistedStatus = nextNorm;
            let persistedIndex = expectedIdx;
            let missingTotal = false;

            await domain.runFileWrite(vaultName, workFile.path, () => app.fileManager.processFrontMatter(workFile, frontmatter => {
              if (!isLatest()) {
                outcome = "superseded";
                return;
              }
              const actualIndex = experienceIndexFrom(frontmatter.experience_index);
              persistedIndex = actualIndex;
              if (expectedIdx !== null && actualIndex !== expectedIdx) {
                outcome = "stale-index";
                return;
              }

              const actualStatus = String(frontmatter.status || "");
              // If another pane concurrently moved the work to a third status (neither prev nor next), respect it.
              if (actualStatus && actualStatus !== nextNorm && actualStatus !== prevNorm) {
                outcome = "concurrent-status";
                persistedStatus = actualStatus;
                return;
              }

              const format = domain.formatFor(frontmatter, typeController);
              const config = domain.progressConfigs[format];
              const total = config
                ? (config.fixedTotal ?? Math.max(0, Math.round(numberFrom(frontmatter[config.totalField]))))
                : 0;
              const knownTotal = total > 0;
              const rawCur = config ? Math.max(0, Math.round(numberFrom(frontmatter[config.field]))) : 0;

              frontmatter.status = nextNorm;
              persistedStatus = nextNorm;

              if (nextNorm === "已完成") {
                if (!Object.prototype.hasOwnProperty.call(frontmatter, "experience_index")
                  && !frontmatter.current_experience_origin) {
                  frontmatter.current_experience_origin = "migrated";
                }
                const origin = frontmatter.current_experience_origin || "tracked";
                frontmatter.experience_index = actualIndex;
                if (config && knownTotal) {
                  frontmatter[config.field] = total;
                  persistedProgress = total;
                } else {
                  if (config && !knownTotal) missingTotal = true;
                  persistedProgress = rawCur;
                }
                if (!dateText(frontmatter.finished_at)) {
                  frontmatter.finished_at = nowStr;
                }
                frontmatter.last_activity_at = nowStr;
                persistedStartedAt = dateText(frontmatter.started_at);
                persistedFinishedAt = dateText(frontmatter.finished_at);
                outcome = "completed";
                snapshotData = {
                  result: "completed",
                  frontmatter: JSON.parse(JSON.stringify(frontmatter)),
                  origin,
                  format,
                  title: frontmatter.title || workBasenameFromPath(workFile.path),
                  mediaType: frontmatter.media_type || ""
                };
                return;
              }

              if (nextNorm === "弃置") {
                if (!Object.prototype.hasOwnProperty.call(frontmatter, "experience_index")
                  && !frontmatter.current_experience_origin) {
                  frontmatter.current_experience_origin = "migrated";
                }
                const origin = frontmatter.current_experience_origin || "tracked";
                frontmatter.experience_index = actualIndex;
                frontmatter.finished_at = null;
                frontmatter.last_activity_at = nowStr;
                persistedProgress = rawCur;
                persistedStartedAt = dateText(frontmatter.started_at);
                persistedFinishedAt = "";
                outcome = "abandoned";
                snapshotData = {
                  result: "abandoned",
                  frontmatter: JSON.parse(JSON.stringify(frontmatter)),
                  origin,
                  format,
                  title: frontmatter.title || workBasenameFromPath(workFile.path),
                  mediaType: frontmatter.media_type || ""
                };
                return;
              }

              if (nextNorm === "进行中") {
                if (prevNorm === "已完成" || prevNorm === "弃置") {
                  if (prevNorm === "已完成") frontmatter.finished_at = null;
                  withdrawIndex = actualIndex;
                }
                const currentFinished = dateText(frontmatter.finished_at);
                if (currentFinished && currentFinished < nowStr) {
                  frontmatter.finished_at = null;
                }
                if (!dateText(frontmatter.started_at)) {
                  frontmatter.started_at = nowStr;
                }
                frontmatter.last_activity_at = nowStr;
                persistedProgress = rawCur;
                persistedStartedAt = dateText(frontmatter.started_at);
                persistedFinishedAt = dateText(frontmatter.finished_at);
                outcome = withdrawIndex !== null ? "reopened" : "active";
                return;
              }

              if (nextNorm === "待体验") {
                if (prevNorm === "已完成" || prevNorm === "弃置") {
                  withdrawIndex = actualIndex;
                }
                frontmatter.started_at = null;
                frontmatter.finished_at = null;
                persistedProgress = rawCur;
                persistedStartedAt = "";
                persistedFinishedAt = "";
                outcome = withdrawIndex !== null ? "reopened" : "pending";
                return;
              }

              if (nextNorm === "暂停") {
                if (prevNorm === "已完成" || prevNorm === "弃置") {
                  if (prevNorm === "已完成") frontmatter.finished_at = null;
                  withdrawIndex = actualIndex;
                }
                persistedProgress = rawCur;
                persistedStartedAt = dateText(frontmatter.started_at);
                persistedFinishedAt = dateText(frontmatter.finished_at);
                outcome = withdrawIndex !== null ? "reopened" : "paused";
              }
            }));

            let historyFile = null;
            let historyError = null;
            let withdrew = false;

            if (isLatest() && snapshotData) {
              try {
                historyFile = await upsertExperienceSnapshot({
                  app,
                  domain,
                  workFile,
                  workPath: workFile.path,
                  workTitle: snapshotData.title,
                  mediaType: snapshotData.mediaType,
                  mediaFormat: snapshotData.format,
                  frontmatter: snapshotData.frontmatter,
                  result: snapshotData.result,
                  options: { origin: snapshotData.origin, today: nowStr, verifyWorkEnded: true },
                  typeController
                });
              } catch (err) {
                historyError = err;
              }
            } else if (isLatest() && withdrawIndex !== null) {
              try {
                withdrew = await withdrawExperienceSnapshot({
                  app,
                  domain,
                  workPath: workFile.path,
                  index: withdrawIndex
                });
              } catch (err) {
                historyError = err;
              }
            }

            if (!entry.settled) {
              entry.settled = true;
              if (pendingTransitions.get(key) === entry) pendingTransitions.delete(key);
              resolve({
                outcome,
                status: persistedStatus,
                experienceIndex: persistedIndex,
                progress: persistedProgress,
                startedAt: persistedStartedAt,
                finishedAt: persistedFinishedAt,
                missingTotal,
                historyFile,
                historyError,
                withdrew
              });
            }
          } catch (error) {
            if (!entry.settled) {
              entry.settled = true;
              if (pendingTransitions.get(key) === entry) pendingTransitions.delete(key);
              reject(error);
            }
          }
        };

        // Wait past Meta Bind's debounced MetadataManager syncInterval (default 200ms) so its
        // cached frontmatter flush cannot overwrite progress/dates written by this transaction.
        const mbPlugin = app.plugins?.getPlugin?.("obsidian-meta-bind-plugin")
          || app.plugins?.plugins?.["obsidian-meta-bind-plugin"];
        const mbSyncInterval = Number(mbPlugin?.settings?.syncInterval || 0);
        const delay = settleDelayMs !== null && settleDelayMs !== undefined
          ? Math.max(0, Number(settleDelayMs) || 0)
          : (mbSyncInterval > 0 ? Math.min(1000, Math.max(260, mbSyncInterval + 80)) : 80);
        if (delay === 0) {
          void execute();
        } else {
          entry.timer = setTimeout(() => { void execute(); }, delay);
        }
      });
    };

    return {
      version: HISTORY_VERSION,
      pathHash,
      workLinkMatchesPath,
      experienceBelongsToWork,
      findExperienceFileSync,
      findExperienceFileAuthoritative,
      upsertExperienceSnapshot,
      withdrawExperienceSnapshot,
      completeWorkAndRecord,
      reconcileStatusTransition,
      _debugPendingTransitions: () => pendingTransitions.size,
      createExperienceHistoryService
    };
  };

  if (typeof window !== "undefined") {
    if (!window.__mediaLibraryHistory || window.__mediaLibraryHistory.version !== HISTORY_VERSION) {
      window.__mediaLibraryHistory = createExperienceHistoryService();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { HISTORY_VERSION, createExperienceHistoryService };
  }
})();

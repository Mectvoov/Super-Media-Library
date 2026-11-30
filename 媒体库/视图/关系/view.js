(() => {
  const RELATIONSHIP_SERVICE_VERSION = 1;

  const toArray = value => {
    if (!value) return [];
    if (Array.isArray(value)) return value;
    if (typeof value.array === "function") return value.array();
    return [value];
  };

  const linkPath = value => {
    if (!value) return "";
    if (value.path) return String(value.path).replace(/\.md$/i, "");
    return String(value)
      .replace(/^\[\[/, "")
      .replace(/\]\]$/, "")
      .split("|")[0]
      .replace(/\.md$/i, "");
  };

  const plainText = value => {
    const path = linkPath(value);
    return path ? path.split("/").pop() : "";
  };

  const matchesPage = (value, page) => {
    const target = linkPath(value);
    if (!target || !page?.file) return false;
    const pagePath = String(page.file.path || "").replace(/\.md$/i, "");
    const pageName = String(page.file.name || "");
    return target === pagePath
      || (pageName && (target === pageName || target.endsWith(`/${pageName}`)));
  };

  const linkForPage = page => `[[${page.file.name}]]`;

  const normalizeLinks = (values, matcher, formatter) => {
    const result = [];
    const seen = new Set();
    for (const value of toArray(values)) {
      const target = typeof matcher === "function" ? matcher(value) : null;
      const key = target?.file?.path || linkPath(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (target && typeof formatter === "function") {
        result.push(formatter(target));
      } else {
        const text = plainText(value);
        if (text) result.push(`[[${text}]]`);
      }
    }
    return result;
  };

  const createCodedError = (code, userMessage, extra = {}) => {
    const error = new Error(userMessage || code);
    error.code = code;
    error.userMessage = userMessage || code;
    Object.assign(error, extra);
    return error;
  };

  const createRelationshipService = () => {
    const findMatch = (list, value) => (Array.isArray(list) ? list.find(item => matchesPage(value, item)) : null);

    const setWorkSeries = async ({ app, domain, workFile, seriesGroup }) => {
      if (!workFile?.path) throw createCodedError("FILE_NOT_FOUND", "没有找到当前作品文件");
      const nextValue = seriesGroup ? linkForPage(seriesGroup) : "";
      const saved = await domain.runFileWrite(app.vault.getName(), workFile.path, async () => {
        let persisted = "";
        await app.fileManager.processFrontMatter(workFile, frontmatter => {
          frontmatter.series = nextValue;
          persisted = frontmatter.series;
        });
        return persisted;
      });
      return { series: saved };
    };

    const addDirectCollection = async ({ app, domain, workFile, collectionGroup, allGroups = [] }) => {
      if (!workFile?.path) throw createCodedError("FILE_NOT_FOUND", "没有找到当前作品文件");
      if (!collectionGroup?.file?.name) throw createCodedError("INVALID_TARGET", "无效的合集目标");
      const groupMatcher = value => findMatch(allGroups, value);
      const targetLink = linkForPage(collectionGroup);
      const saved = await domain.runFileWrite(app.vault.getName(), workFile.path, async () => {
        let persisted = [];
        await app.fileManager.processFrontMatter(workFile, frontmatter => {
          const existing = normalizeLinks(frontmatter.collections, groupMatcher, linkForPage);
          if (!existing.some(value => matchesPage(value, collectionGroup))) {
            existing.push(targetLink);
          }
          frontmatter.collections = existing;
          persisted = [...existing];
        });
        return persisted;
      });
      return { collections: saved };
    };

    const removeDirectCollection = async ({ app, domain, workFile, targetLink, allGroups = [] }) => {
      if (!workFile?.path) throw createCodedError("FILE_NOT_FOUND", "没有找到当前作品文件");
      const groupMatcher = value => findMatch(allGroups, value);
      const targetGroup = groupMatcher(targetLink);
      const targetPath = linkPath(targetLink);
      const targetPlain = plainText(targetLink);
      const matchesTarget = value => {
        if (targetGroup && matchesPage(value, targetGroup)) return true;
        const path = linkPath(value);
        return Boolean(path && (path === targetPath || plainText(value) === targetPlain));
      };
      const saved = await domain.runFileWrite(app.vault.getName(), workFile.path, async () => {
        let persisted = [];
        await app.fileManager.processFrontMatter(workFile, frontmatter => {
          const next = normalizeLinks(frontmatter.collections, groupMatcher, linkForPage)
            .filter(value => !matchesTarget(value));
          frontmatter.collections = next;
          persisted = [...next];
        });
        return persisted;
      });
      return { collections: saved };
    };

    const addRelatedWork = async ({ app, domain, sourceWork, targetWork, allWorks = [] }) => {
      if (!sourceWork?.file?.path) throw createCodedError("FILE_NOT_FOUND", "没有在媒体库中找到当前作品");
      if (!targetWork?.file?.path) throw createCodedError("INVALID_TARGET", "没有找到要关联的目标作品");
      if (sourceWork.file.path === targetWork.file.path) {
        throw createCodedError("SELF_RELATION", "不能将作品关联到自身");
      }
      const sourceFile = app.vault.getFileByPath(sourceWork.file.path);
      if (!sourceFile) throw createCodedError("FILE_NOT_FOUND", "没有找到当前作品文件");
      const targetFile = app.vault.getFileByPath(targetWork.file.path);
      if (!targetFile) throw createCodedError("FILE_NOT_FOUND", `没有找到作品文件：${targetWork.file.path}`);

      const workMatcher = value => findMatch(allWorks, value);
      let savedSourceRelated = [];
      const changes = [
        {
          file: sourceFile,
          field: "related",
          label: sourceWork.title || sourceWork.file.name,
          update: frontmatter => {
            const next = normalizeLinks(frontmatter.related, workMatcher, linkForPage)
              .filter(value => !matchesPage(value, targetWork));
            next.push(linkForPage(targetWork));
            frontmatter.related = next;
            savedSourceRelated = [...next];
          }
        },
        {
          file: targetFile,
          field: "related",
          label: targetWork.title || targetWork.file.name,
          update: frontmatter => {
            const next = normalizeLinks(frontmatter.related, workMatcher, linkForPage)
              .filter(value => !matchesPage(value, sourceWork));
            next.push(linkForPage(sourceWork));
            frontmatter.related = next;
          }
        }
      ];

      await domain.applyFrontmatterBatch(app, changes, {
        failureLabel: "相关作品保存失败",
        checkHint: "这些作品的“相关作品”属性"
      });
      return { related: savedSourceRelated };
    };

    const removeRelatedWork = async ({ app, domain, sourceWork, targetWork, targetLink, allWorks = [] }) => {
      if (!sourceWork?.file?.path) throw createCodedError("FILE_NOT_FOUND", "没有在媒体库中找到当前作品");
      const sourceFile = app.vault.getFileByPath(sourceWork.file.path);
      if (!sourceFile) throw createCodedError("FILE_NOT_FOUND", "没有找到当前作品文件");

      const workMatcher = value => findMatch(allWorks, value);
      const resolvedTarget = targetWork || (targetLink ? workMatcher(targetLink) : null);
      const fallbackPath = linkPath(targetLink);
      const fallbackPlain = plainText(targetLink);
      const matchesTarget = value => {
        if (resolvedTarget && matchesPage(value, resolvedTarget)) return true;
        const path = linkPath(value);
        return Boolean(fallbackPath && path && (path === fallbackPath || plainText(value) === fallbackPlain));
      };

      let savedSourceRelated = [];
      const changes = [
        {
          file: sourceFile,
          field: "related",
          label: sourceWork.title || sourceWork.file.name,
          update: frontmatter => {
            const next = normalizeLinks(frontmatter.related, workMatcher, linkForPage)
              .filter(value => !matchesTarget(value));
            frontmatter.related = next;
            savedSourceRelated = [...next];
          }
        }
      ];

      if (resolvedTarget?.file?.path) {
        const targetFile = app.vault.getFileByPath(resolvedTarget.file.path);
        if (targetFile) {
          changes.push({
            file: targetFile,
            field: "related",
            label: resolvedTarget.title || resolvedTarget.file.name,
            update: frontmatter => {
              frontmatter.related = normalizeLinks(frontmatter.related, workMatcher, linkForPage)
                .filter(value => !matchesPage(value, sourceWork));
            }
          });
        }
      }

      await domain.applyFrontmatterBatch(app, changes, {
        failureLabel: "相关作品保存失败",
        checkHint: "这些作品的“相关作品”属性"
      });
      return { related: savedSourceRelated };
    };

    const updateCollectionSeries = async ({ app, domain, collectionPage, seriesChanges = [] }) => {
      if (!collectionPage?.file?.path) throw createCodedError("FILE_NOT_FOUND", "没有找到当前合集页面");
      const currentGroupLink = linkForPage(collectionPage);
      const changes = [];
      for (const item of seriesChanges) {
        const group = item?.group;
        if (!group?.file?.path) continue;
        const seriesFile = app.vault.getFileByPath(group.file.path);
        if (!seriesFile) {
          throw createCodedError(
            "FILE_NOT_FOUND",
            `无法保存：没有找到系列「${group.title || group.file.name}」的文件`,
            { path: group.file.path }
          );
        }
        const shouldLink = Boolean(item.shouldLink);
        changes.push({
          file: seriesFile,
          field: "collections",
          label: group.title || group.file.name,
          update: frontmatter => {
            const existing = toArray(frontmatter.collections).map(value => {
              const text = plainText(value);
              return text ? `[[${text}]]` : String(value);
            });
            const withoutCurrent = existing.filter(value => !matchesPage(value, collectionPage));
            frontmatter.collections = shouldLink ? [...withoutCurrent, currentGroupLink] : withoutCurrent;
          }
        });
      }
      if (!changes.length) return { applied: 0 };
      await domain.applyFrontmatterBatch(app, changes, {
        failureLabel: "合集包含的系列保存失败",
        checkHint: "这些系列的“所属合集”属性"
      });
      return { applied: changes.length };
    };

    const addWorksToGroup = async ({ app, domain, groupPage, isSeries = false, works = [] }) => {
      if (!groupPage?.file?.path) throw createCodedError("FILE_NOT_FOUND", "没有找到当前合集或系列页面");
      const kind = isSeries ? "系列" : "合集";
      const currentGroupLink = linkForPage(groupPage);
      const changes = [];
      for (const work of works) {
        const path = work?.file?.path;
        if (!path) continue;
        const label = work.title || work.file.name || path;
        const workFile = app.vault.getFileByPath(path);
        if (!workFile) {
          throw createCodedError("FILE_NOT_FOUND", `无法添加：没有找到作品「${label}」的文件`, { path });
        }
        if (isSeries) {
          changes.push({
            file: workFile,
            field: "series",
            label,
            validate: frontmatter => {
              const existingSeries = plainText(frontmatter.series);
              if (existingSeries && !matchesPage(frontmatter.series, groupPage)) {
                throw createCodedError(
                  "SERIES_CONFLICT",
                  `作品「${label}」已归属系列「${existingSeries}」，无法直接覆盖`,
                  { workPath: path, existingSeries }
                );
              }
            },
            update: frontmatter => {
              frontmatter.series = currentGroupLink;
            }
          });
        } else {
          changes.push({
            file: workFile,
            field: "collections",
            label,
            update: frontmatter => {
              const existing = toArray(frontmatter.collections);
              const next = [...existing];
              if (!next.some(value => matchesPage(value, groupPage))) {
                next.push(currentGroupLink);
              }
              frontmatter.collections = next;
            }
          });
        }
      }
      if (!changes.length) return { applied: 0 };
      await domain.applyFrontmatterBatch(app, changes, {
        failureLabel: `添加作品到${kind}失败`,
        checkHint: `这些作品的“${isSeries ? "系列" : "直接加入"}”属性`
      });
      return { applied: changes.length };
    };

    const removeWorksFromGroup = async ({ app, domain, groupPage, isSeries = false, works = [] }) => {
      if (!groupPage?.file?.path) throw createCodedError("FILE_NOT_FOUND", "没有找到当前合集或系列页面");
      const kind = isSeries ? "系列" : "合集";
      const changes = [];
      for (const work of works) {
        const path = work?.file?.path;
        if (!path) continue;
        const label = work.title || work.file.name || path;
        const workFile = app.vault.getFileByPath(path);
        if (!workFile) {
          throw createCodedError("FILE_NOT_FOUND", `无法移出：没有找到作品「${label}」的文件`, { path });
        }
        changes.push({
          file: workFile,
          field: isSeries ? "series" : "collections",
          label,
          update: frontmatter => {
            if (isSeries) {
              if (matchesPage(frontmatter.series, groupPage)) frontmatter.series = "";
              return;
            }
            const existing = toArray(frontmatter.collections);
            frontmatter.collections = existing.filter(value => !matchesPage(value, groupPage));
          }
        });
      }
      if (!changes.length) return { applied: 0 };
      await domain.applyFrontmatterBatch(app, changes, {
        failureLabel: `从${kind}移出作品失败`,
        checkHint: `这些作品的“${isSeries ? "系列" : "直接加入"}”属性`
      });
      return { applied: changes.length };
    };

    return {
      version: RELATIONSHIP_SERVICE_VERSION,
      toArray,
      linkPath,
      plainText,
      matchesPage,
      linkForPage,
      normalizeLinks,
      setWorkSeries,
      addDirectCollection,
      removeDirectCollection,
      addRelatedWork,
      removeRelatedWork,
      updateCollectionSeries,
      addWorksToGroup,
      removeWorksFromGroup,
      createRelationshipService
    };
  };

  if (typeof window !== "undefined") {
    if (!window.__mediaLibraryRelations || window.__mediaLibraryRelations.version !== RELATIONSHIP_SERVICE_VERSION) {
      window.__mediaLibraryRelations = createRelationshipService();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { RELATIONSHIP_SERVICE_VERSION, createRelationshipService };
  }
})();

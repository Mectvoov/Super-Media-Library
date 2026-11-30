// Shared MediaIndexService: vault-scoped, revision-aware derived index for works,
// series/collection relationships, reverse dependencies, and normalized search entries.
// Treated strictly as a derived cache — never as the authoritative data source.
(() => {
  const MEDIA_INDEX_VERSION = 1;
  const AMBIGUOUS = Symbol("AMBIGUOUS");
  const BULK_DIRTY_THRESHOLD = 40;

  const zhCollator = typeof Intl !== "undefined" && typeof Intl.Collator === "function"
    ? new Intl.Collator("zh-Hans-CN")
    : null;
  const zhCnCollator = typeof Intl !== "undefined" && typeof Intl.Collator === "function"
    ? new Intl.Collator("zh-CN")
    : null;

  const compareZh = (left, right) => {
    const a = String(left ?? "");
    const b = String(right ?? "");
    return zhCollator ? zhCollator.compare(a, b) : a.localeCompare(b, "zh-Hans-CN");
  };

  const compareZhCn = (left, right) => {
    const a = String(left ?? "");
    const b = String(right ?? "");
    return zhCnCollator ? zhCnCollator.compare(a, b) : a.localeCompare(b, "zh-CN");
  };

  const EMPTY_ARR = Object.freeze([]);
  const EMPTY_EFFECTIVE_RELATIONS = Object.freeze({
    seriesName: "",
    seriesPath: "",
    seriesTerms: EMPTY_ARR,
    collectionNames: EMPTY_ARR,
    collectionPaths: EMPTY_ARR,
    collectionTerms: EMPTY_ARR
  });

  const isAsciiDigit = c => c >= 48 && c <= 57;

  const toArray = value => {
    if (!value) return EMPTY_ARR;
    if (Array.isArray(value)) return value;
    if (typeof value.array === "function") return value.array();
    return [value];
  };

  const plainText = value => {
    if (value === null || value === undefined || value === "") return "";
    if (typeof value === "string") {
      if (value.charCodeAt(0) !== 91 && value.indexOf("|") < 0) return value;
      const start = value.startsWith("[[") ? 2 : 0;
      const end = value.endsWith("]]") ? value.length - 2 : value.length;
      const inner = start || end !== value.length ? value.slice(start, end) : value;
      const pipe = inner.indexOf("|");
      return pipe >= 0 ? inner.slice(0, pipe) : inner;
    }
    if (typeof value === "object" && typeof value.path === "string") {
      const p = value.path;
      const idx = p.lastIndexOf("/");
      return idx >= 0 ? p.slice(idx + 1) : p;
    }
    const raw = String(value);
    const start = raw.startsWith("[[") ? 2 : 0;
    const end = raw.endsWith("]]") ? raw.length - 2 : raw.length;
    const inner = start || end !== raw.length ? raw.slice(start, end) : raw;
    const pipe = inner.indexOf("|");
    return pipe >= 0 ? inner.slice(0, pipe) : inner;
  };

  const linkPath = value => {
    if (!value) return "";
    const raw = (typeof value === "object" && typeof value.path === "string")
      ? value.path
      : String(value);
    const start = raw.startsWith("[[") ? 2 : 0;
    const end = raw.endsWith("]]") ? raw.length - 2 : raw.length;
    let clean = start || end !== raw.length ? raw.slice(start, end) : raw;
    const pipe = clean.indexOf("|");
    if (pipe >= 0) clean = clean.slice(0, pipe);
    const hash = clean.indexOf("#");
    if (hash >= 0) clean = clean.slice(0, hash);
    if (clean.length > 3 && (clean.endsWith(".md") || clean.endsWith(".MD"))) {
      clean = clean.slice(0, -3);
    } else if (/\.md$/i.test(clean)) {
      clean = clean.slice(0, -3);
    }
    return clean.trim();
  };

  const stripMd = p => {
    const s = String(p || "");
    return /\.md$/i.test(s) ? s.slice(0, -3) : s;
  };

  const basenameOf = p => {
    const clean = stripMd(p);
    const idx = clean.lastIndexOf("/");
    return idx >= 0 ? clean.slice(idx + 1) : clean;
  };

  const PUNCT_RE = /[，。；、·・:：_—–\-\/\\]+/g;
  const SPACE_RE = /\s+/g;
  const NEEDS_NFKC_RE = /[^\x20-\x7e\u4e00-\u9fff]/;

  const normalizeRaw = str => {
    if (!str) return "";
    let s = NEEDS_NFKC_RE.test(str) ? str.normalize("NFKC") : str;
    s = s.toLowerCase();
    if (PUNCT_RE.test(s)) {
      PUNCT_RE.lastIndex = 0;
      s = s.replace(PUNCT_RE, " ");
    }
    if (SPACE_RE.test(s)) {
      SPACE_RE.lastIndex = 0;
      s = s.replace(SPACE_RE, " ");
    }
    return s.trim();
  };

  const normalizeText = value => normalizeRaw(plainText(value));

  const numberFrom = value => {
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    if (!value) return 0;
    const match = String(value).replaceAll(",", "").match(/\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : 0;
  };

  const timestampOf = value => {
    if (!value) return 0;
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    if (typeof value === "string") {
      if (value.length === 10 && value.charCodeAt(4) === 45 && value.charCodeAt(7) === 45) {
        const c0 = value.charCodeAt(0);
        const c1 = value.charCodeAt(1);
        const c2 = value.charCodeAt(2);
        const c3 = value.charCodeAt(3);
        const c5 = value.charCodeAt(5);
        const c6 = value.charCodeAt(6);
        const c8 = value.charCodeAt(8);
        const c9 = value.charCodeAt(9);
        if (
          isAsciiDigit(c0) && isAsciiDigit(c1) && isAsciiDigit(c2) && isAsciiDigit(c3)
          && isAsciiDigit(c5) && isAsciiDigit(c6) && isAsciiDigit(c8) && isAsciiDigit(c9)
        ) {
          const y = (c0 - 48) * 1000 + (c1 - 48) * 100 + (c2 - 48) * 10 + (c3 - 48);
          const m = (c5 - 48) * 10 + (c6 - 48);
          const d = (c8 - 48) * 10 + (c9 - 48);
          if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
            return Date.UTC(y, m - 1, d);
          }
        }
      }
      const parsed = Date.parse(value);
      return Number.isNaN(parsed) ? 0 : parsed;
    }
    if (typeof value.toMillis === "function") return value.toMillis();
    const parsed = Date.parse(String(value));
    return Number.isNaN(parsed) ? 0 : parsed;
  };

  const releaseDateValue = value => {
    if (!value) return "\uffff";
    if (typeof value === "string") return value;
    if (typeof value.toISODate === "function") return value.toISODate();
    return String(value);
  };

  const yearFor = page => {
    const rd = page?.release_date;
    if (!rd) return "未知年份";
    if (typeof rd === "string") {
      if (
        rd.length >= 4
        && isAsciiDigit(rd.charCodeAt(0)) && isAsciiDigit(rd.charCodeAt(1))
        && isAsciiDigit(rd.charCodeAt(2)) && isAsciiDigit(rd.charCodeAt(3))
      ) {
        return rd.slice(0, 4);
      }
      const match = rd.match(/\d{4}/);
      return match ? match[0] : "未知年份";
    }
    if (typeof rd.toFormat === "function") return rd.toFormat("yyyy");
    const match = String(rd).match(/\d{4}/);
    return match ? match[0] : "未知年份";
  };

  const titleOf = page => page?.title || page?.file?.name || "未命名";

  const valuesOf = value => {
    if (!value) return [];
    const arr = toArray(value);
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const t = plainText(arr[i]);
      if (t) out.push(t);
    }
    return out;
  };

  const uniqueTexts = items => {
    const seen = new Set();
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const t = plainText(items[i]);
      if (!t || seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
    return out;
  };

  const compileQuery = rawQuery => {
    const full = normalizeText(rawQuery);
    if (!full) return { full: "", terms: [] };
    const terms = full.split(" ").filter(Boolean);
    return { full, terms };
  };

  const matchesCompiled = (entry, compiled) => {
    if (!compiled || !compiled.terms.length) return true;
    const haystack = entry.haystack;
    const terms = compiled.terms;
    for (let i = 0; i < terms.length; i++) {
      if (!haystack.includes(terms[i])) return false;
    }
    return true;
  };

  const scoreSection = (items, full, terms, exact, prefix, contains) => {
    let best = 0;
    const len = items.length;
    const tLen = terms.length;
    const tExact = exact * 0.7;
    const tPrefix = prefix * 0.7;
    const tContains = contains * 0.7;
    for (let i = 0; i < len; i++) {
      const item = items[i];
      if (item === full) {
        if (exact > best) best = exact;
      } else if (item.startsWith(full)) {
        if (prefix > best) best = prefix;
      } else if (item.includes(full)) {
        if (contains > best) best = contains;
      }
      if (best >= exact) break;
      for (let j = 0; j < tLen; j++) {
        const term = terms[j];
        if (item === term) {
          if (tExact > best) best = tExact;
        } else if (item.startsWith(term)) {
          if (tPrefix > best) best = tPrefix;
        } else if (item.includes(term)) {
          if (tContains > best) best = tContains;
        }
      }
    }
    return best;
  };

  const scoreRelevance = (entry, compiled) => {
    if (!compiled || !compiled.full) return 0;
    const { full, terms } = compiled;
    const sec = entry.sections;
    return scoreSection(sec.titles, full, terms, 120, 90, 64)
      + scoreSection(sec.people, full, terms, 48, 38, 28)
      + scoreSection(sec.relations, full, terms, 42, 32, 24)
      + scoreSection(sec.categories, full, terms, 26, 20, 14)
      + scoreSection(sec.identifiers, full, terms, 22, 16, 12);
  };

  /**
   * Builds canonical path + unambiguous basename + relative-suffix lookup tables.
   * Never silently resolves an ambiguous duplicate basename to an arbitrary page.
   */
  const buildIdentityResolver = pages => {
    const byCanonical = new Map();    // pathNoExt -> page
    const byName = new Map();         // basename -> page | AMBIGUOUS
    const nameCandidates = new Map(); // basename -> string[] (allocated ONLY on collision)

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const fullPath = page?.file?.path;
      if (!fullPath) continue;
      const canonical = stripMd(fullPath);
      byCanonical.set(canonical, page);
      const name = page.file.name || basenameOf(fullPath);
      if (!name) continue;
      const existing = byName.get(name);
      if (existing === undefined) {
        byName.set(name, page);
      } else if (existing === AMBIGUOUS) {
        nameCandidates.get(name).push(fullPath);
      } else {
        nameCandidates.set(name, [existing.file.path, fullPath]);
        byName.set(name, AMBIGUOUS);
      }
    }

    const resolve = rawValue => {
      const target = linkPath(rawValue);
      if (!target) return { page: null, status: "empty", target: "", candidates: EMPTY_ARR };
      const exact = byCanonical.get(target);
      if (exact) return { page: exact, status: "resolved", target, candidates: [exact.file.path] };

      // Bare name lookup (unambiguous legacy match vs explicit ambiguity detection)
      if (!target.includes("/")) {
        const hit = byName.get(target);
        if (hit === AMBIGUOUS) {
          return { page: null, status: "ambiguous", target, candidates: nameCandidates.get(target) || EMPTY_ARR };
        }
        if (hit) return { page: hit, status: "resolved", target, candidates: [hit.file.path] };
        return { page: null, status: "missing", target, candidates: EMPTY_ARR };
      }

      // Relative path suffix lookup (e.g., "sub/Title" matching "媒体库/作品/sub/Title")
      const tailName = basenameOf(target);
      const hit = byName.get(tailName);
      if (hit === undefined) return { page: null, status: "missing", target, candidates: EMPTY_ARR };
      const suffix = `/${target}`;
      if (hit !== AMBIGUOUS) {
        const candNoExt = stripMd(hit.file.path);
        if (candNoExt === target || candNoExt.endsWith(suffix)) {
          return { page: hit, status: "resolved", target, candidates: [hit.file.path] };
        }
        return { page: null, status: "missing", target, candidates: EMPTY_ARR };
      }
      const pool = nameCandidates.get(tailName) || EMPTY_ARR;
      const matched = [];
      for (let i = 0; i < pool.length; i++) {
        const candNoExt = stripMd(pool[i]);
        if (candNoExt === target || candNoExt.endsWith(suffix)) {
          matched.push(byCanonical.get(candNoExt));
        }
      }
      if (matched.length === 1) {
        return { page: matched[0], status: "resolved", target, candidates: [matched[0].file.path] };
      }
      if (matched.length > 1) {
        return { page: null, status: "ambiguous", target, candidates: matched.map(p => p.file.path) };
      }
      return { page: null, status: "missing", target, candidates: EMPTY_ARR };
    };

    const updatePage = page => {
      const fullPath = page?.file?.path;
      if (!fullPath) return;
      const canonical = stripMd(fullPath);
      byCanonical.set(canonical, page);
      const name = page.file.name || basenameOf(fullPath);
      if (name && byName.get(name) !== AMBIGUOUS) {
        byName.set(name, page);
      }
    };

    return { byCanonical, byName, nameCandidates, resolve, updatePage };
  };

  const sortWorksByRelease = items => {
    if (items.length <= 1) return items.slice();
    const keyed = items.map(page => ({
      page,
      date: releaseDateValue(page.release_date),
      title: titleOf(page)
    }));
    keyed.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return compareZh(a.title, b.title);
    });
    return keyed.map(k => k.page);
  };

  /**
   * Builds a complete, immutable-style derived snapshot in O(W + G + E).
   */
  const buildSnapshot = ({ works = [], groups = [], typeMeta = {}, generation = 1, dvRevision = null, typeMetaSignature = "" }) => {
    const normCache = new Map();
    const normCached = value => {
      const raw = plainText(value);
      if (!raw) return "";
      let hit = normCache.get(raw);
      if (hit === undefined) {
        hit = normalizeRaw(raw);
        if (normCache.size < 16384) normCache.set(raw, hit);
      }
      return hit;
    };

    const worksByPath = new Map();
    const groupsByPath = new Map();
    const seriesList = [];
    const collectionList = [];

    for (let i = 0; i < works.length; i++) {
      const w = works[i];
      if (w?.file?.path) worksByPath.set(w.file.path, w);
    }
    const groupOrderIndex = new Map();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (!g?.file?.path) continue;
      groupsByPath.set(g.file.path, g);
      groupOrderIndex.set(g.file.path, i);
      if (g.collection_kind === "series") seriesList.push(g);
      else if (g.collection_kind === "collection") collectionList.push(g);
    }

    seriesList.sort((l, r) => compareZh(titleOf(l), titleOf(r)));
    collectionList.sort((l, r) => compareZh(titleOf(l), titleOf(r)));

    const seriesResolver = buildIdentityResolver(seriesList);
    const collectionResolver = buildIdentityResolver(collectionList);
    const workResolver = buildIdentityResolver(works);

    // Precompute group search terms & series -> parent collections ONCE per group
    const groupMeta = new Map(); // groupPath -> meta
    const seriesParentCollections = new Map(); // seriesPath -> collectionPage[]
    const collectionLinkedSeries = new Map();  // collectionPath -> seriesPage[]
    const collectionToSeriesPaths = new Map(); // reverse dep: collectionPath -> Set<seriesPath>
    const ambiguousLinks = [];

    const buildCollectionMeta = col => {
      const title = titleOf(col);
      const searchTerms = uniqueTexts([title, col.file.name, ...valuesOf(col.aliases)]);
      const collectionTerms = uniqueTexts([...searchTerms, ...searchTerms.map(n => `${n}合集`)]);
      return { title, searchTerms, collectionTerms };
    };

    const computeSeriesDefaultRelations = (serPath, title, seriesTerms, parents, unresolvedParentNames) => {
      const collectionNameRaw = [];
      const baseTermsRaw = [];
      const collectionPaths = [];
      for (let j = 0; j < parents.length; j++) {
        const colPath = parents[j].file.path;
        collectionPaths.push(colPath);
        const gm = groupMeta.get(colPath);
        if (gm) {
          collectionNameRaw.push(gm.title);
          for (let k = 0; k < gm.searchTerms.length; k++) baseTermsRaw.push(gm.searchTerms[k]);
        }
      }
      for (let j = 0; j < unresolvedParentNames.length; j++) collectionNameRaw.push(unresolvedParentNames[j]);

      const collectionNames = uniqueTexts(collectionNameRaw);
      const baseTerms = uniqueTexts([...collectionNames, ...baseTermsRaw]);
      const collectionTerms = uniqueTexts([...baseTerms, ...baseTerms.map(n => `${n}合集`)]);

      const defaultEffectiveRelations = {
        seriesName: title,
        seriesPath: serPath,
        seriesTerms,
        collectionNames,
        collectionPaths,
        collectionTerms
      };
      const defaultRelations = [...seriesTerms, ...collectionTerms];
      const defaultRelationsNorm = new Array(defaultRelations.length);
      for (let j = 0; j < defaultRelations.length; j++) {
        defaultRelationsNorm[j] = normCached(defaultRelations[j]);
      }
      return {
        defaultEffectiveRelations,
        defaultRelations,
        defaultRelationsNorm,
        defaultRelationsHaystack: defaultRelationsNorm.join(" ")
      };
    };

    const buildSeriesMeta = (ser, recordAmbiguous = true) => {
      const title = titleOf(ser);
      const searchTerms = uniqueTexts([title, ser.file.name, ...valuesOf(ser.aliases)]);
      const seriesTerms = uniqueTexts([...searchTerms, ...searchTerms.map(n => `${n}系列`)]);

      const parents = [];
      const parentSeen = new Set();
      const unresolvedParentNames = [];
      const rawParents = toArray(ser.collections);
      for (let j = 0; j < rawParents.length; j++) {
        const val = rawParents[j];
        const res = collectionResolver.resolve(val);
        if (res.status === "resolved") {
          const colPath = res.page.file.path;
          if (!parentSeen.has(colPath)) {
            parentSeen.add(colPath);
            parents.push(res.page);
          }
        } else {
          if (recordAmbiguous && res.status === "ambiguous") {
            ambiguousLinks.push({
              sourcePath: ser.file.path,
              sourceTitle: title,
              field: "collections",
              rawLink: plainText(val),
              candidates: res.candidates
            });
          }
          const txt = plainText(val);
          if (txt) unresolvedParentNames.push(txt);
        }
      }

      const defaults = computeSeriesDefaultRelations(ser.file.path, title, seriesTerms, parents, unresolvedParentNames);
      return {
        title,
        searchTerms,
        seriesTerms,
        parentCollections: parents,
        unresolvedParentNames,
        ...defaults
      };
    };

    for (let i = 0; i < collectionList.length; i++) {
      const col = collectionList[i];
      groupMeta.set(col.file.path, buildCollectionMeta(col));
      collectionLinkedSeries.set(col.file.path, []);
      collectionToSeriesPaths.set(col.file.path, new Set());
    }

    for (let i = 0; i < seriesList.length; i++) {
      const ser = seriesList[i];
      const meta = buildSeriesMeta(ser, true);
      for (let j = 0; j < meta.parentCollections.length; j++) {
        const colPath = meta.parentCollections[j].file.path;
        collectionLinkedSeries.get(colPath).push(ser);
        collectionToSeriesPaths.get(colPath).add(ser.file.path);
      }
      seriesParentCollections.set(ser.file.path, meta.parentCollections);
      groupMeta.set(ser.file.path, meta);
    }

    // Membership & reverse dependency indexes
    const seriesMembers = new Map();           // seriesPath -> workPage[]
    const seriesToWorkPaths = new Map();       // reverse dep: seriesPath -> Set<workPath>
    const collectionDirectMembers = new Map(); // collectionPath -> workPage[]
    const collectionToWorkPaths = new Map();   // reverse dep: collectionPath -> Set<workPath>
    const workToGroupPaths = new Map();        // workPath -> Set<groupPath>

    for (let i = 0; i < seriesList.length; i++) {
      const p = seriesList[i].file.path;
      seriesMembers.set(p, []);
      seriesToWorkPaths.set(p, new Set());
    }
    for (let i = 0; i < collectionList.length; i++) {
      const p = collectionList[i].file.path;
      collectionDirectMembers.set(p, []);
      collectionToWorkPaths.set(p, new Set());
    }

    const pushText = (out, normOut, value, useCache) => {
      if (value === null || value === undefined || value === "") return;
      const t = plainText(value);
      if (!t) return;
      out.push(t);
      normOut.push(useCache ? normCached(t) : normalizeRaw(t));
    };

    const pushValues = (out, normOut, value, useCache) => {
      if (!value) return;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const t = plainText(value[i]);
          if (t) {
            out.push(t);
            normOut.push(useCache ? normCached(t) : normalizeRaw(t));
          }
        }
        return;
      }
      if (typeof value.array === "function") {
        const arr = value.array();
        for (let i = 0; i < arr.length; i++) {
          const t = plainText(arr[i]);
          if (t) {
            out.push(t);
            normOut.push(useCache ? normCached(t) : normalizeRaw(t));
          }
        }
        return;
      }
      const t = plainText(value);
      if (t) {
        out.push(t);
        normOut.push(useCache ? normCached(t) : normalizeRaw(t));
      }
    };

    const buildWorkEntry = page => {
      const workPath = page.file.path;
      let linkedGroups = null;

      // 1. Resolve series in O(1)
      const rawSeriesText = page.series ? plainText(page.series) : "";
      let seriesGroup = null;
      if (rawSeriesText) {
        const sRes = seriesResolver.resolve(page.series);
        if (sRes.status === "resolved") {
          seriesGroup = sRes.page;
          linkedGroups = new Set();
          linkedGroups.add(seriesGroup.file.path);
          seriesMembers.get(seriesGroup.file.path)?.push(page);
          seriesToWorkPaths.get(seriesGroup.file.path)?.add(workPath);
        } else if (sRes.status === "ambiguous") {
          ambiguousLinks.push({
            sourcePath: workPath,
            sourceTitle: titleOf(page),
            field: "series",
            rawLink: rawSeriesText,
            candidates: sRes.candidates
          });
        }
      }

      const serMeta = seriesGroup ? groupMeta.get(seriesGroup.file.path) : null;

      // 2. Resolve direct collections in O(|page.collections|), preserving group order
      const directValues = page.collections ? toArray(page.collections) : EMPTY_ARR;
      let directGroups = EMPTY_ARR;
      let unresolvedDirect = EMPTY_ARR;
      if (directValues.length > 0) {
        directGroups = [];
        const directSeen = new Set();
        for (let j = 0; j < directValues.length; j++) {
          const val = directValues[j];
          const cRes = collectionResolver.resolve(val);
          if (cRes.status === "resolved") {
            const col = cRes.page;
            if (!directSeen.has(col.file.path)) {
              directSeen.add(col.file.path);
              directGroups.push(col);
              if (!linkedGroups) linkedGroups = new Set();
              linkedGroups.add(col.file.path);
              collectionDirectMembers.get(col.file.path)?.push(page);
              collectionToWorkPaths.get(col.file.path)?.add(workPath);
            }
          } else {
            if (cRes.status === "ambiguous") {
              ambiguousLinks.push({
                sourcePath: workPath,
                sourceTitle: titleOf(page),
                field: "collections",
                rawLink: plainText(val),
                candidates: cRes.candidates
              });
            }
            const txt = plainText(val);
            if (txt) {
              if (unresolvedDirect === EMPTY_ARR) unresolvedDirect = [txt];
              else unresolvedDirect.push(txt);
            }
          }
        }
        if (directGroups.length > 1) {
          directGroups.sort((a, b) => (groupOrderIndex.get(a.file.path) ?? 0) - (groupOrderIndex.get(b.file.path) ?? 0));
        }
      }

      // 3. Detect ambiguous related work links (read-only diagnostic)
      const rawRelated = page.related ? toArray(page.related) : EMPTY_ARR;
      for (let j = 0; j < rawRelated.length; j++) {
        const rRes = workResolver.resolve(rawRelated[j]);
        if (rRes.status === "ambiguous") {
          ambiguousLinks.push({
            sourcePath: workPath,
            sourceTitle: titleOf(page),
            field: "related",
            rawLink: plainText(rawRelated[j]),
            candidates: rRes.candidates
          });
        }
      }

      if (linkedGroups) workToGroupPaths.set(workPath, linkedGroups);
      else workToGroupPaths.delete(workPath);

      // 4. Build effectiveRelations + relations section (fast O(1) reuse when no direct collections!)
      let effectiveRelations;
      let relations;
      let normRelations;

      const hasDirectCols = directGroups.length > 0 || unresolvedDirect.length > 0;
      const hasExtraRel = rawRelated.length > 0 || Boolean(page.source_series);

      if (!hasDirectCols && serMeta) {
        effectiveRelations = serMeta.defaultEffectiveRelations;
        if (!hasExtraRel) {
          relations = serMeta.defaultRelations;
          normRelations = serMeta.defaultRelationsNorm;
        } else {
          relations = serMeta.defaultRelations.slice();
          normRelations = serMeta.defaultRelationsNorm.slice();
          if (rawRelated.length > 0) pushValues(relations, normRelations, rawRelated, true);
          if (page.source_series) pushText(relations, normRelations, page.source_series, true);
        }
      } else if (!hasDirectCols && !rawSeriesText) {
        effectiveRelations = EMPTY_EFFECTIVE_RELATIONS;
        if (!hasExtraRel) {
          relations = EMPTY_ARR;
          normRelations = EMPTY_ARR;
        } else {
          relations = [];
          normRelations = [];
          if (rawRelated.length > 0) pushValues(relations, normRelations, rawRelated, true);
          if (page.source_series) pushText(relations, normRelations, page.source_series, true);
        }
      } else {
        const seriesName = serMeta ? serMeta.title : rawSeriesText;
        const seriesTerms = serMeta
          ? serMeta.seriesTerms
          : (rawSeriesText ? [rawSeriesText, `${rawSeriesText}系列`] : EMPTY_ARR);

        const effectiveGroupMap = new Map();
        for (let j = 0; j < directGroups.length; j++) {
          effectiveGroupMap.set(directGroups[j].file.path, directGroups[j]);
        }
        const unresolvedInherited = serMeta ? serMeta.unresolvedParentNames : EMPTY_ARR;
        if (serMeta) {
          for (let j = 0; j < serMeta.parentCollections.length; j++) {
            const col = serMeta.parentCollections[j];
            if (!effectiveGroupMap.has(col.file.path)) effectiveGroupMap.set(col.file.path, col);
          }
        }

        const effectiveGroups = [...effectiveGroupMap.values()];
        const collectionNameRaw = [];
        const baseTermsRaw = [];
        const collectionPaths = new Array(effectiveGroups.length);
        for (let j = 0; j < effectiveGroups.length; j++) {
          const gp = effectiveGroups[j].file.path;
          collectionPaths[j] = gp;
          const gm = groupMeta.get(gp);
          if (gm) {
            collectionNameRaw.push(gm.title);
            for (let k = 0; k < gm.searchTerms.length; k++) baseTermsRaw.push(gm.searchTerms[k]);
          }
        }
        for (let j = 0; j < unresolvedDirect.length; j++) collectionNameRaw.push(unresolvedDirect[j]);
        for (let j = 0; j < unresolvedInherited.length; j++) collectionNameRaw.push(unresolvedInherited[j]);

        const collectionNames = uniqueTexts(collectionNameRaw);
        const baseTerms = uniqueTexts([...collectionNames, ...baseTermsRaw]);
        const collectionTerms = uniqueTexts([...baseTerms, ...baseTerms.map(n => `${n}合集`)]);

        effectiveRelations = {
          seriesName,
          seriesPath: seriesGroup?.file?.path || "",
          seriesTerms,
          collectionNames,
          collectionPaths,
          collectionTerms
        };

        relations = [];
        normRelations = [];
        for (let j = 0; j < seriesTerms.length; j++) pushText(relations, normRelations, seriesTerms[j], true);
        for (let j = 0; j < collectionTerms.length; j++) pushText(relations, normRelations, collectionTerms[j], true);
        if (rawRelated.length > 0) pushValues(relations, normRelations, rawRelated, true);
        if (page.source_series) pushText(relations, normRelations, page.source_series, true);
      }

      const titles = [];
      const normTitles = [];
      pushText(titles, normTitles, page.title || page.file.name, false);
      if (page.original_title) pushText(titles, normTitles, page.original_title, false);
      if (page.file.name) pushText(titles, normTitles, page.file.name, false);
      if (page.aliases) pushValues(titles, normTitles, page.aliases, false);

      const people = [];
      const normPeople = [];
      if (page.authors) pushValues(people, normPeople, page.authors, true);
      if (page.translators) pushValues(people, normPeople, page.translators, true);
      if (page.directors) pushValues(people, normPeople, page.directors, true);
      if (page.screenwriters) pushValues(people, normPeople, page.screenwriters, true);
      if (page.cast) pushValues(people, normPeople, page.cast, true);
      if (page.artists) pushValues(people, normPeople, page.artists, true);
      if (page.publisher) pushText(people, normPeople, page.publisher, true);
      if (page.developer) pushText(people, normPeople, page.developer, true);

      const categories = [];
      const normCategories = [];
      const typeLabel = typeMeta[page.media_type]?.label;
      if (typeLabel) pushText(categories, normCategories, typeLabel, true);
      if (page.media_type) pushText(categories, normCategories, page.media_type, true);
      if (page.status) pushText(categories, normCategories, page.status, true);
      if (page.genres) pushValues(categories, normCategories, page.genres, true);
      if (page.platforms) pushValues(categories, normCategories, page.platforms, true);
      if (page.format) pushText(categories, normCategories, page.format, true);
      if (page.album_type) pushText(categories, normCategories, page.album_type, true);
      if (page.medium) pushText(categories, normCategories, page.medium, true);
      if (page.country) pushValues(categories, normCategories, page.country, true);
      if (page.language) pushValues(categories, normCategories, page.language, true);
      if (effectiveRelations.seriesName) pushText(categories, normCategories, "系列", true);
      if (effectiveRelations.collectionNames.length) pushText(categories, normCategories, "合集", true);

      const normIdentifiers = [];
      const pushId = (val, useCache) => {
        if (!val) return;
        const t = plainText(val);
        if (t) normIdentifiers.push(useCache ? normCached(t) : normalizeRaw(t));
      };
      if (page.release_date) pushId(page.release_date, true);
      pushId(yearFor(page), true);
      if (page.imdb_id) pushId(page.imdb_id, false);
      if (page.isbn) pushId(page.isbn, false);
      if (page.source_id) pushId(page.source_id, false);

      const sections = {
        titles: normTitles,
        people: normPeople,
        relations: normRelations,
        categories: normCategories,
        identifiers: normIdentifiers
      };

      const haystack = `${normTitles.join(" ")} ${normPeople.join(" ")} ${normRelations.join(" ")} ${normCategories.join(" ")} ${normIdentifiers.join(" ")}`;

      return {
        page,
        path: workPath,
        title: titleOf(page),
        rating: numberFrom(page.rating),
        addedAtMs: timestampOf(page.added_at),
        mtimeMs: timestampOf(page.file?.mtime),
        releaseMs: timestampOf(page.release_date),
        titles,
        people,
        relations,
        categories,
        effectiveRelations,
        sections,
        haystack
      };
    };

    const entries = new Array(works.length);
    const entriesByPath = new Map();
    for (let i = 0; i < works.length; i++) {
      const entry = buildWorkEntry(works[i]);
      entries[i] = entry;
      entriesByPath.set(entry.path, entry);
    }

    // Lazily memoized per-group resolved membership views (built in O(|members|) from reverse indexes!)
    const groupDataCache = new Map();
    const getGroupData = groupOrPath => {
      const groupPath = typeof groupOrPath === "string" ? groupOrPath : groupOrPath?.file?.path;
      if (!groupPath) {
        return { members: [], parentCollections: [], linkedSeries: [], directMembers: [], inheritedMembers: [], independentMembers: [] };
      }
      if (groupDataCache.has(groupPath)) return groupDataCache.get(groupPath);
      const group = groupsByPath.get(groupPath);
      if (!group) {
        return { members: [], parentCollections: [], linkedSeries: [], directMembers: [], inheritedMembers: [], independentMembers: [] };
      }

      if (group.collection_kind === "series") {
        const members = sortWorksByRelease(seriesMembers.get(groupPath) || []);
        const rawParents = seriesParentCollections.get(groupPath) || [];
        const parentCollections = rawParents.length > 1
          ? [...rawParents].sort((l, r) => compareZh(titleOf(l), titleOf(r)))
          : rawParents;
        const data = {
          members,
          parentCollections,
          linkedSeries: [],
          directMembers: members,
          inheritedMembers: [],
          independentMembers: members
        };
        groupDataCache.set(groupPath, data);
        return data;
      }

      const linkedSeries = collectionLinkedSeries.get(groupPath) || [];
      const directMembers = collectionDirectMembers.get(groupPath) || [];
      const inheritedSet = new Set();
      const inheritedMembers = [];
      const linkedSeriesPathSet = new Set();
      for (let i = 0; i < linkedSeries.length; i++) {
        const sp = linkedSeries[i].file.path;
        linkedSeriesPathSet.add(sp);
        const sWorks = seriesMembers.get(sp) || [];
        for (let j = 0; j < sWorks.length; j++) {
          const w = sWorks[j];
          if (!inheritedSet.has(w.file.path)) {
            inheritedSet.add(w.file.path);
            inheritedMembers.push(w);
          }
        }
      }

      const combinedMap = new Map();
      const independentRaw = [];
      for (let i = 0; i < directMembers.length; i++) {
        const w = directMembers[i];
        combinedMap.set(w.file.path, w);
        const entry = entriesByPath.get(w.file.path);
        const workSeriesPath = entry?.effectiveRelations?.seriesPath || "";
        if (!workSeriesPath || !linkedSeriesPathSet.has(workSeriesPath)) {
          independentRaw.push(w);
        }
      }
      for (let i = 0; i < inheritedMembers.length; i++) {
        const w = inheritedMembers[i];
        if (!combinedMap.has(w.file.path)) combinedMap.set(w.file.path, w);
      }

      const data = {
        members: sortWorksByRelease([...combinedMap.values()]),
        parentCollections: [],
        linkedSeries,
        directMembers,
        inheritedMembers,
        independentMembers: sortWorksByRelease(independentRaw)
      };
      groupDataCache.set(groupPath, data);
      return data;
    };

    const getInheritedSeriesForWork = (collectionPath, workPath) => {
      const linkedSeries = collectionLinkedSeries.get(collectionPath);
      if (!linkedSeries || !linkedSeries.length) return [];
      const entry = entriesByPath.get(workPath);
      const sp = entry?.effectiveRelations?.seriesPath;
      if (!sp) return [];
      const found = [];
      for (let i = 0; i < linkedSeries.length; i++) {
        if (linkedSeries[i].file.path === sp) found.push(linkedSeries[i]);
      }
      return found;
    };

    return {
      generation,
      dvRevision,
      typeMetaSignature,
      builtAt: Date.now(),
      worksByPath,
      groupsByPath,
      collections: collectionList,
      series: seriesList,
      entries,
      entriesByPath,
      seriesMembers,
      seriesParentCollections,
      collectionLinkedSeries,
      collectionDirectMembers,
      reverseDeps: {
        seriesToWorkPaths,
        collectionToSeriesPaths,
        collectionToWorkPaths,
        workToGroupPaths
      },
      ambiguousLinks,
      groupDataCache,
      getGroupData,
      getInheritedSeriesForWork,
      resolveWork: workResolver.resolve,
      resolveSeries: seriesResolver.resolve,
      resolveCollection: collectionResolver.resolve,
      _updateWorkPage: workResolver.updatePage,
      _updateSeriesPage: seriesResolver.updatePage,
      _updateCollectionPage: collectionResolver.updatePage,
      _rebuildWorkEntry: buildWorkEntry,
      _groupMeta: groupMeta,
      _buildCollectionMeta: buildCollectionMeta,
      _buildSeriesMeta: buildSeriesMeta,
      _computeSeriesDefaultRelations: computeSeriesDefaultRelations,
      _typeMeta: typeMeta
    };
  };

  /**
   * Incremental single-work update on an existing snapshot (O(deg(work))).
   * Falls back to signaling full rebuild if the work is brand-new with a duplicate basename
   * or cannot be patched safely.
   */
  const patchWorkInSnapshot = (snapshot, nextWorkPage) => {
    const workPath = nextWorkPage?.file?.path;
    if (!snapshot || !workPath) return false;
    const prevEntry = snapshot.entriesByPath.get(workPath);

    // If a new work collides on basename with an existing work, full rebuild is needed for ambiguity tables
    if (!prevEntry) {
      const name = nextWorkPage.file.name || basenameOf(workPath);
      const existingCheck = snapshot.resolveWork(name);
      if (existingCheck.status === "resolved" || existingCheck.status === "ambiguous") return false;
    }

    // Remove old membership edges
    const oldGroups = snapshot.reverseDeps.workToGroupPaths.get(workPath);
    if (oldGroups) {
      for (const gp of oldGroups) {
        const sArr = snapshot.seriesMembers.get(gp);
        if (sArr) {
          const idx = sArr.findIndex(w => w.file.path === workPath);
          if (idx >= 0) sArr.splice(idx, 1);
        }
        snapshot.reverseDeps.seriesToWorkPaths.get(gp)?.delete(workPath);

        const cArr = snapshot.collectionDirectMembers.get(gp);
        if (cArr) {
          const idx = cArr.findIndex(w => w.file.path === workPath);
          if (idx >= 0) cArr.splice(idx, 1);
        }
        snapshot.reverseDeps.collectionToWorkPaths.get(gp)?.delete(workPath);
        snapshot.groupDataCache.delete(gp);

        // Also invalidate parent collections of an old series
        const parents = snapshot.seriesParentCollections.get(gp);
        if (parents) {
          for (const p of parents) snapshot.groupDataCache.delete(p.file.path);
        }
      }
    }

    // Remove previous ambiguous links emitted by this work
    for (let i = snapshot.ambiguousLinks.length - 1; i >= 0; i--) {
      if (snapshot.ambiguousLinks[i].sourcePath === workPath) snapshot.ambiguousLinks.splice(i, 1);
    }

    snapshot.worksByPath.set(workPath, nextWorkPage);
    snapshot._updateWorkPage?.(nextWorkPage);
    const nextEntry = snapshot._rebuildWorkEntry(nextWorkPage);

    if (prevEntry) {
      const idx = snapshot.entries.indexOf(prevEntry);
      if (idx >= 0) snapshot.entries[idx] = nextEntry;
      else snapshot.entries.push(nextEntry);
    } else {
      snapshot.entries.push(nextEntry);
    }
    snapshot.entriesByPath.set(workPath, nextEntry);

    // Invalidate cached group data for newly linked groups + parent collections of new series
    const newGroups = snapshot.reverseDeps.workToGroupPaths.get(workPath);
    if (newGroups) {
      for (const gp of newGroups) {
        snapshot.groupDataCache.delete(gp);
        const parents = snapshot.seriesParentCollections.get(gp);
        if (parents) {
          for (const p of parents) snapshot.groupDataCache.delete(p.file.path);
        }
      }
    }
    return true;
  };

  /**
   * Incremental single-group update on an existing snapshot (O(|affected works| + G)).
   * Updates series/collection metadata, parent-child edges, inherited default relations,
   * and ONLY the works referencing the changed group (directly or via inherited series).
   * Falls back to returning false (triggering safe full rebuild) on new group, kind change, or rename.
   */
  const patchGroupInSnapshot = (snapshot, nextGroupPage) => {
    const groupPath = nextGroupPage?.file?.path;
    if (!snapshot || !groupPath) return false;
    const prevGroup = snapshot.groupsByPath.get(groupPath);
    if (!prevGroup) return false;
    if (prevGroup.collection_kind !== nextGroupPage.collection_kind) return false;
    if ((prevGroup.file?.name || basenameOf(groupPath)) !== (nextGroupPage.file?.name || basenameOf(groupPath))) {
      return false;
    }

    const kind = nextGroupPage.collection_kind;
    if (kind !== "series" && kind !== "collection") return false;

    const titleChanged = titleOf(prevGroup) !== titleOf(nextGroupPage);
    snapshot.groupsByPath.set(groupPath, nextGroupPage);

    // Remove previous ambiguous links emitted by this group
    for (let i = snapshot.ambiguousLinks.length - 1; i >= 0; i--) {
      if (snapshot.ambiguousLinks[i].sourcePath === groupPath) snapshot.ambiguousLinks.splice(i, 1);
    }

    if (kind === "series") {
      snapshot._updateSeriesPage?.(nextGroupPage);
      const sIdx = snapshot.series.indexOf(prevGroup);
      if (sIdx >= 0) snapshot.series[sIdx] = nextGroupPage;
      if (titleChanged) snapshot.series.sort((l, r) => compareZh(titleOf(l), titleOf(r)));

      const oldParents = snapshot.seriesParentCollections.get(groupPath) || EMPTY_ARR;
      for (let i = 0; i < oldParents.length; i++) {
        const colPath = oldParents[i].file.path;
        const linked = snapshot.collectionLinkedSeries.get(colPath);
        if (linked) {
          const idx = linked.findIndex(s => s.file.path === groupPath);
          if (idx >= 0) linked.splice(idx, 1);
        }
        snapshot.reverseDeps.collectionToSeriesPaths.get(colPath)?.delete(groupPath);
        snapshot.groupDataCache.delete(colPath);
      }

      const nextMeta = snapshot._buildSeriesMeta(nextGroupPage, true);
      snapshot._groupMeta.set(groupPath, nextMeta);
      snapshot.seriesParentCollections.set(groupPath, nextMeta.parentCollections);

      for (let i = 0; i < nextMeta.parentCollections.length; i++) {
        const colPath = nextMeta.parentCollections[i].file.path;
        const linked = snapshot.collectionLinkedSeries.get(colPath);
        if (linked) {
          linked.push(nextGroupPage);
          linked.sort((l, r) => compareZh(titleOf(l), titleOf(r)));
        }
        snapshot.reverseDeps.collectionToSeriesPaths.get(colPath)?.add(groupPath);
        snapshot.groupDataCache.delete(colPath);
      }
      snapshot.groupDataCache.delete(groupPath);

      const affectedWorks = [...(snapshot.reverseDeps.seriesToWorkPaths.get(groupPath) || EMPTY_ARR)];
      for (let i = 0; i < affectedWorks.length; i++) {
        const wPage = snapshot.worksByPath.get(affectedWorks[i]);
        if (wPage && !patchWorkInSnapshot(snapshot, wPage)) return false;
      }
      return true;
    }

    // kind === "collection"
    snapshot._updateCollectionPage?.(nextGroupPage);
    const cIdx = snapshot.collections.indexOf(prevGroup);
    if (cIdx >= 0) snapshot.collections[cIdx] = nextGroupPage;
    if (titleChanged) snapshot.collections.sort((l, r) => compareZh(titleOf(l), titleOf(r)));

    const nextColMeta = snapshot._buildCollectionMeta(nextGroupPage);
    snapshot._groupMeta.set(groupPath, nextColMeta);
    snapshot.groupDataCache.delete(groupPath);

    const affectedWorks = new Set(snapshot.reverseDeps.collectionToWorkPaths.get(groupPath) || EMPTY_ARR);
    const linkedSeriesPaths = [...(snapshot.reverseDeps.collectionToSeriesPaths.get(groupPath) || EMPTY_ARR)];
    for (let i = 0; i < linkedSeriesPaths.length; i++) {
      const sp = linkedSeriesPaths[i];
      const sMeta = snapshot._groupMeta.get(sp);
      if (sMeta) {
        for (let j = 0; j < sMeta.parentCollections.length; j++) {
          if (sMeta.parentCollections[j].file.path === groupPath) {
            sMeta.parentCollections[j] = nextGroupPage;
          }
        }
        const refreshed = snapshot._computeSeriesDefaultRelations(
          sp,
          sMeta.title,
          sMeta.seriesTerms,
          sMeta.parentCollections,
          sMeta.unresolvedParentNames
        );
        Object.assign(sMeta, refreshed);
      }
      snapshot.groupDataCache.delete(sp);
      const serWorks = snapshot.reverseDeps.seriesToWorkPaths.get(sp);
      if (serWorks) {
        for (const wp of serWorks) affectedWorks.add(wp);
      }
    }

    for (const wp of affectedWorks) {
      const wPage = snapshot.worksByPath.get(wp);
      if (wPage && !patchWorkInSnapshot(snapshot, wPage)) return false;
    }
    return true;
  };

  /**
   * High-performance search filter, single-pass type counting, and precomputed relevance sort.
   * Preserves exact matching semantics, relevance weights, and tie-breaking of 媒体库/视图/搜索/view.js.
   */
  const searchAndSort = (entries, state = {}, options = {}) => {
    const compiled = compileQuery(state.query || "");
    const status = state.status || "all";
    const ratingFilter = state.rating || "all";
    const favorite = state.favorite === true;
    const typeFilter = state.type || "all";
    const sortMode = state.sort || "relevance";
    const typeIds = Array.isArray(options.typeIds) ? options.typeIds : null;

    const counts = { all: 0 };
    if (typeIds) {
      for (let i = 0; i < typeIds.length; i++) counts[typeIds[i]] = 0;
    }

    const visible = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const page = entry.page;
      if (status !== "all" && page.status !== status) continue;
      const rating = entry.rating !== undefined ? entry.rating : numberFrom(page.rating);
      if (ratingFilter === "high" && rating < 4) continue;
      if (ratingFilter === "rated" && rating <= 0) continue;
      if (ratingFilter === "unrated" && rating > 0) continue;
      if (favorite && page.favorite !== true) continue;
      if (!matchesCompiled(entry, compiled)) continue;

      counts.all += 1;
      const mt = page.media_type;
      if (mt) counts[mt] = (counts[mt] || 0) + 1;

      if (typeFilter === "all" || mt === typeFilter) {
        visible.push(entry);
      }
    }

    if (visible.length > 1) {
      if (sortMode === "relevance" && compiled.full) {
        // Precompute relevance ONCE per matching candidate (O(M) instead of O(M log M))
        const scored = new Array(visible.length);
        for (let i = 0; i < visible.length; i++) {
          const entry = visible[i];
          scored[i] = {
            entry,
            score: scoreRelevance(entry, compiled),
            title: entry.title || titleOf(entry.page)
          };
        }
        scored.sort((a, b) => (b.score - a.score) || compareZhCn(a.title, b.title));
        for (let i = 0; i < scored.length; i++) visible[i] = scored[i].entry;
      } else if (sortMode === "rating") {
        visible.sort((a, b) => {
          const rDiff = (b.rating ?? numberFrom(b.page.rating)) - (a.rating ?? numberFrom(a.page.rating));
          return rDiff || compareZhCn(a.title || titleOf(a.page), b.title || titleOf(b.page));
        });
      } else if (sortMode === "year") {
        visible.sort((a, b) => {
          const yDiff = (b.releaseMs ?? timestampOf(b.page.release_date)) - (a.releaseMs ?? timestampOf(a.page.release_date));
          return yDiff || compareZhCn(a.title || titleOf(a.page), b.title || titleOf(b.page));
        });
      } else if (sortMode === "title") {
        visible.sort((a, b) => compareZhCn(a.title || titleOf(a.page), b.title || titleOf(b.page)));
      } else {
        visible.sort((a, b) => {
          const addDiff = (b.addedAtMs ?? timestampOf(b.page.added_at)) - (a.addedAtMs ?? timestampOf(a.page.added_at));
          if (addDiff !== 0) return addDiff;
          return (b.mtimeMs ?? timestampOf(b.page.file?.mtime)) - (a.mtimeMs ?? timestampOf(a.page.file?.mtime));
        });
      }
    }

    return {
      visible,
      counts,
      totalMatched: counts.all,
      compiled
    };
  };

  /**
   * Per-vault persistent application-level index service with event-driven invalidation,
   * Dataview revision tracking, generation guards, incremental updates, and full-rebuild fallback.
   */
  const createMediaIndexService = (vaultName = "default") => {
    let snapshot = null;
    let generation = 0;
    let needsFullRebuild = true;
    const dirtyWorks = new Map();  // workPath -> expectedMtime
    const dirtyGroups = new Map(); // groupPath -> expectedMtime
    const attachedDisposers = [];
    let attachedApp = null;
    let cacheHits = 0;
    let cacheMisses = 0;
    let incrementalUpdates = 0;
    let fullRebuilds = 0;
    let staleRejections = 0;
    let deferredLaggingChecks = 0;

    const isWorkPath = p => typeof p === "string" && p.startsWith("媒体库/作品/") && /\.md$/i.test(p);
    const isGroupPath = p => typeof p === "string" && p.startsWith("媒体库/合集/") && /\.md$/i.test(p);

    const resolveExpectedMtime = (filePath, explicitMtime) => {
      if (typeof explicitMtime === "number" && explicitMtime > 0) return explicitMtime;
      const f = attachedApp?.vault?.getAbstractFileByPath?.(filePath);
      return typeof f?.stat?.mtime === "number" ? f.stat.mtime : 0;
    };

    const markDirtyPath = (filePath, { structural = false, mtime = null } = {}) => {
      if (!filePath) return;
      if (isWorkPath(filePath)) {
        if (structural) {
          needsFullRebuild = true;
          dirtyWorks.delete(filePath);
          generation += 1;
        } else {
          const prev = dirtyWorks.get(filePath) || 0;
          const nextMtime = Math.max(prev, resolveExpectedMtime(filePath, mtime));
          dirtyWorks.set(filePath, nextMtime);
          if (dirtyWorks.size > BULK_DIRTY_THRESHOLD) needsFullRebuild = true;
        }
        return;
      }
      if (isGroupPath(filePath)) {
        if (structural) {
          needsFullRebuild = true;
          dirtyGroups.delete(filePath);
          generation += 1;
        } else {
          const prev = dirtyGroups.get(filePath) || 0;
          const nextMtime = Math.max(prev, resolveExpectedMtime(filePath, mtime));
          dirtyGroups.set(filePath, nextMtime);
          if (dirtyGroups.size > 10) needsFullRebuild = true;
        }
      }
    };

    const invalidateAll = () => {
      needsFullRebuild = true;
      dirtyWorks.clear();
      dirtyGroups.clear();
      generation += 1;
    };

    const sameLinkRef = (a, b) => {
      const la = linkPath(a);
      const lb = linkPath(b);
      if (la === lb) return true;
      if (!la || !lb) return false;
      if (!la.includes("/") || !lb.includes("/")) return basenameOf(la) === basenameOf(lb);
      return false;
    };

    /**
     * Checks whether a Dataview page has caught up with Vault file mtime and MetadataCache frontmatter.
     * Prevents prematurely marking a dirty path as synchronized while Dataview indexing lags behind.
     */
    const checkSyncState = (page, filePath, expectedMtime, app, expectedNoteType) => {
      const targetApp = app || attachedApp;
      const vaultFile = targetApp?.vault?.getAbstractFileByPath?.(filePath) || null;
      const cacheFm = vaultFile ? targetApp?.metadataCache?.getFileCache?.(vaultFile)?.frontmatter : null;
      const targetMtime = Math.floor(Math.max(expectedMtime || 0, typeof vaultFile?.stat?.mtime === "number" ? vaultFile.stat.mtime : 0));

      if (!page) {
        if (targetApp?.vault && !vaultFile) return "deleted";
        if (cacheFm && cacheFm.note_type && cacheFm.note_type !== expectedNoteType) return "irrelevant";
        if (vaultFile) return "lagging";
        return "deleted";
      }

      if (page.note_type !== expectedNoteType) {
        if (cacheFm && cacheFm.note_type === expectedNoteType) return "lagging";
        return "structural";
      }

      const pageMtime = Math.floor(timestampOf(page.file?.mtime));
      if (targetMtime > 0 && pageMtime > 0 && pageMtime + 1 < targetMtime) {
        return "lagging";
      }

      if (cacheFm) {
        if (cacheFm.title !== undefined && String(page.title ?? "") !== String(cacheFm.title ?? "")) return "lagging";
        if (expectedNoteType === "media") {
          if (cacheFm.status !== undefined && String(page.status ?? "") !== String(cacheFm.status ?? "")) return "lagging";
          if (cacheFm.series !== undefined && !sameLinkRef(page.series, cacheFm.series)) return "lagging";
        } else if (expectedNoteType === "media_collection") {
          if (cacheFm.collection_kind !== undefined && String(page.collection_kind ?? "") !== String(cacheFm.collection_kind ?? "")) {
            return "lagging";
          }
          if (Array.isArray(cacheFm.collections)) {
            const pageCols = toArray(page.collections);
            if (pageCols.length !== cacheFm.collections.length) return "lagging";
          }
        }
      }

      return "synced";
    };

    const getDvRevision = app => {
      const rev = app?.plugins?.plugins?.dataview?.index?.revision;
      return typeof rev === "number" ? rev : null;
    };

    const signatureOfTypeMeta = typeMeta => {
      if (!typeMeta || typeof typeMeta !== "object") return "";
      const keys = Object.keys(typeMeta).sort();
      return keys.map(k => `${k}:${typeMeta[k]?.label || ""}`).join("|");
    };

    const attachApp = (app, doc = null) => {
      if (!app || attachedApp === app) return;
      detachApp();
      attachedApp = app;

      const onVault = (evt, handler) => {
        if (typeof app.vault?.on !== "function") return;
        const ref = app.vault.on(evt, handler);
        attachedDisposers.push(() => app.vault.offref?.(ref));
      };
      onVault("create", file => markDirtyPath(file?.path, { structural: false, mtime: file?.stat?.mtime }));
      onVault("delete", file => markDirtyPath(file?.path, { structural: true }));
      onVault("rename", (file, oldPath) => {
        if (isWorkPath(oldPath) || isWorkPath(file?.path) || isGroupPath(oldPath) || isGroupPath(file?.path)) {
          invalidateAll();
        }
      });

      if (typeof app.metadataCache?.on === "function") {
        const ref = app.metadataCache.on("changed", file => markDirtyPath(file?.path, { structural: false, mtime: file?.stat?.mtime }));
        attachedDisposers.push(() => app.metadataCache.offref?.(ref));
      }

      if (typeof app.workspace?.on === "function") {
        const ref = app.workspace.on("dataview:refresh-views", () => {
          // Do NOT blindly clear snapshot; dvRevision check in getSnapshot validates actual Dataview state.
        });
        attachedDisposers.push(() => app.workspace.offref?.(ref));
      }

      const targetDoc = doc || (typeof document !== "undefined" ? document : null);
      if (targetDoc && typeof targetDoc.addEventListener === "function") {
        const onTypesChange = event => {
          const changedVault = event?.detail?.vaultName;
          if (!changedVault || changedVault === vaultName) invalidateAll();
        };
        targetDoc.addEventListener("media-library-types-change", onTypesChange);
        attachedDisposers.push(() => targetDoc.removeEventListener?.("media-library-types-change", onTypesChange));
      }
    };

    const detachApp = () => {
      for (const fn of attachedDisposers.splice(0)) {
        try { fn(); } catch {}
      }
      attachedApp = null;
    };

    /**
     * Synchronous snapshot accessor used by DataviewJS views.
     * - Warm hit: O(1) (< 0.01ms) when revision, typeMeta, and dirty sets are clean.
     * - Incremental patch: O(k * deg(work)) when only a small set of works changed.
     * - Safe full rebuild: O(W + G + E) on cold build, rename/delete, group change, or bulk import.
     */
    const getSnapshot = ({ app = null, dv = null, works = null, groups = null, typeMeta = {}, forceRebuild = false } = {}) => {
      if (app) attachApp(app);
      const resolvedDv = dv || app?.plugins?.plugins?.dataview?.api || null;
      const dvRevision = getDvRevision(app);
      const typeSig = signatureOfTypeMeta(typeMeta);

      // Detect Dataview revision change when no explicit work array override was passed
      const dvChanged = snapshot && dvRevision !== null && snapshot.dvRevision !== dvRevision;
      if (dvChanged && dirtyWorks.size === 0 && dirtyGroups.size === 0) {
        // Dataview index advanced asynchronously after a prior event or external change -> rebuild safely
        needsFullRebuild = true;
      }

      const canUseWarmCache = Boolean(
        snapshot
        && !forceRebuild
        && !needsFullRebuild
        && dirtyWorks.size === 0
        && dirtyGroups.size === 0
        && snapshot.typeMetaSignature === typeSig
        && !dvChanged
      );

      if (canUseWarmCache) {
        cacheHits += 1;
        return snapshot;
      }

      cacheMisses += 1;

      // Attempt fast incremental update when ONLY a small number of works/groups are dirty
      const canIncremental = Boolean(
        snapshot
        && !forceRebuild
        && !needsFullRebuild
        && (dirtyWorks.size > 0 || dirtyGroups.size > 0)
        && dirtyWorks.size <= BULK_DIRTY_THRESHOLD
        && dirtyGroups.size <= 10
        && snapshot.typeMetaSignature === typeSig
        && (typeof resolvedDv?.page === "function" || Array.isArray(works) || Array.isArray(groups))
      );

      if (canIncremental) {
        let needsRebuildForStructural = false;
        let patchedAny = false;

        if (dirtyGroups.size > 0) {
          const groupsMap = Array.isArray(groups)
            ? new Map(groups.map(g => [g?.file?.path, g]))
            : null;
          if (!groupsMap && typeof resolvedDv?.page !== "function") {
            needsRebuildForStructural = true;
          } else {
            for (const [gp, expMtime] of [...dirtyGroups.entries()]) {
              const freshGroup = groupsMap ? groupsMap.get(gp) : resolvedDv.page(gp);
              const syncState = checkSyncState(freshGroup, gp, expMtime, app, "media_collection");
              if (syncState === "lagging") {
                deferredLaggingChecks += 1;
                continue;
              }
              if (syncState === "irrelevant") {
                dirtyGroups.delete(gp);
                continue;
              }
              if (syncState !== "synced") {
                needsRebuildForStructural = true;
                break;
              }
              if (!patchGroupInSnapshot(snapshot, freshGroup)) {
                needsRebuildForStructural = true;
                break;
              }
              dirtyGroups.delete(gp);
              patchedAny = true;
            }
          }
        }

        if (!needsRebuildForStructural && dirtyWorks.size > 0) {
          const worksMap = Array.isArray(works)
            ? new Map(works.map(w => [w?.file?.path, w]))
            : null;
          if (!worksMap && typeof resolvedDv?.page !== "function") {
            needsRebuildForStructural = true;
          } else {
            for (const [wp, expMtime] of [...dirtyWorks.entries()]) {
              const freshPage = worksMap ? worksMap.get(wp) : resolvedDv.page(wp);
              const syncState = checkSyncState(freshPage, wp, expMtime, app, "media");
              if (syncState === "lagging") {
                deferredLaggingChecks += 1;
                continue;
              }
              if (syncState === "irrelevant") {
                dirtyWorks.delete(wp);
                continue;
              }
              if (syncState !== "synced") {
                needsRebuildForStructural = true;
                break;
              }
              if (!patchWorkInSnapshot(snapshot, freshPage)) {
                needsRebuildForStructural = true;
                break;
              }
              dirtyWorks.delete(wp);
              patchedAny = true;
            }
          }
        }

        if (!needsRebuildForStructural) {
          if (patchedAny) {
            generation += 1;
            snapshot.generation = generation;
            snapshot.builtAt = Date.now();
            incrementalUpdates += 1;
          }
          if (dirtyGroups.size === 0 && dirtyWorks.size === 0) {
            snapshot.dvRevision = dvRevision;
          }
          return snapshot;
        }
      }

      // Full rebuild fallback (safe & linear O(W + G + E))
      const loadedWorks = Array.isArray(works)
        ? works
        : (resolvedDv ? resolvedDv.pages('"媒体库/作品"').where(p => p.note_type === "media").array() : []);
      const loadedGroups = Array.isArray(groups)
        ? groups
        : (resolvedDv ? resolvedDv.pages('"媒体库/合集"').where(p => p.note_type === "media_collection").array() : []);

      generation += 1;
      snapshot = buildSnapshot({
        works: loadedWorks,
        groups: loadedGroups,
        typeMeta,
        generation,
        dvRevision,
        typeMetaSignature: typeSig
      });
      needsFullRebuild = false;

      // Retain any dirty entries whose Dataview page still lags behind disk/MetadataCache
      for (const [wp, expMtime] of [...dirtyWorks.entries()]) {
        const st = checkSyncState(snapshot.worksByPath.get(wp), wp, expMtime, app, "media");
        if (st !== "lagging") dirtyWorks.delete(wp);
        else deferredLaggingChecks += 1;
      }
      for (const [gp, expMtime] of [...dirtyGroups.entries()]) {
        const st = checkSyncState(snapshot.groupsByPath.get(gp), gp, expMtime, app, "media_collection");
        if (st !== "lagging") dirtyGroups.delete(gp);
        else deferredLaggingChecks += 1;
      }
      fullRebuilds += 1;
      return snapshot;
    };

    /**
     * Generation-guarded async snapshot builder: rejects committing stale async builds
     * if invalidation or a newer build occurred while loading.
     */
    const buildAsync = async (loader, { app = null, typeMeta = {} } = {}) => {
      if (app) attachApp(app);
      const myGen = ++generation;
      const typeSig = signatureOfTypeMeta(typeMeta);
      const dvRevisionAtStart = getDvRevision(app);
      const loaded = await loader();
      const dvRevisionAtEnd = getDvRevision(app);
      if (myGen !== generation || (dvRevisionAtStart !== null && dvRevisionAtEnd !== null && dvRevisionAtStart !== dvRevisionAtEnd)) {
        staleRejections += 1;
        return { committed: false, reason: "STALE_GENERATION", snapshot };
      }
      snapshot = buildSnapshot({
        works: loaded?.works || [],
        groups: loaded?.groups || [],
        typeMeta,
        generation: myGen,
        dvRevision: dvRevisionAtEnd,
        typeMetaSignature: typeSig
      });
      needsFullRebuild = false;
      dirtyWorks.clear();
      dirtyGroups.clear();
      fullRebuilds += 1;
      return { committed: true, snapshot };
    };

    const dispose = () => {
      detachApp();
      snapshot = null;
      dirtyWorks.clear();
      dirtyGroups.clear();
      needsFullRebuild = true;
      generation += 1;
    };

    return {
      version: MEDIA_INDEX_VERSION,
      vaultName,
      attachApp,
      detachApp,
      markDirtyPath,
      invalidateAll,
      getGeneration: () => generation,
      peekSnapshot: () => snapshot,
      getSnapshot,
      buildAsync,
      dispose,
      getStats: () => ({
        vaultName,
        generation,
        hasSnapshot: Boolean(snapshot),
        worksCount: snapshot?.entries?.length || 0,
        groupsCount: snapshot?.groupsByPath?.size || 0,
        dirtyWorks: dirtyWorks.size,
        dirtyGroups: dirtyGroups.size,
        needsFullRebuild,
        attachedListeners: attachedDisposers.length,
        cacheHits,
        cacheMisses,
        incrementalUpdates,
        fullRebuilds,
        staleRejections,
        deferredLaggingChecks
      })
    };
  };

  const createVaultIndexManager = () => {
    const byVault = new Map();

    const getForVault = (appOrVaultName, doc = null) => {
      const vaultName = typeof appOrVaultName === "string"
        ? appOrVaultName
        : (appOrVaultName?.vault?.getName?.() || "default");
      let service = byVault.get(vaultName);
      if (!service) {
        service = createMediaIndexService(vaultName);
        byVault.set(vaultName, service);
      }
      if (appOrVaultName && typeof appOrVaultName === "object" && appOrVaultName.vault) {
        service.attachApp(appOrVaultName, doc);
      }
      return service;
    };

    const disposeVault = vaultName => {
      const service = byVault.get(vaultName);
      if (!service) return;
      service.dispose();
      byVault.delete(vaultName);
    };

    const disposeAll = () => {
      for (const service of [...byVault.values()]) service.dispose();
      byVault.clear();
    };

    return {
      version: MEDIA_INDEX_VERSION,
      normalizeText,
      compileQuery,
      matchesCompiled,
      scoreRelevance,
      buildSnapshot,
      patchWorkInSnapshot,
      patchGroupInSnapshot,
      searchAndSort,
      getForVault,
      disposeVault,
      disposeAll,
      createMediaIndexService,
      createVaultIndexManager,
      _debugVaultCount: () => byVault.size
    };
  };

  if (typeof window !== "undefined") {
    if (window.__mediaLibraryIndex && window.__mediaLibraryIndex.version !== MEDIA_INDEX_VERSION) {
      try { window.__mediaLibraryIndex.disposeAll?.(); } catch {}
    }
    if (!window.__mediaLibraryIndex || window.__mediaLibraryIndex.version !== MEDIA_INDEX_VERSION) {
      window.__mediaLibraryIndex = createVaultIndexManager();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      MEDIA_INDEX_VERSION,
      AMBIGUOUS,
      normalizeText,
      compileQuery,
      matchesCompiled,
      scoreRelevance,
      buildSnapshot,
      patchWorkInSnapshot,
      patchGroupInSnapshot,
      searchAndSort,
      createMediaIndexService,
      createVaultIndexManager
    };
  }
})();

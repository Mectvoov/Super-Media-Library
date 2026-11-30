/**
 * Deterministic synthetic media-library dataset and Markdown fixture builders.
 * Contains zero personal data and zero machine-specific paths.
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TYPES = ["movie", "tv", "anime", "book", "game", "documentary", "variety", "music", "short_drama"];
const TYPE_META = {
  book: { id: "book", label: "图书" },
  tv: { id: "tv", label: "电视剧" },
  movie: { id: "movie", label: "电影" },
  anime: { id: "anime", label: "动漫" },
  game: { id: "game", label: "游戏" },
  variety: { id: "variety", label: "综艺" },
  documentary: { id: "documentary", label: "纪录片" },
  music: { id: "music", label: "音乐" },
  short_drama: { id: "short_drama", label: "短剧" }
};
const STATUSES = ["待体验", "进行中", "暂停", "已完成", "弃置"];
const GENRES = ["剧情", "科幻", "悬疑", "动画", "奇幻", "犯罪", "冒险", "历史", "喜剧", "动作", "心理", "纪录"];
const PEOPLE = ["测试导演甲", "测试作者乙", "测试演员丙", "测试监制丁", "测试制作人戊", "测试编剧己"];
const PLATFORMS = ["PS5", "PC", "Nintendo Switch", "Steam Deck"];
const TITLE_FRAGMENTS = [
  "星际穿越与时间尽头的档案馆",
  "赛博朋克都市边缘的最后一位观察者",
  "银河铁道之夜：重制完全版典藏辑",
  "被遗忘的深海文明与古代航海日志",
  "克莱因蓝色的黄昏：夏日物语",
  "无尽回廊与平行宇宙编年史"
];

function buildWorkMarkdown({
  title,
  mediaType = "tv",
  mediaFormat = "series",
  status = "进行中",
  currentField = "current_episode",
  current = 2,
  totalField = "episode_count",
  total = 12,
  experienceIndex = 1,
  startedAt = "2026-01-02",
  finishedAt = "",
  rating = 4,
  series = "",
  collections = [],
  related = [],
  includeViews = true,
  includeGallery = false
}) {
  const formatList = arr => arr.length ? "\n" + arr.map(x => `  - ${JSON.stringify(x)}`).join("\n") : " []";
  const body = includeViews
    ? [
        "",
        "```dataviewjs",
        'await dv.view("媒体库/视图/作品头图")',
        "```",
        "",
        `# ${title}`,
        "",
        "> [!media-control] 我的记录",
        "> **状态** `INPUT[inlineSelect(option(待体验), option(进行中), option(已完成), option(暂停), option(弃置)):status]`",
        '> **评分** <span class="media-rating-control">—</span>',
        "> **收藏** `INPUT[toggle:favorite]`",
        '> **进度** <span class="media-progress-control">—</span>',
        ">",
        "> ```dataviewjs",
        '> await dv.view("媒体库/视图/作品关系")',
        "> ```",
        ...(includeGallery
          ? ["", "## 图库", "", "```dataviewjs", 'await dv.view("媒体库/视图/作品图库")', "```"]
          : [])
      ].join("\n")
    : `\n# ${title}\n`;

  return [
    "---",
    "note_type: media",
    `media_type: ${mediaType}`,
    `media_format: ${mediaFormat}`,
    `title: ${JSON.stringify(title)}`,
    `status: ${status}`,
    `${currentField}: ${current}`,
    `${totalField}: ${total}`,
    `experience_index: ${experienceIndex}`,
    `started_at: ${startedAt}`,
    `finished_at: ${finishedAt}`,
    "last_activity_at: 2026-11-29",
    "added_at: 2026-01-01",
    `rating: ${rating ?? ""}`,
    `series: ${series ? JSON.stringify(series) : ""}`,
    `collections:${formatList(collections)}`,
    `related:${formatList(related)}`,
    "cssclasses:",
    "  - media-library-note",
    "---",
    body
  ].join("\n");
}

function buildCollectionMarkdown({ title, kind = "collection", collections = [] }) {
  const colYaml = collections.length
    ? "\n" + collections.map(x => `  - ${JSON.stringify(x)}`).join("\n")
    : " []";
  return [
    "---",
    "note_type: media_collection",
    `collection_kind: ${kind}`,
    `title: ${JSON.stringify(title)}`,
    `collections:${colYaml}`,
    "cssclasses:",
    "  - media-library-page",
    "---",
    "",
    "```dataviewjs",
    'await dv.view("媒体库/视图/合集页")',
    "```"
  ].join("\n");
}

function generateSyntheticDataset(N, seedBase = 20261129) {
  const rand = mulberry32(seedBase + N);
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const numSeries = Math.max(5, Math.min(200, Math.round(N / 20)));
  const numCollections = Math.max(4, Math.min(120, Math.round(N / 30)));

  const collections = [];
  for (let i = 0; i < numCollections; i++) {
    const name = `合成主题合集 ${String(i + 1).padStart(3, "0")}`;
    collections.push({
      note_type: "media_collection",
      collection_kind: "collection",
      title: name,
      description: `第 ${i + 1} 个跨类型主题合成合集`,
      aliases: [`合集${i + 1}`],
      collections: [],
      cover: i % 5 === 0 ? "" : `[[媒体库/合集/封面/col-${i}.jpg]]`,
      file: { name, path: `媒体库/合集/${name}.md`, mtime: 1730000000000 + i * 1000 }
    });
  }

  const series = [];
  for (let i = 0; i < numSeries; i++) {
    const name = `合成长篇系列 ${String(i + 1).padStart(3, "0")}`;
    const parentCols = [];
    if (rand() < 0.7) parentCols.push(`[[${pick(collections).file.name}]]`);
    if (rand() < 0.25) parentCols.push(`[[${pick(collections).file.name}]]`);
    series.push({
      note_type: "media_collection",
      collection_kind: "series",
      title: name,
      description: `第 ${i + 1} 个多部曲合成系列`,
      aliases: [`系列${i + 1}`],
      collections: [...new Set(parentCols)],
      cover: i % 6 === 0 ? "" : `[[媒体库/合集/封面/ser-${i}.jpg]]`,
      file: { name, path: `媒体库/合集/${name}.md`, mtime: 1730000000000 + i * 1000 }
    });
  }

  const groups = [...collections, ...series];
  const works = [];
  const records = [];

  for (let i = 0; i < N; i++) {
    const type = TYPES[i % TYPES.length];
    const year = 1995 + (i % 32);
    const month = String((i % 12) + 1).padStart(2, "0");
    const day = String((i % 28) + 1).padStart(2, "0");
    const status = STATUSES[i % 10 < 5 ? 3 : i % 10 < 7 ? 0 : i % 10 < 8 ? 1 : i % 10 < 9 ? 2 : 4];
    const rating = status === "已完成" || rand() < 0.45 ? (Math.floor(rand() * 10) + 1) * 0.5 : null;
    const baseTitle = `${TITLE_FRAGMENTS[i % TITLE_FRAGMENTS.length]} 第${(i % 9) + 1}部 #${i + 1}`;
    const fileName = `${baseTitle}（${year}）`;
    const filePath = `媒体库/作品/${fileName}.md`;
    const assignedSeries = rand() < 0.45 ? `[[${series[i % numSeries].file.name}]]` : "";
    const directCols = [];
    if (rand() < 0.35) directCols.push(`[[${collections[i % numCollections].file.name}]]`);
    if (rand() < 0.12) directCols.push(`[[${collections[(i * 7) % numCollections].file.name}]]`);

    const work = {
      note_type: "media",
      media_type: type,
      media_format: type === "book" ? "book" : type === "movie" ? "movie" : (type === "game" || type === "music") ? type : "series",
      title: baseTitle,
      original_title: `Synthetic Odyssey Vol.${i + 1}`,
      aliases: [`别名${i + 1}`],
      status,
      rating,
      favorite: i % 11 === 0,
      release_date: `${year}-${month}-${day}`,
      added_at: `202${(i % 6) + 1}-${month}-${day}`,
      started_at: status !== "待体验" ? `2026-${month}-01` : "",
      finished_at: status === "已完成" ? `2026-${month}-${day}` : "",
      last_activity_at: `2026-${month}-${day}`,
      experience_index: i % 8 === 0 ? 2 : 1,
      cover: i % 7 === 0 ? "" : `[[媒体库/作品/封面/w-${i}.jpg]]`,
      genres: [GENRES[i % GENRES.length], GENRES[(i + 3) % GENRES.length]],
      directors: [PEOPLE[i % PEOPLE.length]],
      authors: type === "book" ? [PEOPLE[(i + 1) % PEOPLE.length]] : [],
      cast: [PEOPLE[(i + 2) % PEOPLE.length]],
      platforms: type === "game" ? [PLATFORMS[i % PLATFORMS.length]] : [],
      developer: type === "game" ? PEOPLE[(i + 4) % PEOPLE.length] : "",
      country: ["日本", "中国", "美国", "英国"][i % 4],
      language: ["日语", "汉语", "英语"][i % 3],
      page_count: type === "book" ? 320 + (i % 400) : null,
      current_page: type === "book" ? (status === "已完成" ? 320 + (i % 400) : i % 200) : null,
      episode_count: ["tv", "anime", "variety", "short_drama"].includes(type) ? 12 + (i % 24) : null,
      current_episode: ["tv", "anime", "variety", "short_drama"].includes(type) ? (status === "已完成" ? 12 + (i % 24) : i % 12) : null,
      runtime_minutes: type === "movie" || type === "documentary" ? 95 + (i % 80) : null,
      current_minutes: type === "movie" || type === "documentary" ? (status === "已完成" ? 95 + (i % 80) : i % 90) : null,
      progress_percent: type === "game" || type === "music" ? (status === "已完成" ? 100 : (i * 5) % 100) : null,
      series: assignedSeries,
      collections: [...new Set(directCols)],
      related: [],
      source: "douban",
      source_id: String(1000000 + i),
      file: { name: fileName, path: filePath, mtime: 1730000000000 + i * 5000 }
    };
    works.push(work);

    if (status === "已完成" || status === "弃置") {
      const recYear = 2024 + (i % 3);
      for (let idx = 1; idx <= work.experience_index; idx++) {
        const y = idx === 1 && work.experience_index === 2 ? recYear - 1 : recYear;
        const recName = `${fileName} · 第${idx}次`;
        records.push({
          note_type: "media_experience",
          work: `[[${filePath.replace(/\.md$/, "")}|${baseTitle}]]`,
          experience_index: idx,
          record_state: "ended",
          result: status === "弃置" ? "abandoned" : "completed",
          record_origin: "tracked",
          date_certainty: i % 15 === 0 ? "approximate" : "exact",
          year_verified: true,
          verified_year: y,
          started_at: `${i % 9 === 0 ? y - 1 : y}-${month}-01`,
          ended_at: `${y}-${month}-${day}`,
          progress_value: work.runtime_minutes || work.episode_count || work.page_count || 100,
          progress_total: work.runtime_minutes || work.episode_count || work.page_count || 100,
          progress_unit: type === "book" ? "page" : type === "movie" ? "minute" : (type === "game" || type === "music") ? "percent" : "episode",
          experience_rating: rating,
          file: { name: recName, path: `媒体库/记录/${y}/${recName}.md`, mtime: 1730000000000 + i * 5000 }
        });
      }
    }
  }

  for (let i = 0; i < N; i += 5) {
    const j = (i + 1) % N;
    works[i].related.push(`[[${works[j].file.name}]]`);
    works[j].related.push(`[[${works[i].file.name}]]`);
  }

  return { works, groups, collections, series, records };
}

module.exports = {
  TYPES,
  TYPE_META,
  buildWorkMarkdown,
  buildCollectionMarkdown,
  generateSyntheticDataset
};

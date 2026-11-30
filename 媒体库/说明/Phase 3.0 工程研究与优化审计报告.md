---
cssclasses:
  - media-library-page
  - media-library-guide
---

# Super-Media-Library — Phase 3.0 工程研究与优化审计报告

- **审计基线**：`fd33036ceac9da52ccc69bafe09f77ecb58e5337`（Klein Spectrum 3.0 视觉已冻结）
- **仓库**：`https://github.com/Mectvoov/Super-Media-Library`
- **审计环境**：macOS、Obsidian Desktop（Electron `1.14.5` / App `1.15.1`）、Dataview `0.5.68`、QuickAdd `2.33.1`、Meta Bind `1.5.1`、Douban `2.5.0`、Imagine `2.1.0`（定制版）、Homepage `4.6.0`、Claudian `2.3.48`、Node.js `v24.21.0`
- **工作区保护状态**：本阶段为纯工程研究与审计，**未修改任何生产应用代码、CSS 样式、`.obsidian/appearance.json` 或个人作品/记录数据**，并原样保留工作区未提交的 `媒体库/视图/导航栏/view.js` 顶部挂载修复。全部实测均使用隔离的临时夹具（`SML-AUDIT-*` / `SML-LIFE-*` / `SML-BENCH`），并在运行结束后全部清理归零。

---

## 1. 当前架构与依赖关系图

### 1.1 代码库规模与分层基线

截至 `fd33036`，项目第一方应用逻辑分布在 **24 个 JavaScript 视图脚本**与 **1 个内联脚本首页**（合计约 **9,734 行**核心代码），外加 `媒体库/配置/*.json`（2 个配置文件）、`媒体库/视图/数据表/*.base`（7 个 Bases 视图）以及 `.obsidian/snippets/media-library.css`（11,494 行 / 316 KB 统一样式层）。

| 层级 | 文件 / 视图 | 行数 | 职责 | 挂载的 `window.__*` 全局对象 |
| --- | --- | ---: | --- | --- |
| **桥接与基础控制器** | `媒体库/视图/接口/view.js` | 47 | 通过 `dv.api.executeJs` 桥接 `require("obsidian")` | `__mediaLibraryObsidian`, `__mediaLibraryObsidianReady` |
| | `媒体库/视图/主题/view.js` | 62 | 外观模式（system/light/dark）与 `MutationObserver` | `__mediaLibraryThemeControllers` |
| | `媒体库/视图/类型/view.js` | 269 | 9 类媒体定义、`作品类型.json` 读写与 `inferFormat` | `__mediaLibraryTypeControllers` |
| | `媒体库/视图/导入适配/view.js` | 139 | QuickAdd 桌面/移动端入口与豆瓣宏自动升级 | `__mediaLibraryImportAdapter` |
| | `媒体库/视图/领域/view.js` | 45 | 进度字段配置、`formatFor`、单文件串行写队列 `runFileWrite`、`saveReflection` | `__mediaLibraryDomain` (v2) |
| | `媒体库/视图/查询/view.js` | 178 | 文本归一化、`createIndex`、匹配、状态持久化、滚动恢复、渲染防抖 | `__mediaLibraryQuery` (v5) |
| | `媒体库/视图/作品卡片/view.js` | 16 | 封面懒加载与降级占位挂载 | `__mediaLibraryCardArtwork` |
| | `媒体库/视图/删除/view.js` | 168 | 带写队列、快照校验与回滚的笔记移入回收站 | `__mediaLibraryDeletion` (v2) |
| | `媒体库/视图/健康规则/view.js` | 80 | 孤立记录、重复体验、日期冲突与来源重复只读检查 | `__mediaLibraryHealth` (v1) |
| | `媒体库/视图/豆瓣配置/view.js` | 141 | 导入前校验与安全恢复豆瓣插件路径/模板配置 | `__mediaLibraryDoubanConfig` (v1) |
| | `媒体库/视图/主题/豆瓣分类导入.js` | 167 | QuickAdd UserScript：劫持豆瓣单次导入并归类为动漫/综艺/纪录片/短剧 | `__mediaLibraryDoubanImportSessions` |
| | `媒体库/视图/入口动作/view.js` | 235 | 新增作品弹窗、类型管理弹窗、新建合集本地化 | `__mediaLibraryEntryActions` |
| | `媒体库/视图/导航栏/view.js` | 56 | 共享顶部主导航与二级导航（工作区含顶部防错位修复） | — |
| **核心业务视图** | `媒体库/首页.md` | 787 | 首页仪表盘、继续体验步进/完成、待体验随机抽选、独立历史写入 | — |
| | `媒体库/视图/作品头图/view.js` | 2,430 | 详情头图、封面/横幅编辑、资料编辑、评分、进度、日期、体验历史、重试/重看 | — |
| | `媒体库/视图/合集页/view.js` | 969 | 系列/合集详情页、封面/横幅、管理系列/批量增删成员（自带批写回滚） | — |
| | `媒体库/视图/作品图库/view.js` | 937 | 目录图组扫描、拖拽/粘贴入库、Imagine 联动、`gallery` 镜像同步 | `__mediaLibraryGalleryWatchers` |
| | `媒体库/视图/作品关系/view.js` | 534 | 详情页系列/直接合集/双向相关作品管理（自带批写回滚） | — |
| | `媒体库/视图/回顾/view.js` | 522 | 年度回顾统计、月度柱图、类型分布、完成规模、筛选与完整记录 | — |
| | `媒体库/视图/体验记录/view.js` | 518 | 单次历史记录详情、编辑、年份目录迁移及与当前作品的双向同步 | — |
| | `媒体库/视图/合集关系索引/view.js` | 495 | 合集与系列双栏关系浏览器与移动端详情切换 | — |
| | `媒体库/视图/搜索/view.js` | 443 | 全库搜索、多维筛选、相关度排序、滚动与筛选状态持久化 | — |
| | `媒体库/视图/类别页/view.js` | 382 | 全部作品/待体验/暂停中/9 大类型浏览页、海报与列表视图 | — |
| | `媒体库/视图/心得/view.js` | 78 | 单次体验心得编辑器与 `WeakMap` 草稿保留 | `__mediaLibraryReflectionDrafts` |
| | `媒体库/视图/健康/view.js` | 25 | 数据健康检查只读报告页 | — |

### 1.2 依赖与数据流拓扑图

```mermaid
flowchart TD
    subgraph Plugins["外部插件与 Obsidian 运行时"]
        OBS["Obsidian Vault / FileManager / MetadataCache"]
        DV["Dataview 0.5.68 (dv.pages / dv.view)"]
        MB["Meta Bind 1.5.1 (inlineSelect / imageSuggester)"]
        QA["QuickAdd 2.33.1 (Multi / Template / UserScript)"]
        DB["Douban 2.5.0"]
        IMG["Imagine 2.1.0 定制版"]
    end

    subgraph Controllers["全局单例控制器层 (window.__mediaLibrary*)"]
        API["接口/view.js\n__Obsidian"]
        THEME["主题/view.js\n__ThemeControllers"]
        TYPE["类型/view.js\n__TypeControllers (v8)"]
        ADAPT["导入适配/view.js\n__ImportAdapter (v5)"]
        DOMAIN["领域/view.js\n__Domain (v2: runFileWrite)"]
        QUERY["查询/view.js\n__Query (v5: createIndex)"]
        CARD["作品卡片/view.js\n__CardArtwork"]
        DEL["删除/view.js\n__Deletion (v2)"]
        HEALTH["健康规则/view.js\n__Health (v1)"]
        DBCFG["豆瓣配置/view.js\n__DoubanConfig (v1)"]
        ENTRY["入口动作/view.js\n__EntryActions"]
        NAV["导航栏/view.js"]
    end

    subgraph Views["页面视图层"]
        HOME["首页.md\n(独立进度+独立历史写入)"]
        HERO["作品头图/view.js (2430行)\n(独立进度+独立历史+日期+评分)"]
        REL["作品关系/view.js\n(绕过Domain写队列)"]
        GAL["作品图库/view.js\n(绕过Domain写队列+Watcher泄漏)"]
        COL["合集页/view.js\n(绕过Domain写队列)"]
        COLIDX["合集关系索引/view.js\n(O(G*W)扫描+MQL泄漏)"]
        SEARCH["搜索/view.js\n(全量重建索引+全量DOM重绘)"]
        CAT["类别页/view.js\n(全量重建索引+切换视图重绘)"]
        REV["回顾/view.js\n(重跑Health+全页empty)"]
        EXP["体验记录/view.js\n(走Domain写队列+无条件回滚)"]
        REF["心得/view.js\n(乐观锁保存)"]
    end

    DV --> Views
    THEME --> API
    THEME --> TYPE
    TYPE --> ADAPT
    NAV --> THEME
    NAV --> ENTRY
    ADAPT --> QA
    QA --> DBCFG
    DBCFG --> DB

    HOME --> DOMAIN & THEME & NAV & CARD
    HERO --> DOMAIN & THEME & DEL & NAV & MB & IMG
    REL -. "直接调 processFrontMatter" .-> OBS
    COL -. "直接调 processFrontMatter" .-> OBS
    GAL -. "直接调 processFrontMatter / modify" .-> OBS
    GAL --> IMG
    SEARCH --> QUERY & THEME & NAV & CARD
    CAT --> QUERY & THEME & NAV & CARD
    REV --> HEALTH & THEME
    EXP --> DOMAIN & THEME & REF
    DEL --> DOMAIN
    DOMAIN --> OBS
```

### 1.3 架构核心观察

1. **写路径分裂**：`domain.runFileWrite` 仅覆盖了 `首页.md`、`作品头图/view.js`、`体验记录/view.js`、`删除/view.js` 与 `心得/view.js`；而 `作品关系/view.js`、`合集页/view.js`、`作品图库/view.js`、`类型/view.js` 及 `豆瓣分类导入.js` **全部绕过写队列直接调用 `processFrontMatter` 或 `vault.modify`**。
2. **领域逻辑多处重复且分叉**：进度读写、历史快照生成与更新、关系链接匹配（`linkPath`/`pointsTo`）、多文件批量写入与回滚（`applyFrontmatterBatch`）在 3～5 个视图中各自拷贝维护，导致在一处修复的并发缺陷（如首页的步进竞态和 `删除/view.js` 的条件回滚校验）在其余视图中全部遗漏。
3. **无统一组件生命周期绑定**：几乎所有 `dataviewjs` 视图均未将订阅、观察器或第三方挂载对象注册到 `dv.component.register(...)`，导致视图关闭或重渲染后资源长期残留。

---

## 2. 已确认缺陷与复现步骤（Confirmed Defects）

以下 **11 项缺陷**均已通过隔离的临时夹具（`SML-AUDIT-*`、`SML-LIFE-*`）在真实运行的 Obsidian 桌面端完成受控复现与量化验证，复现脚本位于会话临时目录 `scratch/phase3-data-integrity-repro.js`、`scratch/phase3-data-integrity-extra.js` 与 `scratch/phase3-lifecycle-audit.js`。

### 缺陷清单总览

| 编号 | 严重度 | 类别 | 位置 | 实测复现结果 |
| --- | --- | --- | --- | --- |
| **D1** | **P0** | 进度并发丢失更新 | `媒体库/视图/作品头图/view.js:1430, 1521-1586` | 双详情窗格同点 `+`：预期 `4`，实得 **`3`**（丢失更新复现） |
| **D2** | **P0** | 首页与详情并发丢失更新 | `媒体库/视图/作品头图/view.js:1521-1586` × `媒体库/首页.md:473-493` | 首页与详情同点 `+`：预期 `4`，实得 **`3`**（丢失更新复现） |
| **D3** | **P0** | 陈旧 `experience_index` 倒写与陈旧总量截断 | `媒体库/视图/作品头图/view.js:453-455, 1428, 1532-1535` | 外部将总量改为 `24` 且进入第 `2` 次体验后，陈旧详情窗格输入 `18`：进度被截断为 **`12`**，且 **`experience_index` 被覆盖倒退回 `1`** |
| **D4** | **P1** | 陈旧详情页/首页控件篡改已暂停作品 | `媒体库/视图/作品头图/view.js:1521-1556`；`媒体库/首页.md:476-489` | 外部将状态改为 `暂停` 后，陈旧详情页（`5→6`）与陈旧首页卡（`4→5`）点击 `+` 均在 `status: 暂停` 下直接推进了进度 |
| **D5** | **P1** | 作品形式切换后陈旧控件写入错误字段 | `媒体库/视图/作品头图/view.js:18, 1422, 1532` | 纪录片由 `movie` 切换为 `series` 后，陈旧详情控件点击 `+` 仍写入 `current_minutes: 40` |
| **D6** | **P0** | 双详情窗格同时完成触发 `vault.create` 竞态失败 | `媒体库/视图/作品头图/view.js:1597-1611, 1796-1808` | 双详情窗格同点“标记完成”：`vault.create` 并发调用 **2 次**，第 2 次抛出 **`File already exists.`** |
| **D7** | **P0** | 同名不同子目录作品历史文件名碰撞覆盖 | `媒体库/视图/作品头图/view.js:1800-1812`；`媒体库/首页.md:185-196` | `媒体库/作品/SML-AUDIT-H2.md` 与 `媒体库/作品/本地测试导入/SML-AUDIT-H2.md` 依次完成后，仅存 **1 个**历史文件，后者静默覆盖前者 `work` 指向与数据 |
| **D8** | **P0** | 关系写入绕过写队列且以陈旧快照抹除并发合集 | `媒体库/视图/作品关系/view.js:106-109, 176-182, 484-488` | 写过程 `domain.runFileWrite` 调用 **`0` 次**；外部新增 `COLB` 后陈旧详情页新增 `COLC`，最终 `collections` 仅剩 `[COLA, COLC]`，**`COLB` 被静默抹除** |
| **D9** | **P0** | 关系与合集批写回滚无条件覆盖并发修改 | `媒体库/视图/作品关系/view.js:145-154`；`媒体库/视图/合集页/view.js:70-79` | 注入第 2 文件失败前向第 1 文件写入并发关联/合集，回滚均将第 1 文件重置为 `[]`，**并发修改被彻底抹除** |
| **D10** | **P0** | 图库 `vault.on("modify")` 监听器与脱离 DOM 永久泄漏 | `媒体库/视图/作品图库/view.js:920-937` | 开关 6 部新作品后，`__mediaLibraryGalleryWatchers` 由 `18→24`（`+6`），`app.vault._.modify` 由 `27→33`（`+6`）；重命名与删除后均残留；重开同作品仍绑定旧脱离闭包 |
| **D11** | **P1** | Meta Bind `mountable` 从未卸载造成对象与订阅累积 | `媒体库/视图/作品头图/view.js:326-328`；`媒体库/视图/合集页/view.js:305-307` | 详情页关闭后 `mountHost.metaBindMountable.mounted` 仍为 **`true`**；运行中 Vault 的 `metaBind.mb.mountableManager.activeMountables` 已累积至 **`109` 个** |

### 关键缺陷复现步骤摘要

1. **D1 / D2（详情页进度并发丢失更新）**：创建 `status: 进行中, current_episode: 2, episode_count: 12` 的测试剧集笔记；在分屏双窗格同时打开该详情页（或左首页、右详情页）；同时触发两侧 `+` 按钮。由于 `作品头图/view.js:1586` 直接将本地闭包 `savedProgress + config.step`（即 `3`）作为绝对值传给 `commit`，且 `writeFields`（`L453-455`）直接覆盖 `frontmatter[field]`，两次点击最终只写入 `3` 而非 `4`。
2. **D3（陈旧 `experience_index` 倒写）**：打开测试作品详情页（此时闭包捕获 `total=12`、`liveExperienceIndex=1`）；从另一窗格或外部 `processFrontMatter` 将 `episode_count` 改为 `24`、推进至 `experience_index: 2, current_episode: 0`；在原陈旧详情页输入框键入 `18` 并触发 `change`。`mountProgress` 用旧 `total=12` 截断为 `12`，并通过 `updates.experience_index = liveExperienceIndex`（`L1534`）直接把 `experience_index` 覆写回 `1`。
3. **D6 / D7（历史并发建档失败与跨子目录覆盖）**：
   - D6：将测试作品进度设为满值 `12/12`、`status: 进行中`，双窗格同时打开并点击“标记完成”。`completeButton`（`L1597`）未在队列内判断状态是否已由他人转为 `已完成`，两侧均派发 `media-progress-status-saved`，在 `upsertExperienceSnapshot`（`L1796-1808`）中均于 `runFileWrite` 之外执行 `app.vault.create`，导致第 2 次建档抛出 `File already exists.`。
   - D7：在 `媒体库/作品/SML-AUDIT-H2.md` 与 `媒体库/作品/本地测试导入/SML-AUDIT-H2.md` 分别建档并先后完成。由于历史文件名仅取 `page.file.name`（不含子路径或唯一标识），且 `getAbstractFileByPath(path)` 命中已有文件后不校验 `work` 归属直接覆写 `snapshot.work`，第二部作品直接覆盖了第一部作品的历史记录。
4. **D8 / D9（关系写入绕过队列、快照覆盖与回滚覆盖）**：在测试作品中设置 `collections: ["[[COLA]]"]` 并打开详情页；外部添加 `COLB` 后在旧详情页点击添加 `COLC`，`作品关系/view.js:486-487` 使用页面打开时的 `currentCollections` 覆写整个数组，直接抹除 `COLB`。进一步对双文件批量写（相关作品或合集添加 2 部作品）的第 2 个文件注入错误，并在失败前对第 1 个文件追加并发编辑；`applyFrontmatterBatch` 回滚时直接调用 `restoreField`，未像 `删除/view.js:80` 那样比对 `snapshot.after`，导致第 1 个文件的并发编辑被彻底回滚抹除。
5. **D10 / D11（图库监听器与 Meta Bind 挂载泄漏）**：依次新建并打开、关闭 6 个含图库视图的测试作品，统计 `window.__mediaLibraryGalleryWatchers.size` 与 `app.vault._.modify.length`，两者精确各增 6；随后重命名其中 1 个并删除另 1 个，Map 中旧路径键全部残留；对第 4 个作品检查 `mountHost.metaBindMountable.mounted`，在 `leaf.detach()` 300ms 后依然为 `true`。

---

## 3. 疑似风险与代码证据（Suspected Risks）

以下风险通过静态代码审计识别，在特定时序、异常或操作路径下可触发，但尚未在所有组合下完成破坏性复现，与已确认缺陷严格区分：

| 编号 | 风险等级 | 风险描述 | 代码位置 | 说明 / 触发条件 |
| --- | --- | --- | --- | --- |
| **R1** | **高** | 单详情页通过 Meta Bind 下拉改为 `已完成` 时存在三路 `setTimeout` 竞态 | `媒体库/视图/作品头图/view.js:1654, 2028, 2337` | 同一 `change` 事件分别在 80ms（`commit(total)` → `syncEndedSnapshot`）、80ms（`finished_at.commit` → `syncEndedSnapshot`）和 360ms（`finalizeExperience` → `upsertExperienceSnapshot`）触发写入。本次模拟派发合成 `change` 时因 Meta Bind 尚未先写 `status: 已完成`，80ms 路径提前返回未报错；但真实交互中若 Meta Bind 在 80ms 前落盘，两路 80ms 回调将并发竞争 `vault.create`。 |
| **R2** | **高** | 详情页进度/评分/日期回滚同样无条件覆盖并发修改 | `媒体库/视图/作品头图/view.js:1345, 1560-1564, 1965`；`媒体库/视图/体验记录/view.js:491-500` | 均在 catch 中直接写入 `previousProgress` / `previous` / `restoreFields`，未检查字段是否已被其他窗格更新。 |
| **R3** | **中** | 首页手动编辑弹窗（`window.prompt`）使用陈旧 `state.total` 与 `hasStartedDate` | `媒体库/首页.md:469-471, 520-530` | 若作品打开首页时 `started_at` 为空、随后在详情页补填了历史开始日期，再直接点击首页进度数字手动修改（未先点 `+/-`），`addMissingStartDate` 会用 `localToday()` 覆盖已有 `started_at`；同时 `clampedCurrent` 基于旧 `state.total` 截断。 |
| **R4** | **中** | `合集关系索引/view.js` 绑定 `MediaQueryList` 监听器从未释放 | `媒体库/视图/合集关系索引/view.js:174, 492` | `compactLayout.addEventListener("change", syncMobileVisibility)` 未通过 `dv.component.register` 解绑，每次打开/重渲染合集索引页都会把包含 `allWorks`/`dataCache`/`root` 的闭包挂在全局 `MediaQueryList` 上。 |
| **R5** | **中** | 详情页 `confirmButton`（开始重看）与 `finalizeExperience` 之间存在无锁窗口 | `媒体库/视图/作品头图/view.js:2289-2305` | 先 `finalizeExperience`（释放锁），再 `writeFrontmatter` 将 `experience_index + 1`，且没有在第二次写入内校验状态未被他人改为 `进行中` 或已被另一窗格重开，并发双点“确认开始”可能将次数跳增两次。 |
| **R6** | **中** | `作品图库/view.js` 的 `syncNoteImages` 并发整文件 `vault.modify` 覆盖风险 | `媒体库/视图/作品图库/view.js:815-879` | 未经 `domain.runFileWrite` 串行化，先 `vault.read`，经过多次异步 `createBinary` 后直接 `vault.modify(target, nextText)`；若期间用户修改了 frontmatter（进度/评分）或正文，将被旧 `text` 快照整体覆写。 |
| **R7** | **中** | `合集页/view.js` 向系列添加作品未在写事务内二次校验 `frontmatter.series` | `媒体库/视图/合集页/view.js:628, 687-688` | 仅在弹窗打开时将已有 `series` 的作品标灰禁用；若保存前其他窗格刚为该作品设置了另一系列，`frontmatter.series = currentGroupLink` 会静默覆盖。 |
| **R8** | **中** | 详情页 `ResizeObserver` 仅在下次回调触发时检测 `!root.isConnected` | `媒体库/视图/作品头图/view.js:119-125` | 若元素脱离后不再触发 resize 回调，`ResizeObserver` 保持观察引用直至 GC；通过 `dv.component.register(() => resizeObserver.disconnect())` 显式释放更安全。 |
| **R9** | **低** | Meta Bind 图片选择器 `MutationObserver` 未在弹窗关闭时显式 `disconnect` | `媒体库/视图/作品头图/view.js:193-197`；`媒体库/视图/合集页/view.js:283-287` | 挂在 `.mb-image-suggester-modal` 元素属性上，若未来 Meta Bind 改为复用弹窗 DOM 则会反复触发本地化扫描。 |
| **R10** | **低** | 首页与详情页 `upsertCompletedExperience` 逻辑分叉导致的 `migrated` / `待确认` 语义不一致 | `媒体库/首页.md:173-215` vs `媒体库/视图/作品头图/view.js:1764-1843` | 首页版本硬编码 `媒体库/记录/${endedAt.slice(0, 4)}`、新建模板缺少 `record_state: ended`、不感知 `current_experience_origin`，且在队列外用 `metadataCache` 读 `wasReopened`。 |
| **R11** | **低** | `回顾/view.js` 与 `合集页/view.js` 图片未统一懒加载且部分使用 CSS `backgroundImage` | `媒体库/视图/回顾/view.js:392, 413, 493`；`媒体库/视图/合集页/view.js:933` | 回顾页全部封面走 `style.backgroundImage`（浏览器无法利用 `loading="lazy"` 与 `decoding="async"`），合集页成员时间轴 `<img>` 未加 `loading="lazy"`，大合集/大年度记录时会一次性发起全部图片解码。 |

---

## 4. 性能基准方法论与实测结果（Performance Baseline）

### 4.1 基准方法论与双层测量设计

为兼顾**真实 Obsidian/Chromium 端到端开销**与 **5,000～10,000 部大规模算法退化曲线**，且不破坏用户真实 Vault 的 Dataview 索引与个人数据，本审计采用严格分离的双层基准方法：

1. **Tier A（真实 Obsidian 端到端实测，`scratch/phase3-bench-live.js`）**：
   - 规模：**100 / 500 / 1,000 部作品**（加真实 Vault 原有 38 部作品，实际搜索/全部作品视图渲染卡片为 `138 / 538 / 1,038` 张）。
   - 数据构成：9 种媒体类型均匀分布、长中文标题与英文原名、多题材/主创元数据、4～40 个合集与 5～50 个系列（含直接归属与系列继承）、60/300/600 条体验记录、约 86% 真实本地封面 + 14% 缺图降级。
   - 隔离路径：全部写入 `媒体库/{作品,合集,记录}/SML-BENCH/`，等待 Dataview 索引完成，每项页面操作测 **5～20 次**（报告首次冷值、中位数、p95），结束后彻底删除 `SML-BENCH` 目录并断言残留文件为 `0`。
2. **Tier B（生产算法纯 JS 扩展性实测，`scratch/phase3-bench-scale.js`）**：
   - 规模：**100 / 500 / 1,000 / 5,000 / 10,000 部作品**（4～120 个合集、5～200 个系列、67～6,750 条体验记录）。
   - 执行方式：在 Node.js `v24.21.0` 中通过 `vm` 原样加载仓库内 `媒体库/视图/查询/view.js` 与 `媒体库/视图/健康规则/view.js`，并原样运行 `搜索/view.js`、`合集关系索引/view.js`、`回顾/view.js` 的筛选/排序/关系解析/年度聚合函数（不含 Obsidian IPC 与 DOM 渲染开销，专门隔离 JS CPU 与算法复杂度）。
   - **说明**：未在用户活体 Obsidian Vault 中直接生成 5,000～10,000 个真实 Markdown 文件，以避免长时间阻塞用户的 Dataview IndexedDB 重建；5,000 与 10,000 规模的 DOM 渲染耗时通过 Tier A 的实测线性斜率外推标明为**推算值**，绝不冒充实测值。

### 4.2 媒体库基础启动与控制器解析开销（活体 Vault 实测）

- **当前 Vault 基线**（38 部作品、0 个合集、10 条记录、共 89 个 Markdown 文件）：
  - `dv.pages()` 三目录查询耗时：**`1.0 ms`**。
  - 9 个共享控制器脚本（`接口`/`主题`/`类型`/`领域`/`查询`/`作品卡片`/`删除`/`健康规则`/`导入适配`，共 `44,585 bytes`）冷读取 + `new Function` 编译总计：**`1.5 ms`**（单项 `0.1～0.2 ms`）。
  - `.obsidian/snippets/media-library.css` 体积：**`316.3 KB` / `11,494` 行**（样式冻结，暂不计入代码优化范围）。
- **结论**：Obsidian 启动阶段归因于媒体库脚本控制器本身的冷解析开销极低（`< 2 ms`）；真正的启动与首屏瓶颈取决于 Vault 规模增大后 **Dataview 启动建索引**与**各页面视图打开时的同步全量扫描 + 全量 DOM 挂载**。

### 4.3 Tier A：真实 Obsidian 端到端基准结果（100 / 500 / 1,000 合成作品）

| 指标（真实 Obsidian + Dataview） | 100 作品（实渲染 138 卡） | 500 作品（实渲染 538 卡） | 1,000 作品（实渲染 1,038 卡） | 扩展趋势与观察 |
| --- | --- | --- | --- | --- |
| **首页可用耗时**（冷 / 中位 / p95） | `84.0 / 79.3 / 84.0 ms` | `98.1 / 85.6 / 98.1 ms` | `142.7 / 106.4 / 142.7 ms` | DOM 由 `502 → 1,314 → 2,331`（折叠区 `<details>` 仍同步渲染全部进行中卡片） |
| **作品详情页渲染**（冷 / 中位 / p95） | `86.1 / 86.1 / 88.9 ms` | `84.9 / 79.6 / 84.9 ms` | `98.4 / 98.4 / 116.0 ms` | DOM 恒定 `896`；但 `作品关系` 每次打开仍扫全库 `dv.pages` |
| **搜索页首次打开**（冷 / 中位 / p95） | `100.8 / 82.9 / 100.8 ms` | `270.7 / 270.7 / 274.3 ms` | **`528.4 / 517.3 / 536.0 ms`** | DOM 暴涨 **`2,066 → 7,749 → 14,856`**（约 14.3 节点/卡），图片 895 张 |
| **搜索输入响应**（含 120ms 防抖） | `168.0 / 166.7 / 168.0 ms` | `177.3 / 200.0 / 216.6 ms` | `218.8 / 220.4 / 233.4 ms` | 扣除 120ms 防抖后，渲染+绘制由 `~47ms` 升至 `~100ms`（命中子集） |
| **搜索状态筛选切换**（冷 / 中位 / p95） | `32.8 / 33.2 / 50.1 ms` | `76.8 / 76.8 / 156.7 ms` | **`149.8 / 149.8 / 308.5 ms`** | 每次筛选 `resultGrid.empty()` 全量销毁重建 DOM |
| **搜索全量排序切换**（冷 / 中位 / p95） | `43.2 / 49.3 / 50.5 ms` | `166.5 / 166.9 / 168.2 ms` | **`341.7 / 329.8 / 341.7 ms`** | 1,038 卡整页销毁重建阻塞主线程 >20 帧 |
| **搜索页滚动帧间隔**（中位 / p95） | `16.65 / 16.8 ms`（0 掉帧） | `16.65 / 17.0 ms`（0 掉帧） | `16.7 / 33.3 ms`（临界掉帧） | 14,856 节点下 p95 已达 2 帧预算（33.3ms） |
| **全部作品类别页打开**（冷 / 中位 / p95） | `71.0 / 71.0 / 72.7 ms` | `174.8 / 174.8 / 176.8 ms` | **`373.2 / 361.3 / 543.9 ms`** | DOM `1,636 → 6,130 → 11,746` |
| **类别页海报/列表切换**（冷 / 中位 / p95） | `31.1 / 33.2 / 33.4 ms` | `119.6 / 113.9 / 121.0 ms` | **`165.3 / 205.1 / 210.4 ms`** | 仅切换 CSS `.is-list` 却调用全量 `render()` 重建全部卡片！ |
| **合集关系索引打开**（冷 / 中位 / p95） | `28.1 / 33.2 / 44.3 ms` | `55.8 / 58.3 / 67.5 ms` | `78.9 / 78.9 / 79.7 ms` | 1,000 作品/90 组仍可接受，但复杂度为 `O(G·W)`，5,000+ 时急剧恶化（见 Tier B） |
| **年度回顾页打开**（冷 / 中位 / p95） | `72.8 / 59.2 / 72.8 ms` | `138.9 / 138.9 / 264.4 ms` | **`238.6 / 239.5 / 249.1 ms`** | DOM `1,218 → 4,677 → 9,018`；`imgCount: 0`（全用 `background-image`，无懒加载） |
| **单次进度写入延迟**（20 样本，中位 / p95） | `0.65 / 1.4 ms` | `1.35 / 2.8 ms` | `1.8 / 3.6 ms` | `runFileWrite` + `processFrontMatter` 写入非常快，非瓶颈 |
| **重复开关详情页 10 轮**（堆变化） | `322.5 → 330.1 MB` (`+7.5 MB`) | `390.6 → 412.6 MB` (`+22.0 MB`) | `567.7 → 632.5 MB` (`+64.7 MB`) | 每次打开都泄漏 Meta Bind 挂载对象，GC 难以完全回收 |

### 4.4 Tier B：生产算法纯 JS 扩展性基准（100 ～ 10,000 作品，Node.js v24.21.0）

| 算法环节（中位数 / p95，ms） | 100 作品 (9 组) | 500 作品 (42 组) | 1,000 作品 (83 组) | 5,000 作品 (320 组) | 10,000 作品 (320 组) | 实测复杂度 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **搜索索引构建** (`query.createIndex`) | `3.63 / 5.43` | `19.22 / 20.28` | `42.46 / 46.30` | **`309.79 / 315.28`** | **`615.21 / 625.93`** | **`O(N · G)`**（每次开页重建） |
| **窄命中搜索+相关度排序** | `0.12 / 0.32` | `0.62 / 0.82` | `1.33 / 1.49` | `6.50 / 7.22` | `13.15 / 15.13` | `O(N + M log M)` |
| **宽命中相关度排序**（全量命中对比） | `4.15` → 优化 `0.11` | `1.55` → `0.36` | `1.83` → `0.53` | `7.45` → `2.53` | `16.26` → `5.29` | 排序比较器内重算 `relevance()`，预计算快 **3×–4×** |
| **全量标题排序** (`localeCompare`) | `0.14 / 3.46` | `0.80 / 0.95` | `1.66 / 1.91` | `8.90 / 9.76` | `18.71 / 19.25` | `O(N log N)` |
| **全量最近加入排序** (`Date.parse`) | `0.16 / 0.28` | `0.96 / 1.28` | `2.01 / 2.68` | `10.88 / 11.48` | `22.90 / 23.45` | 每次比较重复 `Date.parse()` |
| **合集关系全量解析** (`dataFor` 全组) | `0.09 / 0.46` | `1.63 / 1.94` | `6.75 / 9.02` | **`127.32 / 130.29`** | **`260.10 / 264.65`** | **`O((C + S + C·k) · W)`** |
| **年度回顾计算**（含 `health.inspect`） | `0.17 / 0.58` | `0.67 / 0.92` | `1.40 / 1.91` | `6.54 / 8.15` | `14.25 / 17.51` | `O(W + R)`（轻量） |
| **Node 进程堆内存** (`heapUsed`) | `6.06 MB` | `30.60 MB` | `26.99 MB` | `85.12 MB` | `115.71 MB` | 索引文本副本线性增长 |

### 4.5 核心瓶颈归因与虚拟化阈值判断

1. **第一大瓶颈：全量 DOM 创建与销毁（100～1,000 作品已显性卡顿）**
   - 对比 Tier A 与 Tier B 在 **1,000 作品**下的数据：搜索页全量排序纯 JS 仅需 **`~2 ms`**，但在真实 Obsidian 中耗时 **`329.8 ms`**——**超过 99% 的耗时消耗在 `resultGrid.empty()` + 同步创建 1,038 张卡片（14,856 个 DOM 元素）及其布局重排上！**
   - 同样，类别页网格/列表切换耗时 **`205.1 ms`**，纯粹是误触全量 `render()` 所致；仅切换 `.is-list` 类可降至 `< 5 ms`。
   - **推算（非实测）**：按 1,000 作品 ≈ 14,856 DOM 节点 / 330 ms 重绘外推，5,000 作品将产生约 **72,000 个 DOM 节点**、单次打开/排序阻塞 **1.8～2.5 秒以上**，10,000 作品将达到 **~145,000 个 DOM 节点**，基本不可交互。
2. **第二大瓶颈：无共享缓存的 `O(N · G)` 关系索引构建（1,000 → 10,000 作品主导 JS 阻塞）**
   - `查询/view.js` 的 `relationsFor` 与 `合集关系索引/view.js` 的 `dataFor` 均在嵌套循环中反复调用正则 `linkPath` 和线性 `.find`/`.filter`，5,000～10,000 作品时纯 JS 即消耗 **310～615 ms**（搜索/类别页）与 **127～260 ms**（合集索引页）。改用预建 `Map` 反向索引可将两项均压至 **`< 15 ms`**（降维至 `O(N + G)`）。
3. **关于虚拟列表（Virtualization）的理性判断**：
   - **≤ 500 作品**：分批渲染（如首批 60～80 张 + `IntersectionObserver` 增量追加 / “加载更多”）+ 保留现有节点复用 + CSS `content-visibility: auto; contain-intrinsic-size` 已可将首屏压至 `< 50 ms`，且完全不破坏 Obsidian 原生查找（`Cmd+F`）、键盘 Tab 导航、网格自适应列数与现有滚动位置恢复语义。
   - **≥ 1,000～2,000 作品**：当用户滚到底部累计挂载 >1,000 张卡片时，DOM 体积仍会逼近 15,000+ 节点导致滚动 p95 掉帧（实测 1,000 作品已触及 `33.3 ms`）。因此建议**分阶段推进**：Phase 3.4 先落地共享索引 + 增量分批渲染（Paged/Chunked Rendering）+ `content-visibility: auto`；仅在 5,000+ 实测仍出现滚动掉帧或内存压力时，再评估按行分组的轻量级窗口化虚拟网格（绝不引入重型外部框架依赖）。

---

## 5. 外部工程研究来源与评估（External Research Sources）

| # | 来源与 URL | 核心实现方案 | 优势 | 劣势 | 项目兼容性 | 许可证 | 复杂度 | 采纳建议 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Obsidian Developer Docs — `FileManager.processFrontMatter` & `MetadataCache`**<br>https://docs.obsidian.md/Reference/TypeScript+API/FileManager/processFrontMatter | 原子读-改-写 YAML Frontmatter；理解 `MetadataCache` 异步滞后特性，写后校验不信任刚落盘的 `getFileCache` | 保留用户 YAML 排版与正文，避免整文件 `vault.modify` 冲突 | 仅保证单次 YAML 原子读写，不提供跨操作读-改-写串行化或 CAS 校验 | **原生完全兼容** | 官方 API 文档 | 低 | **采纳**：所有写入必须经 `domain.runFileWrite` 包裹 `processFrontMatter` 并在回调内读取最新字段做 CAS/边界计算 |
| 2 | **Obsidian Developer Docs — `Component` (`registerEvent` / `registerDomEvent` / `register`)**<br>https://docs.obsidian.md/Reference/TypeScript+API/Component | 将所有 Vault/Workspace 事件、DOM 监听、Observer 和自定义清理函数注册到组件生命周期，卸载时自动释放 | 彻底消除幽灵监听与内存泄漏，官方标准范式 | DataviewJS 内需谨慎确认 `dv.component` 在重渲染时的卸载行为（见下项） | **完全兼容**（需核实 `dv.component` 生命周期） | 官方 API 文档 | 低 | **采纳**：封装统一 `LifecycleScope`，优先绑定 `dv.component.register` 并叠加 `isConnected` 守卫与按容器替换清理 |
| 3 | **Dataview (`blacksmithgu/obsidian-dataview`)**<br>https://github.com/blacksmithgu/obsidian-dataview | 文件夹级精准查询 `dv.pages('"dir"')`；注意 DataviewJS 重渲染时子组件清理盲区与全局刷新开销 | 与当前架构 100% 一致，零额外依赖 | 每次 `dataview:refresh-views` 重跑整页 JS；`dv.pages()` 无跨页派生索引缓存 | **当前底座** | MIT | 低 | **采纳最佳实践**：收窄刷新触发范围，派生索引挂在 Vault 级内存缓存并由 `metadataCache`/`vault` 事件增量失效 |
| 4 | **Datacore (`blacksmithgu/datacore`)**<br>https://github.com/blacksmithgu/datacore | 依赖 Obsidian 原生 `MetadataCache` 增量事件（`changed`/`rename`/`delete`）维护修订号（`$revision`）与按需失效的内存索引，避免全库重扫 | 修订号失效机制极其轻量，O(1) 判断缓存是否陈旧 | 插件本体仍在演进，引入 Preact + 新查询语言迁移成本极高 | **架构思想高度兼容**，插件本体不建议直接替换 | MIT | 中（借鉴索引修订号思路） | **采纳思想，不引入依赖**：在共享索引服务中用单调递增 `revision` + `metadataCache.on("changed")` + `vault.on("rename"/"delete")` 实现精准失效 |
| 5 | **Obsidian Meta Bind (`mProjectsCode/obsidian-meta-bind-plugin`)**<br>https://github.com/mProjectsCode/obsidian-meta-bind-plugin | API 手动创建的 `Mountable`（`createInlineFieldOfTypeFromString`）必须配对调用 `mountable.unmount()` 并挂接 Obsidian `Component` 卸载钩子 | 直接根治实测确认的 **109 个** `activeMountables` 泄漏 | 依赖 Meta Bind 内部 API 版本稳定性 | **高度兼容**（当前已用其 API） | GPL-3.0（仅调用公开 API，不复制源码） | 低 | **立即采纳**：为 `作品头图` 与 `合集页` 的 `mountable` 绑定卸载清理 |
| 6 | **Obsidian Projects (`marcusolsson/obsidian-projects`)**<br>https://github.com/marcusolsson/obsidian-projects | 将 Vault 文件夹作为源，在内存构建轻量表/关系索引供多视图共享，写操作走乐观 UI + 安全 Frontmatter 回写 | 完美契合“Markdown 为唯一事实源 + 内存索引加速多视图”的本地优先模型 | 完整插件框架较重 | **模式高度兼容** | Apache-2.0（仅借鉴模式） | 中 | **采纳模式**：构建共享 `MediaIndexService` 统一服务搜索、类别、合集索引与关系编辑器 |
| 7 | **Obsidian Media DB (`mProjectsCode/obsidian-media-db-plugin`)**<br>https://github.com/mProjectsCode/obsidian-media-db-plugin | 可配置字段映射、外部来源导入与本地海报缓存路径约定 | 证明本地缓存封面与模板化字段映射的可靠性 | GPL-3.0 协议；外部 API 聚合逻辑与本项目 Douban/QuickAdd 路径不同 | 仅作架构对照参考 | GPL-3.0（严禁直接复制代码） | — | **不引入**：保持本项目自主元数据字典与 Douban/QuickAdd 适配层 |
| 8 | **TanStack Virtual (`TanStack/virtual`)**<br>https://github.com/TanStack/virtual | 无头（Headless）视口虚拟化引擎，仅挂载可视区 + overscan 节点 | 10,000+ 条目下 DOM 节点恒定为数十个，60 FPS 滚动 | 引入外部打包依赖，且虚拟网格会破坏浏览器原生 `Cmd+F` 搜索、多列 CSS 自适应与滚动恢复 | **DataviewJS 模式下需构建流程，兼容性差** | MIT | 高 | **暂不采纳**：仅在 5,000+ 作品实测分批渲染仍无法满足流畅度、且步入混合插件架构后再评估 |
| 9 | **MDN CSS `content-visibility: auto` & `img decoding="async"`**<br>https://developer.mozilla.org/en-US/docs/Web/CSS/content-visibility | 跳过视口外卡片的布局与绘制计算；搭配 `contain-intrinsic-size` 防止滚动条跳动，图片使用原生 `loading="lazy"` + `decoding="async"` | 零依赖、原生 Chromium 支持、不破坏 `Cmd+F` 与键盘导航 | 需为卡片提供合理的估算高度以避免滚动条轻微抖动（且本阶段 UI 样式冻结，需后续审批后微调） | **完全兼容** | Web 标准 | 极低 | **采纳（作为 Phase 3.4 性能手段）**：与分批渲染组合使用，避免过早引入复杂虚拟滚动 |
| 10 | **Node.js Built-in Test Runner (`node:test` + `node:assert/strict`)**<br>https://nodejs.org/api/test.html | Node 24 原生测试运行器，零 `npm` 依赖即可运行单元、并发、故障注入与算法基准测试 | **零依赖、启动毫秒级**，与纯 JS 领域服务无缝配合，CI 极简 | 不含真实 DOM/Obsidian 宿主（需配对轻量内存 mock 或 Obsidian CLI 活体套件） | **100% 兼容**（本地已装 Node v24.21.0） | MIT（Node 内置） | 低 | **采纳**：作为核心单元/并发/完整性测试运行器 |
| 11 | **Obsidian Test Mocks (`mnaoumov/obsidian-test-mocks`) & Vitest**<br>https://github.com/mnaoumov/obsidian-test-mocks | 完整的 `obsidian.d.ts` 内存模拟套件，配合 Vitest 在 Node/happy-dom 中运行插件测试 | 模拟 API 覆盖度高 | 需要 `package.json` + Vitest + TypeScript 生态依赖，对当前无构建步骤的纯 Vault 仓库偏重 | 仅适合 Strategy B/C（独立插件仓库） | MIT | 中 | **暂不采纳（留作 Strategy B/C 备选）**：当前阶段自写 ~150 行精准 `App`/`Vault`/`FileManager` 内存模拟即可满足 `node:test` 零依赖测试 |

---

## 6. 架构演进方案与权衡分析（Architecture Alternatives）

### 6.1 共享领域服务收敛范围

无论最终采用哪种交付形态，当前散落在 7 个大视图中的业务逻辑都应收敛为 **6 个高内聚、零 UI 耦合的共享服务模块**（纯函数 + 可注入 `app` 依赖，便于 `node:test` 脱离 Obsidian 单测）：

1. **`MediaDomainRules`**：媒体类型/形式推断（`formatFor`）、进度字段与边界计算、状态流转规则、字段校验。
2. **`WriteCoordinator`**：单文件串行队列（`runFileWrite`）、多文件按字典序加锁防死锁批写（`runMultiFileWrite`）、带 CAS 校验的条件回滚（复用并升级 `删除/view.js` 的 `snapshot.after` 校验，彻底取代无条件 `restoreField`）。
3. **`ProgressCommandService`**：统一的步进（相对增量）、绝对值编辑、标记完成命令；所有计算均在 `processFrontMatter` 事务内基于最新 frontmatter 校验 `experience_index`、`status`、`media_format` 与 `total`，供首页与详情页共用同一套实现。
4. **`ExperienceHistoryService`**：统一的历史记录定位、防碰撞命名（含子目录消歧或唯一键校验）、队列内建档（杜绝 `vault.create` 竞态）、结束快照同步、重开撤销与开始下一次体验事务，彻底消灭首页与详情页两套分叉实现。
5. **`RelationshipService`**：统一的系列、直接合集、双向相关作品读写服务，全部经 `WriteCoordinator` 并在事务内合并最新 `frontmatter.collections`/`related`，带条件回滚保护。
6. **`MediaIndexService` & `LifecycleRegistry`**：
   - `MediaIndexService`：Vault 级内存索引（`worksByPath`、`groupsByPath`、反向成员映射 `worksBySeries` / `worksByCollection`、预归一化搜索项与时间戳），基于 `metadataCache.on("changed")` + `vault.on("create"/"rename"/"delete")` 按修订号增量失效，替代搜索/类别/合集索引/关系编辑器的反复 `O(N·G)` 全量扫描。
   - `LifecycleRegistry`：统一托管 `EventRef`、DOM 监听、`MediaQueryList`、`MutationObserver`、`ResizeObserver` 与 Meta Bind `Mountable`，自动挂接 `dv.component.register` 并提供按容器/按路径热替换清理。

### 6.2 三种架构策略对比

| 评估维度 | 策略 A：延续 DataviewJS + 共享服务模块 | 策略 B：混合架构（轻量自研服务插件 + 现有 DataviewJS 视图） | 策略 C：迁移为完整独立 Obsidian 插件 |
| --- | --- | --- | --- |
| **实现形态** | 在 `媒体库/视图/核心/` 下拆分纯 JS 服务模块，通过 `dv.view()` 按版本号挂载到命名空间（或导出供 Node 直接 `require`/加载测试） | 新增极简 TypeScript 插件（仅承载索引缓存、写队列、领域命令与 `Plugin.registerEvent` 生命周期），视图仍保留 DataviewJS 渐进迁移 | 用自定义 `ItemView`/React/Preact 彻底取代全部 DataviewJS 视图与 Meta Bind 控件 |
| **开发成本** | **低**（2–3 周可完成 Phase 3.1–3.6 全部目标） | **中**（增加 TS 构建链、插件发布与双层接口维护） | **极高**（需重写全部 10+ 视图、所有弹窗、移动端适配与 CSS 挂载） |
| **运行性能** | **高**（共享内存索引 + 增量 DOM 渲染可将 1,000 作品搜索/排序压至 `< 50 ms`，5,000 作品索引构建 `< 20 ms`） | **很高**（真正拥有插件级常驻 `Component` 与文件监听，零 `dv.view` 桥接成本） | **最高**（原生虚拟滚动、细粒度响应、无需 Dataview 即可运行） |
| **可维护性与可测试性** | **高**（纯 JS 领域模块可直接由 `node:test` 运行，无构建步骤，用户打开 Vault 即可读改） | **高**（TS 静态类型检查 + 单测；但视图层与插件层跨边界调试成本增加） | **极高**（完整工程化 TS 仓库、统一打包） |
| **用户安装复杂度** | **极低（零新增安装步骤）**，Clone Vault 即用，完全兼容现有 README 流程 | **中**（需随库分发自研插件二进制或社区商店审核，类似当前 Imagine 定制版维护负担） | **高**（需改造模板、用户升级迁移指南，且脱离原 Markdown 渲染习惯） |
| **迁移风险与向后兼容性** | **极低**：100% 保留 Markdown、Frontmatter、Klein Spectrum 3.0 CSS 与现有 Dataview/Meta Bind 生态 | **中**：存在新旧插件版本失配风险（如只更新了笔记未更新插件 `main.js`） | **极高**：破坏性重构，极易引入回归且与当前“冻结 UI、稳健演进”目标冲突 |
| **推荐结论** | **✅ Phase 3 强烈推荐（首选主线）** | **⏳ 中远期可选演进路径**（当用户规模普遍突破 5,000+ 作品或需要脱离 Dataview 时） | **❌ 当前不推荐**（收益/成本比失衡） |

### 6.3 策略 A 的关键边界与防退化设计

采用策略 A 时，必须显式规避传统 DataviewJS 的两个弱点：
1. **脚本可测试性**：将共享服务核心逻辑写成标准 UMD/纯 JS 模块（或无 Obsidian 全局依赖的工厂函数 `createDomainService(deps)`），让 `媒体库/视图/核心/*.js` 既能被 `dv.view()` 执行挂载，也能被 Node.js `node:test` 直接加载执行 100% 真实生产代码测试（杜绝测试与生产代码双写漂移）。
2. **生命周期可靠性**：在 `LifecycleRegistry` 中采用“双保险”——优先调用 `dv.component.register(dispose)`，同时为同一 `watchKey`/宿主容器建立替换式清理（重渲染即先调用旧 `dispose`），并在触发回调时校验 `container.isConnected` 自动自毁，确保即便 Dataview 在某版本未触发子组件卸载也不会永久泄漏。

---

## 7. 推荐测试基础设施（Testing Infrastructure）

### 7.1 历史临时回归脚本资产盘点（14 个脚本均完整可回收）

经核查，`/tmp/` 与当前会话 `scratch/` 中保留了 14 个先前阶段的验证脚本（以及本次 Phase 3.0 新建的 5 个审计/基准脚本），资产现状如下：

| 类别 | 现有脚本路径 | 行数 | 原覆盖内容 | 回收价值 |
| --- | --- | ---: | --- | --- |
| **并发与数据完整性（Node 单测）** | `/tmp/sml251.js` | 34 | 首页步进并发队列与边界单测 | 合并入 `tests/unit/progress.test.js` |
| | `scratch/test-complete-unit.js` | 289 | 首页并发完成、状态竞争、去重历史单测 | 合并入 `tests/unit/history.test.js` |
| **活体并发与交互验证（Obsidian）** | `/tmp/sml251-live.js` | 87 | 活体双窗格步进、搜索重置、滚动恢复 | 合并入 `tests/live/concurrency.live.js` |
| | `/tmp/sml252.js` | 74 | 多窗格步进与完成轨迹追踪 | 合并入 `tests/live/concurrency.live.js` |
| | `scratch/test-complete-live.js` | 188 | 活体首页并发完成与历史校验 | 合并入 `tests/live/history.live.js` |
| | `scratch/test-anime-douban.js` | 212 | 豆瓣分类导入取消/失败会话清理离线验证 | 合并入 `tests/live/douban-import.live.js` |
| | `scratch/test-keyboard-theme-details.js` | 413 | 图库键盘可达性、主题跟随、详情窄屏布局 | 合并入 `tests/live/a11y-theme.live.js` |
| | `/tmp/sml-phase25-*.js` (5 个) | 186 | 搜索防抖、滚动初值保护、写入探针 | 合并入 `tests/unit/query.test.js` 与 `tests/live/` |
| **视觉与布局回归（Obsidian）** | `/tmp/sml-visual-audit.js` | 47 | 19 页多宽度矩阵溢流与对比度审计 | 回收为 `tests/visual/layout-matrix.live.js` |
| | `/tmp/sml-va-extra.js` | 72 | 24 成员、长标题、大数字、弹窗极限审计 | 回收为 `tests/visual/edge-cases.live.js` |
| | `scratch/capture-screens.js` | 74 | 浅/深/分屏关键页面自动化截图 | 回收为 `tests/visual/capture.live.js` |
| **Phase 3.0 新增审计与基准脚本** | `scratch/phase3-data-integrity-repro.js` + `extra.js` | 640 | 11 项数据完整性与回滚故障注入复现 | 回收为 `tests/live/integrity-regression.live.js` |
| | `scratch/phase3-lifecycle-audit.js` | 169 | 图库监听器与 Meta Bind 挂载泄漏检测 | 回收为 `tests/live/lifecycle-leak.live.js` |
| | `scratch/phase3-bench-scale.js` + `live.js` | 615 | 100–10,000 作品双层性能基准套件 | 回收为 `tests/bench/` |

> **诚实声明**：上述 `/tmp/` 与 `scratch/` 脚本目前仅盘点其存在与覆盖范围；在 Phase 3.0 期间仅运行了新建的 5 个审计/基准脚本，**未声称**未重新执行的历史临时脚本已在当前基线全部重新通过。它们将在 Phase 3.1 正式收编并独立运行验证。

### 7.2 推荐的项目自有测试目录结构（零外部 npm 依赖）

基于本机与 CI 均自带的 **Node.js 内置 `node:test` + `node:assert/strict`**（Node ≥ 20，本机 v24.21.0），无需引入 Jest/Vitest/Babel，同时与 Obsidian CLI 活体测试形成分层金字塔：

```text
tests/
├── helpers/
│   ├── mock-obsidian.js        # 内存 Vault / MetadataCache / FileManager / FaultInjector
│   ├── fixture-factory.js      # 确定性合成作品/合集/记录生成器（完全独立于个人数据）
│   └── obsidian-cli.js         # 统一封装 obsidian vault="..." eval 与 SML-TEST-* 自动清理守卫
├── unit/                       # node --test tests/unit/*.test.js（< 1 秒，CI 必跑）
│   ├── domain-rules.test.js    # 格式推断、状态流转、日期与字段校验
│   ├── progress.test.js        # 双详情/首页+详情并发步进、陈旧总量/次数/状态/格式保护
│   ├── history.test.js         # 并发完成、跨子目录防碰撞、重开/重看、原日期保留
│   ├── relations.test.js       # 双向相关、合集继承、部分失败与条件回滚（含故障注入）
│   ├── query-index.test.js     # 索引构建、中文归一化、搜索匹配、相关度与全排序语义
│   └── lifecycle.test.js       # 订阅释放、重复挂载替换、重命名/删除清理
├── live/                       # node tests/live/run-all.js（需桌面端 Obsidian 运行，隔离夹具）
│   ├── integrity.live.js       # 真实 Obsidian 并发进度/完成/关系/故障注入回归
│   ├── lifecycle.live.js       # 真实 vault._.modify 与 Meta Bind activeMountables 零泄漏断言
│   ├── interactions.live.js    # 搜索防抖/重置、滚动恢复、键盘可达性、导航栏位置
│   └── douban-offline.live.js  # 豆瓣配置预检与取消/失败会话清理（离线确定性验证）
├── visual/                     # node tests/visual/run-audit.js（视觉防退化）
│   ├── layout-matrix.live.js   # 19 页 320–1200px 零溢出 + WCAG AA 对比度检查
│   └── edge-cases.live.js      # 超长中文标题、24 成员、缺图、弹窗极限测试
└── bench/                      # node tests/bench/run-scale.js & run-live.js
    ├── algorithm-scale.bench.js # 100 / 500 / 1,000 / 5,000 / 10,000 纯算法中位与 p95
    └── obsidian-live.bench.js   # 100 / 500 / 1,000 活体 Obsidian 渲染/交互/堆内存基线
```

### 7.3 未来 Agent 运行测试标准命令

```sh
# 1. 快速离线单测 + 并发 + 故障注入（无需打开 Obsidian，CI 直接可跑）
node --test tests/unit/*.test.js

# 2. 纯算法扩展性基准（100 ~ 10,000 作品，不触碰 Vault）
node tests/bench/algorithm-scale.bench.js

# 3. 真实 Obsidian 活体完整性、生命周期与交互回归（自动创建并清理 SML-TEST-* 夹具）
node tests/live/run-all.js --vault "影视库 protype"

# 4. 视觉与窄屏布局防退化检查（Klein Spectrum 3.0 冻结验证）
node tests/visual/run-audit.js --vault "影视库 protype"

# 5. 活体 Obsidian 规模性能基准（100 / 500 / 1,000）
node tests/bench/obsidian-live.bench.js --vault "影视库 protype" --scale 500
```

所有测试脚本必须满足三条铁律：**① 严禁读写用户个人作品与 `.obsidian/appearance.json`；② 所有夹具使用唯一前缀并在 `try/finally` 中清理并断言残留为 `0`；③ 断言必须检查真实文件落盘内容与运行时对象计数，而非仅检查 DOM 乐观状态。**

---

## 8. 第三方插件集成与跨端兼容性评估（Integration & Compatibility）

| 集成组件 | 当前版本 | 风险等级 | 已识别集成风险与约束 | 缓解建议 |
| --- | --- | --- | --- | --- |
| **Dataview** | `0.5.68` | **高** | `dv.view` 在 `new Function` 中执行无插件 `require`（依赖 `接口/view.js` 桥接）；全局 `dataview:refresh-views` 触发全页重绘；重渲染时历史版本不会自动卸载手动挂载对象 | 所有事件/挂载严格走 `LifecycleRegistry`；减少不必要的全局 `dataview:refresh-views` 广播，优先局部状态更新 |
| **Meta Bind** | `1.5.1` | **高** | ① `作品头图` 与 `合集页` 手动调用 `createInlineFieldOfTypeFromString` 挂载后从未调用 `.unmount()`（已证实泄漏 109 个）；② 详情页通过 DOM 查询 `.callout[data-callout="media-control"] select` 监听 Meta Bind 渲染出的下拉框，存在异步写时序竞争（风险 R1）与私有 DOM 类名耦合（`.mb-image-suggester-modal`） | 立即补齐 `mountable.unmount()`；把状态下拉的进度/日期/历史联动收拢到单一事务协调器，消除三路 `setTimeout` 竞态 |
| **QuickAdd** | `2.33.1` | **中** | `作品类型.json` 与 `类型/view.js` 硬编码 9 个 `quickAddChoiceId` UUID，重建配置后极易失配；`入口动作/view.js` 靠 `MutationObserver` 匹配英文按钮文本（`"Submit"`/`"Cancel"`）做表单汉化，QuickAdd 改文案即失效 | 在健康检查或启动诊断中增加 QuickAdd Choice ID 缺失提示；表单本地化保留降级容错（匹配失败不影响功能） |
| **Douban** | `2.5.0` | **中** | ① `豆瓣分类导入.js` 通过猴子补丁（monkey-patch）拦截 `plugin.getDoubanTextForCreateNewNoteForType` 与 `doubanExtractHandler.handle` 两个内部方法，上游升级易断裂；② `processFrontMatter` 写入未走 `domain.runFileWrite`；③ **待验证项（非应用缺陷）**：因当前网络环境访问 `www.douban.com` 连接超时（`curl` 10s / 插件 30s 超时），**真实在线豆瓣动漫导入端到端仍未在真网验证**（取消与失败的会话清理已离线验证通过，此为网络连通性限制，不归类为应用缺陷） | 保留清晰文档标注外部网络待验证项；后续改造将归类写入纳入 `domain.runFileWrite`，并在补丁入口增加方法签名版本兜底提示 |
| **Imagine（定制版）** | `2.1.0` | **中** | 仅支持桌面端（`isDesktopOnly: true`），且仓库内嵌 AGPL-3.0 定制源码（`vendor/albus-imagine/`），通过自定义事件 `albus-imagine:image-picker-request:v1` 与 `作品头图`/`作品图库` 通信；用户若误用官方版本覆盖会丢失媒体库范围筛选 | 保持当前“插件缺席时静默隐藏按钮”的优雅降级策略；升级前以 `LOCAL-CHANGES.md` 与事件版本 `v1` 契约为准 |
| **Homepage** | `4.6.0` | **低** | 仅负责启动打开 `媒体库/首页.md`；需关注开启首页后若未先运行过 `接口/主题`，`首页.md` 内部已自行 `await dv.view("媒体库/视图/主题")` 与 `领域` | 无结构性风险，保持首页自举加载顺序即可 |
| **Claudian** | `2.3.48` | **低** | 仅桌面端（`isDesktopOnly: true`），与媒体库业务无直接运行时耦合；需注意 `.claudian/` 不应被媒体库批处理或清理脚本误触 | 保持目录隔离 |
| **桌面端 vs 移动端** | Obsidian ≥ 1.13.1 | **中** | ① `作品头图` 与 `首页.md` 的 `window.prompt`（首页进度编辑）在移动端 Obsidian 体验差或受限；② `作品图库` 依赖桌面文件拖拽、`<input webkitdirectory>` 及桌面独占插件 Imagine；③ `合集关系索引` 在 `max-width: 680px` 依赖 `MediaQueryList` 切换列表/详情（当前存在监听泄漏）；④ 移动端内存与 CPU 显著低于桌面端，1,000 作品全量 DOM（14,856 节点）在移动端会更早出现 OOM 或掉帧 | 移动端必须依赖 Phase 3.4 的分批渲染与共享索引降负；Phase 3.3 修复 `MediaQueryList` 泄漏；后续将首页 `window.prompt` 评估替换为轻量 Obsidian `Modal`（需审批，不改现有视觉语言） |

---

## 9. 分阶段优化路线图（Phase 3.1 ～ Phase 3.6）

> **原则**：严格冻结 Klein Spectrum 3.0 视觉与交互体验；所有阶段先建测试护栏再改生产代码；每个阶段独立验收、可回滚。

| 阶段 | 主题 | 核心目标与解决的问题 | 必要性说明 | 预估复杂度 | 主要回归风险 |
| --- | --- | --- | --- | --- | --- |
| **Phase 3.1** | **项目自有测试基座与共享内核脚手架** | 落地 `tests/`（回收 14 个临时脚本 + Phase 3.0 审计/基准脚本），建立 `node:test` 零依赖单测与 Obsidian CLI 活体回归入口；抽离统一 `WriteCoordinator`（支持多文件排序加锁 + CAS 条件回滚）与 `MediaDomainRules` | 没有可重复运行的回归防线，后续并发与性能改造极易破坏已有语义；先立测试再动核心代码 | **低–中** | 低（首阶段仅建测试与新核心模块，不改动现有视图行为） |
| **Phase 3.2** | **数据完整性与并发事务全面修复** | ① 统一 `ProgressCommandService`：修复详情页 `savedProgress` 丢失更新（**D1/D2**）、校验 `experience_index`/总量/状态/`media_format`（**D3/D4/D5**）及首页暂停态与陈旧 `started_at` 防护（**R3**）；② 统一 `ExperienceHistoryService`：合并首页与详情页两套历史实现，将 `vault.create` 纳入锁内修复并发完成失败（**D6**）、引入路径消歧根治跨子目录覆盖（**D7**）、收拢状态下拉三路 `setTimeout` 竞态（**R1**）与重看并发锁（**R5**）；③ 统一 `RelationshipService`：让 `作品关系`/`合集页`/`作品图库`/`豆瓣分类导入` 全部接入 `WriteCoordinator` 与条件回滚（**D8/D9/R2/R6/R7**） | 根治本次实测确认的全部 **9 项 P0/P1 数据损坏与丢失更新缺陷**，保障本地优先媒体库的数据绝对可信 | **高** | **中高**：涉及首页、详情页、合集页、关系、图库、体验记录 6 个核心写入口，需严守所有日期、重开、迁移与评分双向同步语义 |
| **Phase 3.3** | **生命周期托管与内存泄漏治理** | 建立 `LifecycleRegistry`：① 修复 `作品图库` `window.__mediaLibraryGalleryWatchers` 永久泄漏、重命名/删除残留与重开陈旧闭包（**D10**）；② 为 `作品头图` 与 `合集页` 的 Meta Bind `mountable` 补齐 `unmount()`（**D11**）；③ 托管 `合集关系索引` 的 `MediaQueryList`（**R4**）与 `作品头图` 的 `ResizeObserver`（**R8**） | 消除长时间使用 Obsidian 后的隐性内存攀升与每次保存触发数十个僵尸 `modify` 回调的性能退化 | **低–中** | **中**：需验证 Dataview 重渲染、双窗格同时打开同一作品、快速切换标签页时，图库粘贴同步与封面选择器均正常工作 |
| **Phase 3.4** | **共享索引服务与查询算法降维** | 建立 `MediaIndexService`（Vault 级共享内存缓存 + `metadataCache`/`vault` 事件增量失效 + 修订号校验）：① 将 `query.createIndex` 与 `合集关系索引` 的 `dataFor` 从 `O(N·G)` 降为 `O(N + G)`；② `搜索/view.js` 预计算相关度分值与时间戳、单遍统计各类型计数；③ `类别页/view.js` 修复 `metaForPage` 线性查找与多遍计数；④ `回顾/view.js` 移除为取 `orphanCount` 而整库运行 `health.inspect`；⑤ `作品关系/view.js` 延迟到点击“添加”弹窗时再加载全库候选 | 将 5,000～10,000 作品下的纯 JS 索引/关系计算从 **615 ms / 260 ms** 压降至 **< 20 ms**，且多次切换页面命中热缓存接近 `0 ms` | **中** | **中**：缓存失效遗漏会导致新建/改名/删档后列表陈旧；必须用单测与活体测试严格覆盖 create/modify/rename/delete 全事件失效 |
| **Phase 3.5** | **增量分批渲染、DOM 复用与图片解码优化** | ① `类别页/view.js` 切换海报/列表视图改为纯 CSS `.is-list` 切换，不再销毁重建卡片；② `搜索/view.js`、`类别页/view.js` 与 `回顾/view.js` 改为首批渲染（如 60～80 张）+ `IntersectionObserver` 滚动增量追加（同时保持滚动位置恢复与跳转目标可渲染）；③ `回顾/view.js` 筛选下拉仅局部重绘列表区而非整页 `content.empty()`（保留焦点与顶部图表）；④ `回顾/view.js` 封面改用原生 `<img loading="lazy" decoding="async">`，`合集页/view.js` 补齐 `loading="lazy"`；⑤ `首页.md` 折叠的其余进行中作品在展开 `<details>` 时再按需挂载控件；⑥ 在不改动视觉表现的前提下评估添加卡片 `content-visibility: auto` | 直接消灭 **99% 的 1,000 作品交互卡顿**（搜索排序 `330 ms`、类别切换 `205 ms`、搜索首开 `517 ms`），并为 5,000+ 作品打下平滑基础 | **中–高** | **中高**：需严防破坏滚动位置恢复（`bindScroll`）、键盘焦点顺序、Klein Spectrum 3.0 样式选择器（如 `:has()` 与背景图样式）及 `Cmd+F` 查找体验 |
| **Phase 3.6** | **大规模端到端复测、性能门禁与架构复盘** | 复跑全量 `tests/unit`、`tests/live`、`tests/visual` 与 100/500/1,000 活体 + 100～10,000 算法基准；对比 Phase 3.0 基线量化收益；根据 5,000+ 实测结果决策是否需要进一步引入窗口化虚拟列表或演进至策略 B（轻量服务插件） | 闭环验证所有优化目标真实达成，沉淀长期可维护的性能基线与文档 | **低** | 低（以验证与门禁固化为主） |

---

## 10. 各阶段验收标准与量化度量（Acceptance Criteria）

### Phase 3.1（测试基座）
- `node --test tests/unit/*.test.js` 在脱离 Obsidian、无个人数据的环境中 **100% 通过**，运行耗时 `< 2 s`。
- `tests/live/` 可一键针对隔离夹具复现 Phase 3.0 的全部 11 项已知缺陷（红灯基线）并在清理后断言 `remaining === 0`。
- `git status` 确认不触碰个人笔记与 `.obsidian/appearance.json`。

### Phase 3.2（数据完整性与并发修复）
- **D1～D9 全部由红转绿**：
  - 双详情窗格与“首页 + 详情”并发点击 `+`，最终进度严格等于 `initial + 2`，0 次丢失更新。
  - 外部更新总量、切换 `experience_index`、切换 `status`（`暂停`/`已完成`/`弃置`）或切换 `media_format` 后，陈旧控件操作被安全拒绝或按最新状态重算，**0 次倒写 `experience_index`、0 次错写格式字段、0 次篡改已暂停作品**。
  - 双详情窗格或“首页 + 详情”同时完成同一作品，`vault.create` 仅调用 **1 次**，0 报错、仅生成 1 条记录。
  - 同名不同子目录的两部作品先后完成，生成 **2 条独立历史记录**，互不覆盖。
  - `作品关系`、`合集页`、`作品图库`、`豆瓣分类导入` 写操作 **100% 经由 `domain.runFileWrite`**；故障注入回滚时若文件已有并发新写入，保留并发新值并向用户明确报告未回滚项（不再静默抹除）。
- 原有全部 2.5 回归场景（上下界、混合加减、日期补记、心得乐观锁、删除回滚）全部通过。

### Phase 3.3（生命周期与内存治理）
- 在活体 Obsidian 连续开关 10 部不同含图库作品后：
  - `window.__mediaLibraryGalleryWatchers.size` 增量为 **`0`**（关闭后彻底释放）；
  - `app.vault._.modify.length` 增量为 **`0`**；
  - 重命名与删除作品后对应 watcher 立即清除；重开同作品时新容器正常响应粘贴同步。
- 连续开关 10 次作品详情页与 10 次合集页后：
  - `metaBind.mb.mountableManager.activeMountables.size` 净增量为 **`0`**（每个卸载后的 `mountable.mounted === false`）。
- 连续开关 10 次 `合集索引.md` 后，`MediaQueryList` 监听净增量为 **`0`**。

### Phase 3.4（共享索引与算法降维）
- Tier B 纯算法基准（10,000 作品 / 320 组）：
  - `searchIndexBuild` 热缓存命中 **`< 1 ms`**，冷构建 **`< 40 ms`**（对比基线 `615.2 ms`，提速 **> 15×**）；
  - `collectionIndexResolution` 全组解析 **`< 20 ms`**（对比基线 `260.1 ms`，提速 **> 13×**）；
  - 宽命中相关度排序提速 **≥ 2.5×**。
- 活体测试验证：新建、修改 frontmatter、重命名、删除作品或合集后，搜索/类别/合集索引在 1 次刷新内反映最新数据，0 陈旧残留。
- 所有排序顺序（相关度/最近加入/评分/年份/标题）、多关键词空格 AND 语义与系列继承归属 100% 与基线一致。

### Phase 3.5（增量渲染与 DOM 优化）
- Tier A 活体 Obsidian（**1,000 合成作品 / 1,038 卡**）：
  - **搜索页首次打开**中位数由 `517.3 ms` 降至 **`≤ 120 ms`**，首屏 DOM 节点由 `14,856` 降至 **`≤ 2,000`**；
  - **搜索全量排序切换**由 `329.8 ms` 降至 **`≤ 60 ms`**；
  - **类别页海报/列表切换**由 `205.1 ms` 降至 **`≤ 15 ms`**；
  - **年度回顾页筛选下拉切换**局部更新 **`≤ 40 ms`** 且不丢失当前 `<select>` 焦点；
  - **滚动帧间隔 p95** 保持 **`≤ 20 ms`**（0 掉帧）；
  - **视觉回归**：Klein Spectrum 3.0 19 页多宽度矩阵 `0` 溢出、WCAG AA `0` 对比度错误、滚动恢复与键盘导航全通过。

### Phase 3.6（收官门禁）
- 形成完整 Phase 3 前后对比基准报告，全部自动化测试可由任意后续 Agent 通过单条命令复现。

---

## 11. 未验证假设与现存局限（Unverified Assumptions & Remaining Limitations）

1. **真实网络下的豆瓣动漫导入端到端**：当前环境访问 `www.douban.com` 超时，无法执行真网导入验证；已归类为外部网络连通性限制，非应用缺陷。
2. **5,000～10,000 作品的活体 Obsidian 磁盘与 IndexedDB 表现**：为保护用户工作 Vault，本次仅在活体 Obsidian 中运行至 1,000 合成作品，5,000 与 10,000 规模的 DOM 与 Dataview 启动耗时为基于 Tier A 斜率与 Tier B 实测的推算，未在活体 Vault 写入万级真实文件。
3. **移动端（iOS/Android）真机实测**：本环境为 macOS 桌面端，移动端性能、触控滚动与 `window.prompt` 行为仅基于源码与桌面窄屏模拟推断，尚未在真机 Obsidian Mobile 验证。
4. **多设备同步冲突（Obsidian Sync / iCloud / Git）**：`domain.runFileWrite` 仅解决同一客户端进程内的多窗格并发写竞态；跨设备离线同时编辑导致的同步冲突仍依赖同步工具层与 Obsidian 冲突解决机制，不在进程内写队列覆盖范围内。
5. **CSS 样式层体积与选择器开销**：`.obsidian/snippets/media-library.css` 现为 316 KB / 11,494 行；因 Phase 3.0 冻结 Klein Spectrum 3.0，未对其做 CSS 拆分或样式匹配耗时拆解，留待后续经审批的性能细化阶段评估。

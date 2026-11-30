# Super-Media-Library — Phase 3.3.1 & 3.4 事务可靠性与共享索引优化报告

- **基线提交**：`80e190dec3eba846b661eb9d1a7ec8e99d5087c1`（Phase 3.3）
- **视觉基线**：Klein Spectrum 3.0（`.obsidian/snippets/media-library.css` 保持冻结、零修改）
- **架构路线**：Strategy A（共享 DataviewJS 核心服务层，不引入外部构建依赖）
- **范围边界**：本阶段严格聚焦事务可靠性与数据/查询算法层优化，**未进入 Phase 3.5（DOM 虚拟化 / 分页 / 分批渲染）**。

---

## 一、Phase 3.3.1：业务事务与视图生命周期解耦

### 1. 复现与根因确认

在 Phase 3.3 活体压力测试与详情页交互中，发现一个高危一致性缺口：

1. Meta Bind `inlineSelect` 修改 `status: 已完成` 时，通过自身的 `MetadataManager`（默认 `syncInterval: 200ms`）防抖落盘；
2. 旧版 `媒体库/视图/作品头图/view.js` 在监听到 `<select>` 变更后，启动了 3 个绑定在视图生命周期 `scope` 上的定时器（`mountProgress` 80ms、`mountDateControls` 80ms、`mountExperienceHistory` 360ms）；
3. 若用户在状态切换后立即关闭详情页：
   - **缺口 A**：视图卸载时 `scope.dispose()` 取消了上述 3 个定时器，导致 `status: 已完成` 已持久化，但 `current_episode` 停留在 `2/12`、`finished_at` 为空、且未生成 `ended` 体验历史；
   - **缺口 B（实测竞态）**：当补全逻辑在 80ms 写入 `current_episode: 12` 时，Meta Bind 的 200ms 防抖刷盘在 ~57ms 后将旧缓存快照覆写回文件，导致 `current_episode` 回滚为 `2`。

### 2. 修复方案

- **业务事务层**（`媒体库/视图/历史/view.js` v3）：新增不依赖 DOM、不随视图销毁取消的 `reconcileStatusTransition(app, workPath, options)`：
  - 按 `workPath` 合并与去重，记录单调递增的事务序列号；
  - 尊重 Meta Bind 防抖周期（活跃时等待 `syncInterval + 80ms`，默认 280ms；无 Meta Bind 时 80ms）；
  - 通过共享写协调器 `domain.runFileWrite` 串行提交：重读最新磁盘 frontmatter，若用户已将状态切回 `进行中/暂停` 则自动让步；确认仍为 `已完成` 后一次性原子补全进度、写入 `finished_at` 并归档 `ended` 体验历史；若已切为 `进行中/待体验` 则按需补齐 `started_at`。
- **视图回调层**（`媒体库/视图/作品头图/view.js`）：统一从单一 `change` 入口派发事务；仅将可选的 UI 刷新回调包裹在 `scope.guard(...)` 中。视图关闭后 UI 回调静默跳过，后台业务事务继续完整落盘。
- **强制门禁**：
  - 模拟集成测试 `tests/integration/status-transaction-lifecycle.test.js`（8 个场景全部通过）；
  - 活体压力测试 `tests/live/lifecycle-stress.live.js` 将 5 项业务一致性指标升级为**强制断言**（`acceptedCompletionCommittedStatus`、`acceptedCompletionFilledProgress`、`acceptedCompletionRecordedFinishedAt`、`acceptedCompletionCreatedHistory`、`pendingTransitionsZero`）。

---

## 二、Phase 3.4：共享派生索引架构（`MediaIndexService`）

### 1. 设计原则

- **纯派生缓存**：`媒体库/视图/索引/view.js`（`window.__mediaLibraryIndex` v1）永远不是权威数据源，权威数据仍为磁盘 Markdown frontmatter（经 Obsidian / Dataview 索引读取）；
- **单库隔离与零重复订阅**：按 `vaultName` 隔离服务实例（`createVaultIndexManager`），每个 Vault 仅维持 **O(1)** 组持久应用级事件订阅（主窗口、分栏与弹窗共享同一实例），支持 `disposeAll()` 彻底清理；
- **严格规范路径解析与歧义保护**：`buildIdentityResolver` 优先匹配规范路径（无 `.md`），仅在 basename 唯一时兼容旧式短链；发现同名冲突时返回 `status: "ambiguous"` 而不静默错配，并在 `媒体库/视图/健康规则/view.js`（v3）与 `媒体库/视图/健康/view.js` 中只读报告 `ambiguous-group-link` 与 `ambiguous-related-link`。

### 2. 核心索引结构（$O(W + G + E)$ 单次线性构建）

- `worksByPath` / `groupsByPath`：规范路径到页面对象 $O(1)$ 映射；
- `seriesMembers` / `seriesParentCollections` / `collectionLinkedSeries` / `collectionDirectMembers`：正向关系邻接表；
- `reverseDeps`（`seriesToWorkPaths`、`collectionToSeriesPaths`、`collectionToWorkPaths`、`workToGroupPaths`）：反向依赖表，驱动增量修补；
- `entries` / `entriesByPath`：预规范化检索条目（含 `sections`、`haystack`、`effectiveRelations`、预计算时间戳 `addedAtMs`/`mtimeMs`/`releaseMs` 与 `rating`），对无直接合集的系列作品直接复用系列级 `defaultEffectiveRelations`；
- `getGroupData(groupOrPath)`：基于反向索引按需计算并缓存合集/系列的 `members`、`parentCollections`、`linkedSeries`、`directMembers`、`inheritedMembers`、`independentMembers`；
- `searchAndSort(entries, state, options)`：单次遍历同时完成过滤与分类型计数（消除 10 次 `.filter()` 扫描），并对匹配候选集以 $O(M)$ 预计算相关性得分后排序（消除排序比较器内 $O(M \log M)$ 重复打分），复用 `Intl.Collator("zh-CN")`。

### 3. 缓存失效与一致性策略

| 变更场景 | 触发来源 | 更新策略 | 复杂度 |
| :--- | :--- | :--- | :--- |
| 重复打开/分栏/跨视图切换 | `getSnapshot`（`dvRevision` 与 `typeMetaSignature` 一致） | 温缓存直接命中 | $O(1)$ |
| 单作品 frontmatter 编辑 | `metadataCache.on("changed")` / `vault.on("create")` | `patchWorkInSnapshot` 增量修补 + 清除关联群组缓存 | $O(\deg(\text{work}))$ |
| 合集/系列编辑（含继承关系变化） | `metadataCache.on("changed")` | `patchGroupInSnapshot` 通过 `reverseDeps` 仅重算受影响作品 | $O(\lvert\text{affected}\rvert + G)$ |
| 重命名、删除、新建同名冲突、类型变更 | `vault.on("rename"/"delete")`、`media-library-types-change` | 安全全量重建 | $O(W + G + E)$ |
| 批量导入（`dirtyWorks > 40` 或 `dirtyGroups > 10`） | 批量事件阈值触发 | 退回安全全量重建 | $O(W + G + E)$ |
| Dataview 异步索引延迟 | `app.plugins.plugins.dataview.index.revision` 变化 | 自动检测 revision 漂移并重建 | $O(W + G + E)$ |
| 异步构建竞态 | `buildAsync` 代次守卫（`generation`） | 若构建期间发生失效或新构建，直接丢弃陈旧快照（`STALE_GENERATION`） | — |

### 4. 已迁移视图

- `媒体库/视图/搜索/view.js`：接入 `MediaIndexService` 共享快照与 `searchAndSort`；
- `媒体库/视图/类别页/view.js`：接入共享快照、`compileQuery` 单次预编译查询与预计算排序键；
- `媒体库/视图/查询/view.js`（v7）：保持兼容接口，存在共享索引时自动委派；
- `媒体库/视图/合集关系索引/view.js`：移除 $O(G \times W)$ 全表扫描，复用 `snapshot.collections`/`series`/`getGroupData`；
- `媒体库/视图/合集页/view.js`：读路径复用共享快照与 `getInheritedSeriesForWork`（写路径完全保持不变）；
- `媒体库/视图/健康/view.js` 与 `媒体库/视图/健康规则/view.js`（v3）：新增只读歧义链接诊断。

---

## 三、性能基准结果（Node v24.21.0，同 Realm 实测）

运行命令：`node --expose-gc tests/bench/algorithm-scale.bench.js`

### 1. 优化前后对比（中位数 / p95，单位：ms）

| 规模（作品数） | 索引冷构建（旧 -> 新） | 提升倍数 | 相关性过滤排序（旧 -> 新） | 提升倍数 | 全合集关系解析（旧 -> 新） | 提升倍数 |
| ---: | :---: | ---: | :---: | ---: | :---: | ---: |
| **100** | 2.79 / 3.59 → **0.45 / 0.66** | **6.2x** | 0.14 / 0.28 → **0.011 / 0.016** | **12.4x** | 0.10 / 0.23 → **0.014 / 0.031** | **6.9x** |
| **500** | 14.37 / 15.22 → **1.66 / 1.86** | **8.6x** | 0.66 / 0.72 → **0.049 / 0.058** | **13.5x** | 1.60 / 1.84 → **0.123 / 0.134** | **13.0x** |
| **1,000** | 31.50 / 32.30 → **3.19 / 3.51** | **9.9x** | 1.28 / 1.54 → **0.044 / 0.059** | **29.1x** | 6.57 / 6.66 → **0.161 / 0.251** | **40.8x** |
| **5,000** | 209.69 / 211.40 → **19.02 / 28.71** | **11.0x** | 6.28 / 6.52 → **0.244 / 0.277** | **25.8x** | 123.49 / 124.18 → **0.913 / 1.201** | **135.3x** |
| **10,000** | 423.41 / 423.74 → **37.64 / 58.77** | **11.2x** | 12.90 / 13.40 → **0.476 / 0.483** | **27.1x** | 256.38 / 257.17 → **2.569 / 4.924** | **99.8x** |

### 2. 细分操作与内存开销（中位数 / p95）

| 规模 | 温缓存命中 | 单作品增量更新 | 合集继承增量更新 | 批量导入失效(45部) | 重命名/删除失效 | 纯搜索匹配 | 索引内存占用 | 单作品均摊 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **100** | 0.001 / 0.004 ms | 0.004 / 0.009 ms | 0.043 / 0.063 ms | 0.358 / 0.530 ms | 0.348 / 0.703 ms | 0.008 / 0.013 ms | 0.22 MB | 2,289 B |
| **500** | 0.001 / 0.001 ms | 0.004 / 0.006 ms | 0.037 / 0.043 ms | 1.654 / 2.008 ms | 1.718 / 2.609 ms | 0.016 / 0.019 ms | 1.04 MB | 2,191 B |
| **1,000** | 0.000 / 0.001 ms | 0.004 / 0.004 ms | 0.033 / 0.036 ms | 3.190 / 3.911 ms | 3.117 / 3.455 ms | 0.038 / 0.047 ms | 2.10 MB | 2,198 B |
| **5,000** | 0.001 / 0.001 ms | 0.003 / 0.008 ms | 0.058 / 0.059 ms | 18.915 / 19.455 ms | 18.289 / 18.973 ms | 0.175 / 0.182 ms | 10.49 MB | 2,199 B |
| **10,000** | 0.001 / 0.001 ms | 0.003 / 0.006 ms | 0.082 / 0.083 ms | 37.243 / 38.140 ms | 37.640 / 38.149 ms | 0.304 / 0.323 ms | 20.10 MB | 2,107 B |

### 3. 工程目标达成核对

- 1,000 部作品冷构建 `<= 10 ms`：**3.19 ms（中位） / 3.51 ms（p95）** — 达标
- 5,000 部作品冷构建 `<= 25 ms`：**19.02 ms（中位）**（p95 含 GC 波动为 28.71 ms） — 中位达标
- 10,000 部作品冷构建 `<= 40 ms`：**37.64 ms（中位）**（p95 含 GC 波动为 58.77 ms） — 中位达标
- 10,000 部作品合集关系解析 `<= 40 ms`：**2.57 ms（中位） / 4.92 ms（p95）** — 达标（99.8x 提升）
- 温缓存命中 `<= 1 ms`：**0.001 ms** — 达标
- 相关性排序 `>= 3x` 提升：**27.1x（10k）** — 达标
- 结果等价性：全部 5 个规模 `searchVisibleMatch: true`、`collectionTotalMembersMatch: true`；200 部合成作品差分测试对旧版 `查询/view.js` 逐字段完全一致。

---

## 四、测试与活体验证汇总

| 套件 | 范围 | 结果 |
| :--- | :--- | :--- |
| 离线单元测试 (`node --test tests/unit/*.test.js`) | 42 用例 / 9 套件（含 `media-index.test.js` 差分与增量/歧义/批量/跨窗测试） | **42/42 PASS** |
| 模拟集成测试 (`node --test tests/integration/*.test.js`) | 28 用例 / 7 套件（含 `status-transaction-lifecycle.test.js`、`shared-index-views.test.js`、`lifecycle-stress.test.js`） | **28/28 PASS** |
| 活体共享索引验证 (`tests/live/shared-index.live.js`) | 一次性库真实 Obsidian：搜索 → 类别 → 合集索引温命中（`fullRebuilds: 1, cacheHits: 5`）+ 系列解除合集增量更新（`incrementalUpdates: 1`, DOM `共 2 部作品` → `共 1 部作品`） | **7/7 PASS**（残留 0） |
| 活体生命周期压力 (`tests/live/lifecycle-stress.live.js --cycles 10,50,100`) | 10/50/100 轮循环 + Phase 3.3.1 立即关页业务事务 + O(1) 索引订阅验证 | **16/16 PASS**（残留 0） |
| 活体生命周期审计 (`tests/live/lifecycle-audit.live.js`) | D10 / D11 / 分栏共享 / LifecycleRegistry 归零 | **8/8 PASS**（残留 0） |
| 活体数据完整性 (`tests/live/data-integrity.live.js --phase all`) | D1–D9 并发与条件回滚 | **9/9 PASS**（残留 0） |
| 活体首页并发 (`tests/live/home-concurrency.live.js`) | 步进、双窗格与独立弹窗并发完成 | **6/6 PASS**（残留 0） |
| 活体交互与视觉边界 (`interactions.live.js` & `edge-cases.live.js`) | 搜索重置、滚动恢复、主题切换、24 成员与长标题 0 溢出 | **全部 PASS**（残留 0） |

---

## 五、剩余瓶颈与 Phase 3.5 衔接说明

1. **算法提速不等同于端到端 DOM 渲染提速**：本阶段已将万级规模下的索引构建、搜索过滤排序与合集关系计算压缩至毫秒级（~0.5–38 ms）；但在浏览器/Electron 主线程中，一次性创建并挂载数千张卡片 DOM 节点及其封面图片，仍然是大型媒体库页面打开与筛选交互的真正主导瓶颈（属于 **Phase 3.5 DOM 虚拟化 / 分页 / 分批渲染** 范围，本阶段未提前实现）。
2. **大库冷构建 p95 GC 抖动**：10,000 部作品单次冷构建分配约 20 MB 索引对象时，若恰好触发 V8 Major GC，p95 可上浮至 ~58.8 ms；日常交互主要命中温缓存（0.001 ms）与增量修补（0.003–0.082 ms），仅在首次打开、重命名/删除或 >40 部批量导入时发生冷构建。
3. **跨视图覆盖边界**：`作品关系/view.js` 仅服务单作品详情页的单次查询，且后续编辑会触发写操作，当前保持直读以减少耦合；若未来单库突破万级且详情页打开耗时显性上升，可按需接入只读快照。

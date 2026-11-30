# Super-Media-Library 测试与基准套件

本项目采用 **Node.js 内置 `node:test`**（零外部 npm 依赖，要求 Node ≥ 20）叠加 **Obsidian CLI 活体测试** 的分层测试架构。所有测试完全独立于个人媒体库记录与 `.obsidian/appearance.json`。

## 缺陷编号权威映射（对齐 Phase 3.0 工程审计报告）

- **D1–D5**（Phase 3.2.2）：双详情页/首页+详情并发进度丢更新、陈旧总量/次数/状态/格式覆写
- **D6–D7**（Phase 3.2.1）：双详情页/首页+详情并发完成重复落盘、跨目录同名作品历史文件覆盖
- **D8–D9**（Phase 3.2.3）：作品关系与合集页绕过写队列、陈旧数组覆写、局部失败无条件回滚吞并发修改
- **D10**（Phase 3.3）：`媒体库/视图/作品图库/view.js` 永久 `vault.on("modify")` 监听器、脱离 DOM 闭包泄漏、重命名/删除后旧键残留与重开陈旧绑定
- **D11**（Phase 3.3）：`媒体库/视图/作品头图/view.js` 与 `媒体库/视图/合集页/view.js` 的 Meta Bind `mountable` 从未卸载造成 `activeMountables` 累积

## 目录结构

```text
tests/
├── fixtures/
│   ├── mock-obsidian.js        # 零依赖内存 Obsidian Mock（含 Meta Bind mountable、图库目录与事件计数）
│   ├── factory.js              # 确定性合成作品/合集/记录生成器（零个人数据）
│   ├── view-runner.js          # 轻量 DOM + Dataview component + 生命周期指标沙箱（支持 rerender/unmount/多窗口）
│   ├── obsidian-harness.js     # 强校验 Obsidian CLI 封装（路径一致性校验 + 一次性库门禁 + 精确路径所有权清理 + SHA-256 守卫）
│   └── disposable-vault.js     # 在 os.tmpdir() 中构建带 `.sml-disposable-vault.json` 标记的纯净一次性测试 Vault
├── unit/                       # 纯离线单测（node --test tests/unit/*.test.js）
│   ├── coordinator.test.js     # 共享写协调器：串行、排序加锁、防嵌套死锁、CAS 校验与条件回滚
│   ├── domain-rules.test.js    # 格式推断、心得乐观锁、查询索引、滚动防覆盖、健康规则
│   ├── recovered-home-progress.test.js # 回收自 sml251.js + test-complete-unit.js
│   ├── history-service.test.js # Phase 3.2.1 共享体验历史服务
│   ├── progress-service.test.js # Phase 3.2.2 共享进度命令服务
│   ├── relationship-service.test.js # Phase 3.2.3 共享关系服务
│   ├── test-safety.test.js     # Phase 3.3 测试安全护栏（路径不一致拦截、一次性库门禁、精确所有权清理）
│   ├── lifecycle-registry.test.js # Phase 3.3 共享 LifecycleRegistry 单元测试
│   ├── media-index.test.js     # Phase 3.4/3.5 共享 MediaIndexService（差分等价性、增量修补、Dataview 滞后同步、歧义链接与跨窗共享）
│   └── incremental-render.test.js # Phase 3.5 共享 IncrementalRenderService（渐进批次、代次取消、键控复用、Cmd+F 冲刷与销毁清理）
├── integration/                # 沙箱内真实生产视图集成回归（node --test tests/integration/*.test.js）
│   ├── history-integrity.test.js       # Phase 3.2.1（D6–D7）
│   ├── progress-consistency.test.js    # Phase 3.2.2（D1–D5）
│   ├── relationship-integrity.test.js  # Phase 3.2.3（D8–D9）
│   ├── lifecycle-management.test.js    # Phase 3.3（D10–D11 及 L1–L6 生命周期回归）
│   ├── lifecycle-stress.test.js        # Phase 3.3 模拟 10/50/100 轮生命周期与 O(1) 索引订阅回归
│   ├── status-transaction-lifecycle.test.js # Phase 3.3.1 业务事务与视图销毁解耦回归（8 场景）
│   ├── shared-index-views.test.js      # Phase 3.4 搜索、类别页、合集关系索引与合集页共享索引集成回归
│   └── incremental-rendering-views.test.js # Phase 3.5 搜索、类别页零重建切换与年度回顾局部更新集成回归
├── live/                       # 真实 Obsidian 桌面端活体回归（需 --vault 参数）
│   ├── home-concurrency.live.js        # 回收自 sml251-live + sml252 + test-complete-live（需一次性库）
│   ├── data-integrity.live.js          # Phase 3.0/3.2 活体完整性端到端回归（需一次性库）
│   ├── lifecycle-audit.live.js         # Phase 3.3 D10/D11 强制断言生命周期审计（需一次性库）
│   ├── lifecycle-stress.live.js        # Phase 3.3/3.3.1 10/50/100 轮压力、立即关页业务事务与内存趋势测试（需一次性库）
│   ├── shared-index.live.js            # Phase 3.4 活体共享索引温命中与合集继承增量更新回归（需一次性库）
│   ├── progressive-render.live.js      # Phase 3.5 活体渐进水合、Cmd+F 冲刷与类别页零重建切换回归（需一次性库）
│   ├── interactions.live.js            # 回收自 sml-phase25-* + test-keyboard-theme-details
│   └── douban-import.live.js           # 回收自 test-anime-douban（默认离线清理验证）
├── visual/                     # 视觉防退化与极限布局回归（冻结 Klein Spectrum 3.0）
│   ├── layout-matrix.live.js           # 回收自 sml-visual-audit.js（多宽度 0 溢出）
│   ├── edge-cases.live.js              # 回收自 sml-va-extra.js（24 成员、长标题）
│   └── capture-screens.live.js         # 回收自 capture-screens.js（使用一次性夹具）
└── bench/                      # 性能基准套件
    ├── algorithm-scale.bench.js        # Tier B：100 ~ 10,000 作品纯算法中位与 p95（离线）
    └── obsidian-live.bench.js          # Tier A：100 / 500 / 1,000 活体 Obsidian 渲染基准（需一次性库）
```

## 安全与隔离约束（Phase 3.3 强化）

1. **真实路径交叉校验**：`resolveObsidianVault` 同时校验 `obsidian vaults verbose`、`obsidian vault=<name> vault info=path`、运行中 Obsidian 的 `app.vault.adapter.basePath` 以及可选的 `--vault-path`，任一不一致立即中止。
2. **精确目标库 SHA-256 守卫**：前后哈希快照严格作用于已解析的目标 Vault 目录，且不再按文件名前缀跳过既有文件。
3. **一次性测试库门禁**：破坏性、并发与压力测试（`data-integrity.live.js`、`home-concurrency.live.js`、`lifecycle-audit.live.js`、`lifecycle-stress.live.js`、`obsidian-live.bench.js`）默认强制要求目标库包含 `.sml-disposable-vault.json` 标记，拒绝直接命中个人 Vault。
4. **精确所有权清理**：活体测试通过 `createOwnedFixtureTracker(app)` 精确记录本次创建的每个路径与重命名轨迹，仅删除自身创建的路径，**严禁按前缀模糊扫描删除**，并在异常失败路径同样核验残留为 `0`。

## 运行命令

### 1. 离线单元测试与模拟集成测试（CI 必跑，零 Vault 副作用）

```sh
node tests/run-offline.js
git diff --check
```

### 2. 创建独立一次性测试 Vault（破坏性/并发/压力测试前置）

```sh
node tests/fixtures/disposable-vault.js --with-plugins
```

该脚本会在系统临时目录中生成仅包含应用视图、配置、导航、模板、样式及必要插件（Dataview / Meta Bind / QuickAdd）的纯净 Vault（零个人笔记、记录与外观配置），并写入 `.sml-disposable-vault.json` 标记。在 Obsidian 中打开该目录作为测试 Vault 后，即可通过 `--vault "<测试Vault名>"` 运行全部活体与压力测试。

### 3. 真实 Obsidian 活体与压力测试

```sh
# Phase 3.3 生命周期强制回归（D10 & D11）
node tests/live/lifecycle-audit.live.js --vault "<DisposableVaultName>"

# Phase 3.3 10 / 50 / 100 轮生命周期与内存压力测试
node tests/live/lifecycle-stress.live.js --vault "<DisposableVaultName>" --cycles 10,50,100

# 完整活体数据完整性回归（D1–D9）
node tests/live/data-integrity.live.js --vault "<DisposableVaultName>" --phase all

# 首页双窗格 / 独立弹窗并发与重试回归
node tests/live/home-concurrency.live.js --vault "<DisposableVaultName>"

# 搜索重置、滚动恢复、导航栏位置与主题切换
node tests/live/interactions.live.js --vault "<VaultName>"

# 豆瓣动漫导入离线会话清理
node tests/live/douban-import.live.js --vault "<VaultName>"
```

### 4. Phase 3.6 Search 性能对比

在校验过的一次性库串行运行下列命令，将规模替换为 500、1000、5000：

```sh
node tests/bench/obsidian-live.bench.js --renderer-modes --scale 100 --runs 9 --vault sml-disposable-live-vault
```

结果含首屏、完整挂载与实际卡片构建耗时；1000 / 5000 同时记录 `flushAll()`。10,000 仅运行离线算法基准。见 [原始样本](bench/phase-3.6-search-samples.json)。


### 5. 年度回顾首屏复测

保持一次性库在前台、启用 `media-library` 片段，不同时运行其他写库套件。每次独立生成并清理夹具：

```sh
node tests/bench/obsidian-live.bench.js --review-only --scale 1000 --runs 18 --vault sml-disposable-live-vault
```

首屏仍等待两次动画帧，从首条真实记录挂载事件接入，不依赖容易迟到的定时器轮询。保留完整挂载时间、环境、原始样本、中位和 p95。100 ms 中位目标不变；历史轮询口径与事件口径分别报告。

### Phase 4.0 移动首页模拟

将当前应用文件同步到按上文创建并已打开的**一次性测试库**，启用 Dataview JavaScript 与 `media-library` 片段，不启用 Imagine / Claudian。准备 Playwright（Chromium 使用已安装的 Google Chrome；WebKit 可用 Playwright 安装）。示例：

```bash
PLAYWRIGHT_MODULE=/absolute/path/to/node_modules/playwright \
  node tests/visual/mobile-homepage.live.js --vault "<测试Vault名>" \
  --engine webkit --artifacts /absolute/path/to/audit-output
```

省略 `--engine webkit` 使用 Chromium。输出含几何指标和同一批合成数据的前后对照截图。桌面模拟不代替 iOS Obsidian／WKWebView 真机验收。

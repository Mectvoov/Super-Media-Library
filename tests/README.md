# Super-Media-Library 测试与基准套件

本项目采用 **Node.js 内置 `node:test`**（零外部 npm 依赖，要求 Node ≥ 20）叠加 **Obsidian CLI 活体测试** 的分层测试架构。所有测试完全独立于个人媒体库记录与 `.obsidian/appearance.json`。

## 目录结构

```text
tests/
├── fixtures/
│   ├── mock-obsidian.js        # 零依赖内存 Obsidian Mock（支持缓存延迟、故障注入与并发 Hook）
│   ├── factory.js              # 确定性合成作品/合集/记录生成器（零个人数据）
│   ├── view-runner.js          # 轻量 DOM + Dataview 沙箱，用于 Node 直接执行真实生产视图脚本
│   ├── obsidian-harness.js     # Obsidian CLI 封装 + 个人文件 SHA-256 防篡改守卫
│   └── disposable-vault.js     # 在 os.tmpdir() 中构建纯净一次性测试 Vault（不含任何个人笔记）
├── unit/                       # 纯离线单测（node --test tests/unit/*.test.js）
│   ├── coordinator.test.js     # 共享写协调器：串行、排序加锁、防嵌套死锁、CAS 校验与条件回滚
│   ├── domain-rules.test.js    # 格式推断、心得乐观锁、查询索引、滚动防覆盖、健康规则
│   └── recovered-home-progress.test.js # 回收自 sml251.js + test-complete-unit.js
├── integration/                # 沙箱内真实生产视图集成回归（node --test tests/integration/*.test.js）
│   ├── history-integrity.test.js       # Phase 3.2.1：并发完成、跨目录同名碰撞、缓存延迟、重开保留
│   ├── progress-consistency.test.js    # Phase 3.2.2：双详情/首页+详情并发、陈旧总量/次数/状态/格式
│   └── relationship-integrity.test.js  # Phase 3.2.3：写队列接入、并发合集合并、条件 CAS 回滚
├── live/                       # 真实 Obsidian 桌面端活体回归（需 --vault 参数）
│   ├── home-concurrency.live.js        # 回收自 sml251-live + sml252 + test-complete-live
│   ├── data-integrity.live.js          # Phase 3.0/3.2 活体完整性端到端回归（--phase 3.2.1|3.2.2|3.2.3|all）
│   ├── lifecycle-audit.live.js         # 图库 watcher 与 Meta Bind mountable 生命周期审计
│   ├── interactions.live.js            # 回收自 sml-phase25-* + test-keyboard-theme-details
│   └── douban-import.live.js           # 回收自 test-anime-douban（默认离线清理验证）
├── visual/                     # 视觉防退化与极限布局回归（冻结 Klein Spectrum 3.0）
│   ├── layout-matrix.live.js           # 回收自 sml-visual-audit.js（多宽度 0 溢出）
│   ├── edge-cases.live.js              # 回收自 sml-va-extra.js（24 成员、长标题）
│   └── capture-screens.live.js         # 回收自 capture-screens.js（使用一次性夹具）
└── bench/                      # 性能基准套件
    ├── algorithm-scale.bench.js        # Tier B：100 ~ 10,000 作品纯算法中位与 p95（离线）
    └── obsidian-live.bench.js          # Tier A：100 / 500 / 1,000 活体 Obsidian 渲染基准
```

## 运行命令

### 1. 离线单元测试（无需打开 Obsidian，CI 必跑）

```sh
node --test tests/unit/*.test.js
```

### 2. 沙箱集成测试（真实生产视图代码，零 Vault 副作用）

```sh
node --test tests/integration/*.test.js
```

### 3. 纯算法规模性能基准（100 ~ 10,000 作品，离线）

```sh
node tests/bench/algorithm-scale.bench.js
```

### 4. 创建独立一次性测试 Vault（推荐用于破坏性/并发/大规模活体测试）

```sh
node tests/fixtures/disposable-vault.js
```

该脚本会在系统临时目录中生成仅包含应用视图、配置、导航、模板与样式的纯净 Vault（零个人作品与记录）。在 Obsidian 中打开该目录作为测试 Vault 后，即可通过 `--vault "<测试Vault名>"` 运行全部活体与大规模测试。

### 5. 真实 Obsidian 活体回归测试

> 所有活体脚本均强制使用 `SML-TEST-*` / `SML-BENCH` 唯一夹具前缀，在运行前后对工作区内的个人笔记与 `.obsidian/appearance.json` 执行 SHA-256 校验，并在 `finally` 中仅清理自身创建的夹具后断言残留为 `0`。

```sh
# 完整活体数据完整性回归（可按阶段运行 --phase 3.2.1 / 3.2.2 / 3.2.3）
node tests/live/data-integrity.live.js --vault "<VaultName>" --phase all

# 首页双窗格 / 独立弹窗并发与重试回归
node tests/live/home-concurrency.live.js --vault "<VaultName>"

# 搜索重置、滚动恢复、导航栏位置与主题切换
node tests/live/interactions.live.js --vault "<VaultName>"

# 豆瓣动漫导入离线会话清理（真网豆瓣导入依赖 www.douban.com 连通性）
node tests/live/douban-import.live.js --vault "<VaultName>"

# 生命周期与内存泄漏审计
node tests/live/lifecycle-audit.live.js --vault "<VaultName>"

# 视觉布局矩阵与极限用例
node tests/visual/layout-matrix.live.js --vault "<VaultName>"
node tests/visual/edge-cases.live.js --vault "<VaultName>"

# 活体规模性能基准
node tests/bench/obsidian-live.bench.js --vault "<VaultName>" --scale 100
```

## 历史临时脚本回收清单（14 / 14 全部回收）

| 原临时脚本 | 回收目标文件 | 清理项 |
| --- | --- | --- |
| `/tmp/sml251.js` | `tests/unit/recovered-home-progress.test.js` | 移除绝对路径参数，改用 `node:test` |
| `scratch/test-complete-unit.js` | `tests/unit/recovered-home-progress.test.js` | 合并入统一 `node:test` 套件 |
| `/tmp/sml-phase25-scroll.js` | `tests/unit/domain-rules.test.js` | 改为离线纯 JS 断言 |
| `/tmp/sml251-live.js`, `/tmp/sml252.js`, `scratch/test-complete-live.js` | `tests/live/home-concurrency.live.js` | 移除个人作品搜索词，增加 SHA-256 防护 |
| `/tmp/sml-phase25-final.js`, `live.js`, `write.js`, `probe.js`, `visual.js`, `scratch/test-keyboard-theme-details.js` | `tests/live/interactions.live.js` | 移除个人笔记路径，全部改为一次性夹具 |
| `scratch/test-anime-douban.js` | `tests/live/douban-import.live.js` | 默认离线验证会话清理，不修改用户类型配置 |
| `/tmp/sml-visual-audit.js` | `tests/visual/layout-matrix.live.js` | 使用一次性夹具替代读取个人作品 |
| `/tmp/sml-va-extra.js` | `tests/visual/edge-cases.live.js` | 改为 `--vault` 驱动 + 自动清理 |
| `scratch/capture-screens.js` | `tests/visual/capture-screens.live.js` | 详情页截图改用一次性夹具，输出到 `--out` |
| Phase 3.0 审计与基准脚本（5 个） | `tests/live/data-integrity.live.js`, `lifecycle-audit.live.js`, `tests/bench/*` | 移除硬编码路径与 Vault 名，加入防护守卫 |

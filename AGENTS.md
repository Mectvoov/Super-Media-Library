# Super-Media-Library 工程约定

- 冻结 Klein Spectrum 3.0：不得修改 `.obsidian/snippets/media-library.css`。
- 作品、合集、历史、附件和个人配置属于用户数据。未经授权不得修改、还原或暂存；笔记和附件的移动、重命名须通过 Obsidian 文件管理接口。
- 业务写入走共享协调器并读取最新 frontmatter。多文件按统一顺序加锁；只回滚仍与本次写入一致的值，不覆盖独立编辑。
- 离线门禁：`node tests/run-offline.js` 和 `git diff --check`。为修复保留可复现回归，不弱化已有断言。
- 破坏性、并发、长稳、升级及高规模测试只在经 `resolveObsidianVault(..., { requireDisposable: true })` 校验的一次性库运行；只清理本轮拥有的精确路径。
- Git 只暂存任务所需路径。遵守本次发布授权，不把未经验证的项目写成 PASS。

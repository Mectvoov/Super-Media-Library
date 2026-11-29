---
cssclasses:
  - media-library-page
  - media-library-guide
---

# Klein Spectrum 设计系统（3.0）

本文档定义 Super-Media-Library 的 **Klein Spectrum 3.0（Chromatic Elegance）** 视觉设计系统，供后续维护者与 Agent 统一查阅。全部样式集中在 `.obsidian/snippets/media-library.css`，严格限定于媒体库页面（`.media-library-home`、`.media-library-page`、`.media-library-note`）与媒体库专属对话框内，不覆盖 Obsidian 全局界面，也不引入任何额外脚本依赖。

---

## 1. 视觉原则

- **Apple（macOS / Apple Music / Apple Intelligence）× Obsidian × 国际克莱因蓝**：延续 2.0 的蓝紫柔和基调、克莱因蓝主锚点、排版与自适应布局，在 3.0 中引入 13 色扩展色盘、6 大签名渐变材质、轻量化多色环境光晕、细微高光描边与克制彩色阴影。
- **轻量化纯 CSS 表现**：全部层次均由标准 `linear-gradient`、`radial-gradient`、`box-shadow` 与 `inset` 内高光实现，不使用高开销大半径 `backdrop-filter` 模糊或霓虹发光，确保桌面与窄屏滚动流畅。
- **作品视觉优先**：封面与剧照始终是第一焦点；丰富色彩按分类材质与关键焦点分层释放，不让每个控件都争夺注意力。

---

## 2. 扩展色盘与六大渐变材质

### 2.1 13 色参考色盘（`--ks-pal-*`）

| 色彩 | 参考色值 | Token | 浅色派生 | 深色派生 |
| --- | --- | --- | --- | --- |
| International Klein Blue | `#002FA7` | `--ks-pal-klein` | `#002FA7` | `#002FA7`（可读主色 `#91ABFF`） |
| Cobalt Blue | `#3155D9` | `--ks-pal-cobalt` | `#3155D9` | `#5C7EFF` |
| Iris Violet | `#7954D1` | `--ks-pal-iris` | `#7954D1` | `#A283F4` |
| Twilight Purple | `#AA78CF` | `--ks-pal-twilight` | `#AA78CF` | `#C198E6` |
| Glacier Cyan | `#36B8C8` | `--ks-pal-glacier` | `#36B8C8` | `#52D2E2` |
| Emerald Green | `#359E85` | `--ks-pal-emerald` | `#359E85` | `#50C9AA` |
| Rose Pink | `#D779A0` | `--ks-pal-rose` | `#D779A0` | `#E692B6` |
| Coral Orange | `#F28C6B` | `--ks-pal-coral` | `#F28C6B` | `#F6A185` |
| Champagne Gold | `#D9B65D` | `--ks-pal-champagne` | `#D9B65D` | `#E7C874` |
| Burgundy | `#934565` | `--ks-pal-burgundy` | `#934565` | `#C76F92` |
| Indigo | `#444B9C` | `--ks-pal-indigo` | `#444B9C` | `#8088D8` |
| Moonlight Silver | `#BFC9DE` | `--ks-pal-silver` | `#BFC9DE` | `#BFC9DE` |
| Mist Blue | `#829BBF` | `--ks-pal-mist` | `#829BBF` | `#829BBF` |

### 2.2 六大签名渐变材质家族（`--ks-mat-*`）

| 材质家族 | Token | 色彩构成 | 适用场景 |
| --- | --- | --- | --- |
| **Klein Aurora** | `--ks-mat-klein-aurora` | 克莱因蓝 → 钴蓝 → 鸢尾紫 | 品牌主 CTA、电影分类材质、首页统计首项 |
| **Glacier** | `--ks-mat-glacier` | 钴蓝 → 冰川青 → 薄荷青 | 动漫分类材质、年度回顾月度柱图、进行中进度条 |
| **Rose Quartz** | `--ks-mat-rose-quartz` | 酒红 → 玫瑰粉 → 珊瑚橙 | 游戏／综艺分类材质、回顾选中月份高亮 |
| **Champagne** | `--ks-mat-champagne` | 暖琥珀 → 香槟金 → 暖奶油 | 图书分类材质、系列标识、评分强调 |
| **Midnight Iris** | `--ks-mat-midnight-iris` | 深靛蓝 → 鸢尾紫 → 暮光紫 | 电视剧／记忆宫殿／音乐材质、主题合集 |
| **Emerald Mist** | `--ks-mat-emerald-mist` | 深青 → 翡翠绿 → 柔雾青 | 纪录片分类材质、完成统计强调 |

### 2.3 分类色六角色分离与材质映射

每个媒体分类同时绑定装饰色（`--media-type-color`）、WCAG AA 无障碍前景色（`--media-type-fg`）与签名渐变材质（`--media-type-gradient`），并自动派生 6 个语义角色：`--ks-cat-decor`、`--ks-cat-fg`、`--ks-cat-tint`、`--ks-cat-border`、`--ks-cat-hover`、`--ks-cat-selected`。

| 分类 | 类名 | 浅色装饰 / 前景 | 深色装饰 / 前景 | 签名材质 |
| --- | --- | --- | --- | --- |
| 电影 | `.is-movie` | `#002FA7` / `#002FA7` | `#85A2FF` / `#AAC0FF` | Klein Aurora |
| 电视剧 | `.is-tv` | `#7954D1` / `#5936B0` | `#A283F4` / `#C2ABFF` | Midnight Iris |
| 动漫 | `.is-anime` | `#22A5B6` / `#0F6D7A` | `#52D2E2` / `#7CE2EF` | Glacier |
| 游戏 | `.is-game` | `#E37451` / `#AE4120` | `#F6A185` / `#FFB8A0` | Rose Quartz |
| 图书 | `.is-book` | `#C49A36` / `#825F0C` | `#E7C874` / `#F3DB94` | Champagne |
| 音乐 | `.is-music` | `#9368BD` / `#674194` | `#C198E6` / `#D7B8F4` | Midnight Iris（柔光） |
| 纪录片 | `.is-documentary` | `#359E85` / `#1D6B58` | `#50C9AA` / `#7FDCC4` | Emerald Mist |
| 综艺 | `.is-variety` | `#D779A0` / `#93355F` | `#E692B6` / `#F4B0CE` | Rose Quartz（深） |
| 短剧 | `.is-short_drama` | `#D98245` / `#9D4E15` | `#F0A46E` / `#F9C298` | Champagne-Coral |
| 记忆宫殿 | `.is-memory-palace` | `#444B9C` / `#343B82` | `#9CA8E8` / `#C5CEF5` | Midnight Iris |

### 2.4 语义状态色（严格独立于分类装饰色）

| 状态 | Token | 浅色 | 深色 |
| --- | --- | --- | --- |
| 已完成 / 成功 | `--ks-semantic-success` | `#176E47` | `#54CE94` |
| 进行中 / 活跃 | `--ks-semantic-active` | `#003CC7` | `#91ABFF` |
| 暂停 / 警告 | `--ks-semantic-warning` | `#A66617` | `#E6B05A` |
| 弃置 / 危险 | `--ks-semantic-danger` | `#BA3D4F` | `#EE7D8C` |
| 评分星级 | `--ks-semantic-rating` | `#B57A14` | `#F2C96B` |
| 主题合集 / 系列 | `--ks-semantic-collection` / `--ks-semantic-series` | `#7954D1` / `#C49A36` | `#A283F4` / `#E7C874` |

---

## 3. 表面、高光、阴影、排版与动效 Token

- **层级表面**：`--ks-surface-page`（浅 `#F2F4FA` / 深 `#151722`）、`--ks-surface-subtle`、`--ks-surface-elevated`（浅 `#FFFFFF` / 深 `#222637`）、`--ks-surface-tinted`、`--ks-surface-modal`。
- **内高光与图标材质**：`--ks-highlight-top`（深色采用月光银 `rgb(191 201 222 / 10%)`）、`--ks-highlight-subtle`、`--ks-highlight-cta`、`--ks-icon-sheen`。
- **环境光与彩色阴影**：`--ks-grad-hero-ambient`（克莱因 + 冰川青 + 鸢尾／暮光紫三瓣柔光）、`--ks-shadow-klein`、`--ks-elevation-1/2/3/poster/cta`。
- **中文排版**：继承 `--ks-font-sans`；字重 `700 / 620 / 580 / 500 / 400`；行高 `1.15 / 1.35 / 1.55 / 1.7`；全部计数、年份、评分、进度与统计使用 `tabular-nums`。
- **间距与圆角**：`--ks-space-1`（`4px`）至 `--ks-space-8`（`32px`）；`--ks-section-gap: 24px`；`--ks-content-max-home: 920px`；圆角 `6 / 8 / 11 / 14 / 18 / 999px`。
- **克制微交互与严格限域减弱动态**：`--ks-duration-fast: 110ms`、`--ks-duration-normal: 160ms`、`--ks-duration-smooth: 220ms`，缓动 `cubic-bezier(0.22, 1, 0.36, 1)`。`@media (prefers-reduced-motion: reduce)` **仅作用于媒体库页面与媒体库专属 `.modal.media-*` 弹窗**，不影响 Obsidian 原生或其他插件弹窗。

---

## 4. 响应式容器与自适应布局约定

- 窄窗格适配统一基于 **`@container`**（`media-home`、`media-search`、`media-review`、`media-collection`、`media-detail`）。
- **首页「继续体验」自适应列数**（纯 CSS `:has()`）：
  - 3 部及以上：`3` 列等宽；
  - 恰好 2 部：`2` 列等宽（无右侧空列）；
  - 恰好 1 部：单列紧凑卡（最大宽 **`540px`**，与 CSS `max-inline-size: 540px` 一致）；
  - 0 部：单列空态提示。
- **首页对齐**：导航、页头、「继续体验」、「待体验」、分类快捷入口与「最近加入」统一按 `--ks-content-max-home`（`920px`）对齐，海报保持约 `173px` 比例。

---

## 5. 未来增强评估：封面自适应取色（Artwork-Adaptive Color Extraction）

当前 3.0 详情页采用基于分类材质的纯 CSS 多瓣环境光（零脚本开销、即时渲染、离线稳定）。如未来希望根据每部作品的实际海报主色动态微调详情头图光晕，可按独立阶段评估：

- **建议方案**：在导入或更换封面时离线提取 1–2 个低饱和主色写入缓存或 frontmatter，而非每次打开页面实时跑 Canvas 像素采样，以避免滚动卡顿与 CSP/资源路径问题。
- **对比度护栏**：动态色仅允许作为低透明度环境光晕（≤16%）与装饰边框，正文、按钮、状态与评分必须继续锁定在经过 WCAG AA 校验的 `--ks-*` Token 上。
- **当前状态**：本阶段不引入任何图像分析 JS 或外部依赖，留待用户确认后再立项。

---

## 6. 维护守则

1. 所有新增视觉调整必须汇总进整合后的 Klein Spectrum 3.0 区段与 Token 块，避免重复叠加覆盖层。
2. 禁止修改非媒体库全局选择器（包括通用 `.modal`），严禁在未获许可时改动业务逻辑或 `.obsidian/appearance.json`。
3. 变更后必须通过浅色／深色／跟随系统模式、19 页 `320–1200px` 矩阵、WCAG AA 对比度与 `git diff --check` 验证。

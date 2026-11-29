---
cssclasses:
  - media-library-page
  - media-library-guide
---

# Klein Spectrum 设计系统（2.0）

本文档定义 Super-Media-Library 的 **Klein Spectrum** 视觉设计系统，供后续维护者与 Agent 统一查阅。全部样式位于 `.obsidian/snippets/media-library.css`，严格限定在媒体库页面（`.media-library-home`、`.media-library-page`、`.media-library-note`）与媒体库弹窗作用域内，不覆盖 Obsidian 全局界面。

---

## 1. 视觉原则

- **Apple × Obsidian × 国际克莱因蓝**：以 macOS / Apple Music / Apple TV 的分层留白、精准对齐与克制微交互为骨架，保留 Obsidian 原生阅读与编辑体验，以国际克莱因蓝（`#002FA7`）为品牌主锚点。
- **作品视觉优先**：封面与剧照永远是第一视觉主体，彩色仅用于分类识别、主操作、进度与数据图表，不铺满高饱和装饰。
- **克制、可逆、无逻辑耦合**：全部视觉规则集中在 CSS Token 与作用域样式层，不修改 Dataview / QuickAdd / Meta Bind 业务逻辑，不修改 `.obsidian/appearance.json`。

---

## 2. 色彩 Token 体系

### 2.1 品牌与层级表面

| Token | 浅色模式（Light） | 深色模式（Dark） | 用途 |
| --- | --- | --- | --- |
| `--ks-brand-klein` | `#002FA7` | `#002FA7` | 国际克莱因蓝品牌原色 |
| `--ks-brand-klein-accessible` | `#002FA7` | `#91ABFF` | 文字链接、焦点环、导航激活态（保证 AA+ 对比度） |
| `--ks-brand-violet` | `#7954D1` | `#9E7EF0` | 辅助紫罗兰（梯度桥接、电视剧、合集） |
| `--ks-brand-cyan` | `#36B8C8` | `#4DD0E1` | 清透青蓝（动漫、图表梯度起点） |
| `--ks-brand-coral` | `#F28C6B` | `#F59C7E` | 暖珊瑚橙（游戏、选中月份高亮） |
| `--ks-brand-gold` | `#D9B65D` | `#E5C46D` | 香槟金（图书、系列、评分星级） |
| `--ks-brand-lavender` | `#9484C2` | `#B2A4DC` | 柔和薰衣草紫（音乐） |
| `--ks-surface-page` | `#F2F4FA` | `#151722` | 页面底色 |
| `--ks-surface-subtle` | `#E9EEF8` | `#1B1E2D` | 浅层控件／输入框底色 |
| `--ks-surface-elevated` | `#FFFFFF` | `#222637` | 主卡片表面 |
| `--ks-surface-tinted` | `#E5EAF5` | `#2A2F44` | 次级按钮、禁用态、标签底色 |
| `--ks-surface-modal` | `#F6F8FD` | `#1D2131` | 对话框／选择器表面 |

### 2.2 分类色六角色分离规范

每个媒体分类拆分为两枚源 Token：**装饰色**（`--ks-cat-<type>`，用于竖条、进度条、柱状图）与**无障碍前景色**（`--ks-cat-<type>-fg`，确保 11–13px 小号中文在卡片和浅色底上达到 WCAG AA ≥ 4.5:1），并由公共混色比例自动派生 **6 个语义角色**：

- **装饰色（Decorative）**：`var(--media-type-color)`
- **可读前景色（Accessible Foreground）**：`var(--media-type-fg)`
- **柔和底色（Tint）**：`color-mix(in srgb, var(--media-type-color) var(--ks-cat-tint-alpha), var(--ks-surface-elevated))`
- **细边框色（Border）**：`color-mix(in srgb, var(--media-type-color) var(--ks-cat-border-alpha), var(--ks-border-subtle))`
- **悬停底色（Hover）**：`color-mix(in srgb, var(--media-type-color) var(--ks-cat-hover-alpha), var(--ks-surface-elevated))`
- **选中态底色（Selected）**：`color-mix(in srgb, var(--media-type-color) var(--ks-cat-selected-alpha), var(--ks-surface-elevated))`

| 分类 | 类名 | 浅色装饰 / 前景 | 深色装饰 / 前景 |
| --- | --- | --- | --- |
| 电影 | `.is-movie` | `#002FA7` / `#002FA7` | `#85A2FF` / `#A7BDFF` |
| 电视剧 | `.is-tv` | `#7954D1` / `#5B38B2` | `#A283F4` / `#BEA6FF` |
| 动漫 | `.is-anime` | `#22A5B6` / `#0F6D7A` | `#4DD0E1` / `#79E0EE` |
| 游戏 | `.is-game` | `#E37451` / `#B24423` | `#F49B7D` / `#FFB49C` |
| 图书 | `.is-book` | `#C49A36` / `#83610D` | `#E5C46D` / `#F2D789` |
| 音乐 | `.is-music` | `#8978B8` / `#5D4C8E` | `#B2A4DC` / `#CBBFF0` |
| 纪录片 | `.is-documentary` | `#2D6EA8` / `#1D578B` | `#6DA9DE` / `#90C3F0` |
| 综艺 | `.is-variety` | `#C95A92` / `#9A3267` | `#E284B5` / `#F2A3CC` |
| 短剧 | `.is-short_drama` | `#D98245` / `#9E4F16` | `#EEA26A` / `#F7BD90` |
| 记忆宫殿 | `.is-memory-palace` | `#1D2C5C` / `#1D2C5C` | `#B5C3EE` / `#CFD9F7` |

### 2.3 语义状态色（独立于分类色）

| 状态 | Token | 浅色 | 深色 |
| --- | --- | --- | --- |
| 已完成 / 成功 | `--ks-semantic-success` | `#1F7F53` | `#54CE94` |
| 进行中 / 活跃 | `--ks-semantic-active` | `#003CC7` | `#91ABFF` |
| 暂停 / 警告 | `--ks-semantic-warning` | `#A66617` | `#E6B05A` |
| 弃置 / 危险 | `--ks-semantic-danger` | `#BA3D4F` | `#EE7D8C` |
| 评分星级 | `--ks-semantic-rating` | `#B57A14` | `#F2C96B` |
| 主题合集 / 系列 | `--ks-semantic-collection` / `--ks-semantic-series` | `#7954D1` / `#C49A36` | `#A283F4` / `#E5C46D` |

---

## 3. 排版、间距、圆角、阴影与动效 Token

### 3.1 中文排版体系

继承 Obsidian 与系统字体设置（`--ks-font-sans`），适度收轻中文字重以避免笔画糊团，数字统一启用 `font-variant-numeric: tabular-nums`：

- **字号**：`--ks-text-hero`（`clamp(1.75rem, 3.8cqi, 2.35rem)`）、`--ks-text-page`（`clamp(1.65rem, 3.2vw, 2.25rem)`）、`--ks-text-section`（`1.1875rem`）、`--ks-text-card`（`0.9375rem`）、`--ks-text-body`（`0.875rem`）、`--ks-text-meta`（`0.8125rem`）、`--ks-text-micro`（`0.75rem`）
- **字重**：`--ks-weight-hero: 700`、`--ks-weight-heading: 620`、`--ks-weight-semibold: 580`、`--ks-weight-medium: 500`、`--ks-weight-regular: 400`
- **行高**：`--ks-leading-tight: 1.15`、`--ks-leading-snug: 1.35`、`--ks-leading-normal: 1.55`、`--ks-leading-relaxed: 1.7`

### 3.2 间距、圆角与层级

- **间距步进**：`--ks-space-1`（`4px`）至 `--ks-space-8`（`32px`）；分区节奏 `--ks-section-gap: 24px`；首页统一对齐栏宽 `--ks-content-max-home: 920px`。
- **圆角阶梯**：`--ks-radius-xs: 6px`、`--ks-radius-sm: 8px`、`--ks-radius-md: 11px`、`--ks-radius-lg: 14px`、`--ks-radius-xl: 18px`、`--ks-radius-pill: 999px`。
- **阴影层级**：`--ks-elevation-1`（静止卡片）、`--ks-elevation-2`（悬停卡片）、`--ks-elevation-3`（弹窗）、`--ks-elevation-poster`（海报）、`--ks-elevation-cta` / `--ks-elevation-cta-hover`（品牌主按钮）。

### 3.3 克制微交互与动态减弱

- **时长**：`--ks-duration-fast: 110ms`、`--ks-duration-normal: 160ms`、`--ks-duration-smooth: 220ms`。
- **缓动**：`--ks-ease-standard: cubic-bezier(0.22, 1, 0.36, 1)`、`--ks-ease-out: cubic-bezier(0.16, 1, 0.3, 1)`。
- **减弱动态**：在 `@media (prefers-reduced-motion: reduce)` 下将上述时长归零并禁用卡片位移与封面缩放。

---

## 4. 响应式容器与自适应布局约定

- 所有窄窗格适配优先使用 **`@container`**（`media-home`、`media-search`、`media-review`、`media-collection`、`media-detail`），确保分屏和侧栏宽度变化时无需依赖视口断点。
- **首页「继续体验」自适应列数**：通过纯 CSS `:has()` 根据进行中作品数量自适应：
  - 3 部及以上：`3` 列等宽；
  - 恰好 2 部：`2` 列等宽（消除右侧空白列）；
  - 恰好 1 部：单列紧凑卡（最大宽 `560px`，不强行拉伸）；
  - 0 部：空态提示占据整行并保持轻量内边距。
- **首页各分区统一对齐**：导航、页头、「继续体验」、「待体验」、分类快捷入口与「最近加入」共用 `--ks-content-max-home`（`920px`）左右对齐基准，同时保持 5 列海报原有比例（约 `173px` 宽）不拉伸变形。

---

## 5. 维护与修改守则

1. **新增或调整颜色只改 Token 块**，禁止在组件选择器中散落硬编码 hex。
2. **禁止覆盖 Obsidian 全局容器**，所有规则必须锚定在 `.media-library-*`、`.media-*` 或媒体库专属 `.modal.*` / `.prompt:has(...)` 内。
3. **跨主题兼容性**：当 Obsidian 处于浅色而媒体库固定为深色时，必须保持 `.callout[data-callout^="media-"]` 的 `mix-blend-mode: normal`，以及表单 `<select>` / `<button>` 的显式背景与前景色。
4. **验证清单**：每次修改样式后，需在浅色、深色及跟随系统模式下跑 19 页宽度矩阵（`320–1200px`）与对比度检查，确保 0 溢出且正文/小号标签满足 WCAG AA。

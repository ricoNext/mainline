# 反 AI 味检查器（lint-artifact）

返回总览：[OpenDesign 原型生成能力梳理与跟踪](../opendesign-prototype-capability-tracker.md)

本模块梳理 `apps/daemon/src/lint-artifact.ts` 的规则与接入方式，补充总览
「2.4 设计基线与质量底线」中关于反 AI 味规则的跟踪（`PG-20`）。

## 接入与分级

- [ ] `PG-123` 检查器接入、分级与反馈方式
  - OpenDesign：`apps/daemon/src/lint-artifact.ts`（文件头注释与导出函数）
  - 要点：对生成的 HTML 产物做 grep 式检查（不解析 HTML，可接受误报，
    每条 finding 带 snippet 供 agent 核对）；P0 表示退回 AI 套路（必须修），
    P1 / P2 为建议；接入产物保存流程（`POST /api/artifacts/save`），
    发现结果以系统消息回传给 agent 供下一轮自纠；同时暴露
    `POST /api/artifacts/lint` 供聊天 UI 在产物旁显示徽标；
    摘要按 P0（must fix）/ P1（should fix）/ P2（nice to have）计数并优先列 P0。

## P0（必须修）

- [ ] `PG-124` `purple-gradient`：紫色 / violet / indigo 渐变背景
  - OpenDesign：`lint-artifact.ts`（P0-1，色值表 `PURPLE_HEXES`）
  - 要点：检测 CSS 渐变中含 violet / purple / indigo 色值或关键字
    （Tailwind violet / purple / indigo 色阶）。

- [ ] `PG-125` `trust-gradient`：蓝→青“信任”双色渐变
  - OpenDesign：`lint-artifact.ts`（P0-1c，`TRUST_GRADIENT_BLUE_HEXES` /
    `TRUST_GRADIENT_CYAN_HEXES`）
  - 要点：紫渐变规则抓不到 `linear-gradient(90deg, #3b82f6, #06b6d4)`
    这类蓝→青双色渐变（含关键字形式 blue→cyan），单独配对检测。

- [ ] `PG-126` `ai-default-indigo`：默认 Tailwind indigo 作强调色
  - OpenDesign：`lint-artifact.ts`（P0-1b，`AI_DEFAULT_INDIGO`）
  - 要点：即使单个实色使用也标记（`#6366f1`、`#4f46e5`、`#4338ca`、
    `#3730a3`、`#8b5cf6`、`#7c3aed`、`#a855f7`）；设计系统应显式提供
    `--accent`，让真正的 indigo 需求有据可依。

- [ ] `PG-127` `emoji-icon`：emoji 当功能 / UI 图标
  - OpenDesign：`lint-artifact.ts`（P0-2）

- [ ] `PG-128` `left-accent-card`：圆角卡片 + 左侧彩色边框
  - OpenDesign：`lint-artifact.ts`（P0-3）
  - 要点：命中 `border-left: Npx solid …` 且同规则带 `border-radius` 的卡片；
    修复建议为去掉圆角或去掉左边框（OD 种子卡片使用四周细线边框，无左侧强调条）。

- [ ] `PG-129` `sans-display`：无衬线展示字体
  - OpenDesign：`lint-artifact.ts`（P0-4）
  - 要点：标题规则把 Inter / Roboto / 系统无衬线用作展示字体；
    要求 h1/h2/h3 使用 `var(--font-display)`，由设计系统决定衬线，
    仅在方向为 tech / utility 或 modern minimal 时才覆盖。

- [ ] `PG-130` `invented-metric`：编造指标措辞
  - OpenDesign：`lint-artifact.ts`（P0-5，`INVENTED_METRIC_PATTERNS`）
  - 要点：无真实来源的数字 / 指标宣称；修复为删除或替换为占位
    （— 或标注为待填）直到用户提供真实数字。

- [ ] `PG-131` `filler-copy`：填充 / 占位文案
  - OpenDesign：`lint-artifact.ts`（P0-6，`FILLER_PATTERNS`）
  - 要点：lorem 类占位文案；要求替换为贴合 brief 的文案或删除该区块。

- [ ] `PG-132` `scroll-into-view`：`Element.scrollIntoView()`
  - OpenDesign：`lint-artifact.ts`（P0-7）
  - 要点：跨 iframe 边界时会拖动宿主页面；要求改用真实滚动容器上的
    `scrollTo({ left, top, behavior: "smooth" })`。

## P1（建议修）

- [ ] `PG-133` `all-caps-no-tracking`：全大写缺字距
  - OpenDesign：`lint-artifact.ts`（P1-0 / P1-0b）
  - 要点：CSS 规则或内联 style 中使用全大写但未设置 ≥ 0.06em 字距
    （扫描时排除 `:root` 变量等误报来源）。

- [ ] `PG-134` `external-image`：外部占位图 CDN
  - OpenDesign：`lint-artifact.ts`（P1-1）
  - 要点：`<img src>` 指向 unsplash / placehold.co / placekitten /
    via.placeholder / picsum.photos / loremflickr 等外部占位图；
    允许 `data:` URL 与同源路径；建议使用种子模板的 `.ph-img` 占位类。

- [ ] `PG-135` `raw-hex`：`:root` 之外大量裸 hex
  - OpenDesign：`lint-artifact.ts`（P1-2）
  - 要点：统计首个 `<style>` 中 `:root{…}` 之外的 `#xxx` 色值，
    超过约 12 个（已为手机机身 chrome 等硬件色留出余量）则提示
    token 未被遵守；要求把颜色移入 `:root`（`--bg` / `--surface` / `--fg` /
    `--muted` / `--border` / `--accent`）并用 `var()` 引用，派生色用 `color-mix()`。

- [ ] `PG-136` `accent-overuse`：强调色滥用
  - OpenDesign：`lint-artifact.ts`（P1-3）
  - 要点：去掉 `<style>` 后统计正文内联的 `var(--accent)` 引用，
    超过约 6 次提示每屏过度使用；规范为每屏最多 2 处可见强调
    （一个 eyebrow + 一个 CTA，或一张强调卡 + 一个 tab），其余降为
    `var(--fg)` 或 `var(--muted)`。

## P2（可选）与 deck 规则

- [ ] `PG-137` `missing-section-anchor`：区块缺少评论锚点
  - OpenDesign：`lint-artifact.ts`（P2-1）
  - 要点：每个 `<section>` 应带 `data-od-id="kebab-slug"`
    （deck 可用 `data-screen-label="01 Cover"`），供评论模式定位；
    缺失时给出数量提示。

- [ ] `PG-138` deck 主题规则：`slide-theme-missing` / `slide-rhythm`
  - OpenDesign：`lint-artifact.ts`（P2-2）
  - 要点：仅对看起来像 deck（含 `.slide` class）的产物生效；
    每个 `<section class="slide">` 必须恰有一个主题类
    （`light` / `dark` / `hero light` / `hero dark`），缺失为 P0
    `slide-theme-missing`；连续三页同主题（全浅或全深）为 P1 `slide-rhythm`，
    要求把中间页换成相反主题，8 页以上至少混入一个 hero light 与一个 hero dark。

- [ ] `PG-139` 与 craft 规则保持同步
  - OpenDesign：`craft/anti-ai-slop.md`；`lint-artifact.ts` 顶部注释
  - 要点：`anti-ai-slop.md` 的“七宗罪”与 P0 规则一一对齐
    （如 `AI_DEFAULT_INDIGO` 色表、`PURPLE_HEXES`、`TRUST_GRADIENT_*` 色表
    必须在文档与代码间同步）；未被 linter 自动检查的条目在文档中显式标注
    “guidance, not auto-checked”，保持契约诚实。

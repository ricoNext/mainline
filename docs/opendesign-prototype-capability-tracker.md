# OpenDesign 原型生成能力梳理与跟踪

本文档梳理 OpenDesign 生成原型（Prototype）的完整链路与相关能力，并对照
Mainline 当前的实现状态，用于后续逐项补齐。每项能力有唯一编号（如 `PG-01`），
完成后将复选框由 `[ ]` 改为 `[x]`。

## 基本信息

- 参照项目：`/Users/ricolee/Desktop/rico/open-design`
- 参照版本：commit `a23b2a34d5`
- 梳理日期：2026-12-21
- 对比对象：Mainline 工作区中的原型画布与对话链路
  - 前端：`src/pages/workspace/canvas/`、`src/types.ts`、`src/data.ts`
  - 后端：`src-tauri/src/daemon/chat_protocol.rs`

## 一、OpenDesign 的原型生成链路

1. **创建入口**：New Project 中选择 Prototype 或 Live Artifact，并填写
   目标平台、保真度、是否附加落地页或 OS 小组件、设计系统、可选模板。
   这些选项被组装成项目元数据（`buildMetadata`，位于
   `apps/web/src/components/NewProjectPanel.tsx`）。
2. **路由判定**：守护进程判断 OD Next 策略是否接管本次运行。
   策略默认 `active`，原型任务属于默认可接管的任务类型；用户显式固定插件时
   不接管，走旧链路（见 `apps/daemon/src/routes/runs.ts`）。
3. **规划轮**：agent 同时读取核心提示词、通用编排与原型任务配置，
   自行决定是否需要先规划或先澄清。需要直接生产时，在回复最后一行输出
   宿主提供的 `<od-production-ready key="…" />` 标记。
4. **生产轮**：宿主检测到标记后自动接续，无需用户再次确认。生产轮冻结
   上下文后直接把 HTML 与资源写入项目目录。
5. **交付**：写入即交付，入口为根目录 `index.html`。交付后不做截图、预览或
   校验，最终回复列出真实产物与打开方式。
6. **生成后编辑**：支持手动编辑（Edit）、AI 局部修改（Comment）、
   全局参数（Tweaks）与标注（Draw）。

> 注意：`od-next-strategy` 的清单描述写着 "inactive"，但代码中的默认请求
> 模式是 `active`。实际行为以运行时的环境变量与策略为准，见第五节待确认事项。

## 二、能力清单

### 2.1 创建入口与参数

- [ ] `PG-01` 原型与 Live Artifact 两个入口（对应 `CreateTab` 的
  `prototype` 与 `live-artifact`）
- [ ] `PG-02` 目标平台多选：responsive、web-desktop、mobile-ios、
  mobile-android、tablet、desktop-app
- [ ] `PG-03` 保真度：线框（wireframe）与高保真，默认高保真；
  Live Artifact 强制高保真
- [ ] `PG-04` 附加选项：落地页、OS 小组件
- [ ] `PG-05` 设计系统选择（Live Artifact 不显示该选择）
- [ ] `PG-06` "从模板开始"：选中的模板替换该入口的默认 skill
- [ ] `PG-07` 视觉风格、信息密度、动效强度（提示词中有引用，但 New Project
  面板中未找到对应控件，来源待确认）

### 2.2 路由与两轮生产

- [ ] `PG-08` OD Next 策略默认启用，灰度与开关由环境变量控制：
  `OD_NEXT_STRATEGY_ROLLOUT`、`OD_NEXT_STRATEGY_ASSIGNMENT_PERCENT`、
  `OD_NEXT_STRATEGY_TASK_TYPES`、`OD_NEXT_STRATEGY_AGENTS`
- [ ] `PG-09` 用户显式固定插件的项目不被策略接管（`explicit_user`）
- [ ] `PG-10` 规划轮：由 agent 判断是否规划，需要生产时输出生产就绪标记
- [ ] `PG-11` 生产轮自动接续：宿主冻结上下文，用户无需再次确认计划
- [ ] `PG-12` 澄清：仅在缺口会实质改变结果时，以问题表单在规划轮内提问
- [ ] `PG-13` 设计方向推断：未指定风格且无品牌资产时，先定方向，并用一句话
  告知用户，便于随时修正

### 2.3 手机设备壳与布局原语

- [ ] `PG-14` 平台判定：用户文字中的 iOS、Android、移动端优先，其次看项目元数据
- [ ] `PG-15` 三种设备壳：`iphone.html`、`android.html`、`neutral.html`，
  整份复制为入口文件后替换 APP CONTENT 插槽，不从记忆重建
- [ ] `PG-16` 只有手机类目标使用设备壳；Web、落地页、平板不使用
- [ ] `PG-17` 设备壳与 `layout.css` 暂存到项目的 `.od-frames/` 目录，
  并用清单记录所有权，用户自己的同名文件不被覆盖或删除
- [ ] `PG-18` `layout.css` 布局原语：置于 `@layer od-layout` 中，提供
  文本截断、卡片、导航栏等现成 class，不由生成方重复推导

### 2.4 设计基线与质量底线

- [ ] `PG-19` 设计基线数值：正文对比度 ≥ 4.5:1，正文字号 ≥ 16px，
  行高 1.5–1.75，间距取 4 或 8 的倍数，小交互动效 150–300ms，
  安全区 ≥ 50px
- [ ] `PG-20` 反 "AI 味" 规则：默认禁用暖米色底、紫色渐变、Inter 等作展示字体、
  带彩色左边框的提示卡
- [ ] `PG-21` 响应式断点 375 / 768 / 1024 / 1440，通过重排内容适配，不缩放整页，
  不横向滚动
- [ ] `PG-22` 交互真实可用：流程的每一步绑定真实行为，禁止装饰性按钮
- [ ] `PG-23` 沙箱预览兼容：按钮使用 `type="button"`，不依赖表单提交；
  localStorage 不可用时回退到内存
- [ ] `PG-24` 原生 `<dialog>` 的开关与焦点管理，`hidden` 规则不被组件样式覆盖
- [ ] `PG-25` 表单：每个输入有可见标签，校验在失焦时进行，错误信息贴近字段
- [ ] `PG-26` 导航：底部导航最多 5 项，返回时恢复滚动位置与已进入的内容
- [ ] `PG-27` 图标：UI 图标统一使用 `.od-icon`（默认 `1em`），内容类 SVG
  另行处理
- [ ] `PG-28` 图表：SVG 必须位于带 `viewBox` 的根节点内，并有明确尺寸
- [ ] `PG-29` 文本截断：作者文案不截断，用户数据可截断，截断后仍可查看全文
- [ ] `PG-30` 示例数据优先使用真实实体（真实书籍、真实专辑等），
  虚构内容仅在用户要求或授权受限时使用，并在交付说明中披露

### 2.5 图片与素材

- [ ] `PG-31` 图片取源顺序：用户素材，其次官方或品牌资产，最后公司配置的
  图库（`od media stock-search`）
- [ ] `PG-32` 真实实体必须使用真实图片，不得生成替代图
- [ ] `PG-33` 禁止使用 Wikipedia、Wikimedia Commons、picsum、loremflickr 等来源
- [ ] `PG-34` 不把下载或生成的图片读回上下文检查；图表与图标用代码构建

### 2.6 交付与生成后检查

- [ ] `PG-35` 写入即交付：生成后不得截图、预览或运行校验，也不因此发起修复轮
- [ ] `PG-36` 入口文件：新建时为根目录 `index.html`，编辑时保留既有入口
- [ ] `PG-37` 最终回复：列出真实产物、打开方式、假设与遗留问题，不声称做过
  未发生的检查
- [ ] `PG-38` 复杂模式下可拆分子任务，但仅限于可独立交付的功能循环或设备界面

### 2.7 生成后的编辑

- [ ] `PG-39` Edit：手动编辑 HTML 与 CSS，仅对 HTML 产物开放，修改直接写回
  文件，不进入对话或守护进程
- [ ] `PG-40` Comment：AI 局部修改，限定在选中范围内
- [ ] `PG-41` Tweaks：调节全局 token 与参数
- [ ] `PG-42` Draw：在预览上标注，输入标注但不修改 HTML
- [ ] `PG-43` 评审剧场（Critique）：已于 2026-08-26 下线，不再接入

### 2.8 Live Artifact（数据型原型）

- [ ] `PG-44` 数据源：优先使用已连接的只读连接器；本地刷新工具目前只支持 JSON
- [ ] `PG-45` 产物：`template.html`、`data.json`、`artifact.json`、
  `provenance.json`；模板只允许转义的 `{{data.path}}` 与单层 `data-od-repeat`
- [ ] `PG-46` 不自行创建定时刷新或外部写入；不保存凭据与完整原始响应

### 2.9 旧链路（策略未接管时）

- [ ] `PG-47` 旧系统提示词：`apps/daemon/src/prompts/system.ts` 与 `core-slim.ts`
- [ ] `PG-48` prototype 模式的 skill 与设计模板，数量约 100 个；
  未声明默认 skill 时取列表中的第一个
- [ ] `PG-49` 设计模板 `web-prototype`：单文件 HTML，复用种子模板与版式库

## 三、Mainline 现状对照

| 能力 | Mainline 现状 | 对应位置 |
| --- | --- | --- |
| 创建入口 | 仅有 landing、mobile、slide 三种类型，无原型双入口 | `src/types.ts` |
| 目标平台 | 可切换 desktop、tablet、mobile，仅改变预览宽度 | `canvas/DeviceSwitcher.tsx` |
| 保真度、设计系统、模板选择 | 无 | - |
| 示例模板 | 写死的 JSX 示例（落地页、移动端等），非 agent 生成 | `canvas/Templates.tsx` |
| 生成链路 | 对话走 claude CLI，提示词仅管过程与结论分界 | `daemon/chat_protocol.rs` |
| 预览 | 画布渲染的是 mock 组件 `TemplateView`，不读取项目的 HTML 文件 | `canvas/CanvasFrame.tsx` |
| 设备壳与布局原语 | 无；手机宽度用固定的 `w-[400px]` 模拟 | `canvas/CanvasFrame.tsx` |
| 设计基线与反 AI 规则 | 无 | - |
| 图片取源 | 无 | - |
| 导出 | 弹窗用定时器模拟渲染与打包，不产生真实文件 | `canvas/ExportDialog.tsx` |
| 生成后编辑 | 画布只有 preview 与 code 两种视图，code 为固定文字 | `canvas/CanvasToolbar.tsx` |
| Live Artifact | 无 | - |

## 四、建议实现顺序

1. **先打通真实产物**：守护进程为原型写入项目目录，预览读取入口文件，
   替换 mock 组件（对应 `PG-35`、`PG-36`）。
2. **创建参数与元数据**：补齐入口、平台、保真度、设计系统与模板（`PG-01` 至 `PG-07`）。
3. **提示词与设计基线**：把设计基线、反 AI 规则、交付规则写入生成提示词
   （`PG-19` 至 `PG-34`）。
4. **设备壳与布局原语**：手机类目标接入 `.od-frames/`（`PG-14` 至 `PG-18`）。
5. **生成后编辑**：Edit、Comment、Tweaks、Draw（`PG-39` 至 `PG-42`）。
6. **路由与两轮生产**：视是否需要 OD Next 式的规划轮再决定（`PG-08` 至 `PG-13`）。
7. **Live Artifact 与旧链路**：按优先级评估（`PG-44` 至 `PG-49`）。

## 五、待确认事项

- `PG-07`：视觉风格、信息密度、动效强度的参数从哪里来，是否需要新增控件。
- `PG-06`："从模板开始"是否会写入显式固定，从而让策略不接管（`PG-09`）。
- `PG-08`：`od-next-strategy` 的清单写着 "inactive"，但代码默认 `active`，
  需确认线上实际的灰度配置。
- `PG-48`：未声明默认 skill 时取列表第一个，这个顺序是否稳定，需要核实。

## 变更记录

- 2026-12-21：初版，基于 OpenDesign `a23b2a34d5` 梳理原型生成链路与 49 项能力，
  并对照 Mainline 现状。

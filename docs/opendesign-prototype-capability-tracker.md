# OpenDesign 原型生成能力梳理与跟踪

本文档梳理 OpenDesign 生成原型（Prototype）的完整链路与相关能力，并对照
Mainline 当前的实现状态，用于后续逐项补齐。每项能力有唯一编号（如 `PG-01`），
完成后将复选框由 `[ ]` 改为 `[x]`。

## 基本信息

- 参照项目：`/Users/ricolee/Desktop/rico/open-design`
- 参照版本：commit `a23b2a34d5`（2026-12-16）
- 梳理日期：2026-12-21（第二轮深化同日完成，新增 `PG-50` 至 `PG-170`）
- 对比对象：Mainline 工作区中的原型画布与对话链路
  - 前端：`src/pages/workspace/canvas/`、`src/pages/workspace/chat/`、
    `src/types.ts`、`src/data.ts`
  - 后端：`src-tauri/src/daemon/chat_protocol.rs`、`src-tauri/src/daemon/chat_mode.rs`

## 模块文件（第二轮深化）

第二轮梳理按主题拆分到子目录，编号从 `PG-50` 起连续递增，与总览中的
`PG-01` 至 `PG-49` 不重叠：

- [设计语言与质量底线（PG-50 至 PG-84）](opendesign-prototype-capability-tracker/01-design-language-and-quality.md)
- [编排、提示词与上下文（PG-85 至 PG-104）](opendesign-prototype-capability-tracker/02-orchestration-and-context.md)
- [Skills、设计模板、设计系统与 Craft（PG-105 至 PG-122）](opendesign-prototype-capability-tracker/03-skills-templates-design-systems.md)
- [反 AI 味检查器 lint-artifact（PG-123 至 PG-139）](opendesign-prototype-capability-tracker/04-anti-slop-linter.md)
- [预览、生成后编辑、版本与导出（PG-140 至 PG-159）](opendesign-prototype-capability-tracker/05-preview-edit-version-export.md)
- [设备壳、布局原语与 OD Next 策略包（PG-160 至 PG-170）](opendesign-prototype-capability-tracker/06-device-frames-and-strategy.md)
- [变更记录](opendesign-prototype-capability-tracker/changelog.md)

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

### 第二轮深化摘要

- **设计规则体系化**：`prototype.md` 不仅有数值底线，还规定了画像字段解析、
  统一设计方向、反陈词滥调扩展、视觉风格 / 信息密度 / 动效强度三参数、
  Design Spec、完整交互状态、焦点归还、状态一致性、表单 / 导航 / 感知性能、
  真实内容与演示参照物、文本长度预算与容器表、图表 / 图标几何与一次通过质量底线
  （见模块 01）。
- **编排边界明确**：请求分诊（回答 / 直接编辑 / 规划）、规划轮与生产轮的标记协议、
  指令优先级、场景是默认非排他契约、ship-on-write 禁止任何生成后检查、
  输入边界与冻结技能包 / 任务输入快照（见模块 02）。
- **四层可组合资源**：`design-templates/`（49 个 prototype 模板）、`skills/`
  （约 170 个条目）、`design-systems/`（151 个包）、`craft/`（11 个通用规则文件），
  各有明确的选择规则与提示词注入顺序（见模块 03）。
- **反 AI 味检查器**：`lint-artifact.ts` 以 grep 方式检查产物，P0 规则涵盖
  紫渐变、蓝→青信任渐变、默认 indigo、emoji 图标、左侧强调卡、无衬线标题、
  编造指标、填充文案、`scrollIntoView`，并回传给 agent 自纠（见模块 04）。
- **预览、编辑与交付**：手动编辑（补丁 / 样式面板 / 测量 / 键盘守卫）、
  srcdoc 预览桥、HTML 文件版本历史、artifact manifest、语法终结器、
  导出 / 发布 / 部署、Live Artifact 包结构（见模块 05）。
- **设备壳与策略包**：平台判定表、设备壳资源版本化与 `.od-next-device-frames.json`
  所有权清单、`layout.css` 原语清单、策略包结构与画像映射、rollout、
  生产标记流解析（见模块 06）。

## 二、能力清单

以下 `2.1` 至 `2.9` 为第一轮概览条目（`PG-01` 至 `PG-49`，编号保持不变）；
第二轮深化的 `PG-50` 起条目见上方模块文件。

### 2.1 创建入口与参数

- [ ] `PG-01` 原型与 Live Artifact 两个入口（对应 `CreateTab` 的
  `prototype` 与 `live-artifact`）
- [ ] `PG-02` 目标平台多选：responsive、web-desktop、mobile-ios、
  mobile-android、tablet、desktop-app
- [ ] `PG-03` 保真度：线框（wireframe）与高保真，默认高保真；
  Live Artifact 强制高保真
- [ ] `PG-04` 附加选项：落地页、OS 小组件
- [x] `PG-05` 设计系统选择（Live Artifact 不显示该选择）
  - Mainline 现状（已完成）：设计系统记录与项目绑定 `metadata.designSystemId` 已打通；
    文件面板项目菜单提供「绑定设计系统…」/「更换设计系统」入口与绑定弹窗（可运行包审计）。
    绑定后在每轮原型生成时按固定顺序注入设计系统材料；`web-clone` 跳过设计系统与通用 Craft。
    Mainline 没有 Live Artifact 模式。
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

> 更新于 2026-12-21：Mainline 已改为“点新建只进入欢迎区、首次发送时才创建项目”
> （`useProjects.startNew / createDraft / adopt`），并在输入区提供「原型」发送模式；
> 预览仍是写死的 JSX 示例，尚未读取真实产物。

| 能力 | Mainline 现状 | 对应位置 |
| --- | --- | --- |
| 创建入口 | 新建不写库、首条消息时建草稿项目；类型仅 landing、mobile、slide，无新建项目面板与原型双入口 | `hooks/useProjects.ts`、`types.ts` |
| 原型发送模式 | 输入区「原型」开关仅追加一段临时指令：要求把可交互 HTML 原型写入项目工作目录 `index.html`，写一次即停、不做预览或检查；无规划轮、无生产标记、无策略包 | `daemon/chat_mode.rs`、`chat/ChatModeSwitch.tsx` |
| 目标平台 | 可切换 desktop、tablet、mobile，仅改变预览宽度 | `canvas/DeviceSwitcher.tsx` |
| 保真度、设计系统、模板、Craft | 无 | - |
| 示例模板 | 写死的 JSX 示例（落地页、移动端、幻灯片），非 agent 生成 | `canvas/Templates.tsx` |
| 生成链路 | 对话走 claude / codebuddy CLI，系统提示词仅管过程与结论分界（完成标记协议）；原型模式附加临时指令 | `daemon/chat_protocol.rs`、`daemon/chat_mode.rs` |
| 预览 | 画布渲染 mock 组件 `TemplateView`，不读取项目的 `index.html` | `canvas/CanvasFrame.tsx` |
| 设备壳与布局原语 | 无；手机宽度用固定的 `w-[400px]` 模拟 | `canvas/CanvasFrame.tsx` |
| 设计基线与反 AI 规则 | 无（仅临时指令中的“写一次即停、不检查”） | - |
| 反 AI 味检查器 | 无 | - |
| 图片取源 | 无 | - |
| 导出 | 弹窗用定时器模拟渲染与打包，不产生真实文件 | `canvas/ExportDialog.tsx` |
| 生成后编辑 | 画布只有 preview 与 code 两种视图，code 为固定文字 | `canvas/CanvasToolbar.tsx` |
| 版本历史 / 产物清单 | 无 | - |
| Live Artifact | 无 | - |

## 四、建议实现顺序

1. **先打通真实产物**：守护进程为原型写入项目目录，预览读取入口文件，
   替换 mock 组件（对应 `PG-35`、`PG-36`、模块 05 的预览 / 文件读取条目）。
2. **升级原型模式提示词**：把 `chat_mode.rs` 的临时指令替换为系统化的设计规则与
   编排边界（模块 01 `PG-50` 至 `PG-84`、模块 02 `PG-85` 至 `PG-104`）。
3. **创建参数与元数据**：补齐入口、平台、保真度、设计系统与模板
   （`PG-01` 至 `PG-07`、`PG-122`）。
4. **资源层**：设计模板、设计系统包与 Craft 知识库的选择和注入
   （模块 03 `PG-105` 至 `PG-119`）。
5. **反 AI 味检查器**：在产物保存时接入 lint 并把发现回传给 agent
   （模块 04 `PG-123` 至 `PG-139`）。
6. **设备壳与布局原语**：手机类目标接入 `.od-frames/` 与 `layout.css`
   （`PG-14` 至 `PG-18`、模块 06 `PG-160` 至 `PG-164`）。
7. **生成后编辑与交付**：手动编辑、版本历史、导出、交付物清单
   （`PG-39` 至 `PG-42`、模块 05 `PG-140` 至 `PG-157`）。
8. **两轮生产与策略包**：视是否需要 OD Next 式的规划轮再决定
   （`PG-08` 至 `PG-13`、模块 06 `PG-165` 至 `PG-169`）。
9. **Live Artifact 与旧链路**：按优先级评估
   （`PG-44` 至 `PG-49`、`PG-158` 至 `PG-159`）。

## 五、待确认事项

- `PG-07`：视觉风格、信息密度、动效强度的参数从哪里来，是否需要新增控件。
- `PG-06`："从模板开始"是否会写入显式固定，从而让策略不接管（`PG-09`）。
- `PG-08`：`od-next-strategy` 的清单写着 "inactive"，但代码默认 `active`，
  需确认线上实际的灰度配置。
- `PG-48`：未声明默认 skill 时取列表第一个，这个顺序是否稳定，需要核实。
- `PG-170`：`automatic-simple-production.ts`、`cold-production.ts`、
  `task-handoff.ts`、`discovery-observation.ts`、`intent-resolution-store.ts`、
  `run-write-evidence.ts` 的具体触发条件与行为尚未逐行核对。
- 宿主运行契约（`<question-form>`、deck 协议、`data-od-comment-id` 等）在
  Mainline 中需要自实现还是先裁剪：当前 Mainline 只有单 agent 对话，
  无 deck 协议与问题表单（见 `docs/prompt-composition.md` 契约表）。
- `PG-151`：`OD_DELIVERABLE_SYNTAX_FINALIZER` 默认开启，对非 OD Next 运行
  （包括 Mainline 风格的单轮对话）是否也适用需确认。
- 资源体量：设计系统 151 包、原型模板 49 个、Craft 11 个规则文件、约 170 个
  Skill 是否全量引入，还是按 Mainline 当前能力精选子集；引入时是否需要中文化
  或裁剪（参考 `PG-105` 至 `PG-119`）。

## 变更记录

- 2026-12-21：初版，基于 OpenDesign `a23b2a34d5` 梳理原型生成链路与 49 项能力，
  并对照 Mainline 现状。
- 2026-12-21：第二轮深化，新增模块文件 `01` 至 `06` 与 `PG-50` 至 `PG-170`
  （设计语言与质量底线、编排与上下文、模板 / 技能 / 设计系统 / Craft、
  反 AI 味检查器、预览编辑版本导出、设备壳与策略包）；更新 Mainline 现状对照、
  建议实现顺序与待确认事项。详见
  [变更记录](opendesign-prototype-capability-tracker/changelog.md)。

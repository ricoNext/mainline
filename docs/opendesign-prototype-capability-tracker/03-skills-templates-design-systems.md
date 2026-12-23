# Skills、设计模板、设计系统与 Craft

返回总览：[OpenDesign 原型生成能力梳理与跟踪](../opendesign-prototype-capability-tracker.md)

本模块梳理 OpenDesign 除提示词外的四层可组合资源：渲染模板
（`design-templates/`）、功能技能（`skills/`）、设计系统（`design-systems/`）
与通用工艺知识（`craft/`），以及它们在原型生成中的选择与注入方式。

## 原型渲染模板（design-templates）

- [ ] `PG-105` 原型渲染模板库（细化 `PG-06`）
  - OpenDesign：`design-templates/`（约 116 个条目，其中 49 个 `od.mode: prototype`）
  - 要点：原型模板覆盖 dashboard、mobile-app、mobile-onboarding、kanban-board、
    dating-web、gamified-app、docs-page、invoice、blog-post、clinical-case-report、
    finance-report、eng-runbook、hr-onboarding、email-marketing、live-dashboard、
    live-artifact、meeting-notes、magazine-poster 等；模板是“打包好的产物形状”，
    由 agent 渲染进项目产物；与功能技能分属不同目录，判定见
    `specs/current/skills-and-design-templates.md`。

- [ ] `PG-106` 模板包结构
  - OpenDesign：`design-templates/AGENTS.md`；`docs/skills-protocol.md`
  - 要点：每个模板目录含 `SKILL.md`（frontmatter：`name`、`description`、
    `triggers`、显式 `od.mode`，以及 `od.platform` / `od.scenario` /
    `od.preview{type,entry}` / `od.design_system{requires,sections}` /
    `od.craft{requires}`）+ 烘焙好的 `example.html` + `assets/` + `references/`；
    可选 `examples/<key>.html` 派生出 `<parent>:<key>` 卡片；
    `/api/design-templates` 返回与 `/api/skills` 相同的 `SkillSummary` 结构，
    example / assets 路由统一走 `/api/skills/:id/*`。

- [ ] `PG-107` 模板选择与默认 Skill
  - OpenDesign：`apps/web/src/components/NewProjectPanel.tsx`「startTemplates」
    「StartFromPicker」「handleCreate」
  - 要点：每个 Tab 的“从模板开始”轨道第一张是 Blank（无模板），
    其余为该模式模板（`od.mode === mode && !aggregatesExamples`，
    按 `featured` 降序、再按本地化名称排序）；选中模板时提交
    `skillId = startTemplateId` 且 `skillSelectionProvenance: 'explicit-user'`
    （模板替换该入口的默认 Skill，并让 OD Next 不接管）；未选模板时按 Tab
    取默认 Skill（`defaultFor` 包含该模式者优先，否则取该模式列表第一个），
    provenance 为 `automatic-default`；切换 Tab 时清空模板选择。

- [ ] `PG-108` 模板自带版式与工作流
  - OpenDesign：`design-templates/dashboard/SKILL.md`、`design-templates/mobile-app/SKILL.md`
  - 要点：模板正文给出具体布局规格与步骤，例如 dashboard 规定左侧栏
    220–260px、顶栏搜索与头像、KPI 卡片行、内联 SVG 图表（不用 JS 图表库）、
    `data-od-id` 区域锚点、颜色只取自 DESIGN.md、强调色最多用两次；
    mobile-app 通过复制 `assets/template.html` 种子并套用
    `references/layouts.md` 中的一个屏幕原型；模板目录内带资源地图
    （`SKILL.md` / `assets/` / `references/`）。

- [ ] `PG-109` 模板 frontmatter 声明项与设计系统开关
  - OpenDesign：`NewProjectPanel.tsx`「tabDefaultSkillForcesNoDs」；
    `design-templates/*/SKILL.md`；`apps/daemon/src/skills.ts`
  - 要点：模板可声明 `design_system.requires: false`（如 Orbit 场景模板自带
    完整视觉语言、内嵌于 example.html）——此时新建面板隐藏设计系统选择器；
    一般原型模板声明 `requires: true` 与 sections
    （color / typography / layout / components）；还声明 `craft.requires`、
    `platform`（desktop / mobile）、`fidelity`、`speakerNotes`、`animations` 等；
    `aggregatesExamples` 模板（汇总示例）不出现在“从模板开始”轨道。

- [ ] `PG-110` 原型相关功能技能清单
  - OpenDesign：`skills/`（约 170 个条目）
  - 要点：与原型设计相关的功能技能包括 frontend-design、web-design-guidelines、
    design-review、impeccable-design-polish、ui-ux-pro-max、ui-skills、
    ui-animation、motion-design、apple-hig、platform-design、shadcn-ui、
    swiftui-design、web-artifacts-builder、artifacts-builder、canvas-design、
    imagegen-frontend-web、imagegen-frontend-mobile、design-brief、design-md、
    design-consultation、reference-design-contract、web-clone、brand-extract、
    brand-guidelines、color-expert、emil-design-eng、redesign-skill、
    figma-generate-design、figma-implement-design、figma-create-design-system-rules 等。

- [ ] `PG-111` Skill 与渲染模板的职责划分
  - OpenDesign：`skills/README.md`；`design-templates/AGENTS.md`；
    `docs/skills-protocol.md`
  - 要点：`skills/` 是“对用户输入做事”的功能能力（brief、审计、工具、资产打包）；
    `design-templates/` 是“渲染形状”（原型、deck、文档、图片 / 视频 / 音频模板）；
    注册表 `od.mode` 归一化为七类：`utility`、`prototype`、`deck`、`template`、
    `design-system`、`image`、`video`、`audio` 中与创作相关的模式
    （`prototype` 单屏可交互原型，预览 html/jsx，主产物 `index.html` 或
    `Prototype.jsx`；`template` 从预置模板复制并替换占位内容）。

- [ ] `PG-112` Skill 注册与发现
  - OpenDesign：`apps/daemon/src/skills.ts`；`docs/skills-protocol.md`
  - 要点：扫描多个磁盘根目录下的 `SKILL.md`，解析 frontmatter 返回列表；
    根目录按优先级传入，用户导入的同名 Skill 可覆盖内置版本；
    维护废弃 id 别名（`SKILL_ID_ALIASES`，至少保留一个稳定版本）；
    每次 `GET /api/skills` 重新扫描，无文件监听；`od` 扩展字段包括
    `example_prompt`、`craft`、`preview`、`design_system`、`critique`、
    `category`；支持用户 / 内置来源标记与 Skill 安装 / 删除接口。

## 设计系统（design-systems）

- [ ] `PG-113` 设计系统包契约（细化 `PG-05`）
  - Mainline 现状（部分实现）：`design_systems` 表（迁移 009/010）与 `design_systems.rs` 提供
    设计系统项目记录、创建/更新/审计命令；生成的包要求 `DESIGN.md`、`README.md`、`SKILL.md`、
    `colors_and_type.css`、`preview/*.html`、`ui_kits/app/`、`source_examples/`、`assets/`、`fonts/`、
    `context/`；尚未实现 OpenDesign 的 `manifest.json` / `_schema` / 151 个内置包目录扫描。
  - OpenDesign：`design-systems/README.md`；`docs/design-systems.md`；
    `design-systems/_schema/`
  - 要点：内置目录共 151 个设计系统包；每个包的最小形态为
    `manifest.json` + `DESIGN.md` + `tokens.css`；manifest schema
    `od-design-system-project/v1`：`id`、`name`、`category`、`description`、
    `source`（provenance）、`files.design` / `files.tokens`；
    文件夹 slug 与 `manifest.id` 必须一致（ASCII 规范化）；
    仍兼容只有 `DESIGN.md` 的旧包；每次 `/api/design-systems` 请求重新扫描目录。

- [ ] `PG-114` 设计系统富文件
  - Mainline 现状（部分实现）：运行时读取 `USAGE.md`、完整 `DESIGN.md`、`tokens.css`（或
    `colors_and_type.css`）、`ui_kits/app/components/` 组件清单、`components.html` 或
    `ui_kits/app/index.html` fixture 与 `preview/`/`source_examples/`/`context/`/`assets/`/`fonts/`/`build/`
    富文件索引；包审计覆盖 preview 清单、assets/fonts 保留与绑定、source_examples 等。
    `design-tokens.json`、`tailwind-v4.css`、`source/` token 报告未实现。
  - OpenDesign：`design-systems/README.md`；`docs/design-systems.md`「Rich package files」
  - 要点：包可声明 `USAGE.md`（读取顺序与使用指南）、`components.html`
    （独立组件样例）、`components.manifest.json`（组件 / token 索引）、
    `design-tokens.json`、`tailwind-v4.css`、`assets/`、`fonts/`、`preview/`、
    `source/`（导入证据与 token 报告）；这些是运行时输入，不是占位结构。

- [x] `PG-115` 设计系统提示词注入顺序
  - Mainline 现状（已完成）：`daemon/prompts.rs` 在 Task Profile 之后、Craft 之前按
    USAGE.md → 完整 DESIGN.md → import mode（normalized / hybrid / verbatim）→ tokens.css
    原文（要求 `:root` 原样粘贴、不得自行发明 token、`:root` 外禁止 raw hex）→ 组件清单 →
    fixture → 富文件按需索引 注入；当前模板/技能正文由工作区 `.mainline/templates` 读取。
    `web-clone` 跳过整个设计系统块。
  - OpenDesign：`docs/skills-protocol.md`「5. The DESIGN.md as skill context」
  - 要点：启用设计系统的模板 / 技能按固定顺序把包材料组合进系统提示词：
    ① 包内 `USAGE.md`（或默认使用契约）→ ② 完整 `DESIGN.md` 正文 →
    ③ import-mode 引导（若声明）→ ④ `tokens.css` →
    ⑤ 紧凑组件清单（无法生成时用 `components.html`）→
    ⑥ 富文件按需索引 → ⑦ craft 引用 → ⑧ 当前技能 / 模板正文；
    设计系统不复制进运行 CWD，不按 `od.design_system.sections` 裁剪，
    也不通过 `{{ design_system }}` 变量替换；缺失富文件保持旧包兼容。

- [ ] `PG-116` 设计系统选择与灵感多选
  - Mainline 现状（部分实现）：项目可绑定单个 `designSystemId`（文件面板项目菜单 → 绑定弹窗），
    绑定持久化在项目 metadata 并在后续轮次保持；尚未实现灵感设计系统多选、默认设计系统与
    媒体入口强制清空。
  - OpenDesign：`NewProjectPanel.tsx`「DesignSystemPicker」；
    `buildDesignSystemCreateSelection`；`apps/web/src/components/DesignSystemPicker.tsx`
  - 要点：新建面板支持主设计系统 + 多个灵感设计系统
    （`inspirationDesignSystemIds`）；媒体入口（image / video / audio）不显示
    设计系统选择，提交时强制清空主 / 灵感选择，避免绑定用户看不见的旧值；
    `defaultDesignSystemId` 为用户默认；显式选“无”时提交 `null`
    （不静默继承工作区默认）；选择结果写入项目 `designSystemId` 与元数据；
    模板声明不需要设计系统时隐藏选择器。

## Craft 通用工艺知识（craft）

- [ ] `PG-117` Craft 知识库（第四个资源轴）
  - Mainline 现状（部分实现）：已内置 6 条 Craft 规则（typography、color、anti-ai-slop、
    state-coverage、accessibility-baseline、animation-discipline），位于 `daemon/prompts.rs`；
    其余 OpenDesign craft 文件（typography-hierarchy、form-validation、laws-of-ux、rtl-and-bidi 等）
    尚未移植。
  - OpenDesign：`craft/README.md`、`craft/`（11 个规则文件）
  - 要点：与品牌无关的通用工艺规则：`typography`、`typography-hierarchy`、
    `typography-hierarchy-editorial`、`color`、`animation-discipline`、
    `anti-ai-slop`、`state-coverage`、`form-validation`、`laws-of-ux`、
    `accessibility-baseline`、`rtl-and-bidi`；`DESIGN.md` 告诉 agent 品牌用什么色 /
    字体，craft 告诉 agent 好设计必须遵守的通用规则（如 ALL CAPS 必须 ≥0.06em 字距、
    `var(--accent)` 每屏最多两次、`#6366f1` 是 AI 默认味）。

- [ ] `PG-118` Craft 引用与注入机制
  - Mainline 现状（部分实现）：普通原型在系统提示词中注入 6 条 Craft 规则，`web-clone` 运行
    跳过 Craft 并改用 `web-clone.md` 保真档案；尚未实现按 `od.craft.requires` 选择性注入或
    设计系统增删引用。
  - OpenDesign：`apps/daemon/src/craft.ts`；`craft/README.md`；
    `docs/skills-protocol.md`「5.5 Craft references」
  - 要点：技能 / 模板 / 设计系统通过 `od.craft.requires` 显式列出所需章节，
    只注入所列章节以省 token；craft 正文注入在系统提示词中、当前 Skill 正文之上；
    缺失文件静默跳过（兼容旧包），仓库侧用 `pnpm lint:craft` 拦截拼写错误，
    故意的前向引用登记在 `craft/FUTURE_SECTIONS.md`；
    deck 项目（含无 skill 的自由 deck）强制注入 `typography`（CJK 行距不变量），
    web-clone 运行不注入 craft；设计系统可通过 applies / exemptions 增删引用。

- [ ] `PG-119` Craft 关键规则摘录
  - OpenDesign：`craft/anti-ai-slop.md`、`craft/state-coverage.md` 等
  - 要点：`anti-ai-slop` 的“七宗罪”与 `lint-artifact` 的 P0 规则对齐
    （默认 Tailwind indigo 作强调、蓝→青 / 紫→蓝“信任”双色渐变等）；
    `state-coverage` 要求每个取数 / 转换 / 接收数据的界面渲染五种状态
    （Loading 含 15 秒“比预期更久”回退、Empty、Error 保留用户输入并可恢复、
    Populated、Edge 极端长文本 / 缺失字段 / RTL 不破版），并区分表单状态
    （Untouched / Dirty-valid / Submitted-pending 等）、空态分类
    （首次空 / 无结果空 / 清空后空，错误不得伪装成空态）与错误层级；
    `accessibility-baseline`、`typography`、`color`、`animation-discipline`、
    `laws-of-ux`、`form-validation` 各自是独立规则文件。

## 品牌、参考与示例

- [ ] `PG-120` 品牌与参考资产流程
  - Mainline 现状（部分实现）：提示词已加入参考证据优先、从 theme/tokens/CSS/字体声明提取
    真实值、`brand-spec.md` 工作流与本地代码/截图/附件参考规则；设计系统证据采集会保留
    assets/fonts/build/source_examples；尚未实现 brand-extract 技能与 BrandPickerModal。
  - OpenDesign：`skills/brand-extract`、`skills/brand-guidelines`、
    `skills/reference-design-contract`、`skills/design-brief`、
    `skills/design-consultation`；`apps/daemon/src/brands/`；
    `apps/web/src/components/BrandPickerModal.tsx`、`BrandReferencePicker.tsx`
  - 要点：优先用户提供的品牌指南、参考资产与素材；品牌参考只在用户指定的
    范围内生效，不覆盖显式用户要求；可从用户素材提取品牌（brand-extract）
    并生成 / 选用品牌指南；参考设计契约（reference-design-contract）
    约束还原度与不可改动范围。

- [ ] `PG-121` 官方示例卡与示例绑定（`exampleReference` / `exampleBinding`）
  - OpenDesign：`apps/daemon/src/routes/project/index.ts`（POST /api/projects 的
    `exampleReference` 处理）；`apps/daemon/src/strategies/od-next/example-skill-source.ts`
  - 要点：用户在自动路由下选中官方示例卡时，提交的是身份声明
    （`pluginId` + `source`），守护进程在本地目录重新解析并校验
    `SKILL.md` 清单摘要后生成 `exampleBinding`；示例不固定可执行插件，
    项目保持自动 OD Next 路由，示例 `SKILL.md` 作为用户选择的 Skill 随行；
    `exampleReference` 与 `pluginId` / `appliedPluginSnapshotId` 互斥
    （同时提供返回 400）；校验失败返回 404 `PLUGIN_NOT_FOUND`。

- [ ] `PG-122` 项目创建元数据（原型相关字段）
  - OpenDesign：`NewProjectPanel.tsx`「buildMetadata」「handleCreate」；
    `apps/daemon/src/routes/project/index.ts`（POST /api/projects）
  - 要点：原型入口写入 `kind: 'prototype'`、`platform`（取首个平台）、
    `platformTargets`（规范化后的目标列表）、`fidelity`、
    `includeLandingPage`、`includeOsWidgets`、`inspirationDesignSystemIds`；
    Live Artifact 强制高保真并写 `intent: 'live-artifact'`；
    deck 写 `speakerNotes`；template 写 `templateId` / `templateLabel` /
    `animations`；媒体写模型 / 比例 / 分辨率 / 质量 / 时长 / 声音等；
    `nameSource: 'user' | 'generated'`（未填名称时按 Tab 自动命名）；
    选择工作目录时附 `userWorkingDir` / `userWorkingDirToken`；
    守护进程拒绝客户端在 metadata 中夹带 `baseDir`、`fromTrustedPicker`、
    `orchestratorWorkspace`、`_commentFiles` 等宿主字段。

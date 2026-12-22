# Mainline 原型生成流程：现状与剩余差距

> 记录日期：2026-12-22
> 说明：整理自本对话对 Mainline 与 OpenDesign 原型生成流程的对标结论。
> 更细的能力清单见 [opendesign-prototype-capability-tracker.md](opendesign-prototype-capability-tracker.md)。

## 一、当前已打通的能力

### 1. 原型入口与项目创建

- 输入区提供「原型」发送模式，欢迎区与对话输入区共用同一份状态。
- 新建时不再立即写库；首次发送时才创建草稿项目，并按发送模式记录 `mode=prototype`。
- 新建欢迎区也可直接选择工作目录：选择先保存在本地待创建草稿中并即时校验，首次发送创建项目时随项目记录一并写入（与 OpenDesign 首页先把工作目录带入新项目一致）。
- 项目支持重命名、复制、删除；普通对话项目不展示原型画布。
- 新建项目失败问题已修复：本地数据库 `user_version=7` 但 `projects` 表缺少 `mode` 列时，通过修复迁移补齐列并回填历史项目的 `mode`。

### 2. 提示词资产

- 原型模式已接入裁剪后的四层提示词：
  - Mainline Prototype Core Strategy
  - Mainline General Orchestration
  - Mainline Prototype Task Profile
  - 6 个 Craft 规则文件（typography、color、anti-ai-slop、state-coverage、accessibility-baseline、animation-discipline）
- 已补充 Mainline question-form 协议，并在系统提示词中注入。
- OpenDesign 中依赖 deck、插件、设计系统注册表、Skill 市场等能力的内容已主动裁剪。

### 3. 模板

- 内置两套只读原型模板，并在每轮开始时自动物化到项目工作区 `.mainline/templates/`：
  - `web-prototype`
  - `mobile-app`
- 模型按请求选择模板，并读取模板的 `SKILL.md`、`assets/template.html`、`references/layouts.md` 与 `references/checklist.md`。

### 4. 规划轮与生产轮

- 已对齐 OpenDesign 的两轮机制：
  - 规划轮输出可读计划；授权生产时，在末尾输出 `<od-production-ready key="…" />`。
  - Rust 后端检测到生产标记后，自动在同一 CLI 会话中续跑生产轮，无需用户再次确认。
  - 生产轮直接产出 `index.html` 等交付物，不再输出生产标记。
- 前端已接入规划气泡、生产阶段分隔、`正在规划 / 生成原型` 状态以及历史恢复。

### 5. 澄清问题表单

- 已实现 `<question-form>` / `<ask-question>` 结构化澄清表单：
  - 解析助手正文中的 JSON 表单，流式阶段隐藏未闭合标记，代码块中的示例不会误解析。
  - 支持 `radio`、`checkbox`、`select`、`text`、`textarea`、`number`、`range`、`date`、`time`、`datetime-local`、`color`、`url`、`email`、`tel`、`switch`；`file` 类型降级为文本输入。
  - 支持默认值、必填校验、`maxSelections`、自定义「其他」答案、提交与跳过。
  - 提交后把答案格式化为 `[form answers — <id>]` 用户消息发回模型，并在卡片上锁定展示答案摘要。
  - 历史消息中可根据后续用户答案恢复为已提交状态。
- 提示词协议已明确：仅在缺失信息会实质改变结果时提问，每轮最多一个表单、最多 5 题；包含表单的回合不输出生产标记，并在 `</question-form>` 后结束本轮。

### 6. 预览与运行体验

- 画布读取项目工作区中的 `index.html`，支持实时构建预览、刷新、源码查看与设备宽度切换。
- 已实现演示视图（对齐 OpenDesign 的 Present）：画布工具栏演示按钮提供「在当前窗口演示」与「全屏演示」两种方式；演示浮层铺满窗口（黑色背景、覆盖应用界面），右侧常驻退出按钮，窗口内或 iframe 内按 Esc 均可退出，打开时顶部短暂显示「按 Esc 退出演示」。演示文档通过 srcdoc 注入 `<base>`、存储垫片与 Esc 桥；源码读取失败时退回 asset 地址直接加载。Tauri 桌面端通过窗口 API 进入全屏，浏览器预览退回 Fullscreen API。暂未引入 OpenDesign 的演讲者窗口、演讲备注与 Deck 专属演示能力（依赖尚未引入的 deck 协议）。
- 已移除模拟浏览器页头，只展示原型内容本身。
- 已实现 HTML 文件版本历史（对齐 OpenDesign 的 `.file-versions` 方案）：原型轮次成功结束时自动快照 `index.html`，首次打开为已有页面补基线版本；画布工具栏「历史版本」按钮打开右上角浮动面板，提供版本列表（时间线卡片、来源徽标）、选中版本预览与二次确认回退。
- 已接入取消、失败重试、执行壳计时与历史恢复。
- 窗口拖动问题已修复：为 Tauri 能力集补充 `core:window:allow-start-dragging`，叠加标题栏下的顶部拖动区域可正常拖动窗口。

### 7. 反 AI 味检查（lint-artifact）

- 已将 OpenDesign 的 `lint-artifact` 规则移植到 Rust（`src-tauri/src/daemon/lint_artifact.rs`），覆盖全部 P0 / P1 / P2 规则，包含 `all-caps-no-tracking` 的 token 解析、主题作用域与 `:root` token 块豁免等细节。
- 新增 Tauri 命令 `prototype_lint`：对项目工作区里的 `index.html` 运行检查，返回 findings 与预渲染的 `<artifact-lint>` 块（`agentMessage`），对应 OpenDesign 的 `POST /api/artifacts/lint` / `od lint`，不阻断产物保存。
- 不在画布工具栏展示 lint 徽标或明细面板：对齐 OpenDesign 当前前端实现（web UI 不渲染 lint 徽标与「无 AI 味」标签），检查结果仅用于后台反馈。
- 原型模式进入下一轮对话前，如果已有 `index.html` 存在 P0 问题，会把 `<artifact-lint>` 提醒附给 agent 供其自纠。

## 二、与 OpenDesign 的差异与剩余差距

### 2.1 生成入口与参数

**需要校正的一点**：OpenDesign 通过首页对话框生成原型时，并不会在对话输入区收集完整参数；`homeCreateProjectMetadata` 只注入 `kind`，以及少量可选元数据（如 `designSystemId`、Mobile app 原型对应的 `platformTargets`、Wireframe 对应的 `fidelity`）。其余内容由提示词推断，缺失且关键时通过 question-form 澄清。

因此，**「对话生成必须补一个新建原型参数面板」不是当前原型流程的缺口**。完整参数属于 OpenDesign 独立 `NewProjectPanel` 弹窗入口的能力，Mainline 目前尚未做这个独立入口：

- 目标平台多选（responsive / web-desktop / mobile-ios / mobile-android / tablet / desktop-app）
- 保真度（wireframe / high-fidelity）
- 设计系统选择
- 可选模板、附属落地页、OS 小组件等选项

对话入口本身可选的少量元数据也尚未接入：

- 首页入口的 `designSystemId`
- Mobile app 二级场景的 `platformTargets`
- Wireframe 二级场景的 `fidelity`

### 2.2 设计系统与模板生态

- 设计系统接入：当前明确暂不做，OpenDesign 的 151 个设计系统包未引入。
- 模板数量：Mainline 主动裁剪为 `web-prototype` 与 `mobile-app` 两套，OpenDesign 的 49 个原型模板与 Skill 生态未引入。
- OpenDesign 的 deck 协议、`od-default` 路由、插件/Skill 注册表未引入，也不属于当前 Mainline 原型工作流。

### 2.3 澄清表单的剩余限制

- 表单暂不支持文件上传类型（`file`）：目前会降级为文本输入；参考图/附件仍通过输入框的附件入口添加。
- 答案草稿暂未做跨刷新持久化（提交与历史回放已支持）。
- 表单目前不做开放式自定义选项的折叠交互，选项下方直接展示「其他」输入框。

### 2.4 生成后的编辑与版本

Mainline 当前画布以只读预览、源码查看与设备宽度切换为主，尚未实现 OpenDesign 的生成后编辑链路：

- 手动编辑（文件内联编辑、样式面板、测量、键盘操作）
- AI 局部修改（Comment 标注修改）
- Tweaks 全局参数编辑
- Draw 标注
- Artifact manifest 与多文件产物管理
- 导出、发布、部署与 Live Artifact 包结构

### 2.5 质量检查与构建校验

- `lint-artifact` 反 AI 味检查已接入（见 1.7）：静态规则检查与 P0 回灌已具备；前端不展示 lint 徽标，与 OpenDesign 当前 web UI 行为一致。
- 尚未接入交付语法终结器、写入证据校验等 OD Next 运行期机制。
- OpenDesign 默认采用 ship-on-write（写入即交付，不做生成后截图/浏览器验收）；Mainline 当前也只有构建预览与用户主动查看，没有自动化的生成后视觉验收。是否补充自动检查需要按产品策略单独决定。

### 2.6 设备壳与布局原语

- Mainline 使用模板自带的移动端设备壳与画布设备宽度切换。
- OpenDesign 的 `.od-frames/` 设备壳资源版本化、`iphone.html / android.html / neutral.html` 设备壳复制机制、`layout.css` 布局原语与所有权清单尚未引入。

## 三、结论与建议优先级

1. **当前主链路已可用**：原型模式、提示词资产、两套模板、两轮规划/生产、澄清问题表单、`index.html` 预览与历史恢复已经串通。
2. **优先补强对话流程体验**：表单文件上传、表单草稿持久化，以及首页入口的少量场景元数据（`platformTargets` / `fidelity`），比照搬独立新建参数弹窗更贴近 OpenDesign 的对话生成路径。
3. **按需规划增强能力**：`lint-artifact` 已完成接入；生成后编辑（Comment / Tweaks / 版本历史）仍属于下一阶段能力，不应作为当前对话生成流程的阻塞项。
4. **明确不做的裁剪项**：设计系统、deck 协议、49 个模板与 Skill 生态暂不引入，避免扩大维护面。

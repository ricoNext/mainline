# OpenDesign 设置能力梳理与跟踪

本文档梳理 OpenDesign 设置（SettingsDialog）包含的功能，并对照 Mainline 当前的
偏好设置实现，用于后续逐项补齐。每项能力有唯一编号（如 `S-01`），
完成后将复选框由 `[ ]` 改为 `[x]`。

## 基本信息

- 参照项目：`/Users/ricolee/Desktop/rico/open-design`
- 参照版本：commit `a23b2a34d5`（2026-12-16）
- 梳理日期：2026-12-22
- 参照路径说明：文中未特别说明的相对路径以 OpenDesign 项目根目录为准
- 对比对象：Mainline 偏好设置
  - 前端：`src/pages/workspace/preferences/SettingsDialog.tsx`、
    `src/pages/workspace/preferences/AccountEntry.tsx`、
    `src/hooks/usePreferences.ts`、`src/types.ts`（`Prefs`）
  - 入口：工作区侧栏底部的账户入口 `AccountEntry`

## 设置分区总览

OpenDesign 的设置主体集中在 `apps/web/src/components/SettingsDialog.tsx`
（约 9300 行），采用左侧分区导航 + 右侧内容区：

- 当前主导航（有导航项）：模型与提供商、通用、Labs（仅存在实验时显示）、
  指令与规则、记忆、媒体生成提供商、OpenDesign MCP、隐私、关于。
- 折叠进「通用」的历史分区：language（语言）、notifications（通知）、
  pet（宠物）、projectLocations（项目位置）、critiqueTheater（设计评审团），
  以及已废弃的 appearance（应用固定浅色主题，仅保留 accentColor 配置）。
- 保留渲染块、无导航项但可通过深链接或入口打开的分区：workspace（团队设置）、
  mcpClient（外部 MCP 服务器）、composio（连接器）、designSystems（设计系统）、
  routines（自动化）、orbit（Orbit 每日摘要）。
- `library` 仅作为入口壳（EntryShell）路由的深链接 token，设置弹窗本身不渲染。

## 模块文件

以下条目按模块拆分，编号连续（`S-01` 至 `S-95`）：

- [设置框架与通用（S-01 至 S-13）](opendesign-settings-capability-tracker/01-shell-and-general.md)
- [模型与提供商（S-14 至 S-30）](opendesign-settings-capability-tracker/02-models-and-providers.md)
- [指令与记忆（S-31 至 S-43）](opendesign-settings-capability-tracker/03-instructions-and-memory.md)
- [媒体与连接器（S-44 至 S-53）](opendesign-settings-capability-tracker/04-media-and-connectors.md)
- [MCP 与集成（S-54 至 S-65）](opendesign-settings-capability-tracker/05-mcp-and-integrations.md)
- [设计系统与自动化（S-66 至 S-81）](opendesign-settings-capability-tracker/06-design-systems-and-automation.md)
- [隐私、Labs、关于与工作区（S-82 至 S-95）](opendesign-settings-capability-tracker/07-privacy-labs-about.md)
- [变更记录](opendesign-settings-capability-tracker/changelog.md)

## Mainline 当前现状

Mainline 已实现分区式设置弹窗（入口为左侧底部用户名 `AccountEntry`，
宽弹窗展示，更改自动保存到 `localStorage` 的 `mainline.prefs`）：

- 通用：默认配色（`prefs.palette`，写入 CSS 变量）、默认导出格式（`prefs.exportFormat`）
- 模型与提供商：默认渠道（本机 Claude / CodeBuddy CLI，`prefs.agent`）、
  各渠道默认模型与推理强度（`prefs.agentSelections`，打开弹窗时读取 CLI 目录，
  支持「重新读取」）
- 指令与规则：全局自定义指令（`prefs.customInstructions`，上限 5000 字，
  经 `chat` 命令注入系统提示词）
- 关于：应用版本与运行环境信息、恢复默认设置（两步确认）

尚未实现：整页 / 全屏模式、深链接、草稿保护、欢迎引导、语言与通知、宠物、
项目位置、设计评审团；CLI 扫描 / 安装 / 认证 / 测试、BYOK 与 API 提供商、
服务层级；记忆全部能力；媒体提供商、连接器、MCP、设计系统、自动化、Orbit；
隐私、Labs、更新相关能力与工作区设置。对话输入区另有每会话独立的
`AgentPicker`（模型 / 推理强度）与项目级工作目录选择，不属于设置弹窗。

## 进度汇总

| 模块 | 总数 | 已完成 |
| --- | --- | --- |
| 设置框架与通用 | 13 | 2 |
| 模型与提供商 | 17 | 1 |
| 指令与记忆 | 13 | 1 |
| 媒体与连接器 | 10 | 0 |
| MCP 与集成 | 12 | 0 |
| 设计系统与自动化 | 16 | 0 |
| 隐私、Labs、关于与工作区 | 14 | 1 |
| 合计 | 95 | 5 |

已完成项：`S-01`（分区设置弹窗与侧栏导航）、`S-04`（自动保存与保存状态指示，
基础形态）、`S-19`（CLI 模型选择，基础形态）、`S-31`（全局规则）、
`S-90`（应用内检查与安装更新）。
部分推进未勾选：`S-20`（设置内默认推理强度，缺服务层级）、
`S-89`（关于页版本与环境信息，缺渠道与架构）。

## 维护说明

- 每完成一项，将对应复选框改为 `[x]`，并同步更新上方的进度汇总。
- OpenDesign 更新后，重新核对参照路径与实现，
  并在 [变更记录](opendesign-settings-capability-tracker/changelog.md) 中注明新的 commit。

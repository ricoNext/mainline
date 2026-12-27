# Mainline

[![GitHub release](https://img.shields.io/github/v/release/ricoNext/mainline?color=2563eb)](https://github.com/ricoNext/mainline/releases)
[![License: GPL v3](https://img.shields.io/badge/license-GPL--3.0-16a34a.svg)](./LICENSE)
[![Platform: macOS](https://img.shields.io/badge/platform-macOS-111827.svg)](#快速开始)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB.svg)](https://tauri.app)
[![React 19](https://img.shields.io/badge/React-19-61DAFB.svg)](https://react.dev)
[![GitHub stars](https://img.shields.io/github/stars/ricoNext/mainline?style=social)](https://github.com/ricoNext/mainline)

**一句话，生成可交付的 HTML 原型。**

> **Mainline** 是一款开源、本地优先的 **AI 设计工作台** 与 **AI 原型生成工具**（AI prototyping workbench / AI design tool）。你只需用自然语言描述想法，Mainline 就会调用本机已经装好的 AI 编程助手（Claude Code / CodeBuddy Code / Codex CLI / Grok Build / OpenCode / Qoder CLI / Trae CLI / Pi / Qwen Code / Kimi CLI / DeepSeek CLI（Codewhale） / DeepSeek Harness / MiMo Code），帮你做出可以打开、可以演示、可以继续修改的**高保真 HTML 原型、落地页与移动端 App 页面**。不用写代码，不用等排期，也不用把数据上传到云端。
>
> **English:** Mainline is an open-source, local-first AI prototyping & design workbench for macOS. Describe a product, landing page, or mobile app in natural language, and Mainline drives your locally installed AI coding agent (Claude Code / CodeBuddy Code / Codex CLI / Grok Build / OpenCode / Qoder CLI / Trae CLI / Pi / Qwen Code / Kimi CLI / DeepSeek CLI (Codewhale) / DeepSeek Harness / MiMo Code) to generate editable, deliverable HTML prototypes and mockups — no coding, no cloud, no lock-in.

📖 [English README](./README.en.md) · 🚀 [下载安装](https://github.com/ricoNext/mainline/releases) · 💬 [问题反馈](https://github.com/ricoNext/mainline/issues)

---

[友情连接 LinuxDo](https://linux.do)

## 为什么选择 Mainline？

### 对话即设计，一句话就能开工

在对话框里写下你的需求——"做一个极简风格的 SaaS 落地页，蓝白配色"、"帮我做一个咖啡店点单的移动端页面"——Mainline 会自动理解你的意图，选择合适的模板和设计规范，把页面直接写进项目目录。整个过程实时流式输出，你能看到 AI 的思考过程和每一步工具调用，心里有数。

### 所见即所得的实时画布

生成的原型会立刻出现在右侧画布里，一边生成一边预览。画布支持**桌面端、平板端、手机端**三种设备视图切换，一键查看你的页面在不同屏幕上的真实效果。还可以进入全屏演示模式，像放 PPT 一样直接投屏讲解。

### 让 AI 设计告别"AI 味"

"紫色渐变、圆角卡片、编造的数据、Lorem ipsum 占位符"——这些一眼就能看出是 AI 生成的陈词滥调，Mainline 从一开始就说"不"：

- 内置 **设计质量底线**：对比度、字号层级、间距节奏、动效时长、无障碍焦点，全部有可量化的标准，而不是靠感觉。
- 内置 **反 AI 味检查器**：自动扫描生成的 HTML，揪出紫色渐变、默认 indigo、emoji 当图标、编造指标、占位文案等问题，并反馈给 AI 自动修正。
- 内置 **模板与设计系统**：Web 原型与移动端 App 两套起步模板，自带 token、布局骨架和自检清单，不是从零堆 CSS。

### 不止生成，更能"聊着改"

第一版不满意？直接在对话里继续提要求——"把主按钮改成青绿色"、"加一个价格对比模块"——AI 会在原项目上继续编辑，保留你已确认的内容，只改你提到的地方。

每一轮生成都会自动保存为**历史版本**，你可以随时回看任意一版，甚至一键回退到之前的版本，改坏了也不怕。

### 自带工作目录，接得上你的真实项目

每个项目可以绑定本地工作目录，AI 能直接读取你的现有代码和素材文件，生成结果也会落到你的目录里。支持**选择、粘贴、拖拽**三种方式发送附件（截图、文档、设计稿），让 AI 充分理解你的上下文。

### 本地运行，数据都在你自己电脑上

- 项目、对话、消息全部保存在本地 SQLite 数据库，**不依赖任何云端服务**。
- 调用的是你本机已安装的 AI 编程助手（Claude Code / CodeBuddy Code / Codex CLI / Grok Build / OpenCode / Qoder CLI / Trae CLI / Pi / Qwen Code / Kimi CLI / DeepSeek CLI（Codewhale） / DeepSeek Harness / MiMo Code），复用你自己的账号与订阅，**不额外收取中间费用**。
- 生成的原型就是纯静态 HTML 文件，随时可导出为 **HTML / PNG / PDF**，想发给谁就发给谁。

### 强大的模型与推理强度控制

- 支持 **Claude Code**、**CodeBuddy Code**、**Codex CLI**、**Grok Build**、**OpenCode**、**Qoder CLI**、**Trae CLI**、**Pi**、**Qwen Code**、**Kimi CLI**、**DeepSeek（Codewhale）**、**DeepSeek Harness** 与 **MiMo Code** 多渠道，自由切换。
- 模型与推理强度（从 low 到 max）按渠道自动读取本机 CLI 的最新列表，选择「默认」则沿用 CLI 自身配置。
- 支持设置**全局自定义指令**，让 AI 始终遵循你的品牌规范或写作偏好。

---

## 核心功能一览

| 功能 | 说明 |
| --- | --- |
| 普通对话 / 原型模式 | 一个开关切换：日常问答聊天，或进入原型生成流程 |
| 原型生成流程 | 先澄清需求（可跳过），再自动规划、生成、交付，一步到位 |
| 澄清问题表单 | AI 遇到关键不确定时，用结构化表单向你提问，回答后继续生成 |
| 执行过程可视化 | 思考过程、工具调用、单项耗时汇总在同一个执行壳中，完成后自动收起 |
| 三栏工作区 | 项目列表 / 对话 / 画布三栏可拖拽调宽，窄窗口自动收起侧栏 |
| 项目管理 | 新建、重命名、复制、删除；后台生成中可切换项目，互不阻塞 |
| 多设备预览 | 桌面端 1280 / 平板端 768 / 手机端 390 一键切换 |
| 演示模式 | 窗口铺满或全屏演示，Esc 退出 |
| 版本历史 | 自动记录每次生成版本，支持搜索、预览与一键回退 |
| 附件支持 | 选择、粘贴、拖入输入区，随消息发送 |
| 失败可恢复 | 出错有错误卡片可一键重试；页面重载后自动恢复进行中的回合 |
| 导出 | HTML（可直接打开）、PNG（高清图片）、PDF（打印分享） |
| 外观设置 | 蓝白 / 青绿 / 墨黑 / 天蓝四套配色 |
| 应用内更新 | 启动后静默检查新版本，设置页可手动检查并安装 |

---

## 适用人群

- **产品经理**：快速验证想法，把需求文档变成能点的页面，拿去评审。
- **设计师**：生成设计初稿和多种方案，把精力留给真正需要创意的部分。
- **独立开发者 / 创业者**：零前端基础也能做出像样的落地页、产品官网。
- **学生与爱好者**：用最直观的方式学习页面结构和设计规范。
- **团队**：把品牌规范写进全局指令，让每个人生成的原型都风格统一。

---

## 快速开始

### 环境要求

- macOS（当前主要支持平台）
- 已安装并登录 [Claude Code](https://docs.anthropic.com/en/docs/claude-code)、CodeBuddy Code、Codex CLI、Grok Build、OpenCode、Qoder CLI、Trae CLI、Pi、Qwen Code、Kimi CLI、DeepSeek（Codewhale）、DeepSeek Harness 或 MiMo Code（`claude` / `codebuddy`（短别名 `cbc`）/ `codex` / `grok` / `opencode` / `qodercli` / `traecli` / `pi` / `qwen` / `kimi` / `codewhale`（或 `deepseek`）/ `dsh` / `mimo` 在 PATH 中可用）

### 安装

前往 [GitHub Releases](https://github.com/ricoNext/mainline/releases) 下载最新的 macOS 安装包（`.dmg`），打开并拖入"应用程序"即可。

当前安装包默认未签名。若系统提示无法验证开发者，

Intel 系统：在访达中右键打开，或到「系统设置 → 隐私与安全性」中允许本次打开。

Apple Silicon 系统：在终端中运行：  

```shell
sudo xattr -dr com.apple.quarantine /Applications/Mainline.app/

```

> 也可以通过环境变量 `CLAUDE_BIN` / `CODEBUDDY_BIN` / `CODEX_BIN` / `GROK_BIN` / `OPENCODE_BIN` / `QODER_BIN` / `TRAE_CLI_BIN` / `PI_BIN` / `QWEN_BIN` / `KIMI_BIN` / `CODEWHALE_BIN`（兼容 `DEEPSEEK_BIN`）/ `DSH_BIN` / `MIMO_BIN` 指定 CLI 的可执行文件路径。

> 各 CLI 请先完成自身登录与配置：`opencode auth login`、`traecli login`、`kimi login`、`qwen` 内执行 `/auth`、`mimo auth login`，DeepSeek / Codewhale 配置 `DEEPSEEK_API_KEY` 或运行 `codewhale auth set --provider deepseek --api-key-stdin`；DeepSeek Harness 需在 `dsh` 中安装 `open-design` profile（`dsh plugin --profile open-design add @open-design/dsh-runtime`）。Pi 与 Claude Code / CodeBuddy / Codex / Grok 沿用各自登录方式。

### 从源码运行

```bash
# 安装依赖
pnpm install

# 启动开发模式（前端热更新 + 桌面窗口）
pnpm tauri dev

# 构建安装包
pnpm tauri build
```

### 三步上手

1. **选择渠道**：在设置里选择 Claude Code、CodeBuddy Code、Codex CLI、Grok Build、OpenCode、Qoder CLI、Trae CLI、Pi、Qwen Code、Kimi CLI、DeepSeek（Codewhale）、DeepSeek Harness 或 MiMo Code，挑好默认模型与推理强度。
2. **描述需求**：在输入框写下你想做的页面，打开「原型」开关，按下 Enter。
3. **预览与迭代**：右侧画布实时预览，满意就导出，不满意就继续对话调整。

---

## 常见问题（FAQ）

### Mainline 是什么？

Mainline 是一款面向产品经理、设计师和独立开发者的 **AI 设计工具 / AI 原型生成器**：在桌面端输入一句话，借助本机 Claude Code、CodeBuddy Code、Codex CLI、Grok Build、OpenCode、Qoder CLI、Trae CLI、Pi、Qwen Code、Kimi CLI、DeepSeek（Codewhale）、DeepSeek Harness 或 MiMo Code 生成高保真 HTML 原型，实时预览、继续对话修改并导出交付。

### Mainline 和直接在终端里用 Claude Code 有什么区别？

Mainline 把生成流程做成了可视化工作台：自带实时预览画布、多设备切换、全屏演示、历史版本与一键回退、设计质量检查、反 AI 味检查、附件拖拽和 HTML/PNG/PDF 导出，同时仍然复用你本机的 Claude Code / CodeBuddy Code / Codex CLI / Grok Build / OpenCode / Qoder CLI / Trae CLI / Pi / Qwen Code / Kimi CLI / DeepSeek CLI（Codewhale） / DeepSeek Harness / MiMo Code 账号与模型配置。

### 需要联网、注册账号或额外付费吗？

不需要注册 Mainline 账号，也没有云端依赖和中间费用。项目、对话和消息都存在本地 SQLite；你需要的是本机可用的 Claude Code、CodeBuddy Code、Codex CLI、Grok Build、OpenCode、Qoder CLI、Trae CLI、Pi、Qwen Code、Kimi CLI、DeepSeek（Codewhale）、DeepSeek Harness 或 MiMo Code 命令行及其账号。

### 一句话可以生成什么？

可以生成网页原型、SaaS 落地页、产品官网、移动端 App 页面、后台界面、活动页面等纯静态 HTML 原型，支持继续对话迭代、导出 HTML/PNG/PDF，也可绑定本地工作目录读取真实项目素材。

### 支持哪些平台和 AI 渠道？

当前主要支持 macOS；支持 **Claude Code**、**CodeBuddy Code**、**Codex CLI**、**Grok Build**、**OpenCode**、**Qoder CLI**、**Trae CLI**、**Pi**、**Qwen Code**、**Kimi CLI**、**DeepSeek（Codewhale）**、**DeepSeek Harness** 与 **MiMo Code** 多渠道，模型与推理强度按本机 CLI 自动读取。

### 生成的页面数据会上传吗？

不会。Mainline 是本地优先（local-first）的桌面应用，不依赖任何云端服务，生成结果是保存在本机工作目录里的纯静态 HTML。

---

## 关键词 / Keywords

> 如果你在找以下方向的工具，Mainline 可能正是你要找的：AI 原型工具、AI 原型生成器、AI 设计工具、AI 网页生成、一句话生成网页、自然语言生成界面、文本生成 HTML、AI 落地页生成器、AI UI 生成器、高保真原型、产品原型设计、交互原型、vibe coding、Claude Code 客户端、Claude Code 桌面端、CodeBuddy Code、Codex CLI、Grok Build、OpenCode、Qoder CLI、Trae CLI、Pi、Qwen Code、Kimi CLI、DeepSeek、Codewhale、DeepSeek Harness、MiMo Code、本地 AI 设计工作台、macOS AI 设计应用、Tauri 桌面应用。
>
> English keywords: AI prototyping tool, AI prototype generator, AI design workbench, prompt to HTML, text to UI, AI landing page generator, AI UI generator, local-first AI design tool, Claude Code GUI, CodeBuddy Code, Codex CLI, Grok Build, OpenCode, Qoder CLI, Trae CLI, Pi, Qwen Code, Kimi CLI, DeepSeek, Codewhale, DeepSeek Harness, MiMo Code, interactive prototype, high-fidelity mockup, vibe coding, Tauri 2 app, React 19.

---

## 技术栈

- **桌面框架**：Tauri 2（Rust）
- **前端**：React 19 + TypeScript + Vite + Tailwind CSS 4
- **内容渲染**：react-markdown + remark-gfm + Shiki 代码高亮
- **本地存储**：SQLite（rusqlite，随应用内置）
- **AI 引擎**：通过 CLI 进程调用本机 Claude Code / CodeBuddy Code / Codex CLI / Grok Build / OpenCode / Qoder CLI / Trae CLI / Pi / Qwen Code / Kimi CLI / DeepSeek CLI（Codewhale） / DeepSeek Harness / MiMo Code，事件流式回传

## 项目结构

```
src/                      前端（React + TypeScript）
├── pages/workspace/      工作区：项目栏、对话、画布、设置
├── hooks/                状态管理：对话、项目、偏好、附件、更新等
├── daemon/               与 Tauri 后端通信的 API 封装
└── components/           通用组件
src-tauri/                后端（Rust / Tauri）
├── src/daemon/           对话引擎、事件流、原型产物、版本历史、反 AI 味检查
├── src/projects.rs       项目与工作目录管理
├── src/storage.rs        SQLite 存储与迁移
└── prompts/              系统提示词、设计规范、原型模板包
docs/                     能力跟踪与差距分析文档
design/                   交互原型设计稿
scripts/                  发布脚本
```

## 更新日志

所有重要变更记录在 [changelog.md](./changelog.md)。

## 许可证

Copyright (c) 2026 Rico

本项目自本次变更起以 [GNU General Public License v3.0](./LICENSE) 发布。你可以运行、学习、修改和再发布；如果再发布原版或修改版，需要同时提供对应源码，并继续使用 GPL v3。

此前已经按 MIT 发布的版本，仍按当时的 MIT 许可证执行。第三方依赖和仓库中注明来源的 MIT 材料，继续遵循它们各自的许可证。

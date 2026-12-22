# 变更记录

返回总览：[OpenDesign 设置能力梳理与跟踪](../opendesign-settings-capability-tracker.md)

- 2026-12-22：初版创建，对比基准为 OpenDesign commit `a23b2a34d5`
  （2026-12-16）。按设置分区整理 `S-01` 至 `S-95`，共 95 项：
  - 设置框架与通用（`S-01` 至 `S-13`）：分区弹窗、模态 / 整页、全屏与侧栏折叠、
    自动保存、深链接归一、草稿保护、欢迎引导；语言、提示音、桌面通知、宠物、
    项目位置、设计评审团
  - 模型与提供商（`S-14` 至 `S-30`）：执行模式、CLI 扫描 / 安装 / 认证 / 测试、
    模型与推理强度、高级 CLI 环境变量、BYOK 协议与凭证、模型拉取、最大 tokens、
    媒体模型、API 测试、OpenDesign Cloud、DeepSeek Harness
  - 指令与记忆（`S-31` 至 `S-43`）：全局规则、记忆开关、CRUD、类型、模板、
    工作画像、索引、记忆模型、连接器导入、提取扫描、记忆钩子、原理说明
  - 媒体与连接器（`S-44` 至 `S-53`）：媒体提供商目录 / 配置 / 清除 / 刷新 /
    即将上线；Composio 密钥、连接器目录与授权、门禁
  - MCP 与集成（`S-54` 至 `S-65`）：OpenDesign MCP 能力说明、客户端预设与片段、
    复制、Cursor / Codex 一键接入、路径解析；外部 MCP 列表、模板、表单、
    OAuth、存储、转发范围
  - 设计系统与自动化（`S-66` 至 `S-81`）：设计系统导入 / 过滤 / 可见性 / 操作；
    自动化计划、目标、管理、删除、历史；Orbit 每日摘要、模板、指标与门禁
  - 隐私、Labs、关于与工作区（`S-82` 至 `S-95`）：隐私同意、遥测开关、匿名 ID、
    删除数据、政策入口；Labs 注册表；版本信息、更新、静默更新、清理缓存、
    导出诊断、重置引导；工作区设置入口
  - Mainline 现状仅有一个三字段的偏好设置弹窗（对话渠道、默认配色、默认导出格式），
    95 项均未完成，已记录在总览的现状与进度汇总中
- 2026-12-22：实现 Mainline 分区设置弹窗，入口保持在左侧底部用户名，弹窗宽 920×680：
  - 勾选 `S-01`（分区弹窗与侧栏导航）、`S-04`（自动保存与保存状态，基础形态）、
    `S-19`（CLI 模型选择，基础形态）、`S-31`（全局规则）；进度 95 项中完成 4 项
  - 部分推进但未勾选：`S-20`（新增按渠道默认推理强度，缺服务层级）、
    `S-89`（新增关于页版本与环境信息，缺渠道与架构）
  - 新增实现：通用（配色 / 导出格式卡片）、模型与提供商（默认渠道、每渠道默认
    模型与推理强度、目录重新读取）、指令与规则（`prefs.customInstructions`，
    经 `chat` 命令注入系统提示词）、关于（环境信息与恢复默认设置）
  - 设置变更即时写入 `mainline.prefs`，头部展示「更改自动保存 / 已保存」状态
- 2026-12-22：补齐 Mainline 版本更新全套流程，参考同级 octopus 项目的 Tauri updater 方案：
  - 勾选 `S-90`（更新检查与操作）；进度 95 项中完成 5 项
  - 客户端：`src/hooks/useUpdater.ts`（静默 / 手动检查、下载进度、安装重启）、
    `src/components/UpdateDialog.tsx`（更新说明与进度弹窗），工作区挂载后 4 秒
    静默检查；设置「关于」分区新增「软件更新」卡片与状态提示
  - 发布端：`scripts/release.mjs`（`pnpm release -- patch|minor|major|<version>`
    同步提升 4 处版本号、更新 changelog、提交并推送 tag）、
    `.github/workflows/release.yml`（签名预检、构建并发布 GitHub Release 与
    `latest.json`）、`build-macos.yml`（手动出包）、签名包装脚本
  - 配置：`src-tauri/tauri.conf.json` 的 `plugins.updater` 与
    `createUpdaterArtifacts`、`updater:default` / `process:allow-restart` 权限、
    Rust 插件注册、`changelog.md` 初始版本记录

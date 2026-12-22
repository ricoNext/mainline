# MCP 与集成（S-54 至 S-65）

返回总览：[OpenDesign 设置能力梳理与跟踪](../opendesign-settings-capability-tracker.md)

包含两个方向：主导航「OpenDesign MCP」（让外部编程助手接入 OpenDesign），
以及隐藏分区「外部 MCP 服务器」（`McpClientSection.tsx`，让 OpenDesign
使用第三方 MCP 工具）。

## OpenDesign 作为 MCP 服务器

- [ ] `S-54` 能力说明
  - OpenDesign：`IntegrationsSection` 说明第三方编程助手可通过 MCP
    读取 / 搜索项目文件、拉取设计文件 / 样式 / 组件 / 字体作为上下文，
    以及默认能力说明
  - Mainline 现状：无 MCP 服务端能力
  - 目标：向外部工具暴露项目与设计上下文

- [ ] `S-55` MCP 客户端预设与配置片段生成
  - OpenDesign：提供客户端选择器，预置 Claude Code、Codex、Cursor、
    Kiro CLI、VS Code、Antigravity、Zed、Windsurf；按客户端生成对应格式的
    配置片段（shell 命令 / JSON / TOML）与安装说明（含各自配置文件路径）
  - Mainline 现状：无
  - 目标：一键得到主流客户端的接入配置

- [ ] `S-56` 配置片段复制
  - OpenDesign：代码块右上角复制按钮，复制成功短暂显示「已复制」，
    2 秒后恢复；剪贴板不可用时仍可手动选择文本
  - Mainline 现状：无
  - 目标：方便复制接入命令 / 配置

- [ ] `S-57` Cursor 一键安装
  - OpenDesign：生成 `cursor://` deeplink，按钮点击后交给 Cursor 写入配置，
    并提示 Cursor 会弹出确认对话框；CLI / node 不存在时禁用
  - Mainline 现状：无
  - 目标：支持 Cursor 的一键接入

- [ ] `S-58` Codex 一键配置与取消
  - OpenDesign：Codex 客户端提供「配置到 Codex / 取消配置」按钮，
    直接写入 / 移除 `~/.codex/config.toml` 的 server 配置；
    展示处理中、成功（提示重启 Codex）与失败原因
  - Mainline 现状：无
  - 目标：支持 Codex 的一键接入与撤销

- [ ] `S-59` 安装路径解析与降级提示
  - OpenDesign：从守护进程 `/api/mcp/install-info` 获取 node 与 CLI 的
    绝对路径再生成片段；守护进程不可达、CLI 或 node 缺失时给出错误与
    构建提示
  - Mainline 现状：无
  - 目标：片段即使不在 PATH 环境下也能直接使用

## 外部 MCP 服务器

- [ ] `S-60` 外部 MCP 服务器列表管理
  - OpenDesign：`McpClientSection` 列出已配置的外部 MCP 服务器，
    支持启用 / 停用、上移 / 下移排序、删除、展开 / 收起编辑；
    空状态给出说明
  - Mainline 现状：无
  - 目标：集中管理 OpenDesign 可用的 MCP 工具服务器

- [ ] `S-61` 外部 MCP 模板选择器
  - OpenDesign：添加服务器时弹出模板选择器，按能力分类
    （图片生成、图片编辑、网页抓取、设计系统、UI 组件、数据可视化、发布、
    工具等），支持搜索过滤、自定义服务器入口与示例提示
  - Mainline 现状：无
  - 目标：通过模板快速接入常见 MCP 服务器

- [ ] `S-62` 外部 MCP 服务器配置表单
  - OpenDesign：可填写显示名、id、传输方式（stdio / http）、command、
    args、env、url、headers、OAuth 模式（none / oauth），带校验
    （id 格式、command / url 必填、URL 协议与格式）与 JSON 辅助编辑示例
  - Mainline 现状：无
  - 目标：支持手工完整配置 MCP 服务器

- [ ] `S-63` 外部 MCP OAuth 授权
  - OpenDesign：对使用 OAuth 的服务器提供连接 / 等待授权 / 在浏览器打开授权页 /
    重新认证 / 刷新 token / 断开连接；展示已连接、token 过期时间、
    不可过期或未连接状态；处理授权失败
  - Mainline 现状：无
  - 目标：完成外部 MCP 的 OAuth 授权与 token 管理

- [ ] `S-64` 外部 MCP 存储与保存
  - OpenDesign：配置存储于 `.od/mcp-config.json`；有未保存修改时显示
    「保存更改」，保存后显示已保存，保存中 / 失败有状态提示
  - Mainline 现状：无
  - 目标：将 MCP 配置持久化到项目目录并反馈保存结果

- [ ] `S-65` MCP 转发范围提示
  - OpenDesign：说明哪些 agent 会转发 MCP 工具、哪些不会（含 ACP 支持
    说明），避免用户误以为全部 agent 都可用
  - Mainline 现状：无
  - 目标：明确外部 MCP 在不同 agent 下的可用性

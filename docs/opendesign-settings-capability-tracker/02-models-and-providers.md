# 模型与提供商（S-14 至 S-30）

返回总览：[OpenDesign 设置能力梳理与跟踪](../opendesign-settings-capability-tracker.md)

对应 OpenDesign 主导航第一项「模型与提供商」（`execution` 分区），
实现集中在 `SettingsDialog.tsx` 及其辅助函数。

## 执行模式与本机 CLI

- [ ] `S-14` 执行模式切换
  - OpenDesign：顶部吸顶分段控件切换「本机 CLI」/「API 提供方」；
    后台守护进程未运行时本机 CLI 模式禁用并提示；展示已安装 CLI 数量
  - Mainline 现状：仅有「对话渠道」下拉选择 Claude / CodeBuddy，
    不存在 CLI 与 API 两种执行模式
  - 目标：支持本机 CLI 与自带 API Key（BYOK）两种执行方式切换

- [ ] `S-15` 本机 CLI 扫描与分组列表
  - OpenDesign：`agent` 目录按已安装 / 可安装分组；每张卡片显示 CLI 名称、
    可用状态、认证状态（需要认证 / 认证状态未知）；支持「重新扫描 PATH」，
    扫描中 / 成功 / 失败反馈
  - Mainline 现状：`AGENT_CHANNELS` 静态列举两个渠道，无扫描与分组
  - 目标：自动发现本机已安装的 coding agent CLI 并区分可安装项

- [ ] `S-16` 本机 CLI 安装引导
  - OpenDesign：可安装卡片提供安装命令 / 文档链接，以及「打开链接 →
    认证 → 重新扫描 → 选择代理」的步骤说明
  - Mainline 现状：无
  - 目标：对未安装 CLI 给出安装与认证指引

- [ ] `S-17` 本机 CLI 认证状态展示
  - OpenDesign：按 agent 显示是否需要认证，并在登录后更新
  - Mainline 现状：无
  - 目标：展示所选 CLI 的认证状态

- [ ] `S-18` 本机 CLI 连接测试
  - OpenDesign：向所选 CLI 发送极小测试提示词，验证可用性；返回耗时与
    响应样例；区分 CLI 缺失、启动失败、鉴权失败、限流、超时等错误；
    支持取消与重新测试
  - Mainline 现状：无设置内测试入口
  - 目标：一键测试 CLI 是否可直接运行

- [x] `S-19` CLI 模型选择
  - OpenDesign：模型下拉支持「CLI 默认设置」、CLI 实时模型列表（约 5-10 秒
    扫描后拉取）、内置回退列表与自定义模型 id；标注来源（实时列表 / 内置 / 默认）；
    提供模型说明与升级提示
  - Mainline 现状：已实现基础形态。「模型与提供商」分区保存每个渠道的默认
    模型（`prefs.agentSelections[agent].model`），下拉选项来自
    `useAgentCatalog`（实时 / 内置回退），提供「重新读取」按钮，来源以
    「实时目录 / 内置目录」提示；尚未支持自定义模型 id 与模型说明；
    对话输入区 `AgentPicker` 仍可临时覆盖
  - 目标：设置内配置默认模型，并保留每会话覆盖能力

- [ ] `S-20` 推理强度与服务层级选择
  - OpenDesign：模型下方提供推理强度选择器（及服务层级选择器），
    随所选 CLI / 模型可用项变化
  - Mainline 现状：部分实现。设置内可按渠道保存默认推理强度
    （`prefs.agentSelections[agent].effort`，选项来自 `AgentCatalog.efforts`），
    对话输入区仍可临时覆盖；尚无服务层级选择器
  - 目标：设置内保存默认推理强度与服务层级

- [ ] `S-21` 高级 CLI 环境变量覆盖
  - OpenDesign：折叠的「高级：代理与自定义路径」表单，覆盖所选 CLI 的
    底层环境变量：Claude Code 配置目录、Claude proxy base URL、Claude CLI
    API key、Codex home、Codex 可执行文件路径、Codex base URL、Codex API key；
    密钥仅本地保存并只传给所选 CLI
  - Mainline 现状：无
  - 目标：支持为 CLI 配置代理、API Key 与自定义路径

## API 提供方（BYOK）

- [ ] `S-22` API 协议与提供商预设
  - OpenDesign：按协议 / 网关分组展示协议 chip（Anthropic、OpenAI、
    Azure、Ollama 等）与提供商预设，支持「自定义提供方」；切换协议时
    保留各协议独立配置草稿
  - Mainline 现状：无 BYOK 能力
  - 目标：提供常见 API 协议与提供商预设，并允许自定义

- [ ] `S-23` BYOK 凭证配置
  - OpenDesign：API Key 输入（支持显示 / 隐藏、自动清理多余空白、获取 key 链接）、
    Base URL 自定义与默认值提示、API Key 本地保存说明
  - Mainline 现状：无
  - 目标：安全保存并校验 API Key 与 Base URL

- [ ] `S-24` Azure 与 Ollama 专用配置
  - OpenDesign：Azure 使用部署名称、endpoint URL、API 版本，并提示无法自动
    拉取部署；Ollama Cloud 提示暂不支持自动发现模型
  - Mainline 现状：无
  - 目标：为特殊协议提供专用字段与说明

- [ ] `S-25` 模型自动发现
  - OpenDesign：支持「拉取模型」从当前提供方获取可用模型，展示账号模型 /
    建议模型来源标签；失败、无兼容模型、协议不支持时给出明确提示
  - Mainline 现状：无
  - 目标：配置凭证后自动获取模型列表

- [ ] `S-26` 最大 tokens
  - OpenDesign：可选数值输入，留空使用模型默认值
  - Mainline 现状：无
  - 目标：可限制单次响应最大长度

- [ ] `S-27` BYOK 媒体模型选择
  - OpenDesign：在 BYOK 配置中选择图片生成模型、视频生成模型（含图生视频
    说明）、语音生成模型与音色
  - Mainline 现状：无
  - 目标：BYOK 模式下同时配置媒体生成默认模型

- [ ] `S-28` API 连接测试与错误分类
  - OpenDesign：与 CLI 共用测试入口，测试 API 连通性并展示耗时与响应样例；
    区分鉴权失败、403、模型不存在、模型 id 无效、Base URL 无效、限流、
    上游状态码、超时、缺字段等
  - Mainline 现状：无
  - 目标：保存前可验证 API 配置，并给出可操作的错误提示

## 云端与生态

- [ ] `S-29` OpenDesign Cloud 账号与钱包
  - OpenDesign：`amr` 卡片支持登录 / 退出（浏览器授权、重开登录页、取消）、
    展示邮箱与套餐、钱包余额及更新时间、刷新余额、升级入口、限时活动提示
  - Mainline 现状：无账号体系
  - 目标：如接入云端服务，提供账号授权、余额与套餐展示

- [ ] `S-30` DeepSeek Harness 连接设置
  - OpenDesign：选择 dsh agent 时弹出确认，通过本机 dsh CLI 安装连接组件
    （仅安装 OpenDesign profile 组件），展示安装中 / 失败 / 必需状态
  - Mainline 现状：无
  - 目标：对需要额外连接组件的 agent 提供安装确认流程

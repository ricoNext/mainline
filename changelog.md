# 更新日志

所有重要变更都会记录在这里。

## [0.0.20] - 2026-12-30

### 变更
- feat(workspace): 新增工作空间客户端能力并重构项目侧栏导航 (d2feaef)

## [0.0.19] - 2026-12-29

### 变更
- chore(skills): 新增提交代码并规避禁用词的 skill (3d0bd85)
- feat(share): 新增公开分享链接功能 (c07cfa9)

## [0.0.18] - 2026-12-29

### 变更
- feat(auth): 优化侧边栏登录入口与账号展示 (9442d5c)
- feat(startup): 新增首次启动欢迎页与本地 AI 引导 (eab7944)
- feat(auth): 新增云账号设备授权登录与账号设置页 (834f218)

## [0.0.17] - 2026-12-28

### 变更
- feat(prompts): 对齐用户级全局规则注入与截断逻辑 (c803040)

## [0.0.16] - 2026-12-28

### 变更
- feat(composer): 重构模型选择器为供应商侧栏与模型列表布局 (cbb9ab3)
- feat(web-clone): 接入网站复刻能力与浏览器会话代理 (7a6dd26)

## [0.0.15] - 2026-12-25

### 变更
- feat(preferences): 新增系统偏好完成提示音配置 (9aa1a4a)

## [0.0.14] - 2026-12-25

### 变更
- feat(agent): 本机探测可用 CLI 并区分已安装与可安装渠道 (3433bb3)
- fix(canvas): 修复入口 HTML 生成后未自动打开 (e7fdfac)

## [0.0.13] - 2026-12-25

### 变更
- docs(readme): 补充 macOS 未签名安装包打开说明 (4d5dde0)
- feat(agent): 接入 Trae CLI、Pi、Qwen、Kimi、DeepSeek、DeepSeek Harness 与 MiMo Code (1eb19b3)

## [0.0.12] - 2026-12-25

### 变更
- feat(agent): 接入 OpenCode CLI (e999795)

## [0.0.11] - 2026-12-25

### 变更
- feat(agent): 接入 Codex 与 Grok Build 并支持模型搜索 (f46a212)
- fix(workspace): 仅在原型模式下展示右侧画布工作区 (afcada9)

## [0.0.10] - 2026-12-25

### 变更
- ci: use macos-15 for release builds (e6b6b79)

## [0.0.9] - 2026-12-24

### 变更
- fix(daemon): 修复安装包启动后找不到 agent CLI 的问题 (9044f49)

## [0.0.8] - 2026-12-24

### 变更
- feat: 新增原型手动编辑与运行日志查看，许可证切换为 GPL-3.0 (9cad2e7)

## [0.0.7] - 2026-12-24

### 变更
- feat(comments): 完善原型评论并新增标记批注能力 (7ddcfb5)
- feat(comments): 新增原型预览评论批注功能 (5bace8a)
- chore: 忽略 docs 与 design 目录并移除其版本跟踪 (823e039)

## [0.0.6] - 2026-12-23

### 变更
- refactor: 清理未使用函数以消除编译告警 (b7101c5)
- docs: 补充中英文项目描述与搜索关键词 (68a650e)
- feat(updater): 更新说明支持渲染图片 (ea4a561)
- feat(canvas): 新增预览缩放与截图发送到对话 (f8b62df)
- feat(updater): 运行期间定时与聚焦时静默检查更新 (4e36deb)
- docs(changelog): 脱敏 v0.0.5 变更说明中的对标产品名称 (68c155e)

## [0.0.5] - 2026-12-23

### 变更
- docs(changelog): 脱敏更新日志中的对标产品名称 (6c796b1)
- feat(prototype): 完善聊天与原型能力并移除网站复刻 (8d185fc)

## [0.0.4] - 2026-12-22

### 变更
- fix(ui): 修复弹窗主按钮不可见并完善聊天执行记录展示 (2b42783)

## [0.0.3] - 2026-12-22

### 变更
- feat(prototype): 支持多文件工作区与项目目录能力 (94cc403)
- docs(readme): 重写项目介绍文档 (80fd3bf)
- feat(workspace): 顶部栏新增 GitHub star 入口 (e27ce66)

## [0.0.2] - 2026-12-22

### 变更
- chore(ci): 升级 Action 版本并替换退役的 macos-14 runner (e2b1850)
- feat(prototype): 实现原型历史版本与回退 (23a5972)
- feat(canvas): 新增原型演示视图 (b2a3aec)

## [0.0.1] - 2026-12-22

### 变更
- fix(release): 兼容 pnpm 传入的前导 -- 参数 (fe66bfd)
- feat(updater): 接入应用内版本更新与发布流程 (a9ab27b)
- feat(settings): 实现分区设置弹窗与全局自定义指令 (06f0fa1)
- feat(workspace): 完善原型检查与工作区交互 (694aaaf)
- feat(prototype): 完善原型流程并新增澄清问题表单 (acd64d0)
- feat(workspace): 新建项目改为首次发送时才创建，草稿与附件保留 (2b3bd4e)
- style(workspace): 项目侧栏时间移到名称下方并隐藏风格说明 (2ece07b)
- feat(chat): 完善原型模式的选择与交互 (d506146)
- feat(workspace): 新增项目重命名、复制与删除，并支持普通对话/原型发送模式 (274d1b0)
- docs(chat): 按模块拆分对标文档并记录附件后续差距 (4616b11)
- fix(chat): 修复用户消息气泡因宽度计算异常换行 (90e9e9d)
- fix(chat): 修正拖入附件的坐标换算，仅输入区接收拖放 (94a13b4)
- feat(chat): 支持附件选择、粘贴与随消息发送 (df3558a)
- refactor(chat): 移除输入框中的快捷键提示文字 (59c3538)
- feat(workspace): 支持拖动分隔线调整三栏宽度 (4529b2d)
- feat(chat): 支持项目级本地工作目录，并完善停止后的执行壳状态 (6f1da46)
- feat(chat): 增加错误卡片与重试，页面重载后恢复进行中的回合 (a7b74ed)
- feat: 工具与思考行显示单项耗时，历史消息还原耗时 (9c88fbc)
- feat: 增加对话 UI 协议，每轮过程收进同一个执行壳 (8eba7fb)
- feat: 发送后立即显示执行壳并从发送时刻计时 (0d35390)

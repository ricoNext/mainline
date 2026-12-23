# 工作区（P1 补充）

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

## P1 补充：工作区

- [x] `C-32` 项目级本地工作目录（`linkedDirs`）
  - OpenDesign：`apps/daemon/src/linked-dirs.ts`（路径校验），`server.ts` 中的
    `linkedDirsHint`，`runtimes/defs/claude.ts` 与 `codebuddy.ts` 的 `--add-dir`，
    `apps/web/src/components/WorkingDirPicker.tsx`，`metadata.linkedDirs`
  - Mainline 现状（已完成）：目录保存在项目上（`projects.linked_dirs_json`，
    迁移 005），同一项目的所有对话共享。后端 `linked_dirs.rs` 按 OpenDesign 的规则校验：
    绝对路径、存在、是目录、拦截文件系统根目录与 `/etc`、`/proc` 等系统目录，
    保存真实路径并去重；保存时校验失败则整组拒绝。每轮发送前重新校验，失效的目录
    整组忽略并记录日志。目录经 `--add-dir` 挂载（claude 与 codebuddy 共用），
    目录说明放在本轮指令段中，位于用户请求之前，不进入稳定的 system prompt。
    “最近使用”跨项目保存，最多 5 条，新增目录时刷新。前端选择器位于欢迎区底部与
    输入区，支持选择文件夹、最近使用与移除。
  - 与 OpenDesign 的差异：
    - 软只读只是提示词约定。权限模式为 `bypassPermissions`，实测 CodeBuddy 即使不带
      `--add-dir` 也能读到目录外的文件，因此 `--add-dir` 在此模式下主要是目录感知，
      并不构成访问限制。
    - 续传不因目录变化重开会话（会话只按模型与 cwd 判断），已用 CodeBuddy 验证
      `--resume` 时增加目录可以正常接上上下文；Claude 端尚未完成真实 CLI 验证。
  - 注意：OpenDesign 的目录说明会写入提示词遥测（`linkedDirsHint`），Mainline 暂不记录。
  - 目标：让 agent 可以参考用户指定的本地代码或资料目录，而不导入、不复制文件

- [x] `C-49` 项目引用与本地代码上下文（对齐 OpenDesign `linkedDirContexts`）
  - OpenDesign：`apps/daemon/src/linked-dirs.ts`、`apps/web/src/components/WorkingDirPicker.tsx`、
    `ProjectReferenceModal.tsx`、每轮 `Active workspace context` 注入
  - Mainline 现状（已完成）：项目保存 `linkedDirContexts`（`kind: project | local-code`、
    canonical `dir`、`label`、`sourceProjectId`；`linkedDirs` 保留为 `--add-dir` 路径列表；
    迁移 009 与旧库幂等修复）。非法路径整组拒绝，旧数据按 `local-code` 兜底；引用项目时
    可解析其真实工作目录（托管项目按需物化，隐藏失效目录，排除当前项目）。前端提供
    「引用其它项目」弹窗（搜索、多选、「引用项目」）、「关联本地代码」目录选择与最多 5 条
    最近使用；工作目录控件按来源展示并可逐项移除，欢迎区与对话区共用，草稿在首次发送时保存。
    每轮在用户消息前注入 `## Active workspace context`（列出 kind/label/canonical path 与
    只读参考代码说明），规划轮与生产轮均生效，不进入稳定的 system prompt。
- [x] `C-50` 设计系统项目、证据链、包审计与提示词绑定（对齐 OpenDesign DesignSystemFlow）
  - OpenDesign：`DesignSystemFlow.tsx`、`local-design-context`、`design-systems/`、
    `docs/skills-protocol.md` 的注入顺序
  - Mainline 现状（已完成）：新增 `design_systems` 表（迁移 009/010，含 GitHub 来源）、
    `design_systems.rs` 后端命令。创建前先做本地代码有界证据采集（默认 64、上限 120 个文件；
    跳过 `node_modules/.git/dist/build/coverage/lockfile`、测试与二进制噪音；文本上限
    120,000 bytes、资产 1,500,000 bytes；符号链接越界或读取失败立即停止并说明），
    写 `context/local-code/<name>.md` 与 `context/local-code/<name>/files/...` 快照，物化
    代表性资产/字体/组件源码到 `assets/`、`build/`、`fonts/`、`source_examples/`，并生成
    `context/source-context.md`（来源链接、GitHub、Figma、素材、本地证据 runbook 与审阅约定）。
    创建提示词移植证据优先、完整包（DESIGN.md / README.md / SKILL.md / colors_and_type.css /
    `preview/*.html` 至少 6 张分类卡 / `ui_kits/app/` 模块组件 / `source_examples/` / `context/`）
    与完成后必须通过审计的 gate；`audit_design_system` 检查必需文件、最小篇幅、preview 清单、
    ui_kits 模块引用、证据快照、资产/字体保留与绑定、规则/清单同步及旧 scaffold 引用。
    项目可经「绑定设计系统…」写入 `metadata.designSystemId`（不自动继承给关联项目），
    每轮按固定顺序注入 USAGE.md → 完整 DESIGN.md → import mode（normalized/hybrid/verbatim）
    → tokens.css 原文（`:root` 原样粘贴、不得自行发明 token、`:root` 外不写 raw hex）→
    组件清单/fixture → 富文件按需索引 → Craft；`web-clone` 跳过设计系统与通用 Craft。

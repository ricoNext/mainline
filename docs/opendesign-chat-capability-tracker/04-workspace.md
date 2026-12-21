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

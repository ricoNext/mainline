# OpenDesign 对话能力对标与跟踪

本文档记录 OpenDesign 对话能力与 Mainline 当前对话栏之间的差距，
用于跟踪后续的补齐进度。每项能力都有唯一编号（如 `C-01`），
完成后将复选框由 `[ ]` 改为 `[x]`。

## 基本信息

- 参照项目：`/Users/ricolee/Desktop/rico/open-design`
- 参照版本：commit `a23b2a34d5`（2026-12-16）
- 参照路径说明：文中 OpenDesign 的相对路径，`apps/daemon/` 与 `apps/web/src/`
  前缀省略，以参照项目根目录为准
- 对比对象：Mainline 对话栏
  - 前端：`src/pages/workspace/chat/`、`src/hooks/useChat.ts`
  - 后端：`src-tauri/src/daemon/`
- 对比日期：2026-12-17

## 当前总览

Mainline 已具备单 agent 会话续接、跨 agent 历史补全，以及项目、对话和消息的
本地 SQLite 持久化，应用重启后可恢复。每轮仍会启动一个 CLI 进程（续接时带
`--resume`），生成中可以停止运行，并已具备工具调用展示、Markdown 与代码高亮、
思考过程展示，并已把过程合并进执行壳（进行中 / 用时、完成后收起），支持跟随
滚动与“回到最新”，并通过完成标记协议把过程旁白收进同一个执行壳。已具备错误卡片与重试
（见 `C-08`），页面重载后可以重新接上进行中的回合（见 `C-09`）；已具备 `@` 项目文件引用、
消息选区引用、生成中排队发送与运行中追加指令（见 `C-11`、`C-12`、`C-13`），尚未具备多对话管理。
停止后的执行壳显示“已停止”并定格秒数（见 `C-29`）。附件已具备选择、粘贴、拖入输入区与
随消息发送的基础能力（见 `C-10`），文件夹拖入拒绝、异步剪贴板兜底、图片预览、翻页箭头、
文件名截断与加号菜单已补齐（见 `C-33` 至 `C-36`、`C-39`、`C-41`）。右侧文件工作区已打通文件查看器、
已发送文件卡点击打开、当前打开文件自动附带上下文与文件树添加上下文，并支持上传到当前子目录
（见 `C-37`、`C-40`、`C-43`）。项目引用/本地代码上下文与设计系统证据链、包审计、提示词绑定已补齐（见 `C-49`、`C-50`）。发送失败已改为保留用户气泡并常驻「重试」（见 `C-45`），
移除未发送附件会清理磁盘副本（见 `C-46`），助手完成行已支持赞/踩与原因反馈（见 `C-19` 反馈部分；
复制整轮与导出日志仍未实现）。与 OpenDesign 的剩余差距见 `C-42`、`C-44`、`C-47`、`C-48`。
消息区已切换为无头像全宽流：按回合显示角色行、用户消息右对齐深色气泡与 6 行折叠、
最新一轮完成行，并接入流式逐字显现（见 `C-31`、`C-38`）。OpenDesign 已经是完整的
会话系统，包括运行生命周期管理、多 agent 接入以及丰富的消息渲染。

## 已具备的能力

- [x] 流式文本增量显示（`text_delta`）
- [x] 模型与推理强度选择（`AgentPicker` + `agent_catalog`）
- [x] 生成中互斥，避免重复发送（`busy` 状态）
- [x] `Enter` 发送，`Shift+Enter` 换行（`⌘/Ctrl+Enter` 同样发送）
- [x] 欢迎区与对话区切换
- [x] 跟随滚动与“回到最新”（见 `C-23`）
- [x] 执行过程汇总：进行中 / 用时，完成后收起（见 `C-24`、`C-25`）
- [x] 每轮一个执行壳与结论分界（完成标记协议，见 `C-26`、`C-27`）
- [x] 运行失败的错误卡片与重试（见 `C-08`）
- [x] 页面重载后重新接上进行中的回合并回放已错过的事件（见 `C-09`）
- [x] 项目级本地工作目录，经 `--add-dir` 交给 agent 读取（见 `C-32`）
- [x] 引用项目 / 本地代码的上下文说明与只读参考注入（见 `C-49`）
- [x] 设计系统创建、证据链、包审计与项目绑定注入（见 `C-50`）

## 模块文件

以下条目按模块拆分，编号保持不变（如 `C-10`），各文件之间的引用依然有效。

- [会话基础（P0）](opendesign-chat-capability-tracker/01-session-basics.md)
- [执行过程与滚动体验（P0 补充）](opendesign-chat-capability-tracker/02-execution-and-scroll.md)
- [输入体验与附件（P1，含附件后续 C-33 至 C-48）](opendesign-chat-capability-tracker/03-input-and-attachments.md)
- [工作区（P1 补充）](opendesign-chat-capability-tracker/04-workspace.md)
- [会话管理与协作（P2）](opendesign-chat-capability-tracker/05-session-management-and-collab.md)
- [展示细节（P2 补充）](opendesign-chat-capability-tracker/06-presentation-details.md)
- [变更记录](opendesign-chat-capability-tracker/changelog.md)

## 进度汇总

| 优先级 | 总数 | 已完成 |
| --- | --- | --- |
| P0 | 9 | 9 |
| P0 补充 | 8 | 8 |
| P1 | 6 | 4 |
| P1 补充 | 3 | 3 |
| P1 补充（附件后续） | 16 | 12 |
| P2 | 7 | 0 |
| P2 补充 | 1 | 1 |

## 维护说明

- 每完成一项，将对应复选框改为 `[x]`，并同步更新上方的进度汇总。
- OpenDesign 更新后，重新核对参照路径与实现，
  并在 [变更记录](opendesign-chat-capability-tracker/changelog.md) 中注明新的 commit。

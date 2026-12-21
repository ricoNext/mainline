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
（见 `C-08`），页面重载后可以重新接上进行中的回合（见 `C-09`）；尚未具备多对话管理、
附件与排队发送。停止后的执行壳显示“已停止”并定格秒数（见 `C-29`）。
OpenDesign 已经是完整的会话系统，包括运行生命周期管理、多 agent 接入以及
丰富的消息渲染。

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

## P0：会话基础

- [x] `C-01` 多轮会话续接
  - OpenDesign：`apps/daemon/src/agent-session-resume.ts`，`agent_sessions` 表
  - Mainline 现状（已完成）：`claude.rs`、`codebuddy.rs` 使用 `--session-id`
    新建会话、`--resume` 续接；会话按（对话，agent）存于 `agent_sessions`；
    模型或工作目录变化时开新会话；续接失败且无输出时自动重试一次。
    单 agent 续接已由用户实测通过。
  - 切换 agent 的历史补全（已完成，待真实 CLI 验证）：`messages` 表保存每条消息，
    `agent_sessions.last_seq` 记录各 agent 已同步到的序号，发送时补上它缺失的
    全部消息（`daemon/history.rs`）。与 OpenDesign 的差异：OpenDesign 切换时只发送
    最后一次其他 agent 回复之后的内容，Mainline 补全该 agent 缺失的全部消息。
  - 目标：持久化 CLI 的 session_id，下一轮用 `--resume` 续接上下文

- [x] `C-02` 对话与消息持久化
  - OpenDesign：`db.ts` 中的 `conversations`、`messages` 表；
    `routes/project/conversations.ts`
  - Mainline 现状（已完成）：项目（`projects`）、对话（`conversations`）、消息
    （`messages`）均保存在本地 `app.sqlite` 中（迁移 001–003）。启动时读取项目
    列表，切换项目时读取该项目的消息。`INITIAL_CHATS`、`INITIAL_PROJECTS` 假数据
    已删除。
  - 剩余差异：每个项目只有一条对话，多对话管理归 `C-16`；消息只保存纯文本，
    工具调用与产物未保存。
  - 目标：对话与消息落库，应用重启后可恢复

- [x] `C-03` 停止运行
  - OpenDesign：`POST /api/runs/:id/cancel`（`routes/runs.ts`），
    `useConversationChat` 中的 `onStop`
  - Mainline 现状（已完成）：生成中输入区的发送按钮换成"停止"；后端 `stop_chat`
    取消该项目正在运行的 agent，终止整个 CLI 进程组，已生成的部分内容保留并
    标注"（已停止生成）"，结束状态为 `cancelled`（`daemon/claude.rs`、
    `daemon/sessions.rs`）。
  - 与 OpenDesign 的差异：部分内容会写入历史并推进游标，但 CLI 原生会话中不一定
    包含这段被打断的回复。
  - 目标：可中断正在运行的 CLI 进程，并给出已生成内容的结束状态

- [x] `C-04` 按项目隔离工作目录
  - OpenDesign：每个项目、会话各自独立的工作区
  - Mainline 现状（已完成）：工作目录为 `app_data_dir/workspaces/<项目 ID>`，
    项目 ID 经过字符校验，防止路径穿越（`daemon/mod.rs`）。目前是项目级隔离，
    会话级隔离随 `C-16` 一起完成。
  - 目标：每个项目使用独立目录，避免文件互相覆盖

- [x] `C-05` 工具调用展示
  - OpenDesign：`components/chat/primitives/ToolRow.tsx`，
    `TerminalOutput.tsx`；入库方式为 `messages.events_json`（有序事件列表）
  - Mainline 现状（已完成）：消息流中展示工具行，包含工具名、输入摘要
    （`toolSummary.ts`）和执行状态（运行中 / 完成 / 失败），工具行与文字气泡
    按时间顺序交错显示；点击工具行可展开完整输入与输出（输出最多保留 20000
    字符），输出以深色终端样式展示，限高滚动，用户停在底部时自动贴底。助手消息
    含工具调用时，按事件顺序写入 `messages.events_json`（迁移 004），重启后
    还原工具行；纯文字回复不写入该列。
  - 目标：在消息流中展示工具名、输入摘要与执行结果

- [x] `C-06` Markdown 与代码高亮
  - OpenDesign：`runtime/markdown`（手写渲染器，不依赖解析库），代码高亮使用 shiki
  - Mainline 现状（已完成）：助手消息使用 `react-markdown` + `remark-gfm` 渲染
    （`chat/Markdown.tsx`），默认不渲染原始 HTML；代码块用 shiki 高亮
    （`chat/highlight.ts`，深色主题，按需加载，使用 `shiki/bundle/full`）。
    用户消息保持纯文本。与 OpenDesign 的差异：解析使用第三方库而非手写渲染器；
    图片不加载远程资源，只显示替代文字。
  - 目标：渲染 Markdown 与代码块，并支持代码高亮

- [x] `C-07` 思考过程展示
  - OpenDesign：`Foldable.tsx`，`ThinkingMarkdown.tsx`
  - Mainline 现状（已完成）：`thinking_delta` 作为独立的思考块插入消息流，
    默认收起，点击展开，内容限高滚动；思考片段按顺序写入 `messages.events_json`，
    重启后还原。思考内容与正文一样按 Markdown 渲染。空的思考增量（claude 的保活帧）
    不生成思考块。收到思考事件（含空增量）即显示"思考中"，状态由事件驱动，
    与 OpenDesign 的思考中状态一致。与 OpenDesign 的差异：
    OpenDesign 会合并多段思考并做节流渲染，本项目暂未实现。"思考中"状态现已
    移入执行壳（见 `C-25`），不再单独显示在消息列表底部。
  - 目标：可折叠展示思考过程，默认收起

- [x] `C-08` 错误卡片与重试
  - OpenDesign：`RunErrorCard.tsx`，`retried-error-surface.ts`
  - Mainline 现状（已完成）：运行失败时，daemon 把失败前的过程与 `error` 事件
    一起记为一条失败的助手消息（`events_json` 中的 `error` 事件），前端显示独立的
    错误卡片（`运行失败` 与错误信息）。只有最后一条错误卡片显示「重试」按钮，
    重试沿用库里已有的那条用户消息，不会重复出现；失败记录不回放给 agent；
    重试开始时错误卡片成为本轮起点，执行壳从此刻计时。CLI 启动前即被拒绝的请求
    显示不可重试的错误卡片。
  - 注意：停止生成不产生错误卡片，停止状态见 `C-29`

- [x] `C-09` 断线重连
  - OpenDesign：`components/chat/Reconnect.tsx`，`reconnect-state.ts`，
    `/api/runs/:id/events` 支持回放
  - Mainline 现状（已完成）：Mainline 没有网络层，事件走 Tauri `Channel`。页面重载
    或重新挂载后，旧的订阅失效，但回合仍在后端跑完并写库。后端
    （`daemon/live.rs`）为进行中的回合缓存已发出的事件，并保存最新的接收端；
    `open_chat` 在同一把锁里返回数据库消息与已发出的事件，并接管接收端。前端按顺序
    回放这些事件，之后的事件实时处理直到 `end`，界面恢复为运行中，结束后与实时一致。
    打开请求返回前到达的事件先排队，不会丢失。
  - 与 OpenDesign 的差异：没有重连次数与「正在恢复网络连接」的状态行。Tauri
    进程内不存在网络断线的中间态，恢复是即时完成的，因此不显示重连条。
  - 注意：重连后的回合停止时，壳头显示“已停止”（见 `C-29`）

## P0 补充：执行过程与滚动体验

- [x] `C-23` 跟随滚动与“回到最新”
  - OpenDesign：`runtime/chat/stick-to-bottom.ts`，
    `runtime/chat/jump-to-latest.ts`
  - Mainline 现状（已完成）：只有用户停在底部时才跟随新输出，向上翻看时不抢
    滚动条；滚离底部后显示“回到最新”按钮，点击后平滑滚到底部
    （`chat/followScroll.ts`、`chat/MessageList.tsx`）。提交 `3c15927`。
  - 目标：滚动意图只由用户动作改变，不随内容高度变化而切换

- [x] `C-24` 执行过程汇总（进行中 / 用时，完成后收起）
  - OpenDesign：`components/chat/ExecutionShell.tsx`
  - Mainline 现状（已完成）：连续的工具行与思考块收进同一个执行壳，头部显示
    “进行中 + 秒数”或“用时”，结论文字出现后自动收起；用户手动展开或收起后，
    不再自动改变（`chat/MessageList.tsx` 的 `ExecutionShell`）。提交 `f2482a7`。
  - 与 OpenDesign 的差异：见 `C-26`、`C-27`、`C-29`。
  - 目标：让一轮的过程有统一的摘要，完成后不占据消息流

- [x] `C-25` 发送后立即显示执行壳
  - OpenDesign：`components/AssistantMessage.tsx`，
    `runtime/chat/build-turn-blocks.ts`
  - Mainline 现状（已完成）：用户消息记录发送时刻，壳计时从发送时刻开始；
    CLI 尚未发出工具或非空思考时，壳内显示“思考中”一格；纯文字回复完成后
    显示“用时”（`hooks/useChat.ts`、`chat/MessageList.tsx`）。提交 `0d35390`。
  - 目标：CLI 不发送过程事件（例如 CodeBuddy 的空思考帧）时，也能看到进度

- [x] `C-26` 每轮一个执行壳
  - OpenDesign：`components/chat/ExecutionShell.tsx` 的设计决策 D43：
    结论之前的文字与卡片都经过执行壳；完成标记 `<od-done key="…"/>` 由
    `packages/contracts/src/prompts/chat-turn-host-protocol.ts` 的提示词约定，
    每轮注入
  - Mainline 现状（已完成）：`src-tauri/src/daemon/chat_protocol.rs` 通过
    `--append-system-prompt` 注入稳定的协议提示词，每轮在用户消息末尾附上本轮
    的标记（16 位随机 key）；daemon 的 `DoneScanner` 流式剥掉正文中的标记，并以
    `done` 事件分界。标记之前的文字（含工具之间的旁白）收入同一个执行壳
    （`narration` 标记），标记之后才是结论气泡。模型没有输出标记时，以最后一个
    过程消息之后的文字作为结论（兜底）。历史消息按同样规则还原。
  - 注意：标记依赖模型遵守提示词，属于软约束；未遵守时退化为兜底规则，仍能
    把结论放在壳外，但结论在本轮结束前会暂时显示在壳内。

- [x] `C-27` 以结论出现为收起时机
  - OpenDesign：`components/AssistantMessage.tsx` 的 `concluded`（done 标记）
  - Mainline 现状（已完成）：壳在结论（`done` 之后的文字，或兜底的尾部文字）
    出现时收起；过程旁白不会收起壳。依赖 `C-26`，提交待定。

- [x] `C-28` 工具行与思考行的单项耗时
  - OpenDesign：`components/chat/ExecutionShell.tsx` 的 `ThoughtsRow`、`ToolRow`
  - Mainline 现状（已完成）：工具行显示「开始到结果到达」的耗时，思考块显示
    「第一段思考到最后一次活动（含保活帧）」的耗时；进行中的一项算到现在
    （`chat/MessageList.tsx` 的 `itemElapsed`）。
  - 注意：思考块的结束时刻是最后一次活动，而不是思考真正结束的时刻，属于近似值

- [x] `C-29` 停止后的壳状态
  - OpenDesign：`components/chat/ExecutionShell.tsx` 的 `stopped` 分支，
    头部显示“已停止”
  - Mainline 现状（已完成）：停止且已有输出时，后端在 `events_json` 中记录
    `stopped` 事件（`daemon/events.rs`、`daemon/mod.rs`），重新打开后仍然保留。
    回合起点标记为已停止：壳头显示“已停止”，秒数定格在停止时刻，不再显示“进行中”。
    仍在运行的工具标记为“已停止”（中性灰，不是失败）。正文末尾原来追加的
    “（已停止生成）”移除，停止状态统一由壳头表达。没有任何输出的停止不记录，与
    之前的行为一致。
  - 注意：历史中没有结果的工具只在记录了停止时标为“已停止”，其他情况保持“完成”
    的原有行为；实时运行中失败时未结束的工具仍会保持“运行中”，属于单独的问题

- [x] `C-30` 历史消息保存耗时
  - OpenDesign：消息的起止时刻随消息入库，重启后仍可显示耗时
  - Mainline 现状（已完成）：`events_json` 的工具与思考事件带可选的时间戳
    （`daemon/events.rs`），旧数据没有时间戳时不显示秒数；每轮的起止时刻取自
    消息表已有的 `created_at`（用户消息为发送时刻，助手消息为结束时刻），
    不需要数据库迁移。
  - 注意：历史执行壳的结束时刻是本轮结束时刻，与实时的近似一致

## P1：输入体验与扩展性

- [x] `C-10` 附件
  - OpenDesign：`ChatAttachment`，`runtime/chat/attachment.ts`，
    `ComposerPlusMenu.tsx`，`server.ts` 中的 `uniqueUploadFileName` 与 `handleProjectUpload`，
    `chat-prompt-inputs.ts` 中的 `formatProjectAttachmentHint`
  - Mainline 现状（已完成）：附件复制到项目工作目录根下（与 OpenDesign 一致），同名时在扩展名
    前追加 `-N`；类型由扩展名与 MIME 判断；单个文件上限 200MB。欢迎区与输入区的「+」按钮
    选择文件，支持拖入窗口与粘贴图片（粘贴的图片没有磁盘路径，按字节保存）。上传最多 4 个并发，
    失败项显示「重试」，可移除。发送时只带已就绪的附件，并按添加顺序（`order`）以相对路径写入
    本轮指令段（位于用户请求之后），附带“第一个附件”等指代的映射说明。发送后的用户消息上方
    显示附件卡片；附件存入 `messages.attachments_json`（迁移 006），历史回放时同样提示 agent。
  - 与 OpenDesign 的差异：
    - 每个请求只上传一个文件（OpenDesign 每次最多 12 个）；上传字节时文件名必须是 ASCII
      （请求头的限制）。
    - 发送时失败的附件不会被带走，仍留在输入区，便于重试或移除。
    - 目前只有 Rust 单元测试与无头 Chrome 的界面验证；尚未用真实 agent 实测读取附件。
  - 验证：`cargo test --lib` 82 项通过（新增附件与历史的测试），`tsc --noEmit` 通过，无头 Chrome
    验证选择文件、上传失败与重试、粘贴图片、托盘计数、发送参数（仅成功项）、仅附件发送、
    发送后的附件卡片与历史显示
  - 目标：支持选择文件、图片并随消息发送

- [ ] `C-11` `@` 引用与选区引用
  - OpenDesign：`composer/MentionNode.ts`，`quote-selection.ts`，`QuoteBar.tsx`
  - Mainline 现状：无
  - 目标：可引用项目文件或消息中的选中文本

- [ ] `C-12` 排队发送
  - OpenDesign：`QueuedSendStack.tsx`
  - Mainline 现状：无，生成中无法输入下一条
  - 目标：生成中可继续输入，消息按顺序排队发送

- [ ] `C-13` 运行中追加指令（steer）
  - OpenDesign：`POST /api/runs/:id/steer`（`routes/runs.ts`）
  - Mainline 现状：无
  - 目标：生成过程中可向 agent 补充指令，无需等待本轮结束

- [ ] `C-14` 多 agent 运行时
  - OpenDesign：`runtimes/defs/` 下约 25 个 CLI 定义，例如 Claude、Codex、
    Copilot、Cursor Agent、OpenCode、Kimi 等
  - Mainline 现状：仅 `claude` 与 `codebuddy` 两个渠道
  - 目标：抽象 agent 适配层，便于接入更多 CLI

- [ ] `C-15` 多协议接入
  - OpenDesign：`agent-protocol/` 下有 `acp`、`codex-app-server`、
    `pi-rpc`、`dsh-profile` 等协议实现
  - Mainline 现状：仅使用 Claude Code 的 stream-json 协议
  - 目标：按协议分层实现，至少支持 ACP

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

## P2：会话管理与协作

- [ ] `C-16` 会话列表与历史
  - OpenDesign：`GET /api/projects/:id/conversations`
  - Mainline 现状：`types.ts` 中的 `HistoryItem` 已定义，但未接入对话
  - 目标：侧栏展示历史会话，可切换、改名、删除

- [ ] `C-17` 编辑已发送的消息
  - OpenDesign：`PUT /api/projects/:id/conversations/:cid/messages/:mid`
  - Mainline 现状：无
  - 目标：编辑历史消息并从该处重新生成

- [ ] `C-18` 消息分叉（fork）
  - OpenDesign：`fork-boundary.ts`，`conversation-fork-title.ts`
  - Mainline 现状：无
  - 目标：从某条消息分叉出新会话

- [ ] `C-19` 复制整轮、反馈与导出日志
  - OpenDesign：`copyable-turn.ts`，`POST /api/runs/:id/feedback`，
    `ExportLogsAction.tsx`
  - Mainline 现状：无
  - 补充：回复结束后的完成行（用时、复制、反馈）同属此项
  - 目标：支持复制整轮回复、点赞点踩、导出运行日志

- [ ] `C-20` 对话内产物卡片
  - OpenDesign：`routes/project/chat-artifacts.ts`，消息中的
    `produced_files_json`
  - Mainline 现状：`artifactPaths` 只写入日志，未展示
  - 目标：每轮生成的文件在消息中以卡片形式展示，可直接打开

- [ ] `C-21` 对话内评论
  - OpenDesign：`routes/project/comments.ts`
  - Mainline 现状：无
  - 目标：对生成结果添加评论并与 agent 联动

- [ ] `C-22` 交互式生成 UI（GenUI）
  - OpenDesign：`routes/genui.ts`，支持用户回应 agent 生成的表单
  - Mainline 现状：无
  - 目标：agent 可生成表单类交互，用户提交后回传给 agent

## P2 补充：展示细节

- [ ] `C-31` 流式文字逐字显现
  - OpenDesign：`components/chat/useCharReveal.ts`（流式正文与思考内容）
  - Mainline 现状：文字直接整段更新，没有逐字显现
  - 目标：流式输出时逐字显现，减少跳动感

## 进度汇总

| 优先级 | 总数 | 已完成 |
| --- | --- | --- |
| P0 | 9 | 9 |
| P0 补充 | 8 | 8 |
| P1 | 6 | 1 |
| P1 补充 | 1 | 1 |
| P2 | 7 | 0 |
| P2 补充 | 1 | 0 |

## 变更记录

- 2026-12-17：初版创建，对比基准为 OpenDesign commit `a23b2a34d5`
- 2026-12-17：`C-01`、`C-02`、`C-04` 标记为完成；「⌘ Enter 发送」更新为
  `Enter` 发送；更新总览与各项现状描述
- 2026-12-17：`C-03` 停止运行标记为完成
- 2026-12-17：`C-07` 思考过程展示标记为完成：默认收起，思考片段随事件一起入库
- 2026-12-17：`C-06` Markdown 与代码高亮标记为完成：助手消息使用
  react-markdown + remark-gfm，代码块使用 shiki 高亮
- 2026-12-17：`C-05` 工具调用展示标记为完成：工具输出与展开详情、终端样式、工具事件入库（迁移 004，`messages.events_json`）
- 2026-12-17：补充执行过程与滚动体验相关差距：新增 `C-23` 至 `C-31`；`C-23`、
  `C-24`、`C-25` 标记为完成（提交 `3c15927`、`f2482a7`、`0d35390`）；更新总览、
  已具备能力与 `C-07` 的现状描述；`C-19` 补充完成行的说明
- 2026-12-17：实现对话 UI 协议（完成标记）：`C-26`、`C-27` 标记为完成。新增
  `daemon/chat_protocol.rs`（系统提示词、每轮标记指令、流式 `DoneScanner`），
  `events` 增加 `done` 事件，前端增加 `narration` 消息与兜底规则；历史消息同样还原。
  验证：`cargo test --lib` 52 项通过，`tsc --noEmit` 通过，无头 Chrome 验证
  有标记 / 无标记 / 纯回答 / 历史还原四种情况
- 2026-12-18：`C-28`、`C-30` 标记为完成：`events_json` 的工具与思考事件记录
  可选的时间戳（旧数据兼容），`list_messages` 返回每条消息的 `createdAt`，
  用户消息与助手回复的时刻还原整轮用时；工具行与思考块显示单项耗时。
  保活帧只刷新紧挨着的思考块，不再改写已结束工具的耗时。
  验证：`cargo test --lib` 54 项通过，`tsc --noEmit` 通过，无头 Chrome 验证
  实时采样（工具耗时逐秒递增）与历史还原（整轮用时、单项耗时）
- 2026-12-18：`C-08` 标记为完成：新增错误卡片与重试。失败记录为助手消息（含
  `error` 事件），不推进会话游标、不回放给 agent；仅最后一张卡片显示「重试」，
  重试沿用已有用户消息。修正：错误卡片之后的文字不再并入卡片。
  验证：`cargo test --lib` 56 项通过，`tsc --noEmit` 通过，无头 Chrome 验证
  实时失败→重试成功、历史失败记录仍可重试、历史已重试后卡片无按钮四种情况
- 2026-12-18：`C-09` 标记为完成：进行中的回合由 `daemon/live.rs` 缓存已发出的事件，
  `open_chat` 返回数据库消息与快照事件并接管接收端（替代原 `list_messages`）。
  前端抽出 `createTurnHandler`，实时发送与重新打开共用同一套事件规则；打开请求
  返回前到达的事件排队处理。
  验证：`cargo test --lib` 62 项通过（新增注册表测试），`tsc --noEmit` 通过，无头 Chrome
  验证重连后快照与排队事件各出现一次、之后的实时事件继续显示直到结束

- 2026-12-18：`C-29` 标记为完成：停止且有输出时记录 `stopped` 事件，壳头显示
  “已停止”并定格秒数，未完成的工具显示“已停止”；移除正文末尾的停止说明。
  验证：`cargo test --lib` 63 项通过，`tsc --noEmit` 通过，无头 Chrome 验证实时停止、
  停止后秒数不再变化、展开后的工具行状态，以及重新打开后的已停止回合

- 2026-12-21：新增 `C-32` 项目级本地工作目录并标记为完成：项目上保存经校验的目录（迁移 005），
  每轮经 `--add-dir` 挂载并在指令段中说明；“最近使用”跨项目保存，最多 5 条；欢迎区与输入区
  提供选择器。验证：`cargo test --lib` 72 项通过，`tsc --noEmit` 通过，无头 Chrome 验证选择、
  最近使用、移除与系统目录被拒绝的提示；CodeBuddy 实测读取与续传换目录。
- 2026-12-21：`C-10` 附件标记为完成：附件复制到项目工作目录（同名加 `-N`，上限 200MB），
  选择、拖入与粘贴三种入口，上传并发 4，失败可重试；发送时以相对路径写入指令段，历史入库
  （迁移 006，`messages.attachments_json`）。验证：`cargo test --lib` 82 项通过，`tsc --noEmit`
  通过，无头 Chrome 验证托盘状态、粘贴、发送参数与历史卡片。

## 维护说明

- 每完成一项，将对应复选框改为 `[x]`，并同步更新上方的进度汇总。
- OpenDesign 更新后，重新核对参照路径与实现，并在变更记录中注明新的 commit。

# 会话基础（P0）

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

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

# 执行过程与滚动体验（P0 补充）

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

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

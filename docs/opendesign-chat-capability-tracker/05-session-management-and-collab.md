# 会话管理与协作（P2）

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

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
  - Mainline 现状：完成行（复制回复 + `HH:mm` 时间）已实现，最新一轮常驻、历史轮 hover/focus-within 显现；用时在执行壳头显示。**反馈（赞/踩）已完成**：完成行顺序为赞/踩 → 复制 → 时间，点击即保存评分并展开原因面板（正/负各一组原因胶囊 + 常驻补充框 + 取消/提交），再点同项取消；反馈写入本地 SQLite（迁移 008 `messages.feedback_json`，仅助手消息可写），前端乐观更新、失败回滚。复制整轮与导出运行日志仍未实现。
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

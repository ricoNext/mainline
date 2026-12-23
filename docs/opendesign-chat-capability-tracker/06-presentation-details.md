# 展示细节（P2 补充）

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

## P2 补充：展示细节

- [x] `C-31` 流式文字逐字显现
  - OpenDesign：`components/chat/useCharReveal.ts`（流式正文与思考内容）
  - Mainline 现状：已移植为 `src/pages/workspace/chat/useCharReveal.ts`，接入助手正文、壳内过程旁白与展开中的思考块；挂载即落定，不重放历史，支持 `prefers-reduced-motion`
  - 目标：流式输出时逐字显现，减少跳动感

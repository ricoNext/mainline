# 展示细节（P2 补充）

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

## P2 补充：展示细节

- [ ] `C-31` 流式文字逐字显现
  - OpenDesign：`components/chat/useCharReveal.ts`（流式正文与思考内容）
  - Mainline 现状：文字直接整段更新，没有逐字显现
  - 目标：流式输出时逐字显现，减少跳动感

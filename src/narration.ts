import type { ChatMessage } from "./types";

/** 执行过程消息：工具行与思考块（不含文字叙述） */
export function isProcessMessage(message: ChatMessage): boolean {
  return message.tool !== undefined || message.thinking !== undefined;
}

/**
 * 回合的起点：用户消息，或本轮的错误卡片（重试时过程接在错误卡片之后）。
 * 执行壳的计时与结束时刻都从最近的起点算起。
 */
export function isTurnAnchor(message: ChatMessage): boolean {
  return message.role === "user" || message.error !== undefined;
}

/**
 * 没有收到完成标记时的兜底：最后一个执行过程消息之后的文字视为结论，之前的仍是过程叙述。
 * `turn` 为本轮（最近一条用户消息之后）的全部消息。
 */
export function settleNarration(turn: ChatMessage[]): ChatMessage[] {
  let lastProcess = -1;
  turn.forEach((message, index) => {
    if (isProcessMessage(message)) lastProcess = index;
  });
  return turn.map((message, index) =>
    message.narration && index > lastProcess ? { ...message, narration: false } : message,
  );
}

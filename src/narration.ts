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
  // 运行中引导的用户消息（C-13）沿用原回合的计时与过程归属，不另起回合
  return (message.role === "user" && !message.steer) || message.error !== undefined;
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
    message.narration && !message.plan && index > lastProcess
      ? { ...message, narration: false }
      : message,
  );
}

/**
 * 规划轮结束、进入生产轮时调用：把本轮可见的规划结论固定为 `plan` 气泡。
 * 优先固定已经可见（非过程叙述）的助手文字；如果没有，则把最后一段文字从过程叙述里提出来。
 * 这样生产轮出现工具调用时，`narrateTurn` 只会折叠生产轮自己的叙述，不会把规划计划收进执行壳。
 */
export function pinPlan(turn: ChatMessage[]): ChatMessage[] {
  let lastText = -1;
  let hasVisible = false;
  const marked = turn.map((message, index) => {
    if (
      message.role !== "assistant" ||
      message.tool ||
      message.thinking !== undefined ||
      message.error ||
      !message.text.trim()
    ) {
      return message;
    }
    lastText = index;
    if (!message.narration) {
      hasVisible = true;
      return { ...message, plan: true };
    }
    return message;
  });
  if (!hasVisible && lastText >= 0) {
    const message = marked[lastText];
    return [
      ...marked.slice(0, lastText),
      { ...message, plan: true, narration: false },
      ...marked.slice(lastText + 1),
    ];
  }
  return marked;
}

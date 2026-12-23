import type { ChatQuote } from "./types";

/** 选中的文字规整成一条引用的正文（跨行选择折叠空白，掐掉首尾）。 */
export function normalizeQuoteText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/** 空白或只选中一两个字符不值得占一枚引用芯片。 */
export function isQuotable(raw: string): boolean {
  return normalizeQuoteText(raw).length >= 2;
}

/**
 * 发送时折进正文的引用前缀，与 OpenDesign 的 quotePromptPrefix 保持一致：
 * 每条一行 `> 引文`，空一行后接正文。
 */
export function quotePromptPrefix(quotes: Pick<ChatQuote, "text">[]): string {
  if (quotes.length === 0) return "";
  return `${quotes.map((quote) => `> ${quote.text}`).join("\n")}\n\n`;
}

/** 把引用与正文折成最终发送文本；只有引用时不留尾部空行。 */
export function composeQuotedPrompt(body: string, quotes: Pick<ChatQuote, "text">[]): string {
  return `${quotePromptPrefix(quotes)}${body.trim()}`.trim();
}

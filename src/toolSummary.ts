/** 摘要优先取这些字段：文件路径、命令、搜索词等最能说明工具在做什么 */
const SUMMARY_KEYS = ["file_path", "path", "command", "pattern", "url", "query", "description"];
const MAX_LENGTH = 120;

function truncate(text: string): string {
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}

/** 展开详情里输入 JSON 的最大字符数，避免 Write 的整份文件正文撑满界面 */
const MAX_INPUT_DETAIL_CHARS = 4000;

/** 展开详情里展示的完整输入（格式化 JSON，超长截断） */
export function formatToolInput(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? "";
  } catch {
    text = String(input);
  }
  return text.length > MAX_INPUT_DETAIL_CHARS
    ? `${text.slice(0, MAX_INPUT_DETAIL_CHARS)}\n… (输入过长，已截断)`
    : text;
}

/** 把工具输入压缩成一行摘要，用于工具行展示（不展示完整内容，例如 Write 的文件正文） */
export function summarizeToolInput(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of SUMMARY_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return truncate(value.trim());
  }
  try {
    return truncate(JSON.stringify(input));
  } catch {
    return "";
  }
}

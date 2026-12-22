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

/** 只扫描写入内容末尾这一段：新写的页面最新内容在文件尾部，也是「正在写这里」的落点 */
const MAX_ANCHOR_SOURCE_CHARS = 4096;
/** 定位文本上限：再长就不是锚点而是正文了 */
const MAX_ANCHOR_CHARS = 96;
/** 太短的片段到处都能匹配（例如 "确定"），不拿来定位 */
const MIN_ANCHOR_CHARS = 8;

/**
 * 从工具输入里提取本步写入 HTML 的最后一段可见文字，供构建预览的光标定位。
 * 只处理写 / 改 HTML 的工具；不是 HTML 或没有可用文字时返回 null。
 */
export function anchorFromToolInput(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const fields = input as Record<string, unknown>;
  const path = firstString(fields, ["file_path", "filePath", "path"]);
  if (!path || !/\.html?$/i.test(path)) return null;
  const written = writtenText(fields);
  if (!written) return null;
  return longestVisibleRun(written.slice(-MAX_ANCHOR_SOURCE_CHARS));
}

/** 本步写到盘上的 HTML：编辑的新文本、多段编辑的最后一段，或整份写入的正文 */
function writtenText(fields: Record<string, unknown>): string | null {
  const single = firstString(fields, ["new_string", "newString", "content", "contents"]);
  if (single) return single;
  const edits = fields.edits;
  if (Array.isArray(edits)) {
    for (let i = edits.length - 1; i >= 0; i -= 1) {
      const edit = edits[i];
      if (!edit || typeof edit !== "object") continue;
      const text = firstString(edit as Record<string, unknown>, ["new_string", "newString"]);
      if (text) return text;
    }
  }
  return null;
}

function firstString(fields: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = fields[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/** 去掉 script / style / 注释与标签，取最后一段真正显示在页面上的文字 */
function longestVisibleRun(html: string): string | null {
  const text = html
    .replace(/<script[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<style[\s\S]*?(?:<\/style>|$)/gi, " ")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<[^>]*>/g, "\n")
    .replace(/&[a-z]+;|&#\d+;/gi, " ");
  let best: string | null = null;
  for (const line of text.split("\n")) {
    const run = line.replace(/\s+/g, " ").trim();
    if (run.length < MIN_ANCHOR_CHARS) continue;
    // 靠后的优先：写入的尾部就是此刻正在生成的部分
    best = run;
  }
  if (!best) return null;
  return best.length > MAX_ANCHOR_CHARS ? best.slice(0, MAX_ANCHOR_CHARS).trimEnd() : best;
}

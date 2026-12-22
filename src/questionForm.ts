/**
 * 澄清问题表单协议：助手在正文里用 `<question-form id="…">…</question-form>`
 * 发出结构化问题，宿主解析后渲染为表单卡片；答案再格式化成一条普通用户消息发回。
 *
 * Body 是 JSON（可包在 ```json 代码块里）：`{"id","title","questions":[…]}`
 * 或直接的 questions 数组。`<ask-question>` 作为别名同样接受。
 * 代码块/行内代码里的示例不会被解析。
 */

export type QuestionType =
  | "radio"
  | "checkbox"
  | "select"
  | "text"
  | "textarea"
  | "number"
  | "range"
  | "date"
  | "time"
  | "datetime-local"
  | "color"
  | "url"
  | "email"
  | "tel"
  | "file"
  | "switch"
  | "direction-cards";

export interface FormOption {
  label: string;
  value: string;
  description?: string;
  group?: string;
  trailingLabel?: string;
}

export interface FormQuestion {
  id: string;
  label: string;
  type: QuestionType;
  options?: FormOption[];
  placeholder?: string;
  help?: string;
  required?: boolean;
  defaultValue?: string | string[];
  maxSelections?: number;
  allowCustom?: boolean;
  customLabel?: string;
  customPlaceholder?: string;
  min?: number;
  max?: number;
  step?: number;
  multiple?: boolean;
  accept?: string;
}

export interface QuestionForm {
  id: string;
  title: string;
  questions: FormQuestion[];
  submitLabel?: string;
  lang?: string;
}

export type FormSegment =
  | { kind: "text"; text: string }
  | { kind: "form"; form: QuestionForm; raw: string };

const OPEN_RE = /<(question-form|ask-question)\b([^>]*)>/i;
const INVALID_FALLBACK = "助手发送的澄清问题表单格式有误，请让它重新发送一份。";

interface Range {
  start: number;
  end: number;
}

/** 找出围栏代码块（``` / ~~~）里的范围：这些位置里的标签只当示例文本 */
function fencedRanges(input: string): Range[] {
  const ranges: Range[] = [];
  let i = 0;
  while (i < input.length) {
    const lineEnd = input.indexOf("\n", i);
    const end = lineEnd === -1 ? input.length : lineEnd;
    const line = input.slice(i, end);
    const open = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (!open) {
      if (lineEnd === -1) break;
      i = lineEnd + 1;
      continue;
    }
    if (lineEnd === -1) {
      ranges.push({ start: i, end: input.length });
      break;
    }
    const fenceChar = open[1]!.startsWith("~") ? "~" : "`";
    const fenceLen = open[1]!.length;
    const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
    let j = lineEnd + 1;
    let closed = false;
    while (j <= input.length) {
      if (j === input.length) break;
      const nextEnd = input.indexOf("\n", j);
      const lineStop = nextEnd === -1 ? input.length : nextEnd;
      if (closeRe.test(input.slice(j, lineStop))) {
        const stop = nextEnd === -1 ? input.length : nextEnd + 1;
        ranges.push({ start: i, end: stop });
        i = stop;
        closed = true;
        break;
      }
      if (nextEnd === -1) break;
      j = nextEnd + 1;
    }
    if (!closed) {
      ranges.push({ start: i, end: input.length });
      break;
    }
  }
  return ranges;
}

/** 行内代码范围（单反引号或连续同数量反引号配对） */
function inlineCodeRanges(input: string, start: number, end: number): Range[] {
  const ranges: Range[] = [];
  let i = start;
  while (i < end) {
    if (input[i] !== "`") {
      i += 1;
      continue;
    }
    let run = 0;
    while (i + run < end && input[i + run] === "`") run += 1;
    let j = i + run;
    let close = -1;
    while (j < end) {
      if (input[j] === "`") {
        let other = 0;
        while (j + other < end && input[j + other] === "`") other += 1;
        if (other === run) {
          close = j;
          break;
        }
        j += other;
      } else {
        j += 1;
      }
    }
    if (close >= 0) {
      ranges.push({ start: i, end: close + run });
      i = close + run;
    } else {
      i += run;
    }
  }
  return ranges;
}

function protectedRanges(input: string): Range[] {
  const fences = fencedRanges(input);
  const ranges = [...fences];
  let cursor = 0;
  for (const fence of [...fences, { start: input.length, end: input.length }]) {
    if (fence.start > cursor) {
      ranges.push(...inlineCodeRanges(input, cursor, fence.start));
    }
    cursor = Math.max(cursor, fence.end);
  }
  return ranges;
}

function isProtected(ranges: Range[], pos: number): boolean {
  return ranges.some((range) => pos >= range.start && pos < range.end);
}

function findOpen(
  input: string,
  from: number,
  ranges: Range[],
): { index: number; match: RegExpExecArray } | null {
  let cursor = from;
  while (cursor < input.length) {
    const match = OPEN_RE.exec(input.slice(cursor));
    if (!match) return null;
    const index = cursor + match.index;
    if (isProtected(ranges, index)) {
      cursor = index + match[0].length;
      continue;
    }
    return { index, match };
  }
  return null;
}

function findCloseTag(input: string, from: number, closeTag: string): number {
  const lower = input.toLowerCase();
  const needle = closeTag.toLowerCase();
  return lower.indexOf(needle, from);
}

function parseAttrs(raw: string): Record<string, string> {
  const re = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const out: Record<string, string> = {};
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    out[match[1]!] = match[2] ?? match[3] ?? "";
  }
  return out;
}

function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const body = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (!/^[0-9a-fA-F]{6}$/.test(body)) return null;
  return `#${body.toLowerCase()}`;
}

function normalizeType(raw: unknown, options?: FormOption[]): QuestionType {
  if (typeof raw !== "string") return options && options.length > 0 ? "radio" : "text";
  const lower = raw.toLowerCase().trim();
  if (lower === "radio" || lower === "single" || lower === "choice") return "radio";
  if (lower === "checkbox" || lower === "multi" || lower === "multiple") return "checkbox";
  if (lower === "select" || lower === "dropdown") return "select";
  if (lower === "textarea" || lower === "long" || lower === "paragraph") return "textarea";
  if (lower === "number" || lower === "numeric") return "number";
  if (lower === "range" || lower === "slider") return "range";
  if (lower === "date") return "date";
  if (lower === "time") return "time";
  if (
    lower === "datetime-local" ||
    lower === "datetime" ||
    lower === "date-time" ||
    lower === "datetime_local"
  ) {
    return "datetime-local";
  }
  if (lower === "color" || lower === "colour" || lower === "color-picker") return "color";
  if (lower === "url" || lower === "link") return "url";
  if (lower === "email") return "email";
  if (lower === "tel" || lower === "phone") return "tel";
  if (lower === "file" || lower === "upload" || lower === "attachment") return "file";
  if (lower === "switch" || lower === "toggle" || lower === "boolean") return "switch";
  if (
    lower === "direction-cards" ||
    lower === "directions" ||
    lower === "cards" ||
    lower === "direction"
  ) {
    return "direction-cards";
  }
  return "text";
}

function parseOption(raw: unknown): FormOption | null {
  if (typeof raw === "string") {
    const label = raw.trim();
    return label.length > 0 ? { label, value: label } : null;
  }
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const label = typeof obj.label === "string" ? obj.label.trim() : "";
  if (label.length === 0) return null;
  const value =
    typeof obj.value === "string" && obj.value.trim().length > 0
      ? obj.value.trim()
      : typeof obj.id === "string" && obj.id.trim().length > 0
        ? obj.id.trim()
        : label;
  const description =
    typeof obj.description === "string" && obj.description.trim().length > 0
      ? obj.description.trim()
      : undefined;
  const group =
    typeof obj.group === "string" && obj.group.trim().length > 0 ? obj.group.trim() : undefined;
  const trailingLabel =
    typeof obj.trailingLabel === "string" && obj.trailingLabel.trim().length > 0
      ? obj.trailingLabel.trim()
      : undefined;
  return {
    label,
    value,
    ...(description ? { description } : {}),
    ...(group ? { group } : {}),
    ...(trailingLabel ? { trailingLabel } : {}),
  };
}

function parseOptions(raw: unknown): FormOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options = raw
    .map(parseOption)
    .filter((option): option is FormOption => option !== null);
  return options.length > 0 ? options : undefined;
}

function formOptionValueForLabel(options: FormOption[] | undefined, raw: string): string {
  const match = options?.find((option) => option.value === raw || option.label === raw);
  return match?.value ?? raw;
}

function parseNumberAttr(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseDefaultValue(
  question: Record<string, unknown>,
  options: FormOption[] | undefined,
): string | string[] | undefined {
  const raw =
    typeof question.defaultValue === "string" || Array.isArray(question.defaultValue)
      ? question.defaultValue
      : typeof question.defaultValue === "number" || typeof question.defaultValue === "boolean"
        ? String(question.defaultValue)
        : typeof question.default === "string" || Array.isArray(question.default)
          ? question.default
          : typeof question.default === "number" || typeof question.default === "boolean"
            ? String(question.default)
            : undefined;
  if (typeof raw === "string") return formOptionValueForLabel(options, raw);
  if (Array.isArray(raw)) {
    return raw
      .filter((value): value is string => typeof value === "string")
      .map((value) => formOptionValueForLabel(options, value));
  }
  return undefined;
}

function mapRawQuestion(raw: unknown, index: number): FormQuestion | null {
  if (!raw || typeof raw !== "object") return null;
  const q = raw as Record<string, unknown>;
  const id =
    typeof q.id === "string" && q.id.trim().length > 0 ? q.id.trim() : `q${index + 1}`;
  const options = parseOptions(q.options);
  const label = typeof q.label === "string" ? q.label.trim() : typeof q.prompt === "string" ? q.prompt.trim() : id;
  const type = normalizeType(q.type, options);
  const placeholder = typeof q.placeholder === "string" ? q.placeholder : undefined;
  const help = typeof q.help === "string" ? q.help : undefined;
  const required = q.required === true;
  const maxSelections =
    typeof q.maxSelections === "number" &&
    Number.isInteger(q.maxSelections) &&
    q.maxSelections > 0
      ? q.maxSelections
      : undefined;
  let defaultValue = parseDefaultValue(q, options);
  if (type === "checkbox" && typeof defaultValue === "string") defaultValue = [defaultValue];
  if (type === "color" && typeof defaultValue === "string") {
    defaultValue = normalizeHexColor(defaultValue) ?? undefined;
  }
  const allowCustom =
    q.allowCustom === false ? false : q.allowCustom === true || q.custom === true ? true : undefined;
  const customLabel = typeof q.customLabel === "string" ? q.customLabel : undefined;
  const customPlaceholder =
    typeof q.customPlaceholder === "string" ? q.customPlaceholder : undefined;
  const min = parseNumberAttr(q.min);
  const max = parseNumberAttr(q.max);
  const step = parseNumberAttr(q.step);
  const multiple = q.multiple === true;
  const accept = typeof q.accept === "string" ? q.accept : undefined;
  return {
    id,
    label: label.length > 0 ? label : id,
    type,
    ...(options ? { options } : {}),
    ...(placeholder ? { placeholder } : {}),
    ...(help ? { help } : {}),
    ...(required ? { required } : {}),
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    ...(maxSelections !== undefined && type === "checkbox" ? { maxSelections } : {}),
    ...(allowCustom !== undefined ? { allowCustom } : {}),
    ...(customLabel ? { customLabel } : {}),
    ...(customPlaceholder ? { customPlaceholder } : {}),
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(multiple && type === "file" ? { multiple } : {}),
    ...(accept && type === "file" ? { accept } : {}),
  };
}

function parseForm(body: string, attrs: Record<string, string>): QuestionForm | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  let data: unknown;
  try {
    data = JSON.parse(stripped);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const obj = Array.isArray(data) ? {} : (data as Record<string, unknown>);
  const rawQuestions = Array.isArray(data)
    ? data
    : Array.isArray(obj.questions)
      ? obj.questions
      : null;
  if (!rawQuestions) return null;
  const questions: FormQuestion[] = [];
  rawQuestions.forEach((q, index) => {
    const mapped = mapRawQuestion(q, index);
    if (mapped) questions.push(mapped);
  });
  if (questions.length === 0) return null;
  const id = attrs.id ?? (typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "discovery");
  const title =
    attrs.title ??
    (typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "几个快速问题");
  const submitLabel =
    typeof obj.submitLabel === "string" && obj.submitLabel.trim() ? obj.submitLabel.trim() : undefined;
  const lang =
    typeof obj.lang === "string" && obj.lang.trim().length > 0 ? obj.lang.trim() : undefined;
  return {
    id,
    title,
    questions,
    ...(submitLabel ? { submitLabel } : {}),
    ...(lang ? { lang } : {}),
  };
}

/** 把助手正文拆成正文与表单卡片片段 */
export function splitOnQuestionForms(input: string): FormSegment[] {
  const ranges = protectedRanges(input);
  const out: FormSegment[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const open = findOpen(input, cursor, ranges);
    if (!open) {
      out.push({ kind: "text", text: input.slice(cursor) });
      break;
    }
    const openStart = open.index;
    const tagName = (open.match[1] ?? "question-form").toLowerCase();
    const openEnd = openStart + open.match[0].length;
    if (openStart > cursor) {
      out.push({ kind: "text", text: input.slice(cursor, openStart) });
    }
    const closeTag = `</${tagName}>`;
    const closeIdx = findCloseTag(input, openEnd, closeTag);
    if (closeIdx === -1) {
      const nested = findOpen(input, openEnd, ranges);
      if (nested) {
        out.push({ kind: "text", text: input.slice(openStart, nested.index) });
        cursor = nested.index;
        continue;
      }
      out.push({ kind: "text", text: input.slice(openStart) });
      break;
    }
    const body = input.slice(openEnd, closeIdx);
    const form = parseForm(body, parseAttrs(open.match[2] ?? ""));
    const blockEnd = closeIdx + closeTag.length;
    if (form) {
      out.push({ kind: "form", form, raw: input.slice(openStart, blockEnd) });
      cursor = blockEnd;
      continue;
    }
    const nested = findOpen(input, openEnd, ranges);
    if (nested) {
      out.push({ kind: "text", text: input.slice(openStart, nested.index) });
      cursor = nested.index;
      continue;
    }
    out.push({ kind: "text", text: INVALID_FALLBACK });
    cursor = blockEnd;
  }
  return out;
}

function stripLeadingFence(tail: string): string {
  const match = /^\s*`{1,3}(?:json|jso|js|j)?[^\S\n]*\n?/.exec(tail);
  return match ? tail.slice(match[0].length) : tail;
}

/** 开标签后面的内容是否仍可能长成一个合法表单（而不是模型误写的正文） */
function couldCompleteAsQuestionFormBody(tail: string): boolean {
  const body = stripLeadingFence(tail).trim();
  if (body.length === 0) return true;
  return body.startsWith("{") || body.startsWith("[");
}

/**
 * 流式阶段剥掉尚未闭合的表单标记，避免原始 `<question-form>{…` 闪到正文里。
 * 返回可见文本以及是否存在一个正在生成中的未闭合表单。
 */
export function stripTrailingOpenQuestionForm(input: string): {
  text: string;
  hadOpenForm: boolean;
} {
  const ranges = protectedRanges(input);
  let cursor = 0;
  while (cursor < input.length) {
    const open = findOpen(input, cursor, ranges);
    if (!open) break;
    const tagName = (open.match[1] ?? "question-form").toLowerCase();
    const openEnd = open.index + open.match[0].length;
    const closeTag = `</${tagName}>`;
    const closeIdx = findCloseTag(input, openEnd, closeTag);
    if (closeIdx === -1) {
      if (!couldCompleteAsQuestionFormBody(input.slice(openEnd))) {
        cursor = openEnd;
        continue;
      }
      return { text: input.slice(0, open.index), hadOpenForm: true };
    }
    cursor = closeIdx + closeTag.length;
  }
  // 开标签本身可能被切在流式增量之间：`<question-for` / `<question-form id="…"` 还没到 `>`
  const tailStart = input.lastIndexOf("<");
  if (tailStart >= 0) {
    const candidate = input.slice(tailStart);
    const lower = candidate.toLowerCase();
    const partialName =
      lower.length >= 4 &&
      ("<question-form".startsWith(lower) || "<ask-question".startsWith(lower));
    const tagWithoutClose = /^<(?:question-form|ask-question)(?:\s[^>]*)?$/i.test(candidate);
    if (partialName || tagWithoutClose) {
      return { text: input.slice(0, tailStart), hadOpenForm: true };
    }
  }
  return { text: input, hadOpenForm: false };
}

/** 这段文字里是否包含正在等待用户填写的表单（已闭合或正在流式生成） */
export function hasQuestionFormContent(input: string): boolean {
  const stripped = stripTrailingOpenQuestionForm(input);
  if (stripped.hadOpenForm) return true;
  return splitOnQuestionForms(stripped.text).some((segment) => segment.kind === "form");
}

export function isFormAnswersMessage(content: string): boolean {
  return /^\[form answers\b/i.test(content.trim());
}

/** 发回给模型前，把选项值显示成 `标签 [value: 值]`，保证稳定值能传给模型 */
export function formOptionDisplayForValue(
  question: Pick<FormQuestion, "options">,
  value: string,
): string {
  const match = question.options?.find((option) => option.value === value || option.label === value);
  if (!match) return value;
  if (match.value === match.label) return match.label;
  return `${match.label} [value: ${match.value}]`;
}

export function questionAnswerDisplay(
  question: FormQuestion,
  value: string | string[] | undefined,
  skippedText = "未填写",
): string {
  if (Array.isArray(value)) {
    return value.length > 0
      ? value.map((item) => formOptionDisplayForValue(question, item)).join(", ")
      : skippedText;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return formOptionDisplayForValue(question, value.trim());
  }
  return skippedText;
}

/** 把答案格式化成下一条用户消息（`[form answers — id]` + 每行 `- 问题: 回答`） */
export function formatFormAnswers(
  form: QuestionForm,
  answers: Record<string, string | string[]>,
): string {
  const lines: string[] = [`[form answers — ${form.id}]`];
  for (const question of form.questions) {
    const value = answers[question.id];
    let display: string;
    if (Array.isArray(value)) {
      display =
        value.length > 0
          ? value.map((item) => formOptionDisplayForValue(question, item)).join(", ")
          : "(skipped)";
    } else if (typeof value === "string") {
      display =
        value.trim().length > 0 ? formOptionDisplayForValue(question, value.trim()) : "(skipped)";
    } else {
      display = "(skipped)";
    }
    lines.push(`- ${question.label}: ${display}`);
  }
  return lines.join("\n");
}

function parseSubmittedOptionToken(raw: string): string {
  const match = /\s+\[value:\s*([^\]]+)\]\s*$/i.exec(raw);
  return match ? match[1]!.trim() : raw.trim();
}

/** 反向解析历史里的 `[form answers — id]` 消息，供表单回放为已提交状态 */
export function parseSubmittedAnswers(
  form: QuestionForm,
  userContent: string,
): Record<string, string | string[]> | null {
  const lines = userContent.split("\n").map((line) => line.trim());
  if (lines.length === 0) return null;
  if (!/^\[form answers/i.test(lines[0] ?? "")) return null;
  const answers: Record<string, string | string[]> = {};
  const labelToId = new Map<string, string>();
  for (const question of form.questions) labelToId.set(question.label.toLowerCase(), question.id);
  for (let i = 1; i < lines.length; i += 1) {
    const match = /^[-*]\s*([^:]+):\s*(.*)$/.exec(lines[i] ?? "");
    if (!match) continue;
    const id = labelToId.get(match[1]!.trim().toLowerCase());
    const value = match[2]!.trim();
    const question = id ? form.questions.find((item) => item.id === id) : undefined;
    if (!id || !question) continue;
    if (question.type === "checkbox") {
      answers[id] = value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.toLowerCase() !== "(skipped)")
        .map((item) => formOptionValueForLabel(question.options, parseSubmittedOptionToken(item)));
    } else {
      answers[id] =
        value.toLowerCase() === "(skipped)"
          ? ""
          : formOptionValueForLabel(question.options, parseSubmittedOptionToken(value));
    }
  }
  return Object.keys(answers).length > 0 ? answers : null;
}

export function normalizeFormColor(raw: string): string | null {
  return normalizeHexColor(raw);
}

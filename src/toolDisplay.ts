import { anchorFromToolInput, formatToolInput, summarizeToolInput } from "./toolSummary";
import type { ToolCall, ToolDelta, ToolFile, ToolKind } from "./types";

/**
 * 执行记录行的展示派生：语义分类、文件 / 命令 / 搜索模式、改动量与标题。
 *
 * 规则移植自 OpenDesign 的 `runtime/chat/tool-kind.ts` 与
 * `build-turn-blocks.ts` / `format.ts`，让实时事件与历史还原走同一套字段。
 */

type CommandKind = Exclude<ToolKind, "image" | "other">;
type ClassifiedKind = CommandKind | "noise";

const READ = /^(cat|head|tail|less|more|sed|awk|jq|wc|nl|stat|file|du|diff|pwd)$/;
const SEARCH = /^(grep|rg|egrep|find|fd|ls|tree|locate|which)$/;
const WRITE = /^(tee|touch|mkdir|cp|install)$/;
const EDIT = /^(mv|ln|chmod|patch|apply_patch)$/;
const DELETE = /^(rm|rmdir|unlink)$/;
/** 这些命令本身不说明意图（`cd`、`echo`），整条命令只有它们时才回落成「执行」 */
const NOISE = /^(echo|printf|true|false|cd|export|set)$/;

const RANK: Record<ClassifiedKind, number> = {
  delete: 6,
  edit: 5,
  write: 4,
  read: 3,
  search: 2,
  exec: 1,
  noise: 0,
};

const WRITE_TOOLS = /^(write|write_file|create_file|new_file)$/;
const EDIT_TOOLS = /^(edit|multiedit|edit_file|apply_patch|str_replace|str_replace_editor|notebookedit|notebook_edit)$/;
const READ_TOOLS = /^(read|read_file|view_file|webfetch|web_fetch|fetch|read_url|readmediafile)$/;
const SEARCH_TOOLS = /^(grep|glob|search|file_search|codebase_search|search_files|websearch|web_search)$/;
const DELETE_TOOLS = /^(delete_file|remove_file)$/;
const IMAGE_TOOLS = /^(generate_image|generate_images|image_gen|imagegen|create_image|generateimage)$/;
const COMMAND_TOOLS = /^(bash|sh|zsh|shell|powershell|pwsh|cmd|terminal|console|run_command|run_terminal_cmd|execute_command|local_shell|shell_command|terminal_command)$/;

/** codex 把每条命令包成 `/bin/zsh -lc '…'`：最多剥两层 shell 包装 */
export function unwrapShell(command: string): string {
  let c = String(command ?? "").trim();
  for (let i = 0; i < 2; i += 1) {
    const m = c.match(/^(?:\/bin\/|\/usr\/bin\/)?(?:sh|bash|zsh|dash)\s+(?:-[a-zA-Z]+\s+)*(['"])([\s\S]*)$/);
    if (!m) break;
    const quote = m[1] ?? "";
    let inner = m[2] ?? "";
    if (quote && inner.endsWith(quote)) inner = inner.slice(0, -1);
    c = inner.trim();
  }
  return c;
}

interface SimpleCommand {
  text: string;
  words: string[];
  headIndex: number;
  token: string;
}

interface CommandAnalysis {
  kind: ClassifiedKind;
  segment: SimpleCommand | null;
  inlineTarget?: string;
}

/** 只在 shell 顶层切连接符，避免把引号里的 `>` / `|` / `;` 当成语法 */
function splitTopLevel(input: string, mode: "groups" | "pipes"): string[] {
  const out: string[] = [];
  let start = 0;
  let quote = "";
  let escaped = false;
  const push = (end: number, width: number) => {
    const part = input.slice(start, end).trim();
    if (part) out.push(part);
    start = end + width;
  };
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (mode === "groups") {
      const pair = input.slice(i, i + 2);
      if (pair === "&&" || pair === "||") {
        push(i, 2);
        i += 1;
        continue;
      }
      if (ch === ";" || ch === "\n") {
        push(i, 1);
        continue;
      }
    } else if (ch === "|" && input[i + 1] !== "|") {
      push(i, 1);
    }
  }
  push(input.length, 0);
  return out;
}

/** heredoc 的 body 是 Python / JS / HTML，不能再当 shell 切；shell 分析只看开启行 */
function shellPrelude(command: string): string {
  const firstNewline = command.indexOf("\n");
  if (firstNewline < 0) return command;
  const first = command.slice(0, firstNewline);
  return /<<-?\s*["']?[A-Za-z_][\w-]*/.test(first) ? first : command;
}

/** 一个 simple command 的 shell words */
function shellWords(input: string): string[] {
  const out: string[] = [];
  let word = "";
  let quote = "";
  let escaped = false;
  let started = false;
  const push = () => {
    if (started) out.push(word);
    word = "";
    started = false;
  };
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] ?? "";
    if (escaped) {
      word += ch;
      started = true;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      started = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      else word += ch;
      started = true;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    word += ch;
    started = true;
  }
  if (escaped) word += "\\";
  push();
  return out;
}

function commandHeadIndex(words: string[]): number {
  let i = 0;
  while (i < words.length && /^\w+=/.test(words[i] ?? "")) i += 1;
  while (i < words.length) {
    const prefix = basename(words[i] ?? "");
    if (!/^(sudo|env|command|nohup|time)$/.test(prefix)) break;
    const prefixIndex = i;
    i += 1;
    while (i < words.length && (words[i] ?? "").startsWith("-")) i += 1;
    while (i < words.length && /^\w+=/.test(words[i] ?? "")) i += 1;
    // `env | rg ...` 里 env 是数据源，不是一个没后续命令的前缀
    if (i >= words.length) return prefixIndex;
  }
  return i;
}

function simpleCommand(text: string): SimpleCommand {
  const words = shellWords(text);
  const headIndex = commandHeadIndex(words);
  const raw = words[headIndex] ?? "";
  const token = raw.startsWith("$") ? "$VAR" : basename(raw);
  return { text, words, headIndex, token };
}

function classifyToken(token: string, words: readonly string[], headIndex: number): ClassifiedKind {
  if (token === "$VAR") return "exec";
  if (NOISE.test(token)) return "noise";
  const args = words.slice(headIndex + 1);
  if (token === "sed" && args.some((arg) => arg === "-i" || /^-i.+/.test(arg))) return "edit";
  if (token === "perl" && args.some((arg) => /^-[^-]*p[^-]*i|^-[^-]*i[^-]*p/.test(arg))) return "edit";
  if (DELETE.test(token)) return "delete";
  if (EDIT.test(token)) return "edit";
  if (READ.test(token)) return "read";
  if (SEARCH.test(token)) return "search";
  if (WRITE.test(token)) return "write";
  return "exec";
}

/** 找真正的输出重定向，忽略引号内 `>` 和 `2>&1` / `2>/dev/null` 这类 fd 控制 */
function outputRedirectionTargets(segment: string): string[] {
  const out: string[] = [];
  let quote = "";
  let escaped = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch !== ">") continue;
    if (segment[i - 1] === ">") continue;
    if (/\d/.test(segment[i - 1] ?? "")) continue;
    const append = segment[i + 1] === ">";
    let j = i + (append ? 2 : 1);
    while (/\s/.test(segment[j] ?? "")) j += 1;
    if (segment[j] === "&") continue;
    const words = shellWords(segment.slice(j));
    const target = words[0];
    if (target) out.push(target);
    if (append) i += 1;
  }
  return out;
}

interface InlineScriptMutation {
  kind: "write" | "edit" | "delete";
  target?: string;
}

/** Python / Node heredoc 的小型定点改写：只认静态可证明的写入 API，不根据文案猜意图 */
function inlineScriptMutation(command: string): InlineScriptMutation | null {
  const first = command.split("\n", 1)[0] ?? "";
  if (!/\b(?:python(?:3)?|node)\b[^\n]*<<-?\s*["']?[A-Za-z_][\w-]*/.test(first)) return null;
  const body = command.slice(command.indexOf("\n") + 1);
  const assignments = new Map<string, string>();
  const assignmentRe = /(?:^|\n)\s*(?:const\s+|let\s+|var\s+)?([A-Za-z_]\w*)\s*=\s*(["'])([^"'\n]+)\2/g;
  for (const match of body.matchAll(assignmentRe)) {
    const name = match[1];
    const value = match[3];
    if (name && value) assignments.set(name, value);
  }
  const resolve = (raw: string | undefined): string | undefined => {
    const value = raw?.trim();
    if (!value) return undefined;
    const quoted = value.match(/^["']([^"']+)["']$/)?.[1];
    return quoted ?? assignments.get(value);
  };

  const deleteMatch = body.match(/(?:os\.(?:remove|unlink)|fs\.(?:unlinkSync|rmSync)|\.unlink)\s*\(\s*([^,)\n]+)/);
  if (deleteMatch) return { kind: "delete", target: resolve(deleteMatch[1]) };

  const writeMatch = body.match(/open\s*\(\s*([^,\n]+),\s*["'][wa][^"']*["']/)
    ?? body.match(/(?:Path\s*\(\s*([^\n)]+)\s*\)\s*\.write_(?:text|bytes)|(?:fs\.)?(?:writeFileSync|appendFileSync)\s*\(\s*([^,\n]+))/);
  const writes = Boolean(writeMatch)
    || /\b(?:write_text|write_bytes|writeFileSync|appendFileSync)\s*\(/.test(body);
  if (!writes) return null;
  const target = resolve(writeMatch?.[1] ?? writeMatch?.[2]);
  const readsBeforeWrite = /(?:\.read\s*\(|read_text\s*\(|readFileSync\s*\(|\.replace\s*\()/.test(body);
  return { kind: readsBeforeWrite ? "edit" : "write", target };
}

function classifySimple(part: string): CommandAnalysis {
  const segment = simpleCommand(part);
  let kind = classifyToken(segment.token, segment.words, segment.headIndex);
  const args = segment.words.slice(segment.headIndex + 1);
  if (segment.token === "curl" && args.some((arg) => arg === "-o" || arg === "--output")) kind = "write";
  if (outputRedirectionTargets(part).length && kind !== "delete" && kind !== "edit") kind = "write";
  return { kind, segment };
}

function analyzeGroup(group: string): CommandAnalysis {
  const pipeline = splitTopLevel(group, "pipes").map(classifySimple);
  const first = pipeline[0] ?? { kind: "noise" as const, segment: null };
  // `sed/awk ... | grep/rg ...`：上游只是预处理，显式搜索阶段才是动作
  const searchStage = pipeline.find((item, index) => index > 0 && item.kind === "search");
  const firstToken = first.segment?.token ?? "";
  const hasMutation = pipeline.some(
    (item) => item.kind === "write" || item.kind === "edit" || item.kind === "delete",
  );
  if (/^(cat|sed|awk)$/.test(firstToken) && searchStage && !hasMutation) return searchStage;
  if (first.kind !== "exec" && first.kind !== "noise") return first;
  return pipeline.find((item, index) => index > 0 && item.kind !== "exec" && item.kind !== "noise") ?? first;
}

function analyzeCommand(command: string): CommandAnalysis {
  const cmd = unwrapShell(command);
  const inline = inlineScriptMutation(cmd);
  if (inline) return { kind: inline.kind, segment: null, inlineTarget: inline.target };
  const groups = splitTopLevel(shellPrelude(cmd), "groups").map(analyzeGroup);
  const use = groups.length ? groups : [{ kind: "noise" as const, segment: null }];
  return use.reduce((winner, item) => (RANK[item.kind] > RANK[winner.kind] ? item : winner), use[0]!);
}

export function classifyCommand(command: string): ToolKind {
  const winner = analyzeCommand(command).kind;
  return winner === "noise" ? "exec" : winner;
}

function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" ? (input as Record<string, unknown>) : {};
}

function commandOf(input: unknown): string {
  const v = asRecord(input).command;
  return typeof v === "string" ? v : "";
}

function isCommandTool(toolName: string): boolean {
  return COMMAND_TOOLS.test(String(toolName ?? "").toLowerCase());
}

export function toolKind(toolName: string, input: unknown): ToolKind {
  const name = String(toolName ?? "").toLowerCase();
  if (WRITE_TOOLS.test(name)) return "write";
  if (EDIT_TOOLS.test(name)) return "edit";
  if (DELETE_TOOLS.test(name)) return "delete";
  if (READ_TOOLS.test(name)) return "read";
  if (SEARCH_TOOLS.test(name)) return "search";
  if (IMAGE_TOOLS.test(name)) return "image";
  if (COMMAND_TOOLS.test(name)) return classifyCommand(commandOf(input));
  return "other";
}

const basename = (p: string): string => String(p ?? "").replace(/^['"]|['"]$/g, "").split(/[\\/]/).pop() ?? "";

/** 工具入参里直指的文件（Read / Write / Edit 都有） */
function fileOf(input: unknown): ToolFile | null {
  const rec = asRecord(input);
  const p = rec.file_path ?? rec.filePath ?? rec.path;
  return typeof p === "string" && p ? { path: p, label: basename(p) } : null;
}

function positionalArgs(args: readonly string[], optionsWithValue: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  let options = true;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (options && arg === "--") {
      options = false;
      continue;
    }
    if (options && arg.startsWith("-") && arg !== "-") {
      if (optionsWithValue.has(arg)) i += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

function lastOf<T>(list: readonly T[]): T | undefined {
  return list[list.length - 1];
}

function safeSingleTarget(raw: string | undefined): string | null {
  const path = raw?.trim();
  if (!path || path === "-" || path === "/dev/null") return null;
  if (/[$*?[\]{}<>|&;]/.test(path)) return null;
  return path;
}

function targetFromSimple(segment: SimpleCommand, kind: ClassifiedKind): string | null {
  const args = segment.words.slice(segment.headIndex + 1);
  const token = segment.token;
  if (kind === "write") {
    const redirected = outputRedirectionTargets(segment.text)
      .map(safeSingleTarget)
      .filter((x): x is string => Boolean(x));
    if (redirected.length === 1) return redirected[0] ?? null;
    if (token === "curl") {
      const index = args.findIndex((arg) => arg === "-o" || arg === "--output");
      return safeSingleTarget(index >= 0 ? args[index + 1] : undefined);
    }
    if (token === "cp" || token === "install") return safeSingleTarget(lastOf(positionalArgs(args)));
    if (token === "tee" || token === "touch" || token === "mkdir") {
      const targets = positionalArgs(args);
      return targets.length === 1 ? safeSingleTarget(targets[0]) : null;
    }
  }
  if (kind === "edit") {
    if (token === "sed") return safeSingleTarget(lastOf(args));
    if (token === "perl") return safeSingleTarget(lastOf(positionalArgs(args)));
    if (token === "mv" || token === "ln") return safeSingleTarget(lastOf(positionalArgs(args)));
    if (token === "chmod") {
      const targets = positionalArgs(args).slice(1);
      return targets.length === 1 ? safeSingleTarget(targets[0]) : null;
    }
    if (token === "patch" || token === "apply_patch") return safeSingleTarget(positionalArgs(args)[0]);
  }
  if (kind === "delete") {
    const targets = positionalArgs(args);
    return targets.length === 1 ? safeSingleTarget(targets[0]) : null;
  }
  if (kind !== "read") return null;

  if (token === "sed") return safeSingleTarget(lastOf(args));
  if (token === "awk" || token === "jq") {
    const targets = positionalArgs(args).slice(1);
    return targets.length === 1 ? safeSingleTarget(targets[0]) : null;
  }
  const targets = positionalArgs(args, new Set(["-n", "--lines", "-c", "--bytes"]));
  return targets.length === 1 ? safeSingleTarget(targets[0]) : null;
}

/** 从 shell 命令恢复一个静态可证明的文件目标；多目标 / glob / 变量不猜 */
export function commandFile(command: string): ToolFile | null {
  const analysis = analyzeCommand(command);
  const selectedIsPiped = analysis.segment != null
    && splitTopLevel(shellPrelude(unwrapShell(command)), "groups").some((group) => {
      const pipeline = splitTopLevel(group, "pipes");
      return pipeline.length > 1 && pipeline.includes(analysis.segment?.text ?? "");
    });
  if (selectedIsPiped) return null;
  const raw = safeSingleTarget(analysis.inlineTarget)
    ?? (analysis.segment ? targetFromSimple(analysis.segment, analysis.kind) : null);
  return raw ? { path: raw, label: basename(raw) } : null;
}

/** 搜索行显示「搜索 <模式>」；抽不出模式就返回 null，不拿字面量 `.` 顶上 */
export function searchPattern(_toolName: string, input: unknown): string | null {
  const rec = asRecord(input);
  const direct = rec.pattern ?? rec.query;
  if (typeof direct === "string" && direct) return direct;
  const analysis = analyzeCommand(commandOf(input));
  const segment = analysis.kind === "search" ? analysis.segment : null;
  if (!segment) return null;
  const head = segment.token;
  const toks = segment.words.slice(segment.headIndex + 1);
  if (/^(ls|tree)$/.test(head)) return positionalArgs(toks)[0] || null;
  if (/^(which|locate)$/.test(head)) return positionalArgs(toks)[0] ?? null;
  if (!/^(find|fd|grep|rg|egrep)$/.test(head)) return null;
  if (/^(find|fd)$/.test(head)) {
    for (let i = 0; i < toks.length - 1; i += 1) {
      const flag = toks[i];
      const value = toks[i + 1];
      if (flag && value && /^-(i?name|i?path|regex)$/.test(flag)) return value;
    }
    const first = toks[0];
    return head === "fd" && first && !first.startsWith("-") ? first : null;
  }
  for (let i = 0; i < toks.length; i += 1) {
    const tok = toks[i];
    if (!tok) continue;
    const next = toks[i + 1];
    if (/^(-e|--regexp)$/.test(tok) && next) return next;
    if (tok === "--files") {
      const globIndex = toks.findIndex((value) => value === "-g" || value === "--glob");
      return globIndex >= 0 ? (toks[globIndex + 1] ?? null) : null;
    }
    if (/^(-g|--glob|-t|--type|-A|-B|-C|-m|--max-count|--include|--exclude|--exclude-dir)$/.test(tok)) {
      i += 1;
      continue;
    }
    if (tok.startsWith("-")) continue;
    return tok;
  }
  return null;
}

/** 一条命令显示成一行时留哪一截：去掉 heredoc 开启标记和紧跟的孤立 `-` */
export function commandHeadline(command: string): string {
  const first = String(command ?? "").split("\n")[0] ?? "";
  const stripped = first
    .replace(/\s*<<-?\s*(['"]?)[A-Za-z_][A-Za-z0-9_]*\1\s*$/, "")
    .replace(/\s+-\s*$/, "")
    .trim();
  return stripped || first.trim();
}

/** 行标题：description 优先，其次命令 / 搜索模式，最后工具名 */
export function toolTitle(toolName: string, input: unknown): string {
  const rec = asRecord(input);
  if (typeof rec.description === "string" && rec.description) return rec.description;
  const cmd = commandOf(input);
  if (cmd) return commandHeadline(unwrapShell(cmd));
  const pattern = rec.pattern ?? rec.query;
  if (typeof pattern === "string" && pattern) return pattern;
  return String(toolName ?? "");
}

function isRawCommandTitle(toolName: string, input: unknown): boolean {
  return isCommandTool(toolName) && !asRecord(input).description;
}

function countedLines(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** 改动量：按入参里的正文行数统计；数不出来返回 undefined（不显示 +0 −0） */
export function diffStat(toolName: string, input: unknown): ToolDelta | undefined {
  const name = String(toolName ?? "").toLowerCase();
  const rec = asRecord(input);
  const carried = rec.od_diff_stat;
  if (carried && typeof carried === "object") {
    const added = countedLines((carried as Record<string, unknown>).added);
    const removed = countedLines((carried as Record<string, unknown>).removed);
    if (added != null && removed != null) return { added, removed };
    return undefined;
  }
  if ((name === "write" || name === "write_file") && typeof rec.content === "string") {
    return { added: rec.content.split("\n").length, removed: 0 };
  }
  if (name === "edit" && typeof rec.old_string === "string") {
    const next = typeof rec.new_string === "string" ? rec.new_string : "";
    return { added: next.split("\n").length, removed: rec.old_string.split("\n").length };
  }
  if ((name === "multiedit" || name === "multi_edit") && Array.isArray(rec.edits)) {
    let added = 0;
    let removed = 0;
    let found = false;
    for (const edit of rec.edits) {
      if (!edit || typeof edit !== "object") continue;
      const e = edit as Record<string, unknown>;
      const oldStr = e.old_string ?? e.oldString;
      const newStr = e.new_string ?? e.newString;
      if (typeof oldStr !== "string" && typeof newStr !== "string") continue;
      found = true;
      added += typeof newStr === "string" ? newStr.split("\n").length : 0;
      removed += typeof oldStr === "string" ? oldStr.split("\n").length : 0;
    }
    if (found) return { added, removed };
  }
  return undefined;
}

export interface ToolDisplayFields {
  kind: ToolKind;
  title: string;
  rawTitle: boolean;
  file?: ToolFile;
  command?: string;
  pattern?: string;
  delta?: ToolDelta;
}

/** 从工具名与输入派生出工具行需要的全部展示字段 */
export function deriveToolFields(name: string, input: unknown): ToolDisplayFields {
  const kind = toolKind(name, input);
  const command = isCommandTool(name) ? commandOf(input) : "";
  const file = fileOf(input) ?? (command ? commandFile(command) : null);
  const pattern = kind === "search" ? searchPattern(name, input) : null;
  const delta = diffStat(name, input);
  return {
    kind,
    title: toolTitle(name, input),
    rawTitle: isRawCommandTitle(name, input),
    ...(file ? { file } : {}),
    ...(command ? { command } : {}),
    ...(pattern ? { pattern } : {}),
    ...(delta ? { delta } : {}),
  };
}

/** 实时事件与历史事件共用的 ToolCall 构造入口，保证两条路的展示字段一致 */
export function createToolCall(
  id: string,
  name: string,
  input: unknown,
  status: ToolCall["status"] = "running",
): ToolCall {
  return {
    id,
    name,
    summary: summarizeToolInput(input),
    input: formatToolInput(input),
    anchor: anchorFromToolInput(input),
    status,
    ...deriveToolFields(name, input),
  };
}

/** 长文件名省略：后缀永远可见，省的是主名（与 OpenDesign 一致） */
export function elideFileName(name: string, max = 28): string {
  const raw = String(name ?? "");
  if (raw.length <= max) return raw;
  const dot = raw.lastIndexOf(".");
  const ext = dot > 0 ? raw.slice(dot) : "";
  const keepExt = ext.length > 0 && ext.length <= 8 ? ext : "";
  const head = Math.max(1, max - keepExt.length - 1);
  return `${raw.slice(0, head)}…${keepExt}`;
}

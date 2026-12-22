import { isTurnAnchor } from "../../../narration";
import type { ChatMessage, ToolCall } from "../../../types";

/** 一轮运行中的一步（由本轮工具调用推导，供构建预览的步骤流与光标说明使用） */
export interface RunStep {
  /** tool_use id：跨重渲染稳定，列表按它作 key */
  id: string;
  /** 动作标题（与对话里的工具称呼一致，如「写入」「运行」） */
  title: string;
  /** 作用对象（文件名、命令第一行等），没有时为 null */
  target: string | null;
  /** 本步写入 HTML 的最后一段可见文字：构建预览据此定位光标 */
  anchor: string | null;
}

/** 文件写入类工具：对象取文件名，不显示整条路径 */
const FILE_TOOLS = new Set(["write", "write_file", "create_file", "edit", "multiedit", "notebookedit"]);

const TITLES: Record<string, string> = {
  write: "写入",
  write_file: "写入",
  create_file: "写入",
  edit: "编辑",
  multiedit: "编辑",
  notebookedit: "编辑",
  read: "读取",
  read_file: "读取",
  bash: "运行",
  shell: "运行",
  run_command: "运行",
  grep: "搜索",
  glob: "搜索",
  search: "搜索",
  websearch: "搜索",
  web_search: "搜索",
  webfetch: "请求",
  fetch: "请求",
};

function titleFor(name: string): string {
  const key = name.trim().toLowerCase();
  return TITLES[key] ?? name;
}

function targetFor(name: string, summary: string): string | null {
  const trimmed = summary.trim();
  if (!trimmed) return null;
  if (FILE_TOOLS.has(name.trim().toLowerCase())) {
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || trimmed;
  }
  // 命令取第一行：多行脚本或管道的第一行才说明它在做什么
  const firstLine = trimmed.split("\n")[0]?.trim() ?? "";
  return firstLine || null;
}

/** 一步的展示文案：标题 + 对象（构建预览的步骤流与光标说明共用） */
export function stepText(step: RunStep): string {
  return step.target ? `${step.title} ${step.target}` : step.title;
}

function toStep(tool: ToolCall): RunStep {
  return {
    id: tool.id,
    title: titleFor(tool.name),
    target: targetFor(tool.name, tool.summary),
    anchor: tool.anchor ?? null,
  };
}

/**
 * 本轮（最近一个回合起点之后）的工具调用，按发生顺序排列。
 * 纯函数：画布不需要额外接线，流式到达的 tool_use 会立即出现在步骤流里。
 */
export function runSteps(messages: ChatMessage[]): RunStep[] {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isTurnAnchor(messages[i])) {
      start = i + 1;
      break;
    }
  }
  const steps: RunStep[] = [];
  for (let i = start; i < messages.length; i += 1) {
    const tool = messages[i].tool;
    if (!tool) continue;
    steps.push(toStep(tool));
  }
  return steps;
}

/** 当前回合是否已进入生产轮（规划轮结束的 phase 分界出现后为 true） */
export function turnInProduction(messages: ChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isTurnAnchor(messages[i])) break;
    if (messages[i].phase === "production") return true;
  }
  return false;
}

/** 本轮开始的时刻（发送时刻或重试重开的时刻）；没有记录时为 null */
export function turnStartedAt(messages: ChatMessage[]): number | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (isTurnAnchor(message)) return message.startedAt ?? null;
  }
  return null;
}

/**
 * 判断原型文件是否由本轮写入：mtime 不早于本轮开始（留 1 秒余量，抹平文件系统精度）。
 * 上一轮留下的页面不会在本轮运行中抢走构建预览。
 */
export function writtenThisTurn(mtimeMs: number, startedAt: number | null): boolean {
  if (startedAt === null) return true;
  return mtimeMs >= startedAt - 1000;
}

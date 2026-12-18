import { Channel, invoke } from "@tauri-apps/api/core";
import type { AgentCatalog, AgentChannel, ChatMessage, Device, ProjectKind } from "../types";
import { settleNarration } from "../narration";
import { formatToolInput, summarizeToolInput } from "../toolSummary";
import type { DaemonEvent } from "./events";

export type ProjectStatus = "draft" | "generated";

/** daemon 项目命令返回的记录（Rust `ProjectRecord` 的镜像） */
export interface ProjectRecord {
  id: string;
  name: string;
  kind: ProjectKind;
  status: ProjectStatus;
  device: Device;
  createdAt: number;
  updatedAt: number;
}

/** 局部更新：未提供的字段保持不变 */
export interface ProjectPatch {
  name?: string;
  kind?: ProjectKind;
  status?: ProjectStatus;
  device?: Device;
}

/** 持久化的有序事件（Rust `StoredEvent` 的镜像） */
type StoredEvent =
  | { type: "text"; text: string }
  /** startedAt：第一段思考的时刻；updatedAt：最后一次活动的时刻（旧数据没有） */
  | { type: "thinking"; text: string; startedAt?: number; updatedAt?: number }
  | { type: "tool_use"; id: string; name: string; input: unknown; startedAt?: number }
  /** finishedAt：工具结束的时刻（旧数据没有） */
  | { type: "tool_result"; toolUseId: string; isError: boolean; content: string; finishedAt?: number }
  | { type: "done" };

/** daemon `list_messages` 返回的单条消息（Rust `HistoryMessage` 的镜像） */
interface StoredMessage {
  role: ChatMessage["role"];
  /** assistant 消息所属的 agent；user 消息为 null */
  agent: AgentChannel | null;
  content: string;
  /** 仅包含工具调用的助手消息才有：按顺序排列的文字片段与工具事件 */
  events: StoredEvent[] | null;
  /** 写入时刻（毫秒）：用户消息为发送时刻，助手消息为本轮结束时刻 */
  createdAt: number;
}

export interface ChatResponse {
  content: string;
  agent?: AgentChannel;
  /** cancelled：用户停止，content 为已生成的部分内容 */
  status?: "succeeded" | "failed" | "cancelled";
  artifactPaths?: string[];
}

export interface ChatOptions {
  /** 所属项目 ID：后端据此隔离工作目录，并按 (项目, agent) 续传会话 */
  projectId: string;
  agent?: AgentChannel;
  /** 模型 ID；`default` 或不传表示由 CLI 决定 */
  model?: string;
  /** 推理强度；`default` 或不传表示由 CLI 决定 */
  effort?: string;
}

/**
 * 调用 daemon 的 `chat` 命令：
 * - 事件通过 Tauri `Channel` 实时回调给 `onEvent`（start / agent* / error / end）
 * - invoke 在整轮结束时 resolve（运行期失败通过 error + end 事件表达）
 * - model / effort 由 daemon 按渠道目录校验，不在目录内会直接失败
 */
export async function chat(
  message: string,
  options: ChatOptions,
  onEvent?: (event: DaemonEvent) => void,
): Promise<ChatResponse> {
  const channel = new Channel<DaemonEvent>();
  channel.onmessage = (event) => onEvent?.(event);
  return await invoke<ChatResponse>("chat", {
    projectId: options.projectId,
    message,
    agent: options.agent,
    model: options.model,
    effort: options.effort,
    channel,
  });
}

/** 停止某个项目正在运行的 agent；返回是否确实有正在运行的任务 */
export function stopChat(projectId: string): Promise<boolean> {
  return invoke<boolean>("stop_chat", { projectId });
}

/** 读取全部项目（按创建时间倒序） */
export function listProjects(): Promise<ProjectRecord[]> {
  return invoke<ProjectRecord[]>("list_projects");
}

/** 新建草稿项目，ID 由后端生成 */
export function createProject(name: string): Promise<ProjectRecord> {
  return invoke<ProjectRecord>("create_project", { name });
}

/** 更新项目的部分字段，`updatedAt` 由后端刷新 */
export function updateProject(id: string, patch: ProjectPatch): Promise<ProjectRecord> {
  return invoke<ProjectRecord>("update_project", { id, patch });
}

/**
 * 把一条已保存消息还原成界面上的消息列表。
 * 带工具事件的助手消息按事件顺序拆成文字气泡和工具行，与运行时的显示一致；
 * 没有收到结果的工具（例如运行被停止）视为已结束。
 */
function toChatMessages(row: StoredMessage): ChatMessage[] {
  const events = row.events;
  if (!events || row.role !== "assistant" || !events.some((event) => event.type !== "text")) {
    return [{ role: row.role, text: row.content }];
  }
  const messages: ChatMessage[] = [];
  // 完成标记之前的文字是过程叙述（收进执行壳），之后的是结论；与实时显示的规则一致
  let doneSeen = false;
  for (const event of events) {
    if (event.type === "text") {
      if (event.text) messages.push({ role: "assistant", text: event.text, narration: !doneSeen });
    } else if (event.type === "done") {
      doneSeen = true;
    } else if (event.type === "thinking") {
      if (event.text) {
        messages.push({
          role: "assistant",
          text: "",
          thinking: event.text,
          startedAt: event.startedAt,
          updatedAt: event.updatedAt,
        });
      }
    } else if (event.type === "tool_use") {
      messages.push({
        role: "assistant",
        text: "",
        tool: {
          id: event.id,
          name: event.name,
          summary: summarizeToolInput(event.input),
          input: formatToolInput(event.input),
          status: "running",
        },
        startedAt: event.startedAt,
      });
    } else {
      const target = messages.find((m) => m.tool?.id === event.toolUseId);
      if (target?.tool) {
        target.tool = {
          ...target.tool,
          status: event.isError ? "error" : "done",
          output: event.content,
        };
        // 工具结束的时刻：缺失（旧数据）时不写，界面就不显示这个工具的秒数
        if (event.finishedAt !== undefined) target.updatedAt = event.finishedAt;
      }
    }
  }
  for (const message of messages) {
    if (message.tool?.status === "running") {
      message.tool = { ...message.tool, status: "done" };
    }
  }
  // 没有完成标记：与实时一样，最后一个过程消息之后的文字是结论
  return doneSeen ? messages : settleNarration(messages);
}

/** 读取某个项目对话的全部已保存消息（按时间顺序） */
export async function listMessages(projectId: string): Promise<ChatMessage[]> {
  const rows = await invoke<StoredMessage[]>("list_messages", { projectId });
  return rows.flatMap((row, index) => {
    if (row.role !== "user") return toChatMessages(row);
    // 用户消息的时刻是发送时刻；紧随其后的回复的时刻是本轮结束，二者之差即整轮的「用时」。
    // 没有回复（失败或未完成）的一轮不设置发送时刻，界面就不显示执行壳
    const reply = rows[index + 1];
    if (reply?.role !== "assistant") return toChatMessages(row);
    return [{ role: "user", text: row.content, startedAt: row.createdAt, updatedAt: reply.createdAt }];
  });
}

/** 读取某个渠道可选的模型与推理强度（daemon 实时读取本机 CLI，失败时回退内置列表） */
export function agentCatalog(agent: AgentChannel): Promise<AgentCatalog> {
  return invoke<AgentCatalog>("agent_catalog", { agent });
}

import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AgentCatalog,
  AgentChannel,
  AgentDetection,
  ChatAttachment,
  ChatCommentAttachment,
  ChatMessage,
  ChatMessageFeedback,
  ChatMode,
  Device,
  LinkedDirContext,
  PreviewComment,
  LocalUserProfile,
  PreviewCommentInput,
  PreviewCommentStatus,
  ProjectKind,
  ProjectMetadata,
  ProjectVisibility,
  ReferenceProject,
} from "../types";
import { pinPlan, settleNarration } from "../narration";
import { hasQuestionFormContent } from "../questionForm";
import { createToolCall } from "../toolDisplay";
import type { DaemonEvent } from "./events";

export type ProjectStatus = "draft" | "generated";

/** daemon 项目命令返回的记录（Rust `ProjectRecord` 的镜像） */
export interface ProjectRecord {
  id: string;
  name: string;
  kind: ProjectKind;
  status: ProjectStatus;
  device: Device;
  /** 项目类型：普通对话或原型项目 */
  mode: ChatMode;
  /** 所属工作空间 */
  workspaceId: string;
  /** 项目可见性：personal 仅自己可见，team 共享到当前团队空间 */
  workspaceVisibility: ProjectVisibility;
  /** 本地工作目录（后端校验后的真实路径） */
  linkedDirs: string[];
  /** 工作目录的来源上下文（project / local-code + label） */
  linkedDirContexts: LinkedDirContext[];
  /** 是否有进行中的回合（后端按 LiveRuns 计算） */
  running: boolean;
  /** 原型项目元数据 */
  metadata: ProjectMetadata;
  createdAt: number;
  updatedAt: number;
}

/** 局部更新：未提供的字段保持不变 */
export interface ProjectPatch {
  name?: string;
  kind?: ProjectKind;
  status?: ProjectStatus;
  device?: Device;
  /** 整组替换工作目录；后端会校验，失败时返回错误信息 */
  linkedDirs?: string[];
  /** 整组替换关联目录上下文（项目引用 / 本地代码）；后端会校验并同步 linkedDirs */
  linkedDirContexts?: LinkedDirContext[];
  /** 整组替换原型项目元数据 */
  metadata?: ProjectMetadata;
}

/** 持久化的有序事件（Rust `StoredEvent` 的镜像） */
type StoredEvent =
  | { type: "text"; text: string }
  /** startedAt：第一段思考的时刻；updatedAt：最后一次活动的时刻（旧数据没有） */
  | { type: "thinking"; text: string; startedAt?: number; updatedAt?: number }
  | { type: "tool_use"; id: string; name: string; input: unknown; startedAt?: number }
  /** finishedAt：工具结束的时刻（旧数据没有） */
  | { type: "tool_result"; toolUseId: string; isError: boolean; content: string; finishedAt?: number }
  | { type: "done" }
  /** 原型两轮机制：规划轮进入生产轮的分界 */
  | { type: "phase"; phase: "production" }
  /** 失败记录的最后一条：本轮的失败原因 */
  | { type: "error"; message: string }
  | { type: "stopped" };

/** daemon `open_chat` 返回的单条消息（Rust `HistoryMessage` 的镜像） */
interface StoredMessage {
  /** 对话内序号：保存反馈 / 重试发送失败的用户消息时使用 */
  seq: number;
  role: ChatMessage["role"];
  /** assistant 消息所属的 agent；user 消息为 null */
  agent: AgentChannel | null;
  content: string;
  /** 仅包含工具调用的助手消息才有：按顺序排列的文字片段与工具事件 */
  events: StoredEvent[] | null;
  /** 写入时刻（毫秒）：用户消息为发送时刻，助手消息为本轮结束时刻 */
  createdAt: number;
  /** 用户消息随附的附件；助手消息与没有附件的消息为空数组 */
  attachments?: ChatAttachment[] | null;
  /** 用户消息随附的原型评论上下文 */
  commentAttachments?: ChatCommentAttachment[] | null;
  /** 用户消息在启动回合前发送失败（C-45） */
  sendFailed?: boolean;
  sendError?: string | null;
  /** 助手回复的赞 / 踩反馈（C-19） */
  feedback?: ChatMessageFeedback | null;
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
  /** 重试上一轮失败的回合：沿用已记录的用户消息，不再重复写入 */
  retry?: boolean;
  /** 重试发送失败的用户消息（C-45）：清掉失败标记并沿用该条用户消息的序号 */
  retryFailedSeq?: number | null;
  /** 随消息发送的附件（已复制进工作目录，按用户选择的顺序排列） */
  attachments?: ChatAttachment[];
  /** 随消息发送的原型评论上下文（硬范围修改目标） */
  commentAttachments?: ChatCommentAttachment[];
  /** 发送模式：不传或 `chat` 为普通对话，`prototype` 走原型生成 */
  mode?: ChatMode;
  /** 全局规则：注入系统提示词（空值不传） */
  instructions?: string;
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
    retry: options.retry,
    retryFailedSeq: options.retryFailedSeq ?? null,
    attachments: options.attachments ?? [],
    commentAttachments: options.commentAttachments ?? [],
    mode: options.mode ?? "chat",
    instructions: options.instructions ?? "",
    channel,
  });
}

/** 拖拽路径中属于文件夹的项：先询问后端，避免把文件夹当附件导入（C-33） */
export function attachmentPathDirectories(paths: string[]): Promise<string[]> {
  return invoke<string[]>("attachment_path_directories", { paths });
}

/**
 * 把磁盘上的文件复制进项目工作目录，返回附件（选择器与拖拽）。
 * `dir` 为相对工作目录的子目录（C-43，文件面板上传到当前文件夹）；缺省写入根目录。
 */
export function importAttachmentPaths(
  projectId: string,
  paths: string[],
  dir?: string | null,
): Promise<ChatAttachment[]> {
  return invoke<ChatAttachment[]>("import_attachment_paths", { projectId, paths, dir: dir ?? null });
}

/**
 * 保存粘贴进来的字节（没有磁盘路径）。字节以原始请求体发送，
 * 项目与文件名放在请求头中；文件名必须是 ASCII（请求头的限制）。
 */
export function importAttachmentBytes(projectId: string, fileName: string, bytes: Uint8Array): Promise<ChatAttachment> {
  return invoke<ChatAttachment>("import_attachment_bytes", bytes, {
    headers: { "x-project-id": projectId, "x-file-name": fileName },
  });
}

const workspaceDirs = new Map<string, Promise<string>>();

/** 项目工作目录的绝对路径（按项目缓存），用来拼出附件缩略图的地址 */
export function attachmentWorkspaceDir(projectId: string): Promise<string> {
  let dir = workspaceDirs.get(projectId);
  if (!dir) {
    dir = invoke<string>("attachment_workspace_dir", { projectId });
    // 失败时不缓存，下次还能重试
    dir.catch(() => workspaceDirs.delete(projectId));
    workspaceDirs.set(projectId, dir);
  }
  return dir;
}

/** 记录一条在启动回合前发送失败的用户消息（C-45），返回消息序号；重试再次失败时传 `seq` 更新原因 */
export function recordFailedSend(
  projectId: string,
  message: string,
  error: string,
  attachments: ChatAttachment[] = [],
  seq?: number | null,
  commentAttachments: ChatCommentAttachment[] = [],
): Promise<number> {
  return invoke<number>("record_failed_send", {
    projectId,
    message,
    error,
    attachments,
    commentAttachments,
    seq: seq ?? null,
  });
}

/** 保存或清除助手回复完成行的反馈（C-19） */
export function setMessageFeedback(
  projectId: string,
  seq: number,
  feedback: ChatMessageFeedback | null,
): Promise<void> {
  return invoke<void>("set_message_feedback", { projectId, seq, feedback });
}

/** 输入区移除未发送附件时清理磁盘文件（C-46）；已被消息引用的由后端保留并返回 false */
export function deleteAttachment(projectId: string, path: string): Promise<boolean> {
  return invoke<boolean>("delete_attachment", { projectId, path });
}

/** 停止某个项目正在运行的 agent；返回是否确实有正在运行的任务 */
export function stopChat(projectId: string): Promise<boolean> {
  return invoke<boolean>("stop_chat", { projectId });
}

/**
 * 运行中追加指令（C-13）：把一条用户消息写进正在运行的 CLI stdin，不中断当前回合。
 * 返回是否已送达；`false` 表示当前没有可写入的运行中 stdin（由调用方回退到停止后重发）。
 */
export function steerChat(
  projectId: string,
  message: string,
  attachments: ChatAttachment[] = [],
  commentAttachments: ChatCommentAttachment[] = [],
): Promise<boolean> {
  return invoke<boolean>("steer_chat", { projectId, message, attachments, commentAttachments });
}

/** 列出某个项目（可限定文件）的原型注释，按排序键从新到旧 */
export function listPreviewComments(
  projectId: string,
  filePath?: string | null,
): Promise<PreviewComment[]> {
  return invoke<PreviewComment[]>("list_preview_comments", {
    projectId,
    filePath: filePath ?? null,
  });
}

/**
 * 新建或编辑一条原型注释。
 * `author` 是当前本地用户档案：新建评论时后端写入作者快照，编辑时保留原作者。
 */
export function savePreviewComment(
  projectId: string,
  comment: PreviewCommentInput,
  author?: LocalUserProfile | null,
): Promise<PreviewComment> {
  return invoke<PreviewComment>("save_preview_comment", {
    projectId,
    comment,
    author: author ?? null,
  });
}

/** 本地用户修改昵称 / 头像后，同步更新历史评论的作者快照 */
export function syncPreviewCommentAuthor(author: LocalUserProfile): Promise<number> {
  return invoke<number>("sync_preview_comment_author", { author });
}

/** 删除一条原型注释 */
export function deletePreviewComment(projectId: string, id: string): Promise<boolean> {
  return invoke<boolean>("delete_preview_comment", { projectId, id });
}

/** 更新注释状态（open / attached / applying / needs_review / resolved / failed） */
export function setPreviewCommentStatus(
  projectId: string,
  id: string,
  status: PreviewCommentStatus,
): Promise<boolean> {
  return invoke<boolean>("set_preview_comment_status", { projectId, id, status });
}

/** 读取指定工作空间的项目（按创建时间倒序） */
export function listProjects(workspaceId: string): Promise<ProjectRecord[]> {
  return invoke<ProjectRecord[]>("list_projects", { workspaceId });
}

/** 新建草稿项目，ID 由后端生成；`mode` 决定项目类型，`linkedDirs` 可一并保存欢迎区选好的工作目录 */
export function createProject(
  workspaceId: string,
  name: string,
  mode: ChatMode = "chat",
  linkedDirs: string[] = [],
  metadata: ProjectMetadata = {},
  linkedDirContexts: LinkedDirContext[] = [],
): Promise<ProjectRecord> {
  return invoke<ProjectRecord>("create_project", {
    workspaceId,
    name,
    mode,
    linkedDirs,
    metadata,
    linkedDirContexts,
  });
}

/** 校验并规范化工作目录；新建项目前用于即时反馈非法目录 */
export function validateLinkedDirs(dirs: string[]): Promise<string[]> {
  return invoke<string[]>("validate_linked_dirs", { dirs });
}

/** 校验并规范化带来源的关联目录上下文（引用项目 / 本地代码） */
export function validateLinkedContexts(contexts: LinkedDirContext[]): Promise<LinkedDirContext[]> {
  return invoke<LinkedDirContext[]>("validate_linked_contexts", { contexts });
}

/** 列出指定工作空间内可引用的其它项目及其真实工作目录（物化托管目录、隐藏失效目录、排除当前项目） */
export function listReferenceProjects(
  workspaceId: string,
  currentProjectId?: string | null,
): Promise<ReferenceProject[]> {
  return invoke<ReferenceProject[]>("list_reference_projects", {
    workspaceId,
    currentProjectId: currentProjectId ?? null,
  });
}

/** 更新项目的部分字段，`updatedAt` 由后端刷新；项目必须属于指定工作空间 */
export function updateProject(
  workspaceId: string,
  id: string,
  patch: ProjectPatch,
): Promise<ProjectRecord> {
  return invoke<ProjectRecord>("update_project", { workspaceId, id, patch });
}

/** 复制项目（工作目录文件一并复制，不含对话）；不传名称时后端生成「原名 Copy」 */
export function duplicateProject(
  workspaceId: string,
  id: string,
  name?: string,
): Promise<ProjectRecord> {
  return invoke<ProjectRecord>("duplicate_project", { workspaceId, id, name: name ?? null });
}

/** 设置项目可见性（个人项目 / 团队项目）；项目必须属于指定工作空间 */
export function setProjectVisibility(
  workspaceId: string,
  id: string,
  visibility: ProjectVisibility,
): Promise<ProjectRecord> {
  return invoke<ProjectRecord>("set_project_visibility", { workspaceId, id, visibility });
}

/** 删除项目：对话与工作目录一并删除，不可恢复；项目必须属于指定工作空间 */
export function deleteProject(workspaceId: string, id: string): Promise<void> {
  return invoke<void>("delete_project", { workspaceId, id });
}

/** 最近使用过的工作目录（跨项目，最近的在前，最多 5 条） */
export function listRecentLinkedDirs(): Promise<string[]> {
  return invoke<string[]>("list_recent_linked_dirs");
}

/** 用户消息的附加字段：附件、发送失败状态与序号（没有时不带） */
function userFieldsOf(row: StoredMessage): {
  attachments?: ChatAttachment[];
  seq?: number;
  localId?: string;
  sendFailed?: boolean;
  sendError?: string;
} {
  return {
    ...(row.attachments && row.attachments.length > 0 ? { attachments: row.attachments } : {}),
    ...(row.commentAttachments && row.commentAttachments.length > 0
      ? { commentAttachments: row.commentAttachments }
      : {}),
    ...(typeof row.seq === "number" ? { seq: row.seq, localId: `user-${row.seq}` } : {}),
    ...(row.sendFailed ? { sendFailed: true, ...(row.sendError ? { sendError: row.sendError } : {}) } : {}),
  };
}

/** 助手回复的附加字段：序号与反馈（反馈只挂在最终的回复气泡上，由调用方挑选） */
function assistantMetaOf(row: StoredMessage): { seq?: number; feedback?: ChatMessageFeedback } {
  return {
    ...(typeof row.seq === "number" ? { seq: row.seq } : {}),
    ...(row.feedback ? { feedback: row.feedback } : {}),
  };
}

/** 是否是可展示完成行的最终助手回复（与 MessageList.isFinalReply 的口径一致） */
function isFinalReplyMessage(message: ChatMessage): boolean {
  return (
    message.role === "assistant" &&
    !message.tool &&
    message.thinking === undefined &&
    !message.error &&
    message.phase === undefined &&
    !message.narration &&
    message.text.trim().length > 0
  );
}

/**
 * 把一条已保存消息还原成界面上的消息列表。
 * 带工具事件的助手消息按事件顺序拆成文字气泡和工具行，与运行时的显示一致；
 * 没有收到结果的工具（例如运行被停止）视为已结束。
 */
function toChatMessages(row: StoredMessage): ChatMessage[] {
  const events = row.events;
  if (!events || row.role !== "assistant" || !events.some((event) => event.type !== "text")) {
    if (row.role === "user") {
      return [{ role: "user", text: row.content, createdAt: row.createdAt, ...userFieldsOf(row) }];
    }
    return [{ role: "assistant", text: row.content, createdAt: row.createdAt, ...assistantMetaOf(row) }];
  }
  const { seq, feedback } = assistantMetaOf(row);
  const messages: ChatMessage[] = [];
  // 完成标记之前的文字是过程叙述（收进执行壳），之后的是结论；与实时显示的规则一致
  let doneSeen = false;
  let failed: string | null = null;
  let stopped = false;
  for (const event of events) {
    if (event.type === "text") {
      if (event.text) {
        messages.push({
          role: "assistant",
          text: event.text,
          createdAt: row.createdAt,
          // 澄清问题表单是给用户填的可见内容，即使出现在完成标记之前也不收进执行壳
          narration: !doneSeen && !hasQuestionFormContent(event.text),
        });
      }
    } else if (event.type === "done") {
      doneSeen = true;
    } else if (event.type === "phase") {
      // 规划轮结束：把规划结论固定为 plan 气泡，插入生产轮分隔，并重置完成标记状态
      messages.splice(0, messages.length, ...pinPlan(messages));
      messages.push({ role: "assistant", text: "", phase: event.phase, createdAt: row.createdAt });
      doneSeen = false;
    } else if (event.type === "error") {
      // 失败记录：错误卡片位于本轮过程之后，可以重试
      failed = event.message;
    } else if (event.type === "stopped") {
      stopped = true;
    } else if (event.type === "thinking") {
      if (event.text) {
        messages.push({
          role: "assistant",
          text: "",
          thinking: event.text,
          createdAt: row.createdAt,
          startedAt: event.startedAt,
          updatedAt: event.updatedAt,
        });
      }
    } else if (event.type === "tool_use") {
      messages.push({
        role: "assistant",
        text: "",
        tool: createToolCall(event.id, event.name, event.input),
        createdAt: row.createdAt,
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
  // 回合被停止时，没有结果的工具是被中断的（中性显示）；其他情况下回合已结束，视为完成
  for (const message of messages) {
    if (message.tool?.status === "running") {
      message.tool = { ...message.tool, status: stopped ? "stopped" : "done" };
    }
  }
  // 失败的回合不做结论提升：过程保持原样，错误卡片接在其后（与实时显示一致）
  if (failed !== null) {
    messages.push({ role: "assistant", text: "", createdAt: row.createdAt, error: { message: failed, retryable: true } });
    return messages;
  }
  // 没有完成标记：与实时一样，最后一个过程消息之后的文字是结论
  const settled = doneSeen ? messages : settleNarration(messages);
  // 序号属于整条回复记录；反馈挂在最终的回复气泡上（完成行所在的那条）
  for (const message of settled) {
    if (seq !== undefined) message.seq = seq;
  }
  const final = [...settled].reverse().find(isFinalReplyMessage);
  if (final && feedback) final.feedback = feedback;
  return settled;
}

/** 读取某个项目对话的全部已保存消息（按时间顺序） */
/**
 * 把数据库里的消息列表还原成界面消息。
 * `live` 为真时，最后一条用户消息对应的回合仍在进行：它的发送时刻即计时起点。
 */
function toChatMessageList(rows: StoredMessage[], live: boolean): ChatMessage[] {
  let liveUser = -1;
  if (live) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].role === "user") {
        liveUser = i;
        break;
      }
    }
  }
  return rows.flatMap((row, index) => {
    if (row.role !== "user") {
      const messages = toChatMessages(row);
      // 错误卡片之后紧跟的回复，即为本轮（重试）结束的时刻：与实时的结束时刻一致
      const reply = rows[index + 1];
      const last = messages[messages.length - 1];
      if (last?.error && reply?.role === "assistant") last.updatedAt = reply.createdAt;
      return messages;
    }
    // 用户消息的时刻是发送时刻；紧随其后的回复的时刻是本轮结束，二者之差即整轮的「用时」。
    // 没有回复（失败或未完成）的一轮不设置发送时刻，界面就不显示执行壳；
    // 唯一例外是进行中的回合，它的执行壳需要从发送时刻开始计时
    const reply = rows[index + 1];
    if (reply?.role !== "assistant") {
      return index === liveUser
        ? [
            {
              role: "user",
              text: row.content,
              createdAt: row.createdAt,
              startedAt: row.createdAt,
              ...userFieldsOf(row),
            },
          ]
        : toChatMessages(row);
    }
    // 回合被停止：壳头显示「已停止」，结束时刻即停止时刻（与实时一致）
    const stopped = reply.events?.some((event) => event.type === "stopped") ?? false;
    return [
      {
        role: "user",
        text: row.content,
        ...userFieldsOf(row),
        createdAt: row.createdAt,
        startedAt: row.createdAt,
        updatedAt: reply.createdAt,
        ...(stopped ? { stopped: true } : {}),
      },
    ];
  });
}

/** `open_chat` 的返回：全部消息，以及进行中回合已经发出的事件（按顺序） */
interface OpenChatResponse {
  messages: StoredMessage[];
  liveEvents: DaemonEvent[];
  live: boolean;
}

/** 打开项目对话的结果 */
export interface OpenedChat {
  messages: ChatMessage[];
  /** 进行中回合已经发出的事件：需要先按顺序回放，之后收到的事件经由 `onEvent` 实时推送 */
  liveEvents: DaemonEvent[];
  /** 是否有进行中的回合（页面重载后仍在运行的那一轮） */
  live: boolean;
}

/**
 * 打开项目的对话（C-09 断线重连）：返回历史消息；若回合仍在进行，接管它的事件，
 * 之后的事件经由 `onEvent` 实时回调。页面重载后，旧的订阅已失效，靠这里重新订阅。
 */
export async function openChat(projectId: string, onEvent: (event: DaemonEvent) => void): Promise<OpenedChat> {
  const channel = new Channel<DaemonEvent>();
  channel.onmessage = (event) => onEvent(event);
  const res = await invoke<OpenChatResponse>("open_chat", { projectId, channel });
  return {
    messages: toChatMessageList(res.messages, res.live),
    liveEvents: res.liveEvents,
    live: res.live,
  };
}

/** 单个原型文件（Rust `PrototypeFile` 的镜像） */
export interface PrototypeFile {
  /** 绝对路径（asset 协议预览用） */
  path: string;
  /** 相对工作目录的 POSIX 路径，例如 `pages/login.html` */
  relativePath: string;
  name: string;
  size: number;
  mtimeMs: number;
  /** html / css / js / json / image / font / markdown / text / binary */
  kind: string;
  mime: string;
  manifest?: ArtifactManifest;
}

/** `.artifact.json` sidecar 的常用字段 */
export interface ArtifactManifest {
  kind?: string;
  title?: string;
  entry?: string;
  renderer?: string;
  status?: string;
  exports?: string[];
  primary?: boolean | string;
  supportingFiles?: string[];
  metadata?: unknown;
  [key: string]: unknown;
}

/** 原型项目状态：入口 + 文件列表 + 跨文件 revision */
export interface PrototypeProject {
  entry: PrototypeFile | null;
  files: PrototypeFile[];
  revision: string;
}

/** 截取主窗口 WebView 当前画面，返回 PNG data URL（预览截图用） */
export function captureWebview(): Promise<string> {
  return invoke<string>("capture_webview");
}

/** 扫描原型项目：入口、文件列表与 revision */
export function prototypeProject(
  projectId: string,
  entryFile?: string | null,
): Promise<PrototypeProject> {
  return invoke<PrototypeProject>("prototype_project", {
    projectId,
    entryFile: entryFile ?? null,
  });
}

/** 读取指定文件（缺省为入口文件）的源码文本；不存在时为 null，超过 2 MB 时返回错误 */
export function prototypeSource(projectId: string, file?: string | null): Promise<string | null> {
  return invoke<string | null>("prototype_source", { projectId, file: file ?? null });
}

/** 新建（或覆盖）一个原型文本文件 */
export function prototypeFileCreate(
  projectId: string,
  file: string,
  content = "",
): Promise<PrototypeProject> {
  return invoke<PrototypeProject>("prototype_file_create", { projectId, file, content });
}

/** 手动编辑保存：写回 HTML 并生成一条 manual 版本；磁盘内容与 expectedSource 不一致时拒绝覆盖 */
export function prototypeFileWrite(
  projectId: string,
  file: string,
  content: string,
  label: string,
  expectedSource?: string | null,
): Promise<ProjectFileVersion> {
  return invoke<ProjectFileVersion>("prototype_file_write", {
    projectId,
    file,
    content,
    label,
    expectedSource: expectedSource ?? null,
  });
}

/** 重命名原型文件，并同步 manifest 引用 */
export function prototypeFileRename(
  projectId: string,
  from: string,
  to: string,
): Promise<PrototypeProject> {
  return invoke<PrototypeProject>("prototype_file_rename", { projectId, from, to });
}

/** 上传外部文件到项目（缺省放到 assets/） */
export function prototypeFileUpload(
  projectId: string,
  sourcePath: string,
  targetPath?: string | null,
): Promise<PrototypeProject> {
  return invoke<PrototypeProject>("prototype_file_upload", {
    projectId,
    sourcePath,
    targetPath: targetPath ?? null,
  });
}

/** 删除原型文件及其 sidecar */
export function prototypeFileDelete(projectId: string, file: string): Promise<PrototypeProject> {
  return invoke<PrototypeProject>("prototype_file_delete", { projectId, file });
}

/** 原型 HTML 文件的版本来源 */
export type ProjectFileVersionSource = "ai" | "manual" | "restore" | "sync";

/** 单个历史版本的元数据（Rust `FileVersion` 的镜像） */
export interface ProjectFileVersion {
  id: string;
  fileName: string;
  version: number;
  label: string;
  /** 创建时刻（毫秒时间戳） */
  createdAt: number;
  source: ProjectFileVersionSource;
  /** 生成该版本的提示词（基线版本或早期版本可能没有） */
  prompt: string | null;
  promptSource?: string;
  /** 回退版本记录：回退自哪个版本 */
  restoreFromVersionId?: string;
  size: number;
  mime: string;
  kind: string;
  /** 是否是当前工作文件对应的版本 */
  current: boolean;
}

/** 单个版本的元数据与完整 HTML 内容 */
export interface ProjectFileVersionContent {
  version: ProjectFileVersion;
  content: string;
}

/** 列出某个原型 HTML 文件的历史版本（按时间从旧到新） */
export function prototypeVersions(projectId: string, file: string): Promise<ProjectFileVersion[]> {
  return invoke<ProjectFileVersion[]>("prototype_versions", { projectId, file });
}

/** 读取某个历史版本的元数据与完整内容 */
export function prototypeVersion(
  projectId: string,
  file: string,
  versionId: string,
): Promise<ProjectFileVersionContent> {
  return invoke<ProjectFileVersionContent>("prototype_version", { projectId, file, versionId });
}

/** 回退到指定版本：写回对应文件并生成一个 restore 来源的新版本 */
export function restorePrototypeVersion(
  projectId: string,
  file: string,
  versionId: string,
): Promise<{ version: ProjectFileVersion }> {
  return invoke<{ version: ProjectFileVersion }>("prototype_version_restore", {
    projectId,
    file,
    versionId,
  });
}

/** 导出清单：文件角色、入口、revision */
export function prototypeExportManifest(projectId: string, name?: string): Promise<unknown> {
  return invoke<unknown>("prototype_export_manifest", { projectId, name: name ?? null });
}

/** 导出 ZIP（完整文件树 + design-handoff.md / design-manifest.json） */
export function exportProjectZip(
  projectId: string,
  destination: string,
  name?: string,
): Promise<string> {
  return invoke<string>("export_project_zip", { projectId, destination, name: name ?? null });
}

/** 导出独立 HTML（内联本地 CSS / JS / 图片 / 字体） */
export function exportProjectHtml(
  projectId: string,
  destination: string,
  file?: string | null,
  title?: string | null,
): Promise<string> {
  return invoke<string>("export_project_html", {
    projectId,
    destination,
    file: file ?? null,
    title: title ?? null,
  });
}

/** 反 AI 味检查的严重级别（Rust `LintSeverity` 的镜像） */
export type LintSeverity = "P0" | "P1" | "P2";

/** 单条反 AI 味检查结果（Rust `LintFinding` 的镜像） */
export interface ArtifactLintFinding {
  severity: LintSeverity;
  /** 稳定的规则 id，例如 purple-gradient、ai-default-indigo */
  id: string;
  message: string;
  /** 面向生成 agent 的修复建议 */
  fix: string;
  /** 命中的片段（能定位时提供） */
  snippet?: string;
}

/** 反 AI 味检查结果（Rust `LintReport` 的镜像） */
export interface ArtifactLintReport {
  findings: ArtifactLintFinding[];
  /** 预渲染的 `<artifact-lint>` 块；没有 findings 时为空字符串 */
  agentMessage: string;
}

/** 对项目原型入口运行反 AI 味检查；还没有 index.html 时为 null */
export function prototypeLint(projectId: string): Promise<ArtifactLintReport | null> {
  return invoke<ArtifactLintReport | null>("prototype_lint", { projectId });
}

/** 读取某个渠道可选的模型与推理强度（daemon 实时读取本机 CLI，失败时回退内置列表） */
export function agentCatalog(agent: AgentChannel): Promise<AgentCatalog> {
  return invoke<AgentCatalog>("agent_catalog", { agent });
}

/** 本机 CLI 连接测试结果（Rust `AgentTestResult` 的镜像） */
export interface AgentTestResult {
  ok: boolean;
  kind:
    | "success"
    | "agent_not_installed"
    | "agent_spawn_failed"
    | "timeout"
    | "unknown"
    | string;
  agentName: string;
  latencyMs: number;
  sample: string;
  detail?: string | null;
}

/**
 * 发送极小的测试提示词以验证本机 CLI 连接；
 * 后端总是返回结构化结果，失败原因按 `kind` 区分。
 */
export function testAgent(
  agent: AgentChannel,
  model?: string,
  effort?: string,
): Promise<AgentTestResult> {
  return invoke<AgentTestResult>("test_agent", {
    agent,
    model: model ?? null,
    effort: effort ?? null,
  });
}

/**
 * 探测本机所有内置代码代理 CLI：每个渠道完成时经 Tauri `Channel` 实时回调，
 * 整轮结束时返回按内置顺序排列的完整结果。
 */
export async function detectAgents(onAgent?: (detection: AgentDetection) => void): Promise<AgentDetection[]> {
  const channel = new Channel<AgentDetection>();
  channel.onmessage = (detection) => onAgent?.(detection);
  return await invoke<AgentDetection[]>("detect_agents", { channel });
}

// ───────────────────────── 设计系统（Phase 4） ─────────────────────────

export type DesignSystemStatus = "draft" | "published";
export type DesignSystemImportMode = "normalized" | "hybrid" | "verbatim";

/** 设计系统项目记录（Rust `DesignSystemRecord` 镜像） */
export interface DesignSystemRecord {
  id: string;
  projectId: string;
  name: string;
  status: DesignSystemStatus;
  importMode: DesignSystemImportMode;
  company?: string | null;
  notes?: string | null;
  sourceUrls: string[];
  githubUrls: string[];
  figmaUrls: string[];
  codeFolders: string[];
  assetFiles: string[];
  createdAt: number;
  updatedAt: number;
}

/** 创建设计系统入参（对齐 OpenDesign 创建页字段） */
export interface DesignSystemInput {
  projectId: string;
  name?: string | null;
  company?: string | null;
  notes?: string | null;
  sourceUrls?: string[];
  githubUrls?: string[];
  figmaUrls?: string[];
  codeFolders?: string[];
  assetFiles?: string[];
  importMode?: DesignSystemImportMode;
}

export interface DesignSystemPatch {
  name?: string;
  status?: DesignSystemStatus;
  importMode?: DesignSystemImportMode;
  company?: string;
  notes?: string;
  sourceUrls?: string[];
  githubUrls?: string[];
  figmaUrls?: string[];
  codeFolders?: string[];
  assetFiles?: string[];
}

export interface EvidenceCollectionReport {
  sourcePath: string;
  sourceName: string;
  evidencePath: string;
  snapshotCount: number;
  materializedFiles: string[];
  warnings: string[];
}

export interface DesignSystemCreationResult {
  system: DesignSystemRecord;
  creationPrompt: string;
  evidence: EvidenceCollectionReport[];
  manifestPath: string;
}

export interface DesignSystemAuditIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  path?: string | null;
}

export interface DesignSystemAudit {
  ok: boolean;
  projectPath: string;
  filesInspected: number;
  errors: DesignSystemAuditIssue[];
  warnings: DesignSystemAuditIssue[];
}

export function listDesignSystems(workspaceId: string): Promise<DesignSystemRecord[]> {
  return invoke<DesignSystemRecord[]>("list_design_systems", { workspaceId });
}

export function getDesignSystem(id: string): Promise<DesignSystemRecord | null> {
  return invoke<DesignSystemRecord | null>("get_design_system", { id });
}

/** 只采集本地代码证据（写 context/local-code/ 与快照）；创建设计系统时也会自动执行 */
export function collectLocalDesignEvidence(
  projectId: string,
  folders: string[],
  maxFiles?: number,
): Promise<EvidenceCollectionReport[]> {
  return invoke<EvidenceCollectionReport[]>("collect_local_design_evidence", {
    projectId,
    folders,
    maxFiles: maxFiles ?? null,
  });
}

export function createDesignSystem(input: DesignSystemInput): Promise<DesignSystemCreationResult> {
  return invoke<DesignSystemCreationResult>("create_design_system", { input });
}

export function updateDesignSystem(id: string, patch: DesignSystemPatch): Promise<DesignSystemRecord> {
  return invoke<DesignSystemRecord>("update_design_system", { id, patch });
}

export function deleteDesignSystem(id: string): Promise<void> {
  return invoke<void>("delete_design_system", { id });
}

/** 生成后包审计：必需文件、最小篇幅、preview 清单、ui_kits、证据/资产/字体、规则同步 */
export function auditDesignSystem(id: string): Promise<DesignSystemAudit> {
  return invoke<DesignSystemAudit>("audit_design_system", { id });
}

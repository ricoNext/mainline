import type {
  ChatCommentAttachment,
  LocalUserProfile,
  PreviewComment,
  PreviewCommentPosition,
  PreviewCommentStatus,
  PreviewCommentStyle,
  PreviewVisualMarkKind,
} from "./types";

/** 旧评论没有作者快照时的展示兜底 */
export const FALLBACK_COMMENT_AUTHOR = { name: "本地用户", color: "#1677ff" };

/** 评论作者展示信息：作者名为空时回退到本地用户默认值 */
export function commentAuthor(comment: Pick<PreviewComment, "authorName" | "authorColor">): {
  name: string;
  color: string;
} {
  return {
    name: comment.authorName.trim() || FALLBACK_COMMENT_AUTHOR.name,
    color: comment.authorColor.trim() || FALLBACK_COMMENT_AUTHOR.color,
  };
}

/**
 * 是否可以编辑评论。对齐 OpenDesign：仅作者可编辑，分享页外部作者（authorKind = user）
 * 的评论对团队成员只读。单机模式下本地用户就是项目 owner（isProjectOwner 默认 true），
 * 所以目前不会拦截；保留这个判断位置，接入成员体系时只需替换数据源。
 */
export function canEditPreviewComment(
  comment: Pick<PreviewComment, "authorId" | "authorKind">,
  viewer?: LocalUserProfile | null,
  isProjectOwner = true,
): boolean {
  if (comment.authorKind === "user") return false;
  const viewerId = viewer?.id;
  return isProjectOwner || (Boolean(viewerId) && comment.authorId === viewerId);
}

/** 是否可以删除评论：作者或项目 owner；外部作者评论对团队成员只读。 */
export function canDeletePreviewComment(
  comment: Pick<PreviewComment, "authorId" | "authorKind">,
  viewer?: LocalUserProfile | null,
  isProjectOwner = true,
): boolean {
  if (comment.authorKind === "user") return false;
  const viewerId = viewer?.id;
  return isProjectOwner || (Boolean(viewerId) && comment.authorId === viewerId);
}

/** 预览注释加入当前对话输入区的自定义事件（携带评论上下文，不直接发送）。 */
export const COMMENT_DRAFT_EVENT = "mainline:comment-draft";

export interface CommentDraftDetail {
  projectId?: string | null;
  comment: ChatCommentAttachment;
}

/** 把已保存的原型注释转换成随消息发送的评论上下文。 */
export function previewCommentToAttachment(comment: PreviewComment): ChatCommentAttachment {
  return {
    id: comment.id,
    filePath: comment.filePath,
    elementId: comment.elementId,
    selector: comment.selector,
    label: comment.label,
    comment: comment.note,
    currentText: comment.text,
    pagePosition: comment.position,
    htmlHint: comment.htmlHint,
    style: comment.style,
    source: "saved-comment",
    ...(comment.attachments && comment.attachments.length > 0
      ? { imageAttachments: comment.attachments }
      : {}),
  };
}

export function stageCommentDraft(projectId: string | null, comment: PreviewComment): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  stageChatCommentDraft(projectId, previewCommentToAttachment(comment));
}

/** 把一条已构造好的评论上下文（如标记 visual 附件）放进当前对话输入区。 */
export function stageChatCommentDraft(projectId: string | null, comment: ChatCommentAttachment): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  const detail: CommentDraftDetail = { projectId, comment };
  window.dispatchEvent(new CustomEvent<CommentDraftDetail>(COMMENT_DRAFT_EVENT, { detail }));
}

/** 把标注说明追加到当前对话输入框（对齐 OpenDesign 的 annotation draft action）。 */
export const PROMPT_APPEND_EVENT = "mainline:prompt-append";

export interface PromptAppendDetail {
  projectId?: string | null;
  text: string;
}

export function appendPromptDraft(projectId: string | null, text: string): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  const trimmed = text.trim();
  if (!trimmed) return;
  const detail: PromptAppendDetail = { projectId, text: trimmed };
  window.dispatchEvent(new CustomEvent<PromptAppendDetail>(PROMPT_APPEND_EVENT, { detail }));
}

/** 请求头文件名只能是 ASCII：中文或缺少扩展名时按 MIME 生成名字。 */
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

export function annotationUploadName(file: File, prefix = "annotation-image"): string {
  if (file.name && /^[\x20-\x7e]+$/.test(file.name) && IMAGE_EXT_RE.test(file.name)) return file.name;
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
}

/** 标记（Draw / Mark）提交动作：发送到输入框 / 加入队列 / 立即发送 */
export type AnnotationAction = "draft" | "queue" | "send";

export const PREVIEW_ANNOTATION_EVENT = "mainline:annotation";

export interface AnnotationCaptureTarget {
  filePath?: string;
  elementId?: string;
  selector?: string;
  label?: string;
  text?: string;
  position: PreviewCommentPosition;
  htmlHint?: string;
  style?: PreviewCommentStyle;
}

export interface AnnotationEventDetail {
  projectId?: string | null;
  file: File | null;
  note: string;
  action: AnnotationAction;
  filePath?: string;
  markKind?: PreviewVisualMarkKind;
  bounds?: PreviewCommentPosition;
  target?: AnnotationCaptureTarget | null;
  /** 用户在标记面板里附加的图片，与合成截图一起发送 */
  extraFiles?: File[];
  ack?: (result: { ok: boolean; message?: string }) => void;
}

export function visualAnnotationIntent(markKind: PreviewVisualMarkKind | undefined): string {
  if (markKind === "click") {
    return "The screenshot has a blue focus box around the picked element; modify that picked part first.";
  }
  if (markKind === "click+stroke") {
    return "The screenshot has a blue focus box and red strokes; together they identify the part the user wants changed.";
  }
  return "The screenshot has red strokes that identify the visual region the user wants changed.";
}

export function visualAnnotationIntentWithoutScreenshot(): string {
  return "The user marked a region of the live preview; no screenshot was captured, so locate the region using file, position, and currentText.";
}

function finiteNumber(value: number | undefined): number {
  return Number.isFinite(value) ? Math.round(value as number) : 0;
}

function normalizeVisualPosition(input: PreviewCommentPosition | null | undefined): PreviewCommentPosition {
  return {
    x: finiteNumber(input?.x),
    y: finiteNumber(input?.y),
    width: finiteNumber(input?.width),
    height: finiteNumber(input?.height),
  };
}

function compactText(value: string | undefined, max: number): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function sanitizeVisualId(value: string): string {
  const id = value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return id || "mark";
}

export interface VisualAnnotationAttachmentInput {
  order: number;
  idSeed?: string;
  screenshotPath?: string;
  markKind?: PreviewVisualMarkKind;
  note: string;
  bounds: PreviewCommentPosition;
  target?: {
    filePath?: string;
    elementId?: string;
    selector?: string;
    label?: string;
    text?: string;
    position?: PreviewCommentPosition | null;
    htmlHint?: string;
    style?: PreviewCommentStyle;
  } | null;
}

/** 与 OpenDesign 的 buildVisualAnnotationAttachment 对齐：构造标记对应的评论上下文。 */
export function buildVisualAnnotationAttachment(
  input: VisualAnnotationAttachmentInput,
): ChatCommentAttachment {
  const target = input.target ?? null;
  const intent = input.screenshotPath
    ? visualAnnotationIntent(input.markKind)
    : visualAnnotationIntentWithoutScreenshot();
  const visualId = sanitizeVisualId(input.idSeed || input.screenshotPath || String(input.order));
  const elementId = target?.elementId?.trim() || `visual-mark-${visualId}`;
  const label =
    target?.label?.trim() || (input.screenshotPath ? "Marked screenshot region" : "Marked preview region");
  const comment = input.note.trim() || intent;
  return {
    id: `${elementId}-visual-${visualId}`,
    order: input.order,
    filePath: target?.filePath?.trim() || input.screenshotPath || "",
    elementId,
    selector: target?.selector?.trim() || "",
    label,
    comment,
    currentText: compactText(target?.text ?? "", 160),
    pagePosition: normalizeVisualPosition(target?.position ?? input.bounds),
    htmlHint: compactText(target?.htmlHint ?? "", 180),
    style: target?.style ?? {},
    selectionKind: "visual",
    screenshotPath: input.screenshotPath,
    markKind: input.markKind,
    intent,
    source: "board-batch",
  };
}


/** 评论状态变化事件：发送任务开始 / 成功 / 失败时同步画布与侧栏 */
export const COMMENT_STATUS_EVENT = "mainline:comment-status";

export interface CommentStatusDetail {
  projectId: string;
  ids: string[];
  status: PreviewCommentStatus;
}

export function emitCommentStatus(
  projectId: string,
  ids: string[],
  status: PreviewCommentStatus,
): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function" || ids.length === 0) return;
  const detail: CommentStatusDetail = { projectId, ids, status };
  window.dispatchEvent(new CustomEvent<CommentStatusDetail>(COMMENT_STATUS_EVENT, { detail }));
}

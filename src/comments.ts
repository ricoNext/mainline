import type { ChatCommentAttachment, PreviewComment, PreviewCommentStatus } from "./types";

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
  };
}

export function stageCommentDraft(projectId: string | null, comment: PreviewComment): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  const detail: CommentDraftDetail = {
    projectId,
    comment: previewCommentToAttachment(comment),
  };
  window.dispatchEvent(new CustomEvent<CommentDraftDetail>(COMMENT_DRAFT_EVENT, { detail }));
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

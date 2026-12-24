import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { attachmentWorkspaceDir } from "../../../daemon/api";
import type { PreviewCommentAttachment } from "../../../types";

/** 已保存评论图片的显示地址：项目工作目录绝对路径 + 相对路径，经资源协议访问。 */
function useSavedImageSrc(projectId: string | null | undefined, path: string | undefined): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!projectId || !path) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    attachmentWorkspaceDir(projectId)
      .then((dir) => {
        if (!cancelled) setSrc(convertFileSrc(`${dir}/${path}`));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, path]);
  return src;
}

function SavedImageThumb({
  projectId,
  attachment,
  size,
}: {
  projectId: string | null | undefined;
  attachment: PreviewCommentAttachment;
  size: "sm" | "md";
}) {
  const src = useSavedImageSrc(projectId, attachment.path);
  const box = size === "sm" ? "h-10 w-10" : "h-12 w-12";
  return (
    <a
      href={src ?? undefined}
      target="_blank"
      rel="noopener noreferrer"
      title={attachment.name}
      aria-label={attachment.name}
      data-testid="comment-attachment"
      onClick={(event) => event.stopPropagation()}
      className={`inline-flex ${box} flex-none items-center justify-center overflow-hidden rounded-lg border border-border-soft bg-surface-warm hover:border-border-strong`}
    >
      {src ? (
        <img src={src} alt={attachment.name} className="h-full w-full object-cover" />
      ) : (
        <span className="text-[9px] text-meta">图片</span>
      )}
    </a>
  );
}

/** 评论已保存图片附件缩略图列表（画布评论框 / 评论侧栏共用）。 */
export function CommentSavedAttachments({
  projectId,
  attachments,
  size = "sm",
}: {
  projectId: string | null | undefined;
  attachments: PreviewCommentAttachment[] | undefined;
  size?: "sm" | "md";
}) {
  if (!attachments || attachments.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="comment-attachments">
      {attachments.map((attachment) => (
        <SavedImageThumb
          key={attachment.path}
          projectId={projectId}
          attachment={attachment}
          size={size}
        />
      ))}
    </div>
  );
}

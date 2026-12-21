import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { attachmentWorkspaceDir } from "../../../daemon/api";
import { Icon } from "../../../icons";
import type { StagedAttachment } from "../../../hooks/useAttachments";
import type { ChatAttachment } from "../../../types";

/** 附件大小的展示：与 OpenDesign 的 `formatAttachmentSize` 一致；拿不到大小时不显示。 */
export function formatAttachmentSize(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

/**
 * 文件名中间省略：扩展名与末尾几个字符保留，才能看出它是什么文件。
 * OpenDesign 按实测宽度截断；这里按字符数近似。
 */
export function middleTruncate(name: string, max = 22): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot) : "";
  const base = dot > 0 ? name.slice(0, dot) : name;
  const tail = Math.min(4, Math.max(0, base.length - 3));
  const head = Math.max(1, max - ext.length - tail - 1);
  return `${base.slice(0, head)}…${base.slice(base.length - tail)}${ext}`;
}

/** 已保存附件的显示地址：工作目录的绝对路径 + 相对路径，经资源协议访问。 */
function useAttachmentSrc(projectId: string | null, path: string | undefined, enabled: boolean): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !projectId || !path) return;
    let cancelled = false;
    attachmentWorkspaceDir(projectId)
      .then((dir) => {
        if (!cancelled) setSrc(convertFileSrc(`${dir}/${path}`));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, path, enabled]);
  return src;
}

interface AttachmentCardProps {
  projectId: string | null;
  name: string;
  kind: "image" | "file";
  size?: number | null;
  /** 已保存的附件路径（相对工作目录）：图片靠它显示缩略图 */
  path?: string;
  /** 粘贴的图片在上传前用本地预览地址 */
  previewUrl?: string;
  /** 只有待发送托盘里的卡片有状态 */
  state?: "pending" | "uploading" | "failed" | "ready";
  error?: string;
  onRemove?: () => void;
  onRetry?: () => void;
}

/**
 * 一张附件卡。图片是方形缩略图，其他文件是带扩展名标签的卡片。
 * 待发送托盘里：上传中叠加「上传中…」，失败叠加「重试」，hover 出现「×」（上传中的为「取消」）。
 */
function AttachmentCard({
  projectId,
  name,
  kind,
  size,
  path,
  previewUrl,
  state,
  error,
  onRemove,
  onRetry,
}: AttachmentCardProps) {
  const savedSrc = useAttachmentSrc(projectId, path, kind === "image" && !previewUrl);
  const src = previewUrl ?? savedSrc;
  const sizeText = formatAttachmentSize(size);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toUpperCase() : "FILE";
  const removeLabel = state === "uploading" ? `取消上传 ${name}` : `移除 ${name}`;

  const removeButton = onRemove ? (
    <button
      type="button"
      onClick={onRemove}
      aria-label={removeLabel}
      className="absolute right-1 top-1 z-10 flex size-4 items-center justify-center rounded-full bg-fg/75 text-white opacity-0 transition-opacity duration-[180ms] group-hover:opacity-100 focus-visible:opacity-100"
    >
      <Icon name="x" size={10} />
    </button>
  ) : null;

  if (kind === "image") {
    return (
      <div
        className="group relative h-[57px] w-[57px] flex-none overflow-hidden rounded-lg border border-border-soft bg-surface-warm"
        title={name}
        data-testid="attachment-card"
      >
        {src ? (
          <img src={src} alt={name} className="h-full w-full object-cover" draggable={false} />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[10px] font-semibold text-muted">{ext}</div>
        )}
        {state === "uploading" && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/70 text-[11px] text-muted">上传中…</div>
        )}
        {state === "failed" && (
          <button
            type="button"
            onClick={onRetry}
            title={error ?? name}
            data-testid="attachment-retry"
            className="absolute inset-0 flex items-center justify-center bg-white/85 text-[11px] font-medium text-accent hover:bg-white"
          >
            ↻ 重试
          </button>
        )}
        {removeButton}
      </div>
    );
  }

  return (
    <div
      className="group relative flex h-[57px] w-[200px] flex-none items-center gap-2.5 overflow-hidden rounded-lg border border-border-soft bg-white px-2.5"
      title={name}
      data-testid="attachment-card"
    >
      <span className="flex h-8 w-8 flex-none items-center justify-center rounded-md bg-surface-warm text-[10px] font-semibold text-fg2">
        {ext.slice(0, 4)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm text-fg">{middleTruncate(name)}</span>
        <span className="text-xs text-muted">
          {state === "uploading" && "上传中…"}
          {state === "failed" && (
            <button type="button" onClick={onRetry} title={error ?? name} data-testid="attachment-retry" className="font-medium text-accent">
              ↻ 重试
            </button>
          )}
          {state !== "uploading" && state !== "failed" && sizeText}
        </span>
      </span>
      {removeButton}
    </div>
  );
}

/** 输入框上方的待发送托盘：按挑选顺序排列，每张卡各自显示上传状态。 */
export function AttachmentTray({
  projectId,
  items,
  onRemove,
  onRetry,
}: {
  projectId: string | null;
  items: StagedAttachment[];
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex gap-2 overflow-x-auto px-0.5 pb-0.5 pt-0.5" data-testid="staged-attachments">
      {items.map((item) => (
        <AttachmentCard
          key={item.id}
          projectId={projectId}
          name={item.name}
          kind={item.kind}
          size={item.size}
          path={item.attachment?.path}
          previewUrl={item.state === "ready" ? undefined : item.previewUrl}
          state={item.state}
          error={item.error}
          onRemove={() => onRemove(item.id)}
          onRetry={() => onRetry(item.id)}
        />
      ))}
    </div>
  );
}

/** 已发送的用户消息上方的附件卡（右对齐，与气泡同一侧）。 */
export function SentAttachments({
  projectId,
  attachments,
}: {
  projectId: string | null;
  attachments: ChatAttachment[];
}) {
  return (
    <div className="mb-1.5 flex flex-wrap justify-end gap-2" data-testid="sent-attachments">
      {attachments.map((attachment) => (
        <AttachmentCard
          key={attachment.path}
          projectId={projectId}
          name={attachment.name}
          kind={attachment.kind}
          size={attachment.size}
          path={attachment.path}
        />
      ))}
    </div>
  );
}

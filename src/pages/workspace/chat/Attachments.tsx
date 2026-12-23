import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  attachmentNavDelta,
  attachmentNavState,
  formatAttachmentSize,
  middleTruncateFileName,
  splitFileName,
} from "../../../attachmentText";
import { attachmentWorkspaceDir } from "../../../daemon/api";
import { Icon } from "../../../icons";
import type { StagedAttachment } from "../../../hooks/useAttachments";
import type { ChatAttachment } from "../../../types";

/** 量文字宽度用的离屏 canvas：一份就够，反复建会在长会话里堆出大量上下文。 */
let measureCtx: CanvasRenderingContext2D | null | undefined;

function textMeasurerFor(el: HTMLElement | null): ((text: string) => number) | null {
  if (!el || typeof document === "undefined") return null;
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement("canvas").getContext("2d");
    } catch {
      measureCtx = null;
    }
  }
  const ctx = measureCtx;
  if (!ctx) return null;
  const cs = window.getComputedStyle(el);
  if (!cs.fontSize) return null;
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  return (text: string) => ctx.measureText(text).width;
}

/**
 * 文件名中间省略（C-39）：量的是文本列自身的可用宽度，后缀单独扣除。
 * 文本列被 `flex: 1` 钉成常量宽度，因此不会出现「越截越短」的棘轮。
 */
function useTruncatedBase(ref: RefObject<HTMLSpanElement | null>, base: string, ext: string): string {
  const [avail, setAvail] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const measure = () => {
      const node = ref.current;
      if (!alive || !node) return;
      if (!node.clientWidth) {
        setAvail(0);
        return;
      }
      const measurer = textMeasurerFor(node);
      const extWidth = measurer && ext ? measurer(ext) : 0;
      setAvail(measurer ? node.clientWidth - extWidth : 0);
    };
    measure();
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(el);
    }
    window.addEventListener("resize", measure);
    const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
    fonts?.ready?.then(measure).catch(() => {});
    return () => {
      alive = false;
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, ext]);
  return useMemo(
    () => middleTruncateFileName(base, avail, textMeasurerFor(ref.current)),
    [base, avail, ref],
  );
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

/** 附件行翻页箭头（C-36）：四路重算，只在内容真的被遮住时显示对应方向。 */
function useAttachmentScrollNav(ref: RefObject<HTMLDivElement | null>, count: number) {
  const [state, setState] = useState({ prev: false, next: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const sync = () => {
      const node = ref.current;
      if (!alive || !node) return;
      const measured = attachmentNavState({
        scrollLeft: node.scrollLeft,
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
      });
      setState((current) =>
        current.prev === measured.prev && current.next === measured.next ? current : measured,
      );
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(sync);
      observer.observe(el);
    }
    const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
    fonts?.ready?.then(sync).catch(() => {});
    return () => {
      alive = false;
      el.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  }, [ref, count]);
  const page = (direction: "prev" | "next") => {
    const el = ref.current;
    if (!el) return;
    const rtl = window.getComputedStyle(el).direction === "rtl";
    el.scrollBy({
      left: attachmentNavDelta(direction, el.clientWidth, rtl),
      behavior: "smooth",
    });
  };
  return { ...state, page };
}

/** 图片预览弹窗（C-35）：Esc 或点击遮罩关闭。 */
function AttachmentPreviewModal({
  name,
  src,
  onClose,
}: {
  name: string;
  src: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="chat-preview-modal"
      role="dialog"
      aria-modal="true"
      aria-label={name}
      data-testid="attachment-preview-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="chat-preview-card" data-testid="attachment-preview-card">
        <div className="chat-preview-head">
          <span title={name}>{name}</span>
          <button
            type="button"
            className="chat-preview-close"
            onClick={onClose}
            aria-label="关闭预览"
            title="关闭预览"
          >
            <Icon name="x" size={14} />
          </button>
        </div>
        <img src={src} alt={name} />
      </div>
    </div>,
    document.body,
  );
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
  /** 已发送的文件卡点击在文件查看器中打开（C-37）；图片仍走预览弹窗 */
  onOpen?: () => void;
}

/**
 * 一张附件卡。图片是 57px 方形缩略图，其他文件是 180px 文档卡。
 * 待发送托盘里：上传中叠加「上传中…」，失败叠加「重试」，hover 出现「×」。
 * 可预览的图片（已发送或已就绪）点击打开大图弹窗。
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
  onOpen,
}: AttachmentCardProps) {
  const savedSrc = useAttachmentSrc(projectId, path, kind === "image" && !previewUrl);
  const src = previewUrl ?? savedSrc;
  const sizeText = formatAttachmentSize(size);
  const { base, ext } = splitFileName(name);
  const nameRef = useRef<HTMLSpanElement>(null);
  const displayBase = useTruncatedBase(nameRef, base, ext);
  const tag = ext ? ext.slice(1, 5).toUpperCase() : "FILE";
  const removeLabel = state === "uploading" ? `取消上传 ${name}` : `移除 ${name}`;
  const [previewOpen, setPreviewOpen] = useState(false);
  const canPreview = !!src && (state === undefined || state === "ready");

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
      <>
        <div
          className="group relative h-[57px] w-[57px] flex-none overflow-hidden rounded-lg border border-border-soft bg-surface-warm"
          title={name}
          data-testid="attachment-card"
        >
          {src ? (
            canPreview ? (
              <button
                type="button"
                onClick={() => setPreviewOpen(true)}
                aria-label={`预览 ${name}`}
                title={name}
                data-testid="attachment-preview"
                className="block h-full w-full cursor-pointer border-0 bg-transparent p-0"
              >
                <img src={src} alt={name} className="h-full w-full object-cover" draggable={false} />
              </button>
            ) : (
              <img src={src} alt={name} className="h-full w-full object-cover" draggable={false} />
            )
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[10px] font-semibold text-muted">{tag}</div>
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
        {previewOpen && src && (
          <AttachmentPreviewModal name={name} src={src} onClose={() => setPreviewOpen(false)} />
        )}
      </>
    );
  }

  const fileBody = (
    <>
      <span className="flex h-8 w-8 flex-none items-center justify-center rounded-md bg-surface-warm text-[10px] font-semibold text-fg2">
        {tag}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        {/* 文本列 flex:1 且 min-w-0：宽度由卡片决定，不随截短后的名字缩回去 */}
        <span
          ref={nameRef}
          className="flex min-w-0 items-baseline overflow-hidden whitespace-nowrap text-sm leading-[1.35] text-fg"
        >
          <span className="min-w-0">{displayBase}</span>
          {ext ? <span className="flex-none">{ext}</span> : null}
        </span>
        <span className="block truncate text-xs text-muted">
          {state === "uploading" && "上传中…"}
          {state === "failed" && (
            <button type="button" onClick={onRetry} title={error ?? name} data-testid="attachment-retry" className="font-medium text-accent">
              ↻ 重试
            </button>
          )}
          {state !== "uploading" && state !== "failed" && sizeText}
        </span>
      </span>
    </>
  );

  return (
    <div
      className="group relative flex h-[57px] w-[180px] flex-none items-center overflow-hidden rounded-lg border border-border-soft bg-white"
      title={name}
      data-testid="attachment-card"
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={`打开 ${name}`}
          title={`打开 ${name}`}
          data-testid="attachment-open"
          className="flex h-full w-full min-w-0 cursor-pointer items-center gap-2.5 border-0 bg-transparent pl-2.5 pr-7 text-left transition-colors hover:bg-surface-warm focus-visible:bg-surface-warm focus-visible:outline-none"
        >
          {fileBody}
        </button>
      ) : (
        <div className="flex h-full w-full min-w-0 items-center gap-2.5 pl-2.5 pr-7">{fileBody}</div>
      )}
      {removeButton}
    </div>
  );
}

/** 输入框上方的待发送托盘：按挑选顺序排列，超出时单行滚动并显示左右翻页箭头。 */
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
  const rowRef = useRef<HTMLDivElement>(null);
  const { prev, next, page } = useAttachmentScrollNav(rowRef, items.length);
  if (items.length === 0) return null;
  return (
    <div className={`chat-att-wrap${prev ? " is-prev" : ""}${next ? " is-next" : ""}`}>
      <div className="chat-att-scroll" data-testid="staged-attachments" ref={rowRef}>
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
      <button
        type="button"
        className="chat-att-nav mod-prev"
        data-testid="staged-att-nav-prev"
        aria-label="看前面的附件"
        onClick={() => page("prev")}
      >
        <i>
          <Icon name="chevron-down" size={14} />
        </i>
      </button>
      <button
        type="button"
        className="chat-att-nav mod-next"
        data-testid="staged-att-nav-next"
        aria-label="看后面的附件"
        onClick={() => page("next")}
      >
        <i>
          <Icon name="chevron-down" size={14} />
        </i>
      </button>
    </div>
  );
}

/** 已发送的用户消息上方的附件卡（右对齐单行，可横向翻页；图片可点开预览，文件卡打开项目文件）。 */
export function SentAttachments({
  projectId,
  attachments,
  onOpenFile,
}: {
  projectId: string | null;
  attachments: ChatAttachment[];
  /** 点击文件卡在文件查看器中打开对应项目文件（C-37） */
  onOpenFile?: (path: string) => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const { prev, next, page } = useAttachmentScrollNav(rowRef, attachments.length);
  return (
    <div className={`chat-att-wrap${prev ? " is-prev" : ""}${next ? " is-next" : ""}`}>
      <div className="chat-att-scroll chat-att-sent" data-testid="sent-attachments" ref={rowRef}>
        {attachments.map((attachment) => (
          <AttachmentCard
            key={attachment.path}
            projectId={projectId}
            name={attachment.name}
            kind={attachment.kind}
            size={attachment.size}
            path={attachment.path}
            onOpen={onOpenFile ? () => onOpenFile(attachment.path) : undefined}
          />
        ))}
      </div>
      <button
        type="button"
        className="chat-att-nav mod-prev"
        data-testid="sent-att-nav-prev"
        aria-label="看前面的附件"
        onClick={() => page("prev")}
      >
        <i>
          <Icon name="chevron-down" size={14} />
        </i>
      </button>
      <button
        type="button"
        className="chat-att-nav mod-next"
        data-testid="sent-att-nav-next"
        aria-label="看后面的附件"
        onClick={() => page("next")}
      >
        <i>
          <Icon name="chevron-down" size={14} />
        </i>
      </button>
    </div>
  );
}

/** 输入区的「正在编辑」芯片（C-40）：展示当前打开、会随消息自动发送的文件。 */
export function ActiveFileChip({ path }: { path: string }) {
  return (
    <div
      data-testid="composer-active-file"
      title={path}
      className="flex w-fit min-w-0 max-w-full items-center gap-[7px] self-start rounded-lg border border-border-soft px-2 py-[5px] text-xs leading-[1.25] text-fg"
      style={{ background: "color-mix(in srgb, var(--accent) 7%, #fff)" }}
    >
      <span className="flex-none font-semibold text-muted">编辑中</span>
      <span className="min-w-0 max-w-[260px] truncate font-semibold">{path}</span>
    </div>
  );
}

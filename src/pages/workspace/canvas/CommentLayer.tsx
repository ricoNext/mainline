import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Icon } from "../../../icons";
import { canDeletePreviewComment, canEditPreviewComment, commentAuthor } from "../../../comments";
import { importAttachmentBytes } from "../../../daemon/api";
import type {
  LocalUserProfile,
  PreviewComment,
  PreviewCommentAttachment,
  PreviewCommentInput,
  PreviewCommentPosition,
} from "../../../types";
import { CommentSavedAttachments } from "./CommentAttachments";
import {
  commentSyncMessage,
  commentValidateMessage,
  isCommentEscape,
  isCommentReady,
  parseCommentHover,
  parseCommentPositions,
  parseCommentTarget,
  parseCommentValidateResult,
  type PreviewCommentTargetSnapshot,
} from "./commentBridge";

interface CommentLayerProps {
  projectId: string;
  filePath: string;
  /** 预览刷新键：变化时重新同步桥与已保存评论位置 */
  frameKey: string | number;
  comments: PreviewComment[];
  /** 当前本地用户档案：用于草稿合成评论的作者快照 */
  profile: LocalUserProfile;
  /** 是否显示已保存评论的图钉角标（对齐 OpenDesign：仅在评论面板 / 评论模式打开时显示） */
  showSavedPins: boolean;
  commentMode: boolean;
  selectedId: string | null;
  onSelectedIdChange: (id: string | null) => void;
  onSave: (input: PreviewCommentInput) => Promise<PreviewComment>;
  onDelete: (id: string) => Promise<void>;
  onSend: (comment: PreviewComment) => void;
  /** 退出注释点选模式（Esc / 关闭编辑框后） */
  onExitCommentMode?: () => void;
  /** 进入注释点选模式（点击已保存图钉 / 侧栏选中评论时） */
  onEnterCommentMode?: () => void;
  /** 打开右侧评论列表（点击画布图钉时） */
  onOpenPanel?: () => void;
  notify: (message: string) => void;
}

function currentFrame(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>("#frame iframe");
}

function targetFromComment(comment: PreviewComment): PreviewCommentTargetSnapshot {
  return {
    elementId: comment.elementId,
    selector: comment.selector,
    label: comment.label,
    text: comment.text,
    htmlHint: comment.htmlHint,
    style: comment.style,
    position: comment.position,
    isPin: comment.elementId.startsWith("pin:"),
  };
}

/** 自由位置目标：自由图钉与整页评论都不需要 DOM 校验，也不画目标框。 */
function isFreePositionTarget(elementId: string, selector?: string): boolean {
  return elementId.startsWith("pin:") || elementId.startsWith("file-comment-") || selector === "html";
}

function isPinElementId(elementId: string): boolean {
  return elementId.startsWith("pin:");
}

/** 自由图钉按文档坐标保存；滚动后换算回 iframe 视口坐标。 */
function viewportPosition(
  position: PreviewCommentPosition,
  scroll: { x: number; y: number },
): PreviewCommentPosition {
  return {
    x: position.x - scroll.x,
    y: position.y - scroll.y,
    width: position.width,
    height: position.height,
  };
}

/** 元素位置变化后，让点击点（hoverPoint）保持相对元素相同的偏移。 */
function remapTarget(
  target: PreviewCommentTargetSnapshot,
  nextPosition: PreviewCommentPosition,
): PreviewCommentTargetSnapshot {
  if (!target.hoverPoint) return { ...target, position: nextPosition };
  const dx = target.hoverPoint.x - target.position.x;
  const dy = target.hoverPoint.y - target.position.y;
  return {
    ...target,
    position: nextPosition,
    hoverPoint: { x: nextPosition.x + dx, y: nextPosition.y + dy },
  };
}

const MAX_COMMENT_IMAGES = 8;
const IMAGE_NAME_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

interface PendingCommentImage {
  id: string;
  file: File;
  previewUrl: string;
}

interface DraftState {
  target: PreviewCommentTargetSnapshot;
  existing: PreviewComment | null;
  note: string;
  /** 尚未上传的本地图片（保存 / 发送前才写入项目工作目录） */
  images: PendingCommentImage[];
}

function draftIsDirty(draft: DraftState | null): boolean {
  if (!draft) return false;
  if (draft.images.length > 0) return true;
  const note = draft.note.trim();
  if (draft.existing) return note !== draft.existing.note.trim();
  return note.length > 0;
}

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_NAME_RE.test(file.name);
}

/** 请求头只能携带 ASCII 文件名：非 ASCII 或缺少扩展名时按 MIME 生成。 */
function commentImageUploadName(file: File): string {
  if (file.name && /^[\x20-\x7e]+$/.test(file.name) && IMAGE_NAME_RE.test(file.name)) return file.name;
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
  return `comment-image-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
}

function revokePendingImages(images: PendingCommentImage[] | undefined): void {
  if (!images || typeof URL.revokeObjectURL !== "function") return;
  for (const image of images) {
    try {
      URL.revokeObjectURL(image.previewUrl);
    } catch {
      // 忽略
    }
  }
}

interface StyleRow {
  label: string;
  value: string;
  swatch?: string;
}

/** 与 OpenDesign 的 commentTargetIntersectsPreview 对齐：目标与预览可视区相交（留 8px 边距）才显示编辑框。 */
function positionIntersectsViewport(
  position: PreviewCommentPosition,
  bounds: { width: number; height: number },
): boolean {
  if (!bounds.width || !bounds.height) return true;
  const margin = 8;
  return (
    position.x + position.width > margin &&
    position.y + position.height > margin &&
    position.x < bounds.width - margin &&
    position.y < bounds.height - margin
  );
}

/** 把 CSS 颜色转成短十六进制用于色块；转换失败时返回 null。 */
function cssColorHex(value: string | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text.toUpperCase();
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(text);
  if (!match) return null;
  const hex = match
    .slice(1, 4)
    .map((part) => Number(part).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `#${hex}`;
}

function compactFontFamily(value: string | undefined): string | null {
  if (!value) return null;
  const first = value.split(",")[0]?.trim().replace(/^['"]|['"]$/g, "");
  return first || null;
}

/** 与 OpenDesign 的 AnnotationStyleSummary 对齐：尺寸、颜色、背景、字体、行高。 */
function targetStyleRows(target: PreviewCommentTargetSnapshot): StyleRow[] {
  const rows: StyleRow[] = [];
  const { width, height } = target.position;
  if (width > 0 && height > 0) rows.push({ label: "Size", value: `${Math.round(width)}×${Math.round(height)}` });
  const color = cssColorHex(target.style.color);
  if (color) rows.push({ label: "Color", value: color, swatch: color });
  const background = cssColorHex(target.style.backgroundColor);
  if (background) rows.push({ label: "Bg", value: background, swatch: background });
  const fontParts = [
    target.style.fontSize,
    target.style.fontWeight && target.style.fontWeight !== "400" ? target.style.fontWeight : null,
    compactFontFamily(target.style.fontFamily),
  ].filter((part): part is string => Boolean(part));
  if (fontParts.length > 0) rows.push({ label: "Font", value: fontParts.join(" ") });
  if (target.style.lineHeight) rows.push({ label: "Line", value: target.style.lineHeight });
  return rows;
}

function StyleSummary({ target }: { target: PreviewCommentTargetSnapshot }) {
  const rows = targetStyleRows(target);
  if (rows.length === 0) return null;
  return (
    <div className="mt-2 flex flex-col gap-0.5 rounded-lg bg-surface-warm px-2 py-1.5" data-testid="annotation-style-summary">
      {rows.map((row) => (
        <div key={row.label} className="flex items-center justify-between gap-2 text-[10px] leading-[1.4]">
          <span className="text-muted">{row.label}</span>
          <span className="inline-flex min-w-0 items-center gap-1 font-medium text-fg2">
            {row.swatch ? (
              <i className="inline-block h-2.5 w-2.5 flex-none rounded-sm border border-black/10" style={{ backgroundColor: row.swatch }} />
            ) : null}
            <span className="truncate">{row.value}</span>
          </span>
        </div>
      ))}
    </div>
  );
}


/** 对齐 OpenDesign 的弹层定位：锚在目标左上角 24px 处偏移 14px，越界时翻到另一侧。 */
function popoverPosition(
  target: PreviewCommentTargetSnapshot,
  layerSize: { width: number; height: number },
  width: number,
  height: number,
): { left: number; top: number } {
  const pad = 14;
  const anchor = target.hoverPoint ?? {
    x: target.position.x + Math.min(target.position.width, 24),
    y: target.position.y + Math.min(target.position.height, 24),
  };
  const maxLeft = Math.max(pad, layerSize.width - width - pad);
  const maxTop = Math.max(pad, layerSize.height - height - pad);
  let left = anchor.x + pad;
  if (left > maxLeft) {
    const flipped = anchor.x - width - pad;
    left = flipped >= pad ? flipped : maxLeft;
  }
  let top = anchor.y + pad;
  if (top > maxTop) {
    const flipped = anchor.y - height - pad;
    top = flipped >= pad ? flipped : maxTop;
  }
  return {
    left: Math.max(pad, Math.min(left, maxLeft)),
    top: Math.max(pad, Math.min(top, maxTop)),
  };
}
/** 覆盖在预览 iframe 上的注释层：悬停高亮、保存评论图钉、编辑框与保存前校验。 */
export function CommentLayer({
  projectId,
  filePath,
  frameKey,
  comments,
  profile,
  showSavedPins,
  commentMode,
  selectedId,
  onSelectedIdChange,
  onSave,
  onDelete,
  onSend,
  onExitCommentMode,
  onEnterCommentMode,
  onOpenPanel,
  notify,
}: CommentLayerProps) {
  const [hoverTarget, setHoverTarget] = useState<PreviewCommentTargetSnapshot | null>(null);
  const [positions, setPositions] = useState<Record<string, PreviewCommentPosition | null>>({});
  const [scrollOffset, setScrollOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [saving, setSaving] = useState(false);
  const layerRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [layerSize, setLayerSize] = useState({ width: 0, height: 0 });
  const pendingValidations = useRef(
    new Map<string, { resolve: (found: boolean) => void; timer: number }>(),
  );
  const commentsRef = useRef(comments);
  const commentModeRef = useRef(commentMode);
  const draftRef = useRef<DraftState | null>(draft);
  const scrollRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const onSelectedIdChangeRef = useRef(onSelectedIdChange);
  const onExitRef = useRef(onExitCommentMode);
  const onEnterRef = useRef(onEnterCommentMode);
  const onOpenPanelRef = useRef(onOpenPanel);
  const directScrollWinRef = useRef<Window | null>(null);
  commentsRef.current = comments;
  commentModeRef.current = commentMode;
  draftRef.current = draft;
  onSelectedIdChangeRef.current = onSelectedIdChange;
  onExitRef.current = onExitCommentMode;
  onEnterRef.current = onEnterCommentMode;
  onOpenPanelRef.current = onOpenPanel;

  /** 应用来自桥的几何数据（位置 + 滚动偏移）。同步模式用于同源 iframe 直接滚动回调。 */
  const applyGeometry = useCallback(
    (
      nextPositions: Record<string, PreviewCommentPosition | null>,
      scroll: { x: number; y: number },
      sync: boolean,
    ) => {
      const commit = () => {
        setPositions((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [selector, position] of Object.entries(nextPositions)) {
            const old = prev[selector];
            if (old === position) continue;
            if (
              old &&
              position &&
              old.x === position.x &&
              old.y === position.y &&
              old.width === position.width &&
              old.height === position.height
            ) {
              continue;
            }
            next[selector] = position;
            changed = true;
          }
          return changed ? next : prev;
        });
        const previous = scrollRef.current;
        if (previous.x !== scroll.x || previous.y !== scroll.y) {
          // 滚动后悬停目标位置已过期，清掉悬停框等待下一次指针移动
          scrollRef.current = scroll;
          setHoverTarget((current) => (current ? null : current));
        }
        setScrollOffset((prev) => (prev.x === scroll.x && prev.y === scroll.y ? prev : scroll));
      };
      if (sync) flushSync(commit);
      else commit();
    },
    [],
  );

  /** 读取同源 iframe 里的桥几何；桥尚未注入 / 跨域时返回 null（回退到 postMessage）。 */
  const readDirectGeometry = useCallback(() => {
    const win = currentFrame()?.contentWindow as
      | (Window & {
          __mainlineCommentReadGeometry?: () => {
            positions: Record<string, PreviewCommentPosition | null>;
            scroll: { x: number; y: number };
          };
        })
      | null;
    if (!win) return null;
    try {
      const read = win.__mainlineCommentReadGeometry;
      if (typeof read !== "function") return null;
      const geometry = read();
      if (!geometry || typeof geometry !== "object" || !geometry.positions || !geometry.scroll) {
        return null;
      }
      return {
        positions: { ...geometry.positions },
        scroll: { x: geometry.scroll.x, y: geometry.scroll.y },
      };
    } catch {
      return null;
    }
  }, []);

  const directScrollHandler = useCallback(() => {
    const geometry = readDirectGeometry();
    if (geometry) applyGeometry(geometry.positions, geometry.scroll, true);
  }, [applyGeometry, readDirectGeometry]);

  /** 给同源预览 iframe 挂真正的滚动监听：滚动事件当帧测量并 flushSync 提交，不跨帧。 */
  const attachDirectScroll = useCallback(() => {
    const win = currentFrame()?.contentWindow;
    if (!win) return false;
    try {
      if (typeof (win as Window & { __mainlineCommentReadGeometry?: unknown }).__mainlineCommentReadGeometry !== "function") {
        return false;
      }
      const previous = directScrollWinRef.current;
      if (previous && previous !== win) {
        try {
          previous.removeEventListener("scroll", directScrollHandler, true);
        } catch {
          /* ignore */
        }
      }
      win.removeEventListener("scroll", directScrollHandler, true);
      win.addEventListener("scroll", directScrollHandler, true);
    } catch {
      return false;
    }
    directScrollWinRef.current = win;
    return true;
  }, [directScrollHandler]);

  useEffect(
    () => () => {
      const win = directScrollWinRef.current;
      if (win) {
        try {
          win.removeEventListener("scroll", directScrollHandler, true);
        } catch {
          /* ignore */
        }
      }
      directScrollWinRef.current = null;
    },
    [directScrollHandler],
  );

  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const measure = () => {
      setLayerSize({ width: el.offsetWidth, height: el.offsetHeight });
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(
    () => () => {
      for (const pending of pendingValidations.current.values()) {
        window.clearTimeout(pending.timer);
      }
      pendingValidations.current.clear();
    },
    [],
  );

  const postSync = useCallback(() => {
    const frame = currentFrame();
    const win = frame?.contentWindow;
    if (!win) return;
    const selectors = commentsRef.current
      .filter(
        (comment) =>
          comment.status === "open" &&
          !isFreePositionTarget(comment.elementId, comment.selector),
      )
      .map((comment) => comment.selector);
    // 当前编辑中的元素目标也要持续跟踪位置（滚动 / 布局变化时边框跟着走）
    const currentDraft = draftRef.current;
    if (currentDraft) {
      const draftElementId = currentDraft.existing?.elementId ?? currentDraft.target.elementId;
      const draftSelector = currentDraft.existing?.selector ?? currentDraft.target.selector;
      if (draftSelector && !isFreePositionTarget(draftElementId, draftSelector)) {
        selectors.push(draftSelector);
      }
    }
    win.postMessage(commentSyncMessage(commentModeRef.current, selectors), "*");
  }, []);

  const draftSelector = draft
    ? (draft.existing?.selector ?? draft.target.selector)
    : "";
  useEffect(() => {
    postSync();
    attachDirectScroll();
  }, [frameKey, commentMode, comments, draftSelector, postSync, attachDirectScroll]);

  useEffect(() => {
    if (commentMode) return;
    // 对齐 OpenDesign 的 clearBoardComposer：退出注释模式时清空悬停目标、
    // 编辑草稿与选中状态，原型上的选中框和表单气泡一并消失。
    setHoverTarget(null);
    setDraft(null);
    onSelectedIdChangeRef.current(null);
  }, [commentMode]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const frame = currentFrame();
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data;
      if (isCommentReady(data)) {
        postSync();
        attachDirectScroll();
        return;
      }
      const hover = parseCommentHover(data);
      if (hover !== undefined) {
        setHoverTarget(hover);
        return;
      }
      if (isCommentEscape(data)) {
        if (draftRef.current) {
          if (draftIsDirty(draftRef.current) && typeof window !== "undefined" && !window.confirm("放弃尚未保存的评论？")) {
            return;
          }
          revokePendingImages(draftRef.current.images);
          setDraft(null);
          onSelectedIdChangeRef.current(null);
          return;
        }
        if (commentModeRef.current) onExitRef.current?.();
        return;
      }
      const target = parseCommentTarget(data);
      if (target) {
        if (draftIsDirty(draftRef.current)) {
          if (typeof window !== "undefined" && !window.confirm("放弃尚未保存的评论？")) return;
        }
        if (target.scroll) {
          scrollRef.current = target.scroll;
          setScrollOffset(target.scroll);
        }
        revokePendingImages(draftRef.current?.images);
        setDraft({ target, existing: null, note: "", images: [] });
        onSelectedIdChangeRef.current(null);
        return;
      }
      const geometry = parseCommentPositions(data);
      if (geometry) {
        // 滚动由同源直连监听当帧提交；消息通道继续兜底布局变化 / 跨域预览
        applyGeometry(geometry.positions, geometry.scroll, false);
        return;
      }
      const validation = parseCommentValidateResult(data);
      if (validation) {
        const pending = pendingValidations.current.get(validation.requestId);
        if (pending) {
          pendingValidations.current.delete(validation.requestId);
          window.clearTimeout(pending.timer);
          pending.resolve(validation.found);
        }
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [postSync, attachDirectScroll, applyGeometry]);

  // 侧栏或画布图钉选中已有评论时，打开编辑框
  useEffect(() => {
    if (!selectedId) {
      setDraft((prev) => (prev?.existing ? null : prev));
      return;
    }
    const comment = comments.find((item) => item.id === selectedId && item.status === "open");
    if (!comment) {
      // 评论被发送（applying / needs_review）或删除后，不再保留它的编辑框
      setDraft((prev) => (prev?.existing?.id === selectedId ? null : prev));
      onSelectedIdChangeRef.current(null);
      return;
    }
    const current = draftRef.current;
    if (current?.existing?.id === comment.id) return;
    if (draftIsDirty(current)) {
      if (typeof window !== "undefined" && !window.confirm("放弃尚未保存的评论？")) {
        onSelectedIdChangeRef.current(current?.existing?.id ?? null);
        return;
      }
    }
    setDraft({ target: targetFromComment(comment), existing: comment, note: comment.note, images: [] });
  }, [selectedId, comments]);


  const validateTarget = useCallback((selector: string): Promise<boolean> => {
    return new Promise((resolve) => {
      const win = currentFrame()?.contentWindow;
      if (!win) {
        resolve(false);
        return;
      }
      const requestId = `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const timer = window.setTimeout(() => {
        pendingValidations.current.delete(requestId);
        resolve(false);
      }, 3000);
      pendingValidations.current.set(requestId, { resolve, timer });
      win.postMessage(commentValidateMessage(requestId, selector), "*");
    });
  }, []);

  const openExisting = (comment: PreviewComment) => {
    if (draftRef.current?.existing?.id === comment.id) {
      onOpenPanelRef.current?.();
      return;
    }
    if (draftIsDirty(draftRef.current)) {
      if (typeof window !== "undefined" && !window.confirm("放弃尚未保存的评论？")) return;
    }
    setDraft({
      target: targetFromComment(comment),
      existing: comment,
      note: comment.note,
      images: [],
    });
    onSelectedIdChange(comment.id);
    onEnterRef.current?.();
    onOpenPanelRef.current?.();
  };

  const discardDraft = useCallback((next: DraftState | null) => {
    if (draftIsDirty(draftRef.current)) {
      if (typeof window !== "undefined" && !window.confirm("放弃尚未保存的评论？")) return false;
    }
    revokePendingImages(draftRef.current?.images);
    setDraft(next);
    return true;
  }, []);

  const closeDraft = useCallback(() => {
    if (!discardDraft(null)) return;
    onSelectedIdChange(null);
    // 关闭编辑框后仍保持注释模式，方便继续点选下一个目标；Esc 才退出模式
  }, [discardDraft, onSelectedIdChange]);

  // 宿主窗口里的 Esc：有编辑框先关编辑框，否则退出注释模式
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (draftRef.current) {
        event.preventDefault();
        closeDraft();
        return;
      }
      if (commentModeRef.current) {
        event.preventDefault();
        onExitRef.current?.();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeDraft]);

  /** 把草稿里的待上传图片写入项目工作目录，返回评论附件路径。 */
  const uploadDraftImages = async (images: PendingCommentImage[]): Promise<PreviewCommentAttachment[]> => {
    return Promise.all(
      images.map(async (image) => {
        const bytes = new Uint8Array(await image.file.arrayBuffer());
        const uploaded = await importAttachmentBytes(projectId, commentImageUploadName(image.file), bytes);
        return { path: uploaded.path, name: image.file.name || uploaded.name };
      }),
    );
  };

  const addImages = (files: File[]) => {
    const images = files.filter(isImageFile);
    if (images.length === 0) return;
    const prev = draftRef.current;
    if (!prev) return;
    const room = MAX_COMMENT_IMAGES - prev.images.length;
    if (room <= 0) {
      notify(`最多添加 ${MAX_COMMENT_IMAGES} 张图片`);
      return;
    }
    const accepted = images.slice(0, room);
    if (accepted.length < images.length) notify(`最多添加 ${MAX_COMMENT_IMAGES} 张图片`);
    const now = Date.now();
    const pending = accepted.map((file, index) => ({
      id: `comment-img-${now}-${index}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    const next = { ...prev, images: [...prev.images, ...pending] };
    draftRef.current = next;
    setDraft(next);
  };

  const removeImage = (id: string) => {
    const prev = draftRef.current;
    if (!prev) return;
    const target = prev.images.find((image) => image.id === id);
    if (target) revokePendingImages([target]);
    const next = { ...prev, images: prev.images.filter((image) => image.id !== id) };
    draftRef.current = next;
    setDraft(next);
  };

  const handleSave = async () => {
    if (!draft || saving) return;
    const note = draft.note.trim();
    const existing = draft.existing;
    if (existing && !canEditPreviewComment(existing, profile)) {
      notify("只能编辑自己的评论");
      return;
    }
    const hasImages = draft.images.length > 0 || (existing?.attachments?.length ?? 0) > 0;
    if (!note && !hasImages) {
      notify("请填写评论内容或添加图片");
      return;
    }
    const target = draft.target;
    const selector = existing?.selector ?? target.selector;
    const freePosition = isFreePositionTarget(existing?.elementId ?? target.elementId, selector);
    if (!freePosition && selector) {
      const found = await validateTarget(selector);
      if (!found) {
        notify("评论目标已不存在，请重新选择元素；草稿已保留");
        return;
      }
    }
    const livePosition = freePosition
      ? (existing?.position ?? target.position)
      : (positions[selector] ?? (existing ? existing.position : target.position));
    setSaving(true);
    try {
      const uploaded = draft.images.length > 0 ? await uploadDraftImages(draft.images) : [];
      const attachments = [...(existing?.attachments ?? []), ...uploaded];
      const input: PreviewCommentInput = existing
        ? {
            id: existing.id,
            filePath,
            elementId: existing.elementId,
            selector: existing.selector,
            label: existing.label,
            text: existing.text,
            note,
            position: livePosition,
            htmlHint: existing.htmlHint,
            style: existing.style,
            attachments,
          }
        : {
            filePath,
            elementId: target.elementId,
            selector: target.selector,
            label: target.label,
            text: target.text,
            note,
            position: livePosition,
            htmlHint: target.htmlHint,
            style: target.style,
            attachments,
          };
      await onSave(input);
      // 对齐 OpenDesign：保存成功后关闭编辑框，画布显示已保存的编号图钉
      revokePendingImages(draft.images);
      setDraft(null);
      onSelectedIdChange(null);
      notify(existing ? "评论已更新" : "评论已保存");
    } catch (err) {
      notify(`保存评论失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  /** 生成待发送的评论对象：复用已保存评论；未保存或已修改时按当前草稿合成。 */
  const commentForSend = (
    draftState: DraftState,
    note: string,
    attachments: PreviewCommentAttachment[],
  ): PreviewComment => {
    const existing = draftState.existing;
    const target = draftState.target;
    if (existing && note === existing.note.trim() && draftState.images.length === 0) return existing;
    const now = Date.now();
    const selector = existing?.selector ?? target.selector;
    const freePosition = isFreePositionTarget(
      existing?.elementId ?? target.elementId,
      selector,
    );
    const livePosition = freePosition
      ? (existing?.position ?? target.position)
      : (positions[selector] ?? existing?.position ?? target.position);
    return {
      id: existing?.id ?? `draft-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      filePath,
      elementId: existing?.elementId ?? target.elementId,
      selector: existing?.selector ?? target.selector,
      label: existing?.label ?? target.label,
      text: existing?.text ?? target.text,
      note,
      position: livePosition,
      htmlHint: existing?.htmlHint ?? target.htmlHint,
      style: existing?.style ?? target.style,
      status: "open",
      pinSeq: existing?.pinSeq ?? 0,
      sortKey: existing?.sortKey ?? now,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      authorId: existing?.authorId || profile.id,
      authorName: existing?.authorName || profile.name,
      authorColor: existing?.authorColor || profile.color,
      authorKind: existing?.authorKind || "member",
      attachments,
    };
  };

  const handleSend = async () => {
    if (!draft || saving) return;
    const note = draft.note.trim();
    const existing = draft.existing;
    const hasImages = draft.images.length > 0 || (existing?.attachments?.length ?? 0) > 0;
    if (!note && !hasImages) {
      notify("请填写评论内容或添加图片");
      return;
    }
    const target = draft.target;
    const selector = existing?.selector ?? target.selector;
    const freePosition = isFreePositionTarget(existing?.elementId ?? target.elementId, selector);
    if (!freePosition && selector) {
      const found = await validateTarget(selector);
      if (!found) {
        notify("评论目标已不存在，请重新选择元素；草稿已保留");
        return;
      }
    }
    setSaving(true);
    try {
      const uploaded = draft.images.length > 0 ? await uploadDraftImages(draft.images) : [];
      const attachments = [...(existing?.attachments ?? []), ...uploaded];
      const outgoing = commentForSend(draft, note, attachments);
      onSend(outgoing);
      revokePendingImages(draft.images);
      setDraft(null);
      onSelectedIdChange(null);
    } catch (err) {
      notify(`发送评论失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    const existing = draft?.existing;
    if (!existing || saving) return;
    if (!canDeletePreviewComment(existing, profile)) {
      notify("没有权限删除这条评论");
      return;
    }
    if (typeof window !== "undefined" && !window.confirm("删除这条评论？")) return;
    setSaving(true);
    try {
      await onDelete(existing.id);
      closeDraft();
      notify("评论已删除");
    } catch (err) {
      notify(`删除评论失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const openComments = comments.filter((comment) => comment.status === "open");
  const draftExisting = draft?.existing ?? null;
  const draftFreePosition = draft
    ? draftExisting
      ? isFreePositionTarget(draftExisting.elementId, draftExisting.selector)
      : isFreePositionTarget(draft.target.elementId, draft.target.selector)
    : false;
  const draftPosition: PreviewCommentPosition | null = draft
    ? draftExisting
      ? draftFreePosition
        ? viewportPosition(draftExisting.position, scrollOffset)
        : (positions[draftExisting.selector] ?? draftExisting.position)
      : draftFreePosition
        ? viewportPosition(draft.target.position, scrollOffset)
        : (positions[draft.target.selector] ?? draft.target.position)
    : null;
  const draftAnchorTarget: PreviewCommentTargetSnapshot | null = draft
    ? draftExisting
      ? targetFromComment(draftExisting)
      : draft.target
    : null;
  const composerAnchor: PreviewCommentTargetSnapshot | null =
    draftAnchorTarget && draftPosition
      ? draftFreePosition
        ? {
            ...draftAnchorTarget,
            position: draftPosition,
            hoverPoint: {
              x: draftPosition.x + draftPosition.width / 2,
              y: draftPosition.y + draftPosition.height / 2,
            },
          }
        : remapTarget(draftAnchorTarget, draftPosition)
      : draftAnchorTarget;
  const composerPos = composerAnchor ? popoverPosition(composerAnchor, layerSize, 300, 310) : { left: 14, top: 14 };
  const draftVisible = draftPosition ? positionIntersectsViewport(draftPosition, layerSize) : false;
  const hoverPos =
    commentMode && hoverTarget && !draft ? popoverPosition(hoverTarget, layerSize, 240, 132) : null;

  return (
    <div
      ref={layerRef}
      data-testid="comment-layer"
      className="pointer-events-none absolute inset-0 z-20"
    >
      {commentMode && hoverTarget && !draft ? (
        <>
          <div
            data-testid="comment-hover-box"
            className="absolute rounded-[2px] border border-[#1677ff] bg-[#1677ff]/20"
            style={{
              left: hoverTarget.position.x,
              top: hoverTarget.position.y,
              width: Math.max(0, hoverTarget.position.width),
              height: Math.max(0, hoverTarget.position.height),
            }}
          />
          {targetStyleRows(hoverTarget).length > 0 && hoverPos ? (
            <div
              data-testid="comment-hover-card"
              role="tooltip"
              className="pointer-events-none absolute w-[240px] rounded-xl border border-border bg-white p-2.5 shadow-raised"
              style={{ left: hoverPos.left, top: hoverPos.top }}
            >
              <p className="m-0 truncate text-[11px] font-semibold text-fg" title={hoverTarget.label}>
                {hoverTarget.label}
              </p>
              <StyleSummary target={hoverTarget} />
            </div>
          ) : null}
        </>
      ) : null}

      {showSavedPins ? openComments.map((comment) => {
        if (comment.elementId.startsWith("file-comment-")) return null;
        const free = isFreePositionTarget(comment.elementId, comment.selector);
        const position = free
          ? viewportPosition(comment.position, scrollOffset)
          : (positions[comment.selector] ?? comment.position);
        if (!position) return null;
        if (position.width <= 0 && position.height <= 0) return null;
        const pin = isPinElementId(comment.elementId);
        const left = pin ? position.x + position.width / 2 : position.x;
        const top = pin ? position.y + position.height / 2 : position.y;
        const active = comment.id === selectedId;
        // 对齐 OpenDesign：图钉角标显示作者名首字母，底色用作者头像颜色，编号保留在 tooltip / 侧栏
        const author = commentAuthor(comment);
        const authorInitial = Array.from(author.name.trim())[0]?.toUpperCase() ?? "?";
        return (
          <button
            key={comment.id}
            type="button"
            data-testid={`comment-pin-${comment.pinSeq}`}
            aria-label={`评论 ${comment.pinSeq}（${author.name}）：${comment.note}`}
            title={`${comment.pinSeq}. ${comment.label}: ${comment.note}`}
            className={`pointer-events-auto absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[50%_50%_50%_4px] border-2 border-white text-[11px] font-semibold text-white shadow-[0_1px_4px_rgba(0,0,0,0.35)] transition-transform hover:scale-110 ${
              active ? "ring-2 ring-[#1677ff]/40" : ""
            }`}
            style={{ left, top, background: author.color }}
            onClick={(event) => {
              event.stopPropagation();
              openExisting(comment);
            }}
          >
            {authorInitial}
          </button>
        );
      }) : null}

      {commentMode && draft && draftPosition && draftVisible ? (
        <>
          <div
            data-testid="comment-active-box"
            className="absolute rounded-[2px] border-2 border-[#1677ff] bg-[#1677ff]/20"
            style={{
              left: draftPosition.x,
              top: draftPosition.y,
              width: Math.max(4, draftPosition.width),
              height: Math.max(4, draftPosition.height),
            }}
          />
          <div
            data-testid="comment-composer"
            className="pointer-events-auto absolute w-[300px] rounded-xl border border-border bg-white p-3 shadow-raised"
            style={{ left: composerPos.left, top: composerPos.top }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-2">
              {draftExisting ? (
                <span className="mt-0.5 inline-flex h-6 min-w-6 flex-none items-center justify-center rounded-[50%_50%_50%_4px] bg-[#1677ff] px-1.5 text-[11px] font-semibold text-white">
                  {draftExisting.pinSeq}
                </span>
              ) : (
                <span className="mt-0.5 inline-flex h-6 w-6 flex-none items-center justify-center rounded-full bg-accent-soft text-accent">
                  <Icon name="comment-plus" size={13} />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-xs font-semibold text-fg" title={draftExisting?.label ?? draft.target.label}>
                  {draftExisting?.label ?? draft.target.label}
                </p>
                {draftExisting ? (
                  <p className="m-0 mt-0.5 flex items-center gap-1 text-[10px] text-muted">
                    <span
                      aria-hidden="true"
                      className="inline-flex h-3.5 w-3.5 flex-none items-center justify-center rounded-full text-[8px] font-semibold text-white"
                      style={{ background: commentAuthor(draftExisting).color }}
                    >
                      {commentAuthor(draftExisting).name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="truncate">{commentAuthor(draftExisting).name}</span>
                  </p>
                ) : null}
                {draft.target.text ? (
                  <p className="m-0 mt-0.5 line-clamp-2 text-[11px] leading-[1.35] text-muted" title={draft.target.text}>
                    {draft.target.text}
                  </p>
                ) : null}
              </div>
              {onOpenPanel ? (
                <button
                  type="button"
                  onClick={() => onOpenPanel()}
                  title="查看全部评论"
                  className="inline-flex h-6 flex-none items-center gap-0.5 rounded-md border-0 bg-transparent px-1.5 text-[11px] text-muted hover:bg-surface-warm hover:text-fg"
                >
                  全部
                  <Icon name="chevron-right" size={10} />
                </button>
              ) : null}
              <button
                type="button"
                aria-label="关闭评论编辑框"
                onClick={closeDraft}
                className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-surface-warm hover:text-fg"
              >
                <Icon name="x" size={12} />
              </button>
            </div>
            <StyleSummary target={composerAnchor ?? draft.target} />
            <CommentSavedAttachments projectId={projectId} attachments={draftExisting?.attachments} />
            {draft.images.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="comment-pending-attachments">
                {draft.images.map((image) => (
                  <div
                    key={image.id}
                    className="relative h-10 w-10 flex-none overflow-hidden rounded-lg border border-border-soft bg-surface-warm"
                    title={image.file.name}
                  >
                    <img src={image.previewUrl} alt={image.file.name} className="h-full w-full object-cover" />
                    <button
                      type="button"
                      aria-label={`移除图片 ${image.file.name}`}
                      title="移除图片"
                      onClick={() => removeImage(image.id)}
                      className="absolute right-0 top-0 inline-flex h-4 w-4 items-center justify-center rounded-bl-md border-0 bg-fg/75 text-white hover:bg-fg"
                    >
                      <Icon name="x" size={9} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            <textarea
              autoFocus
              value={draft.note}
              maxLength={2000}
              rows={3}
              readOnly={Boolean(draftExisting && !canEditPreviewComment(draftExisting, profile))}
              placeholder="评论此元素…"
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, note: event.target.value } : prev))
              }
              onPaste={(event) => {
                const files = Array.from(event.clipboardData?.files ?? []).filter(isImageFile);
                if (files.length === 0) return;
                event.preventDefault();
                addImages(files);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void handleSave();
                }
              }}
              className="mt-2 w-full resize-none rounded-lg border border-border-soft bg-white px-2.5 py-2 text-xs leading-[1.5] text-fg outline-none placeholder:text-meta focus:border-accent"
            />
            <div className="mt-2 flex items-center gap-1.5">
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                aria-label="选择图片附件"
                onChange={(event) => {
                  addImages(Array.from(event.target.files ?? []));
                  event.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                disabled={
                  saving ||
                  Boolean(draftExisting && !canEditPreviewComment(draftExisting, profile))
                }
                title="添加图片附件"
                aria-label="添加图片附件"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-muted hover:bg-surface-warm hover:text-fg disabled:opacity-50"
              >
                <Icon name="attach" size={13} />
              </button>
              {draftExisting && canDeletePreviewComment(draftExisting, profile) ? (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={saving}
                  title="删除评论"
                  className="inline-flex h-7 items-center gap-1 rounded-lg border-0 bg-transparent px-2 text-[11px] font-medium text-muted hover:bg-surface-warm hover:text-danger disabled:opacity-50"
                >
                  <Icon name="trash" size={12} />
                  删除
                </button>
              ) : null}
              <span className="min-w-0 flex-1" />
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={
                  saving ||
                  (!draft.note.trim() &&
                    draft.images.length === 0 &&
                    !(draftExisting?.attachments?.length))
                }
                title="发送到对话输入区"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-border-soft bg-white px-2.5 text-[11px] font-medium text-fg2 hover:border-border-strong hover:bg-surface-warm disabled:cursor-default disabled:opacity-50"
              >
                <Icon name="send" size={12} />
                发送到对话
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={
                  saving ||
                  (!draft.note.trim() &&
                    draft.images.length === 0 &&
                    !(draftExisting?.attachments?.length)) ||
                  Boolean(draftExisting && !canEditPreviewComment(draftExisting, profile))
                }
                className="inline-flex h-7 items-center rounded-lg border-0 bg-accent px-3 text-[11px] font-semibold text-white hover:brightness-95 disabled:cursor-default disabled:opacity-50"
              >
                {saving ? "保存中…" : draftExisting ? "保存" : "评论"}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

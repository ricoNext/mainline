import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../../icons";
import type {
  PreviewComment,
  PreviewCommentInput,
  PreviewCommentPosition,
} from "../../../types";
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
  commentMode: boolean;
  selectedId: string | null;
  onSelectedIdChange: (id: string | null) => void;
  onSave: (input: PreviewCommentInput) => Promise<PreviewComment>;
  onDelete: (id: string) => Promise<void>;
  onSend: (comment: PreviewComment) => void;
  /** 退出注释点选模式（Esc / 关闭编辑框后） */
  onExitCommentMode?: () => void;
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

interface DraftState {
  target: PreviewCommentTargetSnapshot;
  existing: PreviewComment | null;
  note: string;
}

function draftIsDirty(draft: DraftState | null): boolean {
  if (!draft) return false;
  const note = draft.note.trim();
  if (draft.existing) return note !== draft.existing.note.trim();
  return note.length > 0;
}

interface StyleRow {
  label: string;
  value: string;
  swatch?: string;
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
  projectId: _projectId,
  filePath,
  frameKey,
  comments,
  commentMode,
  selectedId,
  onSelectedIdChange,
  onSave,
  onDelete,
  onSend,
  onExitCommentMode,
  onOpenPanel,
  notify,
}: CommentLayerProps) {
  const [hoverTarget, setHoverTarget] = useState<PreviewCommentTargetSnapshot | null>(null);
  const [positions, setPositions] = useState<Record<string, PreviewCommentPosition | null>>({});
  const [scrollOffset, setScrollOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [saving, setSaving] = useState(false);
  const layerRef = useRef<HTMLDivElement>(null);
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
  const onOpenPanelRef = useRef(onOpenPanel);
  commentsRef.current = comments;
  commentModeRef.current = commentMode;
  draftRef.current = draft;
  onSelectedIdChangeRef.current = onSelectedIdChange;
  onExitRef.current = onExitCommentMode;
  onOpenPanelRef.current = onOpenPanel;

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
  }, [frameKey, commentMode, comments, draftSelector, postSync]);

  useEffect(() => {
    if (!commentMode) setHoverTarget(null);
  }, [commentMode]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const frame = currentFrame();
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data;
      if (isCommentReady(data)) {
        postSync();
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
        setDraft({ target, existing: null, note: "" });
        onSelectedIdChangeRef.current(null);
        return;
      }
      const geometry = parseCommentPositions(data);
      if (geometry) {
        setPositions((prev) => ({ ...prev, ...geometry.positions }));
        const previous = scrollRef.current;
        if (previous.x !== geometry.scroll.x || previous.y !== geometry.scroll.y) {
          // 滚动后悬停目标位置已过期，清掉悬停框等待下一次指针移动
          scrollRef.current = geometry.scroll;
          setHoverTarget(null);
        }
        setScrollOffset(geometry.scroll);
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
  }, [postSync]);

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
    setDraft({ target: targetFromComment(comment), existing: comment, note: comment.note });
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
    });
    onSelectedIdChange(comment.id);
    onOpenPanelRef.current?.();
  };

  const discardDraft = useCallback((next: DraftState | null) => {
    if (draftIsDirty(draftRef.current)) {
      if (typeof window !== "undefined" && !window.confirm("放弃尚未保存的评论？")) return false;
    }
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

  const handleSave = async () => {
    if (!draft || saving) return;
    const note = draft.note.trim();
    if (!note) {
      notify("请填写评论内容");
      return;
    }
    const existing = draft.existing;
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
        };
    setSaving(true);
    try {
      await onSave(input);
      // 对齐 OpenDesign：保存成功后关闭编辑框，画布显示已保存的编号图钉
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
  const commentForSend = (draftState: DraftState, note: string): PreviewComment => {
    const existing = draftState.existing;
    const target = draftState.target;
    if (existing && note === existing.note.trim()) return existing;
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
    };
  };

  const handleSend = async () => {
    if (!draft || saving) return;
    const note = draft.note.trim();
    if (!note) {
      notify("请填写评论内容");
      return;
    }
    const existing = draft.existing;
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
    const outgoing = commentForSend(draft, note);
    onSend(outgoing);
    setDraft(null);
    onSelectedIdChange(null);
  };

  const handleDelete = async () => {
    const existing = draft?.existing;
    if (!existing || saving) return;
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
  const hoverPos =
    commentMode && hoverTarget && !draft ? popoverPosition(hoverTarget, layerSize, 240, 132) : null;
  const activeDraftPoint =
    draft && !draftExisting && composerAnchor
      ? draftFreePosition
        ? composerAnchor.hoverPoint ?? {
            x: composerAnchor.position.x + composerAnchor.position.width / 2,
            y: composerAnchor.position.y + composerAnchor.position.height / 2,
          }
        : composerAnchor.hoverPoint ?? null
      : null;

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

      {openComments.map((comment) => {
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
        return (
          <button
            key={comment.id}
            type="button"
            data-testid={`comment-pin-${comment.pinSeq}`}
            aria-label={`评论 ${comment.pinSeq}：${comment.note}`}
            title={`${comment.pinSeq}. ${comment.label}: ${comment.note}`}
            className={`pointer-events-auto absolute flex h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[50%_50%_50%_4px] border-2 border-white px-1 text-[11px] font-semibold text-white shadow-[0_1px_4px_rgba(0,0,0,0.35)] transition-transform hover:scale-110 ${
              active ? "bg-[#282828] ring-2 ring-[#1677ff]/40" : "bg-[#1677ff]"
            }`}
            style={{ left, top }}
            onClick={(event) => {
              event.stopPropagation();
              openExisting(comment);
            }}
          >
            {comment.pinSeq}
          </button>
        );
      })}

      {draft && draftPosition ? (
        <>
          {!draftFreePosition ? (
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
          ) : null}
          {activeDraftPoint ? (
            <div
              data-testid="comment-active-pin"
              className="absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[50%_50%_50%_4px] border-2 border-white bg-[#1677ff] text-white shadow-[0_1px_4px_rgba(0,0,0,0.35)]"
              style={{ left: activeDraftPoint.x, top: activeDraftPoint.y }}
            >
              <Icon name="comment-plus" size={11} />
            </div>
          ) : null}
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
            <textarea
              autoFocus
              value={draft.note}
              maxLength={2000}
              rows={3}
              placeholder="评论此元素…"
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, note: event.target.value } : prev))
              }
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
              {draftExisting ? (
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
                disabled={saving || !draft.note.trim()}
                title="发送到对话输入区"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-border-soft bg-white px-2.5 text-[11px] font-medium text-fg2 hover:border-border-strong hover:bg-surface-warm disabled:cursor-default disabled:opacity-50"
              >
                <Icon name="send" size={12} />
                发送到对话
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || !draft.note.trim()}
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

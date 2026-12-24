import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type CSSProperties,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { createPortal, flushSync } from "react-dom";
import {
  PREVIEW_ANNOTATION_EVENT,
  type AnnotationAction,
  type AnnotationCaptureTarget,
  type AnnotationEventDetail,
} from "../../../comments";
import { Icon, type IconName } from "../../../icons";
import { capturePreviewRegion, type PreviewRegionSnapshot } from "./screenshot";

interface Point {
  x: number;
  y: number;
}
interface Stroke {
  points: Point[];
}
interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface TextMark {
  id: number;
  x: number;
  y: number;
  text: string;
}
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
type MarkTool = "box" | "pen" | "text";
type DrawDockLayout = "floating" | "docked";
type DrawDockSide = "right" | "left" | "bottom" | "top";
interface DockPlacement {
  layout: DrawDockLayout;
  side: DrawDockSide | null;
  style: CSSProperties;
}
interface CaptureWarning {
  action: AnnotationAction;
  message: string;
}

interface PreviewDrawOverlayProps {
  /** 是否处于标记模式；关闭时清空笔迹 / 框 / 文本 / 图片与备注 */
  active: boolean;
  onActiveChange: (active: boolean) => void;
  projectId: string;
  /** 当前预览文件（相对路径），随标注事件一起提交 */
  filePath: string;
  captureTarget?: AnnotationCaptureTarget | null;
  /** 是否始终把当前预览截图作为附件（OpenDesign 的标记入口为 true） */
  captureViewport?: boolean;
  /** 当前项目有任务运行中：禁用立即发送，但保留发送到输入框 / 加入队列 */
  sendDisabled?: boolean;
  sendDisabledReason?: string;
}

// 提交按钮从左到右的顺序：发送到输入框 → 加入队列 → 发送（最靠近工具栏右端）
const SUBMIT_ORDER: AnnotationAction[] = ["draft", "queue", "send"];

const STROKE_COLOR = "#ff3b30";
const STROKE_WIDTH = 4;
const TARGET_COLOR = "#1677ff";
const TEXT_FONT_FRACTION = 0.03;
const TEXT_LINE_HEIGHT = 1.25;
const TEXT_MIN_FONT_PX = 12;
const TEXT_FONT_FAMILY = "system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
const DRAW_DOCK_GAP = 12;
const DRAW_DOCK_MARGIN = 16;

// 与 OpenDesign 中文文案保持一致
const LABELS = {
  mark: "标记",
  markTool: "标记工具",
  boxSelect: "框选",
  pen: "画笔",
  textTool: "文本",
  textAnnotationRemove: "删除文本",
  undo: "撤销",
  redo: "重做",
  attachImage: "添加图片",
  attachedImages: "已添加图片",
  attachedRemove: "移除图片",
  notePlaceholder: "为这个标记添加说明",
  addToInput: "发送到输入框",
  addingToInput: "正在添加...",
  queue: "加入队列",
  queueing: "加入队列中...",
  send: "发送",
  sending: "发送中...",
  sendDisabledReason: "当前正有任务在执行",
  previewMissing: "无法截到下面的预览，请重试",
  previewMissingInk: "无法截到下面的预览，请重试，避免只附带笔迹",
  sentWithoutScreenshot: "未能截取预览，已发送标注（不含截图）。",
  timeout: "标注发送超时，请重试",
  failed: "标注发送失败，请重试",
  close: "关闭",
} as const;

function clamp(value: number, min: number, max: number) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function rectsOverlap(a: Rect, b: Rect) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function dockPlacementEquals(a: DockPlacement, b: DockPlacement) {
  return (
    a.layout === b.layout &&
    a.side === b.side &&
    a.style.left === b.style.left &&
    a.style.top === b.style.top &&
    a.style.transform === b.style.transform &&
    a.style.maxWidth === b.style.maxWidth
  );
}

function normalizedRectFromPoints(a: Point, b: Point): NormalizedRect {
  const left = Math.min(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const right = Math.max(a.x, b.x);
  const bottom = Math.max(a.y, b.y);
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

function drawNormalizedBox(
  ctx: CanvasRenderingContext2D,
  box: NormalizedRect,
  originX: number,
  originY: number,
  width: number,
  height: number,
) {
  const left = originX + box.x * width;
  const top = originY + box.y * height;
  const boxWidth = Math.max(1, box.width * width);
  const boxHeight = Math.max(1, box.height * height);
  ctx.save();
  ctx.fillStyle = "rgba(255, 59, 48, 0.10)";
  ctx.strokeStyle = STROKE_COLOR;
  ctx.lineWidth = Math.max(2, Math.round(Math.min(width, height) * 0.002));
  ctx.setLineDash([10, 6]);
  ctx.fillRect(left, top, boxWidth, boxHeight);
  ctx.strokeRect(left, top, boxWidth, boxHeight);
  ctx.restore();
}

function drawTextMarks(
  ctx: CanvasRenderingContext2D,
  marks: TextMark[],
  originX: number,
  originY: number,
  width: number,
  height: number,
  frameScaleY: number,
) {
  const fontPx = Math.max(TEXT_MIN_FONT_PX * frameScaleY, TEXT_FONT_FRACTION * height);
  const lineHeight = fontPx * TEXT_LINE_HEIGHT;
  const topPad = (lineHeight - fontPx) / 2;
  ctx.save();
  ctx.textBaseline = "top";
  ctx.font = `600 ${fontPx}px ${TEXT_FONT_FAMILY}`;
  ctx.fillStyle = STROKE_COLOR;
  ctx.shadowColor = "rgba(255,255,255,0.75)";
  ctx.shadowBlur = Math.max(1, fontPx * 0.14);
  for (const mark of marks) {
    if (mark.text.trim().length === 0) continue;
    const baseX = originX + mark.x * width;
    const baseY = originY + mark.y * height + topPad;
    mark.text.split("\n").forEach((line, index) => {
      ctx.fillText(line, baseX, baseY + index * lineHeight);
    });
  }
  ctx.restore();
}

function drawCaptureTarget(
  ctx: CanvasRenderingContext2D,
  target: AnnotationCaptureTarget | null,
  originX: number,
  originY: number,
  scaleX: number,
  scaleY: number,
) {
  if (!target) return;
  const { x, y, width, height } = target.position;
  if (![x, y, width, height].every(Number.isFinite)) return;
  if (width <= 0 || height <= 0) return;
  const left = originX + x * scaleX;
  const top = originY + y * scaleY;
  const boxWidth = Math.max(1, width * scaleX);
  const boxHeight = Math.max(1, height * scaleY);
  ctx.save();
  ctx.fillStyle = "rgba(22, 119, 255, 0.12)";
  ctx.strokeStyle = TARGET_COLOR;
  ctx.lineWidth = Math.max(2, Math.round(Math.max(scaleX, scaleY) * 2));
  ctx.setLineDash([Math.max(8, 8 * scaleX), Math.max(4, 4 * scaleX)]);
  ctx.fillRect(left, top, boxWidth, boxHeight);
  ctx.strokeRect(left, top, boxWidth, boxHeight);
  const label = (target.label || target.elementId || "").trim();
  if (label) {
    const fontSize = Math.max(12, Math.round(12 * Math.max(scaleX, scaleY)));
    ctx.font = `600 ${fontSize}px ${TEXT_FONT_FAMILY}`;
    const text = label.length > 42 ? `${label.slice(0, 39)}...` : label;
    const metrics = ctx.measureText(text);
    const padX = Math.max(6, Math.round(6 * scaleX));
    const padY = Math.max(4, Math.round(4 * scaleY));
    const labelWidth = metrics.width + padX * 2;
    const labelHeight = fontSize + padY * 2;
    const labelTop = Math.max(0, top - labelHeight - Math.max(4, 4 * scaleY));
    ctx.setLineDash([]);
    ctx.fillStyle = TARGET_COLOR;
    ctx.fillRect(left, labelTop, labelWidth, labelHeight);
    ctx.fillStyle = "#fff";
    ctx.fillText(text, left + padX, labelTop + padY + fontSize * 0.82);
  }
  ctx.restore();
}

function loadSnapshotImage(dataUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function waitForOverlayHidden(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function activePreviewIframe(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>("#frame iframe");
}

function scrollPreviewIframeBy(iframe: HTMLIFrameElement, left: number, top: number): boolean {
  const win = iframe.contentWindow;
  if (!win) return false;
  try {
    const scrollBy = win.scrollBy;
    if (typeof scrollBy === "function") {
      win.scrollBy({ left, top, behavior: "auto" });
      return true;
    }
  } catch {
    // 跨域 / sandbox 下读取 Window 属性会抛错，回退到桥消息
  }
  try {
    win.postMessage({ type: "mainline:preview-scroll-by", left, top }, "*");
    return true;
  } catch {
    return false;
  }
}

const OVERLAY_CSS = `
.preview-draw-active iframe {
  pointer-events: none !important;
  user-select: none !important;
  -webkit-user-select: none !important;
}
.preview-draw-note-input::placeholder {
  color: rgba(255, 225, 210, 0.86);
}
.preview-draw-note-input:focus {
  background: rgba(218, 97, 56, 0.26) !important;
  border-color: rgba(255, 184, 140, 0.95) !important;
  box-shadow: 0 0 0 3px rgba(218, 97, 56, 0.34), 0 0 18px rgba(218, 97, 56, 0.24) !important;
}
.preview-draw-text-remove {
  opacity: 0;
  transform: scale(0.9);
  transition: opacity 140ms cubic-bezier(0.23, 1, 0.32, 1), transform 140ms cubic-bezier(0.23, 1, 0.32, 1);
}
.preview-draw-text-mark:hover .preview-draw-text-remove,
.preview-draw-text-remove:focus-visible {
  opacity: 1;
  transform: scale(1);
}
.preview-draw-text-remove:hover {
  background: rgba(42, 42, 46, 0.62);
  color: #fff;
}
`;

export function PreviewDrawOverlay({
  active,
  onActiveChange,
  projectId,
  filePath,
  captureTarget = null,
  captureViewport = false,
  sendDisabled = false,
  sendDisabledReason,
}: PreviewDrawOverlayProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [note, setNote] = useState("");
  const [markTool, setMarkTool] = useState<MarkTool>("box");
  const strokesRef = useRef<Stroke[]>([]);
  const undoneStrokesRef = useRef<Stroke[]>([]);
  const drawingRef = useRef<Stroke | null>(null);
  const selectionBoxesRef = useRef<NormalizedRect[]>([]);
  const boxDraftRef = useRef<{ start: Point; current: Point } | null>(null);
  const composingRef = useRef(false);
  const [textMarks, setTextMarks] = useState<TextMark[]>([]);
  const textMarksRef = useRef<TextMark[]>([]);
  const textIdRef = useRef(0);
  const [editingTextId, setEditingTextId] = useState<number | null>(null);
  const textAreaRefs = useRef<Map<number, HTMLTextAreaElement>>(new Map());
  const textWrapRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const textDragRef = useRef<{
    id: number;
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    curX: number;
    curY: number;
    moved: boolean;
  } | null>(null);
  const lastTextTapRef = useRef<{ id: number; time: number } | null>(null);
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [hasInk, setHasInk] = useState(false);
  const [hasBox, setHasBox] = useState(false);
  const [hasText, setHasText] = useState(false);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const [pendingAction, setPendingAction] = useState<AnnotationAction | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [extraFiles, setExtraFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [imagePreviews, setImagePreviews] = useState<{ file: File; url: string }[]>([]);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [captureWarning, setCaptureWarning] = useState<CaptureWarning | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [dockPlacement, setDockPlacement] = useState<DockPlacement>({
    layout: "docked",
    side: null,
    style: { position: "fixed", left: 0, top: 0, transform: "none", bottom: "auto", visibility: "hidden" },
  });
  const sending = pendingAction !== null;
  const sendingRef = useRef(false);

  const bumpLayoutRevision = useCallback(() => {
    setLayoutRevision((value) => value + 1);
  }, []);

  const redraw = useCallback(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    if (typeof window.CanvasRenderingContext2D === "undefined") return;
    const ctx = cvs.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cvs.width, cvs.height);
    ctx.strokeStyle = STROKE_COLOR;
    const dpr = window.devicePixelRatio || 1;
    ctx.lineWidth = STROKE_WIDTH * dpr;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const all = drawingRef.current ? [...strokesRef.current, drawingRef.current] : strokesRef.current;
    for (const box of selectionBoxesRef.current) drawNormalizedBox(ctx, box, 0, 0, cvs.width, cvs.height);
    const draft = boxDraftRef.current
      ? normalizedRectFromPoints(boxDraftRef.current.start, boxDraftRef.current.current)
      : null;
    if (draft) drawNormalizedBox(ctx, draft, 0, 0, cvs.width, cvs.height);
    for (const stroke of all) {
      const first = stroke.points[0];
      if (!first) continue;
      ctx.beginPath();
      ctx.moveTo(first.x * cvs.width, first.y * cvs.height);
      for (let i = 1; i < stroke.points.length; i++) {
        const point = stroke.points[i];
        if (!point) continue;
        ctx.lineTo(point.x * cvs.width, point.y * cvs.height);
      }
      ctx.stroke();
    }
  }, []);

  const redrawFrameRef = useRef<number | null>(null);
  const scheduleRedraw = useCallback(() => {
    if (redrawFrameRef.current !== null) return;
    redrawFrameRef.current = requestAnimationFrame(() => {
      redrawFrameRef.current = null;
      redraw();
    });
  }, [redraw]);
  useEffect(
    () => () => {
      if (redrawFrameRef.current !== null) cancelAnimationFrame(redrawFrameRef.current);
    },
    [],
  );

  useEffect(() => {
    const wrap = wrapRef.current;
    const cvs = canvasRef.current;
    if (!wrap || !cvs) return;
    const resize = () => {
      // 画布尺寸取未变换的布局尺寸（offsetWidth/Height）：外层预览有 transform: scale()
      const width = wrap.offsetWidth;
      const height = wrap.offsetHeight;
      const dpr = window.devicePixelRatio || 1;
      cvs.width = Math.max(1, Math.floor(width * dpr));
      cvs.height = Math.max(1, Math.floor(height * dpr));
      cvs.style.width = `${width}px`;
      cvs.style.height = `${height}px`;
      setFrameSize((cur) => (cur.w === width && cur.h === height ? cur : { w: width, h: height }));
      redraw();
    };
    resize();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(resize);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [redraw, active, hasInk, hasBox, hasText]);

  function syncHistoryState() {
    setHasInk(strokesRef.current.length > 0);
    setHasBox(selectionBoxesRef.current.length > 0);
    setHasText(textMarksRef.current.some((mark) => mark.text.trim().length > 0));
    setUndoCount(strokesRef.current.length);
    setRedoCount(undoneStrokesRef.current.length);
  }

  function commitTextMarks(next: TextMark[]) {
    textMarksRef.current = next;
    setTextMarks(next);
    setHasText(next.some((mark) => mark.text.trim().length > 0));
  }

  function pointFromEvent(e: PointerEvent): Point {
    const cvs = canvasRef.current;
    if (!cvs) return { x: 0, y: 0 };
    const rect = cvs.getBoundingClientRect();
    const x = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
    const y = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0;
    return { x: clamp01(x), y: clamp01(y) };
  }

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (!active) return;
    e.preventDefault();
    if (sending) return;
    if (markTool === "text") {
      const point = pointFromEvent(e);
      const id = (textIdRef.current += 1);
      commitTextMarks([...textMarksRef.current, { id, x: point.x, y: point.y, text: "" }]);
      setEditingTextId(id);
      return;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const point = pointFromEvent(e);
    if (markTool === "box") {
      boxDraftRef.current = { start: point, current: point };
      syncHistoryState();
      redraw();
      return;
    }
    drawingRef.current = { points: [point] };
    redraw();
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!active) return;
    e.preventDefault();
    if (sending) return;
    if (boxDraftRef.current) {
      boxDraftRef.current.current = pointFromEvent(e);
      scheduleRedraw();
      return;
    }
    if (!drawingRef.current) return;
    drawingRef.current.points.push(pointFromEvent(e));
    scheduleRedraw();
  }

  function onPointerUp(e: PointerEvent<HTMLCanvasElement>) {
    if (!active) return;
    e.preventDefault();
    if (sending) return;
    if (redrawFrameRef.current !== null) {
      cancelAnimationFrame(redrawFrameRef.current);
      redrawFrameRef.current = null;
    }
    if (boxDraftRef.current) {
      boxDraftRef.current.current = pointFromEvent(e);
      const next = normalizedRectFromPoints(boxDraftRef.current.start, boxDraftRef.current.current);
      boxDraftRef.current = null;
      if (next.width >= 0.006 && next.height >= 0.006) {
        selectionBoxesRef.current = [...selectionBoxesRef.current, next];
        bumpLayoutRevision();
      }
      syncHistoryState();
      redraw();
      return;
    }
    if (!drawingRef.current) return;
    if (drawingRef.current.points.length > 1) {
      strokesRef.current.push(drawingRef.current);
      undoneStrokesRef.current = [];
      bumpLayoutRevision();
      syncHistoryState();
    }
    drawingRef.current = null;
    redraw();
  }

  function onCanvasWheel(e: WheelEvent<HTMLCanvasElement>) {
    if (!active || sending) return;
    const iframe = activePreviewIframe();
    if (!iframe) return;
    if (scrollPreviewIframeBy(iframe, e.deltaX, e.deltaY)) e.preventDefault();
  }

  function resetTextEditingState() {
    textAreaRefs.current.clear();
    textWrapRefs.current.clear();
    textDragRef.current = null;
    lastTextTapRef.current = null;
    setEditingTextId(null);
  }

  function clearInk() {
    strokesRef.current = [];
    undoneStrokesRef.current = [];
    drawingRef.current = null;
    selectionBoxesRef.current = [];
    boxDraftRef.current = null;
    resetTextEditingState();
    commitTextMarks([]);
    syncHistoryState();
    redraw();
    bumpLayoutRevision();
  }

  const autosizeTextArea = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.width = "0px";
    el.style.height = "0px";
    el.style.width = `${el.scrollWidth + 2}px`;
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  function updateTextMark(id: number, text: string) {
    commitTextMarks(textMarksRef.current.map((mark) => (mark.id === id ? { ...mark, text } : mark)));
  }

  function removeTextMark(id: number) {
    textAreaRefs.current.delete(id);
    textWrapRefs.current.delete(id);
    commitTextMarks(textMarksRef.current.filter((mark) => mark.id !== id));
  }

  function handleTextBlur(id: number) {
    setEditingTextId((cur) => (cur === id ? null : cur));
    const mark = textMarksRef.current.find((item) => item.id === id);
    if (mark && mark.text.trim() === "") removeTextMark(id);
  }

  useEffect(() => {
    if (editingTextId === null) return;
    const el = textAreaRefs.current.get(editingTextId);
    if (el) {
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
  }, [editingTextId, textMarks]);

  function onTextPointerDown(e: PointerEvent<HTMLDivElement>, mark: TextMark) {
    if (editingTextId === mark.id) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    textDragRef.current = {
      id: mark.id,
      pointerId: e.pointerId,
      startX: (e.clientX - rect.left) / rect.width,
      startY: (e.clientY - rect.top) / rect.height,
      originX: mark.x,
      originY: mark.y,
      curX: mark.x,
      curY: mark.y,
      moved: false,
    };
  }

  function onTextPointerMove(e: PointerEvent<HTMLDivElement>, mark: TextMark) {
    const drag = textDragRef.current;
    if (!drag || drag.id !== mark.id) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const nx = clamp01(drag.originX + ((e.clientX - rect.left) / rect.width - drag.startX));
    const ny = clamp01(drag.originY + ((e.clientY - rect.top) / rect.height - drag.startY));
    drag.curX = nx;
    drag.curY = ny;
    if (Math.abs(nx - drag.originX) > 0.002 || Math.abs(ny - drag.originY) > 0.002) drag.moved = true;
    const el = e.currentTarget;
    el.style.left = `${nx * 100}%`;
    el.style.top = `${ny * 100}%`;
  }

  function onTextPointerUp(e: PointerEvent<HTMLDivElement>, mark: TextMark) {
    const drag = textDragRef.current;
    if (!drag || drag.id !== mark.id) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    textDragRef.current = null;
    if (drag.moved) {
      commitTextMarks(
        textMarksRef.current.map((item) =>
          item.id === mark.id ? { ...item, x: drag.curX, y: drag.curY } : item,
        ),
      );
      lastTextTapRef.current = null;
      return;
    }
    const prev = lastTextTapRef.current;
    if (prev && prev.id === mark.id && e.timeStamp - prev.time < 320) {
      lastTextTapRef.current = null;
      setEditingTextId(mark.id);
    } else {
      lastTextTapRef.current = { id: mark.id, time: e.timeStamp };
    }
  }

  useEffect(() => {
    textAreaRefs.current.forEach((el) => autosizeTextArea(el));
  }, [frameSize, textMarks, autosizeTextArea]);

  function addExtraFiles(files: FileList | File[] | null) {
    if (!files) return;
    const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) return;
    setExtraFiles((cur) => [...cur, ...images]);
    bumpLayoutRevision();
  }

  function onFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    addExtraFiles(e.target.files);
    e.target.value = "";
  }

  function onNotePaste(e: ClipboardEvent<HTMLInputElement>) {
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;
    const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) return;
    e.preventDefault();
    addExtraFiles(images);
  }

  function removeExtraFile(index: number) {
    setExtraFiles((cur) => cur.filter((_, i) => i !== index));
    setPreviewIndex(null);
    bumpLayoutRevision();
  }

  function selectMarkTool(nextTool: MarkTool) {
    if (nextTool !== "text" && editingTextId !== null) {
      // 切到其他工具时结束文本编辑；空文本会被删除
      textAreaRefs.current.get(editingTextId)?.blur();
    }
    setMarkTool(nextTool);
  }

  useEffect(() => {
    const next = extraFiles.map((file) => ({ file, url: URL.createObjectURL(file) }));
    setImagePreviews(next);
    return () => {
      next.forEach((item) => URL.revokeObjectURL(item.url));
    };
  }, [extraFiles]);

  useEffect(() => {
    if (previewIndex === null) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPreviewIndex(null);
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [previewIndex]);

  function undoStroke() {
    if (sending) return;
    if (boxDraftRef.current) {
      boxDraftRef.current = null;
      syncHistoryState();
      redraw();
      bumpLayoutRevision();
      return;
    }
    if (selectionBoxesRef.current.length > 0) {
      selectionBoxesRef.current = selectionBoxesRef.current.slice(0, -1);
      syncHistoryState();
      redraw();
      bumpLayoutRevision();
      return;
    }
    const stroke = strokesRef.current.pop();
    if (!stroke) return;
    undoneStrokesRef.current.push(stroke);
    drawingRef.current = null;
    syncHistoryState();
    redraw();
    bumpLayoutRevision();
  }

  function redoStroke() {
    if (sending) return;
    const stroke = undoneStrokesRef.current.pop();
    if (!stroke) return;
    strokesRef.current.push(stroke);
    drawingRef.current = null;
    syncHistoryState();
    redraw();
    bumpLayoutRevision();
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (sending) return;
        onActiveChange(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redoStroke();
        else undoStroke();
      }
    }
    if (!active) return undefined;
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, onActiveChange, sending]);

  useEffect(() => {
    if (active) return;
    strokesRef.current = [];
    undoneStrokesRef.current = [];
    drawingRef.current = null;
    selectionBoxesRef.current = [];
    boxDraftRef.current = null;
    resetTextEditingState();
    commitTextMarks([]);
    setExtraFiles([]);
    setPreviewIndex(null);
    setCaptureWarning(null);
    syncHistoryState();
    redraw();
    bumpLayoutRevision();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, redraw]);

  function canvasLayoutSize(): { w: number; h: number } {
    const cvs = canvasRef.current;
    const w = cvs?.offsetWidth || frameSize.w || 1;
    const h = cvs?.offsetHeight || frameSize.h || 1;
    return { w: Math.max(1, w), h: Math.max(1, h) };
  }

  function normalizedRectToLayoutRect(box: NormalizedRect): Rect | null {
    const { w, h } = canvasLayoutSize();
    if (w <= 0 || h <= 0) return null;
    return {
      x: box.x * w,
      y: box.y * h,
      width: Math.max(1, box.width * w),
      height: Math.max(1, box.height * h),
    };
  }

  function normalizedRectToVisualRect(box: NormalizedRect): Rect | null {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: box.x * rect.width,
      y: box.y * rect.height,
      width: Math.max(1, box.width * rect.width),
      height: Math.max(1, box.height * rect.height),
    };
  }

  function unionRects(rects: Rect[]): Rect | null {
    if (rects.length === 0) return null;
    const left = Math.min(...rects.map((box) => box.x));
    const top = Math.min(...rects.map((box) => box.y));
    const right = Math.max(...rects.map((box) => box.x + box.width));
    const bottom = Math.max(...rects.map((box) => box.y + box.height));
    return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  }

  function boxBoundsLayout(): Rect | null {
    return unionRects(
      selectionBoxesRef.current
        .map((box) => normalizedRectToLayoutRect(box))
        .filter((box): box is Rect => Boolean(box)),
    );
  }

  function lastBoxBoundsVisual(): Rect | null {
    const last = selectionBoxesRef.current[selectionBoxesRef.current.length - 1];
    return last ? normalizedRectToVisualRect(last) : null;
  }

  function strokeRect(points: Point[], visual: boolean): Rect | null {
    if (points.length === 0) return null;
    let w = 1;
    let h = 1;
    if (visual) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return null;
      w = rect.width;
      h = rect.height;
    } else {
      const size = canvasLayoutSize();
      w = size.w;
      h = size.h;
    }
    const xs = points.map((point) => point.x * w);
    const ys = points.map((point) => point.y * h);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const maxX = Math.max(...xs);
    const maxY = Math.max(...ys);
    const pad = 8;
    return {
      x: Math.max(0, minX - pad),
      y: Math.max(0, minY - pad),
      width: Math.max(1, maxX - minX + pad * 2),
      height: Math.max(1, maxY - minY + pad * 2),
    };
  }

  function strokeBoundsLayout(): Rect | null {
    const points = strokesRef.current.flatMap((stroke) => stroke.points);
    return points.length > 0 ? strokeRect(points, false) : null;
  }

  function lastStrokeBoundsVisual(): Rect | null {
    const last = strokesRef.current[strokesRef.current.length - 1];
    return last ? strokeRect(last.points, true) : null;
  }

  function textBoundsLayout(): Rect | null {
    const cvs = canvasRef.current;
    const rect = cvs?.getBoundingClientRect();
    if (!cvs || !rect || rect.width <= 0 || rect.height <= 0) return null;
    const scaleX = rect.width / Math.max(1, cvs.offsetWidth);
    const scaleY = rect.height / Math.max(1, cvs.offsetHeight);
    const { w, h } = canvasLayoutSize();
    const rects: Rect[] = [];
    for (const mark of textMarksRef.current) {
      if (mark.text.trim().length === 0) continue;
      const el = textAreaRefs.current.get(mark.id);
      if (el) {
        const box = el.getBoundingClientRect();
        rects.push({
          x: (box.left - rect.left) / scaleX,
          y: (box.top - rect.top) / scaleY,
          width: Math.max(1, box.width / scaleX),
          height: Math.max(1, box.height / scaleY),
        });
      } else {
        rects.push({ x: mark.x * w, y: mark.y * h, width: 1, height: 1 });
      }
    }
    return unionRects(rects);
  }

  function annotationBounds(): { x: number; y: number; width: number; height: number } | undefined {
    const target = captureTarget?.position ?? null;
    const bounds = [boxBoundsLayout(), strokeBoundsLayout(), textBoundsLayout(), target].filter(
      (item): item is { x: number; y: number; width: number; height: number } => Boolean(item),
    );
    if (bounds.length === 0) return undefined;
    const union = unionRects(bounds);
    return union ?? undefined;
  }

  function targetVisualRect(): Rect | null {
    if (!captureTarget) return null;
    const cvs = canvasRef.current;
    if (!cvs) return null;
    const rect = cvs.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const scaleX = rect.width / Math.max(1, cvs.offsetWidth);
    const scaleY = rect.height / Math.max(1, cvs.offsetHeight);
    const { x, y, width, height } = captureTarget.position;
    return { x: x * scaleX, y: y * scaleY, width: width * scaleX, height: height * scaleY };
  }

  function anchorBounds(): Rect | null {
    return lastBoxBoundsVisual() ?? lastStrokeBoundsVisual() ?? targetVisualRect();
  }

  function markKind(): "click" | "stroke" | "click+stroke" | undefined {
    const hasTarget = Boolean(captureTarget);
    const hasVisualMark =
      strokesRef.current.length > 0 ||
      selectionBoxesRef.current.length > 0 ||
      textMarksRef.current.some((mark) => mark.text.trim().length > 0);
    if (hasTarget && hasVisualMark) return "click+stroke";
    if (hasTarget) return "click";
    if (hasVisualMark) return "stroke";
    return undefined;
  }

  async function compositeWithBackground(snap: PreviewRegionSnapshot): Promise<Blob | null> {
    const out = document.createElement("canvas");
    out.width = snap.width;
    out.height = snap.height;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    const bg = await loadSnapshotImage(snap.dataUrl);
    if (!bg) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(bg, 0, 0, snap.width, snap.height);
    // 归一化标注相对 iframe 布局盒；截图可能只包含 iframe 的可见裁剪区域
    const frameLeft = (snap.frameLeft - snap.viewLeft) * snap.scaleX;
    const frameTop = (snap.frameTop - snap.viewTop) * snap.scaleY;
    const frameWidth = snap.frameWidth * snap.scaleX;
    const frameHeight = snap.frameHeight * snap.scaleY;
    const frameScaleX = frameWidth / Math.max(1, snap.frameLayoutWidth);
    const frameScaleY = frameHeight / Math.max(1, snap.frameLayoutHeight);
    drawCaptureTarget(ctx, captureTarget, frameLeft, frameTop, frameScaleX, frameScaleY);
    for (const box of selectionBoxesRef.current) {
      drawNormalizedBox(ctx, box, frameLeft, frameTop, frameWidth, frameHeight);
    }
    ctx.strokeStyle = STROKE_COLOR;
    ctx.lineWidth = STROKE_WIDTH * Math.max(frameScaleX, frameScaleY);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const stroke of strokesRef.current) {
      const first = stroke.points[0];
      if (!first) continue;
      ctx.beginPath();
      ctx.moveTo(frameLeft + first.x * frameWidth, frameTop + first.y * frameHeight);
      for (let i = 1; i < stroke.points.length; i++) {
        const point = stroke.points[i];
        if (!point) continue;
        ctx.lineTo(frameLeft + point.x * frameWidth, frameTop + point.y * frameHeight);
      }
      ctx.stroke();
    }
    drawTextMarks(ctx, textMarksRef.current, frameLeft, frameTop, frameWidth, frameHeight, frameScaleY);
    return new Promise((resolve) => out.toBlob((blob) => resolve(blob), "image/png"));
  }

  async function captureAnnotationBlob(): Promise<Blob | null> {
    const iframe = activePreviewIframe();
    if (!iframe) return null;
    flushSync(() => setCapturing(true));
    try {
      await waitForOverlayHidden();
      const snap = await capturePreviewRegion(iframe);
      return await compositeWithBackground(snap);
    } catch (err) {
      console.warn("[mark] 截取预览失败：", err);
      return null;
    } finally {
      flushSync(() => setCapturing(false));
    }
  }

  async function send(action: AnnotationAction) {
    if (sendingRef.current) return;
    const hasTarget = Boolean(captureTarget);
    const hasMarks =
      strokesRef.current.length > 0 ||
      selectionBoxesRef.current.length > 0 ||
      textMarksRef.current.some((mark) => mark.text.trim().length > 0);
    const shouldCapture = hasMarks || hasTarget || captureViewport;
    const canSubmit = shouldCapture || Boolean(note.trim()) || extraFiles.length > 0;
    if (!canSubmit) return;
    if (action === "send" && sendDisabled) return;
    sendingRef.current = true;
    setCaptureWarning(null);
    setPendingAction(action);
    try {
      let file: File | null = null;
      if (shouldCapture) {
        const blob = await captureAnnotationBlob();
        if (blob) {
          const ts = new Date().toISOString().replace(/[:.]/g, "-");
          file = new File([blob], `drawing-${ts}.png`, { type: "image/png" });
        } else if (!note.trim() && extraFiles.length === 0) {
          setCaptureWarning({
            action,
            message:
              captureViewport && !hasMarks && !hasTarget
                ? LABELS.previewMissing
                : LABELS.previewMissingInk,
          });
          return;
        }
      }
      const sentWithoutScreenshot = shouldCapture && !file;
      const kind = markKind();
      const result = await new Promise<{ ok: boolean; message?: string }>((resolve) => {
        let settled = false;
        const finish = (next: { ok: boolean; message?: string }) => {
          if (settled) return;
          settled = true;
          resolve(next);
        };
        window.setTimeout(() => finish({ ok: false, message: LABELS.timeout }), 60000);
        const detail: AnnotationEventDetail = {
          projectId,
          file,
          note: note.trim(),
          action,
          filePath: captureTarget?.filePath || filePath,
          markKind: kind,
          bounds: kind ? annotationBounds() : undefined,
          target: captureTarget,
          extraFiles: extraFiles.length ? extraFiles : undefined,
          ack: finish,
        };
        window.dispatchEvent(new CustomEvent<AnnotationEventDetail>(PREVIEW_ANNOTATION_EVENT, { detail }));
      });
      if (!result.ok) {
        setCaptureWarning({ action, message: result.message || LABELS.failed });
        return;
      }
      clearInk();
      // Degraded sends keep the user honest about what the agent received:
      // the note went out, the pixels did not.
      setCaptureWarning(
        sentWithoutScreenshot ? { action, message: LABELS.sentWithoutScreenshot } : null,
      );
      setNote("");
      setExtraFiles([]);
      setPreviewIndex(null);
    } finally {
      sendingRef.current = false;
      setPendingAction(null);
    }
  }

  // 工具栏浮层定位：锚定最近一次框选 / 笔画 / 目标；没有锚点时停在画布底部居中
  useLayoutEffect(() => {
    if (!active) return;
    const wrap = wrapRef.current;
    const dock = dockRef.current;
    if (!wrap || !dock) return;
    const host = document.getElementById("canvasBody") ?? wrap;
    const hostRect = host.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    if (hostRect.width <= 32 || hostRect.height <= 32 || dockRect.width <= 0 || dockRect.height <= 0) return;

    const viewLeft = Math.max(hostRect.left, 0);
    const viewTop = Math.max(hostRect.top, 0);
    const viewRight = Math.min(hostRect.right, window.innerWidth);
    const viewBottom = Math.min(hostRect.bottom, window.innerHeight);
    if (viewRight - viewLeft <= 32 || viewBottom - viewTop <= 32) return;
    const maxWidth = Math.max(0, viewRight - viewLeft - DRAW_DOCK_MARGIN * 2);
    const safeLeft = viewLeft + DRAW_DOCK_MARGIN;
    const safeTop = viewTop + DRAW_DOCK_MARGIN;
    const safeRight = Math.max(safeLeft, viewRight - dockRect.width - DRAW_DOCK_MARGIN);
    const safeBottom = Math.max(safeTop, viewBottom - dockRect.height - DRAW_DOCK_MARGIN);
    const docked: DockPlacement = {
      layout: "docked",
      side: null,
      style: {
        position: "fixed",
        left: Math.round(clamp(viewLeft + (viewRight - viewLeft - dockRect.width) / 2, safeLeft, safeRight)),
        top: Math.round(clamp(viewBottom - DRAW_DOCK_MARGIN - dockRect.height, safeTop, safeBottom)),
        transform: "none",
        bottom: "auto",
        maxWidth,
        visibility: "visible",
      },
    };

    const anchor = anchorBounds();
    if (!anchor) {
      setDockPlacement((current) => (dockPlacementEquals(current, docked) ? current : docked));
      return;
    }
    const anchorScreen: Rect = {
      x: wrapRect.left + anchor.x,
      y: wrapRect.top + anchor.y,
      width: anchor.width,
      height: anchor.height,
    };
    const centeredLeft = anchorScreen.x + anchorScreen.width / 2 - dockRect.width / 2;
    const centeredTop = anchorScreen.y + anchorScreen.height / 2 - dockRect.height / 2;
    const candidates: Array<{ side: DrawDockSide; left: number; top: number; fits: boolean }> = [
      {
        side: "right",
        left: anchorScreen.x + anchorScreen.width + DRAW_DOCK_GAP,
        top: centeredTop,
        fits: anchorScreen.x + anchorScreen.width + DRAW_DOCK_GAP + dockRect.width <= viewRight - DRAW_DOCK_MARGIN,
      },
      {
        side: "left",
        left: anchorScreen.x - DRAW_DOCK_GAP - dockRect.width,
        top: centeredTop,
        fits: anchorScreen.x - DRAW_DOCK_GAP - dockRect.width >= viewLeft + DRAW_DOCK_MARGIN,
      },
      {
        side: "bottom",
        left: centeredLeft,
        top: anchorScreen.y + anchorScreen.height + DRAW_DOCK_GAP,
        fits: anchorScreen.y + anchorScreen.height + DRAW_DOCK_GAP + dockRect.height <= viewBottom - DRAW_DOCK_MARGIN,
      },
      {
        side: "top",
        left: centeredLeft,
        top: anchorScreen.y - DRAW_DOCK_GAP - dockRect.height,
        fits: anchorScreen.y - DRAW_DOCK_GAP - dockRect.height >= viewTop + DRAW_DOCK_MARGIN,
      },
    ];
    let nextPlacement = docked;
    for (const candidate of candidates) {
      if (!candidate.fits) continue;
      const clampedLeft = clamp(candidate.left, safeLeft, safeRight);
      const clampedTop = clamp(candidate.top, safeTop, safeBottom);
      const candidateRect: Rect = {
        x: clampedLeft,
        y: clampedTop,
        width: dockRect.width,
        height: dockRect.height,
      };
      if (rectsOverlap(candidateRect, anchorScreen)) continue;
      nextPlacement = {
        layout: "floating",
        side: candidate.side,
        style: {
          position: "fixed",
          left: Math.round(clampedLeft),
          top: Math.round(clampedTop),
          transform: "none",
          bottom: "auto",
          maxWidth,
          visibility: "visible",
        },
      };
      break;
    }
    setDockPlacement((current) => (dockPlacementEquals(current, nextPlacement) ? current : nextPlacement));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    active,
    captureTarget,
    layoutRevision,
    imagePreviews.length,
    captureWarning?.message,
    frameSize,
  ]);

  useEffect(() => {
    if (!active) return undefined;
    const recompute = () => setLayoutRevision((value) => value + 1);
    window.addEventListener("resize", recompute);
    const host = document.getElementById("canvasBody");
    host?.addEventListener("scroll", recompute, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(recompute) : null;
    if (observer) {
      if (wrapRef.current) observer.observe(wrapRef.current);
      if (host) observer.observe(host);
      if (dockRef.current) observer.observe(dockRef.current);
    }
    return () => {
      window.removeEventListener("resize", recompute);
      host?.removeEventListener("scroll", recompute);
      observer?.disconnect();
    };
  }, [active]);

  const overlayPointer = active ? "auto" : "none";
  const showCanvas = active || hasInk || hasBox || hasText;
  const textLayerVisible = active || hasText;
  const textFontPx = Math.max(TEXT_MIN_FONT_PX, TEXT_FONT_FRACTION * frameSize.h);
  const canSubmit =
    hasInk ||
    hasBox ||
    hasText ||
    Boolean(captureTarget) ||
    captureViewport ||
    Boolean(note.trim()) ||
    extraFiles.length > 0;
  const activePreview = previewIndex !== null ? imagePreviews[previewIndex] ?? null : null;
  const canAddToInput = canSubmit;
  const canSend = canSubmit && !sendDisabled;
  const canUndo = (undoCount > 0 || hasBox) && !sending;
  const canRedo = redoCount > 0 && !sending;
  const chromeHidden = capturing;

  const markToolOptions: { tool: MarkTool; label: string; icon: IconName }[] = [
    { tool: "box", label: LABELS.boxSelect, icon: "select-box" },
    { tool: "pen", label: LABELS.pen, icon: "draw-pen" },
    { tool: "text", label: LABELS.textTool, icon: "text" },
  ];

  const submitOptions: {
    action: AnnotationAction;
    label: string;
    pendingLabel: string;
    title: string;
    icon: IconName;
    enabled: boolean;
  }[] = [
    {
      action: "draft",
      label: LABELS.addToInput,
      pendingLabel: LABELS.addingToInput,
      title: LABELS.addToInput,
      icon: "input-field",
      enabled: canAddToInput,
    },
    {
      action: "queue",
      label: LABELS.queue,
      pendingLabel: LABELS.queueing,
      title: LABELS.queue,
      icon: "list-check",
      enabled: canSubmit,
    },
    {
      action: "send",
      label: LABELS.send,
      pendingLabel: LABELS.sending,
      title: sendDisabled ? sendDisabledReason ?? LABELS.sendDisabledReason : LABELS.send,
      icon: "send",
      enabled: canSend,
    },
  ];

  return (
    <div
      ref={wrapRef}
      data-testid="draw-overlay"
      data-draw-active={active ? "true" : "false"}
      className="pointer-events-none absolute inset-0 z-30"
    >
      <style>{OVERLAY_CSS}</style>
      {showCanvas ? (
        <canvas
          ref={canvasRef}
          data-testid="draw-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onCanvasWheel}
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: overlayPointer,
            cursor: active ? (markTool === "text" ? "text" : "crosshair") : "default",
            visibility: chromeHidden ? "hidden" : "visible",
            touchAction: "none",
            userSelect: "none",
            WebkitUserSelect: "none",
            WebkitTouchCallout: "none",
            zIndex: 80,
          }}
        />
      ) : null}
      {textLayerVisible ? (
        <div
          className="preview-draw-text-layer"
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            visibility: chromeHidden ? "hidden" : "visible",
            zIndex: 81,
          }}
        >
          {textMarks.map((mark) => {
            const editing = editingTextId === mark.id;
            return (
              <div
                key={mark.id}
                className="preview-draw-text-mark group"
                ref={(el) => {
                  if (el) textWrapRefs.current.set(mark.id, el);
                  else textWrapRefs.current.delete(mark.id);
                }}
                onPointerDown={(e) => onTextPointerDown(e, mark)}
                onPointerMove={(e) => onTextPointerMove(e, mark)}
                onPointerUp={(e) => onTextPointerUp(e, mark)}
                onPointerCancel={(e) => onTextPointerUp(e, mark)}
                style={{
                  position: "absolute",
                  left: `${mark.x * 100}%`,
                  top: `${mark.y * 100}%`,
                  display: "block",
                  pointerEvents: markTool === "text" ? "auto" : "none",
                  cursor: editing ? "default" : "move",
                  touchAction: "none",
                }}
              >
                <textarea
                  ref={(el) => {
                    if (el) {
                      textAreaRefs.current.set(mark.id, el);
                      autosizeTextArea(el);
                    } else {
                      textAreaRefs.current.delete(mark.id);
                    }
                  }}
                  value={mark.text}
                  wrap="off"
                  rows={1}
                  spellCheck={false}
                  readOnly={!editing}
                  aria-label={LABELS.textTool}
                  onChange={(e) => {
                    updateTextMark(mark.id, e.target.value);
                    autosizeTextArea(e.currentTarget);
                  }}
                  onBlur={() => handleTextBlur(mark.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      e.currentTarget.blur();
                    }
                  }}
                  style={{
                    display: "block",
                    margin: 0,
                    padding: 0,
                    border: "none",
                    outline: "none",
                    background: "transparent",
                    resize: "none",
                    overflow: "hidden",
                    whiteSpace: "pre",
                    boxShadow: "none",
                    color: STROKE_COLOR,
                    caretColor: STROKE_COLOR,
                    fontFamily: TEXT_FONT_FAMILY,
                    fontWeight: 600,
                    fontSize: textFontPx,
                    lineHeight: TEXT_LINE_HEIGHT,
                    minWidth: Math.max(2, Math.round(textFontPx * 0.5)),
                    textShadow: "0 0 3px rgba(255,255,255,0.75)",
                    pointerEvents: editing ? "auto" : "none",
                    userSelect: editing ? "text" : "none",
                    WebkitUserSelect: editing ? "text" : "none",
                    cursor: editing ? "text" : "move",
                  }}
                />
                {markTool === "text" ? (
                  <button
                    type="button"
                    className="preview-draw-text-remove"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={() => removeTextMark(mark.id)}
                    aria-label={LABELS.textAnnotationRemove}
                    title={LABELS.textAnnotationRemove}
                    style={{
                      position: "absolute",
                      top: -8,
                      right: -8,
                      width: 15,
                      height: 15,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: 0,
                      borderRadius: 999,
                      border: "1px solid rgba(255,255,255,0.28)",
                      background: "rgba(28,28,30,0.5)",
                      backdropFilter: "blur(4px)",
                      WebkitBackdropFilter: "blur(4px)",
                      color: "rgba(255,255,255,0.92)",
                      boxShadow: "0 1px 4px rgba(0,0,0,0.28)",
                      cursor: "pointer",
                    }}
                  >
                    <Icon name="x" size={8} />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {active && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={dockRef}
              className="preview-draw-dock"
              data-testid="draw-dock"
              data-draw-layout={dockPlacement.layout}
              data-draw-side={dockPlacement.side ?? undefined}
              style={{
                ...dockBaseStyle,
                ...dockPlacement.style,
                visibility: chromeHidden ? "hidden" : dockPlacement.style.visibility,
              }}
            >
              {captureWarning ? (
                <div
                  role="status"
                  aria-live="polite"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    maxWidth: "100%",
                    padding: "8px 12px",
                    borderRadius: 999,
                    background: "rgba(20,20,20,0.92)",
                    color: "#fff",
                    boxShadow: "0 6px 24px rgba(0,0,0,0.18)",
                    backdropFilter: "blur(8px)",
                    zIndex: 92,
                    pointerEvents: "none",
                    fontSize: 13,
                    lineHeight: 1.35,
                    visibility: chromeHidden ? "hidden" : undefined,
                  }}
                >
                  <span>{captureWarning.message}</span>
                </div>
              ) : null}
              {imagePreviews.length > 0 ? (
                <div
                  aria-label={LABELS.attachedImages}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    maxWidth: "100%",
                    overflowX: "auto",
                    padding: "6px 8px",
                    background: "rgba(20,20,20,0.92)",
                    borderRadius: 12,
                    boxShadow: "0 6px 24px rgba(0,0,0,0.18)",
                    backdropFilter: "blur(8px)",
                    zIndex: 90,
                    pointerEvents: "auto",
                    visibility: chromeHidden ? "hidden" : undefined,
                  }}
                >
                  {imagePreviews.map((item, index) => (
                    <div key={item.url} style={{ position: "relative", flex: "0 0 auto" }}>
                      <button
                        type="button"
                        onClick={() => setPreviewIndex(index)}
                        disabled={sending}
                        title={item.file.name}
                        aria-label={item.file.name}
                        style={{
                          display: "block",
                          width: 44,
                          height: 44,
                          padding: 0,
                          border: "1px solid rgba(255,255,255,0.22)",
                          borderRadius: 8,
                          overflow: "hidden",
                          background: "rgba(255,255,255,0.08)",
                          cursor: sending ? "wait" : "zoom-in",
                        }}
                      >
                        <img
                          src={item.url}
                          alt=""
                          aria-hidden
                          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeExtraFile(index)}
                        disabled={sending}
                        aria-label={LABELS.attachedRemove}
                        title={LABELS.attachedRemove}
                        style={{
                          position: "absolute",
                          top: -6,
                          right: -6,
                          width: 18,
                          height: 18,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: 999,
                          border: "1px solid rgba(0,0,0,0.25)",
                          background: "#1f1f1f",
                          color: "#fff",
                          cursor: sending ? "wait" : "pointer",
                          padding: 0,
                        }}
                      >
                        <Icon name="x" size={10} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              <div
                className="preview-draw-toolbar"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexWrap: "nowrap",
                  gap: 6,
                  boxSizing: "border-box",
                  width: "max-content",
                  maxWidth: "100%",
                  overflow: "visible",
                  padding: 6,
                  background: "rgba(20,20,20,0.92)",
                  color: "#fff",
                  borderRadius: 22,
                  boxShadow: "0 6px 24px rgba(0,0,0,0.18)",
                  backdropFilter: "blur(8px)",
                  zIndex: 91,
                  pointerEvents: "auto",
                  fontSize: 13,
                  visibility: chromeHidden ? "hidden" : undefined,
                }}
              >
                <div
                  className="preview-draw-tool-cluster"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    flex: "0 0 auto",
                  }}
                >
                  <div
                    role="group"
                    style={subToolGroupStyle}
                    aria-label={LABELS.markTool}
                  >
                    {markToolOptions.map((item) => {
                      const activeTool = markTool === item.tool;
                      return (
                        <button
                          key={item.tool}
                          type="button"
                          onClick={() => selectMarkTool(item.tool)}
                          disabled={sending}
                          aria-pressed={activeTool}
                          aria-label={item.label}
                          title={item.label}
                          data-tooltip={item.label}
                          className="preview-draw-subtool-action"
                          style={subToolButtonStyle(activeTool)}
                        >
                          <Icon name={item.icon} size={14} />
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={undoStroke}
                    disabled={!canUndo}
                    style={historyButtonStyle(canUndo)}
                    aria-label={LABELS.undo}
                    title={LABELS.undo}
                    data-tooltip={LABELS.undo}
                  >
                    <Icon name="draw-undo" size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={redoStroke}
                    disabled={!canRedo}
                    style={historyButtonStyle(canRedo)}
                    aria-label={LABELS.redo}
                    title={LABELS.redo}
                    data-tooltip={LABELS.redo}
                  >
                    <Icon name="draw-redo" size={14} />
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    style={{ display: "none" }}
                    onChange={onFileInputChange}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sending}
                    aria-label={LABELS.attachImage}
                    title={LABELS.attachImage}
                    data-tooltip={LABELS.attachImage}
                    className="preview-draw-icon-action"
                    style={historyButtonStyle(!sending)}
                  >
                    <Icon name="image-add" size={14} />
                  </button>
                </div>
                <div
                  className="preview-draw-note-actions"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    flex: "1 1 360px",
                    minWidth: 0,
                    maxWidth: 420,
                  }}
                >
                  <input
                    className="preview-draw-note-input"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    onPaste={onNotePaste}
                    disabled={sending}
                    placeholder={LABELS.notePlaceholder}
                    style={{
                      background: "rgba(218, 97, 56, 0.18)",
                      border: "1px solid rgba(248, 150, 104, 0.82)",
                      borderRadius: 999,
                      outline: "none",
                      boxShadow: "0 0 0 3px rgba(218, 97, 56, 0.22)",
                      color: "inherit",
                      flexGrow: 1,
                      flexShrink: 1,
                      flexBasis: 240,
                      minWidth: 0,
                      width: "clamp(160px, 28vw, 320px)",
                      maxWidth: "100%",
                      padding: "5px 10px",
                      fontSize: 13,
                      transition: "background 120ms ease, border-color 120ms ease, box-shadow 120ms ease",
                    }}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || composingRef.current) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void send("queue");
                      }
                    }}
                  />
                  {submitOptions
                    .slice()
                    .sort((a, b) => SUBMIT_ORDER.indexOf(a.action) - SUBMIT_ORDER.indexOf(b.action))
                    .map((opt) => {
                      const pending = pendingAction === opt.action;
                      const label = pending ? opt.pendingLabel : opt.label;
                      const title = pending ? opt.pendingLabel : opt.title;
                      return (
                        <button
                          key={opt.action}
                          type="button"
                          data-testid={`draw-action-${opt.action}`}
                          onClick={() => void send(opt.action)}
                          disabled={sending || !opt.enabled}
                          aria-label={label}
                          title={title}
                          data-tooltip={title}
                          className="preview-draw-icon-action"
                          style={{
                            ...drawActionButtonStyle(opt.action === "send"),
                            opacity: opt.enabled ? 1 : 0.4,
                            cursor: sending ? "wait" : opt.enabled ? "pointer" : "not-allowed",
                          }}
                        >
                          {pending ? (
                            <span
                              aria-hidden
                              className="inline-block animate-spin rounded-full border-2 border-white/30 border-t-white"
                              style={{ width: 14, height: 14 }}
                            />
                          ) : (
                            <Icon name={opt.icon} size={opt.action === "draft" || opt.action === "queue" ? 15 : 14} />
                          )}
                        </button>
                      );
                    })}
                </div>
                <button
                  type="button"
                  data-testid="draw-close"
                  onClick={() => onActiveChange(false)}
                  disabled={sending}
                  aria-label={LABELS.close}
                  title={LABELS.close}
                  data-tooltip={LABELS.close}
                  style={closeButtonStyle}
                >
                  <Icon name="x" size={13} />
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}

      {activePreview
        ? createPortal(
            <div
              className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/45 p-6 backdrop-blur-sm"
              role="dialog"
              aria-modal="true"
              aria-label={activePreview.file.name}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setPreviewIndex(null);
              }}
            >
              <div className="flex max-h-[calc(100vh-48px)] w-[min(720px,calc(100vw-48px))] flex-col gap-2.5 overflow-hidden rounded-[10px] border border-border-soft bg-white p-3 text-fg shadow-[0_20px_50px_rgba(0,0,0,0.25)]">
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <span
                    className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-semibold"
                    title={activePreview.file.name}
                  >
                    {activePreview.file.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPreviewIndex(null)}
                    aria-label={LABELS.close}
                    title={LABELS.close}
                    className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-full border-0 bg-transparent p-0 text-fg2 hover:bg-surface-warm hover:text-fg"
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
                <img
                  src={activePreview.url}
                  alt={activePreview.file.name}
                  className="block max-h-[min(70vh,640px)] max-w-full rounded-md bg-surface-warm object-contain"
                />
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

const dockBaseStyle: CSSProperties = {
  position: "fixed",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 8,
  zIndex: 91,
  pointerEvents: "none",
};

const subToolGroupStyle: CSSProperties = {
  position: "relative",
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: 3,
  borderRadius: 999,
  background: "rgba(255,255,255,0.08)",
  border: "none",
  flex: "0 0 auto",
};

function subToolButtonStyle(active: boolean): CSSProperties {
  return {
    border: "none",
    borderRadius: 999,
    width: 34,
    height: 30,
    padding: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    background: active ? "rgba(255,255,255,0.18)" : "transparent",
    color: "#fff",
    fontSize: 12,
    fontWeight: active ? 600 : 500,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

function drawActionButtonStyle(primary: boolean): CSSProperties {
  return {
    border: primary ? "none" : "1px solid rgba(255,255,255,0.2)",
    borderRadius: 999,
    width: 34,
    height: 34,
    padding: 0,
    fontSize: 13,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flex: "0 0 auto",
    whiteSpace: "nowrap",
    background: primary ? "var(--accent)" : "transparent",
    color: primary ? "#fff" : "inherit",
  };
}

const iconButtonStyle: CSSProperties = {
  border: "1px solid rgba(255,255,255,0.18)",
  borderRadius: 999,
  width: 30,
  minWidth: 30,
  height: 30,
  padding: 0,
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flex: "0 0 30px",
  aspectRatio: "1 / 1",
  background: "rgba(255,255,255,0.05)",
  color: "#fff",
};

function historyButtonStyle(enabled: boolean): CSSProperties {
  return {
    ...iconButtonStyle,
    opacity: enabled ? 1 : 0.36,
    cursor: enabled ? "pointer" : "not-allowed",
  };
}

const closeButtonStyle: CSSProperties = {
  ...iconButtonStyle,
  borderColor: "rgba(255,255,255,0.14)",
  background: "rgba(255,255,255,0.05)",
};

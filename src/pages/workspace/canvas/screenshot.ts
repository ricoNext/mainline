import { captureWebview } from "../../../daemon/api";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("截图加载失败"));
    image.src = src;
  });
}

/** 预览 iframe 当前在窗口里可见的区域：裁剪掉被画布滚动容器与窗口视口遮住的部分。 */
function visiblePreviewRect(iframe: HTMLIFrameElement): {
  left: number;
  top: number;
  right: number;
  bottom: number;
} {
  const rect = iframe.getBoundingClientRect();
  const clip = iframe.closest("#canvasBody")?.getBoundingClientRect();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  return {
    left: Math.max(0, rect.left, clip?.left ?? 0),
    top: Math.max(0, rect.top, clip?.top ?? 0),
    right: Math.min(viewportWidth, rect.right, clip?.right ?? viewportWidth),
    bottom: Math.min(viewportHeight, rect.bottom, clip?.bottom ?? viewportHeight),
  };
}

/**
 * 预览截图快照：包含裁剪后的图片及坐标换算信息，供标记重叠层把矢量标注合成到截图上。
 * 截图来源仍是 Rust 的整窗截图，再按 iframe 可见区域裁剪。
 */
export interface PreviewRegionSnapshot {
  dataUrl: string;
  /** 裁剪后图片的像素尺寸 */
  width: number;
  height: number;
  /** 图片像素 / 窗口 CSS 像素 */
  scaleX: number;
  scaleY: number;
  /** iframe 在窗口里的 CSS 矩形（已包含预览缩放） */
  frameLeft: number;
  frameTop: number;
  frameWidth: number;
  frameHeight: number;
  /** iframe 未缩放的布局尺寸（iframe 内部视口坐标） */
  frameLayoutWidth: number;
  frameLayoutHeight: number;
  /** 截图对应的可见窗口 CSS 矩形 */
  viewLeft: number;
  viewTop: number;
  viewWidth: number;
  viewHeight: number;
}

export async function capturePreviewRegion(iframe: HTMLIFrameElement): Promise<PreviewRegionSnapshot> {
  const { left, top, right, bottom } = visiblePreviewRect(iframe);
  if (right - left < 1 || bottom - top < 1) {
    throw new Error("预览区域当前不可见");
  }
  const dataUrl = await captureWebview();
  const image = await loadImage(dataUrl);
  const viewportWidth = Math.max(1, window.innerWidth);
  const viewportHeight = Math.max(1, window.innerHeight);
  const scaleX = image.naturalWidth / viewportWidth;
  const scaleY = image.naturalHeight / viewportHeight;
  const sx = Math.max(0, Math.round(left * scaleX));
  const sy = Math.max(0, Math.round(top * scaleY));
  const sw = Math.max(1, Math.min(image.naturalWidth - sx, Math.round((right - left) * scaleX)));
  const sh = Math.max(1, Math.min(image.naturalHeight - sy, Math.round((bottom - top) * scaleY)));

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建截图画布");
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);

  const frameRect = iframe.getBoundingClientRect();
  return {
    dataUrl: canvas.toDataURL("image/png"),
    width: sw,
    height: sh,
    scaleX,
    scaleY,
    frameLeft: frameRect.left,
    frameTop: frameRect.top,
    frameWidth: frameRect.width,
    frameHeight: frameRect.height,
    frameLayoutWidth: Math.max(1, iframe.offsetWidth),
    frameLayoutHeight: Math.max(1, iframe.offsetHeight),
    viewLeft: left,
    viewTop: top,
    viewWidth: right - left,
    viewHeight: bottom - top,
  };
}

/**
 * 截取预览 iframe 的可见区域，返回一张 PNG 文件。
 * WebView 整窗截图由 Rust 端提供；这里按 iframe 的屏幕矩形裁出预览部分。
 */
export async function capturePreviewScreenshot(iframe: HTMLIFrameElement): Promise<File> {
  const snap = await capturePreviewRegion(iframe);
  const image = await loadImage(snap.dataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = snap.width;
  canvas.height = snap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建截图画布");
  ctx.drawImage(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("截图生成失败");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return new File([blob], `screenshot-${stamp}.png`, { type: "image/png" });
}

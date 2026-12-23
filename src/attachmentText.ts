/**
 * 附件的纯数据规则：体积文案、文件名中间省略与滚动翻页判据（对齐 OpenDesign 的
 * `runtime/chat/attachment.ts` 与 `runtime/chat/attachment-nav.ts`）。
 * 需要量像素的部分由组件用 canvas 注入 `measure`，这里不碰 DOM。
 */

/** 体积：12 KB / 4 KB；拿不到就返回 null，不伪造 0 B。 */
export function formatAttachmentSize(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

/** 拆分主名与后缀：开头的点是隐藏文件，不是后缀；后缀永不参与截断。 */
export function splitFileName(name: string): { base: string; ext: string } {
  const raw = String(name ?? "");
  const dot = raw.lastIndexOf(".");
  if (dot <= 0 || dot === raw.length - 1) return { base: raw, ext: "" };
  return { base: raw.slice(0, dot), ext: raw.slice(dot) };
}

/**
 * 末尾要保住的那一个词：中文留最后 3 字，拉丁留最后一个单词，`-v3` 这类版本尾巴算一个词。
 * 候选超过预算（名字长度 / 3，夹在 3–8）就退到下一条规则，避免尾巴吃掉整个名字。
 */
export function fileNameTail(base: string): string {
  const raw = String(base ?? "");
  const cap = Math.max(3, Math.min(8, Math.floor(raw.length / 3)));
  const version = /[-_](?:v|V)?\d+(?:[.\-]\d+)*$/.exec(raw);
  if (version && version[0].length <= cap) return version[0];
  const latin = /[A-Za-z0-9]+$/.exec(raw);
  if (latin && latin[0].length >= 2 && latin[0].length <= cap) return latin[0];
  return raw.slice(-3);
}

export const NAME_ELLIPSIS = "…";

/**
 * 中间省略：保留头段与末尾一个词。`maxWidth` 由行宽倒推并保持常量，
 * 不能用截短后的名字再次测量（否则会越截越短）；量不到宽度时原样返回，由 CSS 兜底。
 */
export function middleTruncateFileName(
  base: string,
  maxWidth: number,
  measure: ((text: string) => number) | null | undefined,
): string {
  const raw = String(base ?? "");
  if (!measure || !(maxWidth > 0)) return raw;
  if (measure(raw) <= maxWidth) return raw;

  const tail = fileNameTail(raw);
  if (tail.length >= raw.length) return raw;

  const suffix = NAME_ELLIPSIS + tail;
  if (measure(suffix) > maxWidth) return suffix;

  let lo = 0;
  let hi = raw.length - tail.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(raw.slice(0, mid) + suffix) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return raw.slice(0, lo) + suffix;
}

/** 滚动翻页判据：1px 容差，只在真的被遮住时显示对应方向。 */
export interface AttachmentNavState {
  prev: boolean;
  next: boolean;
}

export const ATT_NAV_EPSILON = 1;
export const ATT_NAV_STEP_RATIO = 0.8;

export function attachmentNavState(metrics: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}): AttachmentNavState {
  const num = (value: number) => (Number.isFinite(value) ? value : 0);
  const scrollWidth = num(metrics.scrollWidth);
  const clientWidth = num(metrics.clientWidth);
  const max = scrollWidth - clientWidth;
  if (!(max > ATT_NAV_EPSILON)) return { prev: false, next: false };
  const scrolled = Math.abs(num(metrics.scrollLeft));
  return {
    prev: scrolled > ATT_NAV_EPSILON,
    next: scrolled < max - ATT_NAV_EPSILON,
  };
}

/** 翻页距离：一次滚八成宽（留两成重叠）；`left` 是物理方向，RTL 下自动翻转。 */
export function attachmentNavDelta(direction: "prev" | "next", clientWidth: number, rtl = false): number {
  const width = Number.isFinite(clientWidth) ? Math.max(0, clientWidth) : 0;
  const step = width * ATT_NAV_STEP_RATIO;
  const towardsStart = direction === "prev";
  const sign = towardsStart === rtl ? 1 : -1;
  return step * sign;
}

/**
 * 流式文字的逐字化开（对齐 OpenDesign 的 `useCharReveal`）。
 *
 * 新到的字从「模糊 + 透明」化到清晰：每个字/字组 0.4s，相邻错开 10ms；
 * 一段很长的增量把单位加粗，整批总时长封顶在 2 秒以内，DOM 和合成层不失控。
 *
 * 关键约束（来自 OpenDesign 的踩坑记录）：
 * - 永远不替换 React 建出来的文本节点，只截短它们并把尾巴拆成追加的 span；
 * - 挂载即落定：组件刚挂上时已经装着的字按历史处理，不重放；
 * - 只认可见字数的增量，Markdown 闭合导致字数变短时把已显示位置压回去；
 * - 这一帧没有新字就原地不动，避免时间跳秒触发重播。
 */
import { useLayoutEffect, type RefObject } from "react";

/** 字间错开 10ms */
export const STAGGER_MS = 10;
/** 单字 0.4s */
export const CHAR_MS = 400;
/** 一整段最多铺多久 */
export const REVEAL_BUDGET_MS = 2000;
/** 一批最多拆几个单位：`(MAX_UNITS - 1) * STAGGER_MS + CHAR_MS <= REVEAL_BUDGET_MS` */
export const MAX_UNITS = Math.floor((REVEAL_BUDGET_MS - CHAR_MS) / STAGGER_MS) + 1;

const OWNED = "data-char-reveal";
const SKIP = "[data-no-reveal]";

export interface RevealPlan {
  units: number;
  unitSize: number;
  staggerMs: number;
  totalMs: number;
}

/** 把 `pending` 个还没露面的字排进时间里；太长的增量把单位加粗，避免总时长失控 */
export function planReveal(pending: number): RevealPlan {
  const chars = Math.max(1, pending);
  const unitSize = Math.ceil(chars / Math.min(chars, MAX_UNITS));
  const units = Math.ceil(chars / unitSize);
  return { units, unitSize, staggerMs: STAGGER_MS, totalMs: (units - 1) * STAGGER_MS + CHAR_MS };
}

interface Touched {
  node: Text;
  full: string;
  kept: number;
  inserted: ChildNode[];
}

interface RevealState {
  /** 已经露过面（开完或正在开）的可见字数 */
  shown: number;
  /** 上一帧的可见字数，用来判断这一帧有没有新字 */
  len: number;
  /** 这一批开完的时刻（performance.now 同钟） */
  until: number;
  touched: Touched[];
  timer: ReturnType<typeof setTimeout> | 0;
}

const states = new WeakMap<HTMLElement, RevealState>();
const watchers = new WeakMap<HTMLElement, MutationObserver>();

function watcher(host: HTMLElement): MutationObserver | null {
  if (typeof MutationObserver === "undefined") return null;
  let mo = watchers.get(host);
  if (!mo) {
    mo = new MutationObserver(() => {});
    mo.observe(host, { characterData: true, subtree: true });
    watchers.set(host, mo);
  }
  return mo;
}

/** 把我们自己刚写的变更记录抽干，别当成 React 写的 */
function forgetOwnWrites(host: HTMLElement): void {
  watchers.get(host)?.takeRecords();
}

/** 抽出自上次以来值被 React 改过的文本节点 */
function foreignWrites(host: HTMLElement): Set<Node> {
  const out = new Set<Node>();
  for (const record of watchers.get(host)?.takeRecords() ?? []) {
    if (record.type === "characterData") out.add(record.target);
  }
  return out;
}

export function useCharReveal(ref: RefObject<HTMLElement | null>, streaming: boolean): void {
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;

    if (!streaming) {
      const stale = states.get(host);
      if (stale?.timer) clearTimeout(stale.timer);
      restore(host);
      states.delete(host);
      watchers.get(host)?.disconnect();
      watchers.delete(host);
      return;
    }
    if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // 观察器要在第一次截短之前挂上，否则第一帧的写入没人记录
    watcher(host);

    const now = performance.now();
    const prev = states.get(host);

    // 挂载即落定：刚进 DOM 的元素里已经装着的字是历史，不重放
    if (!prev) {
      const landed = measure(host);
      host.removeAttribute("data-reveal");
      states.set(host, { shown: landed, len: landed, until: 0, touched: [], timer: 0 });
      forgetOwnWrites(host);
      return;
    }

    // 没有新字且上一批还没开完：原地不动，让正在开的那批自己开完
    if (prev.until > now && measure(host) === prev.len) return;

    if (prev.timer) clearTimeout(prev.timer);

    restore(host);
    const nodes = collect(host);
    const len = nodes.reduce((n, t) => n + (t.nodeValue ?? "").length, 0);

    // 只认长度增量；Markdown 闭合导致可见字数变短时压回已显示位置
    const shown = Math.min(prev.shown, len);
    const grew = len - shown;
    if (grew <= 0) {
      host.removeAttribute("data-reveal");
      states.set(host, { shown: len, len, until: 0, touched: [], timer: 0 });
      return;
    }

    const plan = planReveal(grew);
    const pieces: { node: Text; full: string; kept: number }[] = [];
    let remaining = grew;
    for (let i = nodes.length - 1; i >= 0 && remaining > 0; i -= 1) {
      const node = nodes[i];
      if (!node) continue;
      const full = node.nodeValue ?? "";
      if (full.length === 0) continue;
      const take = Math.min(full.length, remaining);
      remaining -= take;
      pieces.push({ node, full, kept: full.length - take });
    }
    pieces.reverse();

    host.setAttribute("data-reveal", "");
    const touched: Touched[] = [];
    let cursor = 0;
    for (const piece of pieces) {
      const { node, full, kept } = piece;
      node.nodeValue = full.slice(0, kept);
      const frag = document.createDocumentFragment();
      const inserted: ChildNode[] = [];
      let span: HTMLSpanElement | null = null;
      let unit = -1;
      const bareSpace = plan.unitSize === 1;
      for (const ch of full.slice(kept)) {
        if (bareSpace && !ch.trim()) {
          span = null;
          const ws = document.createTextNode(ch);
          frag.append(ws);
          inserted.push(ws);
          cursor += 1;
          continue;
        }
        const next = Math.floor(cursor / plan.unitSize);
        if (!span || next !== unit) {
          unit = next;
          span = document.createElement("span");
          span.className = "rv";
          span.setAttribute(OWNED, "");
          if (!bareSpace) span.style.display = "inline";
          span.style.animationDelay = `${unit * plan.staggerMs}ms`;
          frag.append(span);
          inserted.push(span);
        }
        span.append(ch);
        cursor += 1;
      }
      node.after(frag);
      touched.push({ node, full, kept, inserted });
    }

    // 开完就自己收走 span；流结束之后可能再也没有重渲染
    const timer = setTimeout(() => {
      restore(host);
      states.set(host, { shown: len, len, until: 0, touched: [], timer: 0 });
    }, plan.totalMs + 16);

    forgetOwnWrites(host);
    states.set(host, { shown: len, len, until: now + plan.totalMs, touched, timer });
  });
}

/** 把加过的节点全部收走，并把截短过的文本节点还原成完整值 */
function restore(host: HTMLElement): void {
  const state = states.get(host);
  const rewritten = foreignWrites(host);
  for (const t of state?.touched ?? []) {
    for (const node of t.inserted) node.remove();
    if (rewritten.has(t.node)) continue;
    if (t.node.isConnected && t.node.nodeValue === t.full.slice(0, t.kept)) t.node.nodeValue = t.full;
  }
  for (const span of [...host.querySelectorAll(`[${OWNED}]`)]) span.remove();
  if (state) state.touched = [];
  host.removeAttribute("data-reveal");
  forgetOwnWrites(host);
}

/** 参与化开的文本节点，按文档顺序 */
function collect(host: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  let node = walker.nextNode();
  while (node) {
    if ((node.nodeValue ?? "").length > 0) out.push(node as Text);
    node = walker.nextNode();
  }
  return out;
}

/** 可见字数：只累加每个文本节点的长度，不拼整串 */
function measure(host: HTMLElement): number {
  let n = 0;
  for (const node of collect(host)) n += (node.nodeValue ?? "").length;
  return n;
}

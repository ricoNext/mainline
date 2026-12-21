import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

/**
 * 工作区三栏宽度：左侧项目栏、中间对话栏、右侧画布栏。
 * 两条分隔线分别调整相邻的两栏；画布栏始终占用剩余宽度。
 * `null` 表示使用样式表中的默认宽度（与未拖动前的布局一致）。
 */
export interface ColumnWidths {
  sidebar: number | null;
  chat: number | null;
}

/** 分隔线：`sidebar` 位于项目栏与对话栏之间，`canvas` 位于对话栏与画布栏之间 */
export type DividerKey = "sidebar" | "canvas";

/** 各栏的最小 / 最大宽度（像素） */
export const COLUMN_LIMITS = {
  sidebarMin: 180,
  sidebarMax: 420,
  chatMin: 320,
  canvasMin: 360,
} as const;

/** 键盘调整每次移动的像素数 */
const KEY_STEP = 16;
const STORAGE_KEY = "mainline.columnWidths";

interface Measured {
  /** 可用于三栏的总宽度（已去掉分隔线占用的空间） */
  total: number;
  sidebar: number;
  chat: number;
}

const clamp = (value: number, lo: number, hi: number) => Math.min(Math.max(value, lo), Math.max(lo, hi));

/**
 * 纯函数：给定当前宽度与拖动量，返回调整后的项目栏与对话栏宽度（画布栏占剩余空间）。
 * 调整时总宽度不变，且任何一栏都不会低于最小宽度。
 */
export function resizeColumns(kind: DividerKey, dx: number, m: Measured): { sidebar: number; chat: number } {
  const L = COLUMN_LIMITS;
  if (kind === "sidebar") {
    // 项目栏向右拖：对话栏变窄，不能低于最小宽度
    const lo = L.sidebarMin - m.sidebar;
    const hi = Math.min(L.sidebarMax - m.sidebar, m.chat - L.chatMin);
    const delta = clamp(dx, lo, hi);
    return { sidebar: m.sidebar + delta, chat: m.chat - delta };
  }
  // 对话栏向右拖：画布栏变窄，不能低于最小宽度
  const chat = clamp(m.chat + dx, L.chatMin, m.total - m.sidebar - L.canvasMin);
  return { sidebar: m.sidebar, chat };
}

/** 读取行内三栏与分隔线的实际宽度（分隔线占用的空间需要扣除） */
function measure(row: HTMLElement): Measured {
  const width = (selector: string) => row.querySelector<HTMLElement>(selector)?.getBoundingClientRect().width ?? 0;
  const separators = [...row.querySelectorAll<HTMLElement>('[role="separator"]')];
  const dividers = separators.reduce((sum, el) => sum + el.getBoundingClientRect().width, 0);
  return {
    total: row.getBoundingClientRect().width - dividers,
    sidebar: width('[data-column="sidebar"]'),
    chat: width('[data-column="chat"]'),
  };
}

function readStored(): ColumnWidths {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { sidebar: null, chat: null };
    const value = JSON.parse(raw) as Partial<ColumnWidths>;
    return {
      sidebar: typeof value.sidebar === "number" ? value.sidebar : null,
      chat: typeof value.chat === "number" ? value.chat : null,
    };
  } catch {
    return { sidebar: null, chat: null };
  }
}

function persist(widths: ColumnWidths) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
  } catch {
    // 存储不可用时忽略：只影响下次启动时的栏宽
  }
}

/** 监听媒体查询（用于判断是否为上下堆叠的窄屏布局） */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const update = () => setMatches(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/**
 * 三栏宽度状态与分隔线交互。
 * - 鼠标拖动：按下时记录三栏的起始宽度，之后按位移计算；松开时保存。
 * - 键盘：分隔线获得焦点后 ←/→ 调整；双击恢复默认宽度。
 * - 窗口变窄时收缩对话栏，保证画布栏不低于最小宽度。
 */
export function useColumnWidths(rowRef: RefObject<HTMLDivElement | null>) {
  const [widths, setWidths] = useState<ColumnWidths>(readStored);
  const [dragging, setDragging] = useState<DividerKey | null>(null);
  const dragRef = useRef<{ kind: DividerKey; startX: number; start: Measured } | null>(null);
  const latestRef = useRef(widths);

  const apply = (next: ColumnWidths) => {
    latestRef.current = next;
    setWidths(next);
  };

  const nudge = (kind: DividerKey, delta: number) => {
    const row = rowRef.current;
    if (!row) return;
    const next = resizeColumns(kind, delta, measure(row));
    apply(next);
    persist(next);
  };

  const handlersFor = (kind: DividerKey) => ({
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      const row = rowRef.current;
      if (!row) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { kind, startX: e.clientX, start: measure(row) };
      setDragging(kind);
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      apply(resizeColumns(drag.kind, e.clientX - drag.startX, drag.start));
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setDragging(null);
      persist(latestRef.current);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        nudge(kind, -KEY_STEP);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        nudge(kind, KEY_STEP);
      }
    },
    onDoubleClick: () => {
      const next = { sidebar: null, chat: null };
      apply(next);
      persist(next);
    },
  });

  // 窗口变窄：对话栏让出空间，保证画布栏不低于最小宽度（只在两栏都已设置时处理）
  useEffect(() => {
    const onResize = () => {
      const row = rowRef.current;
      const current = latestRef.current;
      if (!row || current.sidebar === null || current.chat === null) return;
      const m = measure(row);
      const chat = resizeColumns("canvas", 0, m).chat;
      if (chat !== current.chat) apply({ sidebar: current.sidebar, chat });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
    // rowRef 是稳定的引用，无需作为依赖
  }, []);

  return { widths, dragging, handlersFor };
}

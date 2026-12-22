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
  sidebarMin: 140,
  /** 项目栏拖窄到不超过该宽度时直接收起隐藏（再次展开恢复收起前的宽度） */
  sidebarCollapse: 140,
  sidebarMax: 420,
  /** 对话栏最小宽度：保证输入框工具栏（附件、模式、工作目录、模型、发送）完整排布 */
  chatMin: 380,
  canvasMin: 360,
} as const;

/** 项目栏在未拖动时的默认宽度，与 Workspace 中的样式类保持一致 */
export function defaultSidebarWidth(rowWidth: number): number {
  return rowWidth <= 1120 ? 232 : 268;
}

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
    // 项目栏向右拖：先让对话栏变窄（不低于对话栏最小宽度），对话栏已在最小宽度时
    // 再从画布栏的余量里让出（画布栏不低于最小宽度）；向左拖则对话栏相应变宽
    const lo = L.sidebarMin - m.sidebar;
    const canvas = m.total - m.sidebar - m.chat;
    const chatSlack = Math.max(0, m.chat - L.chatMin);
    const canvasSlack = Math.max(0, canvas - L.canvasMin);
    const hi = Math.min(L.sidebarMax - m.sidebar, chatSlack + canvasSlack);
    const delta = clamp(dx, lo, hi);
    const chatDelta = delta > 0 ? Math.min(delta, chatSlack) : delta;
    return { sidebar: m.sidebar + delta, chat: m.chat - chatDelta };
  }
  // 对话栏向右拖：画布栏变窄，不能低于最小宽度
  const chat = clamp(m.chat + dx, L.chatMin, m.total - m.sidebar - L.canvasMin);
  return { sidebar: m.sidebar, chat };
}

/**
 * 读取行内三栏与分隔线的实际宽度（分隔线占用的空间需要扣除）。
 * 项目栏隐藏时不占位，量测为 0；调整画布栏时会保留原本保存的项目栏宽度。
 */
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
    const L = COLUMN_LIMITS;
    const clampValue = (v: unknown, min: number, max: number) =>
      typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, min), max) : null;
    return {
      sidebar: clampValue(value.sidebar, L.sidebarMin, L.sidebarMax),
      chat: clampValue(value.chat, L.chatMin, L.chatMin + 2000),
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
  /** 项目栏被拖窄收起：隐藏项目栏并保留展开入口，重新展开时恢复收起前的宽度 */
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const dragRef = useRef<{ kind: DividerKey; startX: number; start: Measured } | null>(null);
  /** 拖动项目栏前的宽度快照：拖到收起阈值时回滚到快照，展开时即恢复该宽度 */
  const preDragRef = useRef<ColumnWidths | null>(null);
  const latestRef = useRef(widths);

  const apply = (next: ColumnWidths) => {
    latestRef.current = next;
    setWidths(next);
  };

  /** 只调整对话栏时保留项目栏原有宽度状态，不把量测值写回 */
  const resizeFrom = (kind: DividerKey, dx: number, m: Measured): ColumnWidths => {
    const next = resizeColumns(kind, dx, m);
    if (kind === "canvas") return { sidebar: latestRef.current.sidebar, chat: next.chat };
    return next;
  };

  const nudge = (kind: DividerKey, delta: number) => {
    const row = rowRef.current;
    if (!row) return;
    // 已收起：→ 直接展开回原宽度，← 维持收起
    if (kind === "sidebar" && sidebarCollapsed) {
      if (delta > 0) setSidebarCollapsed(false);
      return;
    }
    const next = resizeFrom(kind, delta, measure(row));
    if (kind === "sidebar" && next.sidebar !== null && next.sidebar <= COLUMN_LIMITS.sidebarCollapse) {
      setSidebarCollapsed(true);
      return;
    }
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
      preDragRef.current = kind === "sidebar" ? { ...latestRef.current } : null;
      setDragging(kind);
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const next = resizeFrom(drag.kind, e.clientX - drag.startX, drag.start);
      if (drag.kind === "sidebar" && sidebarCollapsed) {
        // 已收起：向右拖过收起阈值才展开并跟随指针，未过阈值时保持收起且不中断拖动
        if (next.sidebar !== null && next.sidebar > COLUMN_LIMITS.sidebarCollapse) {
          setSidebarCollapsed(false);
          apply(next);
        }
        return;
      }
      if (drag.kind === "sidebar" && next.sidebar !== null && next.sidebar <= COLUMN_LIMITS.sidebarCollapse) {
        // 拖到阈值：回滚到拖动前的宽度并收起项目栏，展开时恢复原宽度
        const before = preDragRef.current;
        dragRef.current = null;
        preDragRef.current = null;
        setDragging(null);
        if (before) apply({ ...before });
        setSidebarCollapsed(true);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        return;
      }
      if (drag.kind === "sidebar") setSidebarCollapsed(false);
      apply(next);
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      dragRef.current = null;
      preDragRef.current = null;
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

  return {
    widths,
    dragging,
    sidebarCollapsed,
    collapseSidebar: () => setSidebarCollapsed(true),
    expandSidebar: () => setSidebarCollapsed(false),
    handlersFor,
  };
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type TooltipPlacement = "top" | "bottom" | "left" | "right";

interface TooltipState {
  target: HTMLElement;
  text: string;
  placement: TooltipPlacement;
  visible: boolean;
  instant: boolean;
  style: {
    x: number;
    y: number;
    measured: boolean;
  };
}

const MARGIN = 8;
/** 气泡与触发按钮的间距（与 OpenDesign 一致为 6px） */
const GAP = 6;

function tooltipTarget(start: EventTarget | null): HTMLElement | null {
  if (!(start instanceof Element)) return null;
  const el = start.closest<HTMLElement>("[data-tooltip]");
  if (!el) return null;
  if (!el.dataset.tooltip?.trim()) return null;
  if (el.getAttribute("aria-expanded") === "true") return null;
  return el;
}

function isActive(target: HTMLElement): boolean {
  return (
    target.isConnected &&
    !target.closest('[inert], [hidden], [aria-hidden="true"]')
  );
}

function placementOf(target: HTMLElement): TooltipPlacement {
  const raw = target.dataset.tooltipPlacement;
  return raw === "bottom" || raw === "left" || raw === "right" ? raw : "top";
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function positionTip(
  target: HTMLElement,
  tip: HTMLElement,
  placement: TooltipPlacement,
): { x: number; y: number } {
  const rect = target.getBoundingClientRect();
  const box = tip.getBoundingClientRect();
  const maxLeft = Math.max(MARGIN, window.innerWidth - box.width - MARGIN);
  const maxTop = Math.max(MARGIN, window.innerHeight - box.height - MARGIN);

  let left = rect.left + rect.width / 2 - box.width / 2;
  let top = rect.top - box.height - GAP;
  if (placement === "bottom") {
    top = rect.bottom + GAP;
  } else if (placement === "left") {
    left = rect.left - box.width - GAP;
    top = rect.top + rect.height / 2 - box.height / 2;
  } else if (placement === "right") {
    left = rect.right + GAP;
    top = rect.top + rect.height / 2 - box.height / 2;
  }
  return {
    x: Math.round(clamp(left, MARGIN, maxLeft)),
    y: Math.round(clamp(top, MARGIN, maxTop)),
  };
}

/**
 * 全局提示气泡（对齐 OpenDesign TooltipLayer）：
 * 任意元素加 `data-tooltip="文案"`（可选 `data-tooltip-placement="bottom"`）
 * 即可在悬停或键盘聚焦时显示气泡；节点常驻、只切 opacity 淡入淡出，
 * 气泡通过 body portal 渲染，不会被工具栏 / 侧栏的 overflow 裁切。
 */
export function TooltipLayer() {
  const tipRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pointerModeRef = useRef<"pointer" | "keyboard">("pointer");
  const [state, setState] = useState<TooltipState | null>(null);

  const hide = useCallback((instant = false) => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setState((current) =>
      current === null || (!current.visible && current.instant === instant)
        ? current
        : { ...current, visible: false, instant },
    );
  }, []);

  const show = useCallback((target: HTMLElement) => {
    if (!isActive(target)) {
      hide(true);
      return;
    }
    const text = target.dataset.tooltip?.trim();
    if (!text) return;
    const placement = placementOf(target);
    setState((current) => {
      if (current?.target === target) {
        if (current.text === text && current.placement === placement && current.visible) {
          return current;
        }
        return { ...current, text, placement, visible: true, instant: false };
      }
      return {
        target,
        text,
        placement,
        visible: true,
        instant: false,
        style: current ? { ...current.style, measured: false } : { x: 0, y: 0, measured: false },
      };
    });
  }, [hide]);

  const updatePosition = useCallback(() => {
    setState((current) => {
      if (!current || !current.visible) return current;
      if (!isActive(current.target)) {
        return { ...current, visible: false, instant: true };
      }
      if (current.target.getAttribute("aria-expanded") === "true") {
        return { ...current, visible: false, instant: false };
      }
      const tip = tipRef.current;
      if (!tip) return current;
      const placement = placementOf(current.target);
      const text = current.target.dataset.tooltip?.trim() ?? current.text;
      const next = positionTip(current.target, tip, placement);
      if (current.text === text && current.placement === placement && current.style.measured && current.style.x === next.x && current.style.y === next.y) {
        return current;
      }
      return { ...current, text, placement, style: { ...next, measured: true } };
    });
  }, []);

  useLayoutEffect(() => {
    if (!state?.visible) return;
    updatePosition();
  });

  useEffect(() => {
    const schedule = () => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        updatePosition();
      });
    };
    const onPointerOver = (event: PointerEvent) => {
      pointerModeRef.current = "pointer";
      const target = tooltipTarget(event.target);
      if (target) show(target);
    };
    const onPointerOut = (event: PointerEvent) => {
      const target = tooltipTarget(event.target);
      if (!target) return;
      const next = event.relatedTarget;
      if (next instanceof Node && target.contains(next)) return;
      hide();
    };
    const onPointerDown = (event: PointerEvent) => {
      pointerModeRef.current = "pointer";
      if (tooltipTarget(event.target)) hide(true);
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = tooltipTarget(event.target);
      if (!target) return;
      let focusVisible = false;
      try {
        focusVisible = pointerModeRef.current === "keyboard" || target.matches(":focus-visible");
      } catch (_) {
        focusVisible = pointerModeRef.current === "keyboard";
      }
      if (focusVisible) show(target);
    };
    const onFocusOut = (event: FocusEvent) => {
      const target = tooltipTarget(event.target);
      if (!target) return;
      const next = event.relatedTarget;
      if (next instanceof Node && target.contains(next)) return;
      hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      pointerModeRef.current = "keyboard";
      if (event.key === "Escape") hide(true);
    };
    document.addEventListener("pointerover", onPointerOver);
    document.addEventListener("pointerout", onPointerOut);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      document.removeEventListener("pointerover", onPointerOver);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [hide, show, updatePosition]);

  if (typeof document === "undefined") return null;

  const visible = state?.visible === true;
  const painted = state !== null && (visible ? state.style.measured : !state.instant);
  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      aria-hidden={visible ? undefined : true}
      className="pointer-events-none fixed left-0 top-0 z-[9999] max-w-[min(260px,calc(100vw-16px))] rounded-md border border-border bg-white px-[9px] py-[5px] text-xs font-medium leading-[1.4] text-fg shadow-[0_6px_24px_rgba(28,27,26,0.07),0_2px_6px_rgba(28,27,26,0.04)] transition-opacity duration-100 ease-[cubic-bezier(0,0,0,1)]"
      style={{
        transform: `translate3d(${state?.style.x ?? 0}px, ${state?.style.y ?? 0}px, 0)`,
        visibility: painted ? "visible" : "hidden",
        opacity: visible ? 1 : 0,
      }}
    >
      {state?.text ?? ""}
    </div>,
    document.body,
  );
}

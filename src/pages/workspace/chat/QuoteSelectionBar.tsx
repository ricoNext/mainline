import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../../icons";
import { normalizeQuoteText } from "../../../quoteText";

interface QuoteSelectionBarProps {
  /** 把选中的文字加入输入区引用 */
  onQuote: (text: string) => void;
}

interface BarState {
  text: string;
  left: number;
  top: number;
  placement: "above" | "below";
}

/**
 * 正文选区引用浮条（C-11）：在消息区选中至少 2 个字符时，在选区上方（放不下则下方）
 * 显示「引用」按钮；点击后把规整后的文字交给输入区的引用芯片。
 */
export function QuoteSelectionBar({ onQuote }: QuoteSelectionBarProps) {
  const [bar, setBar] = useState<BarState | null>(null);
  const quoteRef = useRef(onQuote);
  quoteRef.current = onQuote;

  useEffect(() => {
    let timer: number | null = null;

    const capture = () => {
      const selection = window.getSelection();
      const log = document.getElementById("chatLog");
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !log) {
        setBar(null);
        return;
      }
      const range = selection.getRangeAt(0);
      if (!log.contains(range.commonAncestorContainer)) {
        setBar(null);
        return;
      }
      const text = normalizeQuoteText(selection.toString());
      if (text.length < 2) {
        setBar(null);
        return;
      }
      const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
      if (rects.length === 0) {
        setBar(null);
        return;
      }
      const first = rects[0];
      const last = rects[rects.length - 1];
      const panel = log.getBoundingClientRect();
      const barHeight = 30;
      const gap = 7;
      const edge = 8;
      const aboveSpace = first.top - panel.top;
      const belowSpace = panel.bottom - last.bottom;
      const placement: "above" | "below" =
        aboveSpace >= barHeight + gap
          ? "above"
          : belowSpace >= barHeight + gap
            ? "below"
            : aboveSpace >= belowSpace
              ? "above"
              : "below";
      const anchor = placement === "above" ? first : last;
      const halfWidth = 34;
      const left = Math.min(
        Math.max(anchor.left + anchor.width / 2, panel.left + edge + halfWidth),
        Math.max(panel.left + edge + halfWidth, panel.right - edge - halfWidth),
      );
      const rawTop = placement === "above" ? first.top - gap : last.bottom + gap;
      const top =
        placement === "above"
          ? Math.max(rawTop, panel.top + edge + barHeight)
          : Math.min(rawTop, Math.max(panel.top + edge, panel.bottom - edge - barHeight));
      setBar({ text, left, top, placement });
    };

    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        capture();
      }, 0);
    };

    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) setBar(null);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setBar(null);
        return;
      }
      if (event.shiftKey || event.key.startsWith("Arrow") || event.ctrlKey || event.metaKey) {
        schedule();
      }
    };
    const hide = () => setBar(null);

    document.addEventListener("mouseup", schedule);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    // 捕获阶段监听整个文档：消息区可能稍后才出现（欢迎区切到对话流），且滚动容器不冒泡
    document.addEventListener("scroll", hide, { capture: true, passive: true });
    window.addEventListener("resize", hide);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("mouseup", schedule);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, []);

  if (!bar || typeof document === "undefined") return null;
  return createPortal(
    <button
      type="button"
      data-testid="quote-selection-bar"
      style={{
        position: "fixed",
        left: bar.left,
        top: bar.top,
        transform: bar.placement === "above" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
      }}
      className="z-[1100] inline-flex h-[30px] items-center gap-1.5 rounded-full border border-border bg-white px-3 text-xs font-semibold text-fg shadow-[0_3px_10px_rgba(16,24,40,.12)] transition-[background-color] duration-[120ms] ease-out hover:bg-surface-warm"
      onMouseDown={(event) => {
        // 保持选区与焦点不变，避免点击前就被清掉
        event.preventDefault();
      }}
      onClick={() => {
        quoteRef.current(bar.text);
        window.getSelection()?.removeAllRanges();
        setBar(null);
      }}
    >
      <Icon name="comment-plus" size={13} />
      引用
    </button>,
    document.body,
  );
}

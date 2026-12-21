import type { KeyboardEventHandler, MouseEventHandler, PointerEventHandler } from "react";
import type { DividerKey } from "../../hooks/useColumnWidths";

interface ColumnDividerProps {
  kind: DividerKey;
  label: string;
  /** 正在拖动：高亮显示 */
  active: boolean;
  handlers: {
    onPointerDown: PointerEventHandler<HTMLDivElement>;
    onPointerMove: PointerEventHandler<HTMLDivElement>;
    onPointerUp: PointerEventHandler<HTMLDivElement>;
    onKeyDown: KeyboardEventHandler<HTMLDivElement>;
    onDoubleClick: MouseEventHandler<HTMLDivElement>;
  };
}

/**
 * 三栏之间的竖线分隔符。可见部分是 1px 的线，前后各扩出 3px 的命中区域方便拖动。
 * 窄屏（上下堆叠）时隐藏。拖动、键盘与双击逻辑由 `useColumnWidths` 提供。
 */
export function ColumnDivider({ kind, label, active, handlers }: ColumnDividerProps) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      data-divider={kind}
      title="拖动调整宽度，双击恢复默认"
      {...handlers}
      className={`relative z-10 w-px flex-none touch-none select-none bg-border-soft outline-none transition-colors duration-[180ms] ease-out cursor-col-resize before:absolute before:inset-y-0 before:-inset-x-[3px] before:content-[''] hover:bg-accent-border focus-visible:bg-accent max-[760px]:hidden ${
        active ? "bg-accent" : ""
      }`}
    />
  );
}

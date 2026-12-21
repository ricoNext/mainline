import type { ChatMode } from "../../../types";
import { Icon } from "../../../icons";

/*
 * 原型模式的选择与交互，对齐 OpenDesign 首页：
 * - 未选原型：欢迎区输入框下方居中一颗「原型」胶囊（ModePillRow）；
 *   对话区输入框工具栏里是一颗中性的「原型」标签（ModeChip 的 showWhenIdle）。
 * - 选中后：标签变为绿色「× 原型」，× 取消选择；欢迎区标题改为「让我们创建原型」，
 *   胶囊行隐藏（示例列表暂不展示）。
 * 绿色取自 OpenDesign 的 brand-ink，与 Mainline 的蓝色主色不同，这是有意保留的。
 */

const CHIP_TEXT = "text-[#007106]";

interface ModeChipProps {
  value: ChatMode;
  onChange: (mode: ChatMode) => void;
  /** 未选中时是否显示「原型」入口（对话区没有胶囊行，需要它；欢迎区已有胶囊行，不需要） */
  showWhenIdle?: boolean;
}

/** 输入框工具栏里的模式标签：选中为绿色「× 原型」，未选中（可选时）为中性的「原型」 */
export function ModeChip({ value, onChange, showWhenIdle = false }: ModeChipProps) {
  if (value === "prototype") {
    return (
      <span
        data-testid="mode-chip"
        className={`inline-flex h-[30px] flex-none items-center gap-1 rounded-full bg-[#eaf9dd] pl-1 pr-3 text-sm font-medium whitespace-nowrap ${CHIP_TEXT}`}
      >
        <button
          type="button"
          onClick={() => onChange("chat")}
          aria-label="取消原型模式"
          title="取消原型模式"
          className={`inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border-0 bg-transparent transition-[background-color] duration-[180ms] ease-out hover:bg-[#007106]/10 ${CHIP_TEXT}`}
        >
          <Icon name="x" size={13} />
        </button>
        原型
      </span>
    );
  }
  if (!showWhenIdle) return null;
  return (
    <button
      type="button"
      data-testid="mode-chip-idle"
      onClick={() => onChange("prototype")}
      title="按原型生成：输出可打开的 HTML 原型"
      className="inline-flex h-[30px] flex-none items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-white px-3 text-sm font-medium text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm"
    >
      <Icon name="layout" size={14} />
      原型
    </button>
  );
}

interface ModePillRowProps {
  onPick: () => void;
}

/** 欢迎区输入框下方的类型胶囊（未选原型时显示） */
export function ModePillRow({ onPick }: ModePillRowProps) {
  return (
    <div className="mt-[18px] flex justify-center" data-testid="mode-pill-row">
      <button
        type="button"
        onClick={onPick}
        title="按原型生成：输出可打开的 HTML 原型"
        className="inline-flex h-[38px] items-center gap-2 whitespace-nowrap rounded-full border border-border bg-white px-4 text-[13px] font-medium text-fg transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm"
      >
        <Icon name="layout" size={16} className="text-muted" />
        原型
      </button>
    </div>
  );
}

import type { ChatMode } from "../../../types";
import { Icon } from "../../../icons";

/*
 * 欢迎区的模式选择与交互，对齐 OpenDesign 首页：
 * - 未选模式：欢迎区输入框下方居中「原型」「网站复刻」两颗胶囊（ModePillRow）；
 * - 选中原型：输入框工具栏出现绿色「× 原型」，欢迎区标题改为「让我们创建原型」；
 * - 选中网站复刻：输入框工具栏出现蓝色「× 网站复刻」，欢迎区标题改为「让我们创建网站复刻」；
 * - 已创建项目的对话输入区不再展示模式标签：项目类型在创建时已确定。
 * 绿色/蓝色取自 OpenDesign 的 chip 配色，与 Mainline 的蓝色主色不同，这是有意保留的。
 */

const PROTOTYPE_TEXT = "text-[#007106]";
const PROTOTYPE_BG = "bg-[#eaf9dd]";
const WEB_CLONE_TEXT = "text-[#0a7ea4]";
const WEB_CLONE_BG = "bg-[#e6f5fa]";

interface ModeChipProps {
  value: ChatMode;
  webClone: boolean;
  onChange: (mode: ChatMode) => void;
  onWebCloneChange: (selected: boolean) => void;
}

/** 输入框工具栏里的模式标签：仅在选中某种模式时显示 */
export function ModeChip({ value, webClone, onChange, onWebCloneChange }: ModeChipProps) {
  if (webClone) {
    return (
      <span
        data-testid="mode-chip"
        data-mode="web-clone"
        className={`inline-flex h-[30px] flex-none items-center gap-1 rounded-full pl-1 pr-3 text-sm font-medium whitespace-nowrap ${WEB_CLONE_BG} ${WEB_CLONE_TEXT}`}
      >
        <button
          type="button"
          onClick={() => {
            onWebCloneChange(false);
            onChange("chat");
          }}
          aria-label="取消网站复刻"
          title="取消网站复刻"
          className={`inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border-0 bg-transparent transition-[background-color] duration-[180ms] ease-out hover:bg-[#0a7ea4]/10 ${WEB_CLONE_TEXT}`}
        >
          <Icon name="x" size={13} />
        </button>
        网站复刻
      </span>
    );
  }
  if (value !== "prototype") return null;
  return (
    <span
      data-testid="mode-chip"
      data-mode="prototype"
      className={`inline-flex h-[30px] flex-none items-center gap-1 rounded-full pl-1 pr-3 text-sm font-medium whitespace-nowrap ${PROTOTYPE_BG} ${PROTOTYPE_TEXT}`}
    >
      <button
        type="button"
        onClick={() => onChange("chat")}
        aria-label="取消原型模式"
        title="取消原型模式"
        className={`inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border-0 bg-transparent transition-[background-color] duration-[180ms] ease-out hover:bg-[#007106]/10 ${PROTOTYPE_TEXT}`}
      >
        <Icon name="x" size={13} />
      </button>
      原型
    </span>
  );
}

interface ModePillRowProps {
  onPickPrototype: () => void;
  onPickWebClone: () => void;
}

/** 欢迎区输入框下方的模式胶囊（未选择模式时显示） */
export function ModePillRow({ onPickPrototype, onPickWebClone }: ModePillRowProps) {
  const pillCls =
    "inline-flex h-[38px] items-center gap-2 whitespace-nowrap rounded-full border border-border bg-white px-4 text-[13px] font-medium text-fg transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm";
  return (
    <div className="mt-[18px] flex flex-wrap justify-center gap-2" data-testid="mode-pill-row">
      <button
        type="button"
        onClick={onPickPrototype}
        title="按原型生成：输出可打开的 HTML 原型"
        className={pillCls}
      >
        <Icon name="layout" size={16} className="text-muted" />
        原型
      </button>
      <button
        type="button"
        onClick={onPickWebClone}
        title="网站复刻：粘贴目标网站链接，从真实源码出发还原可打开的 HTML 复刻"
        className={pillCls}
      >
        <Icon name="globe" size={16} className="text-muted" />
        网站复刻
      </button>
    </div>
  );
}

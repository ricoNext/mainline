import type { ChatMode } from "../../../types";

interface ChatModeSwitchProps {
  value: ChatMode;
  onChange: (mode: ChatMode) => void;
}

const OPTIONS: Array<{ value: ChatMode; label: string; hint: string }> = [
  { value: "chat", label: "普通对话", hint: "直接回答与修改，不生成原型" },
  { value: "prototype", label: "原型", hint: "按原型生成：输出可打开的 HTML 原型" },
];

/**
 * 发送模式开关：位于输入区下方，决定本次发送走普通对话还是原型生成。
 * 只影响之后的发送，不改变已经发出的消息。
 */
export function ChatModeSwitch({ value, onChange }: ChatModeSwitchProps) {
  return (
    <div
      role="group"
      aria-label="发送模式"
      className="flex items-center gap-2 px-0.5 pt-2.5 text-sm text-fg2"
    >
      <div className="inline-flex rounded-full border border-border bg-white p-0.5">
        {OPTIONS.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              title={option.hint}
              onClick={() => onChange(option.value)}
              className={`inline-flex h-[26px] items-center rounded-full px-3 text-sm transition-[background-color,color] duration-[180ms] ease-out ${
                active
                  ? "bg-accent-soft font-semibold text-accent"
                  : "text-fg2 hover:bg-surface-warm"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <span className="text-meta">
        {OPTIONS.find((option) => option.value === value)?.hint}
      </span>
    </div>
  );
}

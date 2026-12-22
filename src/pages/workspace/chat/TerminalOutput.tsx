import { useEffect, useRef } from "react";

/** 距离底部在这个像素内视为"正在看最新输出"，此时新输出到来会自动贴底 */
const STICK_THRESHOLD_PX = 16;

const LINE_TONE: Record<"ok" | "error", string> = {
  ok: "text-[#6ee7a0]",
  error: "text-[#fca5a5]",
};

/** 行首的 ✓ / ✗ 决定整行颜色，认不出来就按普通行显示 */
function lineTone(line: string): string | undefined {
  const head = line.trimStart().charAt(0);
  if (head === "\u2713" || head === "\u2714") return LINE_TONE.ok;
  if (head === "\u2717" || head === "\u2718" || head === "\u2716") return LINE_TONE.error;
  return undefined;
}

interface TerminalOutputProps {
  text: string;
  placeholder: string;
  /** 输出为错误时整体偏红 */
  failed?: boolean;
}

/**
 * 终端风格的输出块：深色背景、限高滚动。
 * 用户停在底部时，新输出到来会自动贴底；用户往上翻看时不抢滚动条。
 */
export function TerminalOutput({ text, placeholder, failed = false }: TerminalOutputProps) {
  const ref = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [text]);

  const handleScroll = () => {
    const el = ref.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
  };

  const lines = text ? text.replace(/\s+$/, "").split("\n") : [];

  return (
    <div
      ref={ref}
      onScroll={handleScroll}
      className={`max-h-[104px] overflow-y-auto whitespace-pre-wrap break-words rounded bg-fg p-2 font-mono text-xs leading-[1.5] ${
        failed ? "text-[#fca5a5]" : "text-[#e5e7eb]"
      }`}
    >
      {lines.length === 0 ? (
        <span className="text-meta">{placeholder}</span>
      ) : (
        lines.map((line, i) => (
          <div key={i} className={lineTone(line)}>
            {line}
          </div>
        ))
      )}
    </div>
  );
}

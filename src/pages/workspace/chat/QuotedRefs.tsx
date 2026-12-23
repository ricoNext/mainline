import { Icon } from "../../../icons";
import type { ChatQuote } from "../../../types";

interface QuotedRefsProps {
  quotes: ChatQuote[];
  onClear: () => void;
}

/**
 * 引用芯片（C-11）：输入框上方一枚「N 条引用」小芯片，不占写字的地方；
 * 悬停时上方浮出全文，最前面的气泡记号在同一格里换成清除键（对齐 OpenDesign）。
 */
export function QuotedRefs({ quotes, onClear }: QuotedRefsProps) {
  if (quotes.length === 0) return null;
  return (
    <span
      data-testid="chat-quoted-refs"
      className="group relative inline-flex w-fit max-w-full items-center gap-[5px] self-start rounded-md border border-border bg-white px-2 py-1 text-xs text-fg"
    >
      <span className="relative grid h-4 w-4 flex-none place-items-center">
        <button
          type="button"
          data-testid="chat-quoted-refs-clear"
          onClick={onClear}
          aria-label="清除引用"
          title="清除引用"
          className="col-start-1 row-start-1 grid h-4 w-4 place-items-center rounded-full border border-border bg-white p-0 text-muted opacity-0 transition-opacity duration-[120ms] ease-out group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Icon name="x" size={10} />
        </button>
        <span className="pointer-events-none col-start-1 row-start-1 flex items-center text-muted transition-opacity duration-[120ms] ease-out group-hover:opacity-0 [@media(hover:none)]:opacity-0">
          <Icon name="bubble" size={13} />
        </span>
      </span>
      <span className="whitespace-nowrap">{quotes.length} 条引用</span>
      <span
        data-testid="chat-quoted-refs-popover"
        role="tooltip"
        className="pointer-events-none absolute bottom-[calc(100%+7px)] left-0 z-[20] flex max-h-[240px] w-max max-w-[300px] flex-col overflow-y-auto rounded-md border border-border-soft bg-white px-3 py-2 text-xs leading-[1.5] text-fg opacity-0 shadow-raised transition-opacity duration-[120ms] ease-out group-hover:pointer-events-auto group-hover:opacity-100"
      >
        <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
          {quotes.map((quote, index) => (
            <li key={quote.id} className="flex gap-2">
              <span className="flex-none tabular-nums text-muted">{index + 1}.</span>
              <span className="break-words">{quote.text}</span>
            </li>
          ))}
        </ol>
      </span>
    </span>
  );
}

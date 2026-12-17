import { useEffect, useId, useRef, useState, type WheelEvent } from "react";
import { Icon } from "../../../icons";
import { Markdown } from "./Markdown";
import { TerminalOutput } from "./TerminalOutput";
import {
  distanceFromBottom,
  nextFollowIntent,
  sampleOf,
  shouldShowJumpToLatest,
  upwardGestureCanEscapeBottom,
  type FollowIntent,
  type ScrollSample,
} from "./followScroll";
import type { ChatMessage, ToolCall } from "../../../types";

const avatarBase =
  "mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full text-xs font-semibold";
const bubbleBase = "min-w-0 max-w-[84%] wrap-anywhere rounded-[10px] px-3.5 py-2.5 text-md leading-[1.62]";
const assistantTone = "border border-border-soft bg-surface-warm text-fg";

interface MessageListProps {
  messages: ChatMessage[];
  /** 发送后、尚未收到任何输出时的占位 */
  thinking: boolean;
  /** 收到思考事件后显示"思考中…"，回复结束后消失 */
  reasoning: boolean;
  /** 切换项目时变化，用来把跟随状态重置为"贴着底部" */
  resetKey: string | null;
}

export function MessageList({ messages, thinking, reasoning, resetKey }: MessageListProps) {
  const logRef = useRef<HTMLDivElement>(null);
  const intentRef = useRef<FollowIntent>({ following: true, escaped: false });
  const baselineRef = useRef<ScrollSample | null>(null);
  const [showJump, setShowJump] = useState(false);

  const pinToBottom = () => {
    const el = logRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    // 自己写完 scrollTop 后立即记基线，否则后续用户滚动的方向会算反
    baselineRef.current = sampleOf(el);
  };

  // 「回到最新」按钮是否显示。只读几何与跟随意图，不改意图
  const syncJump = () => {
    const el = logRef.current;
    if (!el) return;
    const sample = sampleOf(el);
    setShowJump((prev) =>
      shouldShowJumpToLatest({
        distance: distanceFromBottom(sample),
        clientHeight: sample.clientHeight,
        scrollHeight: sample.scrollHeight,
        shown: prev,
        following: intentRef.current.following,
      }),
    );
  };

  // 切换项目：重新贴底
  useEffect(() => {
    intentRef.current = { following: true, escaped: false };
    setShowJump(false);
    const frame = requestAnimationFrame(pinToBottom);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  // 用户发送了新消息：重新跟随
  const lastRole = messages[messages.length - 1]?.role;
  useEffect(() => {
    if (lastRole === "user") intentRef.current = { following: true, escaped: false };
  }, [messages.length, lastRole]);

  // 内容变化：仅在仍处于跟随状态时贴底；无论是否跟随，都刷新基线与按钮
  useEffect(() => {
    let frame: number | undefined;
    if (intentRef.current.following) {
      frame = requestAnimationFrame(pinToBottom);
    } else {
      const el = logRef.current;
      if (el) baselineRef.current = sampleOf(el);
    }
    syncJump();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, thinking, reasoning]);

  // 用户滚动：根据位置变化更新跟随意图与按钮
  const handleScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const next = sampleOf(el);
    const previous = baselineRef.current ?? next;
    intentRef.current = nextFollowIntent(intentRef.current, previous, next);
    baselineRef.current = next;
    syncJump();
  };

  // 点击「回到最新」：平滑滚到底，并重新挂上跟随
  const jumpToBottom = () => {
    const el = logRef.current;
    if (!el) return;
    intentRef.current = { following: true, escaped: false };
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  // 往上滚轮：在位置真正变化之前先松开跟随，避免被同帧的写入吞掉
  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = logRef.current;
    if (!el || event.deltaY >= 0) return;
    if (upwardGestureCanEscapeBottom(sampleOf(el))) {
      intentRef.current = { following: false, escaped: true };
    }
  };

  return (
    <div className="relative flex min-h-0 flex-[1_1_0px] flex-col">
      <div
        id="chatLog"
        ref={logRef}
        onScroll={handleScroll}
        onWheel={handleWheel}
        aria-live="polite"
        className="flex min-h-0 flex-[1_1_0px] flex-col gap-4 overflow-y-auto overscroll-contain px-5 pb-4 pt-5"
      >
        {messages.length === 0 && !thinking && <EmptyHint />}
        {messages.map((m, i) => {
          if (m.tool) return <ToolRow key={i} tool={m.tool} />;
          if (m.thinking !== undefined) return <ThinkingRow key={i} text={m.thinking} />;
          return <Bubble key={i} message={m} />;
        })}
        {thinking && <ThinkingHint />}
        {reasoning && <ReasoningHint />}
      </div>
      <button
        type="button"
        onClick={jumpToBottom}
        title="滚动到最新"
        aria-hidden={!showJump}
        tabIndex={showJump ? 0 : -1}
        className={`absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border-soft bg-white px-3 py-1.5 text-xs text-fg shadow-sm transition-[opacity,transform,visibility] duration-200 ease-out hover:bg-surface-warm ${
          showJump
            ? "visible translate-y-0 scale-100 opacity-100"
            : "pointer-events-none invisible translate-y-2 scale-90 opacity-0"
        }`}
      >
        <Icon name="chevron-down" size={14} />
        <span>回到最新</span>
      </button>
    </div>
  );
}

/** 事件驱动的"思考中…"：只表示模型正在思考，不展示思考内容 */
function ReasoningHint() {
  return (
    <div className="flex max-w-full items-start gap-2">
      <Avatar role="assistant" />
      <div className={`flex min-w-0 max-w-[84%] items-center gap-2 rounded-[10px] px-3.5 py-2.5 text-sm text-muted ${assistantTone}`}>
        <span className="whitespace-nowrap">思考中…</span>
        <span aria-hidden="true" className="flex gap-0.5">
          <span className="size-1 animate-pulse rounded-full bg-muted" />
          <span className="size-1 animate-pulse rounded-full bg-muted [animation-delay:150ms]" />
          <span className="size-1 animate-pulse rounded-full bg-muted [animation-delay:300ms]" />
        </span>
      </div>
    </div>
  );
}

function Avatar({ role }: { role: ChatMessage["role"] }) {
  if (role === "user") {
    return (
      <span aria-hidden="true" className={`${avatarBase} bg-fg text-white`}>
        R
      </span>
    );
  }
  return (
    <span aria-hidden="true" className={`${avatarBase} bg-accent text-white`}>
      <Icon name="spark" size={13} />
    </span>
  );
}

function Bubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === "user";
  return (
    <div className={`flex max-w-full items-start gap-2 ${isUser ? "flex-row-reverse" : ""}`}>
      <Avatar role={message.role} />
      {isUser ? (
        <div className={`${bubbleBase} whitespace-pre-line bg-accent text-white`}>{message.text}</div>
      ) : (
        <div className={`${bubbleBase} ${assistantTone}`}>
          <Markdown source={message.text} />
        </div>
      )}
    </div>
  );
}

/** 思考过程：默认收起，点击展开；内容较长时限高滚动 */
function ThinkingRow({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="ml-9 min-w-0 max-w-[84%] rounded-md border border-border-soft bg-surface-canvas text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-muted"
      >
        <span aria-hidden="true" className="flex-none text-xs text-meta">
          {open ? "▾" : "▸"}
        </span>
        <span className="font-medium">思考过程</span>
      </button>
      {open && (
        <div
          id={panelId}
          className="max-h-[240px] overflow-y-auto break-words border-t border-border-soft px-3 py-2 text-xs leading-[1.6] text-muted"
        >
          <Markdown source={text} />
        </div>
      )}
    </div>
  );
}

const TOOL_STATUS: Record<ToolCall["status"], { label: string; tone: string }> = {
  running: { label: "运行中", tone: "text-muted" },
  done: { label: "完成", tone: "text-success" },
  error: { label: "失败", tone: "text-danger" },
};

/** 工具调用行：工具名 + 输入摘要 + 执行状态，点击展开查看完整输入与输出 */
function ToolRow({ tool }: { tool: ToolCall }) {
  const [open, setOpen] = useState(false);
  const status = TOOL_STATUS[tool.status];
  const panelId = `tool-detail-${tool.id}`;
  return (
    <div className="ml-9 min-w-0 max-w-[84%] rounded-md border border-border-soft bg-white text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left"
      >
        <span className="flex-none font-mono font-semibold text-fg2">{tool.name}</span>
        <span className="min-w-0 truncate font-mono text-muted">{tool.summary}</span>
        <span className={`ml-auto flex-none whitespace-nowrap ${status.tone}`}>{status.label}</span>
        <span aria-hidden="true" className="flex-none text-xs text-meta">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open && (
        <div id={panelId} className="flex flex-col gap-2 border-t border-border-soft px-3 py-2">
          <ToolDetailBlock label="输入" text={tool.input} placeholder="（无输入）" />
          <div className="min-w-0">
            <div className="mb-1 text-xs font-medium text-muted">输出</div>
            <TerminalOutput
              text={tool.output ?? ""}
              placeholder={tool.status === "running" ? "运行中，暂无输出" : "（无输出）"}
              failed={tool.status === "error"}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function ToolDetailBlock({ label, text, placeholder }: { label: string; text: string; placeholder: string }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 text-xs font-medium text-muted">{label}</div>
      <pre className="m-0 max-h-[240px] overflow-auto whitespace-pre-wrap break-words rounded bg-surface-warm p-2 font-mono text-xs leading-[1.5] text-fg2">
        {text || placeholder}
      </pre>
    </div>
  );
}

function EmptyHint() {
  return (
    <div className="flex max-w-full items-start gap-2">
      <Avatar role="assistant" />
      <div className={`${bubbleBase} ${assistantTone}`}>
        <span className="font-semibold">描述你想要的界面</span>
        <br />
        可以写类型、风格、配色或布局，比如「做一个蓝白配色的落地页」。
      </div>
    </div>
  );
}

const THINKING_STEPS = ["正在理解需求", "生成界面草稿"];

function ThinkingHint() {
  return (
    <div className="flex max-w-full items-start gap-2">
      <Avatar role="assistant" />
      <div className={`${bubbleBase} ${assistantTone}`}>
        <div className="flex flex-col gap-1.5 p-0.5">
          {THINKING_STEPS.map((label) => (
            <div key={label} className="flex items-center gap-2 text-sm text-muted">
              <span className="whitespace-nowrap">{label}</span>
              <span className="relative h-1.5 flex-auto overflow-hidden rounded-full bg-border-soft after:absolute after:inset-0 after:origin-left after:animate-grow after:bg-accent-soft after:content-['']" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

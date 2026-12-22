import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type WheelEvent } from "react";
import { Icon } from "../../../icons";
import { SentAttachments } from "./Attachments";
import { Markdown } from "./Markdown";
import { QuestionFormCard, QuestionFormLoading } from "./QuestionForm";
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
import { isProcessMessage, isTurnAnchor } from "../../../narration";
import {
  isFormAnswersMessage,
  parseSubmittedAnswers,
  splitOnQuestionForms,
  stripTrailingOpenQuestionForm,
} from "../../../questionForm";
import type { ChatMessage, ToolCall } from "../../../types";

const avatarBase =
  "mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full text-xs font-semibold";
const bubbleBase = "min-w-0 max-w-[84%] wrap-anywhere rounded-[10px] px-3.5 py-2.5 text-md leading-[1.62]";
const assistantTone = "border border-border-soft bg-surface-warm text-fg";

/** 把当前项目 ID 传给深层的用户气泡（附件缩略图需要它） */
const SentProjectContext = createContext<string | null>(null);

interface MessageListProps {
  messages: ChatMessage[];
  /** 发送后、尚未收到任何输出时的占位 */
  thinking: boolean;
  /** 收到思考事件后显示"思考中…"，回复结束后消失 */
  reasoning: boolean;
  /** 切换项目时变化，用来把跟随状态重置为"贴着底部" */
  resetKey: string | null;
  /** 当前项目：用户消息的附件靠它拼出缩略图地址 */
  projectId: string | null;
  /** 本轮是否仍在生成中；执行壳据此判断是否还在进行 */
  busy: boolean;
  /** 重试上一轮失败的回合（错误卡片上的「重试」） */
  onRetry: () => void;
  /** 提交澄清问题表单：把格式化后的答案作为下一条用户消息发出去 */
  onSubmitQuestionForm: (text: string) => Promise<boolean>;
}

/** 执行过程消息：工具行、思考块，以及完成标记之前的文字叙述。连续的一段会收进同一个执行壳 */
function isProcess(message: ChatMessage): boolean {
  return isProcessMessage(message) || message.narration === true;
}

/** 从 `from` 往后看，到下一个回合起点（用户消息或错误卡片）为止，是否已经出现过程消息 */
function hasProcessBeforeNextUser(messages: ChatMessage[], from: number): boolean {
  for (let j = from; j < messages.length && !isTurnAnchor(messages[j]); j += 1) {
    if (isProcess(messages[j])) return true;
  }
  return false;
}

/**
 * 把消息列表切成：连续的执行过程段（执行壳）与普通消息（气泡）。
 * 带发送时刻的用户消息之后，即使还没有任何过程消息，也会先放一个执行壳（思考中 / 用时），
 * 与 OpenDesign 一致：壳从这一轮开始就存在，不依赖 CLI 是否发出工具或非空思考。
 */
function renderRows(
  messages: ChatMessage[],
  busy: boolean,
  onRetry: () => void,
  onSubmitQuestionForm: (text: string) => Promise<boolean>,
) {
  const rows: ReactNode[] = [];
  let i = 0;
  while (i < messages.length) {
    if (!isProcess(messages[i])) {
      const message = messages[i];
      if (message.phase === "production") {
        rows.push(<PhaseDivider key={i} label="开始生成原型" />);
      } else if (message.error) {
        rows.push(
          <ErrorCard
            key={i}
            message={message}
            // 只有最后一个失败回合可以重试；之后出现新的内容，它就只是记录
            retryable={message.error.retryable && i === messages.length - 1}
            busy={busy}
            onRetry={onRetry}
          />,
        );
      } else {
        // 表单之后的下一条用户消息就是它的答案（若存在）：用来锁定表单并回放已答摘要
        const nextUser = messages.slice(i + 1).find((m) => m.role === "user");
        rows.push(
          <Bubble
            key={i}
            message={message}
            nextUserContent={nextUser?.text}
            answerable={!busy && nextUser === undefined}
            busy={busy}
            onSubmitQuestionForm={onSubmitQuestionForm}
          />,
        );
      }
      i += 1;
      if (isTurnAnchor(message) && message.startedAt !== undefined && !hasProcessBeforeNextUser(messages, i)) {
        // 只有最新一条用户消息、且之后还没有任何回复时，这一轮才是进行中；出现文字即视为完成
        rows.push(
          <ExecutionShell
            key={`shell-${i}`}
            items={[]}
            running={busy && i === messages.length && !message.stopped}
            stopped={message.stopped === true}
            startedAt={message.startedAt}
            endedAt={message.updatedAt}
          />,
        );
      }
      continue;
    }
    let end = i;
    while (end < messages.length && isProcess(messages[end])) end += 1;
    // 紧跟在回合起点（用户消息或重试的错误卡片）后的第一段，计时从它的开始时刻算起
    const previous = messages[i - 1];
    const anchored = previous !== undefined && isTurnAnchor(previous);
    // 回合已被停止：不再是进行中，秒数定格在停止时刻
    const stopped = anchored && previous.stopped === true;
    // 只有最后一段、并且本轮仍在生成时，这段执行过程才是进行中；之后出现文字即视为完成
    const running = busy && end === messages.length && !stopped;
    const startedAt = anchored ? previous.startedAt : undefined;
    // 结束时刻同样取本轮的结束时刻：过程之后的结论也属于这一轮的用时（历史消息只知道本轮结束时刻）
    const endedAt = anchored ? previous.updatedAt : undefined;
    rows.push(
      <ExecutionShell
        key={`shell-${i}`}
        items={messages.slice(i, end)}
        running={running}
        stopped={stopped}
        startedAt={startedAt}
        endedAt={endedAt}
      />,
    );
    i = end;
  }
  return rows;
}

/**
 * 消息列表：自己负责滚动。只有用户停在底部时才跟随新输出，用户往上翻看时不抢滚动条。
 * 对齐 OpenDesign 的 stick-to-bottom：意图只由用户动作改变，见 `followScroll.ts`。
 */
export function MessageList({ messages, thinking, reasoning, resetKey, projectId, busy, onRetry, onSubmitQuestionForm }: MessageListProps) {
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

  // 本轮执行壳从发送时刻就显示「思考中」，此时底部的等待提示不再重复出现
  const latestUser = [...messages].reverse().find((m) => m.role === "user");
  const shellOwnsWait = busy && latestUser?.startedAt !== undefined;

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
        <SentProjectContext.Provider value={projectId}>
          {renderRows(messages, busy, onRetry, onSubmitQuestionForm)}
        </SentProjectContext.Provider>
        {thinking && !shellOwnsWait && <ThinkingHint />}
        {reasoning && !shellOwnsWait && <ReasoningHint />}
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

function Bubble({
  message,
  nextUserContent,
  answerable,
  busy,
  onSubmitQuestionForm,
}: {
  message: ChatMessage;
  nextUserContent?: string;
  answerable: boolean;
  busy: boolean;
  onSubmitQuestionForm: (text: string) => Promise<boolean>;
}) {
  const isUser = message.role === "user";
  const projectId = useContext(SentProjectContext);
  const attachments = message.attachments ?? [];
  // 表单答案已经以摘要形式挂在表单卡片上：不再重复显示带 `[form answers]` 头的用户气泡
  if (isUser && isFormAnswersMessage(message.text)) return null;
  if (!isUser) {
    const stripped = stripTrailingOpenQuestionForm(message.text);
    const segments = splitOnQuestionForms(stripped.text);
    const submitted = nextUserContent ? { text: nextUserContent } : undefined;
    return (
      <div className="flex max-w-full items-start gap-2">
        <Avatar role={message.role} />
        <div className={`${bubbleBase} ${assistantTone}`}>
          {message.plan && (
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted" data-testid="plan-label">
              <Icon name="spark" size={12} />
              原型规划
            </div>
          )}
          {segments.map((segment, index) => {
            if (segment.kind === "text") {
              if (segment.text.trim().length === 0) return null;
              return <Markdown key={`text-${index}`} source={segment.text} />;
            }
            const answers =
              submitted && isFormAnswersMessage(submitted.text)
                ? parseSubmittedAnswers(segment.form, submitted.text) ?? undefined
                : undefined;
            return (
              <QuestionFormCard
                key={`form-${index}-${segment.form.id}`}
                form={segment.form}
                interactive={answerable}
                busy={busy}
                submittedAnswers={answers}
                onSubmit={onSubmitQuestionForm}
              />
            );
          })}
          {stripped.hadOpenForm &&
            (busy ? (
              <QuestionFormLoading />
            ) : (
              <div className="mt-2 text-sm text-muted">澄清问题表单未完整生成。</div>
            ))}
        </div>
      </div>
    );
  }
  return (
    <div className="flex max-w-full flex-row-reverse items-start gap-2">
      <Avatar role={message.role} />
      {/* 84% 上限放在包裹层上：气泡按包裹层宽度收缩，短文本保持单行 */}
      <div className="flex min-w-0 max-w-[84%] flex-col items-end">
        {attachments.length > 0 && <SentAttachments projectId={projectId} attachments={attachments} />}
        {message.text && <div className={`${bubbleBase.replace("max-w-[84%]", "max-w-full")} whitespace-pre-line bg-accent text-white`}>{message.text}</div>}
      </div>
    </div>
  );
}

/** 规划轮与生产轮之间的分界：规划结论保持可读气泡，生产过程收进新的执行壳 */
function PhaseDivider({ label }: { label: string }) {
  return (
    <div
      role="separator"
      aria-label={label}
      data-testid="phase-divider"
      className="flex items-center gap-2.5 px-1 text-xs font-medium text-muted"
    >
      <span className="h-px flex-1 bg-border-soft" />
      <span className="flex flex-none items-center gap-1.5">
        <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-accent" />
        {label}
      </span>
      <span className="h-px flex-1 bg-border-soft" />
    </div>
  );
}

/**
 * 错误卡片：一轮运行失败。失败前的过程保留在它之前的执行壳里。
 * 只有最后一个失败回合可以重试；重试沿用同一条用户消息，不会重复出现。
 */
function ErrorCard({
  message,
  retryable,
  busy,
  onRetry,
}: {
  message: ChatMessage;
  retryable: boolean;
  busy: boolean;
  onRetry: () => void;
}) {
  const error = message.error;
  return (
    <div className="ml-9 min-w-0 max-w-[84%] rounded-md border border-border-soft bg-white px-3.5 py-2.5 text-sm" role="alert">
      <div className="font-medium text-danger">运行失败</div>
      <div className="mt-1 whitespace-pre-wrap break-words text-muted">{error?.message}</div>
      {retryable && (
        <div className="mt-2.5 flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={onRetry}
            className="rounded-md border border-border-soft bg-white px-3 py-1 text-sm text-fg hover:bg-surface-warm disabled:cursor-default disabled:opacity-50"
          >
            重试
          </button>
        </div>
      )}
    </div>
  );
}

/** 执行壳：把一段连续的工具调用与思考过程收成一块。进行中展开，完成后自动收起 */
interface ExecutionShellProps {
  items: ChatMessage[];
  running: boolean;
  /** 本轮被用户停止：壳头显示「已停止」，秒数定格在结束时刻 */
  stopped?: boolean;
  /** 本轮的发送时刻：有则计时从这里算；没有则从第一条过程消息算 */
  startedAt?: number;
  /** 本轮结束的时刻（仅用于没有过程消息的回复，显示「用时」） */
  endedAt?: number;
}

function ExecutionShell({ items, running, stopped = false, startedAt, endedAt }: ExecutionShellProps) {
  const now = useNow(running);
  const [open, setOpen] = useState(running);
  // 用户手动展开或收起过之后，就不再自动改变折叠状态
  const userToggled = useRef(false);
  const bodyId = useId();

  useEffect(() => {
    if (!userToggled.current) setOpen(running);
  }, [running]);

  const elapsed = shellElapsed(items, running, now, startedAt, endedAt);
  const toolCount = items.filter((m) => m.tool).length;
  // 没有内容且已经结束（纯文字回复）：只剩一个「用时」，没有可展开的东西
  const expandable = running || items.length > 0;
  // 模型还在想：最后一项不是正在运行的工具时，在壳内补一格「思考中」
  const last = items[items.length - 1];
  const liveThinking = running && (last === undefined || (last.tool !== undefined && last.tool.status !== "running"));

  return (
    <div className="ml-9 min-w-0 max-w-[84%] rounded-md border border-border-soft bg-surface-canvas text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        disabled={!expandable}
        onClick={() => {
          userToggled.current = true;
          setOpen((v) => !v);
        }}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-muted disabled:cursor-default"
      >
        <span aria-hidden="true" className="flex-none text-xs text-meta">
          {expandable ? (open ? "▾" : "▸") : ""}
        </span>
        {running ? (
          <span className="flex flex-none items-center gap-1.5 font-medium text-fg">
            <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-accent" />
            进行中
          </span>
        ) : stopped ? (
          // 停住：不挂动画，秒数定格在停止时刻
          <span className="flex-none font-medium text-muted">已停止</span>
        ) : (
          <span className="flex-none font-medium">用时</span>
        )}
        {elapsed !== null && <span className="flex-none tabular-nums">{formatElapsed(elapsed)}</span>}
        {toolCount > 0 && <span className="ml-auto flex-none whitespace-nowrap text-meta">{toolCount} 个工具调用</span>}
      </button>
      {open && (
        <div id={bodyId} className="flex flex-col gap-2 border-t border-border-soft px-3 py-2">
          {items.map((m, k) => {
            if (m.tool) {
              const live = m.tool.status === "running";
              return <ToolRow key={k} tool={m.tool} nested elapsed={itemElapsed(m, live, now)} />;
            }
            if (m.narration) return <NarrationRow key={k} text={m.text} />;
            // 思考块只有作为最后一项且本轮仍在进行时才算到现在，之后的内容出现即视为结束
            const live = running && k === items.length - 1;
            return <ThinkingRow key={k} text={m.thinking ?? ""} nested elapsed={itemElapsed(m, live, now)} />;
          })}
          {liveThinking && <LiveThinkingRow />}
        </div>
      )}
    </div>
  );
}

/** 执行壳里的过程叙述：工具之间模型说的话，弱化显示，不做成气泡 */
function NarrationRow({ text }: { text: string }) {
  return (
    <div className="min-w-0 break-words text-muted">
      <Markdown source={text} />
    </div>
  );
}

/** 执行壳里「模型还在想」的一格：没有 CLI 文字时也要让用户看到它在动 */
function LiveThinkingRow() {
  return (
    <div className="flex min-w-0 items-center gap-2 py-0.5 text-muted">
      <span className="whitespace-nowrap">思考中</span>
      <span aria-hidden="true" className="flex gap-0.5">
        <span className="size-1 animate-pulse rounded-full bg-muted" />
        <span className="size-1 animate-pulse rounded-full bg-muted [animation-delay:150ms]" />
        <span className="size-1 animate-pulse rounded-full bg-muted [animation-delay:300ms]" />
      </span>
    </div>
  );
}

/** 每秒刷新一次的当前时刻，只在 active 时计时，供进行中的耗时使用 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

/**
 * 单项耗时（毫秒）：工具与思考块。进行中算到现在；结束后用它记录的结束时刻
 * （工具为结果到达的时刻，思考块为最后一次活动的时刻）。缺少时刻时返回 null。
 */
function itemElapsed(message: ChatMessage, live: boolean, now: number): number | null {
  if (message.startedAt == null) return null;
  if (live) return Math.max(0, now - message.startedAt);
  if (message.updatedAt == null) return null;
  return Math.max(0, message.updatedAt - message.startedAt);
}

/**
 * 执行壳的耗时：从第一条消息出现，到最后一次活动为止；进行中则算到现在。
 * 历史消息没有时间戳，返回 null，界面只写「用时」不写数字。
 */
function shellElapsed(
  items: ChatMessage[],
  running: boolean,
  now: number,
  startedAt?: number,
  endedAt?: number,
): number | null {
  const start = startedAt ?? items[0]?.startedAt;
  if (start == null) return null;
  if (running) return Math.max(0, now - start);
  // 结束时刻：优先用本轮记录的结束时刻，其次用过程消息的最后活动时刻
  const activity = items.map((m) => m.updatedAt ?? m.startedAt ?? start);
  const end = endedAt ?? (activity.length > 0 ? Math.max(...activity) : null);
  if (end == null) return null;
  return Math.max(0, end - start);
}

/** 耗时格式：不足一分钟写「N 秒」，否则写「N 分 N 秒」 */
function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  if (total < 60) return `${total} 秒`;
  return `${Math.floor(total / 60)} 分 ${total % 60} 秒`;
}

/** 思考过程：默认收起，点击展开；内容较长时限高滚动。nested 表示位于执行壳内，不再自行缩进 */
function ThinkingRow({
  text,
  nested = false,
  elapsed = null,
}: {
  text: string;
  nested?: boolean;
  /** 思考块的耗时（毫秒）；null 表示没有时刻，不显示 */
  elapsed?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className={`${nested ? "" : "ml-9 max-w-[84%] "}min-w-0 rounded-md border border-border-soft bg-surface-canvas text-sm`}>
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
        {elapsed !== null && <span className="ml-auto flex-none tabular-nums text-meta">{formatElapsed(elapsed)}</span>}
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
  // 回合被停止时仍未结束：中性灰，不是失败
  stopped: { label: "已停止", tone: "text-muted" },
};

/** 工具调用行：工具名 + 输入摘要 + 执行状态，点击展开查看完整输入与输出 */
function ToolRow({
  tool,
  nested = false,
  elapsed = null,
}: {
  tool: ToolCall;
  nested?: boolean;
  /** 工具的耗时（毫秒）；null 表示没有时刻，不显示 */
  elapsed?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const status = TOOL_STATUS[tool.status];
  const panelId = `tool-detail-${tool.id}`;
  return (
    <div className={`${nested ? "" : "ml-9 max-w-[84%] "}min-w-0 rounded-md border border-border-soft bg-white text-sm`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left"
      >
        <span className="flex-none font-mono font-semibold text-fg2">{tool.name}</span>
        <span className="min-w-0 truncate font-mono text-muted">{tool.summary}</span>
        <span className="ml-auto flex-none tabular-nums whitespace-nowrap text-meta">
          {elapsed !== null ? formatElapsed(elapsed) : ""}
        </span>
        <span className={`flex-none whitespace-nowrap ${status.tone}`}>{status.label}</span>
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
              placeholder={
                tool.status === "running"
                  ? "运行中，暂无输出"
                  : tool.status === "stopped"
                    ? "已停止，暂无输出"
                    : "（无输出）"
              }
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

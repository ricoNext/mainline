import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type WheelEvent } from "react";
import { Icon, type IconName } from "../../../icons";
import { SentAttachments } from "./Attachments";
import { Markdown } from "./Markdown";
import { QuestionFormCard, QuestionFormLoading } from "./QuestionForm";
import { TerminalOutput } from "./TerminalOutput";
import { StatusMark } from "./StatusMark";
import { elideFileName } from "../../../toolDisplay";
import { ThinkingOrb } from "../canvas/ThinkingOrb";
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
import type { ChatMessage, ToolCall, ToolDelta, ToolKind } from "../../../types";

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
            failed={messages[i]?.error !== undefined}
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
    // 紧跟着错误卡片即本轮失败：壳头显示「运行失败」，默认收起
    const failed = messages[end]?.error !== undefined;
    const startedAt = anchored ? previous.startedAt : undefined;
    // 结束时刻同样取本轮的结束时刻：过程之后的结论也属于这一轮的用时（历史消息只知道本轮结束时刻）
    const endedAt = anchored ? previous.updatedAt : undefined;
    rows.push(
      <ExecutionShell
        key={`shell-${i}`}
        items={messages.slice(i, end)}
        running={running}
        stopped={stopped}
        failed={failed}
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

/** 执行壳：把一段连续的工具调用与思考过程收成一块。扁平无框：进行中展开，结束时收起，用户手动开合优先 */
interface ExecutionShellProps {
  items: ChatMessage[];
  running: boolean;
  /** 本轮被用户停止：壳头显示「已停止」，秒数定格在结束时刻 */
  stopped?: boolean;
  /** 本轮运行失败：壳头红字「运行失败」，默认收起 */
  failed?: boolean;
  /** 本轮的发送时刻：有则计时从这里算；没有则从第一条过程消息算 */
  startedAt?: number;
  /** 本轮结束的时刻（仅用于没有过程消息的回复，显示「用时」） */
  endedAt?: number;
}

interface ThoughtsEntry {
  type: "thoughts";
  key: string;
  texts: string[];
  elapsed: number | null;
  live: boolean;
}

interface ToolEntry {
  type: "tool";
  key: string;
  message: ChatMessage;
}

interface NarrationEntry {
  type: "narration";
  key: string;
  text: string;
}

type ShellEntry = ThoughtsEntry | ToolEntry | NarrationEntry;

/** 连续 thinking 合并成一格「思考过程」；结尾还在想时标 live，需要时补一格空的 live 思考 */
function groupShellEntries(items: ChatMessage[], liveRound: boolean, now: number): ShellEntry[] {
  const entries: ShellEntry[] = [];
  let texts: string[] = [];
  let elapsed: number | null = null;
  let elapsedKnown = true;
  let live = false;
  let startIndex = -1;

  const flush = () => {
    if (texts.length > 0) {
      entries.push({
        type: "thoughts",
        key: `thoughts-${startIndex}`,
        texts,
        elapsed: elapsedKnown && elapsed !== null && elapsed > 0 ? elapsed : null,
        live,
      });
    }
    texts = [];
    elapsed = null;
    elapsedKnown = true;
    live = false;
    startIndex = -1;
  };

  items.forEach((message, index) => {
    if (message.thinking !== undefined) {
      if (startIndex < 0) startIndex = index;
      const itemLive = liveRound && index === items.length - 1;
      const ms = itemElapsed(message, itemLive, now);
      if (ms === null) elapsedKnown = false;
      else elapsed = (elapsed ?? 0) + ms;
      if (itemLive) live = true;
      texts.push(message.thinking);
      return;
    }
    flush();
    if (message.tool) entries.push({ type: "tool", key: `tool-${message.tool.id}`, message });
    else if (message.narration) entries.push({ type: "narration", key: `narration-${index}`, text: message.text });
  });
  flush();

  if (liveRound) {
    const tail = items[items.length - 1];
    // 壳空着，或最后一项是已经跑完的工具（模型大概率在准备下一段思考）：补一格空的 live 思考
    if (tail === undefined || (tail.tool !== undefined && tail.tool.status !== "running")) {
      entries.push({ type: "thoughts", key: "thoughts-live", texts: [], elapsed: null, live: true });
    }
  }
  return entries;
}

function ExecutionShell({ items, running, stopped = false, failed = false, startedAt, endedAt }: ExecutionShellProps) {
  const now = useNow(running);
  const lifecycleOpen = (running && !failed) || stopped;
  const [open, toggleOpen] = useFoldOpen(lifecycleOpen);
  const bodyId = useId();

  const elapsed = shellElapsed(items, running, now, startedAt, endedAt);
  const entries = groupShellEntries(items, running && !failed, now);
  // 没有内容且已经结束（纯文字回复）：只剩一个「用时」，没有可展开的东西
  const expandable = running || items.length > 0;
  const firstThoughts = entries.findIndex((entry) => entry.type === "thoughts");

  let statusNode: ReactNode;
  if (failed) {
    statusNode = <span className="flex-none whitespace-nowrap font-semibold text-danger">运行失败</span>;
  } else if (stopped) {
    // 停住：不挂动画，秒数定格在停止时刻
    statusNode = <span className="flex-none whitespace-nowrap font-semibold text-muted">已停止</span>;
  } else if (running) {
    statusNode = (
      <>
        <span className="flex flex-none items-center justify-center">
          <ThinkingOrb size={18} />
        </span>
        <span className="chat-shimmer chat-shimmer-head flex-none whitespace-nowrap">进行中</span>
      </>
    );
  } else {
    statusNode = <span className="flex-none whitespace-nowrap font-semibold text-fg">用时</span>;
  }

  return (
    <div className="ml-9 min-w-0 max-w-[84%] text-md leading-[1.5]">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        disabled={!expandable}
        onClick={toggleOpen}
        className={`-mx-2 flex w-[calc(100%+16px)] min-w-0 items-center gap-[7px] rounded-md px-2 py-1.5 text-left text-md leading-[1.5] ${
          expandable ? "hover:bg-surface-warm" : "cursor-default"
        }`}
      >
        {statusNode}
        {elapsed !== null && (
          <span className="flex flex-none items-center whitespace-nowrap font-mono text-xs tabular-nums text-fg2">
            <span className="mr-[0.35em] font-sans">·</span>
            {formatShellElapsed(elapsed)}
          </span>
        )}
        {expandable && (
          <Icon
            name="chevron-down"
            size={12}
            className={`flex-none text-meta transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          />
        )}
      </button>
      {open && expandable && (
        <div id={bodyId} className="flex flex-col border-t border-border-soft pb-1 pt-1.5">
          {entries.map((entry, index) => {
            if (entry.type === "thoughts") {
              return (
                <ThoughtsRow
                  key={`${entry.key}-${entry.live ? "live" : "done"}-${index}`}
                  texts={entry.texts}
                  elapsed={entry.elapsed}
                  live={entry.live}
                  muted={index === firstThoughts}
                />
              );
            }
            if (entry.type === "tool") {
              const tool = entry.message.tool!;
              return (
                <ToolRow
                  key={`${entry.key}-${index}`}
                  tool={tool}
                  elapsed={itemElapsed(entry.message, tool.status === "running", now)}
                />
              );
            }
            return <NarrationRow key={`${entry.key}-${index}`} text={entry.text} />;
          })}
        </div>
      )}
    </div>
  );
}

/** 执行壳里的过程叙述：工具之间模型说的话，弱化显示，不做成气泡 */
function NarrationRow({ text }: { text: string }) {
  return (
    <div className="min-w-0 break-words py-0.5 text-md leading-[1.62] text-fg2">
      <Markdown source={text} />
    </div>
  );
}

/** 折叠块共用：打开时自动跟随，用户手动开合过之后生命周期事件不再改状态 */
function useFoldOpen(lifecycle: boolean): [boolean, () => void] {
  const [open, setOpen] = useState(lifecycle);
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) setOpen(lifecycle);
  }, [lifecycle]);
  const toggle = useCallback(() => {
    toggled.current = true;
    setOpen((v) => !v);
  }, []);
  return [open, toggle];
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

/** 壳头耗时：中文「N 秒 / M 分 S 秒」，档位与 OpenDesign 的 shellElapsedParts 一致 */
function formatShellElapsed(ms: number): string {
  if (!(ms >= 1000)) return "0 秒";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} 秒`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} 秒`;
  return `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`;
}

/** 行内耗时：0.4s / 18.2s / 1m 12s（与 OpenDesign 的 formatElapsed 一致） */
function formatElapsed(ms: number | null): string | null {
  if (ms == null || !(ms >= 0)) return null;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

/** 折叠块的标题按钮：整行可点，悬停有浅底 */
function FoldButton({
  open,
  onToggle,
  controls,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="-mx-2 flex w-[calc(100%+16px)] min-w-0 items-center gap-[7px] rounded-md px-2 py-1.5 text-left text-md leading-[1.5] text-fg2 hover:bg-surface-warm"
    >
      {children}
    </button>
  );
}

function FoldChevron({ open }: { open: boolean }) {
  return (
    <Icon
      name="chevron-down"
      size={12}
      className={`flex-none text-meta transition-transform duration-150 ${open ? "rotate-180" : ""}`}
    />
  );
}

/** 思考过程 / 思考中：连续 thinking 合并为一格。live 默认展开，翻成完成后自动收起，用户可再点开 */
function ThoughtsRow({
  texts,
  elapsed = null,
  live = false,
  muted = false,
}: {
  texts: string[];
  elapsed?: number | null;
  live?: boolean;
  /** 整轮第一格思考：还在想时不重复显示壳头那个数（结束后恢复显示） */
  muted?: boolean;
}) {
  const [open, setOpen] = useState(live);
  const panelId = useId();
  const source = texts.join("\n\n");
  const hasTexts = source.length > 0;
  const elapsedText = muted && live ? "" : formatElapsed(elapsed);

  // 还在写的时候贴底跟随；用户往上翻时不抢滚动条
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  useEffect(() => {
    const el = bodyRef.current;
    if (el && open && live && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [source, open, live]);
  const handleScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
  };

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open && hasTexts}
        aria-controls={hasTexts ? panelId : undefined}
        disabled={!hasTexts}
        onClick={() => setOpen((v) => !v)}
        className={`-mx-2 flex w-[calc(100%+16px)] min-w-0 items-center gap-[7px] rounded-md px-2 py-1.5 text-left text-md leading-[1.5] text-fg2 ${
          hasTexts ? "hover:bg-surface-warm" : "cursor-default"
        }`}
      >
        {live ? (
          <>
            <span className="flex size-4 flex-none items-center justify-center">
              <ThinkingOrb size={16} />
            </span>
            <span className="chat-shimmer min-w-0 truncate whitespace-nowrap">
              思考中
              <span className="chat-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </span>
          </>
        ) : (
          <>
            <span className="flex size-4 flex-none items-center justify-center">
              <Icon name="brain" size={15} />
            </span>
            <span className="min-w-0 truncate font-normal">思考过程</span>
          </>
        )}
        {elapsedText !== null && (
          <span className="flex-none whitespace-nowrap font-mono text-xs tabular-nums text-fg2">{elapsedText}</span>
        )}
        {hasTexts && <FoldChevron open={open} />}
      </button>
      {open && hasTexts && (
        <div id={panelId} className="mb-1 mt-0.5 rounded-2xl px-2 py-2">
          <div
            ref={bodyRef}
            onScroll={handleScroll}
            className="max-h-[96px] overflow-y-auto break-words text-xs font-normal leading-[1.65] text-muted"
          >
            <Markdown source={source} />
          </div>
        </div>
      )}
    </div>
  );
}

const KIND_ICON: Record<ToolKind, IconName> = {
  read: "file-text",
  write: "file-plus",
  edit: "file-pen",
  delete: "trash",
  search: "search",
  exec: "terminal",
  image: "image",
  other: "wrench",
};

const FILE_VERB: Partial<Record<ToolKind, string>> = {
  read: "读取",
  write: "新建",
  edit: "改写",
  delete: "删除",
};

function FailBadge() {
  return <span className="flex-none whitespace-nowrap text-xs font-semibold text-danger">失败</span>;
}

function RowMeta({ children }: { children: ReactNode }) {
  return <span className="flex-none whitespace-nowrap font-mono text-xs tabular-nums text-fg2">{children}</span>;
}

function DeltaStat({ delta }: { delta: ToolDelta }) {
  return (
    <span className="mr-auto flex-none whitespace-nowrap font-mono text-xs tabular-nums text-fg2">
      <span>+{delta.added}</span>
      <span className="ml-1.5">−{delta.removed}</span>
    </span>
  );
}

/**
 * 工具调用行：行首类别图标 / 状态记号 + 语义动词 + 文件名或命令。
 * 文件行显示动词、文件名、改动量与耗时；命令行走可折叠块，展开是命令行与终端输出；
 * 失败有原文时可展开看原因。行首是类别图标，不做成可点击按钮（没有文件查看器）。
 */
function ToolRow({ tool, elapsed = null }: { tool: ToolCall; elapsed?: number | null }) {
  const failed = tool.status === "error";
  const failText = failed && tool.output?.trim() ? tool.output.trim() : null;
  const lifecycleOpen = tool.status === "running" || failed;
  const [open, toggle] = useFoldOpen(lifecycleOpen);
  const panelId = useId();

  const elapsedText = formatElapsed(elapsed);
  const elapsedSlot =
    elapsedText !== null ? (
      <RowMeta>{elapsedText}</RowMeta>
    ) : tool.status === "running" ? (
      <span className="flex-none font-mono text-xs" />
    ) : null;
  const hits =
    tool.kind === "search" && !failed && tool.output
      ? tool.output.split("\n").filter((line) => line.trim().length > 0).length
      : null;
  const failBadge = failed ? <FailBadge /> : null;

  const leading = (
    <span className={`flex size-4 flex-none items-center justify-center ${failed ? "text-danger" : "text-fg2"}`}>
      {tool.status === "running" ? (
        <StatusMark status="running" size={15} />
      ) : tool.status === "stopped" ? (
        <StatusMark status="stopped" size={15} />
      ) : (
        <Icon name={KIND_ICON[tool.kind] ?? "wrench"} size={15} />
      )}
    </span>
  );
  const fileCode = tool.file ? (
    <code className="font-mono text-xs text-fg2" title={tool.file.path}>
      {elideFileName(tool.file.label)}
    </code>
  ) : null;
  const verb = FILE_VERB[tool.kind];
  const plainClass = "flex min-w-0 items-center gap-[7px] py-1.5 text-md leading-[1.5] text-fg2";

  // 搜索：显示搜了什么，命中数存在时取代耗时
  if (tool.kind === "search" && tool.pattern && !failed) {
    return (
      <div className={plainClass}>
        {leading}
        <span className="min-w-0 flex-1 truncate">
          搜索{" "}
          <code className="font-mono text-xs" title={tool.pattern}>
            {tool.pattern}
          </code>
        </span>
        {hits !== null ? (
          <span className="flex-none whitespace-nowrap text-xs tabular-nums text-fg2">{hits} 处</span>
        ) : (
          elapsedSlot
        )}
      </div>
    );
  }

  // 文件行：动词 + 文件名；完成态有改动量就显示改动量，否则耗时；进行中两个都显示
  if (verb && tool.file && !failed) {
    const delta = tool.delta;
    const showElapsed = !(tool.status === "done" && delta);
    return (
      <div className={plainClass}>
        {leading}
        <span
          className={`flex min-w-0 items-center gap-1 truncate ${delta ? "shrink" : "flex-1"}`}
          title={tool.file.path}
        >
          {verb} {fileCode}
        </span>
        {delta && <DeltaStat delta={delta} />}
        {showElapsed ? elapsedSlot : null}
      </div>
    );
  }

  // 命令能确认动作、但目标是多文件 / glob / 动态变量：保留语义动词，命令摘要按普通文字显示
  const semanticVerb = tool.kind === "search" ? "搜索" : verb;
  if (semanticVerb && tool.command && tool.rawTitle && !failed) {
    return (
      <div className={plainClass}>
        {leading}
        <span className="min-w-0 flex-1 truncate" title={tool.command}>
          {semanticVerb}{" "}
          <code className="font-mono text-xs">{tool.title}</code>
        </span>
        {tool.kind === "search" && hits !== null ? (
          <span className="flex-none whitespace-nowrap text-xs tabular-nums text-fg2">{hits} 处</span>
        ) : (
          elapsedSlot
        )}
      </div>
    );
  }

  // 失败的文件行：有报错原文就折叠展开显示原因，原文进正文
  if (failed && tool.file && verb && failText) {
    return (
      <div className="min-w-0">
        <FoldButton open={open} onToggle={toggle} controls={panelId}>
          {leading}
          <span className="flex min-w-0 shrink items-center gap-1 truncate" title={tool.file.path}>
            {verb} {fileCode}
          </span>
          {failBadge}
          {elapsedSlot}
          <FoldChevron open={open} />
        </FoldButton>
        {open && (
          <div id={panelId} className="mb-1 ml-1.5 mr-2 mt-0.5">
            <TerminalOutput text={failText} placeholder="（无输出）" failed />
          </div>
        )}
      </div>
    );
  }

  // 失败的文件行没有原文：单行，不做展不开的折叠块
  if (failed && tool.file && verb) {
    return (
      <div className={plainClass}>
        {leading}
        <span className="flex min-w-0 flex-1 items-center gap-1 truncate" title={tool.file.path}>
          {verb} {fileCode}
        </span>
        {failBadge}
        {elapsedSlot}
      </div>
    );
  }

  // 命令折叠块：有 description 用人话标题；没有则「执行 <命令>」。
  // 执行中展开、完成收起、失败展开；用户手动开合优先（useFoldOpen）
  if (tool.command && (!failed || failText)) {
    const summaryName = tool.rawTitle ? (
      <span className="flex min-w-0 shrink items-center gap-1 truncate" title={tool.command}>
        执行{" "}
        <code className="font-mono text-xs">{tool.title}</code>
      </span>
    ) : (
      <span className="min-w-0 shrink truncate" title={tool.title}>
        {tool.title}
      </span>
    );
    return (
      <div className="min-w-0">
        <FoldButton open={open} onToggle={toggle} controls={panelId}>
          {leading}
          {summaryName}
          {failBadge}
          {elapsedSlot}
          <FoldChevron open={open} />
        </FoldButton>
        {open && (
          <div id={panelId} className="mb-1 ml-1.5 mr-2 mt-0.5 flex flex-col gap-1.5">
            <div className="max-h-[104px] overflow-y-auto whitespace-pre-wrap break-words rounded bg-fg px-2.5 py-2 font-mono text-xs leading-[1.65] text-[#a3a3a3]">
              <div style={{ textIndent: "-13px", paddingInlineStart: "13px" }}>
                <span className="text-meta">$ </span>
                {tool.command}
              </div>
            </div>
            {tool.output && tool.output.length > 0 ? (
              <TerminalOutput text={tool.output} placeholder="（无输出）" failed={failed} />
            ) : null}
          </div>
        )}
      </div>
    );
  }

  // 兜底：按工具名 / 标题原样一行，不硬归类（未知类别使用兜底图标）
  const prefix = tool.kind === "other" && tool.title !== tool.name ? tool.name : null;
  return (
    <div className={plainClass}>
      {leading}
      <span className="min-w-0 flex-1 truncate">
        {prefix && <span className="font-mono text-xs">{prefix} </span>}
        {tool.rawTitle ? <code className="font-mono text-xs">{tool.title}</code> : tool.title}
      </span>
      {failBadge}
      {elapsedSlot}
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

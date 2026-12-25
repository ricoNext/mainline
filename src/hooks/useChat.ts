import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  chat as requestChat,
  openChat,
  recordFailedSend,
  setMessageFeedback,
  steerChat,
  stopChat,
} from "../daemon/api";
import type { DaemonEvent } from "../daemon/events";
import { isTurnAnchor, pinPlan, settleNarration } from "../narration";
import { hasQuestionFormContent } from "../questionForm";
import { prepareCompletionSound } from "../sound";
import { createToolCall } from "../toolDisplay";
import type {
  AgentChannel,
  ChatAttachment,
  ChatCommentAttachment,
  ChatMessage,
  ChatMessageFeedback,
  ChatMessageFeedbackChange,
  ChatMode,
  Chats,
  ToolCall,
} from "../types";

interface UseChatOptions {
  /** 当前激活的项目 id，没有则为 null */
  activeProjectId: string | null;
  /** 对话渠道：claude（默认）| codebuddy | codex | grok-build | opencode | qoder | trae-cli | pi | qwen | kimi | deepseek | deepseek-harness | mimo */
  agent?: AgentChannel;
  /** 已解析为目录内的模型 ID（`default` 表示不指定） */
  model?: string;
  /** 已解析为目录内的推理强度（`default` 表示不指定） */
  effort?: string;
  /** 发送模式（输入区的「原型」开关）；重试时沿用当前模式 */
  mode?: ChatMode;
  /** 全局规则：附加到系统提示词末尾 */
  instructions?: string;
  /** 请求失败时的回调（由上层决定如何提示用户） */
  onError?: (error: unknown) => void;
  /**
   * 某个项目的运行状态变化（开始 / 结束，包括重新接入进行中的回合）：
   * 上层据此同步侧栏的「生成中」标记；切换项目不会影响其他项目的运行。
   */
  onRunChange?: (projectId: string, running: boolean) => void;
  /**
   * 一轮结束时本轮产生或改动的文件（相对工作目录的路径）；只在有文件时调用。
   * 原型预览据此判断是否需要重新加载 index.html。
   */
  onArtifacts?: (projectId: string, artifactPaths: string[]) => void;
  /** 一轮结束后的结果通知（成功 / 失败 / 用户停止），供完成提示音使用 */
  onTurnComplete?: (projectId: string, outcome: TurnOutcome) => void;
}

/** 一个项目自己的运行状态：只有该项目的回合在跑，其他项目仍可正常发送与切换 */
interface RunState {
  thinking: boolean;
  reasoning: boolean;
}

/** 一轮的最终结果：只用于提示音等收尾反馈 */
export type TurnOutcome = "succeeded" | "failed" | "cancelled";

/** 一轮的收尾信息：由事件顺序决定，实时接收与重新打开进行中的回合得到相同结果 */
interface TurnState {
  /** 是否收到过任何事件（没有事件时才用 invoke 的返回值补一条回复） */
  sawAnyEvent: boolean;
  /** 是否出现过运行期错误（错误卡片已写入） */
  sawError: boolean;
  /** 是否被用户停止 */
  cancelled: boolean;
  /** 完成标记是否已出现：之前的文字是过程叙述，之后的是结论 */
  doneSeen: boolean;
  /** 本轮助手回复入库后的序号（成功结束时用于完成行反馈，C-19） */
  replySeq?: number;
}

/** 由回合状态与结束事件状态判定最终结果：停止优先，其次是失败 */
function resolveTurnOutcome(state: TurnState, status?: string): TurnOutcome {
  if (status === "cancelled" || state.cancelled) return "cancelled";
  if (status === "failed" || state.sawError) return "failed";
  return "succeeded";
}

/** 对话状态：按项目维度保存消息与运行状态，并负责发送与流式接收（输入框内容由组件自己管理） */
export function useChat({
  activeProjectId,
  agent = "claude",
  model,
  effort,
  mode = "chat",
  instructions = "",
  onError,
  onRunChange,
  onArtifacts,
  onTurnComplete,
}: UseChatOptions) {
  const [chats, setChats] = useState<Chats>({});
  /** 正在运行的项目及其思考状态（按项目隔离：切换项目时互不影响） */
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  // 已从数据库读取过历史的项目：同一次应用运行中只读一次，之后以内存状态为准
  const loadedRef = useRef<Set<string>>(new Set());
  /** 乐观用户消息的本地标识序号（C-45） */
  const localSeqRef = useRef(0);
  /** 正在发起请求的项目：同步挡住重复点击（状态更新前的空窗） */
  const dispatchingRef = useRef<Set<string>>(new Set());
  const onRunChangeRef = useRef(onRunChange);
  onRunChangeRef.current = onRunChange;
  const onArtifactsRef = useRef(onArtifacts);
  onArtifactsRef.current = onArtifacts;
  const onTurnCompleteRef = useRef(onTurnComplete);
  onTurnCompleteRef.current = onTurnComplete;

  /** 开始一轮：标记该项目为运行中（思考中） */
  const startRun = useCallback((projectId: string) => {
    setRuns((prev) =>
      prev[projectId] ? prev : { ...prev, [projectId]: { thinking: true, reasoning: false } },
    );
  }, []);

  /** 更新某个项目的思考状态；项目不在运行中时忽略 */
  const patchRun = useCallback((projectId: string, patch: Partial<RunState>) => {
    setRuns((prev) =>
      prev[projectId] ? { ...prev, [projectId]: { ...prev[projectId], ...patch } } : prev,
    );
  }, []);

  /** 结束一轮：清除该项目的运行状态 */
  const clearRun = useCallback((projectId: string) => {
    setRuns((prev) => {
      if (!prev[projectId]) return prev;
      const next = { ...prev };
      delete next[projectId];
      return next;
    });
  }, []);

  const notifyRun = useCallback((projectId: string, running: boolean) => {
    onRunChangeRef.current?.(projectId, running);
  }, []);

  const append = useCallback((projectId: string, message: ChatMessage) => {
    setChats((prev) => ({
      ...prev,
      [projectId]: [...(prev[projectId] ?? []), message],
    }));
  }, []);

  /** 按 tool_use_id 写入工具输出并更新状态；找不到时忽略 */
  const finishTool = useCallback(
    (projectId: string, toolId: string, status: ToolCall["status"], output: string) => {
      setChats((prev) => {
        const list = prev[projectId] ?? [];
        const index = list.findIndex((m) => m.tool?.id === toolId);
        const tool = index >= 0 ? list[index].tool : undefined;
        if (!tool) return prev;
        const next = [...list];
        next[index] = { ...list[index], tool: { ...tool, status, output }, updatedAt: Date.now() };
        return { ...prev, [projectId]: next };
      });
    },
    [],
  );

  /**
   * 收到思考的保活帧（空增量）时，刷新紧挨着的那段思考块的活动时刻。
   * 只针对思考块：工具的 updatedAt 是它的结束时刻，不能被后续的保活帧改写。
   */
  const touchProcess = useCallback((projectId: string) => {
    setChats((prev) => {
      const list = prev[projectId] ?? [];
      const last = list[list.length - 1];
      if (!last || last.thinking === undefined) return prev;
      return {
        ...prev,
        [projectId]: [...list.slice(0, -1), { ...last, updatedAt: Date.now() }],
      };
    });
  }, []);

  /**
   * 把本轮已经显示的助手文字全部归为过程叙述（收进执行壳）。
   * 在出现第一条过程消息、或收到完成标记时调用：此前的文字都属于过程，不应留在气泡里。
   */
  const narrateTurn = useCallback((projectId: string) => {
    setChats((prev) => {
      const list = prev[projectId] ?? [];
      let start = list.length - 1;
      while (start >= 0 && !isTurnAnchor(list[start])) start -= 1;
      let changed = false;
      const next = list.map((message, index) => {
        if (
          index <= start ||
          message.role !== "assistant" ||
          message.tool ||
          message.thinking !== undefined ||
          message.plan ||
          message.phase !== undefined ||
          message.narration ||
          hasQuestionFormContent(message.text)
        ) {
          return message;
        }
        changed = true;
        return { ...message, narration: true };
      });
      return changed ? { ...prev, [projectId]: next } : prev;
    });
  }, []);

  /**
   * 原型规划轮结束（进入生产轮）：把本轮的规划结论固定为 plan 气泡，
   * 并插入生产轮分隔标记；之后生产轮的过程叙述不会折叠规划计划。
   */
  const pinPlanTurn = useCallback((projectId: string) => {
    setChats((prev) => {
      const list = prev[projectId] ?? [];
      let start = list.length - 1;
      while (start >= 0 && !isTurnAnchor(list[start])) start -= 1;
      const prefix = list.slice(0, start + 1);
      const turn = list.slice(start + 1);
      const next = [
        ...prefix,
        ...pinPlan(turn),
        { role: "assistant" as const, text: "", phase: "production" as const },
      ];
      return { ...prev, [projectId]: next };
    });
  }, []);

  /**
   * 本轮结束：没有完成标记时，把最后一个过程消息之后的文字提升为结论；
   * 并把结束时刻记在用户消息上，供没有过程消息的回复显示「用时」。
   */
  const finishTurn = useCallback((projectId: string, doneSeen: boolean, replySeq?: number) => {
    setChats((prev) => {
      const list = prev[projectId] ?? [];
      let start = list.length - 1;
      while (start >= 0 && !isTurnAnchor(list[start])) start -= 1;
      if (start < 0) return prev;
      const turn = list.slice(start + 1);
      const settled = doneSeen ? turn : settleNarration(turn);
      // 已停止的回合：结束时刻已在停止时定格，不再覆盖
      const endedAt = list[start].stopped ? list[start].updatedAt : Date.now();
      const next = [...list.slice(0, start), { ...list[start], updatedAt: endedAt }, ...settled];
      if (replySeq !== undefined) {
        // 序号挂在本轮最终的助手回复气泡上：完成行的反馈据此入库（C-19）
        for (let i = next.length - 1; i > start; i -= 1) {
          const message = next[i];
          if (
            message.role === "assistant" &&
            !message.tool &&
            message.thinking === undefined &&
            !message.error &&
            message.phase === undefined &&
            !message.narration &&
            message.text.trim()
          ) {
            next[i] = { ...message, seq: replySeq };
            break;
          }
        }
      }
      return { ...prev, [projectId]: next };
    });
  }, []);

  /** 出现一张错误卡片。可重试时，卡片上的「重试」会沿用本轮的用户消息 */
  const appendError = useCallback(
    (projectId: string, message: string, retryable: boolean) => {
      append(projectId, { role: "assistant", text: "", createdAt: Date.now(), error: { message, retryable } });
    },
    [append],
  );

  /**
   * 回合被用户停止：最近的回合起点标记为已停止，秒数定格在此刻；
   * 仍在运行的工具标记为已停止（中性显示，不是失败）。
   */
  const markTurnStopped = useCallback((projectId: string) => {
    setChats((prev) => {
      const list = prev[projectId] ?? [];
      let start = list.length - 1;
      while (start >= 0 && !isTurnAnchor(list[start])) start -= 1;
      if (start < 0) return prev;
      const now = Date.now();
      const next = list.map((message, index) => {
        if (index === start) return { ...message, stopped: true, updatedAt: now };
        if (index > start && message.tool?.status === "running") {
          return { ...message, tool: { ...message.tool, status: "stopped" as const }, updatedAt: now };
        }
        return message;
      });
      return { ...prev, [projectId]: next };
    });
  }, []);

  /** 重试开始：错误卡片成为本轮的起点，执行壳从此刻开始计时 */
  const markRetryStart = useCallback((projectId: string) => {
    setChats((prev) => {
      const list = prev[projectId] ?? [];
      const last = list[list.length - 1];
      if (!last?.error) return prev;
      return { ...prev, [projectId]: [...list.slice(0, -1), { ...last, startedAt: Date.now() }] };
    });
  }, []);

  /**
   * 创建一轮的事件处理器。实时发送与重新打开进行中的回合共用同一套规则，
   * 状态完全由事件顺序决定，因此回放与实时的显示结果一致。
   * `onEnd` 在收到 end 事件时调用：重新打开的回合没有 invoke 的返回值可等，靠它收尾。
   */
  const createTurnHandler = useCallback(
    (projectId: string, onEnd?: (status: "succeeded" | "failed" | "cancelled") => void) => {
      const state: TurnState = { sawAnyEvent: false, sawError: false, cancelled: false, doneSeen: false };
      // 本轮是否已出现过程消息（工具或思考）：之后、完成标记之前的文字都是过程叙述
      let processSeen = false;
      // 思考块与工具行一样是独立消息：之后的文字需要另起气泡，连续的思考片段追加到同一块
      let thinkingStarted = false;

      const appendThinking = (delta: string) => {
        const now = Date.now();
        if (!thinkingStarted) {
          thinkingStarted = true;
          processSeen = true;
          narrateTurn(projectId);
          append(projectId, { role: "assistant", text: "", thinking: delta, createdAt: now, startedAt: now, updatedAt: now });
          return;
        }
        setChats((prev) => {
          const list = prev[projectId] ?? [];
          const last = list[list.length - 1];
          if (!last || last.thinking === undefined) return prev;
          return {
            ...prev,
            [projectId]: [...list.slice(0, -1), { ...last, thinking: last.thinking + delta, updatedAt: now }],
          };
        });
      };

      const appendDelta = (delta: string) => {
        thinkingStarted = false;
        // 出现过过程消息、且还没有完成标记：这段文字是过程叙述（进执行壳）；否则是结论气泡
        const baseNarration = processSeen && !state.doneSeen;
        const now = Date.now();
        setChats((prev) => {
          const list = prev[projectId] ?? [];
          const last = list[list.length - 1];
          // 错误卡片也是助手消息，但它不承载文字：之后的文字必须另起气泡
          if (
            last &&
            last.role === "assistant" &&
            !last.tool &&
            !last.error &&
            !last.plan &&
            last.phase === undefined &&
            last.thinking === undefined
          ) {
            const combined = last.text + delta;
            // 澄清问题表单是给用户填的可见内容：一旦出现表单标记，就从执行壳里挪回结论气泡
            const narration = baseNarration && !hasQuestionFormContent(combined);
            if (
              (last.narration ?? false) === narration ||
              (last.narration === true && !narration)
            ) {
              return {
                ...prev,
                [projectId]: [
                  ...list.slice(0, -1),
                  { ...last, text: combined, narration, updatedAt: now },
                ],
              };
            }
          }
          const narration = baseNarration && !hasQuestionFormContent(delta);
          return {
            ...prev,
            [projectId]: [...list, { role: "assistant", text: delta, narration, createdAt: now, startedAt: now, updatedAt: now }],
          };
        });
      };

      const handle = (event: DaemonEvent) => {
        state.sawAnyEvent = true;
        switch (event.event) {
          case "start":
            console.log("[chat] start", event.data);
            break;
          case "agent": {
            const ev = event.data;
            switch (ev.type) {
              case "text_delta":
                patchRun(projectId, { thinking: false });
                appendDelta(ev.delta);
                break;
              case "thinking_delta":
                // 事件驱动：只要收到思考事件就显示"思考中"，即使内容为空（claude 的保活帧）
                patchRun(projectId, { thinking: false, reasoning: true });
                // 空增量不生成空的思考块，但仍算一次活动（保活帧也代表还在想）
                if (ev.delta) appendThinking(ev.delta);
                else touchProcess(projectId);
                break;
              case "tool_use": {
                // 工具行是独立的一条消息：之后的文字需要另起气泡，不能接在工具行后面
                thinkingStarted = false;
                processSeen = true;
                narrateTurn(projectId);
                const now = Date.now();
                append(projectId, {
                  role: "assistant",
                  text: "",
                  tool: createToolCall(ev.id, ev.name, ev.input),
                  createdAt: now,
                  startedAt: now,
                  updatedAt: now,
                });
                break;
              }
              case "tool_result":
                finishTool(projectId, ev.toolUseId, ev.isError ? "error" : "done", ev.content);
                break;
              case "done":
                // 完成标记：此前的文字（过程叙述）收进执行壳，此后的文字是结论
                state.doneSeen = true;
                thinkingStarted = false;
                narrateTurn(projectId);
                break;
              case "phase":
                if (ev.phase === "production") {
                  // 规划轮结束：固定规划结论，重置完成标记与过程状态，生产轮重新开始叙述判定
                  state.doneSeen = false;
                  processSeen = false;
                  thinkingStarted = false;
                  pinPlanTurn(projectId);
                  patchRun(projectId, { thinking: true, reasoning: false });
                }
                break;
              case "result":
                console.log("[chat] result", ev);
                break;
              case "status":
                break;
            }
            break;
          }
          case "error":
            state.sawError = true;
            console.error("[chat] daemon error:", event.data.message);
            patchRun(projectId, { thinking: false });
            // 运行期失败：daemon 已把这一轮记入库中，错误卡片可以重试
            appendError(projectId, event.data.message, true);
            break;
          case "end":
            patchRun(projectId, { thinking: false });
            state.replySeq = event.data.replySeq ?? undefined;
            console.log("[chat] end · artifactPaths:", event.data.artifactPaths, event.data);
            if (event.data.status === "cancelled") {
              state.cancelled = true;
              // 停止的状态由执行壳头表达（「已停止」），不再在正文末尾追加说明
              markTurnStopped(projectId);
            }
            // 本轮的产物（新增或改动的文件）：交给上层刷新原型预览
            const artifacts = event.data.artifactPaths ?? [];
            if (artifacts.length > 0) onArtifactsRef.current?.(projectId, artifacts);
            onEnd?.(event.data.status);
            break;
        }
      };

      return { handle, state };
    },
    [append, appendError, finishTool, touchProcess, narrateTurn, pinPlanTurn, markTurnStopped, patchRun],
  );

  // 激活项目时从本地数据库恢复历史消息；若有进行中的回合，接管它并回放已错过的事件（C-09）
  useEffect(() => {
    if (!activeProjectId || loadedRef.current.has(activeProjectId)) return;
    const pid = activeProjectId;
    loadedRef.current.add(pid);
    // 进行中回合的事件可能在打开请求返回前就到达：先排队，历史消息就位后再按顺序处理
    let turn: ReturnType<typeof createTurnHandler> | null = null;
    const queued: DaemonEvent[] = [];
    openChat(pid, (event) => {
      if (turn) turn.handle(event);
      else queued.push(event);
    })
      .then(({ messages, liveEvents, live }) => {
        // 若加载期间已经发送过新消息，保留内存中的状态，不用数据库结果覆盖
        setChats((prev) => (prev[pid] ? prev : { ...prev, [pid]: messages }));
        if (!live) return;
        // 回合仍在进行（例如页面重载后切回）：该项目恢复为运行中，回放已错过的事件，之后的事件实时处理
        startRun(pid);
        notifyRun(pid, true);
        const handler = createTurnHandler(pid, (status) => {
          clearRun(pid);
          notifyRun(pid, false);
          finishTurn(pid, handler.state.doneSeen, handler.state.replySeq);
          onTurnCompleteRef.current?.(pid, resolveTurnOutcome(handler.state, status));
        });
        turn = handler;
        for (const event of [...liveEvents, ...queued.splice(0)]) handler.handle(event);
      })
      .catch((err) => {
        loadedRef.current.delete(pid); // 失败后允许下次切换时重试
        console.error("[chat] 读取历史消息失败：", err);
      });
  }, [activeProjectId, createTurnHandler, finishTurn, startRun, clearRun, notifyRun]);

  /**
   * 发送已去除首尾空白的文本；生成中或没有激活项目时忽略。
   * 返回本轮是否成功完成（未出现 error 事件、请求未抛错），供上层决定是否把草稿转为已生成。
   */
  const send = useCallback(
    async (
      text: string,
      options?: {
        retry?: boolean;
        attachments?: ChatAttachment[];
        /** 随消息发送的原型评论上下文 */
        commentAttachments?: ChatCommentAttachment[];
        projectId?: string;
        /** 重试发送失败的用户消息（C-45）：复用已有用户气泡，不追加新消息 */
        reuseUserMessage?: boolean;
        /** 复用的失败发送在库里的序号；后端清除失败标记并沿用该条记录 */
        retryFailedSeq?: number | null;
        /** 用户消息的本地标识（复用或标记失败时定位） */
        localId?: string;
        /** 覆盖本次发送模式（例如设计系统生成强制走原型提示词） */
        mode?: ChatMode;
      },
    ): Promise<boolean> => {
      const retry = options?.retry === true;
      const sendMode = options?.mode ?? mode;
      const reuse = options?.reuseUserMessage === true;
      const retryFailedSeq = options?.retryFailedSeq ?? null;
      const attachments = options?.attachments ?? [];
      const commentAttachments = options?.commentAttachments ?? [];
      // 首条消息发生在项目刚创建之后：可以显式指定项目，不依赖闭包里尚未更新的 activeProjectId
      const pid = options?.projectId ?? activeProjectId;
      // 文字、附件与评论上下文至少有一样；只禁止同一个项目重复发送，其他项目仍可并行运行
      if (
        (!text && attachments.length === 0 && commentAttachments.length === 0 && !retry && !reuse) ||
        !pid ||
        runs[pid] ||
        dispatchingRef.current.has(pid)
      ) {
        return false;
      }

      const localSeq = ++localSeqRef.current;
      const localId = options?.localId ?? `local-${Date.now()}-${localSeq}`;
      dispatchingRef.current.add(pid);
      startRun(pid);
      notifyRun(pid, true);
      if (retry) {
        // 重试沿用已有的用户消息（库里已经有一条），错误卡片成为本轮的起点
        markRetryStart(pid);
      } else if (!reuse) {
        // 用户消息的发送时刻是本轮执行壳计时的起点（与 CLI 首个事件到达时刻无关）
        const sentAt = Date.now();
        append(pid, {
          role: "user",
          text,
          createdAt: sentAt,
          startedAt: sentAt,
          localId,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(commentAttachments.length > 0 ? { commentAttachments } : {}),
        });
      }

      // 在本轮提交的真实用户手势内预热 AudioContext，保证任务结束时可自动播放提示音
      prepareCompletionSound();
      const turn = createTurnHandler(pid);
      let succeeded = false;
      let outcome: TurnOutcome = "failed";
      try {
        const res = await requestChat(
          text,
          {
            projectId: pid,
            agent,
            model,
            effort,
            retry,
            retryFailedSeq,
            attachments,
            commentAttachments,
            mode: sendMode,
            instructions,
          },
          turn.handle,
        );
        console.log("[chat] agent 返回：", res);
        // 兜底：完全没有收到任何事件时，用 invoke 的最终返回值补一条回复
        if (!turn.state.sawAnyEvent && res.content) {
          append(pid, { role: "assistant", text: res.content, createdAt: Date.now() });
        }
        // 被停止的一轮不算成功，草稿项目不会因此转为已生成
        outcome = resolveTurnOutcome(turn.state, res.status);
        succeeded = outcome === "succeeded";
      } catch (err) {
        // 用户主动停止时可能以异常收尾，不计为失败提示音
        outcome = turn.state.cancelled ? "cancelled" : "failed";
        // 事件流已经在跑时，错误由 error 事件写入气泡；这里只处理命令在发事件前就失败的场景
        if (!turn.state.sawError) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[chat] 请求 daemon 失败：", err);
          if (retry) {
            // 错误卡片的重试在运行前被拒绝：保留原有卡片并允许再次查看
            appendError(pid, message, false);
            onError?.(err);
          } else {
            // 发送失败（C-45）：不伪造助手回合，把失败原因盖在用户消息上并常驻「重试」
            const seq = await recordFailedSend(pid, text, message, attachments, retryFailedSeq, commentAttachments).catch(
              (recordErr) => {
                console.error("[chat] 记录发送失败消息失败：", recordErr);
                return null;
              },
            );
            setChats((prev) => {
              const list = prev[pid];
              if (!list) return prev;
              let index = list.findIndex(
                (candidate) => candidate.role === "user" && candidate.localId === localId,
              );
              if (index < 0 && retryFailedSeq != null) {
                index = list.findIndex(
                  (candidate) => candidate.role === "user" && candidate.seq === retryFailedSeq,
                );
              }
              if (index < 0) return prev;
              const next = [...list];
              next[index] = {
                ...next[index],
                sendFailed: true,
                sendError: message,
                ...(seq != null ? { seq } : {}),
                localId,
              };
              return { ...prev, [pid]: next };
            });
          }
        }
      } finally {
        dispatchingRef.current.delete(pid);
        // 只清当前项目的运行状态：用户可能在生成期间已切到别的项目
        clearRun(pid);
        notifyRun(pid, false);
        finishTurn(pid, turn.state.doneSeen, turn.state.replySeq);
        onTurnCompleteRef.current?.(pid, outcome);
      }
      return succeeded;
    },
    [
      runs,
      activeProjectId,
      agent,
      model,
      effort,
      mode,
      instructions,
      append,
      appendError,
      markRetryStart,
      createTurnHandler,
      finishTurn,
      startRun,
      clearRun,
      notifyRun,
      onError,
    ],
  );

  /**
   * 运行中追加指令（C-13）：把队列里的一条消息写进正在运行的 CLI stdin，不中断当前回合。
   * 先乐观插入用户气泡（带 steer 标记，不另起回合），后端未送达时再回滚，由调用方回退到
   * 停止当前回合后重发。返回是否已送达。
   */
  const steer = useCallback(
    async (
      text: string,
      attachments: ChatAttachment[] = [],
      commentAttachments: ChatCommentAttachment[] = [],
    ): Promise<boolean> => {
      const pid = activeProjectId;
      if (!pid || !runs[pid]) return false;
      const now = Date.now();
      const steerId = `steer-${now}-${Math.random().toString(36).slice(2)}`;
      append(pid, {
        role: "user",
        text,
        createdAt: now,
        steer: true,
        steerId,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(commentAttachments.length > 0 ? { commentAttachments } : {}),
      });
      let delivered = false;
      try {
        delivered = await steerChat(pid, text, attachments, commentAttachments);
      } catch (err) {
        console.error("[chat] 引导对话失败：", err);
      }
      if (!delivered) {
        setChats((prev) => {
          const list = prev[pid];
          if (!list) return prev;
          const next = list.filter((message) => message.steerId !== steerId);
          if (next.length === list.length) return prev;
          return { ...prev, [pid]: next };
        });
      }
      return delivered;
    },
    [activeProjectId, runs, append],
  );

  /**
   * 重试上一轮失败的回合：只有最后一条是可重试的错误卡片时才生效。
   * 用户消息沿用库里已有的那一条，不会重复出现。
   */
  const retry = useCallback(async (): Promise<boolean> => {
    if (!activeProjectId || runs[activeProjectId]) return false;
    const list = chats[activeProjectId] ?? [];
    const last = list[list.length - 1];
    const user = [...list].reverse().find((m) => m.role === "user");
    if (!last?.error?.retryable || !user) return false;
    return await send(user.text, { retry: true });
  }, [activeProjectId, runs, chats, send]);

  /**
   * 重试发送失败的用户消息（C-45）：先清掉失败状态（保留同一条气泡与序号），
   * 再走同一发送链路；若再次在启动前失败，`send` 会把失败状态写回这条消息。
   */
  const resendFailed = useCallback(
    async (message: ChatMessage): Promise<boolean> => {
      const pid = activeProjectId;
      if (
        !pid ||
        message.role !== "user" ||
        !message.sendFailed ||
        runs[pid] ||
        dispatchingRef.current.has(pid)
      ) {
        return false;
      }
      const localId = message.localId;
      const seq = message.seq ?? null;
      setChats((prev) => {
        const list = prev[pid];
        if (!list) return prev;
        const index = list.findIndex((candidate) =>
          candidate === message ||
          (localId !== undefined && candidate.role === "user" && candidate.localId === localId) ||
          (seq !== null && candidate.role === "user" && candidate.seq === seq),
        );
        if (index < 0) return prev;
        const next = [...list];
        const cleared = { ...next[index], sendFailed: undefined, sendError: undefined };
        next[index] = cleared;
        return { ...prev, [pid]: next };
      });
      return await send(message.text, {
        attachments: message.attachments ?? [],
        commentAttachments: message.commentAttachments ?? [],
        reuseUserMessage: true,
        retryFailedSeq: seq,
        localId,
      });
    },
    [activeProjectId, runs, send],
  );

  /**
   * 保存助手回复完成行的反馈（C-19）：赞 / 踩与原因先乐观更新，再写入本地库；
   * 写入失败时回滚界面上的反馈。
   */
  const setFeedback = useCallback(
    async (message: ChatMessage, change: ChatMessageFeedbackChange | null): Promise<void> => {
      const pid = activeProjectId;
      if (!pid || message.role !== "assistant") return;
      const seq = message.seq;
      const previous = message.feedback;
      const now = Date.now();
      const nextFeedback: ChatMessageFeedback | undefined = change
        ? {
            rating: change.rating,
            ...(change.reasonCodes && change.reasonCodes.length > 0
              ? { reasonCodes: change.reasonCodes }
              : {}),
            ...(change.customReason ? { customReason: change.customReason } : {}),
            ...(change.reasonsSubmittedAt !== undefined
              ? { reasonsSubmittedAt: change.reasonsSubmittedAt }
              : {}),
            createdAt: previous?.rating === change.rating ? (previous.createdAt ?? now) : now,
            updatedAt: now,
          }
        : undefined;
      const locate = (list: ChatMessage[]): number => {
        const direct = list.indexOf(message);
        if (direct >= 0) return direct;
        if (seq !== undefined) {
          for (let i = list.length - 1; i >= 0; i -= 1) {
            const candidate = list[i];
            if (
              candidate.role === "assistant" &&
              candidate.seq === seq &&
              !candidate.tool &&
              candidate.thinking === undefined &&
              !candidate.error &&
              candidate.phase === undefined &&
              !candidate.narration &&
              candidate.text.trim()
            ) {
              return i;
            }
          }
        }
        return -1;
      };
      const apply = (feedback: ChatMessageFeedback | undefined) => {
        setChats((prev) => {
          const list = prev[pid];
          if (!list) return prev;
          const index = locate(list);
          if (index < 0) return prev;
          const next = [...list];
          const copy = { ...next[index] };
          if (feedback) copy.feedback = feedback;
          else delete copy.feedback;
          next[index] = copy;
          return { ...prev, [pid]: next };
        });
      };
      apply(nextFeedback);
      if (seq === undefined) return;
      try {
        await setMessageFeedback(pid, seq, nextFeedback ?? null);
      } catch (err) {
        console.error("[chat] 保存反馈失败：", err);
        apply(previous);
      }
    },
    [activeProjectId],
  );

  /** 停止当前项目正在运行的 agent；已生成的部分内容会保留并标注为已停止 */
  const stop = useCallback(() => {
    if (!activeProjectId) return;
    stopChat(activeProjectId).catch((err) => {
      console.error("[chat] 停止失败：", err);
      onError?.(err);
    });
  }, [activeProjectId, onError]);

  const messages = activeProjectId ? (chats[activeProjectId] ?? []) : [];
  // 当前项目的运行状态：其他项目在后台运行时，当前项目仍可正常发送与切换
  const activeRun = activeProjectId ? runs[activeProjectId] : undefined;
  const busy = !!activeRun;
  const thinking = activeRun?.thinking ?? false;
  const reasoning = activeRun?.reasoning ?? false;
  /** 正在运行的项目 id（侧栏据此显示「生成中」） */
  const runningIds = useMemo(() => new Set(Object.keys(runs)), [runs]);

  return {
    messages,
    thinking,
    reasoning,
    busy,
    runningIds,
    send,
    steer,
    stop,
    retry,
    resendFailed,
    setFeedback,
  };
}

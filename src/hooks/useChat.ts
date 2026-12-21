import { useCallback, useEffect, useRef, useState } from "react";
import { chat as requestChat, openChat, stopChat } from "../daemon/api";
import type { DaemonEvent } from "../daemon/events";
import { isTurnAnchor, settleNarration } from "../narration";
import { formatToolInput, summarizeToolInput } from "../toolSummary";
import type { AgentChannel, ChatAttachment, ChatMessage, ChatMode, Chats, ToolCall } from "../types";

interface UseChatOptions {
  /** 当前激活的项目 id，没有则为 null */
  activeProjectId: string | null;
  /** 对话渠道：claude（默认）| codebuddy */
  agent?: AgentChannel;
  /** 已解析为目录内的模型 ID（`default` 表示不指定） */
  model?: string;
  /** 已解析为目录内的推理强度（`default` 表示不指定） */
  effort?: string;
  /** 发送模式（输入区的「原型」开关）；重试时沿用当前模式 */
  mode?: ChatMode;
  /** 请求失败时的回调（由上层决定如何提示用户） */
  onError?: (error: unknown) => void;
}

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
}

/** 对话状态：按项目维度保存消息，并负责发送与流式接收（输入框内容由组件自己管理） */
export function useChat({ activeProjectId, agent = "claude", model, effort, mode = "chat", onError }: UseChatOptions) {
  const [chats, setChats] = useState<Chats>({});
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  /** 模型正在思考：收到任何思考事件（含空增量）即为真，回复结束后清除 */
  const [reasoning, setReasoning] = useState(false);
  // 已从数据库读取过历史的项目：同一次应用运行中只读一次，之后以内存状态为准
  const loadedRef = useRef<Set<string>>(new Set());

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
          message.narration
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
   * 本轮结束：没有完成标记时，把最后一个过程消息之后的文字提升为结论；
   * 并把结束时刻记在用户消息上，供没有过程消息的回复显示「用时」。
   */
  const finishTurn = useCallback((projectId: string, doneSeen: boolean) => {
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
      return { ...prev, [projectId]: next };
    });
  }, []);

  /** 出现一张错误卡片。可重试时，卡片上的「重试」会沿用本轮的用户消息 */
  const appendError = useCallback(
    (projectId: string, message: string, retryable: boolean) => {
      append(projectId, { role: "assistant", text: "", error: { message, retryable } });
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
    (projectId: string, onEnd?: () => void) => {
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
          append(projectId, { role: "assistant", text: "", thinking: delta, startedAt: now, updatedAt: now });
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
        const narration = processSeen && !state.doneSeen;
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
            last.thinking === undefined &&
            (last.narration ?? false) === narration
          ) {
            return {
              ...prev,
              [projectId]: [...list.slice(0, -1), { ...last, text: last.text + delta, updatedAt: now }],
            };
          }
          return {
            ...prev,
            [projectId]: [...list, { role: "assistant", text: delta, narration, startedAt: now, updatedAt: now }],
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
                setThinking(false);
                appendDelta(ev.delta);
                break;
              case "thinking_delta":
                // 事件驱动：只要收到思考事件就显示"思考中"，即使内容为空（claude 的保活帧）
                setThinking(false);
                setReasoning(true);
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
                  tool: {
                    id: ev.id,
                    name: ev.name,
                    summary: summarizeToolInput(ev.input),
                    input: formatToolInput(ev.input),
                    status: "running",
                  },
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
            setThinking(false);
            // 运行期失败：daemon 已把这一轮记入库中，错误卡片可以重试
            appendError(projectId, event.data.message, true);
            break;
          case "end":
            setThinking(false);
            console.log("[chat] end · artifactPaths:", event.data.artifactPaths, event.data);
            if (event.data.status === "cancelled") {
              state.cancelled = true;
              // 停止的状态由执行壳头表达（「已停止」），不再在正文末尾追加说明
              markTurnStopped(projectId);
            }
            onEnd?.();
            break;
        }
      };

      return { handle, state };
    },
    [append, appendError, finishTool, touchProcess, narrateTurn, markTurnStopped],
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
        // 回合仍在进行：界面恢复为运行中，回放已错过的事件，之后的事件实时处理
        setBusy(true);
        setThinking(true);
        const handler = createTurnHandler(pid, () => {
          setReasoning(false);
          setBusy(false);
          finishTurn(pid, handler.state.doneSeen);
        });
        turn = handler;
        for (const event of [...liveEvents, ...queued.splice(0)]) handler.handle(event);
      })
      .catch((err) => {
        loadedRef.current.delete(pid); // 失败后允许下次切换时重试
        console.error("[chat] 读取历史消息失败：", err);
      });
  }, [activeProjectId, createTurnHandler, finishTurn]);

  /**
   * 发送已去除首尾空白的文本；生成中或没有激活项目时忽略。
   * 返回本轮是否成功完成（未出现 error 事件、请求未抛错），供上层决定是否把草稿转为已生成。
   */
  const send = useCallback(
    async (
      text: string,
      options?: { retry?: boolean; attachments?: ChatAttachment[]; projectId?: string },
    ): Promise<boolean> => {
      const retry = options?.retry === true;
      const attachments = options?.attachments ?? [];
      // 首条消息发生在项目刚创建之后：可以显式指定项目，不依赖闭包里尚未更新的 activeProjectId
      const pid = options?.projectId ?? activeProjectId;
      // 文字与附件至少有一样；重试时文字沿用库里的记录（可能为空，只有附件）
      if ((!text && attachments.length === 0 && !retry) || busy || !pid) return false;

      setBusy(true);
      if (retry) {
        // 重试沿用已有的用户消息（库里已经有一条），错误卡片成为本轮的起点
        markRetryStart(pid);
      } else {
        // 用户消息的发送时刻是本轮执行壳计时的起点（与 CLI 首个事件到达时刻无关）
        append(pid, {
          role: "user",
          text,
          startedAt: Date.now(),
          ...(attachments.length > 0 ? { attachments } : {}),
        });
      }
      setThinking(true);

      const turn = createTurnHandler(pid);
      let succeeded = false;
      try {
        const res = await requestChat(
          text,
          { projectId: pid, agent, model, effort, retry, attachments, mode },
          turn.handle,
        );
        console.log("[chat] agent 返回：", res);
        // 兜底：完全没有收到任何事件时，用 invoke 的最终返回值补一条回复
        if (!turn.state.sawAnyEvent && res.content) {
          append(pid, { role: "assistant", text: res.content });
        }
        // 被停止的一轮不算成功，草稿项目不会因此转为已生成
        succeeded = !turn.state.sawError && !turn.state.cancelled && res.status !== "cancelled";
      } catch (err) {
        // 事件流已经在跑时，错误由 error 事件写入气泡；这里只处理命令在发事件前就失败的场景
        if (!turn.state.sawError) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[chat] 请求 daemon 失败：", err);
          // 命令在运行前就被拒绝（例如参数或重试条件不满足），没有记录可以重试
          appendError(pid, message, false);
          onError?.(err);
        }
      } finally {
        setThinking(false);
        setReasoning(false);
        setBusy(false);
        finishTurn(pid, turn.state.doneSeen);
      }
      return succeeded;
    },
    [
      busy,
      activeProjectId,
      agent,
      model,
      effort,
      mode,
      append,
      appendError,
      markRetryStart,
      createTurnHandler,
      finishTurn,
      onError,
    ],
  );

  /**
   * 重试上一轮失败的回合：只有最后一条是可重试的错误卡片时才生效。
   * 用户消息沿用库里已有的那一条，不会重复出现。
   */
  const retry = useCallback(async (): Promise<boolean> => {
    if (!activeProjectId || busy) return false;
    const list = chats[activeProjectId] ?? [];
    const last = list[list.length - 1];
    const user = [...list].reverse().find((m) => m.role === "user");
    if (!last?.error?.retryable || !user) return false;
    return await send(user.text, { retry: true });
  }, [activeProjectId, busy, chats, send]);

  /** 停止当前项目正在运行的 agent；已生成的部分内容会保留并标注为已停止 */
  const stop = useCallback(() => {
    if (!activeProjectId) return;
    stopChat(activeProjectId).catch((err) => {
      console.error("[chat] 停止失败：", err);
      onError?.(err);
    });
  }, [activeProjectId, onError]);

  const messages = activeProjectId ? (chats[activeProjectId] ?? []) : [];

  return { messages, thinking, reasoning, busy, send, stop, retry };
}

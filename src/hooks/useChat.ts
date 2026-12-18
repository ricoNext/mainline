import { useCallback, useEffect, useRef, useState } from "react";
import { chat as requestChat, listMessages, stopChat } from "../daemon/api";
import type { DaemonEvent } from "../daemon/events";
import { settleNarration } from "../narration";
import { formatToolInput, summarizeToolInput } from "../toolSummary";
import type { AgentChannel, ChatMessage, Chats, ToolCall } from "../types";

interface UseChatOptions {
  /** 当前激活的项目 id，没有则为 null */
  activeProjectId: string | null;
  /** 对话渠道：claude（默认）| codebuddy */
  agent?: AgentChannel;
  /** 已解析为目录内的模型 ID（`default` 表示不指定） */
  model?: string;
  /** 已解析为目录内的推理强度（`default` 表示不指定） */
  effort?: string;
  /** 请求失败时的回调（由上层决定如何提示用户） */
  onError?: (error: unknown) => void;
}

/** 对话状态：按项目维度保存消息，并负责发送与流式接收（输入框内容由组件自己管理） */
export function useChat({ activeProjectId, agent = "claude", model, effort, onError }: UseChatOptions) {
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
      while (start >= 0 && list[start].role !== "user") start -= 1;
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
      while (start >= 0 && list[start].role !== "user") start -= 1;
      if (start < 0) return prev;
      const turn = list.slice(start + 1);
      const settled = doneSeen ? turn : settleNarration(turn);
      const next = [...list.slice(0, start), { ...list[start], updatedAt: Date.now() }, ...settled];
      return { ...prev, [projectId]: next };
    });
  }, []);

  // 激活项目时从本地数据库恢复历史消息
  useEffect(() => {
    if (!activeProjectId || loadedRef.current.has(activeProjectId)) return;
    const pid = activeProjectId;
    loadedRef.current.add(pid);
    listMessages(pid)
      .then((messages) => {
        // 若加载期间已经发送过新消息，保留内存中的状态，不用数据库结果覆盖
        setChats((prev) => (prev[pid] ? prev : { ...prev, [pid]: messages }));
      })
      .catch((err) => {
        loadedRef.current.delete(pid); // 失败后允许下次切换时重试
        console.error("[chat] 读取历史消息失败：", err);
      });
  }, [activeProjectId]);

  /**
   * 发送已去除首尾空白的文本；生成中或没有激活项目时忽略。
   * 返回本轮是否成功完成（未出现 error 事件、请求未抛错），供上层决定是否把草稿转为已生成。
   */
  const send = useCallback(
    async (text: string): Promise<boolean> => {
      if (!text || busy || !activeProjectId) return false;
      const pid = activeProjectId;

      setBusy(true);
      // 用户消息的发送时刻是本轮执行壳计时的起点（与 CLI 首个事件到达时刻无关）
      append(pid, { role: "user", text, startedAt: Date.now() });
      setThinking(true);

      let sawAnyEvent = false;
      let sawError = false;
      let cancelled = false;
      // 完成标记是否已出现：之前的文字是过程叙述，之后的是结论
      let doneSeen = false;
      // 本轮是否已出现过程消息（工具或思考）：之后、完成标记之前的文字都是过程叙述
      let processSeen = false;

      // 思考块与工具行一样是独立消息：之后的文字需要另起气泡，连续的思考片段追加到同一块
      let thinkingStarted = false;

      const appendThinking = (delta: string) => {
        const now = Date.now();
        if (!thinkingStarted) {
          thinkingStarted = true;
          processSeen = true;
          narrateTurn(pid);
          append(pid, { role: "assistant", text: "", thinking: delta, startedAt: now, updatedAt: now });
          return;
        }
        setChats((prev) => {
          const list = prev[pid] ?? [];
          const last = list[list.length - 1];
          if (!last || last.thinking === undefined) return prev;
          return {
            ...prev,
            [pid]: [...list.slice(0, -1), { ...last, thinking: last.thinking + delta, updatedAt: now }],
          };
        });
      };

      const appendDelta = (delta: string) => {
        thinkingStarted = false;
        // 出现过过程消息、且还没有完成标记：这段文字是过程叙述（进执行壳）；否则是结论气泡
        const narration = processSeen && !doneSeen;
        const now = Date.now();
        setChats((prev) => {
          const list = prev[pid] ?? [];
          const last = list[list.length - 1];
          if (
            last &&
            last.role === "assistant" &&
            !last.tool &&
            last.thinking === undefined &&
            (last.narration ?? false) === narration
          ) {
            return {
              ...prev,
              [pid]: [...list.slice(0, -1), { ...last, text: last.text + delta, updatedAt: now }],
            };
          }
          return {
            ...prev,
            [pid]: [...list, { role: "assistant", text: delta, narration, startedAt: now, updatedAt: now }],
          };
        });
      };

      const appendNote = (message: string) => {
        setChats((prev) => {
          const list = prev[pid] ?? [];
          const last = list[list.length - 1];
          if (last && last.role === "assistant" && !last.tool && last.thinking === undefined && !last.narration) {
            return {
              ...prev,
              [pid]: [...list.slice(0, -1), { ...last, text: `${last.text}\n\n${message}` }],
            };
          }
          return { ...prev, [pid]: [...list, { role: "assistant", text: message }] };
        });
      };

      const handleEvent = (event: DaemonEvent) => {
        sawAnyEvent = true;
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
                else touchProcess(pid);
                break;
              case "tool_use": {
                // 工具行是独立的一条消息：之后的文字需要另起气泡，不能接在工具行后面
                thinkingStarted = false;
                processSeen = true;
                narrateTurn(pid);
                const now = Date.now();
                append(pid, {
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
                finishTool(pid, ev.toolUseId, ev.isError ? "error" : "done", ev.content);
                break;
              case "done":
                // 完成标记：此前的文字（过程叙述）收进执行壳，此后的文字是结论
                doneSeen = true;
                thinkingStarted = false;
                narrateTurn(pid);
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
            sawError = true;
            console.error("[chat] daemon error:", event.data.message);
            setThinking(false);
            appendNote(`请求 daemon 失败：${event.data.message}`);
            break;
          case "end":
            setThinking(false);
            console.log("[chat] end · artifactPaths:", event.data.artifactPaths, event.data);
            if (event.data.status === "cancelled") {
              cancelled = true;
              appendNote("（已停止生成）");
            }
            break;
        }
      };

      let succeeded = false;
      try {
        const res = await requestChat(text, { projectId: pid, agent, model, effort }, handleEvent);
        console.log("[chat] agent 返回：", res);
        // 兜底：完全没有收到任何事件时，用 invoke 的最终返回值补一条回复
        if (!sawAnyEvent && res.content) {
          append(pid, { role: "assistant", text: res.content });
        }
        // 被停止的一轮不算成功，草稿项目不会因此转为已生成
        succeeded = !sawError && !cancelled && res.status !== "cancelled";
      } catch (err) {
        // 事件流已经在跑时，错误由 error 事件写入气泡；这里只处理命令在发事件前就失败的场景
        if (!sawError) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[chat] 请求 daemon 失败：", err);
          appendNote(`请求 daemon 失败：${message}`);
          onError?.(err);
        }
      } finally {
        setThinking(false);
        setReasoning(false);
        setBusy(false);
        finishTurn(pid, doneSeen);
      }
      return succeeded;
    },
    [busy, activeProjectId, agent, model, effort, append, finishTool, touchProcess, narrateTurn, finishTurn, onError],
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

  return { messages, thinking, reasoning, busy, send, stop };
}

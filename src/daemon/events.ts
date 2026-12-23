import type { AgentChannel } from "../types";

/** daemon 归一化后的 agent 事件（Rust `AgentEvent` 的镜像） */
export type DaemonAgentEvent =
  | { type: "status"; label: string }
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; isError: boolean; content: string }
  /** 完成标记出现：此前的文字是过程叙述，此后的文字是结论 */
  | { type: "done" }
  /** 原型两轮机制：规划轮结束，自动进入生产轮 */
  | { type: "phase"; phase: "production" }
  | { type: "result"; subtype: string; isError: boolean; durationMs?: number | null };

/** 一轮对话的事件信封（Rust `DaemonEvent` 的镜像）：start → agent* → (error) → end */
export type DaemonEvent =
  | { event: "start"; data: { runId: string; agent: AgentChannel; cwd: string } }
  | { event: "agent"; data: DaemonAgentEvent }
  | { event: "error"; data: { message: string } }
  | {
      event: "end";
      data: {
        status: "succeeded" | "failed" | "cancelled";
        code: number | null;
        artifactPaths: string[];
        /** 本轮助手回复在对话里的序号（成功写入时给出，保存反馈用） */
        replySeq?: number | null;
      };
    };

import { Icon } from "../../../icons";
import { ThinkingOrb } from "../canvas/ThinkingOrb";

export type StatusMarkStatus = "running" | "ok" | "fail" | "pending" | "stopped";

const DEFAULT_LABEL: Record<StatusMarkStatus, string> = {
  running: "运行中",
  ok: "完成",
  fail: "失败",
  pending: "未开始",
  stopped: "已停止",
};

/**
 * 单条记录的状态记号：转球 / 绿勾 / 红叉 / 虚线待开始 / 中性灰实线未跑完。
 * 只标这一条成没成，整轮状态由执行壳头表达。
 */
export function StatusMark({
  status,
  label,
  size = 15,
  className = "",
}: {
  status: StatusMarkStatus;
  label?: string;
  size?: number;
  className?: string;
}) {
  const aria = label ?? DEFAULT_LABEL[status];
  if (status === "running") {
    return (
      <span
        role="img"
        aria-label={aria}
        className={`inline-flex flex-none items-center justify-center ${className}`}
        style={{ width: size, height: size }}
      >
        <ThinkingOrb size={size} />
      </span>
    );
  }
  if (status === "ok") {
    return (
      <span
        role="img"
        aria-label={aria}
        className={`inline-flex flex-none items-center justify-center rounded-full bg-success text-white ${className}`}
        style={{ width: size, height: size }}
      >
        <Icon name="check" size={Math.round(size * 0.66)} strokeWidth={2.6} />
      </span>
    );
  }
  if (status === "fail") {
    return (
      <span
        role="img"
        aria-label={aria}
        className={`inline-flex flex-none items-center justify-center rounded-full bg-danger text-white ${className}`}
        style={{ width: size, height: size }}
      >
        <Icon name="x" size={Math.round(size * 0.62)} strokeWidth={2.6} />
      </span>
    );
  }
  if (status === "stopped") {
    return (
      <span
        role="img"
        aria-label={aria}
        className={`inline-block flex-none rounded-full border-[1.5px] border-meta ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={aria}
      className={`inline-block flex-none rounded-full border border-dashed border-meta ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

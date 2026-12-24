import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../../../icons";
import {
  clearRuntimeLogs,
  listRuntimeLogs,
  type RuntimeLogEntry,
  type RuntimeLogLevel,
} from "../../../runtimeLogs";
import { SettingsCard } from "./SettingsCard";

/** 自动刷新的间隔：覆盖一次对话运行中持续产生的后端 / Agent 日志 */
const POLL_MS = 2000;

type LevelFilter = "all" | RuntimeLogLevel;

const FILTERS: { key: LevelFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "error", label: "错误" },
  { key: "warn", label: "警告" },
];

const SOURCE_LABELS: Record<string, string> = {
  frontend: "前端",
  backend: "后端",
  agent: "Agent",
  panic: "崩溃",
};

const LEVEL_LABELS: Record<RuntimeLogLevel, string> = {
  error: "错误",
  warn: "警告",
  info: "信息",
};

const actionBtnCls =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-white px-3 text-sm font-medium text-fg transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm disabled:cursor-not-allowed disabled:opacity-50";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatFullTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes(),
  )}:${pad2(d.getSeconds())}`;
}

/** 今天只显示时分秒，其他日期补上日期；跨年再补年份 */
function formatShortTime(ts: number, now: number): string {
  const d = new Date(ts);
  const today = new Date(now);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  if (d.toDateString() === today.toDateString()) return time;
  const date = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  if (d.getFullYear() === today.getFullYear()) return `${date} ${time}`;
  return `${d.getFullYear()}-${date} ${time}`;
}

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

function levelText(level: RuntimeLogLevel): string {
  return LEVEL_LABELS[level] ?? level;
}

function serialize(entries: RuntimeLogEntry[]): string {
  return entries
    .map(
      (entry) =>
        `[${formatFullTime(entry.timestamp)}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`,
    )
    .join("\n");
}

export function LogsSection({ active }: { active: boolean }) {
  const [entries, setEntries] = useState<RuntimeLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<LevelFilter>("all");
  const [confirmClear, setConfirmClear] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    const list = await listRuntimeLogs();
    setEntries(list);
    setLoading(false);
    setNow(Date.now());
  }, []);

  // 打开设置且停留在本分区时读取，并定时刷新；关闭弹窗后停止轮询
  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  useEffect(() => {
    if (!active) setConfirmClear(false);
  }, [active]);

  const counts = useMemo(() => {
    const base: Record<RuntimeLogLevel, number> = { error: 0, warn: 0, info: 0 };
    for (const entry of entries) {
      if (entry.level in base) base[entry.level] += 1;
    }
    return base;
  }, [entries]);

  // 最新日志在最上面
  const visible = useMemo(() => {
    const filtered = filter === "all" ? entries : entries.filter((entry) => entry.level === filter);
    return [...filtered].reverse();
  }, [entries, filter]);

  const handleCopy = async () => {
    if (visible.length === 0) return;
    try {
      await navigator.clipboard.writeText(serialize(visible));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    window.setTimeout(() => setCopyState("idle"), 1600);
  };

  const handleClear = async () => {
    await clearRuntimeLogs();
    setEntries([]);
    setConfirmClear(false);
    setCopyState("idle");
  };

  return (
    <SettingsCard
      title="运行日志"
      hint="收集应用运行时的报错与警告：前端异常、后端失败、Agent stderr 与崩溃信息。最多保留最近 500 条，并写入本地日志文件，重启后仍可查看。"
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="按级别筛选" className="flex items-center gap-1 rounded-lg bg-surface-warm p-1">
          {FILTERS.map((item) => {
            const activeFilter = filter === item.key;
            const count = item.key === "all" ? entries.length : counts[item.key];
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={activeFilter}
                onClick={() => setFilter(item.key)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md border-0 px-2.5 text-sm font-medium transition-[background-color,color] duration-[180ms] ease-out ${
                  activeFilter ? "bg-white text-fg shadow-raised" : "bg-transparent text-muted hover:text-fg"
                }`}
              >
                {item.label}
                <span className="text-xs tabular-nums text-meta">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => void refresh()} className={actionBtnCls} title="刷新日志">
            <Icon name="refresh" size={13} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={visible.length === 0}
            className={actionBtnCls}
            title="复制当前筛选出的日志"
          >
            <Icon name={copyState === "copied" ? "check" : "copy"} size={13} />
            {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
          </button>
          {confirmClear ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="text-sm text-muted">确认清空？</span>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className={actionBtnCls}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleClear()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-danger bg-danger px-3 text-sm font-semibold text-white transition-opacity duration-[180ms] ease-out hover:opacity-90"
              >
                确认清空
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              disabled={entries.length === 0}
              className={actionBtnCls}
              title="清空全部运行日志"
            >
              <Icon name="trash" size={13} />
              清空
            </button>
          )}
        </div>
      </div>

      <div
        data-testid="runtime-logs-list"
        className="max-h-[400px] overflow-y-auto rounded-lg border border-border-soft bg-surface-canvas"
      >
        {loading && entries.length === 0 ? (
          <p className="m-0 px-3 py-8 text-center text-sm text-muted">正在读取日志…</p>
        ) : visible.length === 0 ? (
          <p className="m-0 px-3 py-8 text-center text-sm text-muted">
            {entries.length === 0 ? "暂无运行日志，应用出现报错或警告时会记录在这里。" : "当前筛选条件下没有日志。"}
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {visible.map((entry) => {
              const isError = entry.level === "error";
              return (
                <li
                  key={entry.id}
                  className="flex gap-3 border-b border-border-soft px-3 py-2 last:border-b-0"
                >
                  <time
                    className="mt-0.5 flex-none font-mono text-xs tabular-nums text-muted"
                    dateTime={new Date(entry.timestamp).toISOString()}
                    title={formatFullTime(entry.timestamp)}
                  >
                    {formatShortTime(entry.timestamp, now)}
                  </time>
                  <span
                    className={`mt-0.5 inline-flex h-[18px] flex-none items-center rounded px-1.5 text-xs font-semibold ${
                      isError
                        ? "bg-danger-bg text-danger"
                        : entry.level === "warn"
                          ? "bg-[#fff7db] text-[#a16207]"
                          : "bg-surface-warm text-muted"
                    }`}
                  >
                    {levelText(entry.level)}
                  </span>
                  <span className="mt-0.5 w-[44px] flex-none truncate text-xs text-muted" title={entry.source}>
                    {sourceLabel(entry.source)}
                  </span>
                  <p className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-5 text-fg2">
                    {entry.message}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}

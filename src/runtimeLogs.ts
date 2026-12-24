import { invoke, isTauri } from "@tauri-apps/api/core";

/** 运行日志级别（与 Rust `RuntimeLogEntry.level` 一致） */
export type RuntimeLogLevel = "error" | "warn" | "info";

/** 一条运行日志（Rust `RuntimeLogEntry` 的镜像） */
export interface RuntimeLogEntry {
  id: number;
  /** 记录时刻（Unix 毫秒） */
  timestamp: number;
  level: RuntimeLogLevel;
  /** backend / frontend / agent / panic */
  source: string;
  message: string;
}

/** 浏览器预览（没有 Tauri 后端）时在内存里保留的最大条数 */
const MAX_LOCAL_ENTRIES = 500;
/** 单条消息最大字符数，与后端一致 */
const MAX_MESSAGE_CHARS = 8000;

const localEntries: RuntimeLogEntry[] = [];
let localNextId = 1;
let installed = false;
/** 上报过程中避免再次触发 console 拦截 */
let reporting = false;

const rawConsole = {
  error: console.error.bind(console),
  warn: console.warn.bind(console),
};

function truncate(text: string): string {
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
}

function describeArg(arg: unknown): string {
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (typeof arg === "string") return arg;
  if (arg === null) return "null";
  if (arg === undefined) return "undefined";
  if (typeof arg === "object") {
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  }
  return String(arg);
}

function formatArgs(args: unknown[]): string {
  return truncate(args.map(describeArg).join(" "));
}

function pushLocal(level: RuntimeLogLevel, source: string, message: string): void {
  localEntries.push({
    id: localNextId++,
    timestamp: Date.now(),
    level,
    source,
    message: truncate(message),
  });
  if (localEntries.length > MAX_LOCAL_ENTRIES) {
    localEntries.splice(0, localEntries.length - MAX_LOCAL_ENTRIES);
  }
}

/** 上报一条前端日志：桌面端写入后端日志存储，浏览器预览仅保留在内存 */
async function report(level: RuntimeLogLevel, message: string): Promise<void> {
  const text = truncate(message);
  if (!isTauri()) {
    pushLocal(level, "frontend", text);
    return;
  }
  try {
    await invoke("log_frontend", { level, message: text });
  } catch {
    // 后端不可用时静默降级，绝不调用 console 以免触发递归上报
    pushLocal(level, "frontend", text);
  }
}

function safeReport(level: RuntimeLogLevel, args: unknown[]): void {
  if (reporting) return;
  reporting = true;
  try {
    void report(level, formatArgs(args));
  } catch {
    // 格式化失败时忽略
  } finally {
    reporting = false;
  }
}

/**
 * 安装全局日志捕获：拦截 console.error / console.warn，并监听未捕获异常与 Promise 拒绝。
 * 应在渲染 React 之前调用一次。
 */
export function installRuntimeLogCapture(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  console.error = (...args: unknown[]) => {
    rawConsole.error(...args);
    safeReport("error", args);
  };
  console.warn = (...args: unknown[]) => {
    rawConsole.warn(...args);
    safeReport("warn", args);
  };

  window.addEventListener("error", (event) => {
    const error = event.error;
    const detail =
      error instanceof Error ? error.stack || `${error.name}: ${error.message}` : event.message || "未知脚本错误";
    const where = event.filename ? `（${event.filename}:${event.lineno}:${event.colno}）` : "";
    safeReport("error", [`${detail}${where}`]);
  });

  window.addEventListener("unhandledrejection", (event) => {
    safeReport("error", [`未处理的 Promise 拒绝：${describeArg(event.reason)}`]);
  });
}

/** 读取运行日志（从旧到新） */
export async function listRuntimeLogs(): Promise<RuntimeLogEntry[]> {
  if (!isTauri()) return [...localEntries];
  try {
    return await invoke<RuntimeLogEntry[]>("list_runtime_logs");
  } catch {
    return [...localEntries];
  }
}

/** 清空运行日志 */
export async function clearRuntimeLogs(): Promise<void> {
  localEntries.length = 0;
  if (!isTauri()) return;
  try {
    await invoke("clear_runtime_logs");
  } catch {
    // 后端不可用时只清空本地降级缓冲
  }
}

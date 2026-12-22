import { useEffect, useState } from "react";

/** Mainline 的 GitHub 仓库与 star 数接口 */
export const GITHUB_REPO_URL = "https://github.com/ricoNext/mainline";
const API = "https://api.github.com/repos/ricoNext/mainline";

const LS_KEY = "mainline.github-stars";
/** 应用打开期间定时刷新 star 数的间隔 */
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;

/** 本地缓存只用于首屏先展示上次结果，不阻止打开时的首次请求 */
type CachedStars = { count: number };

let memoryCache: CachedStars | null = null;

function readPersistedCache(): CachedStars | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedStars>;
    if (typeof parsed.count !== "number") return null;
    return { count: parsed.count };
  } catch {
    return null;
  }
}

function writePersistedCache(value: CachedStars): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify(value));
  } catch {
    // 存储不可用时只保留内存缓存
  }
}

export function formatStars(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count < 1000) return String(count);
  return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}K`;
}

/**
 * 读取 GitHub star 数：组件挂载（每次打开）时立即请求一次，
 * 应用保持打开期间每 10 分钟刷新一次；失败保留上次结果或返回 null。
 */
export function useGithubStars(): number | null {
  const [count, setCount] = useState<number | null>(() => {
    if (memoryCache) return memoryCache.count;
    const persisted = readPersistedCache();
    if (persisted) memoryCache = persisted;
    return persisted ? persisted.count : null;
  });

  useEffect(() => {
    const ctrl = new AbortController();
    let disposed = false;

    const load = async () => {
      try {
        const res = await fetch(API, {
          signal: ctrl.signal,
          headers: { Accept: "application/vnd.github+json" },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { stargazers_count?: unknown };
        if (typeof data.stargazers_count !== "number") return;
        const next: CachedStars = { count: data.stargazers_count };
        memoryCache = next;
        writePersistedCache(next);
        if (!disposed) setCount(next.count);
      } catch (error) {
        if (ctrl.signal.aborted || (error instanceof Error && error.name === "AbortError")) return;
        // 网络失败或被限流时保留上次结果，等待下一次刷新
      }
    };

    void load();
    const timer = window.setInterval(() => void load(), REFRESH_INTERVAL_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      ctrl.abort();
    };
  }, []);

  return count;
}

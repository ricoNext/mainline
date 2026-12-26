import { useCallback, useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  authLogout,
  authPollLogin,
  authStartLogin,
  authStatus,
  supportsCloudAuth,
  type CloudUser,
  type DeviceLoginStart,
  type DeviceLoginPoll,
} from "../auth";

export type CloudAuthPhase =
  | { kind: "loading" }
  | { kind: "unavailable"; message: string }
  | { kind: "starting" }
  | { kind: "signed_out"; error?: string }
  | {
      kind: "signing_in";
      login: DeviceLoginStart;
      /** 设备码过期时刻（毫秒） */
      expiresAt: number;
      intervalMs: number;
      /** 轮询过程中的状态文案（如等待授权 / 网络重试） */
      hint: string;
    }
  | {
      kind: "authenticated";
      user: CloudUser;
      expiresAt: string;
      offline: boolean;
      warning?: string;
    };

export interface CloudAuthControl {
  phase: CloudAuthPhase;
  serverUrl: string;
  /** 打开当前登录的浏览器确认页（未处于登录中时无效） */
  openLoginPage: () => void;
  signIn: () => Promise<void>;
  cancelSignIn: () => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const DEFAULT_WAIT_HINT = "等待浏览器完成授权…";
const POLL_TIMEOUT_GRACE_MS = 30_000;

function describeError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "操作失败，请稍后重试";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/**
 * 云端账号登录状态（RFC 8628 设备授权）。
 * 实际 HTTP 请求与 token 持久化由 Rust 命令完成；这里只负责状态机与轮询节奏。
 */
export function useAuth(): CloudAuthControl {
  const [phase, setPhase] = useState<CloudAuthPhase>(() =>
    supportsCloudAuth()
      ? { kind: "loading" }
      : { kind: "unavailable", message: "浏览器预览不支持云账号登录，请在桌面端使用。" },
  );
  const [serverUrl, setServerUrl] = useState("");
  const mountedRef = useRef(true);
  // 登录代次：取消 / 重新登录 / 退出后，旧请求与旧轮询的结果一律丢弃
  const generationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!supportsCloudAuth()) return;
    const generation = generationRef.current;
    try {
      const status = await authStatus();
      if (!mountedRef.current || generation !== generationRef.current) return;
      setServerUrl(status.serverUrl);
      if (status.authenticated && status.user) {
        setPhase({
          kind: "authenticated",
          user: status.user,
          expiresAt: status.expiresAt ?? "",
          offline: status.offline,
          ...(status.error ? { warning: status.error } : {}),
        });
      } else {
        setPhase({
          kind: "signed_out",
          ...(status.error ? { error: status.error } : {}),
        });
      }
    } catch (error) {
      if (!mountedRef.current || generation !== generationRef.current) return;
      setPhase({ kind: "signed_out", error: describeError(error) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signIn = useCallback(async () => {
    if (!supportsCloudAuth()) return;
    const generation = ++generationRef.current;
    setPhase({ kind: "starting" });
    try {
      const login = await authStartLogin();
      if (!mountedRef.current || generation !== generationRef.current) return;
      setServerUrl(login.serverUrl);
      setPhase({
        kind: "signing_in",
        login,
        expiresAt: Date.now() + login.expiresIn * 1000,
        intervalMs: Math.max(login.interval, 1) * 1000,
        hint: DEFAULT_WAIT_HINT,
      });
      // 浏览器没打开也不阻塞：界面始终保留手动打开的链接。
      void openUrl(login.verificationUriComplete).catch((error) => {
        console.warn("[auth] 自动打开登录页面失败：", error);
      });
    } catch (error) {
      if (!mountedRef.current || generation !== generationRef.current) return;
      setPhase({ kind: "signed_out", error: describeError(error) });
    }
  }, []);

  const cancelSignIn = useCallback(() => {
    generationRef.current += 1;
    setPhase({ kind: "signed_out" });
  }, []);

  const signOut = useCallback(async () => {
    if (!supportsCloudAuth()) return;
    generationRef.current += 1;
    try {
      await authLogout();
      if (!mountedRef.current) return;
      setPhase({ kind: "signed_out" });
    } catch (error) {
      if (!mountedRef.current) return;
      setPhase({ kind: "signed_out", error: describeError(error) });
    }
  }, []);

  const activeDeviceCode = phase.kind === "signing_in" ? phase.login.deviceCode : null;
  const activeVerificationUrl = phase.kind === "signing_in" ? phase.login.verificationUriComplete : null;
  const activeExpiresAt = phase.kind === "signing_in" ? phase.expiresAt : 0;
  const activeIntervalMs = phase.kind === "signing_in" ? phase.intervalMs : 0;

  // 登录中：按服务端给出的 interval 轮询，直到成功 / 拒绝 / 过期 / 取消
  useEffect(() => {
    if (!activeDeviceCode) return;
    const generation = generationRef.current;
    let cancelled = false;
    let intervalMs = activeIntervalMs;
    let consecutiveErrors = 0;

    const updateHint = (hint: string) => {
      if (cancelled || generation !== generationRef.current) return;
      setPhase((prev) =>
        prev.kind === "signing_in" && prev.login.deviceCode === activeDeviceCode
          ? { ...prev, hint }
          : prev,
      );
    };
    const finish = (next: CloudAuthPhase) => {
      if (cancelled || generation !== generationRef.current) return;
      setPhase(next);
    };

    void (async () => {
      await sleep(intervalMs);
      while (!cancelled) {
        if (generation !== generationRef.current) return;
        if (Date.now() >= activeExpiresAt + POLL_TIMEOUT_GRACE_MS) {
          finish({ kind: "signed_out", error: "登录码已过期，请重新登录。" });
          return;
        }
        let result: DeviceLoginPoll;
        try {
          result = await authPollLogin(activeDeviceCode);
        } catch (error) {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 3) {
            finish({ kind: "signed_out", error: describeError(error) });
            return;
          }
          updateHint("网络异常，正在重试…");
          await sleep(intervalMs);
          continue;
        }
        if (cancelled || generation !== generationRef.current) return;
        switch (result.status) {
          case "approved":
            finish({
              kind: "authenticated",
              user: result.user,
              expiresAt: result.expiresAt,
              offline: false,
            });
            return;
          case "denied":
            finish({ kind: "signed_out", error: "已拒绝本次登录。" });
            return;
          case "expired":
            finish({ kind: "signed_out", error: "登录码已过期，请重新登录。" });
            return;
          case "invalid":
            finish({ kind: "signed_out", error: "登录会话已失效，请重新登录。" });
            return;
          case "slow_down":
            intervalMs = Math.max(result.interval, 1) * 1000;
            consecutiveErrors = 0;
            updateHint(DEFAULT_WAIT_HINT);
            break;
          case "pending":
            consecutiveErrors = 0;
            updateHint(DEFAULT_WAIT_HINT);
            break;
          case "error":
            consecutiveErrors += 1;
            if (consecutiveErrors >= 3) {
              finish({ kind: "signed_out", error: result.message });
              return;
            }
            updateHint("登录服务暂时不可用，正在重试…");
            break;
        }
        await sleep(intervalMs);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeDeviceCode, activeExpiresAt, activeIntervalMs]);

  const openLoginPage = useCallback(() => {
    if (activeVerificationUrl) {
      void openUrl(activeVerificationUrl).catch((error) => {
        console.warn("[auth] 打开登录页面失败：", error);
      });
    }
  }, [activeVerificationUrl]);

  return { phase, serverUrl, openLoginPage, signIn, cancelSignIn, signOut, refresh };
}

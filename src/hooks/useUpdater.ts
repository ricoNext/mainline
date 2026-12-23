import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check as checkForUpdate, type Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useRef, useState } from "react";

export type UpdateInfo = {
  version: string;
  currentVersion: string;
  body: string;
};

export type UpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available" }
  | { kind: "downloading"; received: number; total: number | null }
  | { kind: "installing" }
  | { kind: "restarting" };

export type ManualCheckStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "uptodate" }
  | { kind: "error"; message: string };

/** 静默检查的最小间隔：窗口聚焦等触发会反复调用静默检查，避免频繁请求 */
const SILENT_CHECK_MIN_INTERVAL_MS = 10 * 60 * 1000;

/**
 * 应用内更新：启动后及运行期间静默检查 + 设置页手动检查。
 * 发现新版本时弹窗展示更新说明，用户确认后才下载安装，安装完成后重启。
 * 更新源与签名公钥配置在 src-tauri/tauri.conf.json 的 plugins.updater。
 */
export function useUpdater() {
  const [phase, setPhase] = useState<UpdatePhase>({ kind: "idle" });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [manualStatus, setManualStatus] = useState<ManualCheckStatus>({ kind: "idle" });
  const [currentVersion, setCurrentVersion] = useState("");
  const updateRef = useRef<Update | null>(null);
  const lastSilentCheckRef = useRef(0);
  /** 已经弹窗提示过的版本号：同一版本用户关闭后不再重复打扰 */
  const promptedVersionRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isTauri()) {
      setCurrentVersion("开发预览");
      return;
    }
    void getVersion()
      .then(setCurrentVersion)
      .catch(() => undefined);
  }, []);

  const check = useCallback(async (mode: "silent" | "manual") => {
    if (!isTauri()) {
      if (mode === "manual") {
        setManualStatus({ kind: "error", message: "浏览器预览不支持检查更新，请在桌面端使用。" });
      }
      return;
    }
    if (mode === "silent") {
      const now = Date.now();
      if (now - lastSilentCheckRef.current < SILENT_CHECK_MIN_INTERVAL_MS) return;
      lastSilentCheckRef.current = now;
    }
    if (mode === "manual") {
      setManualStatus({ kind: "checking" });
    }
    try {
      const update = await checkForUpdate();
      if (update?.available) {
        const alreadyPrompted = promptedVersionRef.current === update.version;
        promptedVersionRef.current = update.version;
        // 静默检查对同一版本只弹一次；手动检查始终打开弹窗
        if (mode === "silent" && alreadyPrompted) return;
        updateRef.current = update;
        setUpdateInfo({
          version: update.version,
          currentVersion: update.currentVersion,
          body: update.body ?? "",
        });
        setDialogError(null);
        setPhase({ kind: "available" });
        setDialogOpen(true);
        setManualStatus({ kind: "idle" });
      } else if (mode === "manual") {
        setManualStatus({ kind: "uptodate" });
      }
    } catch (error) {
      if (mode === "manual") {
        setManualStatus({ kind: "error", message: describeError(error) });
      } else {
        // 静默检查失败不打扰用户，保留下次手动检查的机会。
        console.warn("检查更新失败", error);
      }
    }
  }, []);

  const install = useCallback(async () => {
    const update = updateRef.current;
    if (!update) {
      return;
    }
    setDialogError(null);
    setPhase({ kind: "downloading", received: 0, total: null });
    try {
      let received = 0;
      let total: number | null = null;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          setPhase({ kind: "downloading", received: 0, total });
        } else if (event.event === "Progress") {
          received += event.data.chunkLength;
          setPhase({ kind: "downloading", received, total });
        } else {
          setPhase({ kind: "installing" });
        }
      });
      setPhase({ kind: "restarting" });
      await relaunch();
    } catch (error) {
      // 下载或安装失败时退回「有更新」状态，保留当前版本可用。
      setPhase({ kind: "available" });
      setDialogError(describeError(error));
    }
  }, []);

  const dismiss = useCallback(() => {
    setDialogOpen(false);
    setDialogError(null);
    setPhase({ kind: "idle" });
    setUpdateInfo(null);
    updateRef.current = null;
  }, []);

  return {
    phase,
    dialogOpen,
    dialogError,
    updateInfo,
    manualStatus,
    currentVersion,
    check,
    install,
    dismiss,
  };
}

export type AppUpdater = ReturnType<typeof useUpdater>;

function describeError(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

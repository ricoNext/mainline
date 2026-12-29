import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "../../../icons";
import type { CloudAuthControl } from "../../../hooks/useAuth";
import {
  boundedPublishProgress,
  entryIndexConflictOf,
  publicShareFreshness,
  publicSharePublish,
  publicShareState,
  publicShareStop,
  shareFailureMessage,
  toShareError,
  type PublicShareState,
  type ShareError,
  type ShareFreshness,
} from "../../../share";

type PublishAction = "publish" | "update" | "resume";
type PendingIntent = "publish" | "update" | "resume";
type ShareOperation = PublishAction | "stop" | null;

interface ShareFailure {
  error: ShareError;
  action: PublishAction | "stop" | "state";
}

const fileActionIcon =
  "inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border-0 bg-surface-warm text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-[#eef0f3] hover:text-fg";
const primaryButton =
  "inline-flex h-9 w-full flex-none items-center justify-center gap-1.5 rounded-lg border-0 bg-fg px-3 text-sm font-semibold text-white transition-opacity duration-[180ms] ease-out hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45";
const softButton =
  "inline-flex h-7 flex-none items-center justify-center gap-1 rounded-md border border-border bg-white px-2.5 text-xs font-medium text-fg transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm disabled:cursor-not-allowed disabled:opacity-45";
const copyButton =
  "inline-flex h-7 flex-none items-center gap-1 rounded-md border-0 bg-fg px-2.5 text-xs font-semibold text-white transition-opacity duration-[180ms] ease-out hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45";
const hintText = "m-0 text-xs leading-relaxed text-muted";
const errorRow =
  "m-0 rounded-lg border border-danger/25 bg-danger-bg px-3 py-2 text-xs leading-relaxed text-danger";

function Spinner({ className = "" }: { className?: string }) {
  return <Icon name="refresh" size={13} className={`animate-spin ${className}`} />;
}

function CopyLinkControls({
  url,
  copying,
  feedback,
  disabled,
  onCopy,
}: {
  url: string;
  copying: boolean;
  feedback: "copied" | "failed" | null;
  disabled?: boolean;
  onCopy: () => void;
}) {
  const copied = !copying && feedback === "copied";
  return (
    <>
      <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-warm px-2.5 py-1.5">
        <Icon name="link" size={13} className="flex-none text-muted" />
        <span className="min-w-0 flex-1 truncate text-xs text-fg2" title={url}>
          {url}
        </span>
        <button
          type="button"
          data-testid="share-copy-link"
          className={copyButton}
          disabled={disabled || copying}
          aria-busy={copying || undefined}
          onClick={onCopy}
        >
          {copying ? (
            <Spinner />
          ) : (
            <Icon name={copied ? "check" : "copy"} size={12} />
          )}
          {copying ? "复制中…" : copied ? "已复制" : "复制链接"}
        </button>
      </div>
      {feedback === "failed" ? (
        <p className={hintText} role="status">
          无法自动复制，请手动复制上方链接。
        </p>
      ) : null}
    </>
  );
}

interface ShareEntryProps {
  projectId: string;
  /** 当前 HTML 文件的相对路径 */
  filePath: string;
  /** 文件列表变化摘要：仅用于触发本地 freshness 重新计算 */
  contentKey: string;
  /** 正在生成中：禁用发布与复制 */
  streaming: boolean;
  auth: CloudAuthControl;
}

/**
 * 标签栏右侧的分享入口：图标按钮 + 公开链接弹出面板。
 * 交互与状态语义：链接访问开关、生成并复制链接、
 * 更新提示、停止 / 恢复、登录后自动继续，以及冲突 / 失败提示。
 */
export function ShareEntry({ projectId, filePath, contentKey, streaming, auth }: ShareEntryProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    setOpen(false);
  }, [projectId, filePath]);

  return (
    <div className="relative flex-none" ref={rootRef}>
      <button
        type="button"
        data-testid="canvas-share-button"
        aria-label="分享"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="分享"
        onClick={() => setOpen((value) => !value)}
        className={`${fileActionIcon} ${open ? "bg-[#eef0f3] text-fg" : ""}`}
      >
        <Icon name="share" size={15} />
      </button>
      {open ? (
        <SharePanel
          projectId={projectId}
          filePath={filePath}
          contentKey={contentKey}
          streaming={streaming}
          auth={auth}
        />
      ) : null}
    </div>
  );
}

function SharePanel({
  projectId,
  filePath,
  contentKey,
  streaming,
  auth,
}: ShareEntryProps) {
  const [queryState, setQueryState] = useState<"loading" | "success" | "error">("loading");
  const [share, setShare] = useState<PublicShareState | null>(null);
  const [freshness, setFreshness] = useState<ShareFreshness>("unknown");
  const [prepublishLinkAccess, setPrepublishLinkAccess] = useState(true);
  const [operation, setOperation] = useState<ShareOperation>(null);
  const [failure, setFailure] = useState<ShareFailure | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<"copied" | "failed" | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [updateSuccess, setUpdateSuccess] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<PendingIntent | null>(null);
  const [conflictCopyFailed, setConflictCopyFailed] = useState(false);
  const [conflictCopied, setConflictCopied] = useState(false);

  const requestIdRef = useRef(0);
  const progressTimerRef = useRef<number | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const updateSuccessTimerRef = useRef<number | null>(null);
  const runPublishRef = useRef<(mode?: "resume", explicitAction?: PublishAction) => void>(() => undefined);

  const phase = auth.phase;
  const signedIn = phase.kind === "authenticated";
  const signingIn = phase.kind === "signing_in";
  const starting = phase.kind === "starting";
  const unavailable = phase.kind === "unavailable";
  const authKey = phase.kind === "authenticated" ? `user:${phase.user.id}` : phase.kind;

  const clearTimers = () => {
    if (progressTimerRef.current !== null) {
      window.clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (progressTimerRef.current !== null) window.clearInterval(progressTimerRef.current);
      if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
      if (updateSuccessTimerRef.current !== null) window.clearTimeout(updateSuccessTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setPrepublishLinkAccess(true);
    setFailure(null);
    setUpdateSuccess(false);
    setPendingIntent(null);
    setConflictCopied(false);
    setConflictCopyFailed(false);
  }, [projectId, filePath]);

  const loadState = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setQueryState("loading");
    try {
      const next = await publicShareState(projectId, filePath);
      if (requestId !== requestIdRef.current) return;
      setShare(next);
      setFreshness(next.freshness);
      setQueryState("success");
    } catch (raw) {
      if (requestId !== requestIdRef.current) return;
      const error = toShareError(raw);
      setFailure({ error, action: "state" });
      setQueryState("error");
    }
  }, [projectId, filePath]);

  useEffect(() => {
    void loadState();
  }, [loadState, authKey]);

  const shareStatus = share?.status ?? null;
  useEffect(() => {
    if (shareStatus !== "active") return;
    let cancelled = false;
    void publicShareFreshness(projectId, filePath)
      .then((result) => {
        if (!cancelled) setFreshness(result.freshness);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, filePath, contentKey, shareStatus]);

  const copyLink = useCallback(async (url: string) => {
    if (!url) return;
    setCopying(true);
    setCopyFeedback(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopyFeedback("copied");
    } catch {
      setCopyFeedback("failed");
    } finally {
      setCopying(false);
    }
    if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
    copyResetTimerRef.current = window.setTimeout(() => setCopyFeedback(null), 2000);
  }, []);

  const startSignIn = (intent: PendingIntent) => {
    setPendingIntent(intent);
    void auth.signIn();
  };

  const runPublish = useCallback(
    async (mode?: "resume", explicitAction?: PublishAction) => {
      const action: PublishAction =
        explicitAction ?? (mode === "resume" ? "resume" : share?.status === "active" ? "update" : "publish");
      setOperation(action);
      setFailure(null);
      setUpdateSuccess(false);
      setConflictCopied(false);
      setConflictCopyFailed(false);
      if (updateSuccessTimerRef.current !== null) {
        window.clearTimeout(updateSuccessTimerRef.current);
        updateSuccessTimerRef.current = null;
      }
      const startedAt = Date.now();
      if (action !== "resume") {
        setProgress(0);
        progressTimerRef.current = window.setInterval(() => {
          setProgress(boundedPublishProgress(Date.now() - startedAt));
        }, 120);
      }
      try {
        const result = await publicSharePublish(projectId, filePath, mode);
        setShare(result);
        setFreshness(result.freshness);
        setQueryState("success");
        if (action === "update") {
          setUpdateSuccess(true);
          updateSuccessTimerRef.current = window.setTimeout(() => setUpdateSuccess(false), 6000);
        } else if (result.url) {
          void copyLink(result.url);
        }
      } catch (raw) {
        const error = toShareError(raw);
        setFailure({ error, action });
        if (error.code === "SHARE_STOPPED_RESUME_REQUIRED") {
          void loadState();
        }
      } finally {
        clearTimers();
        setProgress(null);
        setOperation(null);
      }
    },
    [projectId, filePath, share?.status, copyLink, loadState],
  );
  runPublishRef.current = (mode, explicitAction) => {
    void runPublish(mode, explicitAction);
  };

  const runStop = useCallback(async () => {
    const slug = share?.slug;
    if (!slug) return;
    setOperation("stop");
    setFailure(null);
    setUpdateSuccess(false);
    try {
      const result = await publicShareStop(projectId, filePath, slug);
      setShare(result);
      setFreshness(result.freshness);
      setQueryState("success");
    } catch (raw) {
      const error = toShareError(raw);
      setFailure({ error, action: "stop" });
    } finally {
      setOperation(null);
    }
  }, [projectId, filePath, share?.slug]);

  // 登录成功后自动继续之前触发的分享 / 更新 / 恢复操作。
  useEffect(() => {
    if (!signedIn || !pendingIntent) return;
    const intent = pendingIntent;
    setPendingIntent(null);
    if (intent === "resume") runPublishRef.current("resume", "resume");
    else if (intent === "update") runPublishRef.current(undefined, "update");
    else runPublishRef.current(undefined, "publish");
  }, [signedIn, pendingIntent]);

  const busy = operation !== null;
  const publishing = operation !== null && operation !== "stop";
  const retryingUnconfirmed =
    failure?.error.code === "PUBLISH_FILE_UNCONFIRMED" || failure?.error.code === "UNPUBLISH_FILE_UNCONFIRMED";
  const conflict = failure ? entryIndexConflictOf(failure.error) : null;

  const retryFailure = () => {
    const action = failure?.action;
    if (!action || action === "state" || retryingUnconfirmed) {
      setFailure(null);
      void loadState();
      return;
    }
    if (action === "stop") {
      void runStop();
      return;
    }
    if (action === "resume") {
      void runPublish("resume", "resume");
      return;
    }
    void runPublish(undefined, action);
  };

  const toggleLinkAccess = () => {
    if (queryState !== "success" || busy || unavailable || signingIn || !signedIn) return;
    if (shareStatus === "active") {
      void runStop();
    } else if (shareStatus === "stopped") {
      void runPublish("resume", "resume");
    } else {
      if (streaming) return;
      setPrepublishLinkAccess((value) => !value);
    }
  };

  const toggleChecked =
    shareStatus === "active" ? true : shareStatus === "stopped" ? false : prepublishLinkAccess;
  const toggleDisabled =
    queryState !== "success" ||
    busy ||
    unavailable ||
    signingIn ||
    starting ||
    (shareStatus !== "active" && shareStatus !== "stopped" && streaming);

  const copyConflictPrompt = async () => {
    if (!conflict) return;
    setConflictCopied(false);
    setConflictCopyFailed(false);
    try {
      await navigator.clipboard.writeText(conflict.agentPrompt);
      setConflictCopied(true);
      window.setTimeout(() => setConflictCopied(false), 2000);
    } catch {
      setConflictCopyFailed(true);
    }
  };

  const openSharePage = () => {
    const raw = share?.url;
    if (!raw) return;
    try {
      const parsed = new URL(raw, window.location.origin);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
      if (isTauri()) {
        void openUrl(parsed.href).catch(() => undefined);
      } else {
        window.open(parsed.href, "_blank", "noopener,noreferrer");
      }
    } catch {
      // 无法解析的链接不打开
    }
  };

  const progressPercent = progress !== null ? Math.round(progress * 100) : null;
  const showProgress = publishing && operation !== "resume";
  const showUpdateNotice = shareStatus === "active" && freshness === "outdated" && !failure && !busy;

  return (
    <div
      role="dialog"
      aria-label="分享"
      data-testid="canvas-share-panel"
      className="absolute right-0 top-[calc(100%+6px)] z-50 flex w-[340px] max-w-[calc(100vw-24px)] flex-col gap-2.5 rounded-xl border border-border bg-white p-3.5 text-left shadow-deep"
    >
      {!signedIn ? (
        <>
          <div>
            <div className="text-sm font-semibold text-fg">链接访问</div>
            <p className={`${hintText} mt-0.5`}>
              {phase.kind === "loading"
                ? "正在检查登录状态…"
                : share?.status === "active" && freshness === "outdated"
                  ? "文件有新改动，登录后可更新公开链接。"
                  : "登录 Mainline 账号后，即可生成分享链接，邀请他人查看和评论。"}
            </p>
          </div>
          {unavailable ? (
            <p className={errorRow} role="alert">
              {phase.message}
            </p>
          ) : null}
          {share?.status === "active" && share.url ? (
            <>
              <CopyLinkControls
                url={share.url}
                copying={copying}
                feedback={copyFeedback}
                disabled={streaming}
                onCopy={() => void copyLink(share.url ?? "")}
              />
              <button type="button" className="inline-flex items-center gap-1 self-start border-0 bg-transparent p-0 text-xs font-medium text-accent hover:underline" onClick={openSharePage}>
                <Icon name="external-link" size={12} />
                打开分享页面
              </button>
            </>
          ) : null}
          {phase.kind === "loading" ? (
            <p className={`${hintText} inline-flex items-center gap-1.5`} role="status">
              <Spinner />
              正在检查登录状态…
            </p>
          ) : signingIn ? (
            <>
              <p className={`${hintText} inline-flex items-center gap-1.5`} role="status">
                <Spinner />
                {phase.hint || "等待浏览器完成授权…"}
              </p>
              <div className="flex items-center gap-2">
                <button type="button" className={`${primaryButton} flex-1`} onClick={auth.openLoginPage}>
                  打开登录页面
                </button>
                <button type="button" className={softButton} onClick={auth.cancelSignIn}>
                  取消
                </button>
              </div>
            </>
          ) : (
            <>
              {phase.kind === "signed_out" && phase.error ? (
                <p className={errorRow} role="alert">
                  {phase.error}
                </p>
              ) : null}
              <button
                type="button"
                data-testid="share-sign-in"
                className={share?.status === "active" && share.url ? softButton : primaryButton}
                disabled={starting || unavailable}
                onClick={() => {
                  const outdated = share?.status === "active" && freshness === "outdated";
                  if (share?.status === "stopped") startSignIn("resume");
                  else if (outdated) startSignIn("update");
                  else startSignIn("publish");
                }}
              >
              {starting
                ? "正在打开登录页面…"
                : share?.status === "stopped"
                  ? "登录后分享"
                  : share?.status === "active" && freshness === "outdated"
                    ? "登录后更新"
                    : "登录后分享"}
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                链接访问
                {(operation === "stop" || operation === "resume") && <Spinner className="text-muted" />}
              </div>
              <p className={`${hintText} mt-0.5`}>
                接收者可查看预览和已有评论，不包含对话和代码。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="链接访问"
              aria-checked={toggleChecked}
              data-testid="share-link-access-toggle"
              disabled={toggleDisabled}
              onClick={toggleLinkAccess}
              className={`relative mt-0.5 h-5 w-9 flex-none rounded-full border-0 p-0 transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-45 ${
                toggleChecked ? "bg-accent" : "bg-[#dfe3e8]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`absolute left-[3px] top-[3px] size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.28)] transition-transform duration-200 ${
                  toggleChecked ? "translate-x-4" : ""
                }`}
              />
            </button>
          </div>

          {queryState === "loading" ? (
            <p className={`${hintText} inline-flex items-center gap-1.5`} role="status">
              <Spinner />
              正在检查分享…
            </p>
          ) : queryState === "error" ? (
            <>
              <p className={errorRow} role="alert">
                无法完成分享检查，请重试。
              </p>
              <button type="button" className={primaryButton} onClick={retryFailure}>
                <Icon name="refresh" size={14} />
                重试
              </button>
            </>
          ) : null}

          {conflict ? (
            <div className="flex flex-col gap-2 rounded-lg border border-danger/25 bg-danger-bg px-3 py-2 text-xs leading-relaxed text-danger">
              <p className="m-0">{failure ? shareFailureMessage(failure.error) : ""}</p>
              <div className="flex items-center gap-2">
                <button type="button" className={softButton} onClick={() => void copyConflictPrompt()}>
                  <Icon name={conflictCopied ? "check" : "copy"} size={12} />
                  {conflictCopied ? "已复制" : "复制给 Agent"}
                </button>
                {conflictCopyFailed ? (
                  <span className="text-[11px]">复制失败。请手动选中下方指令并复制。</span>
                ) : null}
              </div>
              <pre className="m-0 max-h-[120px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-white/70 p-2 font-mono text-[11px] leading-relaxed text-fg2 select-text">
                {conflict.agentPrompt}
              </pre>
            </div>
          ) : failure && failure.action !== "state" ? (
            <>
              <p className={errorRow} role="alert">
                {shareFailureMessage(failure.error)}
              </p>
              {retryingUnconfirmed ? (
                <button type="button" className={primaryButton} onClick={retryFailure}>
                  <Icon name="refresh" size={14} />
                  检查分享状态
                </button>
              ) : (
                <button type="button" className={primaryButton} onClick={retryFailure} disabled={busy}>
                  <Icon name="refresh" size={14} />
                  重试
                </button>
              )}
            </>
          ) : null}

          {queryState === "success" && (!failure || conflict) ? (
            shareStatus === "active" ? (
              <>
                {share?.url ? (
                  <>
                    <CopyLinkControls
                      url={share.url}
                      copying={copying}
                      feedback={copyFeedback}
                      disabled={streaming}
                      onCopy={() => void copyLink(share.url ?? "")}
                    />
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 self-start border-0 bg-transparent p-0 text-xs font-medium text-accent hover:underline"
                      onClick={openSharePage}
                    >
                      <Icon name="external-link" size={12} />
                      打开分享页面
                    </button>
                  </>
                ) : null}
                {showUpdateNotice ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-warm px-2.5 py-2">
                    <p className="m-0 min-w-0 flex-1 text-xs leading-relaxed text-fg2">
                      文件有新改动，访问者看到的还是上一版。
                    </p>
                    <button
                      type="button"
                      className={softButton}
                      disabled={streaming}
                      onClick={() => void runPublish(undefined, "update")}
                    >
                      更新链接
                    </button>
                  </div>
                ) : null}
                {publishing && operation === "update" ? (
                  <div className="flex flex-col gap-1.5" role="status">
                    <div className="relative flex h-9 w-full items-center justify-center overflow-hidden rounded-lg bg-fg text-sm font-semibold text-white">
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-0 left-0 bg-white/20 transition-[width] duration-150"
                        style={{ width: `${Math.round((progress ?? 0) * 100)}%` }}
                      />
                      <span className="relative inline-flex items-center gap-1.5">
                        <Spinner />
                        更新链接中…
                      </span>
                    </div>
                    <p className={hintText}>关闭面板不会中断上传。</p>
                  </div>
                ) : null}
                {updateSuccess ? (
                  <p className="m-0 text-xs leading-relaxed text-accent" role="status">
                    已更新，访问者刷新后可看到最新版本
                  </p>
                ) : null}
              </>
            ) : (
              <>
                {shareStatus === "stopped" ? (
                  <p className={hintText} role="status">
                    分享已停止，访问者暂时无法打开这个链接。
                  </p>
                ) : null}
                {shareStatus !== "stopped" && !prepublishLinkAccess ? (
                  <p className={hintText}>开启链接访问后即可生成分享链接。</p>
                ) : null}
                {shareStatus === "stopped" || prepublishLinkAccess ? (
                  showProgress ? (
                    <div className="flex flex-col gap-1.5" role="status">
                      <div className="relative flex h-9 w-full items-center justify-center overflow-hidden rounded-lg bg-fg text-sm font-semibold text-white">
                        <span
                          aria-hidden="true"
                          className="absolute inset-y-0 left-0 bg-white/20 transition-[width] duration-150"
                          style={{ width: `${progressPercent ?? 0}%` }}
                        />
                        <span className="relative inline-flex items-center gap-1.5">
                          <Spinner />
                          上传中{progressPercent !== null ? ` ${progressPercent}%` : ""}
                        </span>
                      </div>
                      <p className={hintText}>关闭面板不会中断上传。</p>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="share-publish-button"
                      className={primaryButton}
                      disabled={streaming || busy || (shareStatus !== "stopped" && !prepublishLinkAccess)}
                      aria-busy={publishing || undefined}
                      title={streaming ? "生成完成后可分享" : undefined}
                      onClick={() => {
                        if (shareStatus === "stopped") void runPublish("resume", "resume");
                        else void runPublish(undefined, "publish");
                      }}
                    >
                      {publishing ? (
                        <>
                          <Spinner />
                          {shareStatus === "stopped" ? "正在开启…" : "上传中"}
                        </>
                      ) : (
                        <>
                          <Icon name="upload" size={13} />
                          生成并复制链接
                        </>
                      )}
                    </button>
                  )
                ) : null}
              </>
            )
          ) : null}

          {streaming && queryState === "success" ? (
            <p className={hintText} role="status">
              生成完成后可分享
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

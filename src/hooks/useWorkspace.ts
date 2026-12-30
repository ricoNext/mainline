import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CloudAuthControl } from "./useAuth";
import {
  LOCAL_WORKSPACE_ID,
  NO_WORKSPACE_PERMISSIONS,
  supportsWorkspaces,
  workspaceContext,
  workspaceDirectory,
  workspaceSetActive,
  type WorkspaceCollabContext,
  type WorkspaceDirectoryItem,
  type WorkspaceDirectoryResponse,
  type WorkspacePermissions,
} from "../workspace";

/** 本机空间的目录项与上下文（与 Rust 侧返回保持一致） */
const LOCAL_DIRECTORY_ITEM: WorkspaceDirectoryItem = {
  workspaceId: LOCAL_WORKSPACE_ID,
  workspaceName: "本机空间",
  workspaceType: "personal",
  workspaceMemberId: "local-owner",
  role: "owner",
  memberStatus: "active",
  lifecycleState: "active",
  memberCount: 1,
  isDefault: false,
};

const LOCAL_PERMISSIONS: WorkspacePermissions = {
  canManageMembers: true,
  canManageBilling: true,
  canInviteMembers: true,
  canManageAutoRecharge: true,
  canShareProjects: true,
  canWriteSyncedFiles: true,
  canViewWorkspaceSettings: true,
  canManageSharedResources: true,
};

function localContext(): WorkspaceCollabContext {
  return {
    workspaceId: LOCAL_WORKSPACE_ID,
    workspaceType: "personal",
    workspaceMemberId: "local-owner",
    memberCount: 1,
    role: "owner",
    memberStatus: "active",
    lifecycleState: "active",
    billingState: "free",
    planId: null,
    providerMode: "personal_byok",
    seatSummary: { seatLimit: 0, usedSeats: 1, availableSeats: 0, isSeatFull: false },
    permissions: LOCAL_PERMISSIONS,
    workspaceName: "本机空间",
  };
}

function localDirectory(): WorkspaceDirectoryResponse {
  return {
    items: [LOCAL_DIRECTORY_ITEM],
    activeWorkspaceId: LOCAL_WORKSPACE_ID,
    offline: false,
  };
}

function describeError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "工作空间操作失败，请稍后重试";
}

/** 目录拉取失败后的退避重试（覆盖本地服务端稍晚于客户端启动、网关短暂 502 等场景） */
const DIRECTORY_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000, 30_000];
const CONTEXT_RETRY_DELAYS_MS = [2_000, 4_000, 8_000];

/** 仅对网络/5xx 类临时错误自动重试；403/404 等权限或不存在错误立即失败关闭 */
function isTransientWorkspaceError(message: string): boolean {
  return /HTTP 5\d\d|无法连接|读取工作空间|暂时不可用/.test(message);
}

function scheduleRetry(
  timerRef: { current: number | null },
  attemptRef: { current: number },
  delays: number[],
  trigger: () => void,
): void {
  if (timerRef.current !== null) return;
  const delay = delays[attemptRef.current];
  if (delay === undefined) return;
  attemptRef.current += 1;
  timerRef.current = window.setTimeout(() => {
    timerRef.current = null;
    trigger();
  }, delay);
}

export interface WorkspaceControl {
  /** 当前账号可见的空间目录（加载中 / 登录态切换时为空） */
  items: WorkspaceDirectoryItem[];
  active: WorkspaceDirectoryItem;
  /** 目录 + 当前空间上下文都已就绪后才非空：项目读取只允许在这个作用域下进行 */
  readyWorkspaceId: string | null;
  context: WorkspaceCollabContext | null;
  permissions: WorkspacePermissions;
  loading: boolean;
  switching: boolean;
  offline: boolean;
  /** 非致命提示（目录来自缓存 / 服务端目录提示） */
  warning: string | null;
  /** 当前空间上下文或切换失败的错误（此时 readyWorkspaceId 为 null，失败关闭） */
  error: string | null;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  refresh: () => void;
}

/**
 * 工作空间状态：按登录账号加载目录，再按激活空间加载上下文与权限位。
 * 服务端是权威；上下文解析失败（非缓存网络回退）时不放行任何项目读取（fail closed）。
 */
export function useWorkspace(auth: CloudAuthControl): WorkspaceControl {
  // 登录态变化（登录 / 退出 / 切换账号）时重新加载目录；
  // auth 仍在 loading 时不发请求，避免用未确定的身份读到错误缓存。
  const authKey = useMemo(() => {
    if (auth.phase.kind === "loading") return null;
    if (auth.phase.kind === "authenticated") return `user:${auth.phase.user.id}`;
    return "signed-out";
  }, [auth.phase]);

  const [directory, setDirectory] = useState<WorkspaceDirectoryResponse>(() => localDirectory());
  const [activeId, setActiveId] = useState<string>(LOCAL_WORKSPACE_ID);
  const [loadedAuthKey, setLoadedAuthKey] = useState<string | null>(null);
  const [context, setContext] = useState<WorkspaceCollabContext | null>(null);
  const [contextWorkspaceId, setContextWorkspaceId] = useState<string | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [contextLoading, setContextLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [directoryVersion, setDirectoryVersion] = useState(0);
  const generationRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const directoryRetryAttemptRef = useRef(0);
  const contextRetryAttemptRef = useRef(0);

  const triggerReload = useCallback(() => setReloadNonce((value) => value + 1), []);

  // 登录态变化时重置重试预算
  useEffect(() => {
    directoryRetryAttemptRef.current = 0;
    contextRetryAttemptRef.current = 0;
  }, [authKey]);

  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (authKey === null) return;
    let cancelled = false;
    const generation = ++generationRef.current;
    setDirectoryLoading(true);
    void (async () => {
      try {
        const response = supportsWorkspaces() ? await workspaceDirectory() : localDirectory();
        if (cancelled || generation !== generationRef.current) return;
        setDirectory(response);
        setActiveId(response.activeWorkspaceId || LOCAL_WORKSPACE_ID);
        setLoadedAuthKey(authKey);
        setDirectoryVersion((value) => value + 1);
        if (response.offline && response.error) {
          scheduleRetry(retryTimerRef, directoryRetryAttemptRef, DIRECTORY_RETRY_DELAYS_MS, triggerReload);
        } else {
          directoryRetryAttemptRef.current = 0;
        }
      } catch (err) {
        if (cancelled || generation !== generationRef.current) return;
        console.error("[workspace] 读取工作空间目录失败：", err);
        setDirectory(localDirectory());
        setActiveId(LOCAL_WORKSPACE_ID);
        setLoadedAuthKey(authKey);
        setDirectoryVersion((value) => value + 1);
        scheduleRetry(retryTimerRef, directoryRetryAttemptRef, DIRECTORY_RETRY_DELAYS_MS, triggerReload);
      } finally {
        if (!cancelled && generation === generationRef.current) {
          setDirectoryLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authKey, reloadNonce, triggerReload]);

  const directoryReady = authKey !== null && loadedAuthKey === authKey;

  // 切换空间时重置上下文重试预算
  useEffect(() => {
    contextRetryAttemptRef.current = 0;
  }, [activeId]);

  // 激活空间变化（或目录刷新）后加载上下文；未就绪时清空上下文失败关闭
  useEffect(() => {
    if (!directoryReady || !activeId) {
      setContext(null);
      setContextWorkspaceId(null);
      setContextError(null);
      setContextLoading(!directoryReady);
      return;
    }
    let cancelled = false;
    setContext(null);
    setContextWorkspaceId(null);
    setContextError(null);
    setSwitchError(null);
    setContextLoading(true);
    void (async () => {
      try {
        const response = supportsWorkspaces()
          ? await workspaceContext(activeId)
          : { context: localContext() };
        if (cancelled) return;
        setContext(response.context);
        setContextWorkspaceId(activeId);
        contextRetryAttemptRef.current = 0;
      } catch (err) {
        if (cancelled) return;
        console.error("[workspace] 读取工作空间上下文失败：", err);
        const message = describeError(err);
        setContextError(message);
        if (isTransientWorkspaceError(message)) {
          scheduleRetry(retryTimerRef, contextRetryAttemptRef, CONTEXT_RETRY_DELAYS_MS, triggerReload);
        } else {
          contextRetryAttemptRef.current = 0;
        }
      } finally {
        if (!cancelled) setContextLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [directoryReady, activeId, authKey, directoryVersion, triggerReload]);

  const items = directoryReady ? directory.items : [];

  const active = useMemo<WorkspaceDirectoryItem>(() => {
    const found = items.find((item) => item.workspaceId === activeId);
    if (found) return found;
    return LOCAL_DIRECTORY_ITEM;
  }, [items, activeId]);

  const contextReady =
    directoryReady &&
    contextWorkspaceId === activeId &&
    context !== null &&
    context.workspaceId === activeId;
  const readyWorkspaceId = contextReady ? activeId : null;

  const switchWorkspace = useCallback(
    async (workspaceId: string) => {
      if (!directoryReady || workspaceId === activeId) return;
      if (!directory.items.some((item) => item.workspaceId === workspaceId)) {
        setSwitchError("工作空间不存在或无权访问");
        return;
      }
      setSwitching(true);
      setSwitchError(null);
      try {
        const saved = supportsWorkspaces() ? await workspaceSetActive(workspaceId) : LOCAL_WORKSPACE_ID;
        if (saved !== workspaceId) throw new Error("工作空间切换失败");
        setActiveId(saved);
      } catch (err) {
        setSwitchError(describeError(err));
      } finally {
        setSwitching(false);
      }
    },
    [directory.items, directoryReady, activeId],
  );

  const refresh = useCallback(() => {
    directoryRetryAttemptRef.current = 0;
    contextRetryAttemptRef.current = 0;
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setReloadNonce((value) => value + 1);
  }, []);

  const warning =
    directoryReady && (directory.offline || directory.error)
      ? directory.error ?? "工作空间目录来自本地缓存，当前处于离线状态"
      : null;

  return {
    items,
    active,
    readyWorkspaceId,
    context: contextReady ? context : null,
    permissions: contextReady ? context.permissions : NO_WORKSPACE_PERMISSIONS,
    loading: !directoryReady || directoryLoading || contextLoading,
    switching,
    offline: directoryReady && Boolean(directory.offline),
    warning,
    error: contextError ?? switchError,
    switchWorkspace,
    refresh,
  };
}

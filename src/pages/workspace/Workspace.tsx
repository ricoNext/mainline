import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Toast } from "../../components/Toast";
import { UpdateDialog } from "../../components/UpdateDialog";
import { GithubEntry } from "../../components/GithubEntry";
import {
  auditDesignSystem,
  createDesignSystem,
  listDesignSystems,
  setPreviewCommentStatus,
  syncPreviewCommentAuthor,
  validateLinkedContexts,
  type DesignSystemAudit,
  type DesignSystemInput,
  type DesignSystemRecord,
} from "../../daemon/api";
import { emitCommentStatus } from "../../comments";
import { AGENT_CHANNELS, detectKind, makeProjectName } from "../../data";
import { Icon } from "../../icons";
import { playCompletionSound } from "../../sound";
import type { AgentControl } from "../../components/AgentPicker";
import { useAgentCatalog, resolveSelection } from "../../hooks/useAgentCatalog";
import { availableAgentsOf, useAgentDetection } from "../../hooks/useAgentDetection";
import type { CloudAuthControl } from "../../hooks/useAuth";
import { useChat } from "../../hooks/useChat";
import { COLUMN_LIMITS, defaultSidebarWidth, useColumnWidths } from "../../hooks/useColumnWidths";
import { usePreferences } from "../../hooks/usePreferences";
import { useUpdater } from "../../hooks/useUpdater";
import { useProjects } from "../../hooks/useProjects";
import { useToast } from "../../hooks/useToast";
import { useWorkspace } from "../../hooks/useWorkspace";
import { WorkspaceScopeContext } from "../../workspaceScope";
import type {
  ChatAttachment,
  ChatCommentAttachment,
  ChatMessage,
  ChatMode,
  LinkedDirContext,
  PreviewCommentStatus,
  Project,
  ProjectKind,
  QueuedSend,
} from "../../types";
import { CanvasPanel, type OpenFileRequest } from "./canvas/CanvasPanel";
import { DesignSystemBindDialog, DesignSystemCreateDialog } from "./DesignSystemDialogs";
import { ColumnDivider } from "./ColumnDivider";
import { ChatPane } from "./chat/ChatPane";
import type { WorkingDirControl } from "./chat/WorkingDirPicker";
import { AccountEntry } from "./preferences/AccountEntry";
import { AllProjectsPage } from "./projects/AllProjectsPage";
import {
  MoveToTeamConfirmDialog,
  shouldSkipMoveConfirm,
  type MoveVisibilityAction,
} from "./projects/ProjectDialogs";
import { ProjectSidebar } from "./projects/ProjectSidebar";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { LOCAL_WORKSPACE_ID } from "../../workspace";

/**
 * 窗口宽度不超过该值时自动隐藏左侧项目栏（对齐 OpenDesign 的 1080px 自动收起策略），
 * 窗口加宽后自动恢复；栏内已保存的宽度不受影响。
 */
const SIDEBAR_AUTO_HIDE_WIDTH = 1080;

/** macOS 的 Tauri 窗口使用叠加标题栏，顶部栏需要为红绿灯按钮让出空间 */
const IS_MAC_TAURI = (() => {
  try {
    return isTauri() && typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  } catch {
    return false;
  }
})();

/**
 * 工作区页面：唯一的状态汇聚点，只持有被多个功能共享的数据：
 * - 项目（侧栏 / 对话 / 画布都要用）
 * - 生成状态 busy（对话与侧栏的切换策略要用）
 * - 偏好（设置弹窗 / 导出 / 全局配色要用）
 * - Toast（多处触发）
 * 其余状态（搜索词、输入内容、弹窗开关、视图模式等）都留在各自组件里。
 */
export function Workspace({
  auth,
  onResetWelcome,
}: {
  auth: CloudAuthControl;
  /** 重新展示首次启动欢迎页（设置 · 通用里的入口） */
  onResetWelcome: () => void;
}) {
  const toast = useToast();
  // 工作空间：目录 + 当前空间上下文；未就绪时 useProjects 会失败关闭（不读任何项目）
  const workspace = useWorkspace(auth);
  const projects = useProjects({
    workspaceId: workspace.readyWorkspaceId,
    onError: () => toast.show("项目保存失败，请检查本地数据库"),
  });
  const { prefs, savePrefs } = usePreferences();
  const updater = useUpdater();

  // 「全部项目」页与转入 / 移出团队空间确认弹窗
  const [showAllProjects, setShowAllProjects] = useState(false);
  const [moveTarget, setMoveTarget] = useState<{
    project: Project;
    action: MoveVisibilityAction;
  } | null>(null);
  // 本机空间没有云端工作空间身份：不显示团队项目 tab 与共享操作（对齐 OpenDesign）
  const workspaceHasCloudIdentity =
    !!workspace.context && workspace.context.workspaceId !== LOCAL_WORKSPACE_ID;
  const canShareToTeam = workspaceHasCloudIdentity && workspace.permissions.canShareProjects;
  const applyVisibilityChange = async (id: string, action: MoveVisibilityAction) => {
    try {
      await projects.setVisibility(id, action === "to-team" ? "team" : "personal");
      toast.show(action === "to-team" ? "已转入团队空间" : "已移出团队空间");
    } catch (err) {
      console.error("[projects] 更新可见性失败：", err);
      toast.show(
        typeof err === "string" ? err : "操作失败，请稍后重试",
      );
    }
  };
  const handleRequestVisibilityChange = (project: Project, action: MoveVisibilityAction) => {
    if (shouldSkipMoveConfirm()) {
      void applyVisibilityChange(project.id, action);
      return;
    }
    setMoveTarget({ project, action });
  };

  // 本地用户修改昵称 / 头像后，把历史评论里的作者快照同步成新资料
  const profile = prefs.profile;
  useEffect(() => {
    if (!isTauri() || !profile.id) return;
    void syncPreviewCommentAuthor(profile).catch((err) => {
      console.warn("[comments] 同步评论作者信息失败：", err);
    });
  }, [profile.id, profile.name, profile.color]);

  // 启动 4 秒后静默检查一次更新；之后每 30 分钟及窗口重新聚焦时再检查（带节流）
  const checkUpdate = updater.check;
  useEffect(() => {
    const timer = window.setTimeout(() => void checkUpdate("silent"), 4000);
    const interval = window.setInterval(() => void checkUpdate("silent"), 30 * 60 * 1000);
    const onFocus = () => void checkUpdate("silent");
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [checkUpdate]);

  // 本机 CLI 探测：只允许选择检测到的渠道；仅对可用渠道读取模型目录
  const agentDetection = useAgentDetection();
  const currentAgentAvailable =
    agentDetection.detections === null ||
    agentDetection.detections[prefs.agent]?.available === true;
  // 供应商控件：当前渠道的目录与选择（选择先对齐到目录，失效值回退为「默认」）
  const {
    catalog,
    status: catalogStatus,
    reload: reloadCatalog,
  } = useAgentCatalog(prefs.agent, currentAgentAvailable);
  const selection = resolveSelection(catalog, prefs.agentSelections[prefs.agent]);

  // 对齐 OpenDesign：探测完成后若保存的默认渠道不可用，自动切到首个可用渠道
  useEffect(() => {
    if (!agentDetection.scanned || agentDetection.scanning || agentDetection.error) return;
    const detections = agentDetection.detections;
    if (!detections) return;
    const current = detections[prefs.agent];
    if (!current || current.available) return;
    const next = AGENT_CHANNELS.find((channel) => detections[channel.key]?.available);
    if (next && next.key !== prefs.agent) {
      savePrefs({ ...prefs, agent: next.key });
    }
  }, [
    agentDetection.scanned,
    agentDetection.scanning,
    agentDetection.error,
    agentDetection.detections,
    prefs,
    savePrefs,
  ]);

  // 发送模式：输入区的「原型」开关，欢迎区与对话区共用同一份状态；首页默认选中原型
  const [chatMode, setChatMode] = useState<ChatMode>("prototype");
  // 网站复刻：欢迎区模式选择，创建项目时写入 metadata.intent；已有项目按 metadata 回显
  const [webClone, setWebClone] = useState(false);
  // 切换项目时，发送模式对齐该项目的类型（原型项目默认原型模式，普通对话项目默认普通对话）；
  // 尚无项目（首页）时默认原型模式；同一项目内用户仍可手动切换，切换不会改动项目类型
  const activeProjectMode = projects.current?.mode;
  const activeProjectIntent = projects.current?.metadata.intent;
  useEffect(() => {
    setChatMode(activeProjectMode ?? "prototype");
  }, [projects.activeId, activeProjectMode]);
  useEffect(() => {
    setWebClone(activeProjectIntent === "web-clone");
  }, [projects.activeId, activeProjectIntent]);

  // 产物版本：每个项目在一轮结束且有文件新增或改动时递增，画布据此重新加载原型
  const [artifactRevisions, setArtifactRevisions] = useState<Record<string, number>>({});

  // 文件查看器当前打开的文件（C-40）：作为该项目下一条消息的自动上下文
  const [activeFileContexts, setActiveFileContexts] = useState<Record<string, ChatAttachment | null>>({});
  const handleActiveFileChange = useCallback((projectId: string, file: ChatAttachment | null) => {
    setActiveFileContexts((prev) => {
      if ((prev[projectId] ?? null) === file) return prev;
      if (file === null) {
        if (!(projectId in prev)) return prev;
        const next = { ...prev };
        delete next[projectId];
        return next;
      }
      return { ...prev, [projectId]: file };
    });
  }, []);

  // 已发送附件卡点击打开项目文件（C-37）
  const openFileNonceRef = useRef(0);
  const [openFileRequest, setOpenFileRequest] = useState<OpenFileRequest | null>(null);

  const chat = useChat({
    activeProjectId: projects.current?.id ?? null,
    agent: prefs.agent,
    model: selection.model,
    effort: selection.effort,
    mode: chatMode,
    instructions: prefs.customInstructions,
    onError: () => toast.show("请求 daemon 失败"),
    onArtifacts: (projectId) => {
      setArtifactRevisions((prev) => ({ ...prev, [projectId]: (prev[projectId] ?? 0) + 1 }));
    },
    // 一轮结束后的系统偏好提示音：停止的回合不播放，其余按成功 / 失败音色配置播放
    onTurnComplete: (_projectId, outcome) => {
      if (outcome === "cancelled") return;
      playCompletionSound(prefs.notifications, outcome);
    },
    // 运行开始 / 结束（含重新接入进行中的回合）后刷新项目列表的「生成中」标记
    onRunChange: () => {
      void projects.syncRunning();
    },
  });

  const current = projects.current;

  // 生成期间的排队发送（C-12）：按项目保存，当前项目一轮结束后自动按顺序发出。
  const [queuedSends, setQueuedSends] = useState<Record<string, QueuedSend[]>>({});
  const queuedSeqRef = useRef(0);
  // 同一时间只派发一条：chat.send 启动需要经过状态更新，用同步 ref 挡住重入
  const queuedDispatchingRef = useRef<string | null>(null);
  const [queueTick, setQueueTick] = useState(0);

  const removeQueuedSend = (projectId: string, id: string) => {
    setQueuedSends((prev) => {
      const list = prev[projectId];
      if (!list) return prev;
      const nextList = list.filter((item) => item.id !== id);
      const next = { ...prev };
      if (nextList.length > 0) next[projectId] = nextList;
      else delete next[projectId];
      return next;
    });
  };

  const enqueueQueuedSend = (
    projectId: string,
    text: string,
    attachments: ChatAttachment[],
    commentAttachments: ChatCommentAttachment[] = [],
  ) => {
    queuedSeqRef.current += 1;
    const item: QueuedSend = {
      id: `queued-${Date.now()}-${queuedSeqRef.current}`,
      text,
      attachments,
      ...(commentAttachments.length > 0 ? { commentAttachments } : {}),
      createdAt: Date.now(),
    };
    setQueuedSends((prev) => ({ ...prev, [projectId]: [...(prev[projectId] ?? []), item] }));
  };

  /** 同步随消息发送的已保存评论状态（applying / needs_review / open）到后端与画布。 */
  const updateCommentStatuses = async (
    projectId: string,
    commentAttachments: ChatCommentAttachment[] | undefined,
    status: PreviewCommentStatus,
  ) => {
    const ids = Array.from(
      new Set(
        (commentAttachments ?? [])
          .filter((item) => item.source === "saved-comment" && !item.id.startsWith("draft-"))
          .map((item) => item.id),
      ),
    );
    if (ids.length === 0) return;
    const results = await Promise.all(
      ids.map((id) => setPreviewCommentStatus(projectId, id, status).catch(() => false)),
    );
    const changed = ids.filter((_, index) => results[index]);
    if (changed.length > 0) emitCommentStatus(projectId, changed, status);
  };

  /** 把队列里的一条消息真正发出；项目名与草稿状态与直接发送一致 */
  const dispatchQueuedSend = async (project: (typeof projects.projects)[number], item: QueuedSend) => {
    queuedDispatchingRef.current = item.id;
    setQueuedSends((prev) => {
      const list = prev[project.id];
      if (!list) return prev;
      const nextList = list.filter((queued) => queued.id !== item.id);
      const next = { ...prev };
      if (nextList.length > 0) next[project.id] = nextList;
      else delete next[project.id];
      return next;
    });
    try {
      const wasDraft = !!project.draft;
      const basis =
        item.text ||
        item.attachments.map((attachment) => attachment.name).join(" ") ||
        (item.commentAttachments ?? []).map((item) => item.label).join(" ");
      const kind: ProjectKind =
        project.metadata.intent === "web-clone"
          ? "landing"
          : project.mode === "prototype"
            ? detectKind(basis)
            : "landing";
      const name = makeProjectName(basis, kind);
      await updateCommentStatuses(project.id, item.commentAttachments, "applying");
      const ok = await chat.send(item.text, {
        attachments: item.attachments,
        commentAttachments: item.commentAttachments,
        projectId: project.id,
      });
      if (ok) {
        projects.finishGeneration(project.id, { kind, name });
        if (wasDraft) toast.show(`已生成：${name}`);
        void updateCommentStatuses(project.id, item.commentAttachments, "needs_review");
      } else {
        void updateCommentStatuses(project.id, item.commentAttachments, "open");
      }
    } catch (err) {
      console.error("[queue] 发送排队消息失败：", err);
      toast.show("发送排队消息失败");
      void updateCommentStatuses(project.id, item.commentAttachments, "open");
    } finally {
      queuedDispatchingRef.current = null;
      setQueueTick((tick) => tick + 1);
    }
  };

  // 设计系统列表：按当前工作空间过滤；失效工作空间的结果一律丢弃
  const [designSystems, setDesignSystems] = useState<DesignSystemRecord[]>([]);
  const designSystemsWorkspaceRef = useRef<string | null>(null);
  const refreshDesignSystems = useCallback(async () => {
    const workspaceId = workspace.readyWorkspaceId;
    designSystemsWorkspaceRef.current = workspaceId;
    if (!workspaceId) {
      setDesignSystems([]);
      return;
    }
    try {
      const systems = await listDesignSystems(workspaceId);
      if (designSystemsWorkspaceRef.current !== workspaceId) return;
      setDesignSystems(systems);
    } catch (err) {
      console.error("[design-systems] 读取设计系统列表失败：", err);
    }
  }, [workspace.readyWorkspaceId]);
  useEffect(() => {
    void refreshDesignSystems();
  }, [refreshDesignSystems]);
  const [designSystemCreateProject, setDesignSystemCreateProject] = useState<Project | null>(null);
  const [designSystemBindProject, setDesignSystemBindProject] = useState<Project | null>(null);

  // 当前项目不忙且队列非空：发出队首（本轮自然完成后、停止后、切换项目回来都会走到这里）
  useEffect(() => {
    const pid = projects.activeId;
    if (!pid || chat.busy || queuedDispatchingRef.current) return;
    const head = (queuedSends[pid] ?? [])[0];
    if (!head) return;
    const project = projects.projects.find((item) => item.id === pid) ?? (current?.id === pid ? current : null);
    if (!project) return;
    void dispatchQueuedSend(project, head);
    // dispatchQueuedSend 每次渲染都是新函数；真正触发重算的是这些状态
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects.activeId, projects.projects, current, chat.busy, queuedSends, queueTick]);

  // 尚无项目时选好的工作目录上下文先留在本地草稿，首次发送创建项目时一并写入
  const [pendingLinkedContexts, setPendingLinkedContexts] = useState<LinkedDirContext[]>([]);
  const workingDir: WorkingDirControl = current
    ? {
        contexts: current.linkedDirContexts ?? [],
        currentProjectId: current.id,
        disabled: false,
        onChange: async (contexts) => {
          await projects.setLinkedDirContexts(current.id, contexts);
        },
      }
    : {
        contexts: pendingLinkedContexts,
        currentProjectId: null,
        disabled: false,
        onChange: async (contexts) => {
          setPendingLinkedContexts(await validateLinkedContexts(contexts));
        },
      };

  const agentControl: AgentControl = {
    agent: prefs.agent,
    selection,
    catalog,
    catalogStatus,
    availableAgents: availableAgentsOf(agentDetection.detections),
    scanningAgents: agentDetection.scanning,
    onAgentChange: (agent) => savePrefs({ ...prefs, agent }),
    onSelectionChange: (patch) =>
      savePrefs({
        ...prefs,
        agentSelections: {
          ...prefs.agentSelections,
          [prefs.agent]: { ...selection, ...patch },
        },
      }),
    reloadCatalog,
  };
  const promptRef = useRef<HTMLTextAreaElement>(null);

  // 尚无项目（点了「新建」或还没有任何项目），或新建草稿且尚无消息：对话栏展示欢迎区（与原型 homeView 一致）
  const freshDraft = current === null || (!!current.draft && !current.generated && chat.messages.length === 0);

  // 三栏宽度：始终横向排布，不随窗口变窄切换为上下布局
  const rowRef = useRef<HTMLDivElement>(null);
  const columns = useColumnWidths(rowRef);
  const sidebarFixed = columns.widths.sidebar !== null;
  const chatFixed = columns.widths.chat !== null;

  // 监听整行实际宽度：空间不足以同时容纳项目栏、对话栏最小宽度与画布栏最小宽度时，直接隐藏左侧项目栏
  const [rowWidth, setRowWidth] = useState(0);
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const update = () => setRowWidth(row.getBoundingClientRect().width);
    update();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(row);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);
  const sidebarWidth = sidebarFixed
    ? (columns.widths.sidebar ?? COLUMN_LIMITS.sidebarMin)
    : defaultSidebarWidth(rowWidth);
  // 普通对话只展示对话区；原型模式才展示右侧画布与设计文件工作区；「全部项目」页占满主区
  const showCanvas = !showAllProjects && current !== null && chatMode === "prototype";

  // 窗口过窄或剩余空间不足时自动隐藏；拖窄到收起阈值或点顶部按钮时手动隐藏
  // 普通对话模式没有画布栏，不要求给画布留出最小宽度
  const canvasNeed = showCanvas ? COLUMN_LIMITS.canvasMin : 0;
  const sidebarAutoHidden =
    rowWidth > 0 &&
    (rowWidth <= SIDEBAR_AUTO_HIDE_WIDTH ||
      rowWidth + 1 < sidebarWidth + COLUMN_LIMITS.chatMin + canvasNeed + 2);
  // 顶部按钮可在窄窗口把自动隐藏的项目栏临时展开；回到宽窗口后清除该临时状态
  const [sidebarForcedOpen, setSidebarForcedOpen] = useState(false);
  useEffect(() => {
    if (!sidebarAutoHidden) setSidebarForcedOpen(false);
  }, [sidebarAutoHidden]);
  const hideSidebar = columns.sidebarCollapsed || (sidebarAutoHidden && !sidebarForcedOpen);
  // 自动隐藏后在窄窗口临时展开：项目栏以左侧浮层显示，不挤压对话与画布
  const sidebarOverlay = sidebarAutoHidden && sidebarForcedOpen;
  const toggleSidebar = () => {
    if (hideSidebar) {
      columns.expandSidebar();
      if (sidebarAutoHidden) setSidebarForcedOpen(true);
    } else {
      columns.collapseSidebar();
      setSidebarForcedOpen(false);
    }
  };

  // 对话栏最小宽度：不被压缩到输入框工具栏放不下
  const chatColumnStyle = chatFixed
    ? {
        flex: `0 0 ${Math.max(columns.widths.chat ?? COLUMN_LIMITS.chatMin, COLUMN_LIMITS.chatMin)}px`,
        minWidth: COLUMN_LIMITS.chatMin,
      }
    : { minWidth: COLUMN_LIMITS.chatMin };

  // 生成期间允许切换项目：运行在后端按项目隔离，切走的项目会在后台继续输出（与 OpenDesign 一致）
  const handleSelect = (id: string) => {
    projects.select(id);
    setPendingLinkedContexts([]);
    setShowAllProjects(false);
    if (sidebarOverlay) setSidebarForcedOpen(false);
  };

  // 新建：只进入欢迎区，不写库；项目在第一次发送时才创建（与 OpenDesign 一致）
  const handleCreate = () => {
    projects.startNew();
    setPendingLinkedContexts([]);
    setShowAllProjects(false);
  };

  // 项目更多操作：生成中不再禁用（删除正在生成的项目时后端会先取消其运行）
  const handleRename = async (id: string, name: string) => {
    try {
      if (await projects.rename(id, name)) toast.show("已重命名");
    } catch (err) {
      console.error("[projects] 重命名失败：", err);
      toast.show("重命名失败");
    }
  };

  const handleDuplicate = async (id: string) => {
    try {
      const copy = await projects.duplicate(id);
      toast.show(`已复制为「${copy.name}」`);
    } catch (err) {
      console.error("[projects] 复制项目失败：", err);
      toast.show("复制项目失败");
    }
  };

  // 项目栏「复制项目」：复制后切换到新项目（对齐 OpenDesign）
  const handleDuplicateFromPanel = async (id: string) => {
    try {
      const copy = await projects.duplicate(id, { select: true });
      setPendingLinkedContexts([]);
      toast.show(`已复制为「${copy.name}」`);
    } catch (err) {
      console.error("[projects] 复制项目失败：", err);
      toast.show("复制项目失败");
    }
  };

  // 项目栏「项目目录」：切换 baseDir（外部文件夹）或恢复默认托管目录
  const handleChangeBaseDir = async (id: string, baseDir: string | null) => {
    try {
      const record = await projects.setBaseDir(id, baseDir);
      const label = record.metadata.baseDir?.split(/[/\\]/).filter(Boolean).pop();
      toast.show(baseDir ? `项目目录已切换：${label ?? baseDir}` : "已恢复默认项目目录");
    } catch (err) {
      console.error("[projects] 切换项目目录失败：", err);
      toast.show(`切换项目目录失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 项目栏「基于此项目创建设计系统」：打开设计系统创建弹窗（收集字段后再复制项目并生成）
  const handleCreateDesignSystem = (id: string) => {
    const source = projects.projects.find((p) => p.id === id);
    if (!source) return;
    setDesignSystemCreateProject(source);
  };

  // 创建设计系统：复制源项目 → 采集本地代码证据并生成提示词 → 发起原型生成 → 自动审计，未通过时追加修复轮
  const handleSubmitDesignSystem = async (
    input: Omit<DesignSystemInput, "projectId">,
  ): Promise<DesignSystemAudit> => {
    const source = designSystemCreateProject;
    if (!source) throw new Error("缺少源项目");
    const fallbackName = /设计系统|design system/i.test(source.name)
      ? source.name
      : `${source.name} 设计系统`;
    let copy;
    try {
      copy = await projects.duplicate(source.id, {
        name: input.name?.trim() || fallbackName,
        select: true,
      });
    } catch (err) {
      console.error("[design-systems] 复制项目失败：", err);
      throw new Error("复制项目失败，无法创建设计系统");
    }
    setPendingLinkedContexts([]);
    const created = await createDesignSystem({ ...input, projectId: copy.id });
    await refreshDesignSystems();
    const sent = await chat.send(created.creationPrompt, {
      attachments: [],
      projectId: copy.id,
      mode: "prototype",
    });
    if (!sent) {
      throw new Error("设计系统生成失败（本轮未完成）");
    }
    projects.finishGeneration(copy.id, { kind: source.kind, name: copy.name });
    let audit = await auditDesignSystem(created.system.id);
    let fixRound = 0;
    while (!audit.ok && audit.errors.length > 0 && fixRound < 2) {
      fixRound += 1;
      const issues = audit.errors
        .map((issue) => `- [${issue.code}]${issue.path ? ` ${issue.path}:` : ""} ${issue.message}`)
        .join("\n");
      const fixPrompt = [
        `设计系统包审计未通过（第 ${fixRound} 轮修复）。请基于当前项目已有的 context/ 证据与已生成文件，逐项修复以下问题，不要询问问题：`,
        issues,
        "",
        "要求：保持与来源证据一致，不编造 tokens/资产/字体；补齐或同步所需文件、预览清单与文档；修复后用最终回复说明改动和仍需注意的限制。",
      ].join("\n");
      const fixed = await chat.send(fixPrompt, {
        attachments: [],
        projectId: copy.id,
        mode: "prototype",
      });
      if (!fixed) break;
      audit = await auditDesignSystem(created.system.id);
    }
    await refreshDesignSystems();
    toast.show(
      audit.ok
        ? `设计系统已生成并通过包审计：${created.system.name}`
        : `设计系统已生成，但包审计仍有 ${audit.errors.length} 个待修复项`,
    );
    return audit;
  };

  const handleBindDesignSystem = (id: string) => {
    const target = projects.projects.find((p) => p.id === id);
    if (target) setDesignSystemBindProject(target);
  };

  const handleSubmitBindDesignSystem = async (designSystemId: string | null) => {
    const target = designSystemBindProject;
    if (!target) return;
    await projects.setDesignSystemId(target.id, designSystemId);
    toast.show(designSystemId ? "已绑定设计系统" : "已解除设计系统绑定");
  };

  const handleDelete = async (id: string) => {
    const name = projects.projects.find((p) => p.id === id)?.name ?? "";
    try {
      await projects.remove(id);
      setQueuedSends((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      toast.show(`已删除「${name}」`);
    } catch (err) {
      console.error("[projects] 删除项目失败：", err);
      toast.show("删除项目失败");
    }
  };

  // 已有项目的发送：首轮成功后，草稿项目按内容命名并转为已生成（与原型一致）
  // 已发送消息上的文件卡：在当前项目的文件查看器中打开对应路径
  const handleOpenFile = (path: string) => {
    const pid = current?.id;
    if (!pid || !path) return;
    openFileNonceRef.current += 1;
    setOpenFileRequest({ projectId: pid, path, nonce: openFileNonceRef.current });
  };

  const handleSend = async (
    text: string,
    attachments: ChatAttachment[],
    commentAttachments: ChatCommentAttachment[] = [],
  ): Promise<boolean> => {
    const id = current?.id;
    if (!id) return false;
    // 生成中：输入区仍可发送，进入该项目自己的队列（C-12），等本轮结束后按顺序发出
    if (chat.busy) {
      enqueueQueuedSend(id, text, attachments, commentAttachments);
      return true;
    }
    const wasDraft = !!current?.draft;
    // 只发附件 / 评论时，项目名以附件名或评论目标为据
    const basis =
      text ||
      attachments.map((item) => item.name).join(" ") ||
      commentAttachments.map((item) => item.label).join(" ");
    // 普通对话项目不做原型类型识别，避免被归成移动端/幻灯片而误入原型预览；
    // 网站复刻固定为桌面落地页预览
    const kind: ProjectKind =
      current?.metadata.intent === "web-clone"
        ? "landing"
        : current?.mode === "prototype"
          ? detectKind(basis)
          : "landing";
    const name = makeProjectName(basis, kind);
    const ok = await chat.send(text, { attachments, commentAttachments });
    if (!ok) return false;
    projects.finishGeneration(id, { kind, name });
    if (wasDraft) toast.show(`已生成：${name}`);
    return true;
  };

  /**
   * 原型评论「发送到对话」：对齐 OpenDesign，每条评论各自成为一个任务，
   * 评论正文作为任务正文；空闲时立刻发出，运行中进入队列按顺序执行。
   */
  const handleSendCommentAttachments = (comments: ChatCommentAttachment[]) => {
    const id = current?.id;
    if (!id || comments.length === 0) return;
    for (const comment of comments) {
      const note = (comment.comment ?? "").trim();
      const taskAttachment: ChatCommentAttachment = {
        ...comment,
        comment: "",
        commentContext: "query",
      };
      // 评论附带的图片作为普通对话附件随任务发送，agent 才能读取图片
      const imageAttachments: ChatAttachment[] = (comment.imageAttachments ?? []).map((image) => ({
        path: image.path,
        name: image.name,
        kind: "image",
      }));
      enqueueQueuedSend(id, note || comment.label || "评论", imageAttachments, [taskAttachment]);
    }
    toast.show(
      chat.busy
        ? comments.length > 1
          ? `${comments.length} 条评论任务已加入队列`
          : "评论任务已加入队列"
        : comments.length > 1
          ? `正在发送 ${comments.length} 条评论任务`
          : "正在发送评论任务",
    );
  };

  // 队列行「引导对话」：优先把这条作为运行中引导追加到当前 CLI 进程（C-13，不中断当前回合）；
  // 无法引导（没有可写的运行中 stdin）时回退到把这条提到最前并停止当前回合后重发
  const handleSendQueuedNow = async (id: string) => {
    const pid = current?.id;
    if (!pid) return;
    const item = (queuedSends[pid] ?? []).find((candidate) => candidate.id === id);
    if (!item) return;
    if (chat.busy) {
      const steered = await chat.steer(item.text, item.attachments, item.commentAttachments);
      if (steered) {
        removeQueuedSend(pid, id);
        toast.show("已引导当前回合");
        return;
      }
    }
    setQueuedSends((prev) => {
      const list = prev[pid] ?? [];
      const queued = list.find((candidate) => candidate.id === id);
      if (!queued) return prev;
      return { ...prev, [pid]: [queued, ...list.filter((candidate) => candidate.id !== id)] };
    });
    if (chat.busy) chat.stop();
  };

  // 尚无项目时的首次发送：按文字（没有文字则按附件名）命名并创建草稿项目，保存附件后再发出第一条消息
  const handleStartProject = async (
    text: string,
    attachmentNames: string[],
    uploadPending: (projectId: string) => Promise<ChatAttachment[]>,
  ): Promise<boolean> => {
    if (chat.busy) return false;
    const basis = text || attachmentNames.join(" ");
    // 项目类型由首次发送时的发送模式决定：普通对话项目不做原型类型识别；
    // 网站复刻项目沿用原型流程并写入 intent 元数据（桌面落地页预览）
    const creatingWebClone = webClone;
    const kind: ProjectKind = creatingWebClone
      ? "landing"
      : chatMode === "prototype"
        ? detectKind(basis)
        : "landing";
    const name = makeProjectName(basis, kind);

    let project;
    try {
      project = await projects.createDraft(
        name,
        creatingWebClone ? "prototype" : chatMode,
        pendingLinkedContexts,
        creatingWebClone ? { intent: "web-clone", fidelity: "high-fidelity" } : {},
      );
    } catch (err) {
      console.error("[projects] 新建项目失败：", err);
      toast.show("新建项目失败");
      return false;
    }

    let attachments: ChatAttachment[];
    try {
      attachments = await uploadPending(project.id);
    } catch (err) {
      // 附件没能保存进项目：撤销刚建的草稿，文字与附件留在输入框里供重试
      console.error("[attachments] 附件保存失败：", err);
      await projects.discardDraft(project.id).catch((discardErr) => console.error("[projects] 撤销草稿失败：", discardErr));
      toast.show("附件保存失败，请重试");
      return false;
    }

    // 项目与附件都就绪：切入新项目，并在同一批更新中发出第一条消息
    projects.adopt(project);
    setPendingLinkedContexts([]);
    const ok = await chat.send(text, { attachments, projectId: project.id });
    // 发送失败时项目保留在列表中，对话里有可重试的错误卡片
    if (ok) {
      projects.finishGeneration(project.id, { kind, name });
      toast.show(`已生成：${name}`);
    }
    return true;
  };

  // 澄清问题表单提交：答案作为下一条用户消息走现有发送链路，不改项目名称与状态
  const handleFormSubmit = async (text: string): Promise<boolean> => {
    return await chat.send(text, { attachments: [] });
  };

  // 发送失败的用户消息重试（C-45）：沿用同一条用户消息；成功后与首轮一样命名草稿项目
  const handleResendFailed = async (message: ChatMessage) => {
    const id = current?.id;
    if (!id) return;
    const wasDraft = !!current?.draft;
    const basis = message.text || (message.attachments ?? []).map((item) => item.name).join(" ");
    const kind: ProjectKind =
      current?.metadata.intent === "web-clone"
        ? "landing"
        : current?.mode === "prototype"
          ? detectKind(basis)
          : "landing";
    const name = makeProjectName(basis, kind);
    const ok = await chat.resendFailed(message);
    if (!ok) return;
    projects.finishGeneration(id, { kind, name });
    if (wasDraft) toast.show(`已生成：${name}`);
  };

  // 重试：沿用上一条用户消息；成功后与首轮一样，草稿项目按这条内容命名并转为已生成
  const handleRetry = async () => {
    const id = current?.id;
    const user = [...chat.messages].reverse().find((m) => m.role === "user");
    if (!id || !user) return;
    const wasDraft = !!current?.draft;
    const kind: ProjectKind =
      current?.metadata.intent === "web-clone"
        ? "landing"
        : current?.mode === "prototype"
          ? detectKind(user.text)
          : "landing";
    const name = makeProjectName(user.text, kind);
    const ok = await chat.retry();
    if (!ok) return;
    projects.finishGeneration(id, { kind, name });
    if (wasDraft) toast.show(`已生成：${name}`);
  };

  return (
    <WorkspaceScopeContext.Provider value={workspace.readyWorkspaceId}>
    <div
      role="application"
      aria-label="Mainline：AI 设计工作台"
      className="flex h-full w-full flex-col overflow-hidden bg-white"
    >
      <header
        data-tauri-drag-region
        className={`flex h-11 flex-none select-none items-center gap-1.5 border-b border-border-soft bg-white pr-3 ${
          IS_MAC_TAURI ? "pl-[78px]" : "pl-3"
        }`}
      >
        <span data-tauri-drag-region className="text-[15px] font-bold tracking-[-.015em] text-fg">
          Mainline
        </span>
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={hideSidebar ? "展开项目列表" : "收起项目列表"}
          aria-expanded={!hideSidebar}
          title={hideSidebar ? "展开项目列表" : "收起项目列表"}
          className="relative inline-flex h-7 w-7 flex-none items-center justify-center rounded-md border-0 bg-transparent p-0 text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm hover:text-fg focus-visible:bg-surface-warm focus-visible:outline-none"
        >
          {/* 对齐 OpenDesign：侧栏展开显示左条图标，收起显示右条图标，双图标叠加淡入淡出切换 */}
          <span
            aria-hidden
            className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-[opacity,transform] ease-[cubic-bezier(.23,1,.32,1)] motion-reduce:transition-none ${
              hideSidebar ? "scale-90 opacity-0 duration-150" : "opacity-100 duration-200"
            }`}
          >
            <Icon name="layout-left" size={16} />
          </span>
          <span
            aria-hidden
            className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-[opacity,transform] ease-[cubic-bezier(.23,1,.32,1)] motion-reduce:transition-none ${
              hideSidebar ? "opacity-100 duration-200" : "scale-90 opacity-0 duration-150"
            }`}
          >
            <Icon name="layout-right" size={16} />
          </span>
        </button>
        <div className="ml-auto flex flex-none items-center">
          <GithubEntry />
        </div>
      </header>
      <div ref={rowRef} className="relative flex min-h-0 flex-[1_1_0px]">
        {/* 默认宽度与未拖动前的布局一致；拖动后改用保存的像素宽度；隐藏时整栏不展示 */}
        {!hideSidebar && (
          <>
            <div
              data-column="sidebar"
              style={
                sidebarOverlay
                  ? { width: sidebarWidth }
                  : sidebarFixed
                    ? { width: columns.widths.sidebar ?? undefined }
                    : undefined
              }
              className={
                sidebarOverlay
                  ? "absolute inset-y-0 left-0 z-20 flex min-w-0 flex-none shadow-[2px_0_12px_rgba(16,24,40,.12)]"
                  : sidebarFixed
                    ? "flex min-w-0 flex-none"
                    : "flex w-[268px] min-w-0 flex-none max-[1120px]:w-[232px]"
              }
            >
              <ProjectSidebar
                projects={projects.projects}
                activeId={projects.activeId}
                runningProjectIds={chat.runningIds}
                onSelect={handleSelect}
                onCreate={handleCreate}
                onRename={handleRename}
                onDuplicate={handleDuplicate}
                onDelete={handleDelete}
                workspaceSwitcher={<WorkspaceSwitcher workspace={workspace} />}
                onOpenAllProjects={() => setShowAllProjects(true)}
                allProjectsActive={showAllProjects}
                canShareToTeam={canShareToTeam}
                onRequestVisibilityChange={handleRequestVisibilityChange}
                footer={
                  <AccountEntry
                    prefs={prefs}
                    onChange={savePrefs}
                    updater={updater}
                    agentDetection={agentDetection}
                    auth={auth}
                    onResetWelcome={onResetWelcome}
                  />
                }
              />
            </div>
            {!sidebarOverlay && (
              <ColumnDivider
                kind="sidebar"
                label="调整项目栏宽度"
                active={columns.dragging === "sidebar"}
                handlers={columns.handlersFor("sidebar")}
              />
            )}
          </>
        )}
        <div
          data-column="chat"
          style={showCanvas ? chatColumnStyle : undefined}
          className={chatFixed && showCanvas ? "flex min-w-0 flex-none" : "flex min-w-0 flex-[1_1_0px]"}
        >
          {showAllProjects ? (
            <AllProjectsPage
              projects={projects.projects}
              teamCollectionAvailable={workspaceHasCloudIdentity}
              canShareToTeam={canShareToTeam}
              creatorName={profile.name}
              onOpen={handleSelect}
              onRename={handleRename}
              onDuplicate={handleDuplicate}
              onDelete={handleDelete}
              onRequestVisibilityChange={handleRequestVisibilityChange}
            />
          ) : (
          <ChatPane
            projectId={current?.id ?? null}
            messages={chat.messages}
            thinking={chat.thinking}
            reasoning={chat.reasoning}
            fresh={freshDraft}
            canSend={!chat.busy}
            busy={chat.busy}
            textareaRef={promptRef}
            onSend={handleSend}
            onQueue={(text, attachments, commentAttachments) => {
              const id = current?.id;
              if (id) enqueueQueuedSend(id, text, attachments, commentAttachments);
            }}
            onStartProject={handleStartProject}
            onStop={chat.stop}
            onRetry={handleRetry}
            queued={current ? (queuedSends[current.id] ?? []) : []}
            onRemoveQueued={(id) => {
              if (current) removeQueuedSend(current.id, id);
            }}
            onSendQueuedNow={(id) => void handleSendQueuedNow(id)}
            onSubmitQuestionForm={handleFormSubmit}
            notify={toast.show}
            agentControl={agentControl}
            workingDir={workingDir}
            chatMode={chatMode}
            onChatModeChange={setChatMode}
            webClone={webClone}
            onWebCloneChange={setWebClone}
            activeFileContext={current ? (activeFileContexts[current.id] ?? null) : null}
            onOpenFile={handleOpenFile}
            onResendFailed={handleResendFailed}
            onFeedback={chat.setFeedback}
            />
          )}
          </div>
        {showCanvas && (
          <>
            <ColumnDivider
              kind="canvas"
              label="调整对话栏宽度"
              active={columns.dragging === "canvas"}
              handlers={columns.handlersFor("canvas")}
            />
            <CanvasPanel
              project={projects.current}
              prefs={prefs}
              onSelectDevice={projects.setDevice}
              notify={toast.show}
              artifactRevision={artifactRevisions[projects.current?.id ?? ""] ?? 0}
              running={!!projects.current && chat.runningIds.has(projects.current.id)}
              messages={chat.messages}
              prototypeFlow={chatMode === "prototype"}
              designSystems={designSystems}
              onCreateDesignSystem={handleCreateDesignSystem}
              onBindDesignSystem={handleBindDesignSystem}
              onDuplicateProject={handleDuplicateFromPanel}
              onChangeBaseDir={handleChangeBaseDir}
              onActiveFileChange={handleActiveFileChange}
              openFileRequest={openFileRequest}
              onSendCommentAttachments={handleSendCommentAttachments}
              auth={auth}
            />
          </>
        )}
      </div>
      <MoveToTeamConfirmDialog
        project={moveTarget?.project ?? null}
        action={moveTarget?.action ?? "to-team"}
        onClose={() => setMoveTarget(null)}
        onConfirm={() => {
          const target = moveTarget;
          setMoveTarget(null);
          if (target) void applyVisibilityChange(target.project.id, target.action);
        }}
      />
      <DesignSystemCreateDialog
        open={designSystemCreateProject !== null}
        sourceProjectName={designSystemCreateProject?.name ?? ""}
        onClose={() => setDesignSystemCreateProject(null)}
        onSubmit={handleSubmitDesignSystem}
      />
      <DesignSystemBindDialog
        open={designSystemBindProject !== null}
        projectName={designSystemBindProject?.name ?? ""}
        currentId={designSystemBindProject?.metadata.designSystemId ?? null}
        systems={designSystems}
        onClose={() => setDesignSystemBindProject(null)}
        onBind={handleSubmitBindDesignSystem}
      />
      <Toast message={toast.message} visible={toast.visible} />
      <UpdateDialog
        open={updater.dialogOpen}
        phase={updater.phase}
        info={updater.updateInfo}
        error={updater.dialogError}
        onInstall={() => void updater.install()}
        onDismiss={updater.dismiss}
      />
    </div>
    </WorkspaceScopeContext.Provider>
  );
}

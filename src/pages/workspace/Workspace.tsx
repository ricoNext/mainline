import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Toast } from "../../components/Toast";
import { UpdateDialog } from "../../components/UpdateDialog";
import { GithubEntry } from "../../components/GithubEntry";
import { validateLinkedDirs } from "../../daemon/api";
import { detectKind, makeProjectName } from "../../data";
import { Icon } from "../../icons";
import type { AgentControl } from "../../components/AgentPicker";
import { useAgentCatalog, resolveSelection } from "../../hooks/useAgentCatalog";
import { useChat } from "../../hooks/useChat";
import { COLUMN_LIMITS, defaultSidebarWidth, useColumnWidths } from "../../hooks/useColumnWidths";
import { usePreferences } from "../../hooks/usePreferences";
import { useUpdater } from "../../hooks/useUpdater";
import { useProjects } from "../../hooks/useProjects";
import { useToast } from "../../hooks/useToast";
import type { ChatAttachment, ChatMode, ProjectKind, ProjectMetadata } from "../../types";
import { CanvasPanel } from "./canvas/CanvasPanel";
import { ColumnDivider } from "./ColumnDivider";
import { ChatPane } from "./chat/ChatPane";
import type { WorkingDirControl } from "./chat/WorkingDirPicker";
import { AccountEntry } from "./preferences/AccountEntry";
import { ProjectSidebar } from "./projects/ProjectSidebar";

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
export function Workspace() {
  const toast = useToast();
  const projects = useProjects({ onError: () => toast.show("项目保存失败，请检查本地数据库") });
  const { prefs, savePrefs } = usePreferences();
  const updater = useUpdater();

  // 启动 4 秒后静默检查一次更新；失败不打扰用户，设置页可随时手动检查
  const checkUpdate = updater.check;
  useEffect(() => {
    const timer = window.setTimeout(() => void checkUpdate("silent"), 4000);
    return () => window.clearTimeout(timer);
  }, [checkUpdate]);

  // 供应商控件：当前渠道的目录与选择（选择先对齐到目录，失效值回退为「默认」）
  const { catalog, status: catalogStatus } = useAgentCatalog(prefs.agent);
  const selection = resolveSelection(catalog, prefs.agentSelections[prefs.agent]);

  // 发送模式：输入区的「原型」开关，欢迎区与对话区共用同一份状态
  const [chatMode, setChatMode] = useState<ChatMode>("chat");
  // 切换项目时，发送模式对齐该项目的类型（原型项目默认原型模式，普通对话项目默认普通对话）；
  // 同一项目内用户仍可手动切换，切换不会改动项目类型
  const activeProjectMode = projects.current?.mode;
  useEffect(() => {
    setChatMode(activeProjectMode ?? "chat");
  }, [projects.activeId, activeProjectMode]);

  // 产物版本：每个项目在一轮结束且有文件新增或改动时递增，画布据此重新加载原型
  const [artifactRevisions, setArtifactRevisions] = useState<Record<string, number>>({});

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
    // 运行开始 / 结束（含重新接入进行中的回合）后刷新项目列表的「生成中」标记
    onRunChange: () => {
      void projects.syncRunning();
    },
  });

  const current = projects.current;

  // 尚无项目时选好的工作目录与原型元数据先留在本地草稿，首次发送创建项目时一并写入
  const [pendingLinkedDirs, setPendingLinkedDirs] = useState<string[]>([]);
  const [pendingMetadata, setPendingMetadata] = useState<ProjectMetadata>({});
  const workingDir: WorkingDirControl = current
    ? {
        dirs: current.linkedDirs,
        disabled: false,
        onChange: async (dirs) => {
          await projects.setLinkedDirs(current.id, dirs);
        },
      }
    : {
        dirs: pendingLinkedDirs,
        disabled: false,
        onChange: async (dirs) => {
          setPendingLinkedDirs(await validateLinkedDirs(dirs));
        },
      };

  const agentControl: AgentControl = {
    agent: prefs.agent,
    selection,
    catalog,
    catalogStatus,
    onAgentChange: (agent) => savePrefs({ ...prefs, agent }),
    onSelectionChange: (patch) =>
      savePrefs({
        ...prefs,
        agentSelections: {
          ...prefs.agentSelections,
          [prefs.agent]: { ...selection, ...patch },
        },
      }),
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
  // 普通对话项目没有原型画布：不渲染中间分隔线与画布栏，对话栏占满剩余宽度
  const showCanvas = current !== null && current.mode === "prototype";

  // 窗口过窄或剩余空间不足时自动隐藏；拖窄到收起阈值或点顶部按钮时手动隐藏
  // 普通对话项目没有画布栏，不要求给画布留出最小宽度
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
    setPendingLinkedDirs([]);
    if (sidebarOverlay) setSidebarForcedOpen(false);
  };

  // 新建：只进入欢迎区，不写库；项目在第一次发送时才创建（与 OpenDesign 一致）
  const handleCreate = () => {
    projects.startNew();
    setPendingLinkedDirs([]);
    setPendingMetadata({});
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
      setPendingLinkedDirs([]);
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

  // 项目栏「基于此项目创建设计系统」：复制源项目文件，并在副本中自动发起设计系统生成
  const handleCreateDesignSystem = async (id: string) => {
    const source = projects.projects.find((p) => p.id === id);
    if (!source) return;
    const name = /设计系统|design system/i.test(source.name)
      ? source.name
      : `${source.name} 设计系统`;
    let copy;
    try {
      copy = await projects.duplicate(id, { name, select: true });
    } catch (err) {
      console.error("[projects] 创建设计系统项目失败：", err);
      toast.show("创建设计系统失败");
      return;
    }
    setPendingLinkedDirs([]);
    const prompt = [
      `基于当前工作目录中已复制的「${source.name}」项目文件，创建一套完整的设计系统。`,
      "请先阅读现有文件，提炼真实的视觉语言、颜色、字体、间距、组件、交互模式和文案语气。",
      "直接开始生成，不要询问澄清问题。",
      "输出包括：DESIGN.md（产品背景、视觉基础、颜色、字体、间距、布局、组件、动效、语气与反模式）、可复用的设计 tokens（CSS 变量）、组件规范和必要的预览文件。",
      "尽量复用源项目中的真实素材与组件实现，不要把内容替换成占位文本。",
    ].join("\n");
    const ok = await chat.send(prompt, { attachments: [], projectId: copy.id });
    if (ok) {
      projects.finishGeneration(copy.id, { kind: source.kind, name: copy.name });
      toast.show(`已创建「${copy.name}」`);
    } else {
      toast.show("设计系统生成失败");
    }
  };

  const handleDelete = async (id: string) => {
    const name = projects.projects.find((p) => p.id === id)?.name ?? "";
    try {
      await projects.remove(id);
      toast.show(`已删除「${name}」`);
    } catch (err) {
      console.error("[projects] 删除项目失败：", err);
      toast.show("删除项目失败");
    }
  };

  // 已有项目的发送：首轮成功后，草稿项目按内容命名并转为已生成（与原型一致）
  const handleSend = async (text: string, attachments: ChatAttachment[]): Promise<boolean> => {
    const id = current?.id;
    if (!id) return false;
    const wasDraft = !!current?.draft;
    // 只发附件时，项目名以附件名为依据
    const basis = text || attachments.map((item) => item.name).join(" ");
    // 普通对话项目不做原型类型识别，避免被归成移动端/幻灯片而误入原型预览
    const kind: ProjectKind = current?.mode === "prototype" ? detectKind(basis) : "landing";
    const name = makeProjectName(basis, kind);
    const ok = await chat.send(text, { attachments });
    if (!ok) return false;
    projects.finishGeneration(id, { kind, name });
    if (wasDraft) toast.show(`已生成：${name}`);
    return true;
  };

  // 尚无项目时的首次发送：按文字（没有文字则按附件名）命名并创建草稿项目，保存附件后再发出第一条消息
  const handleStartProject = async (
    text: string,
    attachmentNames: string[],
    uploadPending: (projectId: string) => Promise<ChatAttachment[]>,
  ): Promise<boolean> => {
    if (chat.busy) return false;
    const basis = text || attachmentNames.join(" ");
    // 项目类型由首次发送时的发送模式决定：普通对话项目不做原型类型识别
    const kind: ProjectKind = chatMode === "prototype" ? detectKind(basis) : "landing";
    const name = makeProjectName(basis, kind);
    const metadata = chatMode === "prototype" ? pendingMetadata : {};

    let project;
    try {
      project = await projects.createDraft(name, chatMode, pendingLinkedDirs, metadata);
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
    setPendingLinkedDirs([]);
    setPendingMetadata({});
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

  // 重试：沿用上一条用户消息；成功后与首轮一样，草稿项目按这条内容命名并转为已生成
  const handleRetry = async () => {
    const id = current?.id;
    const user = [...chat.messages].reverse().find((m) => m.role === "user");
    if (!id || !user) return;
    const wasDraft = !!current?.draft;
    const kind: ProjectKind = current?.mode === "prototype" ? detectKind(user.text) : "landing";
    const name = makeProjectName(user.text, kind);
    const ok = await chat.retry();
    if (!ok) return;
    projects.finishGeneration(id, { kind, name });
    if (wasDraft) toast.show(`已生成：${name}`);
  };

  return (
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
          className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-md border-0 bg-transparent p-0 text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm hover:text-fg focus-visible:bg-surface-warm focus-visible:outline-none"
        >
          <Icon name="layout" size={16} />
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
                footer={<AccountEntry prefs={prefs} onChange={savePrefs} updater={updater} />}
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
            onStartProject={handleStartProject}
            onStop={chat.stop}
            onRetry={handleRetry}
            onSubmitQuestionForm={handleFormSubmit}
            notify={toast.show}
            agentControl={agentControl}
            workingDir={workingDir}
            chatMode={chatMode}
            onChatModeChange={setChatMode}
            prototypeMetadata={pendingMetadata}
            onPrototypeMetadataChange={setPendingMetadata}
            />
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
              onCreateDesignSystem={handleCreateDesignSystem}
              onDuplicateProject={handleDuplicateFromPanel}
              onChangeBaseDir={handleChangeBaseDir}
            />
          </>
        )}
      </div>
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
  );
}

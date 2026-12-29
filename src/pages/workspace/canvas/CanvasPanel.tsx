import { useEffect, useMemo, useRef, useState } from "react";
import { importAttachmentPaths, prototypeFileDelete, prototypeFileRename } from "../../../daemon/api";
import type { DesignSystemRecord, PrototypeFile } from "../../../daemon/api";
import { previewCommentToAttachment, stageCommentDraft } from "../../../comments";
import { contextAttachmentFor, stageAttachmentFiles, stageContextAttachment } from "../../../hooks/useAttachments";
import type { CloudAuthControl } from "../../../hooks/useAuth";
import type {
  CanvasMode,
  ChatAttachment,
  ChatCommentAttachment,
  ChatMessage,
  Device,
  Prefs,
  PreviewComment,
  Project,
} from "../../../types";
import { CanvasFrame } from "./CanvasFrame";
import { CanvasFileActions, CanvasToolbar } from "./CanvasToolbar";
import { CommentLayer } from "./CommentLayer";
import { CommentSidePanel } from "./CommentSidePanel";
import { PreviewDrawOverlay } from "./PreviewDrawOverlay";
import { usePreviewComments } from "./usePreviewComments";
import { DesignFiles } from "./DesignFiles";
import { ExportDialog } from "./ExportDialog";
import { PrototypePresent, type PresentMode } from "./PresentView";
import { capturePreviewScreenshot } from "./screenshot";
import { usePrototypeProject, type PrototypeArtifactInfo } from "./PrototypeView";
import { VersionHistoryPanel } from "./VersionHistoryPanel";
import { DESIGN_FILES_TAB, WorkspaceTabs } from "./WorkspaceTabs";
import { runSteps, turnInProduction, turnStartedAt, writtenThisTurn } from "./prototypeRun";

export interface OpenFileRequest {
  projectId: string;
  /** 要打开的文件相对路径（消息附件卡点击，C-37） */
  path: string;
  /** 每次请求递增，允许重复打开同一个已关闭的标签 */
  nonce: number;
}

interface CanvasPanelProps {
  project: Project | null;
  prefs: Prefs;
  onSelectDevice: (device: Device) => void;
  /** 由页面提供的提示能力（不直接依赖 Toast 实现） */
  notify: (message: string) => void;
  /** 当前项目的产物版本：每轮结束时产物有变化就递增，预览据此重新加载 */
  artifactRevision: number;
  /** 当前项目是否有进行中的回合（草稿首轮也显示画布） */
  running: boolean;
  /** 当前项目的对话消息：推导本轮步骤与开始时刻 */
  messages: ChatMessage[];
  /** 本次发送是否处于原型模式：用于在规划轮显示「正在规划原型」阶段文案 */
  prototypeFlow: boolean;
  /** 基于当前项目创建设计系统 */
  onCreateDesignSystem?: (projectId: string) => Promise<void> | void;
  /** 设计系统列表：项目菜单展示当前绑定名称与绑定弹窗 */
  designSystems?: DesignSystemRecord[];
  /** 为当前项目绑定 / 解绑设计系统 */
  onBindDesignSystem?: (projectId: string) => Promise<void> | void;
  /** 复制当前项目 */
  onDuplicateProject?: (projectId: string) => Promise<void> | void;
  /** 切换项目主目录 baseDir */
  onChangeBaseDir?: (projectId: string, baseDir: string | null) => Promise<void> | void;
  /** 当前标签对应的打开文件变化（C-40：作为下一条消息的自动上下文） */
  onActiveFileChange?: (projectId: string, file: ChatAttachment | null) => void;
  /** 来自消息附件卡的打开文件请求（C-37） */
  openFileRequest?: OpenFileRequest | null;
  /** 把评论附件作为独立任务发到对话（对齐 OpenDesign 的评论发送） */
  onSendCommentAttachments?: (comments: ChatCommentAttachment[]) => void;
  /** 云端登录状态控制（分享面板用） */
  auth: CloudAuthControl;
}

const WORKSPACE_TABS_PREFIX = "mainline.workspaceTabs.";
const WORKSPACE_TABS_VERSION = 2;

interface SavedWorkspaceTabs {
  open: string[];
  active: string;
  /** 旧版本未写入版本号：用于忽略旧版自动打开 brand-spec.md 等中间文件留下的标签状态 */
  legacy?: boolean;
}

function readSavedTabs(projectId: string): SavedWorkspaceTabs | null {
  try {
    const raw = window.localStorage.getItem(`${WORKSPACE_TABS_PREFIX}${projectId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedWorkspaceTabs> & { version?: number };
    if (!parsed || !Array.isArray(parsed.open)) return null;
    return {
      open: parsed.open.filter((item): item is string => typeof item === "string"),
      active: typeof parsed.active === "string" ? parsed.active : DESIGN_FILES_TAB,
      legacy: parsed.version !== WORKSPACE_TABS_VERSION,
    };
  } catch {
    return null;
  }
}

/**
 * 画布面板：Workspace Tabs + Design Files 文件管理面板 + 文件查看器。
 * 展示方式对齐 OpenDesign：固定的 Design Files 标签页、可打开/关闭/拖拽排序的文件标签，
 * 以及 Design Files 内部的目录面包屑、分组文件列表与文件操作。
 */
export function CanvasPanel({
  project: current,
  prefs,
  onSelectDevice,
  notify,
  artifactRevision,
  running,
  messages,
  prototypeFlow,
  designSystems,
  onCreateDesignSystem,
  onBindDesignSystem,
  onDuplicateProject,
  onChangeBaseDir,
  onActiveFileChange,
  openFileRequest,
  onSendCommentAttachments,
  auth,
}: CanvasPanelProps) {
  const [mode, setMode] = useState<CanvasMode>("preview");
  const [exportOpen, setExportOpen] = useState(false);
  // 手动刷新的次数：与产物版本相加，两者都只增不减，任一变化都会触发重新加载
  const [refreshCount, setRefreshCount] = useState(0);
  // 预览缩放比例（百分比）：仅影响预览视图，切换项目时重置为 100
  const [zoom, setZoom] = useState(100);
  // 用户临时关掉构建预览回普通实时预览；每次新运行开始自动恢复
  const [buildingDismissed, setBuildingDismissed] = useState(false);
  // 演示视图：null 表示未演示，否则记录进入时选择的演示方式
  const [presentMode, setPresentMode] = useState<PresentMode | null>(null);
  // 历史版本浮动面板是否打开
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  // 原型注释：工具栏注释模式、评论侧栏与当前选中的评论
  const [commentMode, setCommentMode] = useState(false);
  const [commentsPanelOpen, setCommentsPanelOpen] = useState(false);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  // 标记（Draw / Mark）模式：与注释模式 / 评论侧栏互斥
  const [drawMode, setDrawMode] = useState(false);
  // 手动编辑模式：与注释 / 标记 / 评论侧栏 / 演示 / 历史版本互斥
  const [editMode, setEditMode] = useState(false);
  // 递增即请求编辑模式安全退出（先在编辑预览里 flush 未保存文本 / 样式）
  const [editExitRequest, setEditExitRequest] = useState(0);
  // 退出编辑后要继续执行的动作（切文件 / 切代码 / 打开评论等）
  const editAfterExitRef = useRef<(() => void) | null>(null);
  // 工作区标签页：固定首个 Design Files，其余为打开的文件
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<string>(DESIGN_FILES_TAB);

  const openFilesRef = useRef(openFiles);
  const activeTabRef = useRef(activeTab);
  const editModeRef = useRef(editMode);
  const screenshotBusyRef = useRef(false);
  const bootedProjectRef = useRef<string | null>(null);
  const savedTabsRef = useRef<SavedWorkspaceTabs | null>(null);
  openFilesRef.current = openFiles;
  activeTabRef.current = activeTab;
  editModeRef.current = editMode;

  const projectId = current?.id ?? null;
  const isPrototype = current?.mode === "prototype";
  const baseDir = current?.metadata?.baseDir ?? null;
  const revision = artifactRevision + refreshCount;
  const info = usePrototypeProject(
    projectId,
    revision,
    running && projectId !== null,
    current?.metadata?.entryFile ?? null,
    baseDir,
  );
  const files = useMemo(() => info?.files ?? [], [info]);
  const entry = info?.entry ?? null;
  const filesKey = useMemo(() => files.map((file) => file.relativePath).join("\n"), [files]);
  // 分享面板的本地 freshness 触发键：文件大小 / 修改时间或产物版本变化时重新计算
  const shareContentKey = useMemo(
    () => `${revision}|${files.map((file) => `${file.relativePath}:${file.size}:${file.mtimeMs}`).join("|")}`,
    [revision, files],
  );
  // 入口信息：保持旧组件使用的 PrototypeArtifactInfo 形状
  const artifact: PrototypeArtifactInfo | null | undefined = useMemo(() => {
    if (info === undefined) return undefined;
    if (!info || !entry) return null;
    return { ...entry, version: info.version };
  }, [info, entry]);

  // 切换项目或项目目录时重置标签页；仅切换项目时恢复该项目上次保存的标签状态
  const previousProjectRef = useRef<string | null>(null);
  const previousBaseDirRef = useRef<string | null>(null);
  useEffect(() => {
    const projectChanged = previousProjectRef.current !== projectId;
    const baseDirChanged = previousBaseDirRef.current !== baseDir;
    previousProjectRef.current = projectId;
    previousBaseDirRef.current = baseDir;
    bootedProjectRef.current = null;
    setOpenFiles([]);
    setActiveTab(DESIGN_FILES_TAB);
    if (!projectId) {
      savedTabsRef.current = null;
      return;
    }
    if (projectChanged) {
      savedTabsRef.current = readSavedTabs(projectId);
    } else if (baseDirChanged) {
      savedTabsRef.current = null;
    }
  }, [projectId, baseDir]);

  // 首次读到文件列表时恢复标签；之后文件列表变化时移除已不存在的标签
  useEffect(() => {
    if (!projectId || info === undefined) return;
    const exists = (path: string) => files.some((file) => file.relativePath === path);
    // 默认打开的是入口 HTML，没有 HTML 时停在 Design Files，不随便打开非预览文件
    const entryPath =
      entry?.relativePath && exists(entry.relativePath)
        ? entry.relativePath
        : files.find((file) => file.kind === "html")?.relativePath ??
          null;

    if (bootedProjectRef.current !== projectId) {
      const saved = savedTabsRef.current;
      // 首轮生成期间还没有文件：先停在 Design Files，等文件写出后再决定默认打开入口
      if (files.length === 0 && !saved) {
        if (openFilesRef.current.length > 0) setOpenFiles([]);
        if (activeTabRef.current !== DESIGN_FILES_TAB) setActiveTab(DESIGN_FILES_TAB);
        return;
      }
      const savedOpen = saved?.open.filter(exists) ?? [];
      const savedHasHtml = savedOpen.some(
        (path) => files.find((file) => file.relativePath === path)?.kind === "html",
      );
      // 生成早期可能只写出 brand-spec.md 等中间文件：不提前标记初始化完成，也不恢复旧的
      // 仅中间文件标签状态，先停在 Design Files，等入口 HTML 出现后再自动打开入口。
      if (!entryPath && !savedHasHtml && openFilesRef.current.filter(exists).length === 0) {
        savedTabsRef.current = null;
        setOpenFiles([]);
        setActiveTab(DESIGN_FILES_TAB);
        return;
      }
      bootedProjectRef.current = projectId;
      // 有保存状态但没有任何有效标签时，视为未保存过标签，回落到入口 HTML 默认打开
      let savedTabs = saved && savedOpen.length > 0 ? saved : null;
      if (
        savedTabs?.legacy &&
        !savedHasHtml &&
        savedTabs.active !== DESIGN_FILES_TAB &&
        entryPath
      ) {
        // 旧版本会把 brand-spec.md 等中间文件默认打开并保存为活动标签；已有入口 HTML 时忽略该遗留状态
        savedTabs = null;
      }
      if (savedTabs) {
        const open = savedOpen;
        let active = savedTabs.active;
        if (active !== DESIGN_FILES_TAB && !exists(active)) {
          active = open[0] ?? DESIGN_FILES_TAB;
        }
        if (active === DESIGN_FILES_TAB && entryPath && !open.includes(entryPath)) {
          // 恢复状态停在 Design Files 时，仍把入口 HTML 预打开在标签栏中
          open.push(entryPath);
        }
        if (active !== DESIGN_FILES_TAB && !open.includes(active)) open.unshift(active);
        setOpenFiles(open);
        setActiveTab(active);
      } else {
        // 上传后打开的标签可能先于文件列表更新：保留其中仍存在的路径
        const existingOpen = openFilesRef.current.filter(exists);
        const activeCandidate = activeTabRef.current;
        if (existingOpen.length > 0) {
          setOpenFiles(existingOpen);
          setActiveTab(
            activeCandidate !== DESIGN_FILES_TAB && existingOpen.includes(activeCandidate)
              ? activeCandidate
              : existingOpen[existingOpen.length - 1],
          );
        } else if (entryPath) {
          setOpenFiles([entryPath]);
          setActiveTab(entryPath);
        } else {
          setOpenFiles([]);
          setActiveTab(DESIGN_FILES_TAB);
        }
      }
      return;
    }

    const currentOpen = openFilesRef.current;
    const nextOpen = currentOpen.filter(exists);
    if (nextOpen.length !== currentOpen.length) setOpenFiles(nextOpen);
    const currentActive = activeTabRef.current;
    if (currentActive !== DESIGN_FILES_TAB && !exists(currentActive)) {
      const index = currentOpen.indexOf(currentActive);
      const neighbor =
        currentOpen.slice(index + 1).find(exists) ??
        [...currentOpen].reverse().find(exists) ??
        null;
      setActiveTab(neighbor ?? nextOpen[0] ?? DESIGN_FILES_TAB);
    }
    // filesKey 只在文件路径集合变化时更新；files 通过当前闭包读取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, info, filesKey, entry?.relativePath]);

  // 保存当前项目的标签状态
  useEffect(() => {
    if (!projectId || bootedProjectRef.current !== projectId) return;
    try {
      window.localStorage.setItem(
        `${WORKSPACE_TABS_PREFIX}${projectId}`,
        JSON.stringify({ version: WORKSPACE_TABS_VERSION, open: openFiles, active: activeTab }),
      );
    } catch {
      // 存储不可用时只影响下次打开时的标签恢复
    }
  }, [projectId, openFiles, activeTab]);

  const activeFile =
    activeTab !== DESIGN_FILES_TAB
      ? files.find((file) => file.relativePath === activeTab) ?? null
      : null;
  // 演示、版本、导出默认跟随当前查看器文件；在 Design Files 面板时回落到入口
  const workingFile =
    activeFile ??
    (entry ? files.find((file) => file.relativePath === entry.relativePath) ?? entry : null) ??
    files.find((file) => file.kind === "html") ??
    files[0] ??
    null;
  // 演示使用当前选中的 HTML；选中非 HTML 时回落到入口
  const presentFile = workingFile?.kind === "html" ? workingFile : entry ?? null;
  // 版本历史只对 HTML 文件提供
  const versionFile =
    workingFile?.kind === "html"
      ? workingFile
      : entry
        ? files.find((file) => file.relativePath === entry.relativePath) ?? entry
        : null;
  const commentFilePath = workingFile?.kind === "html" ? workingFile.relativePath : null;
  const previewComments = usePreviewComments(projectId, commentFilePath, prefs.profile);

  const steps = useMemo(() => runSteps(messages), [messages]);
  const startedAt = useMemo(() => turnStartedAt(messages), [messages]);
  const production = useMemo(() => turnInProduction(messages), [messages]);
  const phase = isPrototype && prototypeFlow && !production ? "planning" : "production";
  // 本轮写出的原型文件才进入构建预览；上一轮留下的旧页面不抢画布。
  // 普通对话项目只把工作区当文件查看器，不进入原型构建预览。
  const written =
    isPrototype && running && artifact != null && writtenThisTurn(artifact.mtimeMs, startedAt);
  const buildingPreview = isPrototype && written && !buildingDismissed;
  const building = buildingPreview && mode === "preview";

  const showCanvas = current !== null;

  // 当前打开的文件自动作为对话上下文（C-40）；只随当前项目活动标签变化。
  // 与 OpenDesign 对齐：仅当项目以外部文件夹作为目录（等价 importedFrom === "folder"）时生效
  const activeContext = useMemo(() => {
    if (!baseDir?.trim() || !activeFile) return null;
    const isImage = activeFile.kind === "image" || activeFile.mime.startsWith("image/");
    return contextAttachmentFor(activeFile.relativePath, {
      name: activeFile.name,
      kind: isImage ? "image" : "file",
      size: activeFile.size,
    });
  }, [baseDir, activeFile?.relativePath, activeFile?.name, activeFile?.kind, activeFile?.mime, activeFile?.size]);

  useEffect(() => {
    if (!projectId) return;
    onActiveFileChange?.(projectId, activeContext);
    return () => onActiveFileChange?.(projectId, null);
  }, [projectId, activeContext, onActiveFileChange]);

  // 附件卡点击打开文件（C-37）：等首次文件列表加载后定位，失败时提示
  const handledOpenRef = useRef<{ projectId: string; nonce: number } | null>(null);
  useEffect(() => {
    const request = openFileRequest;
    if (!request || !projectId || request.projectId !== projectId) return;
    const handled = handledOpenRef.current;
    if (handled && handled.projectId === request.projectId && handled.nonce === request.nonce) return;
    if (info === undefined) return;
    handledOpenRef.current = { projectId: request.projectId, nonce: request.nonce };
    const target = files.find((file) => file.relativePath === request.path);
    if (!target) {
      notify(`未找到文件：${request.path}`);
      return;
    }
    setOpenFiles((prev) => (prev.includes(request.path) ? prev : [...prev, request.path]));
    setActiveTab(request.path);
    // files 由 info 派生；filesKey 用来感知文件列表变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openFileRequest, projectId, info, filesKey, notify]);

  useEffect(() => {
    if (running) setBuildingDismissed(false);
  }, [projectId, running]);

  useEffect(() => {
    setPresentMode(null);
  }, [projectId]);
  useEffect(() => {
    setZoom(100);
  }, [projectId]);
  useEffect(() => {
    if (artifact == null) setPresentMode(null);
  }, [artifact]);

  useEffect(() => {
    setVersionHistoryOpen(false);
  }, [projectId]);
  useEffect(() => {
    setCommentMode(false);
    setCommentsPanelOpen(false);
    setSelectedCommentId(null);
    setDrawMode(false);
    editModeRef.current = false;
    setEditMode(false);
    setEditExitRequest(0);
    editAfterExitRef.current = null;
  }, [projectId]);
  useEffect(() => {
    setSelectedCommentId(null);
    setCommentMode(false);
    setDrawMode(false);
    editModeRef.current = false;
    setEditMode(false);
    setEditExitRequest(0);
    editAfterExitRef.current = null;
  }, [commentFilePath]);
  // 切到代码模式时退出标记与编辑
  useEffect(() => {
    if (mode === "code") {
      setDrawMode(false);
      editModeRef.current = false;
      setEditMode(false);
    }
  }, [mode]);
  useEffect(() => {
    if (artifact == null) setVersionHistoryOpen(false);
  }, [artifact]);
  useEffect(() => {
    if (activeTab === DESIGN_FILES_TAB) {
      setVersionHistoryOpen(false);
      setExportOpen(false);
    }
  }, [activeTab]);

  const applyOpenFileTab = (path: string) => {
    setOpenFiles((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActiveTab(path);
  };

  const requestEditExit = (after?: () => void) => {
    if (!editModeRef.current) {
      after?.();
      return;
    }
    editAfterExitRef.current = after ?? null;
    setEditExitRequest((count) => count + 1);
  };

  const handleEditExitComplete = () => {
    editModeRef.current = false;
    setEditMode(false);
    setEditExitRequest(0);
    const action = editAfterExitRef.current;
    editAfterExitRef.current = null;
    action?.();
  };

  const openFileTab = (path: string) => {
    if (editModeRef.current) {
      requestEditExit(() => applyOpenFileTab(path));
      return;
    }
    applyOpenFileTab(path);
  };

  const handleSelectTab = (tab: string) => {
    if (tab === DESIGN_FILES_TAB) {
      if (editModeRef.current) {
        requestEditExit(() => setActiveTab(DESIGN_FILES_TAB));
        return;
      }
      setActiveTab(DESIGN_FILES_TAB);
      return;
    }
    openFileTab(tab);
  };

  const handleOpenFile = (path: string) => {
    openFileTab(path);
  };

  const handleCloseTab = (file: string) => {
    const currentOpen = openFilesRef.current;
    const index = currentOpen.indexOf(file);
    if (index < 0) return;
    const applyClose = () => {
      const open = openFilesRef.current;
      const at = open.indexOf(file);
      if (at < 0) return;
      const nextOpen = open.filter((item) => item !== file);
      setOpenFiles(nextOpen);
      if (activeTabRef.current === file) {
        setActiveTab(nextOpen[at] ?? nextOpen[at - 1] ?? nextOpen[0] ?? DESIGN_FILES_TAB);
      }
    };
    if (editModeRef.current && activeTabRef.current === file) {
      requestEditExit(applyClose);
      return;
    }
    applyClose();
  };

  const handleReorderTabs = (from: string, to: string) => {
    const currentOpen = openFilesRef.current;
    const fromIndex = currentOpen.indexOf(from);
    if (fromIndex < 0 || from === to) return;
    const nextOpen = [...currentOpen];
    nextOpen.splice(fromIndex, 1);
    const targetIndex = nextOpen.indexOf(to);
    if (targetIndex < 0) return;
    nextOpen.splice(targetIndex, 0, from);
    setOpenFiles(nextOpen);
  };

  const handleVersionRestored = (version: { version: number }) => {
    setVersionHistoryOpen(false);
    setRefreshCount((count) => count + 1);
    notify(`已回退并生成版本 v${version.version}`);
  };

  const handlePresent = (mode: PresentMode) => {
    if (editModeRef.current) {
      requestEditExit(() => handlePresent(mode));
      return;
    }
    setDrawMode(false);
    setMode("preview");
    setPresentMode(mode);
  };

  const handleBuildingPreviewChange = (on: boolean) => {
    if (editModeRef.current && on) {
      requestEditExit(() => handleBuildingPreviewChange(on));
      return;
    }
    setBuildingDismissed(!on);
    if (on) {
      setDrawMode(false);
      setMode("preview");
    }
  };

  const handleRefresh = () => {
    if (editModeRef.current) {
      requestEditExit(() => handleRefresh());
      return;
    }
    setDrawMode(false);
    setMode("preview");
    setRefreshCount((count) => count + 1);
    notify("预览已刷新");
  };

  /** 预览截图发送到对话输入框：截取预览 iframe 的可见区域，放进输入区待发送托盘（不自动发送） */
  const handleScreenshotToChat = async () => {
    if (!current || screenshotBusyRef.current) return;
    screenshotBusyRef.current = true;
    const editActive = editModeRef.current;
    const editLayer = document.querySelector<HTMLElement>(".manual-edit-layer");
    const previousLayerVisibility = editLayer?.style.visibility ?? "";
    const waitFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    try {
      const iframe = document.querySelector<HTMLIFrameElement>("#frame iframe");
      if (!iframe) throw new Error("未找到预览画面");
      if (editActive) {
        // 截图前隐藏编辑面板与选中参考线，避免把编辑态 chrome 合进截图
        if (editLayer) editLayer.style.visibility = "hidden";
        iframe.contentWindow?.postMessage({ type: "od-edit-capture-chrome", hidden: true }, "*");
        await waitFrame();
        await waitFrame();
      }
      const file = await capturePreviewScreenshot(iframe);
      stageAttachmentFiles(current.id, [file]);
    } catch (err) {
      console.error("[prototype] 截图失败：", err);
      notify(`截图失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (editActive) {
        if (editLayer) editLayer.style.visibility = previousLayerVisibility;
        document
          .querySelector<HTMLIFrameElement>("#frame iframe")
          ?.contentWindow?.postMessage({ type: "od-edit-capture-chrome", hidden: false }, "*");
      }
      screenshotBusyRef.current = false;
    }
  };

  /** 发送评论到对话：优先按 OpenDesign 语义各自排队 / 发送；否则回退到输入区草稿。 */
  const handleSendCommentsToChat = (comments: PreviewComment[]) => {
    if (!current || comments.length === 0) return;
    if (onSendCommentAttachments) {
      onSendCommentAttachments(comments.map(previewCommentToAttachment));
      return;
    }
    for (const comment of comments) stageCommentDraft(current.id, comment);
    notify(comments.length > 1 ? `${comments.length} 条评论已加入对话输入区` : "评论已加入对话输入区");
  };

  const handleSendCommentToChat = (comment: PreviewComment) => {
    handleSendCommentsToChat([comment]);
  };

  /** 侧栏新建整页评论：没有选中画布元素时保存为 selector=html 的文件级评论。 */
  const handleCreateWholePageComment = async (note: string): Promise<boolean> => {
    if (!current || !commentFilePath) return false;
    try {
      await previewComments.save({
        filePath: commentFilePath,
        elementId: `file-comment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        selector: "html",
        label: workingFile?.name ?? commentFilePath,
        text: "",
        note,
        position: { x: 0, y: 0, width: 0, height: 0 },
        htmlHint: "",
        style: {},
      });
      notify("评论已保存");
      return true;
    } catch (err) {
      notify(`保存评论失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  const handleToggleCommentsPanel = () => {
    // 打开评论侧栏只是查看 / 管理评论，不自动进入注释点选模式；需要添加评论时再点工具栏「注释」
    const next = !commentsPanelOpen;
    if (next && editModeRef.current) {
      requestEditExit(() => {
        setDrawMode(false);
        setCommentsPanelOpen(true);
      });
      return;
    }
    if (next) setDrawMode(false);
    setCommentsPanelOpen(next);
  };

  const handleToggleComment = () => {
    const next = !commentMode;
    if (next && editModeRef.current) {
      requestEditExit(() => {
        setDrawMode(false);
        setCommentsPanelOpen(false);
        setSelectedCommentId(null);
        setCommentMode(true);
      });
      return;
    }
    if (next) {
      // 对齐 OpenDesign：注释与标记互斥，进入注释时关闭标记 / 评论侧栏与选中态
      setDrawMode(false);
      setCommentsPanelOpen(false);
      setSelectedCommentId(null);
    }
    setCommentMode(next);
  };

  const handleToggleDraw = () => {
    const next = !drawMode;
    if (next && editModeRef.current) {
      requestEditExit(() => {
        setCommentMode(false);
        setCommentsPanelOpen(false);
        setSelectedCommentId(null);
        setBuildingDismissed(true);
        setDrawMode(true);
      });
      return;
    }
    if (next) {
      // 对齐 OpenDesign：进入标记时关闭注释模式 / 评论侧栏与选中态
      setCommentMode(false);
      setCommentsPanelOpen(false);
      setSelectedCommentId(null);
      // 对齐 OpenDesign：进入标记时冻结当前预览，不让构建进度页替换正在标注的画面
      setBuildingDismissed(true);
    }
    setDrawMode(next);
  };

  const handleToggleEdit = () => {
    if (editModeRef.current) {
      requestEditExit();
      return;
    }
    // 编辑与注释 / 标记 / 评论侧栏 / 演示 / 历史版本互斥，并冻结构建预览
    editAfterExitRef.current = null;
    setCommentMode(false);
    setCommentsPanelOpen(false);
    setSelectedCommentId(null);
    setDrawMode(false);
    setPresentMode(null);
    setVersionHistoryOpen(false);
    setBuildingDismissed(true);
    setMode("preview");
    setEditExitRequest(0);
    editModeRef.current = true;
    setEditMode(true);
  };

  const handleDeleteComment = async (comment: PreviewComment) => {
    if (!current) return;
    if (typeof window !== "undefined" && !window.confirm("删除这条评论？")) return;
    try {
      await previewComments.remove(comment.id);
      if (selectedCommentId === comment.id) setSelectedCommentId(null);
      notify("评论已删除");
    } catch (err) {
      notify(`删除评论失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const withFilesError = async (task: () => Promise<void>, fallback: string) => {
    try {
      await task();
    } catch (err) {
      console.error(`[prototype] ${fallback}：`, err);
      notify(`${fallback}：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRenameFile = async (from: string, to: string) => {
    if (!current) return;
    await withFilesError(async () => {
      await prototypeFileRename(current.id, from, to);
      setOpenFiles((prev) => prev.map((item) => (item === from ? to : item)));
      if (activeTabRef.current === from) setActiveTab(to);
      setRefreshCount((count) => count + 1);
      notify(`已重命名为 ${to}`);
    }, "重命名失败");
  };

  const handleDeleteFile = async (path: string) => {
    if (!current) return;
    await withFilesError(async () => {
      await prototypeFileDelete(current.id, path);
      const currentOpen = openFilesRef.current;
      const index = currentOpen.indexOf(path);
      const nextOpen = currentOpen.filter((item) => item !== path);
      setOpenFiles(nextOpen);
      if (activeTabRef.current === path) {
        setActiveTab(nextOpen[index] ?? nextOpen[index - 1] ?? nextOpen[0] ?? DESIGN_FILES_TAB);
      }
      setRefreshCount((count) => count + 1);
      notify(`已删除 ${path}`);
    }, "删除文件失败");
  };

  // 文件面板上传到当前所在目录（C-43）：保存后刷新列表并打开最后上传的文件
  const handleUploadFiles = async (folder: string, paths: string[]) => {
    if (!current || paths.length === 0) return;
    const uploadProjectId = current.id;
    await withFilesError(async () => {
      const uploaded = await importAttachmentPaths(uploadProjectId, paths, folder || undefined);
      setRefreshCount((count) => count + 1);
      const last = uploaded[uploaded.length - 1];
      if (last) {
        setOpenFiles((prev) => (prev.includes(last.path) ? prev : [...prev, last.path]));
        setActiveTab(last.path);
      }
      if (uploaded.length > 0) {
        notify(`已上传 ${uploaded.length} 个文件${folder ? ` 到 ${folder}` : ""}`);
      }
    }, "上传文件失败");
  };

  const handleAddContext = (file: PrototypeFile) => {
    if (!current) return;
    const isImage = file.kind === "image" || file.mime.startsWith("image/");
    const attachment = contextAttachmentFor(file.relativePath, {
      name: file.name,
      kind: isImage ? "image" : "file",
      size: file.size,
    });
    stageContextAttachment({ ...attachment, projectId: current.id });
    notify(`已添加 ${file.name} 到对话上下文`);
  };

  const showDesignFiles =
    files.length > 0 && (activeTab === DESIGN_FILES_TAB || activeFile === null);
  const activeIsHtml = activeFile?.kind === "html";
  // 对齐 OpenDesign：这组 HTML 查看器操作只在当前活动文件是 HTML 时展示；
  // 图片、样式、脚本等其他文件使用各自的查看器，不展示演示/历史/导出/分享。
  const showPrimaryActions = activeIsHtml;
  // 预览/代码切换和设备切换只对 HTML 预览有意义；还没有文件时保留，方便查看生成状态
  const showViewControls = activeIsHtml || activeFile === null;

  // HTML 查看器专属操作（对齐 OpenDesign）：注入标签栏右侧，不是下方的独立工具栏
  const fileActions = showPrimaryActions ? (
    <CanvasFileActions
      projectId={current?.id ?? ""}
      presentAvailable={artifact != null}
      onPresent={handlePresent}
      versionsAvailable={versionFile != null}
      versionsOpen={versionHistoryOpen}
      onToggleVersions={() => {
        if (!versionFile) return;
        if (editModeRef.current) {
          requestEditExit(() => setVersionHistoryOpen(true));
          return;
        }
        setVersionHistoryOpen((open) => !open);
      }}
      shareFilePath={activeFile?.kind === "html" ? activeFile.relativePath : null}
      shareContentKey={shareContentKey}
      shareStreaming={running}
      auth={auth}
    />
  ) : null;

  const handleModeChange = (next: CanvasMode) => {
    if (editModeRef.current) {
      requestEditExit(() => {
        if (next === "code") setDrawMode(false);
        setMode(next);
      });
      return;
    }
    if (next === "code") setDrawMode(false);
    setMode(next);
  };

  const toolbar = current ? (
    <CanvasToolbar
      project={current}
      mode={mode}
      onModeChange={handleModeChange}
      onSelectDevice={onSelectDevice}
      onRefresh={handleRefresh}
      buildingAvailable={written}
      buildingPreview={buildingPreview}
      onBuildingPreviewChange={handleBuildingPreviewChange}
      showViewControls={showViewControls}
      zoom={zoom}
      onZoomChange={setZoom}
      onScreenshot={workingFile?.kind === "html" ? () => void handleScreenshotToChat() : undefined}
      commentMode={commentMode}
      onToggleComment={workingFile?.kind === "html" ? handleToggleComment : undefined}
      drawMode={drawMode}
      onToggleDraw={workingFile?.kind === "html" ? handleToggleDraw : undefined}
      editMode={editMode}
      onToggleEdit={workingFile?.kind === "html" ? handleToggleEdit : undefined}
      commentCount={previewComments.comments.filter((comment) => comment.status === "open").length}
      commentsPanelOpen={commentsPanelOpen}
      onToggleCommentsPanel={workingFile?.kind === "html" ? handleToggleCommentsPanel : undefined}
    />
  ) : null;

  return (
    <>
      {showCanvas && current ? (
        <section
          id="canvasPanel"
          aria-label="实时预览"
          className="flex min-w-0 flex-[1.12_1_0] flex-col bg-surface-canvas"
        >
          {files.length > 0 ? (
            <>
              <WorkspaceTabs
                files={files}
                openFiles={openFiles}
                activeTab={activeTab}
                onSelectTab={handleSelectTab}
                onCloseTab={handleCloseTab}
                onOpenFile={handleOpenFile}
                onReorderTabs={handleReorderTabs}
                actions={fileActions}
              />
              {showDesignFiles ? (
                <DesignFiles
                  projectId={current.id}
                  baseDir={baseDir}
                  files={files}
                  openFiles={openFiles}
                  entryFile={entry?.relativePath ?? null}
                  onOpen={handleOpenFile}
                  onRename={handleRenameFile}
                  onDelete={handleDeleteFile}
                  onUpload={handleUploadFiles}
                  onAddContext={handleAddContext}
                  notify={notify}
                  onCreateDesignSystem={() => onCreateDesignSystem?.(current.id)}
                  onBindDesignSystem={() => onBindDesignSystem?.(current.id)}
                  designSystemName={designSystems?.find((system) => system.id === current.metadata?.designSystemId)?.name ?? null}
                  onDuplicateProject={() => onDuplicateProject?.(current.id)}
                  onChangeBaseDir={(next) => onChangeBaseDir?.(current.id, next)}
                />
              ) : (
                <>
                  {activeIsHtml ? toolbar : null}
                  <div className="flex min-h-0 min-w-0 flex-[1_1_0px]">
                    <CanvasFrame
                      project={current}
                      mode={mode}
                      revision={revision}
                      artifact={artifact}
                      files={files}
                      activeFile={activeFile?.relativePath ?? null}
                      running={running}
                      building={building}
                      steps={steps}
                      phase={phase}
                      zoom={zoom}
                      drawActive={drawMode && mode === "preview"}
                      editActive={editMode && mode === "preview"}
                      editExitRequest={editExitRequest}
                      onEditExit={handleEditExitComplete}
                      onEditSaved={() => setRefreshCount((count) => count + 1)}
                      onEditScreenshot={() => void handleScreenshotToChat()}
                      overlay={
                        mode === "preview" && !editMode && commentFilePath && workingFile?.kind === "html" ? (
                          <>
                            <CommentLayer
                              key={commentFilePath}
                              projectId={current.id}
                              filePath={commentFilePath}
                              frameKey={`${revision}:${workingFile.path}`}
                              comments={previewComments.comments}
                              commentMode={commentMode}
                              selectedId={selectedCommentId}
                              onSelectedIdChange={setSelectedCommentId}
                              profile={prefs.profile}
                              showSavedPins={commentsPanelOpen}
                              onSave={previewComments.save}
                              onDelete={previewComments.remove}
                              onSend={handleSendCommentToChat}
                              onExitCommentMode={() => setCommentMode(false)}
                              onEnterCommentMode={() => setCommentMode(true)}
                              onOpenPanel={() => setCommentsPanelOpen(true)}
                              notify={notify}
                            />
                            <PreviewDrawOverlay
                              key={`draw-${commentFilePath}`}
                              active={drawMode && mode === "preview"}
                              onActiveChange={setDrawMode}
                              projectId={current.id}
                              filePath={commentFilePath}
                              captureTarget={null}
                              captureViewport
                              sendDisabled={running}
                            />
                          </>
                        ) : undefined
                      }
                    />
                    {commentFilePath && commentsPanelOpen ? (
                      <CommentSidePanel
                        projectId={current.id}
                        projectName={current.name}
                        filePath={commentFilePath}
                        comments={previewComments.comments}
                        profile={prefs.profile}
                        selectedId={selectedCommentId}
                        onSelect={(id) => {
                          setDrawMode(false);
                          setMode("preview");
                          setSelectedCommentId(id);
                        }}
                        onDelete={(comment) => void handleDeleteComment(comment)}
                        onSend={handleSendCommentToChat}
                        onSendMany={handleSendCommentsToChat}
                        onCreate={handleCreateWholePageComment}
                        onClose={() => setCommentsPanelOpen(false)}
                      />
                    ) : null}
                  </div>
                </>
              )}
            </>
          ) : !isPrototype ? (
            <>
              <WorkspaceTabs
                files={[]}
                openFiles={[]}
                activeTab={DESIGN_FILES_TAB}
                onSelectTab={() => undefined}
                onCloseTab={() => undefined}
                onOpenFile={() => undefined}
                onReorderTabs={() => undefined}
              />
              <DesignFiles
                projectId={current.id}
                baseDir={baseDir}
                files={[]}
                openFiles={[]}
                entryFile={null}
                onOpen={() => undefined}
                onRename={async () => undefined}
                onDelete={async () => undefined}
                onUpload={handleUploadFiles}
                onAddContext={handleAddContext}
                notify={notify}
                onCreateDesignSystem={() => onCreateDesignSystem?.(current.id)}
                onBindDesignSystem={() => onBindDesignSystem?.(current.id)}
                designSystemName={designSystems?.find((system) => system.id === current.metadata?.designSystemId)?.name ?? null}
                onDuplicateProject={() => onDuplicateProject?.(current.id)}
                onChangeBaseDir={(next) => onChangeBaseDir?.(current.id, next)}
              />
            </>
          ) : (
            <>
              {toolbar}
              <CanvasFrame
                project={current}
                mode={mode}
                revision={revision}
                artifact={artifact}
                files={files}
                activeFile={null}
                running={running}
                building={building}
                steps={steps}
                phase={phase}
                zoom={zoom}
              />
            </>
          )}
        </section>
      ) : (
        <section id="canvasPanel" aria-label="实时预览" className="hidden" />
      )}

      <ExportDialog
        open={exportOpen}
        project={current}
        prefs={prefs}
        htmlFile={workingFile?.kind === "html" ? workingFile.relativePath : null}
        onClose={() => setExportOpen(false)}
      />

      {current && versionFile && versionHistoryOpen ? (
        <VersionHistoryPanel
          projectId={current.id}
          file={versionFile.relativePath}
          artifactPath={versionFile.path}
          reloadKey={`${revision}-${artifact?.version ?? ""}-${versionFile.relativePath}`}
          onClose={() => setVersionHistoryOpen(false)}
          onRestored={handleVersionRestored}
        />
      ) : null}

      {current && artifact && presentMode ? (
        <PrototypePresent
          key={`${current.id}|${presentMode}|${presentFile?.relativePath ?? ""}`}
          fullscreen={presentMode === "fullscreen"}
          projectId={current.id}
          artifact={artifact}
          file={presentFile}
          revision={revision}
          onClose={() => setPresentMode(null)}
        />
      ) : null}
    </>
  );
}

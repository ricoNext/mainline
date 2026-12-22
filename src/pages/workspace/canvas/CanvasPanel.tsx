import { useEffect, useMemo, useRef, useState } from "react";
import { prototypeFileDelete, prototypeFileRename } from "../../../daemon/api";
import type { CanvasMode, ChatMessage, Device, Prefs, Project } from "../../../types";
import { CanvasFrame } from "./CanvasFrame";
import { CanvasFileActions, CanvasToolbar } from "./CanvasToolbar";
import { DesignFiles } from "./DesignFiles";
import { ExportDialog } from "./ExportDialog";
import { PrototypePresent, type PresentMode } from "./PresentView";
import { usePrototypeProject, type PrototypeArtifactInfo } from "./PrototypeView";
import { VersionHistoryPanel } from "./VersionHistoryPanel";
import { DESIGN_FILES_TAB, WorkspaceTabs } from "./WorkspaceTabs";
import { runSteps, turnInProduction, turnStartedAt, writtenThisTurn } from "./prototypeRun";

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
  /** 复制当前项目 */
  onDuplicateProject?: (projectId: string) => Promise<void> | void;
  /** 切换项目主目录 baseDir */
  onChangeBaseDir?: (projectId: string, baseDir: string | null) => Promise<void> | void;
}

const WORKSPACE_TABS_PREFIX = "mainline.workspaceTabs.";

interface SavedWorkspaceTabs {
  open: string[];
  active: string;
}

function readSavedTabs(projectId: string): SavedWorkspaceTabs | null {
  try {
    const raw = window.localStorage.getItem(`${WORKSPACE_TABS_PREFIX}${projectId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedWorkspaceTabs>;
    if (!parsed || !Array.isArray(parsed.open)) return null;
    return {
      open: parsed.open.filter((item): item is string => typeof item === "string"),
      active: typeof parsed.active === "string" ? parsed.active : DESIGN_FILES_TAB,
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
  onCreateDesignSystem,
  onDuplicateProject,
  onChangeBaseDir,
}: CanvasPanelProps) {
  const [mode, setMode] = useState<CanvasMode>("preview");
  const [exportOpen, setExportOpen] = useState(false);
  // 手动刷新的次数：与产物版本相加，两者都只增不减，任一变化都会触发重新加载
  const [refreshCount, setRefreshCount] = useState(0);
  // 用户临时关掉构建预览回普通实时预览；每次新运行开始自动恢复
  const [buildingDismissed, setBuildingDismissed] = useState(false);
  // 演示视图：null 表示未演示，否则记录进入时选择的演示方式
  const [presentMode, setPresentMode] = useState<PresentMode | null>(null);
  // 历史版本浮动面板是否打开
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  // 工作区标签页：固定首个 Design Files，其余为打开的文件
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<string>(DESIGN_FILES_TAB);

  const openFilesRef = useRef(openFiles);
  const activeTabRef = useRef(activeTab);
  const bootedProjectRef = useRef<string | null>(null);
  const savedTabsRef = useRef<SavedWorkspaceTabs | null>(null);
  openFilesRef.current = openFiles;
  activeTabRef.current = activeTab;

  const projectId = current?.id ?? null;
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
    const entryPath =
      entry?.relativePath && exists(entry.relativePath)
        ? entry.relativePath
        : files.find((file) => file.kind === "html")?.relativePath ??
          files[0]?.relativePath ??
          null;

    if (bootedProjectRef.current !== projectId) {
      const saved = savedTabsRef.current;
      // 首轮生成期间还没有文件：先停在 Design Files，等文件写出后再决定默认打开入口
      if (files.length === 0 && !saved) {
        if (openFilesRef.current.length > 0) setOpenFiles([]);
        if (activeTabRef.current !== DESIGN_FILES_TAB) setActiveTab(DESIGN_FILES_TAB);
        return;
      }
      bootedProjectRef.current = projectId;
      if (saved) {
        const open = saved.open.filter(exists);
        let active = saved.active;
        if (active !== DESIGN_FILES_TAB && !exists(active)) {
          active = open[0] ?? DESIGN_FILES_TAB;
        }
        if (active !== DESIGN_FILES_TAB && !open.includes(active)) open.unshift(active);
        setOpenFiles(open);
        setActiveTab(active);
      } else if (entryPath) {
        setOpenFiles([entryPath]);
        setActiveTab(entryPath);
      } else {
        setOpenFiles([]);
        setActiveTab(DESIGN_FILES_TAB);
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
        JSON.stringify({ open: openFiles, active: activeTab }),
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

  const steps = useMemo(() => runSteps(messages), [messages]);
  const startedAt = useMemo(() => turnStartedAt(messages), [messages]);
  const production = useMemo(() => turnInProduction(messages), [messages]);
  const phase = prototypeFlow && !production ? "planning" : "production";
  // 本轮写出的原型文件才进入构建预览；上一轮留下的旧页面不抢画布
  const written =
    running && artifact != null && writtenThisTurn(artifact.mtimeMs, startedAt);
  const buildingPreview = written && !buildingDismissed;
  const building = buildingPreview && mode === "preview";

  const showCanvas = current !== null && current.mode === "prototype";

  useEffect(() => {
    if (running) setBuildingDismissed(false);
  }, [projectId, running]);

  useEffect(() => {
    setPresentMode(null);
  }, [projectId]);
  useEffect(() => {
    if (artifact == null) setPresentMode(null);
  }, [artifact]);

  useEffect(() => {
    setVersionHistoryOpen(false);
  }, [projectId]);
  useEffect(() => {
    if (artifact == null) setVersionHistoryOpen(false);
  }, [artifact]);
  useEffect(() => {
    if (activeTab === DESIGN_FILES_TAB) {
      setVersionHistoryOpen(false);
      setExportOpen(false);
    }
  }, [activeTab]);

  const openFileTab = (path: string) => {
    setOpenFiles((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActiveTab(path);
  };

  const handleSelectTab = (tab: string) => {
    if (tab === DESIGN_FILES_TAB) {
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
    const nextOpen = currentOpen.filter((item) => item !== file);
    setOpenFiles(nextOpen);
    if (activeTabRef.current === file) {
      setActiveTab(nextOpen[index] ?? nextOpen[index - 1] ?? nextOpen[0] ?? DESIGN_FILES_TAB);
    }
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
    setMode("preview");
    setPresentMode(mode);
  };

  const handleBuildingPreviewChange = (on: boolean) => {
    setBuildingDismissed(!on);
    if (on) setMode("preview");
  };

  const handleRefresh = () => {
    setMode("preview");
    setRefreshCount((count) => count + 1);
    notify("预览已刷新");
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
        setVersionHistoryOpen((open) => !open);
      }}
    />
  ) : null;

  const toolbar = current ? (
    <CanvasToolbar
      project={current}
      mode={mode}
      onModeChange={setMode}
      onSelectDevice={onSelectDevice}
      onRefresh={handleRefresh}
      buildingAvailable={written}
      buildingPreview={buildingPreview}
      onBuildingPreviewChange={handleBuildingPreviewChange}
      showViewControls={showViewControls}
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
                  onCreateDesignSystem={() => onCreateDesignSystem?.(current.id)}
                  onDuplicateProject={() => onDuplicateProject?.(current.id)}
                  onChangeBaseDir={(next) => onChangeBaseDir?.(current.id, next)}
                />
              ) : (
                <>
                  {activeIsHtml ? toolbar : null}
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
                  />
                </>
              )}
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

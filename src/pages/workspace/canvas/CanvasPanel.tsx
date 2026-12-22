import { useEffect, useMemo, useState } from "react";
import type { CanvasMode, ChatMessage, Device, Prefs, Project } from "../../../types";
import { CanvasFrame } from "./CanvasFrame";
import { CanvasToolbar } from "./CanvasToolbar";
import { ExportDialog } from "./ExportDialog";
import { PrototypePresent, type PresentMode } from "./PresentView";
import { usePrototypeArtifact } from "./PrototypeView";
import { VersionHistoryPanel } from "./VersionHistoryPanel";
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
}

/**
 * 画布面板：视图模式与导出弹窗的开关都只属于画布，因此留在这里。
 * 只有没有项目（欢迎区）时整块隐藏；草稿项目在首轮生成期间也展示画布：
 * 还没有 index.html 时显示生成中与步骤流，写出后切到构建预览（与 OpenDesign 一致）。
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

  const projectId = current?.id ?? null;
  const revision = artifactRevision + refreshCount;
  const artifact = usePrototypeArtifact(projectId, revision, running && projectId !== null);
  const steps = useMemo(() => runSteps(messages), [messages]);
  const startedAt = useMemo(() => turnStartedAt(messages), [messages]);
  const production = useMemo(() => turnInProduction(messages), [messages]);
  // 原型模式下，规划轮结束（phase 分界出现）前显示规划阶段，之后显示生成阶段
  const phase = prototypeFlow && !production ? "planning" : "production";
  // 本轮写出的原型文件才进入构建预览；上一轮留下的旧页面不抢画布
  const written =
    running && artifact != null && writtenThisTurn(artifact.mtimeMs, startedAt);
  const buildingPreview = written && !buildingDismissed;
  const building = buildingPreview && mode === "preview";

  // 普通对话项目没有原型画布：只保留对话栏
  const showCanvas = current !== null && current.mode === "prototype";

  // 新的运行 / 切换项目：构建预览开关复位为开（与 OpenDesign 一致）
  useEffect(() => {
    if (running) setBuildingDismissed(false);
  }, [projectId, running]);

  // 切换项目或产物消失时退出演示，避免把上一个项目的页面留在浮层里
  useEffect(() => {
    setPresentMode(null);
  }, [projectId]);
  useEffect(() => {
    if (artifact == null) setPresentMode(null);
  }, [artifact]);

  // 切换项目或产物消失时关闭历史版本面板
  useEffect(() => {
    setVersionHistoryOpen(false);
  }, [projectId]);
  useEffect(() => {
    if (artifact == null) setVersionHistoryOpen(false);
  }, [artifact]);

  const handleVersionRestored = (version: { version: number }) => {
    setVersionHistoryOpen(false);
    // 产物文件已写回：递增刷新键让画布重新读取最新的 index.html
    setRefreshCount((count) => count + 1);
    notify(`已回退并生成版本 v${version.version}`);
  };

  const handlePresent = (mode: PresentMode) => {
    // 与 OpenDesign 一致：进入演示前先切回预览视图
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

  const handleShare = () => {
    if (!current) return;
    notify(`已复制「${current.name}」的分享链接（原型示意）`);
  };

  return (
    <>
      {showCanvas && current ? (
        <section
          id="canvasPanel"
          aria-label="实时预览"
          className="flex min-w-0 flex-[1.12_1_0] flex-col bg-surface-canvas"
        >
          <CanvasToolbar
            project={current}
            mode={mode}
            onModeChange={setMode}
            onSelectDevice={onSelectDevice}
            onRefresh={handleRefresh}
            onShare={handleShare}
            onExport={() => setExportOpen(true)}
            buildingAvailable={written}
            buildingPreview={buildingPreview}
            onBuildingPreviewChange={handleBuildingPreviewChange}
            presentAvailable={artifact != null}
            onPresent={handlePresent}
            versionsAvailable={artifact != null}
            versionsOpen={versionHistoryOpen}
            onToggleVersions={() => {
              if (artifact == null) return;
              setVersionHistoryOpen((open) => !open);
            }}
          />
          <CanvasFrame
            project={current}
            mode={mode}
            revision={revision}
            artifact={artifact}
            running={running}
            building={building}
            steps={steps}
            phase={phase}
          />
        </section>
      ) : (
        <section id="canvasPanel" aria-label="实时预览" className="hidden" />
      )}

      <ExportDialog
        open={exportOpen}
        project={current}
        prefs={prefs}
        onClose={() => setExportOpen(false)}
      />

      {current && artifact && versionHistoryOpen ? (
        <VersionHistoryPanel
          projectId={current.id}
          artifactPath={artifact.path}
          reloadKey={`${revision}-${artifact.version}`}
          onClose={() => setVersionHistoryOpen(false)}
          onRestored={handleVersionRestored}
        />
      ) : null}

      {current && artifact && presentMode ? (
        <PrototypePresent
          key={`${current.id}|${presentMode}`}
          fullscreen={presentMode === "fullscreen"}
          projectId={current.id}
          artifact={artifact}
          revision={revision}
          onClose={() => setPresentMode(null)}
        />
      ) : null}
    </>
  );
}

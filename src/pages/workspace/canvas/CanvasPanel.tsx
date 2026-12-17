import { useState } from "react";
import type { CanvasMode, Device, Prefs, Project } from "../../../types";
import { CanvasFrame } from "./CanvasFrame";
import { CanvasToolbar } from "./CanvasToolbar";
import { ExportDialog } from "./ExportDialog";

interface CanvasPanelProps {
  project: Project | null;
  prefs: Prefs;
  onSelectDevice: (device: Device) => void;
  /** 由页面提供的提示能力（不直接依赖 Toast 实现） */
  notify: (message: string) => void;
}

/**
 * 画布面板：视图模式与导出弹窗的开关都只属于画布，因此留在这里。
 * 草稿项目（尚未生成）时整块隐藏。
 */
export function CanvasPanel({ project: current, prefs, onSelectDevice, notify }: CanvasPanelProps) {
  const [mode, setMode] = useState<CanvasMode>("preview");
  const [exportOpen, setExportOpen] = useState(false);

  const project = current && current.generated ? current : null;

  const handleRefresh = () => {
    setMode("preview");
    notify("预览已刷新");
  };

  const handleShare = () => {
    if (!project) return;
    notify(`已复制「${project.name}」的分享链接（原型示意）`);
  };

  return (
    <>
      {project ? (
        <section
          id="canvasPanel"
          aria-label="实时预览"
          className="flex min-w-0 flex-[1.12_1_0] flex-col bg-surface-canvas max-[760px]:flex-[1_1_0px]"
        >
          <CanvasToolbar
            project={project}
            mode={mode}
            onModeChange={setMode}
            onSelectDevice={onSelectDevice}
            onRefresh={handleRefresh}
            onShare={handleShare}
            onExport={() => setExportOpen(true)}
          />
          <CanvasFrame project={project} mode={mode} />
        </section>
      ) : (
        <section id="canvasPanel" aria-label="实时预览" className="hidden" />
      )}

      <ExportDialog
        open={exportOpen}
        project={project}
        prefs={prefs}
        onClose={() => setExportOpen(false)}
      />
    </>
  );
}

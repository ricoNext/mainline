import { useEffect, useRef, useState } from "react";
import { DEVICE_TEXT, FMT_LABEL, KIND_META } from "../../../data";
import { Icon } from "../../../icons";
import {
  DialogShell,
  btnCls,
  btnPrimary,
  dlgBody,
  dlgClose,
  dlgFoot,
  dlgHead,
  dlgTitle,
  hintCls,
  labelCls,
} from "../../../components/DialogShell";
import type { ExportFmt, Prefs, Project } from "../../../types";

interface ExportDialogProps {
  open: boolean;
  project: Project | null;
  prefs: Prefs;
  onClose: () => void;
}

interface ProgressState {
  visible: boolean;
  step: number;
  stage: string;
}

/** 导出弹窗：导出进度是弹窗自己的状态，关闭 / 打开时重置 */
export function ExportDialog({ open, project, prefs, onClose }: ExportDialogProps) {
  const [fmt, setFmt] = useState<ExportFmt>(prefs.exportFormat || "html");
  const [progress, setProgress] = useState<ProgressState>({
    visible: false,
    step: 0,
    stage: "准备导出…",
  });
  const [done, setDone] = useState<ExportFmt | null>(null);
  const [exporting, setExporting] = useState(false);
  const timersRef = useRef<number[]>([]);

  const clearTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  // 打开时重置状态
  useEffect(() => {
    if (!open) return;
    clearTimers();
    setFmt(prefs.exportFormat || "html");
    setProgress({ visible: false, step: 0, stage: "准备导出…" });
    setDone(null);
    setExporting(false);
  }, [open, prefs.exportFormat]);

  useEffect(() => clearTimers, []);

  const meta = project ? KIND_META[project.kind] || KIND_META.landing : null;

  const handleConfirm = () => {
    if (!project) return;
    setDone(null);
    setProgress({ visible: true, step: 1, stage: `正在准备 ${FMT_LABEL[fmt]}…` });
    setExporting(true);
    clearTimers();
    timersRef.current.push(
      window.setTimeout(() => {
        setProgress({ visible: true, step: 2, stage: "正在渲染当前设备…" });
      }, 500),
    );
    timersRef.current.push(
      window.setTimeout(() => {
        setProgress({ visible: true, step: 3, stage: "正在打包文件…" });
      }, 1000),
    );
    timersRef.current.push(
      window.setTimeout(() => {
        setProgress((p) => ({ ...p, visible: false }));
        setDone(fmt);
        setExporting(false);
      }, 1500),
    );
  };

  const confirmLabel = exporting ? "导出中…" : done ? "再次导出" : "开始导出";
  const barScale =
    progress.step === 1 ? 0.35 : progress.step === 2 ? 0.7 : progress.step === 3 ? 1 : 0;

  return (
    <DialogShell open={open} onClose={onClose} labelledBy="dlg-export-title">
      <div className={dlgHead}>
        <h2 className={dlgTitle} id="dlg-export-title">
          导出当前生成物
        </h2>
        <button type="button" className={dlgClose} aria-label="关闭" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className={dlgBody}>
        <div className="flex flex-col gap-[5px]">
          <label htmlFor="export-format" className={labelCls}>
            导出格式
          </label>
          <span className={hintCls}>选择输出文件类型，导出后可直接打开或发送。</span>
        </div>
        <p id="export-target" className="m-0 text-sm text-fg2">
          {project && meta
            ? `将导出：${project.name} · ${meta.label} · ${DEVICE_TEXT[project.device] || "桌面端"}`
            : ""}
        </p>
        <div
          role="group"
          aria-label="导出格式"
          id="export-format"
          className="grid grid-cols-3 gap-2 max-[560px]:grid-cols-1"
        >
          {(["html", "png", "pdf"] as ExportFmt[]).map((f) => (
            <button
              key={f}
              type="button"
              data-fmt={f}
              aria-pressed={fmt === f}
              onClick={() => setFmt(f)}
              className={`fmt-btn flex flex-col items-start gap-0.5 rounded-md border bg-white p-3 text-left ${
                fmt === f
                  ? "border-accent bg-accent-soft-2 shadow-[inset_0_0_0_1px_var(--accent)]"
                  : "border-border"
              }`}
            >
              <b className="text-md font-semibold">
                {f === "html" ? "HTML" : f === "png" ? "PNG" : "PDF"}
              </b>
              <span className="text-xs text-muted">
                {f === "html" ? "可直接打开" : f === "png" ? "高清图片" : "打印分享"}
              </span>
            </button>
          ))}
        </div>

        {progress.visible && (
          <div id="exportProgress" data-step={progress.step} className="flex flex-col gap-1.5">
            <div className="relative h-1.5 overflow-hidden rounded-full bg-border-soft">
              <i
                className="absolute inset-0 origin-left bg-accent transition-transform duration-[260ms] ease-out"
                style={{ transform: `scaleX(${barScale})` }}
              />
            </div>
            <p id="exportStage" className={hintCls}>
              {progress.stage}
            </p>
          </div>
        )}

        {done && (
          <div
            id="exportDone"
            className="flex flex-col gap-1.5 rounded-md bg-success-bg p-3 text-md font-medium text-[#178a2d]"
          >
            <span>
              已导出 <strong>{FMT_LABEL[done]}</strong> 文件
            </span>
            <small className="text-xs font-normal opacity-85">
              {project?.name} · {FMT_LABEL[done]}（原型示意，未写入磁盘）
            </small>
          </div>
        )}
      </div>
      <div className={dlgFoot}>
        <button type="button" className={btnCls} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          id="dlg-export-confirm"
          disabled={exporting}
          onClick={handleConfirm}
          className={`${btnCls} ${btnPrimary}`}
        >
          {confirmLabel}
        </button>
      </div>
    </DialogShell>
  );
}

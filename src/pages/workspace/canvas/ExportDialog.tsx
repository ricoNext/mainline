import { useEffect, useState } from "react";
import {
  exportProjectHtml,
  exportProjectZip,
} from "../../../daemon/api";
import { pickSavePath } from "../../../daemon/dialog";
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
  /** 当前选中的 HTML 文件（相对工作目录）；独立 HTML 导出使用它，缺省为入口 */
  htmlFile?: string | null;
  onClose: () => void;
}

const FORMATS: ExportFmt[] = ["html", "zip", "png", "pdf"];

const FORMAT_DESC: Record<ExportFmt, string> = {
  html: "单文件内联",
  zip: "完整项目",
  png: "高清图片",
  pdf: "打印分享",
};

const FORMAT_EXT: Record<ExportFmt, string> = {
  html: "html",
  zip: "zip",
  png: "png",
  pdf: "pdf",
};

function safeFileName(name: string): string {
  const trimmed = name.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim();
  return trimmed || "prototype";
}

/** 导出弹窗：调用 Rust 导出命令真实写盘（HTML / ZIP），进度与结果显示在弹窗内 */
export function ExportDialog({ open, project, prefs, htmlFile, onClose }: ExportDialogProps) {
  const [fmt, setFmt] = useState<ExportFmt>(prefs.exportFormat || "html");
  const [stage, setStage] = useState("");
  const [exporting, setExporting] = useState(false);
  const [done, setDone] = useState<{ fmt: ExportFmt; path: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFmt(prefs.exportFormat || "html");
    setStage("");
    setDone(null);
    setError(null);
    setExporting(false);
  }, [open, prefs.exportFormat]);

  const meta = project ? KIND_META[project.kind] || KIND_META.landing : null;

  const handleConfirm = async () => {
    if (!project || exporting) return;
    setDone(null);
    setError(null);
    if (fmt === "png" || fmt === "pdf") {
      setError("PNG / PDF 导出需要系统 WebView 原生渲染，当前版本暂未接入；请先使用 HTML 或 ZIP 导出。");
      return;
    }
    const extension = FORMAT_EXT[fmt];
    const destination = await pickSavePath(`${safeFileName(project.name)}.${extension}`, [
      { name: FMT_LABEL[fmt], extensions: [extension] },
    ]);
    if (!destination) return;
    setExporting(true);
    setStage(fmt === "html" ? "正在内联依赖并生成 HTML…" : "正在扫描文件并打包 ZIP…");
    try {
      const path =
        fmt === "html"
          ? await exportProjectHtml(project.id, destination, htmlFile, project.name)
          : await exportProjectZip(project.id, destination, project.name);
      setStage("");
      setDone({ fmt, path });
    } catch (err) {
      console.error("[export] 导出失败：", err);
      setStage("");
      setError(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const confirmLabel = exporting ? "导出中…" : done ? "再次导出" : "开始导出";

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
            ? `将导出：${project.name} · ${meta.label} · ${DEVICE_TEXT[project.device] || "桌面端"}${
                htmlFile ? ` · ${htmlFile}` : ""
              }`
            : ""}
        </p>
        <div
          role="group"
          aria-label="导出格式"
          id="export-format"
          className="grid grid-cols-2 gap-2 max-[560px]:grid-cols-1"
        >
          {FORMATS.map((f) => (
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
              <b className="text-md font-semibold">{FMT_LABEL[f]}</b>
              <span className="text-xs text-muted">{FORMAT_DESC[f]}</span>
            </button>
          ))}
        </div>

        {exporting ? (
          <div id="exportProgress" className="flex flex-col gap-1.5">
            <div className="relative h-1.5 overflow-hidden rounded-full bg-border-soft">
              <i className="absolute inset-0 origin-left animate-pulse bg-accent" />
            </div>
            <p id="exportStage" className={hintCls}>
              {stage}
            </p>
          </div>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="m-0 rounded-lg border border-accent-border bg-accent-soft-2 px-3 py-2 text-md leading-[1.5] text-fg"
          >
            {error}
          </p>
        ) : null}

        {done ? (
          <div
            id="exportDone"
            className="flex flex-col gap-1.5 rounded-md bg-success-bg p-3 text-md font-medium text-[#178a2d]"
          >
            <span>
              已导出 <strong>{FMT_LABEL[done.fmt]}</strong> 文件
            </span>
            <small className="break-all text-xs font-normal opacity-85">{done.path}</small>
          </div>
        ) : null}
      </div>
      <div className={dlgFoot}>
        <button type="button" className={btnCls} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          id="dlg-export-confirm"
          disabled={exporting}
          onClick={() => void handleConfirm()}
          className={`${btnCls} ${btnPrimary}`}
        >
          {confirmLabel}
        </button>
      </div>
    </DialogShell>
  );
}

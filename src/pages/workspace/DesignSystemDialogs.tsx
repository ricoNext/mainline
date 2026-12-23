import { useEffect, useMemo, useState } from "react";
import {
  DialogShell,
  btnCls,
  btnPrimary,
  dlgBody,
  dlgClose,
  dlgFoot,
  dlgHead,
  dlgTitle,
  fieldCls,
  hintCls,
  labelCls,
  selectCls,
} from "../../components/DialogShell";
import {
  auditDesignSystem,
  type DesignSystemAudit,
  type DesignSystemImportMode,
  type DesignSystemInput,
  type DesignSystemRecord,
} from "../../daemon/api";
import { pickAttachmentPaths, pickWorkingDirectory } from "../../daemon/dialog";
import { Icon } from "../../icons";

const inputCls =
  "min-h-9 w-full rounded-md border border-border bg-white px-2.5 py-2 text-md text-fg focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none";
const textareaCls = `${inputCls} min-h-[72px] resize-y leading-relaxed`;

function linesOf(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

const IMPORT_MODE_LABEL: Record<DesignSystemImportMode, string> = {
  normalized: "normalized — 以设计系统 tokens / DESIGN.md 为契约",
  hybrid: "hybrid — 先用归一化 tokens，再做保真时查看来源证据",
  verbatim: "verbatim — 尽量保留来源语义与命名，先查来源证据",
};

export interface DesignSystemCreateDialogProps {
  open: boolean;
  sourceProjectName: string;
  onClose: () => void;
  /** 复制项目、采集证据、生成本轮提示词并完成包审计；返回最终审计结果 */
  onSubmit: (input: Omit<DesignSystemInput, "projectId">) => Promise<DesignSystemAudit>;
}

export function DesignSystemCreateDialog({
  open,
  sourceProjectName,
  onClose,
  onSubmit,
}: DesignSystemCreateDialogProps) {
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [sourceUrls, setSourceUrls] = useState("");
  const [githubUrls, setGithubUrls] = useState("");
  const [figmaUrls, setFigmaUrls] = useState("");
  const [notes, setNotes] = useState("");
  const [codeFolders, setCodeFolders] = useState<string[]>([]);
  const [assetFiles, setAssetFiles] = useState<string[]>([]);
  const [importMode, setImportMode] = useState<DesignSystemImportMode>("normalized");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audit, setAudit] = useState<DesignSystemAudit | null>(null);
  const [status, setStatus] = useState<string>("");

  useEffect(() => {
    if (!open) return;
    setName("");
    setCompany("");
    setSourceUrls("");
    setGithubUrls("");
    setFigmaUrls("");
    setNotes("");
    setCodeFolders([]);
    setAssetFiles([]);
    setImportMode("normalized");
    setBusy(false);
    setError(null);
    setAudit(null);
    setStatus("");
  }, [open, sourceProjectName]);

  const addFolder = async () => {
    const picked = await pickWorkingDirectory();
    if (!picked) return;
    setCodeFolders((prev) => unique([...prev, picked]));
  };
  const addAssets = async () => {
    const picked = await pickAttachmentPaths();
    if (picked.length === 0) return;
    setAssetFiles((prev) => unique([...prev, ...picked]));
  };

  const submit = async () => {
    if (busy) return;
    setError(null);
    setAudit(null);
    setBusy(true);
    setStatus("正在采集本地代码证据并生成设计系统…");
    try {
      const result = await onSubmit({
        name: name.trim() || undefined,
        company: company.trim() || undefined,
        notes: notes.trim() || undefined,
        sourceUrls: linesOf(sourceUrls),
        githubUrls: linesOf(githubUrls),
        figmaUrls: linesOf(figmaUrls),
        codeFolders,
        assetFiles,
        importMode,
      });
      setAudit(result);
      setStatus("");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setStatus("");
    } finally {
      setBusy(false);
    }
  };

  const finished = audit !== null;

  return (
    <DialogShell open={open} onClose={onClose} labelledBy="design-system-create-title" size="wide" closeDisabled={busy}>
      <div className={dlgHead}>
        <h2 id="design-system-create-title" className={dlgTitle}>
          基于「{sourceProjectName}」创建设计系统
        </h2>
        <button type="button" className={dlgClose} onClick={onClose} disabled={busy} aria-label="关闭">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className={`${dlgBody} gap-4`}>
        {finished ? (
          <AuditSummary audit={audit} />
        ) : (
          <>
            <p className={hintCls}>
              将复制当前项目文件到新的设计系统项目；本地代码目录会先做有界证据采集（最多 64 个文件，写入
              <code> context/local-code/ </code> 与快照），生成后自动运行设计系统包审计。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <label className={fieldCls}>
                <span className={labelCls}>设计系统名称（可选）</span>
                <input
                  className={inputCls}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="留空则根据公司/来源自动命名"
                  data-testid="design-system-create-name"
                />
              </label>
              <label className={fieldCls}>
                <span className={labelCls}>导入模式</span>
                <select
                  className={selectCls}
                  value={importMode}
                  onChange={(event) => setImportMode(event.target.value as DesignSystemImportMode)}
                  data-testid="design-system-create-import-mode"
                >
                  {(Object.keys(IMPORT_MODE_LABEL) as DesignSystemImportMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {IMPORT_MODE_LABEL[mode]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className={fieldCls}>
              <span className={labelCls}>公司 / 产品背景</span>
              <textarea
                className={textareaCls}
                value={company}
                onChange={(event) => setCompany(event.target.value)}
                placeholder="例如：Acme 是一套面向团队的协作与聊天工作台…"
              />
            </label>
            <div className="grid grid-cols-3 gap-3">
              <label className={fieldCls}>
                <span className={labelCls}>来源链接（每行一个）</span>
                <textarea className={textareaCls} value={sourceUrls} onChange={(event) => setSourceUrls(event.target.value)} placeholder="https://…" />
              </label>
              <label className={fieldCls}>
                <span className={labelCls}>GitHub 仓库（每行一个）</span>
                <textarea className={textareaCls} value={githubUrls} onChange={(event) => setGithubUrls(event.target.value)} placeholder="https://github.com/…" />
              </label>
              <label className={fieldCls}>
                <span className={labelCls}>Figma 链接（每行一个）</span>
                <textarea className={textareaCls} value={figmaUrls} onChange={(event) => setFigmaUrls(event.target.value)} placeholder="https://figma.com/…" />
              </label>
            </div>
            <div className={fieldCls}>
              <span className={labelCls}>本地代码目录</span>
              <div className="flex flex-wrap gap-2">
                {codeFolders.map((folder) => (
                  <span key={folder} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface-warm px-2 py-1 text-xs text-fg2">
                    <span className="truncate" title={folder}>{folder}</span>
                    <button type="button" className="text-muted hover:text-fg" onClick={() => setCodeFolders((prev) => prev.filter((item) => item !== folder))} aria-label={`移除 ${folder}`}>
                      <Icon name="x" size={12} />
                    </button>
                  </span>
                ))}
                <button type="button" className={`${btnCls} h-8 px-2.5 text-xs`} onClick={() => void addFolder()} data-testid="design-system-add-folder">
                  <Icon name="folder" size={14} />
                  选择本地代码目录
                </button>
              </div>
              <p className={hintCls}>支持多个目录；创建时会采集 README、manifest、theme/token CSS、组件源码、字体、资源与入口文件。</p>
            </div>
            <div className={fieldCls}>
              <span className={labelCls}>字体、Logo 与素材文件</span>
              <div className="flex flex-wrap gap-2">
                {assetFiles.map((file) => (
                  <span key={file} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface-warm px-2 py-1 text-xs text-fg2">
                    <span className="truncate" title={file}>{file}</span>
                    <button type="button" className="text-muted hover:text-fg" onClick={() => setAssetFiles((prev) => prev.filter((item) => item !== file))} aria-label={`移除 ${file}`}>
                      <Icon name="x" size={12} />
                    </button>
                  </span>
                ))}
                <button type="button" className={`${btnCls} h-8 px-2.5 text-xs`} onClick={() => void addAssets()} data-testid="design-system-add-assets">
                  <Icon name="upload" size={14} />
                  选择素材文件
                </button>
              </div>
              <p className={hintCls}>素材会复制到设计系统项目的 assets/ 或 fonts/ 并保留原始文件。</p>
            </div>
            <label className={fieldCls}>
              <span className={labelCls}>备注</span>
              <textarea className={textareaCls} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="审阅重点、缺失来源或补充说明…" />
            </label>
            {error ? (
              <p className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
            ) : null}
          </>
        )}
        {busy ? <p className={hintCls}>{status || "正在处理…"}</p> : null}
      </div>
      <div className={dlgFoot}>
        {finished ? (
          <button type="button" className={btnPrimary} onClick={onClose}>
            完成
          </button>
        ) : (
          <>
            <button type="button" className={btnCls} onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="button" className={btnPrimary} onClick={() => void submit()} disabled={busy} data-testid="design-system-create-submit">
              {busy ? "生成并审计中…" : "创建设计系统"}
            </button>
          </>
        )}
      </div>
    </DialogShell>
  );
}

function AuditSummary({ audit }: { audit: DesignSystemAudit }) {
  return (
    <div className="flex flex-col gap-3">
      <div
        className={`rounded-lg border px-3 py-2 text-sm ${
          audit.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-900"
        }`}
        data-testid="design-system-audit-summary"
      >
        <strong>{audit.ok ? "设计系统包审计通过" : "设计系统包仍有待修复项"}</strong>
        <span className="ml-2 text-xs opacity-80">检查 {audit.filesInspected} 个文件 · {audit.errors.length} 个错误 · {audit.warnings.length} 个警告</span>
      </div>
      {audit.errors.length > 0 ? (
        <div>
          <div className="mb-1 text-sm font-semibold text-red-700">错误</div>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {audit.errors.map((issue, index) => (
              <li key={`${issue.code}-${index}`} className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800">
                <code>{issue.code}</code>
                {issue.path ? <span className="ml-1 text-red-600">{issue.path}</span> : null}
                <div className="mt-0.5">{issue.message}</div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {audit.warnings.length > 0 ? (
        <div>
          <div className="mb-1 text-sm font-semibold text-amber-800">警告</div>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {audit.warnings.map((issue, index) => (
              <li key={`${issue.code}-${index}`} className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                <code>{issue.code}</code>
                {issue.path ? <span className="ml-1 opacity-70">{issue.path}</span> : null}
                <div className="mt-0.5">{issue.message}</div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export interface DesignSystemBindDialogProps {
  open: boolean;
  projectName: string;
  currentId: string | null;
  systems: DesignSystemRecord[];
  onClose: () => void;
  onBind: (designSystemId: string | null) => Promise<void>;
}

/** 给项目绑定 / 解绑设计系统，并可随时运行包审计查看结果 */
export function DesignSystemBindDialog({
  open,
  projectName,
  currentId,
  systems,
  onClose,
  onBind,
}: DesignSystemBindDialogProps) {
  const [selected, setSelected] = useState<string>(currentId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audit, setAudit] = useState<DesignSystemAudit | null>(null);
  const [auditing, setAuditing] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelected(currentId ?? "");
    setBusy(false);
    setError(null);
    setAudit(null);
    setAuditing(false);
  }, [open, currentId, projectName]);

  const sortedSystems = useMemo(
    () => [...systems].sort((left, right) => left.name.localeCompare(right.name)),
    [systems],
  );

  const runAudit = async () => {
    if (!selected || auditing) return;
    setAuditing(true);
    setError(null);
    try {
      setAudit(await auditDesignSystem(selected));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuditing(false);
    }
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onBind(selected.trim() || null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogShell open={open} onClose={onClose} labelledBy="design-system-bind-title" closeDisabled={busy}>
      <div className={dlgHead}>
        <h2 id="design-system-bind-title" className={dlgTitle}>
          为「{projectName}」绑定设计系统
        </h2>
        <button type="button" className={dlgClose} onClick={onClose} aria-label="关闭">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className={dlgBody}>
        <p className={hintCls}>
          绑定的设计系统会在之后每轮原型生成时按固定顺序注入：USAGE.md → DESIGN.md → 导入模式 → tokens.css 原文 → 组件清单/fixture → 富文件索引。
        </p>
        <label className={fieldCls}>
          <span className={labelCls}>设计系统</span>
          <select
            className={selectCls}
            value={selected}
            onChange={(event) => {
              setSelected(event.target.value);
              setAudit(null);
            }}
            data-testid="design-system-bind-select"
          >
            <option value="">不绑定设计系统</option>
            {sortedSystems.map((system) => (
              <option key={system.id} value={system.id}>
                {system.name} · {system.status === "published" ? "已发布" : "草稿"} · {system.importMode}
              </option>
            ))}
          </select>
          {sortedSystems.length === 0 ? <p className={hintCls}>还没有设计系统。可先在项目菜单中「基于此项目创建设计系统」。</p> : null}
        </label>
        {selected ? (
          <div className="flex items-center gap-2">
            <button type="button" className={`${btnCls} h-8 px-2.5 text-xs`} onClick={() => void runAudit()} disabled={auditing}>
              <Icon name={auditing ? "refresh" : "check"} size={14} className={auditing ? "animate-spin" : ""} />
              {auditing ? "审计中…" : "运行包审计"}
            </button>
            <span className={hintCls}>查看必需文件、preview 清单、证据与资产/字体保留是否通过。</span>
          </div>
        ) : null}
        {audit ? <AuditSummary audit={audit} /> : null}
        {error ? (
          <p className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
        ) : null}
      </div>
      <div className={dlgFoot}>
        <button type="button" className={btnCls} onClick={onClose} disabled={busy}>
          取消
        </button>
        <button type="button" className={btnPrimary} onClick={() => void save()} disabled={busy} data-testid="design-system-bind-save">
          {busy ? "保存中…" : "保存绑定"}
        </button>
      </div>
    </DialogShell>
  );
}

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
  hintCls,
} from "../../../components/DialogShell";
import { listReferenceProjects } from "../../../daemon/api";
import { Icon } from "../../../icons";
import type { LinkedDirContext, ReferenceProject } from "../../../types";
import { useWorkspaceScope } from "../../../workspaceScope";

interface ProjectReferenceModalProps {
  /** 当前项目 ID：引用列表会排除当前项目及其同目录项 */
  currentProjectId?: string | null;
  /** 已在工作目录里的目录（canonical 路径），避免重复引用 */
  existingDirs: string[];
  onClose: () => void;
  /** 确认引用所选项目：由调用方校验并保存上下文 */
  onSelect: (contexts: LinkedDirContext[]) => Promise<void> | void;
}

function projectKindLabel(kind: ReferenceProject["kind"]): string {
  if (kind === "mobile") return "移动端";
  if (kind === "slide") return "幻灯片";
  return "落地页";
}

/**
 * 「引用其它项目」弹窗（对齐 OpenDesign 的 ProjectReferenceModal）：
 * 读取其它项目的真实工作目录，支持搜索与多选，确认按钮为「引用项目」。
 * 失效的外部目录已经在后端隐藏；已在工作目录中的项目不重复列出。
 */
export function ProjectReferenceModal({
  currentProjectId,
  existingDirs,
  onClose,
  onSelect,
}: ProjectReferenceModalProps) {
  const workspaceId = useWorkspaceScope();
  const [projects, setProjects] = useState<ReferenceProject[] | null>(null);
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setProjects(null);
    setSelectedIds([]);
    setLoadError(false);
    setError(null);
    if (!workspaceId) {
      setProjects([]);
      setLoadError(true);
      return;
    }
    listReferenceProjects(workspaceId, currentProjectId)
      .then((rows) => {
        if (cancelled) return;
        const existing = new Set(existingDirs);
        const filtered = rows.filter((row) => !existing.has(row.dir));
        setProjects(filtered);
        // 与 OpenDesign 一致：默认选中第一个候选项目，方便一键确认
        setSelectedIds(filtered[0] ? [filtered[0].id] : []);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[projects] 读取可引用项目失败：", err);
        setProjects([]);
        setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
    // existingDirs 由父组件每次渲染重建数组；弹窗挂载时读取一次即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProjectId, workspaceId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, pending]);

  const needle = query.trim().toLowerCase();
  const visibleProjects = useMemo(() => {
    if (!projects) return [];
    if (!needle) return projects;
    return projects.filter((project) =>
      [project.id, project.name, project.dir, projectKindLabel(project.kind)]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [projects, needle]);

  const selectedProjects = useMemo(() => {
    if (!projects) return [];
    const selected = new Set(selectedIds);
    return projects.filter((project) => selected.has(project.id));
  }, [projects, selectedIds]);

  const toggle = (id: string) => {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const confirm = async () => {
    if (selectedProjects.length === 0 || pending) return;
    setPending(true);
    setError(null);
    try {
      await onSelect(
        selectedProjects.map((project) => ({
          dir: project.dir,
          kind: "project",
          label: project.name,
          sourceProjectId: project.id,
        })),
      );
      onClose();
    } catch (err) {
      setError(
        `引用项目失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <DialogShell open onClose={() => { if (!pending) onClose(); }} labelledBy="project-reference-title">
      <div className="flex max-h-[min(560px,calc(100vh-32px))] w-full flex-col">
        <div className={dlgHead}>
          <h2 id="project-reference-title" className={dlgTitle}>
            引用其它项目
          </h2>
          <button
            type="button"
            className={dlgClose}
            onClick={onClose}
            disabled={pending}
            aria-label="关闭"
          >
            <Icon name="x" size={14} />
          </button>
        </div>

        <div className="px-5 pb-2">
          <label htmlFor="projectReferenceSearch" className="relative flex items-center">
            <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 text-muted" />
            <input
              id="projectReferenceSearch"
              type="search"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索项目"
              className="h-9 w-full rounded-md border border-border bg-white pl-8 pr-3 text-sm text-fg placeholder:text-meta focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none"
            />
          </label>
          <p className="m-0 pt-2 text-xs leading-[1.5] text-muted">
            引用后 agent 会以只读参考方式读取该项目文件；不会复制或修改源项目。
          </p>
        </div>

        <div className={`${dlgBody} min-h-[160px] gap-1`}>
          {projects === null ? (
            <p className={`${hintCls} py-6 text-center`}>正在读取项目…</p>
          ) : loadError ? (
            <p className="m-0 py-6 text-center text-sm text-danger">读取项目列表失败，请重试</p>
          ) : visibleProjects.length === 0 ? (
            <p className={`${hintCls} py-6 text-center`}>
              {projects.length === 0 ? "没有可引用的其它项目" : "没有匹配的项目"}
            </p>
          ) : (
            <div role="listbox" aria-multiselectable="true" aria-label="可引用的项目" className="flex flex-col gap-1">
              {visibleProjects.map((project) => {
                const selected = selectedIds.includes(project.id);
                return (
                  <button
                    key={project.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-testid={`project-reference-item-${project.id}`}
                    onClick={() => toggle(project.id)}
                    className={`flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      selected
                        ? "border-accent-border bg-accent-soft-2"
                        : "border-border-soft bg-white hover:border-border hover:bg-surface-warm"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`inline-flex h-4 w-4 flex-none items-center justify-center rounded-[4px] border ${
                        selected ? "border-accent bg-accent text-white" : "border-border bg-white text-transparent"
                      }`}
                    >
                      <Icon name="check" size={11} strokeWidth={2.4} />
                    </span>
                    <Icon name="cube" size={16} className="flex-none text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{project.name}</span>
                      <span className="block truncate text-xs text-muted" title={project.dir}>
                        {project.dir}
                      </span>
                    </span>
                    <span className="flex-none rounded-full bg-surface-warm px-2 py-0.5 text-[11px] text-muted">
                      {projectKindLabel(project.kind)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {error && (
          <p className="m-0 px-5 pt-1 text-xs text-danger" role="alert">
            {error}
          </p>
        )}

        <div className={dlgFoot}>
          <button type="button" className={btnCls} onClick={onClose} disabled={pending}>
            取消
          </button>
          <button
            type="button"
            className={btnPrimary}
            data-testid="project-reference-confirm"
            disabled={pending || selectedProjects.length === 0}
            onClick={() => void confirm()}
          >
            {pending ? "引用中…" : `引用项目${selectedProjects.length > 0 ? `（${selectedProjects.length}）` : ""}`}
          </button>
        </div>
      </div>
    </DialogShell>
  );
}

import { useEffect, useRef, useState } from "react";
import { listRecentLinkedDirs } from "../../../daemon/api";
import { pickWorkingDirectory } from "../../../daemon/dialog";
import { Icon } from "../../../icons";
import type { LinkedDirContext } from "../../../types";
import { ProjectReferenceModal } from "./ProjectReferenceModal";
import {
  contextKindLabel,
  contextLabel,
  folderName,
  type WorkingDirControl,
} from "./WorkingDirPicker";

interface ComposerPlusMenuProps {
  /** 添加文件（打开系统文件选择框） */
  onAttachFiles: () => void;
  /** 附件正在上传：禁用添加入口并显示进行中 */
  attachLoading?: boolean;
  /** 项目的工作目录上下文（与输入区共用同一份控制） */
  workingDir: WorkingDirControl;
  notify: (message: string) => void;
  /** 触发器样式：欢迎区与对话输入区各自的外观 */
  triggerClassName: string;
}

/**
 * 输入区「+」菜单（C-41，对齐 OpenDesign 的引用入口）：
 * 添加文件、引用其它项目、关联本地代码，以及最近使用的本地目录（最多 5 条）。
 * 菜单向上弹出，点击外部或 Esc 收起。
 */
export function ComposerPlusMenu({
  onAttachFiles,
  attachLoading = false,
  workingDir,
  notify,
  triggerClassName,
}: ComposerPlusMenuProps) {
  const [open, setOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { contexts, disabled, currentProjectId, onChange } = workingDir;

  useEffect(() => {
    if (!open) return;
    listRecentLinkedDirs()
      .then(setRecent)
      .catch(() => setRecent([]));
    const onPointerDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const apply = async (next: LinkedDirContext[], success: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await onChange(next);
      notify(success);
    } finally {
      setBusy(false);
    }
  };

  const applyWithNotice = (next: LinkedDirContext[], success: string) => {
    void apply(next, success).catch((err) => {
      notify(`工作目录更新失败：${err instanceof Error ? err.message : String(err)}`);
    });
  };

  const addLocalDir = (path: string) => {
    setOpen(false);
    if (contexts.some((context) => context.dir === path)) {
      notify("该目录已在工作目录中");
      return;
    }
    const context: LinkedDirContext = {
      dir: path,
      kind: "local-code",
      label: folderName(path),
    };
    applyWithNotice([...contexts, context], `已关联本地代码：${folderName(path)}`);
  };

  const addProjectRefs = async (selected: LinkedDirContext[]) => {
    const next = [...contexts];
    for (const context of selected) {
      if (!next.some((item) => item.dir === context.dir)) next.push(context);
    }
    await apply(
      next,
      `已引用项目${selected.length > 1 ? `（${selected.length}）` : `：${selected[0] ? contextLabel(selected[0]) : ""}`}`,
    );
  };

  const chooseLocalCode = async () => {
    setOpen(false);
    const path = await pickWorkingDirectory().catch((err: unknown) => {
      notify(`无法打开文件夹选择框：${String(err)}`);
      return null;
    });
    if (path) addLocalDir(path);
  };

  const clearDir = () => {
    setOpen(false);
    applyWithNotice([], "已清除工作目录");
  };

  const suggestions = recent
    .filter((dir) => !contexts.some((context) => context.dir === dir))
    .slice(0, 5);
  const itemClass =
    "flex h-8 w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-left text-sm font-medium text-fg transition-[background-color] duration-[120ms] ease-out hover:bg-surface-warm disabled:cursor-default disabled:opacity-50";
  const headingClass = "px-2 pb-1 pt-1.5 text-[11px] font-semibold text-muted";

  return (
    <>
      <div className="relative inline-flex" ref={rootRef}>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-label="添加内容"
          title="添加内容"
          aria-haspopup="menu"
          aria-expanded={open}
          data-testid="composer-plus-trigger"
          className={`${triggerClassName}${open ? " bg-surface-warm" : ""}`}
        >
          <Icon name="plus" size={15} />
        </button>
        {open && (
          <div
            role="menu"
            aria-label="添加内容"
            data-testid="composer-plus-menu"
            className="absolute bottom-[calc(100%+8px)] left-0 z-50 flex w-[224px] max-w-[calc(100vw-24px)] flex-col rounded-xl bg-white p-1.5 shadow-[0_1px_2px_rgba(0,0,0,.04),0_10px_28px_-10px_rgba(0,0,0,.18)]"
          >
            <button
              type="button"
              role="menuitem"
              data-testid="composer-plus-attach"
              disabled={attachLoading}
              onClick={() => {
                setOpen(false);
                onAttachFiles();
              }}
              className={itemClass}
            >
              <Icon
                name={attachLoading ? "refresh" : "attach"}
                size={15}
                className={`flex-none text-muted${attachLoading ? " animate-spin" : ""}`}
              />
              <span>{attachLoading ? "上传中…" : "添加文件"}</span>
            </button>

            <div className="my-1 h-px bg-border-soft" role="separator" />

            <button
              type="button"
              role="menuitem"
              data-testid="composer-plus-reference-project"
              disabled={busy || disabled}
              onClick={() => {
                setOpen(false);
                setModalOpen(true);
              }}
              className={itemClass}
            >
              <Icon name="cube" size={15} className="flex-none text-muted" />
              <span>引用其它项目…</span>
            </button>

            <button
              type="button"
              role="menuitem"
              data-testid="composer-plus-link-local-code"
              disabled={busy || disabled}
              onClick={() => void chooseLocalCode()}
              className={itemClass}
            >
              <Icon name="folder" size={15} className="flex-none text-muted" />
              <span>关联本地代码…</span>
            </button>

            {contexts.length > 0 && (
              <div className="flex flex-col">
                <div className="my-1 h-px bg-border-soft" role="separator" />
                {contexts.map((context) => (
                  <div
                    key={context.dir}
                    className="flex items-center gap-2 rounded-lg px-2 py-1"
                    title={`${contextKindLabel(context.kind)}：${contextLabel(context)}\n${context.dir}`}
                  >
                    <Icon
                      name={context.kind === "project" ? "cube" : "folder"}
                      size={13}
                      className="flex-none text-muted"
                    />
                    <span className="min-w-0 flex-1 truncate text-xs text-fg2">
                      {contextLabel(context)}
                    </span>
                    <span className="flex-none text-[10px] text-meta">{contextKindLabel(context.kind)}</span>
                  </div>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  data-testid="composer-plus-working-dir-clear"
                  disabled={busy}
                  onClick={clearDir}
                  className={itemClass}
                >
                  <Icon name="x" size={15} className="flex-none text-muted" />
                  <span>清除工作目录</span>
                </button>
              </div>
            )}

            {suggestions.length > 0 && (
              <>
                <div className="my-1 h-px bg-border-soft" role="separator" />
                <p className={headingClass}>最近使用（最多 5 条）</p>
                {suggestions.map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    role="menuitem"
                    disabled={busy || disabled}
                    onClick={() => addLocalDir(dir)}
                    title={dir}
                    className={itemClass}
                  >
                    <Icon name="history" size={15} className="flex-none text-muted" />
                    <span className="min-w-0 flex-1 truncate">{folderName(dir)}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>

      {modalOpen && (
        <ProjectReferenceModal
          currentProjectId={currentProjectId}
          existingDirs={contexts.map((context) => context.dir)}
          onClose={() => setModalOpen(false)}
          onSelect={addProjectRefs}
        />
      )}
    </>
  );
}

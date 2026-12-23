import { useEffect, useRef, useState } from "react";
import { listRecentLinkedDirs } from "../../../daemon/api";
import { pickWorkingDirectory } from "../../../daemon/dialog";
import { Icon } from "../../../icons";
import type { LinkedDirContext } from "../../../types";
import { ProjectReferenceModal } from "./ProjectReferenceModal";

/** 工作目录控件的全部输入（由工作区持有并逐层传入） */
export interface WorkingDirControl {
  /** 当前项目的工作目录上下文；尚未创建项目时为待创建草稿的上下文 */
  contexts: LinkedDirContext[];
  disabled: boolean;
  /** 当前项目 ID（引用项目弹窗据此排除自身；草稿/欢迎区为 null） */
  currentProjectId?: string | null;
  /** 整组替换工作目录；失败时抛出错误，由调用方提示 */
  onChange: (contexts: LinkedDirContext[]) => Promise<void>;
}

interface WorkingDirPickerProps {
  control: WorkingDirControl;
  notify: (message: string) => void;
  /** strip：欢迎区底部的整行触发器；pill：输入区里的胶囊按钮 */
  variant: "strip" | "pill";
}

/** 路径的最后一段（兼容 `/` 与 `\`），用作显示名称 */
export function folderName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

export function contextLabel(context: LinkedDirContext): string {
  return context.label?.trim() || folderName(context.dir);
}

export function contextKindLabel(kind: LinkedDirContext["kind"]): string {
  return kind === "project" ? "项目" : "本地代码";
}

function contextKindIcon(kind: LinkedDirContext["kind"]): "cube" | "folder" {
  return kind === "project" ? "cube" : "folder";
}

/**
 * 工作目录选择器（对齐 OpenDesign 的 WorkingDirPicker）：
 * - 引用其它项目（ProjectReferenceModal 多选）与关联本地代码目录；
 * - 按 kind / label / canonical path 展示，可逐项移除；
 * - 最近使用（最多 5 条）来自后端跨项目记录，失效目录由后端隐藏。
 * 目录只用于只读参考，不导入、不复制文件。外部点击与 Esc 收起。
 */
export function WorkingDirPicker({ control, notify, variant }: WorkingDirPickerProps) {
  const [open, setOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const { contexts, disabled, currentProjectId, onChange } = control;

  // 每次打开面板时刷新“最近使用”（后端跨项目保存）
  useEffect(() => {
    if (!open) return;
    listRecentLinkedDirs()
      .then(setRecent)
      .catch(() => setRecent([]));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handleDocDown);
    return () => document.removeEventListener("mousedown", handleDocDown);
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
    await apply(next, `已引用项目${selected.length > 1 ? `（${selected.length}）` : `：${selected[0] ? contextLabel(selected[0]) : ""}`}`);
  };

  const removeContext = (dir: string, label: string) => {
    applyWithNotice(
      contexts.filter((context) => context.dir !== dir),
      `已移除关联目录：${label}`,
    );
  };

  const chooseLocalCode = async () => {
    const path = await pickWorkingDirectory().catch((err: unknown) => {
      notify(`无法打开文件夹选择框：${String(err)}`);
      return null;
    });
    if (path) addLocalDir(path);
  };

  const first = contexts[0];
  const label = !first
    ? "工作目录"
    : `${contextLabel(first)}${contexts.length > 1 ? ` +${contexts.length - 1}` : ""}`;
  const suggestions = recent
    .filter((dir) => !contexts.some((context) => context.dir === dir))
    .slice(0, 5);

  const triggerClass =
    variant === "strip"
      ? "flex w-full items-center gap-2 border-t border-border-soft px-5 pb-3 pt-1.5 text-left text-md font-medium text-fg2 disabled:cursor-not-allowed disabled:opacity-50 max-[560px]:px-4 max-[560px]:pb-2.5"
      : "inline-flex h-[34px] max-w-[180px] items-center gap-1.5 rounded-full bg-surface-warm px-3 text-sm font-medium text-fg2 transition-[background-color] duration-[180ms] ease-out hover:bg-[#eef0f3] hover:text-fg disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <span ref={rootRef} className={variant === "strip" ? "relative flex w-full" : "relative inline-flex min-w-0 max-w-[180px]"}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`工作目录：${
          contexts.length > 0
            ? contexts.map((context) => `${contextKindLabel(context.kind)} ${contextLabel(context)}`).join("、")
            : "未设置"
        }`}
        title={
          contexts.length > 0
            ? contexts
                .map((context) => `${contextKindLabel(context.kind)}：${contextLabel(context)}\n${context.dir}`)
                .join("\n\n")
            : "关联本地代码或引用其它项目作为只读参考"
        }
        onClick={() => setOpen((v) => !v)}
        className={triggerClass}
      >
        <Icon name="folder" size={16} className="flex-none text-muted" />
        <span className="min-w-0 truncate">{label}</span>
        <Icon name="chevron-down" size={14} className="ml-0.5 flex-none text-muted" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="工作目录"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
            }
          }}
          className="absolute bottom-[calc(100%+6px)] left-0 z-30 w-[340px] max-w-[calc(100vw-32px)] rounded-xl border border-border bg-white p-2 shadow-raised"
        >
          <p className="m-0 px-2 pb-2 pt-1 text-xs leading-[1.5] text-muted">
            agent 可以只读参考这些目录，不会导入或复制文件，也不会修改源项目。
          </p>

          <div className="px-1">
            {contexts.length === 0 ? (
              <p className="m-0 px-2 py-2 text-sm text-muted">尚未关联工作目录</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {contexts.map((context) => {
                  const name = contextLabel(context);
                  return (
                    <li
                      key={context.dir}
                      data-testid={`working-dir-item-${context.kind}`}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-warm"
                    >
                      <Icon name={contextKindIcon(context.kind)} size={15} className="flex-none text-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-fg">{name}</span>
                          <span className="flex-none rounded-full bg-surface-warm px-1.5 py-px text-[10px] font-medium text-muted">
                            {contextKindLabel(context.kind)}
                          </span>
                        </span>
                        <span className="block truncate text-xs text-muted" title={context.dir}>
                          {context.dir}
                        </span>
                      </span>
                      <button
                        type="button"
                        aria-label={`移除关联目录 ${name}`}
                        title="移除"
                        disabled={busy}
                        onClick={() => removeContext(context.dir, name)}
                        className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-md text-muted hover:bg-white hover:text-fg disabled:opacity-50"
                      >
                        <Icon name="x" size={13} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="mt-1.5 flex flex-col gap-1.5">
            <button
              type="button"
              data-testid="working-dir-reference-project"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setModalOpen(true);
              }}
              className="inline-flex h-[32px] w-full items-center justify-center gap-1.5 rounded-md border border-border bg-white text-sm font-medium text-fg transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm disabled:opacity-50"
            >
              <Icon name="cube" size={14} />
              引用其它项目…
            </button>
            <button
              type="button"
              data-testid="working-dir-link-local-code"
              disabled={busy}
              onClick={() => void chooseLocalCode()}
              className="inline-flex h-[32px] w-full items-center justify-center gap-1.5 rounded-md border border-border bg-white text-sm font-medium text-fg transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm disabled:opacity-50"
            >
              <Icon name="folder" size={14} />
              关联本地代码…
            </button>
          </div>

          {suggestions.length > 0 && (
            <div className="mt-2 border-t border-border-soft pt-2">
              <p className="m-0 px-2 pb-1 text-xs font-medium text-muted">最近使用（最多 5 条）</p>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {suggestions.map((dir) => (
                  <li key={dir}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => addLocalDir(dir)}
                      title={dir}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-warm disabled:opacity-50"
                    >
                      <Icon name="history" size={14} className="flex-none text-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-fg">{folderName(dir)}</span>
                        <span className="block truncate text-xs text-muted">{dir}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {modalOpen && (
        <ProjectReferenceModal
          currentProjectId={currentProjectId}
          existingDirs={contexts.map((context) => context.dir)}
          onClose={() => setModalOpen(false)}
          onSelect={addProjectRefs}
        />
      )}
    </span>
  );
}

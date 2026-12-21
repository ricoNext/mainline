import { useEffect, useRef, useState } from "react";
import { listRecentLinkedDirs } from "../../../daemon/api";
import { pickWorkingDirectory } from "../../../daemon/dialog";
import { Icon } from "../../../icons";

/** 工作目录控件的全部输入（由工作区持有并逐层传入） */
export interface WorkingDirControl {
  /** 当前项目的工作目录；没有激活项目时为空数组 */
  dirs: string[];
  /** 没有激活项目时禁用 */
  disabled: boolean;
  /** 整组替换工作目录；失败时抛出错误，由调用方提示 */
  onChange: (dirs: string[]) => Promise<void>;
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

/**
 * 工作目录选择器：选择本地文件夹，作为项目的参考目录（经 `--add-dir` 交给 agent 读取）。
 * 与 OpenDesign 的 WorkingDirPicker 一致：不导入、不复制文件；面板包含“选择文件夹”、
 * 已添加的目录（可移除）以及“最近使用”。外部点击与 Esc 收起。
 */
export function WorkingDirPicker({ control, notify, variant }: WorkingDirPickerProps) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const { dirs, disabled, onChange } = control;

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

  const apply = async (next: string[], success: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await onChange(next);
      notify(success);
    } catch (err) {
      notify(`工作目录更新失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const addDir = (path: string) => {
    if (dirs.includes(path)) {
      notify("该目录已在工作目录中");
      return;
    }
    void apply([...dirs, path], `已添加工作目录：${folderName(path)}`);
  };

  const removeDir = (path: string) => {
    void apply(
      dirs.filter((dir) => dir !== path),
      `已移除工作目录：${folderName(path)}`,
    );
  };

  const choose = async () => {
    const path = await pickWorkingDirectory().catch((err: unknown) => {
      notify(`无法打开文件夹选择框：${String(err)}`);
      return null;
    });
    if (path) addDir(path);
  };

  const label =
    dirs.length === 0 ? "工作目录" : `${folderName(dirs[0])}${dirs.length > 1 ? ` +${dirs.length - 1}` : ""}`;
  const suggestions = recent.filter((dir) => !dirs.includes(dir));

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
        aria-label={`工作目录：${dirs.length > 0 ? dirs.map(folderName).join("、") : "未设置"}`}
        title={dirs.length > 0 ? dirs.join("\n") : "添加本地文件夹，供 agent 参考"}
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
          className="absolute bottom-[calc(100%+6px)] left-0 z-30 w-[320px] max-w-[calc(100vw-32px)] rounded-xl border border-border bg-white p-2 shadow-raised"
        >
          <p className="m-0 px-2 pb-2 pt-1 text-xs leading-[1.5] text-muted">
            agent 可以读取这些文件夹作为参考，不会导入或复制文件。
          </p>

          <div className="px-1">
            {dirs.length === 0 ? (
              <p className="m-0 px-2 py-2 text-sm text-muted">尚未添加工作目录</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {dirs.map((dir) => (
                  <li key={dir} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-warm">
                    <Icon name="folder" size={15} className="flex-none text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{folderName(dir)}</span>
                      <span className="block truncate text-xs text-muted">{dir}</span>
                    </span>
                    <button
                      type="button"
                      aria-label={`移除工作目录 ${folderName(dir)}`}
                      title="移除"
                      disabled={busy}
                      onClick={() => removeDir(dir)}
                      className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-md text-muted hover:bg-white hover:text-fg disabled:opacity-50"
                    >
                      <Icon name="x" size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void choose()}
            className="mt-1.5 inline-flex h-[32px] w-full items-center justify-center gap-1.5 rounded-md border border-border bg-white text-sm font-medium text-fg transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm disabled:opacity-50"
          >
            <Icon name="plus" size={14} />
            选择文件夹…
          </button>

          {suggestions.length > 0 && (
            <div className="mt-2 border-t border-border-soft pt-2">
              <p className="m-0 px-2 pb-1 text-xs font-medium text-muted">最近使用</p>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {suggestions.map((dir) => (
                  <li key={dir}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => addDir(dir)}
                      title={dir}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-warm disabled:opacity-50"
                    >
                      <Icon name="folder" size={15} className="flex-none text-muted" />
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
    </span>
  );
}

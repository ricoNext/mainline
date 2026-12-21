import { useEffect, useState, type FormEvent } from "react";
import {
  DialogShell,
  dlgBody,
  dlgClose,
  dlgFoot,
  dlgHead,
  dlgTitle,
  fieldCls,
  hintCls,
  labelCls,
} from "../../../components/DialogShell";
import { Icon } from "../../../icons";
import type { Project } from "../../../types";

/** 项目名称的最大长度（与后端一致） */
const NAME_MAX = 160;

/**
 * 弹窗按钮：颜色类不与 DialogShell 的 btnCls 混用（btnCls 自带 bg-white / text-fg，
 * 与主按钮的 bg-accent / text-white 冲突，会导致文字不可见），这里只放公共结构，颜色按变体单独给。
 */
const btnBase =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-md border px-4 text-md font-medium transition-[background-color,border-color,opacity] duration-[180ms] ease-out disabled:cursor-not-allowed disabled:opacity-50";
const btnSecondary = `${btnBase} border-border bg-white text-fg hover:border-border-strong hover:bg-surface-warm`;
const btnPrimaryLocal = `${btnBase} border-accent bg-accent font-semibold text-white hover:border-accent-hover hover:bg-accent-hover`;
const btnDanger = `${btnBase} border-danger bg-danger font-semibold text-white hover:opacity-90`;

interface RenameProjectDialogProps {
  project: Project | null;
  onClose: () => void;
  /** 名称已去除首尾空白、非空且与原名不同时才会调用 */
  onSubmit: (name: string) => void;
}

/** 重命名弹窗：打开时预填当前名称；未改动或清空时直接关闭，不写库 */
export function RenameProjectDialog({ project, onClose, onSubmit }: RenameProjectDialogProps) {
  const [value, setValue] = useState("");

  useEffect(() => {
    if (project) setValue(project.name);
  }, [project]);

  const next = value.trim();
  const canSubmit = next.length > 0;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!project) return;
    if (!canSubmit || next === project.name) {
      onClose();
      return;
    }
    onSubmit(next);
  };

  return (
    <DialogShell open={project !== null} onClose={onClose} labelledBy="renameProjectTitle">
      <form onSubmit={handleSubmit}>
        <div className={dlgHead}>
          <h2 id="renameProjectTitle" className={dlgTitle}>
            重命名项目
          </h2>
          <button type="button" className={dlgClose} onClick={onClose} aria-label="关闭">
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className={dlgBody}>
          <div className={fieldCls}>
            <label htmlFor="renameProjectInput" className={labelCls}>
              项目名称
            </label>
            <input
              id="renameProjectInput"
              type="text"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={NAME_MAX}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="h-9 w-full rounded-md border border-border bg-white px-2.5 text-md text-fg focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none"
            />
            <p className={hintCls}>名称不能为空，最多 {NAME_MAX} 个字符。</p>
          </div>
        </div>
        <div className={dlgFoot}>
          <button type="button" className={btnSecondary} onClick={onClose}>
            取消
          </button>
          <button type="submit" className={btnPrimaryLocal} disabled={!canSubmit}>
            保存
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

interface DeleteProjectDialogProps {
  project: Project | null;
  onClose: () => void;
  onConfirm: () => void;
}

/** 删除确认弹窗：说明会一并删除的内容，确认后才执行 */
export function DeleteProjectDialog({ project, onClose, onConfirm }: DeleteProjectDialogProps) {
  return (
    <DialogShell open={project !== null} onClose={onClose} labelledBy="deleteProjectTitle">
      <div className={dlgHead}>
        <h2 id="deleteProjectTitle" className={dlgTitle}>
          删除项目
        </h2>
        <button type="button" className={dlgClose} onClick={onClose} aria-label="关闭">
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className={dlgBody}>
        <p className="m-0 text-md leading-[1.6] text-fg2">
          确定删除「<span className="font-semibold text-fg">{project?.name}</span>」吗？
        </p>
        <p className={hintCls}>项目的对话记录与工作目录中的文件都会被永久删除，无法恢复。</p>
      </div>
      <div className={dlgFoot}>
        <button type="button" className={btnSecondary} onClick={onClose}>
          取消
        </button>
        <button type="button" className={btnDanger} onClick={onConfirm}>
          删除
        </button>
      </div>
    </DialogShell>
  );
}

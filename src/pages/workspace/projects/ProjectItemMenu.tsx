import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../../icons";

interface ProjectItemMenuProps {
  projectName: string;
  /** 生成中禁用：与切换、新建项目的策略一致 */
  disabled: boolean;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/** 菜单的估计高度，用于判断下方空间不足时改为向上展开 */
const MENU_HEIGHT = 124;

/**
 * 项目条目右侧的 ⋮ 操作菜单（与 OpenDesign 侧栏一致：重命名 / 复制项目 / 删除）。
 * 菜单通过 Portal 挂到 body 并 fixed 定位，避免被侧栏的 overflow 裁切。
 * 关闭方式：点击外部、按 Escape、滚动或窗口缩放。
 */
export function ProjectItemMenu({ projectName, disabled, onRename, onDuplicate, onDelete }: ProjectItemMenuProps) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const toggle = () => {
    if (open) {
      close(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const right = window.innerWidth - rect.right;
    const flip = rect.bottom + MENU_HEIGHT > window.innerHeight;
    setStyle(
      flip
        ? { right, bottom: window.innerHeight - rect.top + 4 }
        : { right, top: rect.bottom + 4 },
    );
    setOpen(true);
  };

  // 打开时聚焦第一项；关闭后的焦点由 close(true) 交还给按钮
  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
    };
    const onMove = () => close(false);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open]);

  const run = (action: () => void) => {
    close(true);
    action();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${projectName} 的更多操作`}
        title={disabled ? "生成中，暂不可操作" : "更多操作"}
        disabled={disabled}
        onClick={toggle}
        className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-md border-0 bg-transparent text-muted opacity-0 transition-[opacity,background-color,color] duration-[180ms] ease-out group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-surface-warm hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100 disabled:cursor-not-allowed disabled:opacity-40 max-[760px]:opacity-100"
      >
        <Icon name="more" size={15} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`${projectName} 的操作`}
            style={style}
            className="fixed z-50 w-[152px] rounded-lg border border-border bg-white p-1 shadow-deep"
          >
            <MenuItem icon="pen" label="重命名" onClick={() => run(onRename)} />
            <MenuItem icon="copy" label="复制项目" onClick={() => run(onDuplicate)} />
            <div role="separator" className="my-1 h-px bg-border-soft" />
            <MenuItem icon="trash" label="删除" danger onClick={() => run(onDelete)} />
          </div>,
          document.body,
        )}
    </>
  );
}

interface MenuItemProps {
  icon: "pen" | "copy" | "trash";
  label: string;
  danger?: boolean;
  onClick: () => void;
}

function MenuItem({ icon, label, danger = false, onClick }: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex h-8 w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-sm transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm ${
        danger ? "text-danger hover:bg-danger-bg" : "text-fg"
      }`}
    >
      <Icon name={icon} size={14} />
      {label}
    </button>
  );
}

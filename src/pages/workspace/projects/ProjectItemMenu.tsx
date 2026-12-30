import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../../../icons";
import type { ProjectVisibility } from "../../../types";

interface ProjectItemMenuProps {
  projectName: string;
  /** 生成中禁用：与切换、新建项目的策略一致 */
  disabled: boolean;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  /** 项目当前可见性；提供 `onSetVisibility` 时显示转入 / 移出团队空间 */
  visibility?: ProjectVisibility;
  /** 当前工作空间是否具备团队协作能力（本机空间不显示转入 / 移出） */
  canShareToTeam?: boolean;
  onSetVisibility?: (visibility: ProjectVisibility) => void;
  /** 菜单开关变化（卡片据此暂停悬停缩放） */
  onOpenChange?: (open: boolean) => void;
  /** sidebar：侧栏行尾的 ⋮，菜单开在行右侧；card：卡片右上角白色圆形按钮 */
  variant?: "sidebar" | "card";
}

/** 卡片菜单的估计高度，用于判断下方空间不足时改为向上展开 */
const MENU_HEIGHT = 124;
/** 侧栏菜单的估计高度（4 项 + 内边距），用于避免贴边溢出 */
const SIDEBAR_MENU_HEIGHT = 156;
/** 侧栏菜单与行右缘的间距（对齐 OpenDesign 的弹窗位置） */
const SIDEBAR_MENU_GAP = 24;

/**
 * 项目条目的 ⋮ 操作菜单（与 OpenDesign 一致：重命名 / 复制项目 / 转入或移出团队空间 / 删除）。
 * 菜单通过 Portal 挂到 body 并 fixed 定位，避免被侧栏的 overflow 裁切。
 * 关闭方式：点击外部、按 Escape、滚动或窗口缩放。
 */
export function ProjectItemMenu({
  projectName,
  disabled,
  onRename,
  onDuplicate,
  onDelete,
  visibility,
  canShareToTeam = false,
  onSetVisibility,
  onOpenChange,
  variant = "sidebar",
}: ProjectItemMenuProps) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => {
    onOpenChangeRef.current?.(open);
  }, [open]);
  const showVisibilityItem = !!onSetVisibility && canShareToTeam && visibility !== undefined;
  const menuHeight = MENU_HEIGHT + (showVisibilityItem ? 32 : 0);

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
    if (variant === "sidebar") {
      // 对齐 OpenDesign：侧栏行的菜单开在行的右侧、与行垂直居中
      const half = SIDEBAR_MENU_HEIGHT / 2;
      const center = rect.top + rect.height / 2;
      const top = Math.min(Math.max(center, half + 8), window.innerHeight - half - 8);
      const left = Math.min(rect.right + SIDEBAR_MENU_GAP, window.innerWidth - 160);
      setStyle({ left, top, transform: "translateY(-50%)" });
    } else {
      const right = window.innerWidth - rect.right;
      const flip = rect.bottom + menuHeight > window.innerHeight;
      setStyle(
        flip
          ? { right, bottom: window.innerHeight - rect.top + 4 }
          : { right, top: rect.bottom + 4 },
      );
    }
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
        className={
          variant === "card"
            ? "inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full border-0 bg-white p-0 text-muted opacity-0 shadow-[0_1px_2px_rgba(16,24,40,.08)] transition-[opacity,background-color,color] duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100 hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
            : "inline-flex h-6 w-6 flex-none items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted opacity-0 invisible transition-[opacity,visibility,background-color,color] duration-[120ms] ease-out group-hover:visible group-hover:opacity-100 hover:bg-black/[0.08] hover:text-fg focus-visible:visible focus-visible:opacity-100 aria-expanded:visible aria-expanded:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
        }
      >
        <Icon name="more" size={variant === "sidebar" ? 16 : 15} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`${projectName} 的操作`}
            style={style}
            className={
              variant === "sidebar"
                ? "fixed z-[1200] flex min-w-[140px] flex-col gap-0.5 rounded-[12px] border border-rail-separator bg-white p-1 shadow-deep"
                : "fixed z-50 w-[152px] rounded-lg border border-border bg-white p-1 shadow-deep"
            }
          >
            <MenuItem
              variant={variant}
              icon="pen"
              label="重命名"
              onClick={() => run(onRename)}
            />
            <MenuItem
              variant={variant}
              icon="copy"
              label="复制项目"
              onClick={() => run(onDuplicate)}
            />
            {showVisibilityItem &&
              (visibility === "team" ? (
                <MenuItem
                  variant={variant}
                  icon="x"
                  label="移出团队空间"
                  onClick={() => run(() => onSetVisibility?.("personal"))}
                />
              ) : (
                <MenuItem
                  variant={variant}
                  icon="share"
                  label="转入团队空间"
                  onClick={() => run(() => onSetVisibility?.("team"))}
                />
              ))}
            {variant === "card" && (
              <div role="separator" className="my-1 h-px bg-border-soft" />
            )}
            <MenuItem
              variant={variant}
              icon="trash"
              label="删除"
              danger
              onClick={() => run(onDelete)}
            />
          </div>,
          document.body,
        )}
    </>
  );
}

interface MenuItemProps {
  variant: "sidebar" | "card";
  icon: IconName;
  label: string;
  danger?: boolean;
  onClick: () => void;
}

function MenuItem({ variant, icon, label, danger = false, onClick }: MenuItemProps) {
  const className =
    variant === "sidebar"
      ? `flex w-full items-center justify-start gap-2 rounded-[12px] border-0 bg-transparent px-2 py-[7px] text-left text-md transition-colors duration-150 ease-out ${
          danger
            ? "text-danger hover:bg-danger-bg"
            : "text-fg hover:bg-rail-fill hover:text-fg"
        }`
      : `flex h-8 w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-sm transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm ${
          danger ? "text-danger hover:bg-danger-bg" : "text-fg"
        }`;
  return (
    <button type="button" role="menuitem" onClick={onClick} className={className}>
      <Icon name={icon} size={14} className="flex-none" />
      {label}
    </button>
  );
}

import { useEffect, useRef, type ReactNode } from "react";

/** 弹窗通用样式（设置 / 导出弹窗共用） */
export const dlgHead = "flex items-center gap-2 px-5 pb-2 pt-4";
export const dlgTitle = "m-0 min-w-0 flex-1 text-lg font-semibold";
export const dlgClose =
  "inline-flex h-7 w-7 flex-none items-center justify-center rounded-md border-0 bg-transparent text-muted transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm hover:text-fg";
export const dlgBody = "flex max-h-[60vh] flex-col gap-4 overflow-y-auto px-5";
export const dlgFoot = "flex items-center justify-end gap-2 px-5 pb-5 pt-4";
export const fieldCls = "flex flex-col gap-[5px]";
export const labelCls = "text-sm font-semibold text-fg";
export const hintCls = "m-0 text-sm text-muted";
export const selectCls =
  "min-h-9 w-full rounded-md border border-border bg-white px-2.5 py-2 text-md text-fg focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none";
/** 按钮公共结构：颜色类按变体单独给，避免 bg-white / bg-accent 等在同层样式里互相覆盖 */
const btnBase =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-md border px-4 text-md font-medium transition-[background-color,border-color] duration-[180ms] ease-out";
export const btnCls = `${btnBase} border-border bg-white text-fg hover:border-border-strong hover:bg-surface-warm`;
export const btnPrimary = `${btnBase} border-accent bg-accent font-semibold text-white hover:border-accent-hover hover:bg-accent-hover active:bg-accent-press`;

interface DialogShellProps {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  /** default：常规表单弹窗；wide：设置等两栏弹窗 */
  size?: "default" | "wide";
  /** 弹窗被 Esc / 点击遮罩关闭时是否允许关闭（下载安装中禁止关闭） */
  closeDisabled?: boolean;
  children: ReactNode;
}

/** 原生 <dialog> 的封装：根据 open 打开 / 关闭，并把关闭事件回传给调用方 */
export function DialogShell({
  open,
  onClose,
  labelledBy,
  size = "default",
  closeDisabled = false,
  children,
}: DialogShellProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeDisabledRef = useRef(closeDisabled);
  closeDisabledRef.current = closeDisabled;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const handleClose = () => onCloseRef.current();
    const handleCancel = (e: Event) => {
      if (closeDisabledRef.current) e.preventDefault();
    };
    d.addEventListener("close", handleClose);
    d.addEventListener("cancel", handleCancel);
    return () => {
      d.removeEventListener("close", handleClose);
      d.removeEventListener("cancel", handleCancel);
    };
  }, []);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      if (!d.open) {
        if (typeof d.showModal === "function") d.showModal();
        else d.setAttribute("open", "");
      }
    } else if (d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onClick={(e) => {
        if (e.target === e.currentTarget && !closeDisabledRef.current) onCloseRef.current();
      }}
      className={`m-auto overflow-hidden rounded-[14px] border border-border bg-white p-0 text-fg shadow-deep backdrop:bg-[rgba(16,24,40,0.36)] ${
        size === "wide"
          ? "h-[min(680px,calc(100vh-48px))] w-[min(920px,calc(100vw-48px))]"
          : "max-h-[min(720px,calc(100vh-32px))] w-[min(460px,calc(100vw-32px))]"
      }`}
    >
      {children}
    </dialog>
  );
}

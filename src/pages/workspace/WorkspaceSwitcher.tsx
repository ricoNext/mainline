import { useEffect, useRef, useState } from "react";
import type { WorkspaceControl } from "../../hooks/useWorkspace";
import { Icon } from "../../icons";

function workspaceInitial(name: string): string {
  const trimmed = name.trim();
  return (trimmed ? Array.from(trimmed)[0]! : "W").toUpperCase();
}

/**
 * 工作空间切换器（侧栏顶部，对齐 OpenDesign 的 entry-nav-rail 切换器）：
 * 触发按钮 = 首字母头像 + 空间名 + 展开箭头，38px 高、8px 圆角、悬停墨色 10% 底色；
 * 菜单每行 = 首字母头像 + 空间名 + 当前项 ✓（32px 高、4px 圆角）。
 * 切换后由 useWorkspace 重新加载上下文；没有控制台入口时不渲染邀请 / 新建工作空间。
 */
export function WorkspaceSwitcher({ workspace }: { workspace: WorkspaceControl }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { items, active, loading, switching, offline, warning, error, switchWorkspace, refresh } =
    workspace;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const statusHint = error ?? warning;
  const activeName = loading && items.length === 0 ? "正在加载工作空间…" : active.workspaceName;

  return (
    <div ref={rootRef} className="relative mt-0.5 mb-1">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="切换工作空间"
        data-testid="workspace-switcher"
        disabled={switching || items.length === 0}
        onClick={() => setOpen((value) => !value)}
        className="flex h-[38px] w-full items-center gap-2 rounded-md border-0 bg-transparent px-2.5 text-left text-fg transition-[background-color,color] duration-[120ms] ease-out hover:bg-rail-fill disabled:cursor-default disabled:opacity-70"
      >
        <span
          aria-hidden
          className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-white text-xs font-bold text-fg shadow-[inset_0_0_0_1px_rgba(228,231,236,.9)]"
        >
          {workspaceInitial(active.workspaceName)}
        </span>
        <span className="min-w-0 flex-1 truncate text-md font-semibold leading-[1.3] text-fg">
          {activeName}
        </span>
        <span aria-hidden className="flex w-3.5 flex-none items-center justify-center text-muted">
          <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
        </span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="工作空间"
          className="absolute inset-x-0 top-[calc(100%-4px)] z-30 flex max-h-[min(306px,45vh)] flex-col overflow-hidden rounded-md border border-rail-separator bg-white p-1.5 shadow-deep"
        >
          <div className="flex items-center justify-between gap-3 px-[9px] pb-[9px] pt-1.5 text-sm font-medium leading-[18px] text-muted">
            <span>工作空间</span>
            <span className="text-[11px] font-normal tabular-nums text-meta">
              {items.length}/50
            </span>
          </div>
          <div
            data-testid="workspace-switcher-list"
            className="flex min-h-0 max-h-[180px] flex-col overflow-y-auto overscroll-contain"
          >
            {items.map((item) => {
              const selected = item.workspaceId === active.workspaceId;
              const itemName = item.workspaceName?.trim() || item.workspaceId;
              return (
                <button
                  key={item.workspaceId}
                  type="button"
                  role="menuitem"
                  aria-current={selected ? "true" : undefined}
                  disabled={switching}
                  onClick={() => {
                    setOpen(false);
                    void switchWorkspace(item.workspaceId);
                  }}
                  className={`flex h-8 w-full flex-none items-center gap-[9px] rounded-sm border-0 bg-transparent px-[9px] text-left transition-colors duration-150 ease-out hover:bg-black/[0.06] ${
                    selected ? "font-semibold text-fg" : "font-medium text-fg2"
                  }`}
                >
                  <span
                    aria-hidden
                    className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-white text-xs font-bold text-fg shadow-[inset_0_0_0_1px_rgba(228,231,236,.9)]"
                  >
                    {workspaceInitial(itemName)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-md">{itemName}</span>
                  {selected && (
                    <span aria-hidden className="ml-auto flex flex-none items-center text-accent">
                      <Icon name="check" size={14} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div data-testid="workspace-switcher-actions" className="sticky bottom-0 z-[1] flex-none bg-white">
            <div role="separator" className="mx-1 my-1.5 h-px bg-rail-separator" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                refresh();
              }}
              className="flex h-[34px] w-full items-center gap-[9px] rounded-sm border-0 bg-transparent px-[9px] py-2 text-left text-md font-medium text-fg transition-colors duration-150 ease-out hover:bg-black/[0.06]"
            >
              <Icon name="refresh" size={15} className="flex-none text-muted" />
              刷新工作空间
            </button>
          </div>
          {statusHint && (
            <p className="m-0 rounded-md bg-surface-warm px-2 py-1 text-[11px] leading-[1.4] text-meta">
              {statusHint}
            </p>
          )}
        </div>
      )}

      {statusHint && (
        <p
          title={statusHint}
          data-testid="workspace-status-hint"
          className="m-0 mt-1 truncate px-1 text-[11px] text-meta"
        >
          {offline ? "离线 · " : ""}
          {statusHint}
        </p>
      )}
    </div>
  );
}

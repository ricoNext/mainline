import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PrototypeFile } from "../../../daemon/api";
import { Icon } from "../../../icons";
import { FileGlyph, fileCategory, CATEGORY_LABEL, CATEGORY_ORDER } from "./fileKinds";

export const DESIGN_FILES_TAB = "__design_files__";

interface WorkspaceTabsProps {
  files: PrototypeFile[];
  openFiles: string[];
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onCloseTab: (file: string) => void;
  onOpenFile: (file: string) => void;
  onReorderTabs: (from: string, to: string) => void;
  /** 标签栏右侧的文件操作区（OpenDesign 的 filePrimaryActions） */
  actions?: ReactNode;
}

/**
 * 工作区标签栏（对齐 OpenDesign FileWorkspace）：
 * 固定的设计文件标签页 + 已打开文件标签（可关闭、拖拽排序、溢出滚动）
 * + 新建标签菜单 + 右侧固定的文件操作区。
 */
export function WorkspaceTabs({
  files,
  openFiles,
  activeTab,
  onSelectTab,
  onCloseTab,
  onOpenFile,
  onReorderTabs,
  actions,
}: WorkspaceTabsProps) {
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const launcherRef = useRef<HTMLDivElement>(null);

  const fileByPath = useMemo(() => {
    const map = new Map<string, PrototypeFile>();
    for (const file of files) map.set(file.relativePath, file);
    return map;
  }, [files]);
  const openTabs = openFiles
    .map((relativePath) => fileByPath.get(relativePath))
    .filter((file): file is PrototypeFile => Boolean(file));
  const closedFiles = files.filter((file) => !openFiles.includes(file.relativePath));

  useEffect(() => {
    setLauncherOpen(false);
  }, [files.length, openFiles.length]);

  useEffect(() => {
    if (!launcherOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (launcherRef.current?.contains(event.target as Node)) return;
      setLauncherOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLauncherOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [launcherOpen]);

  const groupedClosed = CATEGORY_ORDER.map((category) => ({
    category,
    label: CATEGORY_LABEL[category],
    files: closedFiles.filter((file) => fileCategory(file.kind) === category),
  })).filter((group) => group.files.length > 0);

  return (
    <div
      role="tablist"
      aria-label="工作区标签页"
      className="flex h-[42px] flex-none items-center gap-1 border-b border-border-soft bg-white px-2"
    >
      {/* 设计文件使用固定首个标签，不随文件标签滚动 */}
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === DESIGN_FILES_TAB}
        data-testid="design-files-tab"
        onClick={() => onSelectTab(DESIGN_FILES_TAB)}
        title="设计文件"
        className={`inline-flex h-8 flex-none items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition-colors duration-150 ${
          activeTab === DESIGN_FILES_TAB
            ? "border-border-soft bg-surface-warm text-fg shadow-card"
            : "border-transparent text-fg2 hover:bg-surface-warm hover:text-fg"
        }`}
      >
        <Icon name="grid" size={14} />
        <span>设计文件</span>
      </button>

      <span aria-hidden="true" className="mx-0.5 h-4 w-px flex-none bg-border-soft" />

      {/* 已打开文件标签：按内容宽度排列，空间不足时横向滚动；
          + 紧邻文件标签，右侧操作区由 ml-auto 推到最右边 */}
      <div className="flex min-w-0 flex-[0_1_auto] items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {openTabs.map((file) => {
          const active = activeTab === file.relativePath;
          return (
            <div
              key={file.relativePath}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              draggable
              onDragStart={(event) => {
                setDragging(file.relativePath);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(event) => {
                if (!dragging || dragging === file.relativePath) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragging && dragging !== file.relativePath) {
                  onReorderTabs(dragging, file.relativePath);
                }
                setDragging(null);
              }}
              onClick={() => onSelectTab(file.relativePath)}
              onAuxClick={(event) => {
                if (event.button === 1) onCloseTab(file.relativePath);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectTab(file.relativePath);
                }
              }}
              title={file.relativePath}
              className={`group inline-flex h-8 max-w-[210px] flex-none cursor-default items-center gap-1.5 rounded-lg border pl-2 pr-1 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent/30 ${
                active
                  ? "border-border-soft bg-surface-warm text-fg shadow-card"
                  : "border-transparent text-fg2 hover:bg-surface-warm hover:text-fg"
              } ${dragging === file.relativePath ? "opacity-45" : ""}`}
            >
              <FileGlyph file={file} />
              <span className="truncate">{file.name}</span>
              <button
                type="button"
                aria-label={`关闭 ${file.name}`}
                title="关闭标签"
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(file.relativePath);
                }}
                className="inline-flex h-5 w-5 flex-none items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted hover:bg-white hover:text-fg"
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          );
        })}
      </div>

      {/* 新建标签 / 打开文件菜单 */}
      <div ref={launcherRef} className="relative flex-none">
        <button
          type="button"
          aria-label="打开文件"
          aria-haspopup="menu"
          aria-expanded={launcherOpen}
          title="打开文件"
          disabled={files.length === 0}
          onClick={() => setLauncherOpen((open) => !open)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-surface-warm hover:text-fg disabled:opacity-40"
        >
          <Icon name="plus" size={15} />
        </button>
        {launcherOpen ? (
          <div
            role="menu"
            aria-label="打开文件"
            className="absolute right-0 top-[calc(100%+6px)] z-50 w-[260px] max-h-[360px] overflow-y-auto rounded-xl border border-border bg-white p-1.5 shadow-raised"
          >
            {closedFiles.length === 0 ? (
              <p className="m-0 px-2 py-3 text-xs text-muted">所有文件都已打开</p>
            ) : (
              groupedClosed.map((group) => (
                <div key={group.category} className="mb-1 last:mb-0">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                    {group.label}
                  </div>
                  {group.files.map((file) => (
                    <button
                      key={file.relativePath}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setLauncherOpen(false);
                        onOpenFile(file.relativePath);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-xs text-fg2 hover:bg-surface-warm hover:text-fg"
                    >
                      <FileGlyph file={file} />
                      <span className="min-w-0 flex-1 truncate" title={file.relativePath}>
                        {file.relativePath}
                      </span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>

      {/* 文件操作区固定在最右侧：与标签栏同一行，标签过多时不会被压缩 */}
      {actions ? (
        <div className="ml-auto flex flex-none items-center gap-1.5">{actions}</div>
      ) : null}
    </div>
  );
}

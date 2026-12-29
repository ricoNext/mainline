import { useEffect, useRef, useState } from "react";
import { Icon } from "../../../icons";
import type { CloudAuthControl } from "../../../hooks/useAuth";
import type { CanvasMode, Device, Project } from "../../../types";
import { DeviceSwitcher } from "./DeviceSwitcher";
import { PresentMenu, type PresentMode } from "./PresentView";
import { ShareEntry } from "./SharePanel";

const tbGhost =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[10px] border-0 bg-transparent text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm";
// 选中态单独一套类：不能和 tbGhost 的 bg-transparent / text-fg2 拼在一起，
// Tailwind 生成顺序里后者可能覆盖前者，导致图标看起来没有选中效果。
const tbGhostActive =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[10px] border-0 bg-accent-soft text-accent transition-[background-color,color] duration-[180ms] ease-out hover:bg-accent-soft";
const fileActionIcon =
  "inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border-0 bg-surface-warm text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-[#eef0f3] hover:text-fg";
const segBtn =
  "inline-flex h-[30px] items-center gap-1.5 rounded-lg border-0 bg-transparent px-3 text-md font-medium text-muted transition-[background-color,color,box-shadow] duration-[180ms] ease-out hover:text-fg";
const toolbarRow =
  "flex flex-1 items-center gap-1.5 max-[760px]:overflow-x-auto max-[760px]:[scrollbar-width:none] max-[760px]:[&>*]:flex-none";

/** 预览缩放档位（对齐 OpenDesign 的缩放菜单） */
const ZOOM_LEVELS = [50, 75, 100, 125, 150, 200];

function ZoomMenu({ zoom, onChange }: { zoom: number; onChange: (zoom: number) => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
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

  return (
    <div className="relative flex-none" ref={rootRef}>
      <button
        type="button"
        data-testid="canvas-zoom-trigger"
        aria-label={`缩放比例 ${zoom}%`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="缩放比例"
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex h-[30px] flex-none items-center rounded-lg border-0 px-2.5 text-md font-medium tabular-nums transition-[background-color,color] duration-[180ms] ease-out ${
          open ? "bg-surface-warm text-fg" : "bg-transparent text-fg2 hover:bg-surface-warm hover:text-fg"
        }`}
      >
        {zoom}%
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="缩放比例"
          data-testid="canvas-zoom-menu"
          className="absolute right-0 top-[calc(100%+6px)] z-30 flex w-[116px] flex-col rounded-xl border border-border bg-white p-1 shadow-raised"
        >
          {ZOOM_LEVELS.map((level) => {
            const active = zoom === level;
            return (
              <button
                key={level}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  onChange(level);
                  setOpen(false);
                }}
                className={`flex h-[34px] w-full items-center justify-between rounded-lg border-0 px-2.5 text-left text-md tabular-nums transition-[background-color] duration-[180ms] ease-out ${
                  active
                    ? "bg-accent-soft font-semibold text-accent"
                    : "bg-transparent font-medium text-fg2 hover:bg-surface-warm"
                }`}
              >
                <span>{level}%</span>
                <span aria-hidden="true" className={active ? "opacity-100" : "opacity-0"}>
                  <Icon name="check" size={14} />
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

interface CanvasFileActionsProps {
  projectId: string;
  /** 是否已有可演示的原型产物 */
  presentAvailable?: boolean;
  /** 选择演示方式 */
  onPresent?: (mode: PresentMode) => void;
  /** 是否已有可查看历史版本的原型产物 */
  versionsAvailable?: boolean;
  /** 历史版本面板是否打开 */
  versionsOpen?: boolean;
  onToggleVersions?: () => void;
  /** 当前活动 HTML 文件的相对路径：提供后展示分享入口 */
  shareFilePath?: string | null;
  /** 文件列表变化摘要：仅用于触发本地 freshness 重新计算 */
  shareContentKey?: string;
  /** 是否正在生成中（生成完成后才可分享） */
  shareStreaming?: boolean;
  /** 云端登录状态控制 */
  auth?: CloudAuthControl;
}

/**
 * 文件操作区（对齐 OpenDesign 的 filePrimaryActions）：
 * 通过 WorkspaceTabs 注入到标签栏右侧，而不是单独占据下方的工具栏。
 * 仅当前活动文件是 HTML 时由 CanvasPanel 挂载。
 * 导出、在编辑器中打开尚未实现，先不展示。
 */
export function CanvasFileActions({
  projectId,
  presentAvailable = false,
  onPresent,
  versionsAvailable = false,
  versionsOpen = false,
  onToggleVersions,
  shareFilePath = null,
  shareContentKey = "",
  shareStreaming = false,
  auth,
}: CanvasFileActionsProps) {
  const showShare = Boolean(shareFilePath && auth);
  if (!(presentAvailable && onPresent) && !versionsAvailable && !showShare) return null;
  return (
    <div className="flex flex-none items-center gap-1.5">
      {presentAvailable && onPresent && (
        <PresentMenu
          available
          resetKey={`${projectId}|${presentAvailable ? "ready" : "empty"}`}
          onPresent={(mode) => onPresent(mode)}
        />
      )}
      {versionsAvailable && (
        <button
          type="button"
          data-version-entry="true"
          aria-label="历史版本"
          aria-expanded={versionsOpen}
          title="历史版本"
          onClick={() => onToggleVersions?.()}
          className={`${fileActionIcon} ${versionsOpen ? "bg-[#eef0f3] text-fg" : ""}`}
        >
          <Icon name="history" size={15} />
        </button>
      )}
      {showShare && shareFilePath && auth ? (
        <ShareEntry
          projectId={projectId}
          filePath={shareFilePath}
          contentKey={shareContentKey}
          streaming={shareStreaming}
          auth={auth}
        />
      ) : null}
    </div>
  );
}

interface CanvasToolbarProps {
  project: Project;
  mode: CanvasMode;
  onModeChange: (mode: CanvasMode) => void;
  onSelectDevice: (device: Device) => void;
  onRefresh: () => void;
  /** 本轮写出了 HTML 且仍在生成：显示构建预览开关（与 OpenDesign 的预览开关一致） */
  buildingAvailable?: boolean;
  /** 构建预览是否开启（关闭时回到普通实时预览） */
  buildingPreview?: boolean;
  onBuildingPreviewChange?: (on: boolean) => void;
  /** 是否展示预览/代码切换与设备切换（HTML 查看器或尚无文件时） */
  showViewControls?: boolean;
  /** 预览缩放比例（百分比） */
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
  /** 把当前预览截图发送到对话输入框 */
  onScreenshot?: () => void;
  /** 是否处于原型注释模式 */
  commentMode?: boolean;
  /** 切换原型注释模式（点选元素添加评论） */
  onToggleComment?: () => void;
  /** 是否处于标记（Draw / Mark）模式 */
  drawMode?: boolean;
  /** 切换标记模式 */
  onToggleDraw?: () => void;
  /** 是否处于手动编辑模式 */
  editMode?: boolean;
  /** 切换手动编辑模式 */
  onToggleEdit?: () => void;
  /** 当前文件的 open 评论数量 */
  commentCount?: number;
  /** 评论侧栏是否打开 */
  commentsPanelOpen?: boolean;
  /** 切换评论侧栏 */
  onToggleCommentsPanel?: () => void;
}

/** 查看器工具栏：生成预览开关 / 刷新 / 预览|代码 / 设备 / 缩放 */
export function CanvasToolbar({
  project,
  mode,
  onModeChange,
  onSelectDevice,
  onRefresh,
  buildingAvailable = false,
  buildingPreview = true,
  onBuildingPreviewChange,
  showViewControls = true,
  zoom,
  onZoomChange,
  onScreenshot,
  commentMode = false,
  onToggleComment,
  drawMode = false,
  onToggleDraw,
  editMode = false,
  onToggleEdit,
  commentCount = 0,
  commentsPanelOpen = false,
  onToggleCommentsPanel,
}: CanvasToolbarProps) {
  return (
    <div className="flex flex-none items-center border-b border-border-soft bg-white px-4 pb-3 pt-2.5 max-[760px]:px-3 max-[760px]:pb-2.5 max-[760px]:pt-2">
      <div className={toolbarRow}>
        {buildingAvailable ? (
          <button
            type="button"
            role="switch"
            aria-checked={buildingPreview}
            data-testid="canvas-build-preview-toggle"
            title="查看正在生成的原型"
            onClick={() => onBuildingPreviewChange?.(!buildingPreview)}
            className="inline-flex h-[30px] flex-none items-center gap-2 rounded-full border-0 bg-transparent px-2 text-sm font-semibold leading-none whitespace-nowrap text-muted transition-[background-color,color] duration-[140ms] ease-out hover:bg-surface-warm hover:text-fg"
          >
            <span
              aria-hidden="true"
              className={`relative h-5 w-9 flex-none rounded-full transition-colors duration-200 ${
                buildingPreview ? "bg-accent" : "bg-[#dfe3e8]"
              }`}
            >
              <span
                className={`absolute left-[3px] top-[3px] size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.28)] transition-transform duration-200 ${
                  buildingPreview ? "translate-x-4" : ""
                }`}
              />
            </span>
            <span className={buildingPreview ? "text-fg" : undefined}>生成预览</span>
          </button>
        ) : null}
        <button type="button" className={tbGhost} aria-label="刷新预览" title="刷新预览" onClick={onRefresh}>
          <Icon name="refresh" size={16} />
        </button>

        {showViewControls && (
          <div role="group" aria-label="查看方式" className="inline-flex flex-none rounded-[10px] bg-surface-warm p-0.5">
            <button
              id="viewPreviewBtn"
              type="button"
              aria-pressed={mode === "preview"}
              onClick={() => onModeChange("preview")}
              className={`${segBtn} ${mode === "preview" ? "bg-white font-semibold text-fg shadow-card" : ""}`}
            >
              <Icon name="eye" size={14} />
              预览
            </button>
            <button
              id="viewCodeBtn"
              type="button"
              aria-pressed={mode === "code"}
              onClick={() => onModeChange("code")}
              className={`${segBtn} ${mode === "code" ? "bg-white font-semibold text-fg shadow-card" : ""}`}
            >
              <Icon name="code" size={14} />
              代码
            </button>
          </div>
        )}

        {showViewControls && mode === "preview" && (
          <DeviceSwitcher
            device={project.device}
            resetKey={`${project.id}|${project.device}|${project.kind}|${mode}`}
            onSelect={onSelectDevice}
            disabled={project.draft === true}
          />
        )}

        {showViewControls &&
        mode === "preview" &&
        (onScreenshot ||
          onToggleComment ||
          onToggleCommentsPanel ||
          (zoom !== undefined && onZoomChange)) ? (
          <div className="ml-auto flex flex-none items-center gap-1.5">
            {onScreenshot ? (
              <button
                type="button"
                data-testid="canvas-screenshot-to-chat"
                aria-label="截图发送到对话输入框"
                data-tooltip="截图发送到对话输入框"
                data-tooltip-placement="bottom"
                onClick={onScreenshot}
                className={tbGhost}
              >
                <Icon name="camera" size={16} />
              </button>
            ) : null}
            {onToggleComment ? (
              <button
                type="button"
                data-testid="canvas-comment-toggle"
                aria-pressed={commentMode}
                aria-label={commentMode ? "退出注释模式" : "注释"}
                data-tooltip={commentMode ? "退出注释模式" : "注释"}
                data-tooltip-placement="bottom"
                onClick={onToggleComment}
                className={commentMode ? tbGhostActive : tbGhost}
              >
                <Icon name="comment-plus" size={16} />
              </button>
            ) : null}
            {onToggleDraw ? (
              <button
                type="button"
                data-testid="canvas-draw-toggle"
                aria-pressed={drawMode}
                aria-label="标记"
                data-tooltip="标记"
                data-tooltip-placement="bottom"
                onClick={onToggleDraw}
                className={drawMode ? tbGhostActive : tbGhost}
              >
                <Icon name="marker" size={16} />
              </button>
            ) : null}
            {onToggleEdit ? (
              <button
                type="button"
                data-testid="manual-edit-mode-toggle"
                aria-pressed={editMode}
                aria-label={editMode ? "退出编辑" : "编辑"}
                data-tooltip={editMode ? "退出编辑" : "编辑"}
                data-tooltip-placement="bottom"
                onClick={onToggleEdit}
                className={editMode ? tbGhostActive : tbGhost}
              >
                <Icon name="edit-line" size={16} />
              </button>
            ) : null}
            {onToggleCommentsPanel ? (
              <button
                type="button"
                data-testid="canvas-comments-panel-toggle"
                aria-pressed={commentsPanelOpen}
                aria-label={commentsPanelOpen ? "收起评论" : "评论"}
                data-tooltip={commentsPanelOpen ? "收起评论" : "评论"}
                data-tooltip-placement="bottom"
                onClick={onToggleCommentsPanel}
                className={`relative ${commentsPanelOpen ? tbGhostActive : tbGhost}`}
              >
                <Icon name="chat" size={16} />
                {commentCount > 0 ? (
                  <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
                    {commentCount > 99 ? "99+" : commentCount}
                  </span>
                ) : null}
              </button>
            ) : null}
            {zoom !== undefined && onZoomChange ? (
              <ZoomMenu zoom={zoom} onChange={onZoomChange} />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

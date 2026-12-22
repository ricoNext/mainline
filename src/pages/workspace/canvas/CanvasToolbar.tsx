import { Icon } from "../../../icons";
import type { CanvasMode, Device, Project } from "../../../types";
import { DeviceSwitcher } from "./DeviceSwitcher";
import { PresentMenu, type PresentMode } from "./PresentView";

const tbGhost =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[10px] border-0 bg-transparent text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm";
const fileActionIcon =
  "inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border-0 bg-surface-warm text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-[#eef0f3] hover:text-fg";
const segBtn =
  "inline-flex h-[30px] items-center gap-1.5 rounded-lg border-0 bg-transparent px-3 text-md font-medium text-muted transition-[background-color,color,box-shadow] duration-[180ms] ease-out hover:text-fg";
const toolbarRow =
  "flex items-center gap-1.5 max-[760px]:overflow-x-auto max-[760px]:[scrollbar-width:none] max-[760px]:[&>*]:flex-none";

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
}

/**
 * 文件操作区（对齐 OpenDesign 的 filePrimaryActions）：
 * 通过 WorkspaceTabs 注入到标签栏右侧，而不是单独占据下方的工具栏。
 * 仅当前活动文件是 HTML 时由 CanvasPanel 挂载。
 * 导出、分享、在编辑器中打开尚未实现，先不展示。
 */
export function CanvasFileActions({
  projectId,
  presentAvailable = false,
  onPresent,
  versionsAvailable = false,
  versionsOpen = false,
  onToggleVersions,
}: CanvasFileActionsProps) {
  if (!(presentAvailable && onPresent) && !versionsAvailable) return null;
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
}

/** 查看器工具栏：生成预览开关 / 刷新 / 预览|代码 / 设备 */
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
      </div>
    </div>
  );
}

import { Icon } from "../../../icons";
import type { CanvasMode, Device, Project } from "../../../types";
import { DeviceSwitcher } from "./DeviceSwitcher";
import { PresentMenu, type PresentMode } from "./PresentView";

const tbGhost =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[10px] border-0 bg-transparent text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm";
const tbChip =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[10px] border-0 bg-surface-warm text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-[#eef0f3] hover:text-fg";
const btnTb =
  "inline-flex h-[34px] items-center justify-center gap-1.5 rounded-[10px] border-0 bg-surface-warm px-3.5 text-md font-medium text-fg2 transition-[background-color,color] duration-[180ms] ease-out hover:bg-[#eef0f3] hover:text-fg disabled:cursor-not-allowed disabled:opacity-50";
const segBtn =
  "inline-flex h-[30px] items-center gap-1.5 rounded-lg border-0 bg-transparent px-3 text-md font-medium text-muted transition-[background-color,color,box-shadow] duration-[180ms] ease-out hover:text-fg";
const toolbarRow =
  "flex items-center justify-end gap-1.5 max-[760px]:overflow-x-auto max-[760px]:[scrollbar-width:none] max-[760px]:[&>*]:flex-none";

interface CanvasToolbarProps {
  project: Project;
  mode: CanvasMode;
  onModeChange: (mode: CanvasMode) => void;
  onSelectDevice: (device: Device) => void;
  onRefresh: () => void;
  onShare: () => void;
  onExport: () => void;
  /** 本轮写出了 HTML 且仍在生成：显示构建预览开关（与 OpenDesign 的预览开关一致） */
  buildingAvailable?: boolean;
  /** 构建预览是否开启（关闭时回到普通实时预览） */
  buildingPreview?: boolean;
  onBuildingPreviewChange?: (on: boolean) => void;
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

/** 画布顶部工具栏：纯展示，状态与回调都由 CanvasPanel 传入 */
export function CanvasToolbar({
  project,
  mode,
  onModeChange,
  onSelectDevice,
  onRefresh,
  onShare,
  onExport,
  buildingAvailable = false,
  buildingPreview = true,
  onBuildingPreviewChange,
  presentAvailable = false,
  onPresent,
  versionsAvailable = false,
  versionsOpen = false,
  onToggleVersions,
}: CanvasToolbarProps) {
  return (
    <div className="flex flex-none flex-col gap-1.5 border-b border-border-soft bg-white px-4 pb-3 pt-2.5 max-[760px]:gap-1 max-[760px]:px-3 max-[760px]:pb-2.5 max-[760px]:pt-2">
      {/* 第一行：演示 / 历史 / 导出 / 分享 / 头像 / 更多 */}
      <div className={toolbarRow}>
        <span className="flex-1" />
        <PresentMenu
          available={presentAvailable && Boolean(onPresent)}
          resetKey={`${project.id}|${presentAvailable ? "ready" : "empty"}`}
          onPresent={(mode) => onPresent?.(mode)}
        />
        <button
          type="button"
          data-version-entry="true"
          disabled={!versionsAvailable}
          aria-label="历史版本"
          aria-expanded={versionsOpen}
          title={versionsAvailable ? "历史版本" : "生成原型后可查看历史版本"}
          onClick={() => onToggleVersions?.()}
          className={`${tbChip} disabled:cursor-not-allowed disabled:opacity-45 ${
            versionsOpen ? "bg-[#eef0f3] text-fg" : ""
          }`}
        >
          <Icon name="history" size={16} />
        </button>
        <button id="exportBtn" type="button" onClick={onExport} className={btnTb}>
          <Icon name="download" size={15} />
          导出
        </button>
        <button
          id="shareBtn"
          type="button"
          onClick={onShare}
          className="inline-flex h-[34px] items-center justify-center gap-1.5 rounded-[10px] border-0 bg-[#1f2225] px-3.5 text-md font-semibold text-white transition-[background-color,color] duration-[180ms] ease-out hover:bg-[#2b2f33] hover:text-white active:bg-[#14171a]"
        >
          <Icon name="share" size={15} />
          分享
        </button>
        <span
          aria-hidden="true"
          className="inline-flex h-[30px] w-[30px] flex-none items-center justify-center rounded-lg bg-[#1f2225] text-white"
        >
          <Icon name="cube" size={15} />
        </span>
        <button type="button" className={tbGhost} aria-label="更多" title="更多">
          <Icon name="chevron-down" size={15} />
        </button>
      </div>

      {/* 第二行：生成预览开关 / 刷新 / 预览|代码 / 设备 / 工具 / 缩放 */}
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

        <DeviceSwitcher
          device={project.device}
          resetKey={`${project.id}|${project.device}|${project.kind}|${mode}`}
          onSelect={onSelectDevice}
          disabled={project.draft === true}
        />

        <span className="flex-1" aria-hidden="true" />
        <button type="button" className={tbGhost} aria-label="截图" title="截图">
          <Icon name="camera" size={16} />
        </button>
        <button type="button" className={tbGhost} aria-label="添加评论" title="添加评论">
          <Icon name="comment-plus" size={16} />
        </button>
        <button type="button" className={tbGhost} aria-label="标记" title="标记">
          <Icon name="marker" size={16} />
        </button>
        <button type="button" className={tbGhost} aria-label="批注" title="批注">
          <Icon name="pen" size={16} />
        </button>
        <span
          aria-hidden="true"
          className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-[10px] bg-surface-warm text-fg2"
        >
          <Icon name="chat" size={15} />
        </span>
        <span id="zoomLabel" className="whitespace-nowrap px-1 text-md font-semibold tabular-nums text-fg2">
          100%
        </span>
      </div>
    </div>
  );
}

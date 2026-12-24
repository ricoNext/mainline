import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { PrototypeFile } from "../../../daemon/api";
import { KIND_META } from "../../../data";
import type { CanvasMode, Project } from "../../../types";
import { CanvasPending, PrototypeBuildingView } from "./PrototypeBuilding";
import { PrototypeCode, PrototypePreview, type PrototypeArtifactInfo } from "./PrototypeView";
import { ManualEditPreview } from "./ManualEditPreview";
import type { RunStep } from "./prototypeRun";
import { TemplateView } from "./Templates";

interface CanvasFrameProps {
  project: Project;
  mode: CanvasMode;
  /** 外部刷新次数：产物版本变化后递增，预览据此重新加载 */
  revision: number;
  /** 项目原型入口的状态：undefined 未读到 / null 还没有 / 对象 已生成 */
  artifact: PrototypeArtifactInfo | null | undefined;
  /** 原型项目中的全部文件 */
  files: PrototypeFile[];
  /** 当前选中的文件（相对路径）；缺省跟随入口 */
  activeFile: string | null;
  /** 当前项目是否有进行中的回合 */
  running: boolean;
  /** 是否处于构建预览（运行中且本轮写出了 HTML，且用户没有关掉） */
  building: boolean;
  /** 本轮运行步骤（构建预览的步骤流 / 生成中占位使用） */
  steps: RunStep[];
  /** 原型两轮阶段：规划轮 / 生产轮（决定生成中舞台的标题文案） */
  phase: "planning" | "production";
  /** 预览缩放比例（百分比，100 为原始大小）；代码视图不缩放 */
  zoom: number;
  /** 叠加在预览画面之上的画布层（原型注释标记与编辑框） */
  overlay?: ReactNode;
  /** 是否处于标记（Draw）模式：冻结预览刷新并禁用 iframe 指针事件，避免画布与页面抢事件 */
  drawActive?: boolean;
  /** 是否处于手动编辑模式：冻结预览刷新，改用带编辑桥的预览文档 */
  editActive?: boolean;
  /** 递增即请求编辑模式安全退出（提交未保存的文本 / 样式） */
  editExitRequest?: number;
  /** 编辑模式安全退出成功后回调 */
  onEditExit?: () => void;
  /** 手动编辑成功写盘后回调（刷新产物版本与文件列表） */
  onEditSaved?: () => void;
  /** 编辑模式下触发截图（双击 Meta 热键） */
  onEditScreenshot?: () => void;
}

/**
 * 预览帧：按设备宽度展示。
 * - 运行中且本轮写出了 index.html：构建预览（实时重载 + 光标巡游 + 步骤 dock）；
 * - 已有 index.html：真实原型预览 / 源码；
 * - 还没有 index.html：运行中显示生成中与步骤流，草稿回合无产物显示提示，
 *   已生成项目保留按类型的模板预览（与旧行为一致）。
 */
export function CanvasFrame({
  project,
  mode,
  revision,
  artifact,
  files,
  activeFile,
  running,
  building,
  steps,
  phase,
  zoom,
  overlay,
  drawActive = false,
  editActive = false,
  editExitRequest = 0,
  onEditExit,
  onEditSaved,
  onEditScreenshot,
}: CanvasFrameProps) {
  const device = project.device;
  const meta = KIND_META[project.kind] || KIND_META.landing;
  const frameWidth =
    device === "mobile" ? "w-[400px]" : device === "tablet" ? "w-[600px]" : "w-full";
  // 预览缩放：按设备基准宽度渲染后整体缩放，外层容器按缩放后的尺寸占位，滚动条保持正确
  const scale = mode === "preview" && zoom > 0 ? zoom / 100 : 1;
  const canvasBodyRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [frameHeight, setFrameHeight] = useState(0);
  // 标记 / 编辑模式下冻结预览刷新，避免后台写盘 / 轮询触发 iframe 重载导致画布失配
  const previewFrozen = drawActive || editActive;
  const versionKey = `${revision}-${artifact?.version ?? ""}`;
  const frozenVersionRef = useRef(versionKey);
  if (!previewFrozen) frozenVersionRef.current = versionKey;
  const effectiveVersionKey = previewFrozen ? frozenVersionRef.current : versionKey;

  // 桌面预览跟随画布可用宽度（与原来的 w-full 一致）；测量画布内容区宽度
  useLayoutEffect(() => {
    const el = canvasBodyRef.current;
    if (!el) return;
    const measure = () => {
      const style = window.getComputedStyle(el);
      const paddingX =
        (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      setViewportWidth(Math.max(0, el.clientWidth - paddingX));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 帧的自然高度（transform 不影响布局高度）：外层容器据此占位
  useLayoutEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => setFrameHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const deviceWidth = device === "mobile" ? 400 : device === "tablet" ? 600 : null;
  const baseWidth = deviceWidth ?? (viewportWidth > 0 ? viewportWidth : null);
  const codeText = `<section data-design="${project.kind}">\n  <h1>${project.name}</h1>\n  <p>${meta.summary}</p>\n</section>`;

  const hasPrototype = artifact !== null && artifact !== undefined;
  const selected =
    files.find((file) => file.relativePath === activeFile) ??
    (artifact ? files.find((file) => file.relativePath === artifact.relativePath) ?? artifact : null) ??
    files[0] ??
    null;
  const draft = !!project.draft;
  const mobile = device === "mobile";
  // 产物版本并入刷新键：轮询发现文件改写时，即使外部 revision 没变也会重载
  const artifactRevision = hasPrototype
    ? `${effectiveVersionKey}-${selected?.relativePath ?? ""}`
    : effectiveVersionKey;

  let body;
  if (mode === "code") {
    if (files.length > 0) {
      body = (
        <PrototypeCode
          projectId={project.id}
          file={selected?.relativePath}
          fileInfo={selected}
          revision={artifactRevision}
        />
      );
    } else if (running) {
      body = <CanvasPending status="running" steps={steps} phase={phase} compact />;
    } else if (draft) {
      body = <CanvasPending status="empty" steps={steps} compact />;
    } else {
      body = <pre className="m-0 whitespace-pre-wrap font-mono text-[12px] leading-[1.6] text-fg2">{codeText}</pre>;
    }
  } else if (selected && selected.kind !== "html") {
    body = (
      <PrototypeCode
        projectId={project.id}
        file={selected.relativePath}
        fileInfo={selected}
        revision={artifactRevision}
      />
    );
  } else if (building && !drawActive && !editActive && hasPrototype) {
    body = (
      <PrototypeBuildingView
        projectId={project.id}
        artifact={artifact}
        file={selected ?? artifact}
        revision={revision}
        steps={steps}
        mobile={mobile}
      />
    );
  } else if (selected && selected.kind === "html") {
    // 任意项目里打开的 HTML 都直接预览（普通对话项目上传的页面没有 artifact）
    body = editActive ? (
      <ManualEditPreview
        key={`edit-${project.id}|${selected.relativePath}`}
        projectId={project.id}
        relativePath={selected.relativePath}
        path={selected.path}
        mobile={mobile}
        scale={scale}
        exitRequest={editExitRequest}
        onExit={() => onEditExit?.()}
        onSaved={() => onEditSaved?.()}
        onScreenshot={() => onEditScreenshot?.()}
      />
    ) : (
      <PrototypePreview
        path={selected.path}
        revision={artifactRevision}
        mobile={mobile}
        projectId={project.id}
        relativePath={selected.relativePath}
      />
    );
  } else if (hasPrototype && selected) {
    body = (
      <PrototypePreview
        path={selected.path}
        revision={artifactRevision}
        mobile={mobile}
        projectId={project.id}
        relativePath={selected.relativePath}
      />
    );
  } else if (running) {
    body = <CanvasPending status="running" steps={steps} phase={phase} />;
  } else if (draft) {
    body = <CanvasPending status="empty" steps={steps} />;
  } else {
    body = <TemplateView kind={project.kind} mobile={mobile} />;
  }

  const flush = mode === "preview" && (hasPrototype || running);

  return (
    <div
      ref={canvasBodyRef}
      id="canvasBody"
      style={drawActive && device !== "desktop" ? { paddingBottom: 104 } : undefined}
      className="flex min-h-0 flex-[1_1_0px] items-start overflow-auto overscroll-contain p-5 max-[760px]:p-3"
    >
      <div
        className={`mx-auto flex-none ${baseWidth ? "" : "w-full"}`}
        style={
          baseWidth
            ? {
                width: baseWidth * scale,
                height: frameHeight > 0 ? frameHeight * scale : undefined,
              }
            : undefined
        }
      >
        <div
          ref={frameRef}
          id="frame"
          style={{
            width: baseWidth ? `${baseWidth}px` : undefined,
            transform: scale !== 1 ? `scale(${scale})` : undefined,
            transformOrigin: "top left",
          }}
          className={`${baseWidth ? "" : frameWidth} ${drawActive ? "preview-draw-active" : ""} overflow-hidden rounded-xl border border-border bg-white shadow-raised transition-[width] duration-[260ms] ease-out`}
        >
          <div id="frameView" className={flush ? "p-0" : "p-5"}>
            <div className="relative">
              {body}
              {overlay}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

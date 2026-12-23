import type { PrototypeFile } from "../../../daemon/api";
import { KIND_META } from "../../../data";
import type { CanvasMode, Project } from "../../../types";
import { CanvasPending, PrototypeBuildingView } from "./PrototypeBuilding";
import { PrototypeCode, PrototypePreview, type PrototypeArtifactInfo } from "./PrototypeView";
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
}: CanvasFrameProps) {
  const device = project.device;
  const meta = KIND_META[project.kind] || KIND_META.landing;
  const frameWidth =
    device === "mobile" ? "w-[400px]" : device === "tablet" ? "w-[600px]" : "w-full";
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
    ? `${revision}-${artifact.version}-${selected?.relativePath ?? ""}`
    : revision;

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
  } else if (building && hasPrototype) {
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
    body = <PrototypePreview path={selected.path} revision={artifactRevision} mobile={mobile} />;
  } else if (hasPrototype && selected) {
    body = <PrototypePreview path={selected.path} revision={artifactRevision} mobile={mobile} />;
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
      id="canvasBody"
      className="flex min-h-0 flex-[1_1_0px] items-start justify-center overflow-y-auto overscroll-contain p-5 max-[760px]:p-3"
    >
      <div
        id="frame"
        className={`${frameWidth} max-w-full overflow-hidden rounded-xl border border-border bg-white shadow-raised transition-[width] duration-[260ms] ease-out max-[560px]:w-full`}
      >
        <div id="frameView" className={flush ? "p-0" : "p-5"}>
          {body}
        </div>
      </div>
    </div>
  );
}

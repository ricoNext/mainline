import { KIND_META } from "../../../data";
import type { CanvasMode, Project } from "../../../types";
import { TemplateView } from "./Templates";

interface CanvasFrameProps {
  project: Project;
  mode: CanvasMode;
}

/** 预览帧：按设备宽度展示，或展示代码视图（纯展示） */
export function CanvasFrame({ project, mode }: CanvasFrameProps) {
  const device = project.device;
  const meta = KIND_META[project.kind] || KIND_META.landing;
  const frameWidth =
    device === "mobile" ? "w-[400px]" : device === "tablet" ? "w-[600px]" : "w-full";
  const codeText = `<section data-design="${project.kind}">\n  <h1>${project.name}</h1>\n  <p>${meta.summary}</p>\n</section>`;

  return (
    <div
      id="canvasBody"
      className="flex min-h-0 flex-[1_1_0px] items-start justify-center overflow-y-auto overscroll-contain p-5 max-[760px]:p-3"
    >
      <div
        id="frame"
        className={`${frameWidth} max-w-full overflow-hidden rounded-xl border border-border bg-white shadow-raised transition-[width] duration-[260ms] ease-out max-[560px]:w-full`}
      >
        <div aria-hidden="true" className="flex items-center gap-2 border-b border-border-soft bg-white px-3.5 py-2.5">
          <span className="flex gap-1.5">
            <span className="h-[9px] w-[9px] rounded-full bg-[#cfd4db]" />
            <span className="h-[9px] w-[9px] rounded-full bg-[#cfd4db]" />
            <span className="h-[9px] w-[9px] rounded-full bg-[#cfd4db]" />
          </span>
          <span
            id="frameUrl"
            className="flex h-6 min-w-0 flex-1 items-center justify-center rounded-full bg-surface-warm px-2.5 font-mono text-xs text-muted"
          >
            {meta.url}
          </span>
        </div>
        <div id="frameView" className="p-5">
          {mode === "code" ? (
            <pre className="m-0 whitespace-pre-wrap font-mono text-[12px] leading-[1.6] text-fg2">
              {codeText}
            </pre>
          ) : (
            <TemplateView kind={project.kind} mobile={device === "mobile"} />
          )}
        </div>
      </div>
    </div>
  );
}

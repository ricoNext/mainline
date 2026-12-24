import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { prototypeSource } from "../../../daemon/api";
import { Icon } from "../../../icons";
import {
  buildPreviewDocument,
  isBuildFocusReady,
  parseBuildFocusResult,
  parseBuildFocusSections,
  previewBuildFocusRequest,
  prototypeBaseHref,
  type PreviewSection,
} from "./prototypeBridge";
import type { PrototypeArtifactInfo } from "./PrototypeView";
import { PrototypePreview } from "./PrototypeView";
import { stepText, type RunStep } from "./prototypeRun";
import { ThinkingOrb } from "./ThinkingOrb";

/** 光标在页面上每停留一处新区块的时间：够看清标题，又不拖过下一次写入 */
const SECTION_DWELL_MS = 1200;
/** 光标不贴边画：中心点至少离边这么远 */
const EDGE_MARGIN = 26;

interface FocusRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 本轮工具调用的步骤流：最旧在上、当前步骤在最下并跟随尾部。
 * 不在运行中时什么都不渲染（它所在的 dock 只用于报告正在进行的活）。
 */
export function RunStepFeed({
  running,
  steps,
  className = "",
}: {
  running: boolean;
  steps: readonly RunStep[];
  className?: string;
}) {
  const listRef = useRef<HTMLUListElement | null>(null);
  const ordered = running ? steps.slice(-12) : [];
  const newestId = ordered.length > 0 ? ordered[ordered.length - 1].id : null;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
    const first = list.firstElementChild as HTMLElement | null;
    const last = list.lastElementChild as HTMLElement | null;
    const contentHeight = first && last ? last.offsetTop + last.offsetHeight - first.offsetTop : 0;
    if (contentHeight > list.clientHeight + 1) list.setAttribute("data-overflowing", "true");
    else list.removeAttribute("data-overflowing");
  }, [newestId, ordered.length]);

  if (!running) return null;
  return (
    <ul
      ref={listRef}
      data-testid="run-step-feed"
      className={`run-step-feed m-0 flex list-none flex-col gap-0.5 overflow-hidden p-0 ${className}`}
    >
      {ordered.length === 0 ? (
        <li className="feed-item flex-none truncate text-[13px] leading-[1.4] text-muted">思考中</li>
      ) : (
        ordered.map((step, index) => {
          const current = index === ordered.length - 1;
          return (
            <li
              key={step.id}
              data-current={current ? "true" : undefined}
              className={`feed-item flex-none truncate ${
                current ? "text-[13px] leading-[1.4] text-muted" : "text-[12px] leading-[1.35] text-meta"
              }`}
            >
              {stepText(step)}
            </li>
          );
        })
      )}
    </ul>
  );
}

interface PrototypeBuildingViewProps {
  projectId: string;
  artifact: PrototypeArtifactInfo;
  /** 当前预览文件（缺省为入口 HTML） */
  file?: { relativePath: string; path: string } | null;
  /** 外部刷新键（版本号 + 手动刷新）：变化即重载 */
  revision: string | number;
  steps: RunStep[];
  mobile: boolean;
}

/**
 * 生成中的构建预览：iframe 实时加载正在写的 index.html，
 * 光标沿页面区块巡游并标注正在写的部分，左下角 dock 给出文件名与本轮步骤流。
 *
 * 与 OpenDesign 的构建预览一致：它是一块展示而非编辑器（不接收指针事件），
 * 每次写入后重载；轨迹由页面注入的桥上报。源码读不出来（例如超过大小上限）时
 * 退回普通 iframe 预览，至少还能看到页面本身。
 */
export function PrototypeBuildingView({
  projectId,
  artifact,
  file,
  revision,
  steps,
  mobile,
}: PrototypeBuildingViewProps) {
  const target = file ?? artifact;
  const [doc, setDoc] = useState<{ version: string; html: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [focus, setFocus] = useState<FocusRect | null>(null);
  const [walk, setWalk] = useState<{ sections: PreviewSection[]; index: number } | null>(null);
  const seenSectionsRef = useRef<Set<string>>(new Set());
  const requestIdRef = useRef<string | null>(null);

  const current = steps.length > 0 ? steps[steps.length - 1] : null;
  const anchor = current?.anchor ?? null;
  const reloadKey = `${artifact.version}-${revision}`;

  // 文件每被改写一次就读一次最新源码；小幅延迟让写盘落稳，避免读到半份文件
  useEffect(() => {
    let alive = true;
    setFailed(false);
    const timer = window.setTimeout(() => {
      prototypeSource(projectId, target.relativePath)
        .then((source) => {
          if (!alive) return;
          if (source === null) {
            setFailed(true);
            return;
          }
          setDoc({ version: reloadKey, html: source });
        })
        .catch((err) => {
          console.error("[prototype] 读取构建预览失败：", err);
          if (alive) setFailed(true);
        });
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [projectId, reloadKey, target.relativePath]);

  // 换了页面：已看过的区块清空，下一次上报的全部算新落下的部分
  useEffect(() => {
    seenSectionsRef.current = new Set();
    setWalk(null);
  }, [projectId, target.relativePath]);

  useEffect(() => {
    setFocus(null);
  }, [reloadKey]);

  const srcDoc = useMemo(
    () =>
      doc
        ? buildPreviewDocument(doc.html, {
            baseHref: prototypeBaseHref(target.path),
            version: doc.version,
          })
        : null,
    [doc, target.path],
  );

  const request = useCallback((text: string | null, section: string | null) => {
    const target = frameRef.current?.contentWindow;
    if (!target) return;
    const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    requestIdRef.current = requestId;
    setFocus(null);
    target.postMessage(previewBuildFocusRequest(requestId, text, section), "*");
  }, []);

  const requestAnchor = useCallback(() => request(anchor, null), [request, anchor]);

  // 新步骤 / 重载之后把光标重新指回当前步骤的位置；巡游新的区块时让巡游接管
  useEffect(() => {
    if (walk) return;
    requestAnchor();
  }, [requestAnchor, srcDoc, walk]);

  // 新出现的区块按文档顺序逐个停一下，每个标注它的标题
  useEffect(() => {
    if (!walk) return;
    const stop = walk.sections[walk.index];
    if (!stop) {
      setWalk(null);
      return;
    }
    request(null, stop.key);
    const timer = window.setTimeout(() => {
      setWalk((tour) => {
        if (!tour) return null;
        const next = tour.index + 1;
        return next < tour.sections.length ? { ...tour, index: next } : null;
      });
    }, SECTION_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [walk, request]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      // iframe 沙箱没有 allow-same-origin，来源身份只能靠窗口本身
      if (event.source !== frameRef.current?.contentWindow) return;
      if (isBuildFocusReady(event.data)) {
        requestAnchor();
        return;
      }
      const sections = parseBuildFocusSections(event.data);
      if (sections) {
        const seen = seenSectionsRef.current;
        const fresh = sections.filter((section) => !seen.has(section.key));
        for (const section of sections) seen.add(section.key);
        // 没有新部分：这次只改了已有区块内部，当前步骤的锚点更准
        if (fresh.length > 0) setWalk({ sections: fresh, index: 0 });
        return;
      }
      const result = parseBuildFocusResult(event.data);
      if (!result || result.requestId !== requestIdRef.current) return;
      setFocus(
        result.found
          ? { x: result.x, y: result.y, width: result.width, height: result.height }
          : null,
      );
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [requestAnchor]);

  // 源码读不出来时退回普通预览（asset 地址直接加载，不经桥）
  if (failed) {
    return (
      <PrototypePreview
        path={target.path}
        revision={reloadKey}
        mobile={mobile}
        projectId={projectId}
        relativePath={target.relativePath}
      />
    );
  }

  const stop = walk ? walk.sections[walk.index] ?? null : null;
  const caption = stop ? stop.label : current ? stepText(current) : "思考中";
  const cursorStyle = focus
    ? {
        transform: `translate3d(${Math.max(EDGE_MARGIN, focus.x + focus.width / 2)}px, ${Math.max(
          EDGE_MARGIN,
          focus.y + focus.height / 2,
        )}px, 0)`,
      }
    : undefined;

  return (
    <div
      data-testid="prototype-building"
      className={`relative w-full overflow-hidden bg-white ${
        mobile ? "h-[min(760px,82vh)]" : "h-[min(820px,80vh)]"
      }`}
    >
      {srcDoc ? (
        <iframe
          ref={frameRef}
          title="原型构建预览"
          srcDoc={srcDoc}
          // 与 OpenDesign 一致：生成的不可信页面只允许脚本，不给 same-origin
          sandbox="allow-scripts"
          tabIndex={-1}
          onLoad={requestAnchor}
          className="pointer-events-none absolute inset-0 h-full w-full border-0 bg-white"
        />
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-muted">正在加载页面…</div>
      )}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[2]">
        {focus ? (
          <span
            data-testid="build-focus-cursor"
            className="absolute left-0 top-0 block h-[22px] w-[22px] transition-transform duration-[260ms] ease-out"
            style={cursorStyle}
          >
            <span className="build-cursor-ring absolute -inset-[6px] rounded-full border-2 border-accent" />
            <svg
              className="absolute inset-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)]"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
            >
              <path
                d="M9.4 13V8a1.8 1.8 0 0 1 3.6 0v4.6c0-.9.7-1.6 1.6-1.6.9 0 1.6.7 1.6 1.6 0-.9.7-1.6 1.6-1.6.9 0 1.6.7 1.6 1.6v3.1c0 2.4-1.9 4.3-4.3 4.3h-1.9c-1.4 0-2.7-.7-3.5-1.9l-2.4-3.6a1.6 1.6 0 0 1 2.4-2l.7.9Z"
                fill="#fff"
                stroke="#1a1a1a"
                strokeWidth="1.1"
                strokeLinejoin="round"
              />
            </svg>
            <span className="absolute left-3.5 top-[22px] max-w-[320px] truncate rounded-full bg-white px-2.5 py-1 text-xs font-semibold leading-[1.35] text-accent shadow-[0_4px_14px_rgba(0,0,0,0.14)]">
              {caption}
            </span>
          </span>
        ) : null}
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3 z-[3] max-w-[calc(100%-24px)] rounded-lg border border-border-soft bg-white/90 px-3 py-2 shadow-raised backdrop-blur-sm">
        <p className="m-0 mb-1 text-sm font-semibold text-fg" role="status">
          {target.relativePath}
        </p>
        <RunStepFeed running steps={steps} className="max-h-[74px] max-w-[min(340px,60vw)] text-left" />
      </div>
    </div>
  );
}

interface CanvasPendingProps {
  status: "running" | "empty";
  steps: RunStep[];
  /** 原型两轮阶段：规划轮显示「正在规划原型」，生产轮显示「正在生成原型」 */
  phase?: "planning" | "production";
  /** 代码视图里空间较小：压缩高度 */
  compact?: boolean;
}

/**
 * 还没有 index.html 时的画布内容：
 * - running：生成中的占位与步骤流（不显示假模板，避免误以为已经生成）；
 * - empty：草稿回合结束却没有产物（失败或中途停止），提示可回对话重试。
 */
/**
 * 还没有写出 index.html 时的生成中舞台（对齐 OpenDesign 的生成/加载动效）：
 * 网格底 + 扫光线 + 漂浮点阵球徽标 + 扫光标题 + 不定进度条 + 微光骨架，
 * 左下角 dock 沿用构建预览的布局（index.html + 本轮步骤流）。
 */
function GeneratingStage({
  steps,
  phase,
  compact,
}: {
  steps: RunStep[];
  phase: "planning" | "production";
  compact: boolean;
}) {
  const current = steps.length > 0 ? steps[steps.length - 1] : null;
  const title = phase === "planning" ? "正在规划原型" : "正在生成原型";
  const caption = current ? stepText(current) : phase === "planning" ? "规划中" : "思考中";
  if (compact) {
    return (
      <div
        data-testid="canvas-generating"
        className="gen-stage flex min-h-[180px] flex-col items-center justify-center gap-3 p-6"
      >
        <span aria-hidden="true" className="gen-sweep" />
        <div className="relative z-[1] flex items-center gap-3">
          <span aria-hidden="true" className="gen-emblem gen-emblem--compact">
            <span className="gen-emblem__grid" />
            <span className="gen-emblem__mark">
              <ThinkingOrb size={28} />
            </span>
          </span>
          <div className="min-w-0 text-left">
            <div className="gen-shimmer text-md font-semibold">{title}</div>
            <div className="mt-0.5 flex max-w-[240px] items-center gap-1.5 text-xs text-muted" role="status">
              <span aria-hidden="true" className="size-1 flex-none animate-pulse rounded-full bg-accent" />
              <span className="truncate">{caption}</span>
            </div>
          </div>
        </div>
        <div className="gen-progress relative z-[1] w-full max-w-[320px]" role="progressbar" aria-label={title}>
          <span />
        </div>
        {steps.length > 0 ? (
          <RunStepFeed running steps={steps} className="relative z-[1] max-h-[60px] w-full max-w-[320px] text-left" />
        ) : null}
      </div>
    );
  }
  return (
    <div
      data-testid="canvas-generating"
      className="gen-stage flex min-h-[460px] items-center justify-center px-6 py-10"
    >
      <span aria-hidden="true" className="gen-sweep" />
      <div className="relative z-[1] flex w-full max-w-[520px] flex-col items-center gap-4 text-center">
        <span aria-hidden="true" className="gen-emblem">
          <span className="gen-emblem__grid" />
          <span className="gen-emblem__mark">
            <ThinkingOrb size={52} />
          </span>
        </span>
        <div className="flex flex-col items-center gap-1.5">
          <div className="gen-shimmer text-xl font-semibold tracking-[-0.01em]">{title}</div>
          <div className="flex max-w-[340px] items-center gap-1.5 text-md text-muted" role="status">
            <span aria-hidden="true" className="size-1.5 flex-none animate-pulse rounded-full bg-accent" />
            <span className="truncate">{caption}</span>
          </div>
        </div>
        <div className="gen-progress w-full max-w-[320px]" role="progressbar" aria-label={title}>
          <span />
        </div>
        <div aria-hidden="true" className="gen-skeleton w-full max-w-[360px]">
          <span />
          <span />
          <span />
        </div>
      </div>
      {/* 与构建预览的 dock 同一位置与结构：第一份页面落地时这里不会跳 */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-[2] max-w-[calc(100%-24px)] rounded-lg border border-border-soft bg-white/90 px-3 py-2 text-left shadow-raised backdrop-blur-sm">
        <p className="m-0 mb-1 text-sm font-semibold text-fg" role="status">
          index.html
        </p>
        <RunStepFeed running steps={steps} className="max-h-[74px] max-w-[min(340px,60vw)] text-left" />
      </div>
    </div>
  );
}

export function CanvasPending({ status, steps, phase = "production", compact = false }: CanvasPendingProps) {
  if (status === "empty") {
    return (
      <div
        data-testid="canvas-empty-draft"
        className={`flex flex-col items-center justify-center gap-2 text-center ${
          compact ? "min-h-[180px] p-6" : "min-h-[340px] p-8"
        }`}
      >
        <div aria-hidden="true" className="gen-empty-fan mb-1">
          <span className="gen-empty-card gen-empty-card--left">
            <Icon name="pen" size={18} />
          </span>
          <span className="gen-empty-card gen-empty-card--front">
            <Icon name="layout" size={20} />
          </span>
          <span className="gen-empty-card gen-empty-card--right">
            <Icon name="monitor" size={18} />
          </span>
        </div>
        <p className="m-0 text-md font-semibold text-fg2">还没有可预览的原型</p>
        <p className="m-0 max-w-[320px] text-sm leading-[1.6] text-muted">
          本轮还没有写出原型页面，可以在对话里重试或继续补充需求。
        </p>
      </div>
    );
  }
  return <GeneratingStage steps={steps} phase={phase} compact={compact} />;
}

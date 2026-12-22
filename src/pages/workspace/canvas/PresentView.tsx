import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { prototypeSource, type PrototypeFile } from "../../../daemon/api";
import { Icon } from "../../../icons";
import {
  buildPresentDocument,
  isPresentEscape,
  prototypeBaseHref,
} from "./prototypeBridge";
import { prototypeFrameSrc, type PrototypeArtifactInfo } from "./PrototypeView";

/** 演示方式：在当前窗口铺满，或进入全屏演示 */
export type PresentMode = "window" | "fullscreen";

/** 打开演示时「按 Esc 退出」提示的停留时长（与 OpenDesign 一致） */
const ESC_HINT_MS = 3600;

const menuItemCls =
  "present-menu__item flex h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-lg border-0 bg-transparent px-2.5 text-left text-md font-medium text-fg2 transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm focus-visible:bg-surface-warm focus-visible:outline-none";

interface PresentMenuProps {
  /** 是否已有可演示的原型产物 */
  available: boolean;
  /** 项目 / 可用状态变化时收起菜单 */
  resetKey: string;
  onPresent: (mode: PresentMode) => void;
}

/**
 * 演示下拉按钮（对齐 OpenDesign 的 Present 菜单）：
 * - 在窗口内铺满演示；
 * - 全屏演示（Tauri 切窗口全屏，浏览器退回 Fullscreen API）。
 * 没有原型产物时按钮置灰，不弹出菜单。
 */
export function PresentMenu({ available, resetKey, onPresent }: PresentMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMenuOpen(false);
  }, [resetKey]);

  useEffect(() => {
    if (!available) setMenuOpen(false);
  }, [available]);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointer = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const handleKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [menuOpen]);

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      wrapRef.current?.querySelectorAll<HTMLButtonElement>(".present-menu__item") ?? [],
    );
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = (idx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setMenuOpen(false);
      triggerRef.current?.focus();
    }
  };

  const pick = (mode: PresentMode) => {
    setMenuOpen(false);
    onPresent(mode);
  };

  const title = available ? "演示" : "原型生成后可演示";

  return (
    <div ref={wrapRef} className="relative inline-flex flex-none">
      <button
        ref={triggerRef}
        type="button"
        disabled={!available}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls="presentMenu"
        aria-label="演示"
        title={title}
        onClick={() => setMenuOpen((v) => !v)}
        onKeyDown={(e) => {
          if (!available || e.key !== "ArrowDown") return;
          e.preventDefault();
          setMenuOpen(true);
          window.requestAnimationFrame(() => {
            wrapRef.current?.querySelector<HTMLButtonElement>(".present-menu__item")?.focus();
          });
        }}
        className={`inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border-0 text-fg2 transition-[background-color,color] duration-[180ms] ease-out disabled:cursor-not-allowed disabled:opacity-45 ${
          menuOpen
            ? "bg-[#eef0f3] text-fg"
            : "bg-surface-warm hover:bg-[#eef0f3] hover:text-fg"
        }`}
      >
        <Icon name="monitor" size={16} />
      </button>

      {menuOpen && available ? (
        <div
          id="presentMenu"
          role="menu"
          aria-label="演示方式"
          onKeyDown={handleMenuKeyDown}
          className="absolute right-0 top-[calc(100%+6px)] z-40 min-w-[196px] rounded-xl border border-border bg-white p-1 shadow-raised"
        >
          <button type="button" role="menuitem" className={menuItemCls} onClick={() => pick("window")}>
            <span aria-hidden="true" className="inline-flex w-4 justify-center text-muted">
              <Icon name="eye" size={14} />
            </span>
            <span>在当前窗口演示</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={menuItemCls}
            onClick={() => pick("fullscreen")}
          >
            <span aria-hidden="true" className="inline-flex w-4 justify-center text-muted">
              <Icon name="maximize" size={14} />
            </span>
            <span>全屏演示</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

interface PrototypePresentProps {
  /** 是否进入系统全屏（窗口铺满窗口的演示总是启用） */
  fullscreen: boolean;
  projectId: string;
  artifact: PrototypeArtifactInfo;
  /** 当前演示的文件（缺省为入口 HTML） */
  file?: PrototypeFile | null;
  /** 外部刷新键：变化时重新读取源码并刷新演示内容 */
  revision: string | number;
  onClose: () => void;
}

/**
 * 原型演示浮层（对齐 OpenDesign 的 in-tab presentation）：
 * - 挂载即打开，铺满整个窗口（黑色底、覆盖标题栏与应用界面）；
 * - 读取 index.html 源码并套用与构建预览相同的 `<base>` / 存储垫片，
 *   额外注入 Esc 桥；源码读不出来（例如超过 2 MB）时退回 asset 地址直接加载；
 * - 右上角常驻退出按钮（焦点进入 iframe 后 Esc 不再冒泡到宿主，必须有可点的出口）；
 * - 首次打开顶部短暂显示「按 Esc 退出演示」；
 * - Esc、iframe 内 Esc、退出按钮均可关闭，关闭时恢复全屏状态。
 */
export function PrototypePresent({
  fullscreen,
  projectId,
  artifact,
  file,
  revision,
  onClose,
}: PrototypePresentProps) {
  const target = file ?? artifact;
  const overlayRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [doc, setDoc] = useState<{ version: string; html: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [hint, setHint] = useState(true);
  const version = `${artifact.version}-${revision}`;

  // 读取源码并构建演示文档；失败或源码为空时退回 asset 地址加载
  useEffect(() => {
    let alive = true;
    setDoc(null);
    setFailed(false);
    prototypeSource(projectId, target.relativePath)
      .then((source) => {
        if (!alive) return;
        if (source === null) setFailed(true);
        else setDoc({ version, html: source });
      })
      .catch((err) => {
        console.error("[prototype] 读取演示源码失败：", err);
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [projectId, version, target.relativePath]);

  const srcDoc = useMemo(
    () =>
      doc
        ? buildPresentDocument(doc.html, {
            baseHref: prototypeBaseHref(target.path),
            version: doc.version,
          })
        : null,
    [doc, target.path],
  );

  // 顶部「按 Esc 退出演示」提示：打开 3.6 秒后收起
  useEffect(() => {
    setHint(true);
    const timer = window.setTimeout(() => setHint(false), ESC_HINT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // 宿主文档 Esc 与 iframe 内 Esc（桥发消息）都退出演示
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onCloseRef.current();
    };
    const onMessage = (e: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      if (isPresentEscape(e.data)) onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("message", onMessage);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMessage);
    };
  }, []);

  // 全屏：Tauri 使用窗口全屏（不依赖 WebView 的 Fullscreen API）；
  // 浏览器预览退回元素全屏，退出全屏时同步退出演示。
  useEffect(() => {
    if (!fullscreen) return;
    if (isTauri()) {
      let active = true;
      void getCurrentWindow()
        .setFullscreen(true)
        .catch((err) => console.error("[prototype] 进入全屏失败：", err));
      return () => {
        if (!active) return;
        active = false;
        void getCurrentWindow()
          .setFullscreen(false)
          .catch((err) => console.error("[prototype] 退出全屏失败：", err));
      };
    }

    const el = overlayRef.current;
    if (!el || typeof el.requestFullscreen !== "function") return;
    let requested = false;
    const onFullscreenChange = () => {
      if (requested && !document.fullscreenElement) {
        requested = false;
        onCloseRef.current();
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    requested = true;
    void el.requestFullscreen().catch(() => {
      requested = false;
    });
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
        void document.exitFullscreen().catch(() => {});
      }
    };
  }, [fullscreen]);

  return createPortal(
    <div
      ref={overlayRef}
      className="present-overlay group fixed inset-0 z-[1050] flex bg-black"
      role="dialog"
      aria-modal="true"
      aria-label="原型演示"
    >
      {srcDoc !== null ? (
        <iframe
          ref={frameRef}
          title="原型演示"
          srcDoc={srcDoc}
          // 与 OpenDesign 一致：不可信产物只给脚本与表单，不给 same-origin
          sandbox="allow-scripts allow-forms"
          className="block h-full w-full flex-1 border-0 bg-white"
        />
      ) : failed ? (
        <iframe
          ref={frameRef}
          title="原型演示"
          src={prototypeFrameSrc(target.path, revision)}
          sandbox="allow-scripts allow-forms allow-same-origin"
          className="block h-full w-full flex-1 border-0 bg-white"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-base text-white/70">
          正在加载演示…
        </div>
      )}

      <button
        type="button"
        className="present-exit-btn absolute right-3 top-[calc(env(safe-area-inset-top,0px)+12px)] z-[1002] inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/20 bg-black/45 text-white/70 opacity-[0.55] transition-[opacity,background-color,color] duration-200 ease-out hover:bg-black/70 hover:text-white focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent group-hover:opacity-100"
        onClick={() => onCloseRef.current()}
        title="退出演示（Esc）"
        aria-label="退出演示"
      >
        <Icon name="x" size={14} />
      </button>

      {hint ? (
        <div
          className="present-esc-hint pointer-events-none absolute left-1/2 top-[calc(env(safe-area-inset-top,0px)+22px)] z-[1002] inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-white/[0.14] bg-[rgba(20,20,22,0.72)] px-4 py-2 text-sm font-semibold tracking-[0.01em] text-white/90 shadow-[0_12px_40px_rgba(0,0,0,0.45)] backdrop-blur-[14px]"
          role="status"
        >
          按 Esc 退出演示
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AGENT_CHANNELS, CHOICE_DEFAULT } from "../data";
import { Icon } from "../icons";
import type { AgentCatalog, AgentChannel, AgentOption, AgentSelection } from "../types";
import type { CatalogStatus } from "../hooks/useAgentCatalog";
import claudeLogo from "../assets/providers/claude.svg";
import codebuddyLogo from "../assets/providers/codebuddy.svg";
import codexLogo from "../assets/providers/codex.svg";
import grokLogo from "../assets/providers/grok-build.svg";
import opencodeLogo from "../assets/providers/opencode.svg";
import qoderLogo from "../assets/providers/qoder.svg";
import traeCliLogo from "../assets/providers/trae-cli.png";
import piLogo from "../assets/providers/pi.svg";
import qwenLogo from "../assets/providers/qwen.svg";
import kimiLogo from "../assets/providers/kimi.svg";
import deepseekLogo from "../assets/providers/deepseek.svg";
import mimoLogo from "../assets/providers/mimo.svg";

/** 模型供应商控件的全部输入（由工作区持有并逐层传入，控件本身无状态副作用） */
export interface AgentControl {
  agent: AgentChannel;
  /** 当前供应商的选择（已对齐到目录） */
  selection: AgentSelection;
  catalog: AgentCatalog | null;
  catalogStatus: CatalogStatus;
  /** 本机检测到的可用渠道；null 表示不限制（浏览器预览） */
  availableAgents: AgentChannel[] | null;
  /** 是否正在扫描本机 CLI（首次扫描且尚无结果时显示扫描提示） */
  scanningAgents: boolean;
  onAgentChange: (agent: AgentChannel) => void;
  onSelectionChange: (patch: Partial<AgentSelection>) => void;
  /** 重新读取当前供应商的模型目录 */
  reloadCatalog: () => void;
}

interface AgentPickerProps {
  control: AgentControl;
  notify: (message: string) => void;
}

interface PanelPosition {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PANEL_WIDTH = 464;
const PANEL_HEIGHT = 360;
const VIEWPORT_EDGE = 12;

/**
 * 供应商 / 模型 / 推理强度的统一选择器（欢迎区与项目对话输入区共用）。
 * 触发按钮只展示当前供应商的品牌图标；弹层由三部分组成：
 * - 左侧供应商图标栏；
 * - 顶部跨供应商搜索框与刷新按钮，右侧当前供应商的模型列表；
 * - 底部推理强度滑杆与最快跳到最高档的按钮。
 * 使用 portal 与 fixed 定位避免被输入区容器裁剪，外部点击 / Esc 收起。
 */
export function AgentPicker({ control, notify }: AgentPickerProps) {
  const [open, setOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [panelPosition, setPanelPosition] = useState<PanelPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const {
    agent,
    selection,
    catalog,
    catalogStatus,
    availableAgents,
    scanningAgents,
    onAgentChange,
    onSelectionChange,
    reloadCatalog,
  } = control;

  const channel = AGENT_CHANNELS.find((c) => c.key === agent) ?? AGENT_CHANNELS[0];
  const providerChannels =
    availableAgents === null
      ? AGENT_CHANNELS
      : AGENT_CHANNELS.filter((c) => availableAgents.includes(c.key));
  const scanningProviders =
    availableAgents !== null && scanningAgents && availableAgents.length === 0;
  const noAvailableProviders =
    availableAgents !== null && !scanningAgents && availableAgents.length === 0;
  // 已扫描完成但当前渠道不可用：模型与推理强度区不给假加载态，改为明确提示
  const agentUnavailable =
    availableAgents !== null && !scanningAgents && !availableAgents.includes(agent);
  const modelLabel =
    selection.model !== CHOICE_DEFAULT ? catalog?.models.find((o) => o.id === selection.model)?.label : undefined;

  const modelTokens = modelQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleModels =
    modelTokens.length === 0
      ? catalog?.models ?? []
      : (catalog?.models ?? []).filter((o) => {
          const haystack = `${o.label} ${o.id}`.toLowerCase();
          return modelTokens.every((token) => haystack.includes(token));
        });

  const efforts = catalog?.efforts ?? [];
  const effortIndex = Math.max(
    0,
    efforts.findIndex((option) => option.id === selection.effort),
  );
  const currentEffort = efforts[effortIndex];
  // 底部右侧按钮：快速跳到最高可用档位（优先实际最高档，不虚构目录外档位）
  const highestEffort = [...efforts].reverse().find((option) => option.id !== CHOICE_DEFAULT) ?? null;
  const highestLabel = highestEffort
    ? highestEffort.label && highestEffort.label !== highestEffort.id
      ? highestEffort.label
      : "最高"
    : "最高";
  const atHighestEffort = !!highestEffort && selection.effort === highestEffort.id;
  const effortDisabled = !catalog || agentUnavailable || efforts.length <= 1;
  const refreshing = catalogStatus === "loading" && !agentUnavailable;

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.max(280, Math.min(PANEL_WIDTH, viewportWidth - VIEWPORT_EDGE * 2));
    const height = Math.max(220, Math.min(PANEL_HEIGHT, viewportHeight - VIEWPORT_EDGE * 2));
    const left = Math.min(
      Math.max(VIEWPORT_EDGE, rect.right - width),
      Math.max(VIEWPORT_EDGE, viewportWidth - width - VIEWPORT_EDGE),
    );
    let top = rect.top - 8 - height;
    if (top < VIEWPORT_EDGE) {
      top = Math.min(viewportHeight - height - VIEWPORT_EDGE, rect.bottom + 8);
    }
    top = Math.max(VIEWPORT_EDGE, top);
    setPanelPosition((prev) =>
      prev &&
      prev.top === top &&
      prev.left === left &&
      prev.width === width &&
      prev.height === height
        ? prev
        : { top, left, width, height },
    );
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const frame = window.requestAnimationFrame(() => {
      updatePosition();
      searchRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const handleDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handleDocDown);
    return () => document.removeEventListener("mousedown", handleDocDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updatePosition) : null;
    if (panelRef.current) observer?.observe(panelRef.current);
    if (triggerRef.current) observer?.observe(triggerRef.current);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  // 每次收起清空模型搜索词，避免下次打开仍停留在旧过滤条件
  useEffect(() => {
    if (!open) setModelQuery("");
  }, [open]);

  const pickAgent = (key: AgentChannel) => {
    if (key === agent) return;
    setModelQuery("");
    onAgentChange(key);
    const label = AGENT_CHANNELS.find((c) => c.key === key)?.label ?? key;
    notify(`已切换到 ${label}`);
  };

  const pickFirstMatch = () => {
    const first = visibleModels[0];
    if (first) onSelectionChange({ model: first.id });
  };

  const handlePanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
  };

  const hasProviderRail = !scanningProviders && !noAvailableProviders;

  return (
    <span className="relative inline-flex flex-none">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`模型供应商：${channel.label}${modelLabel ? `，模型 ${modelLabel}` : ""}`}
        title={`模型：${channel.label}${modelLabel ? ` · ${modelLabel}` : ""}`}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 w-8 flex-none items-center justify-center rounded-full border-0 bg-transparent p-0 transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm focus-visible:bg-surface-warm focus-visible:outline-none"
      >
        <ProviderLogo agent={agent} size={20} />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={panelId}
            role="dialog"
            aria-label="模型供应商、模型与推理强度"
            onKeyDown={handlePanelKeyDown}
            style={{
              top: panelPosition?.top ?? 0,
              left: panelPosition?.left ?? 0,
              width: panelPosition?.width ?? PANEL_WIDTH,
              height: panelPosition?.height ?? PANEL_HEIGHT,
              visibility: panelPosition ? "visible" : "hidden",
            }}
            className="fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-border bg-white shadow-deep"
          >
            <div className="flex h-[48px] flex-none items-center gap-2 border-b border-border-soft px-3.5">
              <Icon name="search" size={16} className="flex-none text-muted" />
              <input
                ref={searchRef}
                type="search"
                autoComplete="off"
                spellCheck={false}
                value={modelQuery}
                onChange={(event) => setModelQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && modelQuery) {
                    event.preventDefault();
                    event.stopPropagation();
                    setModelQuery("");
                  } else if (event.key === "Enter" && modelTokens.length > 0) {
                    event.preventDefault();
                    pickFirstMatch();
                  }
                }}
                placeholder="搜索模型…"
                aria-label="搜索模型"
                className="min-w-0 flex-1 border-0 bg-transparent text-base text-fg outline-none placeholder:text-meta [&::-webkit-search-cancel-button]:hidden"
              />
              {modelQuery && (
                <button
                  type="button"
                  aria-label="清空模型搜索"
                  title="清空搜索"
                  onClick={() => {
                    setModelQuery("");
                    searchRef.current?.focus({ preventScroll: true });
                  }}
                  className="inline-flex size-7 flex-none items-center justify-center rounded-full border-0 bg-transparent p-0 text-muted transition-[background-color,color] duration-[180ms] ease-out hover:bg-surface-warm hover:text-fg focus-visible:outline-none"
                >
                  <Icon name="x" size={14} />
                </button>
              )}
              <button
                type="button"
                aria-label="重新读取模型目录"
                title="重新读取模型目录"
                disabled={refreshing || agentUnavailable || scanningProviders}
                onClick={() => {
                  setModelQuery("");
                  reloadCatalog();
                }}
                className="inline-flex size-8 flex-none items-center justify-center rounded-full border-0 bg-transparent p-0 text-fg2 transition-[background-color,color,opacity] duration-[180ms] ease-out hover:bg-surface-warm focus-visible:bg-surface-warm focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Icon name="refresh" size={16} className={refreshing ? "animate-spin" : ""} />
              </button>
            </div>

            <div className="flex min-h-0 flex-1">
              {hasProviderRail && (
                <div
                  role="group"
                  aria-label="供应商"
                  className="flex w-[52px] flex-none flex-col items-center gap-1 overflow-y-auto border-r border-border-soft px-1.5 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {providerChannels.map((c) => {
                    const selected = c.key === agent;
                    return (
                      <button
                        key={c.key}
                        type="button"
                        aria-pressed={selected}
                        aria-label={`供应商：${c.label}`}
                        title={selected ? `${c.label}（当前）` : `切换到 ${c.label}`}
                        onClick={() => pickAgent(c.key)}
                        className={`inline-flex size-9 flex-none items-center justify-center rounded-[11px] border-0 p-0 transition-[background-color,box-shadow] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                          selected
                            ? "bg-surface-warm shadow-[0_0_0_1px_rgba(16,24,40,0.08)]"
                            : "bg-transparent hover:bg-surface-warm"
                        }`}
                      >
                        <ProviderLogo agent={c.key} size={22} />
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {hasProviderRail && !agentUnavailable && (
                  <div className="flex h-[38px] flex-none items-center gap-2 px-3.5">
                    <span className="truncate text-sm font-semibold text-fg">{channel.label}</span>
                    <span className="truncate text-xs text-muted">
                      本机 {channel.cli} CLI
                      {catalog ? ` · ${catalog.live ? "实时目录" : "内置列表"}` : ""}
                    </span>
                  </div>
                )}

                <div className="flex min-h-0 flex-1 flex-col">
                  {scanningProviders ? (
                    <CenteredHint>正在扫描本机 CLI…</CenteredHint>
                  ) : noAvailableProviders ? (
                    <CenteredHint>PATH 中未发现可用 CLI，请在设置中安装后重新扫描。</CenteredHint>
                  ) : agentUnavailable ? (
                    <CenteredHint>当前供应商未检测到可用 CLI，请在设置中安装后重新扫描。</CenteredHint>
                  ) : catalog ? (
                    <div
                      role="listbox"
                      aria-label={`${channel.label} 模型`}
                      className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]"
                    >
                      {visibleModels.length === 0 && modelTokens.length > 0 ? (
                        <p className="px-2.5 py-2.5 text-sm text-muted">
                          没有匹配「{modelQuery.trim()}」的模型
                        </p>
                      ) : (
                        visibleModels.map((option) => (
                          <ModelRow
                            key={option.id}
                            selected={selection.model === option.id}
                            onClick={() => onSelectionChange({ model: option.id })}
                            title={option.label}
                          />
                        ))
                      )}
                    </div>
                  ) : (
                    <StatusHint status={catalogStatus} />
                  )}
                </div>
              </div>
            </div>

            <div className="flex h-[54px] flex-none items-center gap-3 border-t border-border-soft px-3.5">
              <span
                className="w-8 flex-none truncate text-center text-sm font-semibold text-fg"
                aria-hidden="true"
              >
                {catalog ? currentEffort?.label ?? "默认" : "—"}
              </span>
              <EffortSlider
                options={efforts}
                index={effortIndex}
                disabled={effortDisabled}
                onChange={(effort) => onSelectionChange({ effort })}
              />
              <button
                type="button"
                aria-pressed={atHighestEffort}
                title={
                  highestEffort
                    ? `切换到最高推理强度（${highestEffort.label}）`
                    : "当前供应商没有可切换的推理强度"
                }
                disabled={!highestEffort || agentUnavailable || !catalog}
                onClick={() => {
                  if (highestEffort) onSelectionChange({ effort: highestEffort.id });
                }}
                className={`inline-flex h-8 min-w-[64px] flex-none items-center justify-center rounded-full border px-3 text-sm font-medium transition-[background-color,border-color,color,opacity] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${
                  atHighestEffort
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-border bg-white text-fg2 hover:border-border-strong hover:bg-surface-warm"
                }`}
              >
                {highestLabel}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}

function EffortSlider({
  options,
  index,
  disabled,
  onChange,
}: {
  options: AgentOption[];
  index: number;
  disabled: boolean;
  onChange: (effort: string) => void;
}) {
  const max = Math.max(0, options.length - 1);
  const safeIndex = Math.min(Math.max(index, 0), max);
  const pct = max === 0 ? 0 : (safeIndex / max) * 100;
  const label = options[safeIndex]?.label ?? "";
  return (
    <div
      className={`relative h-8 min-w-0 flex-1 rounded-full ${
        disabled ? "opacity-45" : ""
      }`}
    >
      <input
        type="range"
        min={0}
        max={max}
        step={1}
        value={safeIndex}
        disabled={disabled || max === 0}
        aria-label="推理强度"
        aria-valuetext={label}
        onChange={(event) => {
          const next = options[Number(event.target.value)];
          if (next) onChange(next.id);
        }}
        className="peer absolute inset-0 z-20 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <div className="pointer-events-none absolute inset-x-2 top-1/2 h-2 -translate-y-1/2 rounded-full">
        <span className="absolute inset-0 rounded-full bg-border" />
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-fg"
          style={{ width: `${pct}%` }}
        />
        {options.map((option, i) => {
          const left = max === 0 ? 0 : (i / max) * 100;
          const active = i <= safeIndex;
          return (
            <span
              key={option.id}
              className={`absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full ${
                active ? "bg-white" : "bg-meta"
              }`}
              style={{ left: `${left}%` }}
            />
          );
        })}
        <span
          className="absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-fg shadow-[0_1px_4px_rgba(16,24,40,0.28)]"
          style={{ left: `${pct}%` }}
        />
      </div>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full peer-focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)]"
      />
    </div>
  );
}

/**
 * 供应商图标（公开的品牌标识，来自 LobeHub Icons，MIT 许可）：触发按钮只展示图标，不展示全称。
 */
const PROVIDER_LOGOS: Record<AgentChannel, string> = {
  claude: claudeLogo,
  codebuddy: codebuddyLogo,
  codex: codexLogo,
  "grok-build": grokLogo,
  opencode: opencodeLogo,
  qoder: qoderLogo,
  "trae-cli": traeCliLogo,
  pi: piLogo,
  qwen: qwenLogo,
  kimi: kimiLogo,
  deepseek: deepseekLogo,
  "deepseek-harness": deepseekLogo,
  mimo: mimoLogo,
};

export function ProviderLogo({ agent, size = 16 }: { agent: AgentChannel; size?: number }) {
  return (
    <img
      src={PROVIDER_LOGOS[agent]}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className="flex-none"
      style={{ width: size, height: size }}
    />
  );
}

function CenteredHint({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex flex-1 items-center justify-center px-4 py-6 text-center text-sm leading-relaxed text-muted">
      {children}
    </p>
  );
}

function StatusHint({ status }: { status: CatalogStatus }) {
  const text = status === "error" ? "无法读取本机 CLI 列表，仅可使用默认" : "正在读取…";
  return <CenteredHint>{text}</CenteredHint>;
}

interface ModelRowProps {
  selected: boolean;
  onClick: () => void;
  title: string;
}

function ModelRow({ selected, onClick, title }: ModelRowProps) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      title={title}
      onClick={onClick}
      className={`flex min-h-[40px] w-full cursor-pointer items-center gap-2 rounded-lg border-0 px-2.5 py-1.5 text-left text-base transition-[background-color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
        selected
          ? "bg-accent-soft font-semibold text-accent"
          : "bg-transparent text-fg2 hover:bg-surface-warm"
      }`}
    >
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span
        aria-hidden="true"
        className={`flex-none ${selected ? "opacity-100" : "opacity-0"}`}
      >
        <Icon name="check" size={15} />
      </span>
    </button>
  );
}

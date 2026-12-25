import { useEffect, useRef, useState, type ReactNode } from "react";
import { AGENT_CHANNELS, CHOICE_DEFAULT } from "../data";
import { Icon } from "../icons";
import type { AgentCatalog, AgentChannel, AgentSelection } from "../types";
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
}

interface AgentPickerProps {
  control: AgentControl;
  notify: (message: string) => void;
}

/**
 * 供应商 / 模型 / 推理强度的统一选择器（欢迎区与项目对话输入区共用）。
 * 触发按钮对齐 OpenDesign：只展示当前供应商的品牌图标（无状态点、模型名与下拉箭头），
 * 透明度/浅灰圆底仅作 hover 反馈；弹层向上展开，分三段：供应商 / 模型 / 推理强度。
 * 外部点击 / Esc 收起。
 */
export function AgentPicker({ control, notify }: AgentPickerProps) {
  const [open, setOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null);
  const {
    agent,
    selection,
    catalog,
    catalogStatus,
    availableAgents,
    scanningAgents,
    onAgentChange,
    onSelectionChange,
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

  useEffect(() => {
    if (!open) return;
    const handleDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handleDocDown);
    return () => document.removeEventListener("mousedown", handleDocDown);
  }, [open]);

  // 每次收起（或切换供应商）都清空模型搜索词，避免下次打开仍停留在旧过滤条件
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

  return (
    <span ref={rootRef} className="relative inline-flex flex-none">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`模型供应商：${channel.label}${modelLabel ? `，模型 ${modelLabel}` : ""}`}
        title={`模型：${channel.label}${modelLabel ? ` · ${modelLabel}` : ""}`}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 w-8 flex-none items-center justify-center rounded-full border-0 bg-transparent p-0 transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm focus-visible:bg-surface-warm focus-visible:outline-none"
      >
        <ProviderLogo agent={agent} size={20} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="模型供应商、模型与推理强度"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
            }
          }}
          className="absolute bottom-[calc(100%+6px)] right-0 z-30 w-[272px] rounded-xl border border-border bg-white p-2 shadow-raised"
        >
          <Section title="供应商">
            {scanningProviders ? (
              <p className="px-2.5 py-2 text-sm text-muted">正在扫描本机 CLI…</p>
            ) : noAvailableProviders ? (
              <p className="px-2.5 py-2 text-sm leading-relaxed text-muted">
                PATH 中未发现可用 CLI，请在设置中安装后重新扫描。
              </p>
            ) : (
              providerChannels.map((c) => {
                const selected = c.key === agent;
                return (
                  <OptionRow
                    key={c.key}
                    selected={selected}
                    onClick={() => pickAgent(c.key)}
                    ariaLabel={c.label}
                    leading={<ProviderLogo agent={c.key} />}
                    subtitle={`本机 ${c.cli} CLI`}
                  />
                );
              })
            )}
          </Section>

          <Section title="模型" divider>
            {agentUnavailable ? (
              <p className="px-2.5 py-1.5 text-sm leading-relaxed text-muted">
                当前供应商未检测到可用 CLI，请在设置中安装后重新扫描。
              </p>
            ) : catalog ? (
              <>
                {catalog.models.length > 0 && (
                  <div className="mx-0.5 mb-1.5 flex h-8 items-center gap-2 rounded-lg border border-border bg-surface-warm px-2 text-muted focus-within:border-accent-border focus-within:bg-white">
                    <Icon name="search" size={14} />
                    <input
                      type="search"
                      autoFocus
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
                      className="min-w-0 flex-1 border-0 bg-transparent text-sm text-fg outline-none placeholder:text-meta"
                    />
                    {modelQuery && (
                      <button
                        type="button"
                        aria-label="清空模型搜索"
                        onClick={() => setModelQuery("")}
                        className="inline-flex size-5 flex-none items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted hover:text-fg"
                      >
                        <Icon name="x" size={13} />
                      </button>
                    )}
                  </div>
                )}
                <div className="max-h-[196px] overflow-y-auto">
                  {visibleModels.length === 0 && modelTokens.length > 0 ? (
                    <p className="px-2.5 py-2.5 text-sm text-muted">没有匹配「{modelQuery.trim()}」的模型</p>
                  ) : (
                    visibleModels.map((o) => (
                      <OptionRow
                        key={o.id}
                        selected={selection.model === o.id}
                        onClick={() => onSelectionChange({ model: o.id })}
                        title={o.label}
                      />
                    ))
                  )}
                </div>
              </>
            ) : (
              <StatusHint status={catalogStatus} />
            )}
          </Section>

          <Section title="推理强度" divider>
            {agentUnavailable ? (
              <p className="px-2.5 py-1.5 text-sm leading-relaxed text-muted">
                当前供应商未检测到可用 CLI，请在设置中安装后重新扫描。
              </p>
            ) : catalog ? (
              <div className="flex flex-wrap gap-1.5 px-1 pb-1">
                {catalog.efforts.map((o) => {
                  const selected = selection.effort === o.id;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onSelectionChange({ effort: o.id })}
                      className={`inline-flex h-[28px] items-center rounded-full border px-3 text-sm font-medium transition-[background-color,border-color,color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                        selected
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-transparent bg-surface-warm text-fg2 hover:text-fg"
                      }`}
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <StatusHint status={catalogStatus} />
            )}
          </Section>
        </div>
      )}
    </span>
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

function Section({ title, children, divider = false }: { title: string; children: ReactNode; divider?: boolean }) {
  return (
    <div
      role="group"
      aria-label={title}
      className={`pb-1 ${divider ? "mt-1 border-t border-border-soft" : ""}`}
    >
      <div className="px-2.5 pb-1 pt-2 text-xs font-medium text-muted">{title}</div>
      {children}
    </div>
  );
}

function StatusHint({ status }: { status: CatalogStatus }) {
  const text = status === "error" ? "无法读取本机 CLI 列表，仅可使用默认" : "正在读取…";
  return <p className="px-2.5 py-1.5 text-sm text-muted">{text}</p>;
}

interface OptionRowProps {
  selected: boolean;
  onClick: () => void;
  /** 行内主文本；与 leading 二选一或同时使用 */
  title?: string;
  /** 无文本时（如供应商行只显示图标）用于无障碍名称 */
  ariaLabel?: string;
  /** 行首图标 */
  leading?: ReactNode;
  subtitle?: string;
}

function OptionRow({ selected, onClick, title, ariaLabel, leading, subtitle }: OptionRowProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={ariaLabel}
      onClick={onClick}
      className={`flex min-h-[32px] w-full cursor-pointer items-center gap-2 rounded-lg border-0 px-2.5 py-1 text-left text-md font-medium transition-[background-color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
        selected ? "bg-accent-soft font-semibold text-accent" : "bg-transparent text-fg2 hover:bg-surface-warm"
      }`}
    >
      {leading && <span className="flex flex-none items-center">{leading}</span>}
      <span className="flex min-w-0 flex-col items-start leading-tight">
        {title && <span className="truncate">{title}</span>}
        {subtitle && (
          <span className={`text-xs font-normal ${selected ? "text-accent" : "text-muted"}`}>{subtitle}</span>
        )}
      </span>
      <span aria-hidden="true" className={`ml-auto flex-none ${selected ? "opacity-100" : "opacity-0"}`}>
        <Icon name="check" size={14} />
      </span>
    </button>
  );
}

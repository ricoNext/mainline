import { useEffect, useRef, useState, type ReactNode } from "react";
import { AGENT_CHANNELS, CHOICE_DEFAULT } from "../data";
import { Icon } from "../icons";
import type { AgentCatalog, AgentChannel, AgentSelection } from "../types";
import type { CatalogStatus } from "../hooks/useAgentCatalog";
import claudeLogo from "../assets/providers/claude.svg";
import codebuddyLogo from "../assets/providers/codebuddy.svg";

/** 模型供应商控件的全部输入（由工作区持有并逐层传入，控件本身无状态副作用） */
export interface AgentControl {
  agent: AgentChannel;
  /** 当前供应商的选择（已对齐到目录） */
  selection: AgentSelection;
  catalog: AgentCatalog | null;
  catalogStatus: CatalogStatus;
  onAgentChange: (agent: AgentChannel) => void;
  onSelectionChange: (patch: Partial<AgentSelection>) => void;
}

interface AgentPickerProps {
  control: AgentControl;
  notify: (message: string) => void;
}

/**
 * 供应商 / 模型 / 推理强度的统一选择器（欢迎区与项目对话输入区共用）。
 * 触发按钮显示当前供应商（若选了具体模型则附带模型名）；弹层向上展开，分三段：供应商 / 模型 / 推理强度。
 * 外部点击 / Esc 收起。
 */
export function AgentPicker({ control, notify }: AgentPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const { agent, selection, catalog, catalogStatus, onAgentChange, onSelectionChange } = control;

  const channel = AGENT_CHANNELS.find((c) => c.key === agent) ?? AGENT_CHANNELS[0];
  const modelLabel =
    selection.model !== CHOICE_DEFAULT ? catalog?.models.find((o) => o.id === selection.model)?.label : undefined;

  useEffect(() => {
    if (!open) return;
    const handleDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handleDocDown);
    return () => document.removeEventListener("mousedown", handleDocDown);
  }, [open]);

  const pickAgent = (key: AgentChannel) => {
    if (key === agent) return;
    onAgentChange(key);
    const label = AGENT_CHANNELS.find((c) => c.key === key)?.label ?? key;
    notify(`已切换到 ${label}`);
  };

  return (
    <span ref={rootRef} className="relative inline-flex flex-none">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`模型供应商：${channel.label}${modelLabel ? `，模型 ${modelLabel}` : ""}`}
        title="切换模型供应商、模型与推理强度"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-[34px] items-center gap-2 rounded-full bg-surface-warm px-3 text-sm font-medium text-fg2 transition-[background-color] duration-[180ms] ease-out hover:bg-[#eef0f3] hover:text-fg"
      >
        <span className="h-2 w-2 flex-none rounded-full bg-success" aria-hidden="true" />
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-fg">
          <ProviderLogo agent={agent} />
          {modelLabel && <span className="font-normal text-muted">· {modelLabel}</span>}
          <Icon name="chevron-down" size={13} className="text-muted" />
        </span>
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
            {AGENT_CHANNELS.map((c) => {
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
            })}
          </Section>

          <Section title="模型" divider>
            {catalog ? (
              <div className="max-h-[196px] overflow-y-auto">
                {catalog.models.map((o) => (
                  <OptionRow
                    key={o.id}
                    selected={selection.model === o.id}
                    onClick={() => onSelectionChange({ model: o.id })}
                    title={o.label}
                  />
                ))}
              </div>
            ) : (
              <StatusHint status={catalogStatus} />
            )}
          </Section>

          <Section title="推理强度" divider>
            {catalog ? (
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
};

function ProviderLogo({ agent }: { agent: AgentChannel }) {
  return <img src={PROVIDER_LOGOS[agent]} alt="" aria-hidden="true" width={16} height={16} className="flex-none" />;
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

import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ProviderLogo } from "../../../components/AgentPicker";
import { DialogShell, dlgClose } from "../../../components/DialogShell";
import { ExternalLink } from "../../../components/ExternalLink";
import { AGENT_CHANNELS, AVATAR_COLORS, CUSTOM_INSTRUCTIONS_MAX, DEFAULT_PREFS, FMT_LABEL, PALETTE_SWATCHES } from "../../../data";
import { resolveSelection, useAgentCatalog, type CatalogStatus } from "../../../hooks/useAgentCatalog";
import {
  deepSeekHarnessNeedsSetup,
  type AgentDetectionControl,
} from "../../../hooks/useAgentDetection";
import type { AppUpdater } from "../../../hooks/useUpdater";
import type { CloudAuthControl } from "../../../hooks/useAuth";
import { Icon, type IconName } from "../../../icons";
import {
  FAILURE_SOUNDS,
  SUCCESS_SOUNDS,
  playSound,
  type SoundOption,
} from "../../../sound";
import type {
  AgentCatalog,
  AgentChannel,
  AgentSelection,
  ExportFmt,
  NotificationPrefs,
  PaletteKey,
  Prefs,
  SoundId,
} from "../../../types";
import { AccountSection } from "./AccountSection";
import { LogsSection } from "./LogsSection";
import { SettingsCard } from "./SettingsCard";

export type SectionId = "account" | "general" | "models" | "instructions" | "logs" | "about";

const SECTIONS: { id: SectionId; label: string; hint: string; icon: IconName }[] = [
  { id: "account", label: "账号", hint: "云账号登录与退出", icon: "user" },
  { id: "general", label: "通用", hint: "配色与默认导出", icon: "settings" },
  { id: "models", label: "模型与提供商", hint: "本机 CLI / 模型与推理强度", icon: "sliders" },
  { id: "instructions", label: "指令与规则", hint: "全局自定义指令", icon: "pen" },
  { id: "logs", label: "运行日志", hint: "运行时报错与警告", icon: "terminal" },
  { id: "about", label: "关于", hint: "版本与运行环境", icon: "cube" },
];

interface SettingsDialogProps {
  open: boolean;
  prefs: Prefs;
  /** 设置修改即保存（自动保存），由工作区写入本地偏好 */
  onChange: (next: Prefs) => void;
  onClose: () => void;
  /** 应用内更新状态（关于分区的手动检查与安装弹窗） */
  updater: AppUpdater;
  /** 本机 CLI 探测状态（可用渠道 / 可安装折叠区 / 重新扫描） */
  agentDetection: AgentDetectionControl;
  /** 云账号登录状态与操作 */
  auth: CloudAuthControl;
  /** 打开时定位到的分区（默认「通用」） */
  initialSection?: SectionId;
  /** 重新展示首次启动欢迎页 */
  onResetWelcome: () => void;
}

const fieldCls = "flex flex-col gap-[5px]";
const labelCls = "text-sm font-semibold text-fg";
const hintCls = "m-0 text-sm text-muted";

/** 对齐 OpenDesign 的分段控件：无边框胶囊轨道 + 白色浮起选中块 */
const segControlCls = "grid gap-[2px] rounded-full bg-surface-warm p-[3px]";
const segBtnCls =
  "inline-flex min-w-0 items-center justify-center rounded-full border-0 bg-transparent px-3 py-1 text-sm font-semibold leading-none text-fg2 transition-[background-color,color,box-shadow] duration-150 ease-out hover:text-fg focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none";
const segBtnActiveCls = "bg-white text-fg shadow-card";
const segBtnToggleActiveCls = "bg-success-bg text-success shadow-card";
const segTitleCls = "truncate";

function catalogStatusLabel(status: CatalogStatus, catalog: AgentCatalog | null): string {
  if (status === "loading") return "正在读取模型目录…";
  if (status === "error" || !catalog) return "读取失败，仅可使用默认";
  const count = catalog.models.filter((o) => o.id !== "default").length;
  return catalog.live ? `实时目录 · ${count} 个模型` : `内置目录 · ${count} 个模型`;
}

/** 设置弹窗：左侧分区导航 + 右侧内容区，更改自动保存 */
export function SettingsDialog({
  open,
  prefs,
  onChange,
  onClose,
  updater,
  agentDetection,
  auth,
  initialSection,
  onResetWelcome,
}: SettingsDialogProps) {
  const [section, setSection] = useState<SectionId>(initialSection ?? "general");
  const [savedFlash, setSavedFlash] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  // 只用于判断 prefs 是否真的发生了变化，避免打开弹窗时闪现「已保存」
  const initialPrefsRef = useRef(prefs);

  // 各渠道的目录只在弹窗打开且该渠道可用时读取；浏览器预览不限制。关闭后保留已读取的结果
  const catalogEnabled = (key: AgentChannel) =>
    open && (agentDetection.detections === null || agentDetection.detections[key]?.available === true);
  const claudeCatalog = useAgentCatalog("claude", catalogEnabled("claude"));
  const codebuddyCatalog = useAgentCatalog("codebuddy", catalogEnabled("codebuddy"));
  const codexCatalog = useAgentCatalog("codex", catalogEnabled("codex"));
  const grokCatalog = useAgentCatalog("grok-build", catalogEnabled("grok-build"));
  const opencodeCatalog = useAgentCatalog("opencode", catalogEnabled("opencode"));
  const qoderCatalog = useAgentCatalog("qoder", catalogEnabled("qoder"));
  const traeCliCatalog = useAgentCatalog("trae-cli", catalogEnabled("trae-cli"));
  const piCatalog = useAgentCatalog("pi", catalogEnabled("pi"));
  const qwenCatalog = useAgentCatalog("qwen", catalogEnabled("qwen"));
  const kimiCatalog = useAgentCatalog("kimi", catalogEnabled("kimi"));
  const deepseekCatalog = useAgentCatalog("deepseek", catalogEnabled("deepseek"));
  const deepseekHarnessCatalog = useAgentCatalog(
    "deepseek-harness",
    catalogEnabled("deepseek-harness"),
  );
  const mimoCatalog = useAgentCatalog("mimo", catalogEnabled("mimo"));
  const catalogs: Record<AgentChannel, ReturnType<typeof useAgentCatalog>> = {
    claude: claudeCatalog,
    codebuddy: codebuddyCatalog,
    codex: codexCatalog,
    "grok-build": grokCatalog,
    opencode: opencodeCatalog,
    qoder: qoderCatalog,
    "trae-cli": traeCliCatalog,
    pi: piCatalog,
    qwen: qwenCatalog,
    kimi: kimiCatalog,
    deepseek: deepseekCatalog,
    "deepseek-harness": deepseekHarnessCatalog,
    mimo: mimoCatalog,
  };

  useEffect(() => {
    if (!open) return;
    setConfirmReset(false);
    if (initialSection) setSection(initialSection);
  }, [open, initialSection]);

  useEffect(() => {
    if (initialPrefsRef.current === prefs) return;
    setSavedFlash(true);
    const timer = window.setTimeout(() => setSavedFlash(false), 1600);
    return () => window.clearTimeout(timer);
  }, [prefs]);

  const update = (patch: Partial<Prefs>) => onChange({ ...prefs, ...patch });

  const activeSection = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const activeInfo = catalogs[prefs.agent];
  const activeSelection = resolveSelection(activeInfo.catalog, prefs.agentSelections[prefs.agent]);

  const updateSelection = (patch: Partial<AgentSelection>) => {
    onChange({
      ...prefs,
      agentSelections: {
        ...prefs.agentSelections,
        [prefs.agent]: { ...activeSelection, ...patch },
      },
    });
  };

  const handleReset = () => {
    onChange({
      ...DEFAULT_PREFS,
      agentSelections: {
        claude: { ...DEFAULT_PREFS.agentSelections.claude },
        codebuddy: { ...DEFAULT_PREFS.agentSelections.codebuddy },
        codex: { ...DEFAULT_PREFS.agentSelections.codex },
        "grok-build": { ...DEFAULT_PREFS.agentSelections["grok-build"] },
        opencode: { ...DEFAULT_PREFS.agentSelections.opencode },
        qoder: { ...DEFAULT_PREFS.agentSelections.qoder },
        "trae-cli": { ...DEFAULT_PREFS.agentSelections["trae-cli"] },
        pi: { ...DEFAULT_PREFS.agentSelections.pi },
        qwen: { ...DEFAULT_PREFS.agentSelections.qwen },
        kimi: { ...DEFAULT_PREFS.agentSelections.kimi },
        deepseek: { ...DEFAULT_PREFS.agentSelections.deepseek },
        "deepseek-harness": { ...DEFAULT_PREFS.agentSelections["deepseek-harness"] },
        mimo: { ...DEFAULT_PREFS.agentSelections.mimo },
      },
      // 重置设置不丢弃本地用户身份，否则历史评论会失去作者归属
      profile: prefs.profile,
    });
    setConfirmReset(false);
  };

  return (
    <DialogShell open={open} onClose={onClose} labelledBy="dlg-settings-title" size="wide">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex flex-none items-center gap-3 border-b border-border-soft px-5 py-4">
          <div className="min-w-0 flex-1">
            <span className="text-xs font-medium text-muted">设置</span>
            <h2 id="dlg-settings-title" className="m-0 mt-0.5 text-lg font-semibold text-fg">
              {activeSection.label}
            </h2>
            <p className="m-0 mt-0.5 text-sm text-muted">{activeSection.hint}</p>
          </div>
          <span
            role="status"
            aria-live="polite"
            className={`inline-flex flex-none items-center gap-1 text-sm transition-opacity duration-[180ms] ease-out ${
              savedFlash ? "text-success opacity-100" : "text-muted opacity-80"
            }`}
          >
            <Icon name={savedFlash ? "check" : "clock"} size={13} />
            {savedFlash ? "已保存" : "更改自动保存"}
          </span>
          <button type="button" className={dlgClose} aria-label="关闭设置" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="设置分区"
            className="flex w-[214px] flex-none flex-col gap-1 border-r border-border-soft bg-surface-canvas p-3"
          >
            {SECTIONS.map((item) => {
              const active = item.id === section;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => setSection(item.id)}
                  className={`flex w-full items-start gap-2.5 rounded-lg border-0 px-3 py-2.5 text-left transition-[background-color,color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                    active
                      ? "bg-accent-soft text-accent"
                      : "bg-transparent text-fg2 hover:bg-surface-warm hover:text-fg"
                  }`}
                >
                  <Icon name={item.icon} size={17} className="mt-0.5 flex-none" />
                  <span className="flex min-w-0 flex-col leading-tight">
                    <strong className="text-md font-semibold">{item.label}</strong>
                    <small className={`mt-0.5 text-xs font-normal ${active ? "text-accent" : "text-muted"}`}>
                      {item.hint}
                    </small>
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="min-w-0 flex-1 overflow-y-auto p-5">
            {section === "account" ? <AccountSection auth={auth} /> : null}
            {section === "general" ? (
              <GeneralSection prefs={prefs} onChange={update} onResetWelcome={onResetWelcome} />
            ) : null}
            {section === "models" ? (
              <ModelsSection
                prefs={prefs}
                catalogs={catalogs}
                activeSelection={activeSelection}
                onChange={update}
                onSelectionChange={updateSelection}
                agentDetection={agentDetection}
              />
            ) : null}
            {section === "instructions" ? <InstructionsSection prefs={prefs} onChange={update} /> : null}
            {section === "logs" ? <LogsSection active={open} /> : null}
            {section === "about" ? (
              <AboutSection
                prefs={prefs}
                updater={updater}
                confirmReset={confirmReset}
                onRequestReset={() => setConfirmReset(true)}
                onCancelReset={() => setConfirmReset(false)}
                onConfirmReset={handleReset}
              />
            ) : null}
          </div>
        </div>
      </div>
    </DialogShell>
  );
}

function GeneralSection({
  prefs,
  onChange,
  onResetWelcome,
}: {
  prefs: Prefs;
  onChange: (patch: Partial<Prefs>) => void;
  onResetWelcome: () => void;
}) {
  return (
    <>
      <SettingsCard title="个人资料" hint="本地用户档案：仅用于评论作者头像与昵称，不涉及账号或云端同步。">
        <div className="flex flex-col gap-4">
          <div className={fieldCls}>
            <label htmlFor="settings-profile-name" className={labelCls}>
              昵称
            </label>
            <input
              id="settings-profile-name"
              type="text"
              value={prefs.profile.name}
              maxLength={24}
              placeholder="本地用户"
              onChange={(e) => {
                const name = e.target.value.slice(0, 24);
                onChange({ profile: { ...prefs.profile, name } });
              }}
              onBlur={(e) => {
                const trimmed = e.target.value.trim();
                if (!trimmed) {
                  onChange({ profile: { ...prefs.profile, name: "本地用户" } });
                } else if (trimmed !== e.target.value) {
                  onChange({ profile: { ...prefs.profile, name: trimmed } });
                }
              }}
              className="min-h-9 w-full rounded-md border border-border bg-white px-2.5 py-2 text-md text-fg focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none"
            />
            <span className={hintCls}>保存评论时会记录当时的昵称与头像颜色快照。</span>
          </div>
          <div className={fieldCls}>
            <span className={labelCls}>头像颜色</span>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="头像颜色">
              {AVATAR_COLORS.map((color) => {
                const selected = prefs.profile.color === color;
                return (
                  <button
                    key={color}
                    type="button"
                    aria-label={`头像颜色 ${color}`}
                    aria-pressed={selected}
                    onClick={() => onChange({ profile: { ...prefs.profile, color } })}
                    className={`inline-flex h-8 w-8 items-center justify-center rounded-full border-2 transition-[border-color,transform] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                      selected ? "scale-110 border-fg" : "border-white hover:scale-105"
                    }`}
                    style={{ background: color }}
                  >
                    {selected ? (
                      <span
                        aria-hidden="true"
                        className="text-xs font-semibold text-white"
                      >
                        {prefs.profile.name.trim().slice(0, 1).toUpperCase() || "我"}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard title="系统偏好" hint="任务完成与失败时的提示音。">
        <NotificationsSection prefs={prefs} onChange={onChange} />
      </SettingsCard>

      <SettingsCard title="默认配色" hint="用作新生成设计的强调色与主色。">
        <div className="flex flex-wrap gap-2" role="group" aria-label="默认配色">
          {PALETTE_SWATCHES.map((swatch) => {
            const selected = prefs.palette === swatch.key;
            return (
              <button
                key={swatch.key}
                type="button"
                aria-pressed={selected}
                onClick={() => onChange({ palette: swatch.key as PaletteKey })}
                className={`inline-flex h-10 items-center gap-2 rounded-lg border px-3 text-md font-medium transition-[background-color,border-color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                  selected
                    ? "border-accent bg-accent-soft-2 text-fg"
                    : "border-border bg-white text-fg2 hover:bg-surface-warm"
                }`}
              >
                <i
                  aria-hidden="true"
                  className="block h-[18px] w-[18px] rounded-full border border-black/10"
                  style={{ background: swatch.color }}
                />
                <span>{swatch.label}</span>
                {selected ? <Icon name="check" size={14} className="text-accent" /> : null}
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard title="默认导出格式" hint="打开导出弹窗时预选的输出类型，导出时仍可临时切换。">
        <div role="group" aria-label="默认导出格式" className="grid grid-cols-2 gap-2">
          {(["html", "zip", "png", "pdf"] as ExportFmt[]).map((fmt) => {
            const selected = prefs.exportFormat === fmt;
            const desc =
              fmt === "html"
                ? "单文件内联"
                : fmt === "zip"
                  ? "完整项目"
                  : fmt === "png"
                    ? "高清图片"
                    : "打印分享";
            return (
              <button
                key={fmt}
                type="button"
                aria-pressed={selected}
                onClick={() => onChange({ exportFormat: fmt })}
                className={`flex flex-col items-start gap-0.5 rounded-lg border p-3 text-left transition-[background-color,border-color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                  selected
                    ? "border-accent bg-accent-soft-2 shadow-[inset_0_0_0_1px_var(--accent)]"
                    : "border-border bg-white hover:bg-surface-warm"
                }`}
              >
                <b className="text-md font-semibold text-fg">{FMT_LABEL[fmt]}</b>
                <span className="text-xs text-muted">{desc}</span>
              </button>
            );
          })}
        </div>
      </SettingsCard>

      <SettingsCard title="欢迎页" hint="首次启动时的登录 / 欢迎页面；会立即返回欢迎页，不删除项目与偏好设置。">
        <button
          type="button"
          onClick={onResetWelcome}
          className="inline-flex h-9 items-center rounded-md border border-border bg-white px-3.5 text-md font-medium text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm"
        >
          重新显示欢迎页
        </button>
      </SettingsCard>
    </>
  );
}

/** 单组音色选择：分段控件，选中即切换并试听 */
function SoundChoice({
  ariaLabel,
  options,
  value,
  onSelect,
}: {
  ariaLabel: string;
  options: SoundOption[];
  value: SoundId;
  onSelect: (id: SoundId) => void;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`${segControlCls} min-h-[42px]`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((sound) => {
        const selected = value === sound.id;
        return (
          <button
            key={sound.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onSelect(sound.id)}
            className={`${segBtnCls} min-h-[36px] ${selected ? segBtnActiveCls : ""}`}
          >
            <span className={segTitleCls}>{sound.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 系统偏好：完成提示音总开关与成功 / 失败音色（交互对齐 OpenDesign） */
function NotificationsSection({
  prefs,
  onChange,
}: {
  prefs: Prefs;
  onChange: (patch: Partial<Prefs>) => void;
}) {
  const notif = prefs.notifications;
  const update = (patch: Partial<NotificationPrefs>) => {
    onChange({ notifications: { ...notif, ...patch } });
  };
  const toggleSound = () => {
    const next = !notif.soundEnabled;
    update({ soundEnabled: next });
    // 打开总开关时立即试听当前成功音色，同时借这次用户手势解锁后续自动播放
    if (next) playSound(notif.successSoundId);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 rounded-lg bg-surface-warm px-3 py-2.5">
        <h4 className="m-0 text-md font-semibold text-fg">完成提示音</h4>
        <div
          role="group"
          aria-label="完成提示音"
          className="inline-grid gap-[2px] rounded-full bg-[#e9ecf1] p-[3px]"
          style={{ gridTemplateColumns: "repeat(2, auto)" }}
        >
          <button
            type="button"
            aria-pressed={notif.soundEnabled}
            onClick={() => {
              if (!notif.soundEnabled) toggleSound();
            }}
            className={`${segBtnCls} ${notif.soundEnabled ? segBtnToggleActiveCls : ""}`}
          >
            <span className={segTitleCls}>开启</span>
          </button>
          <button
            type="button"
            aria-pressed={!notif.soundEnabled}
            onClick={() => {
              if (notif.soundEnabled) toggleSound();
            }}
            className={`${segBtnCls} ${!notif.soundEnabled ? segBtnActiveCls : ""}`}
          >
            <span className={segTitleCls}>关闭</span>
          </button>
        </div>
      </div>

      {notif.soundEnabled ? (
        <>
          <div className={fieldCls}>
            <span className={labelCls}>成功音色</span>
            <SoundChoice
              ariaLabel="成功音色"
              options={SUCCESS_SOUNDS}
              value={notif.successSoundId}
              onSelect={(id) => {
                update({ successSoundId: id });
                playSound(id);
              }}
            />
          </div>

          <div className={fieldCls}>
            <span className={labelCls}>失败音色</span>
            <SoundChoice
              ariaLabel="失败音色"
              options={FAILURE_SOUNDS}
              value={notif.failureSoundId}
              onSelect={(id) => {
                update({ failureSoundId: id });
                playSound(id);
              }}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

function ModelsSection({
  prefs,
  catalogs,
  activeSelection,
  onChange,
  onSelectionChange,
  agentDetection,
}: {
  prefs: Prefs;
  catalogs: Record<AgentChannel, ReturnType<typeof useAgentCatalog>>;
  activeSelection: AgentSelection;
  onChange: (patch: Partial<Prefs>) => void;
  onSelectionChange: (patch: Partial<AgentSelection>) => void;
  agentDetection: AgentDetectionControl;
}) {
  const activeInfo = catalogs[prefs.agent];
  const activeCatalog = activeInfo.catalog;
  const desktop = agentDetection.detections !== null;
  const detections = agentDetection.detections ?? {};
  const activeDetection = detections[prefs.agent];
  const activeLabel = AGENT_CHANNELS.find((c) => c.key === prefs.agent)?.label ?? prefs.agent;
  const [rescanNotice, setRescanNotice] = useState<
    { kind: "success"; count: number } | { kind: "error" } | null
  >(null);

  const handleRescan = async () => {
    if (agentDetection.scanning) return;
    setRescanNotice(null);
    try {
      const refreshed = await agentDetection.rescan();
      if (!refreshed) return;
      setRescanNotice({
        kind: "success",
        count: refreshed.filter((item) => item.available).length,
      });
    } catch {
      setRescanNotice({ kind: "error" });
    }
  };

  const initialScanning = desktop && agentDetection.scanning && !agentDetection.scanned;
  // 对齐 OpenDesign：缺少 profile 的 DeepSeek Harness 归入「已检测到」并提示准备 profile，
  // 但不可选择为默认渠道；其余未安装 / 不可调用的渠道放入可折叠的安装区。
  const installedChannels = desktop
    ? AGENT_CHANNELS.filter((channel) => {
        const detection = detections[channel.key];
        return Boolean(detection && (detection.available || deepSeekHarnessNeedsSetup(detection)));
      })
    : [];
  const unavailableChannels = desktop
    ? AGENT_CHANNELS.filter(
        (channel) => !installedChannels.some((item) => item.key === channel.key),
      )
    : [];
  const notice: { kind: "success"; count: number } | { kind: "error" } | null =
    rescanNotice ??
    (desktop && agentDetection.error && !agentDetection.scanning ? { kind: "error" } : null);
  const activeBlocked = desktop && activeDetection?.available !== true;

  return (
    <>
      <SettingsCard title="执行模式" hint="当前版本通过本机安装的代码代理 CLI 执行对话；API 提供方（BYOK）暂未接入。">
        <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-canvas px-3 py-2.5">
          <span className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-md bg-accent-soft text-accent">
            <Icon name="sliders" size={15} />
          </span>
          <span className="text-md font-semibold text-fg">本机 CLI</span>
          <span className="ml-auto text-sm text-muted">已启用</span>
        </div>
      </SettingsCard>

      <SettingsCard title="默认渠道" hint="新对话默认使用的代码代理 CLI；对话输入区仍可临时切换渠道。">
        {!desktop ? (
          <div className="grid grid-cols-2 gap-2 max-[760px]:grid-cols-1">
            {AGENT_CHANNELS.map((channel) => {
              const info = catalogs[channel.key];
              const selected = prefs.agent === channel.key;
              return (
                <button
                  key={channel.key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onChange({ agent: channel.key })}
                  className={`flex flex-col gap-2 rounded-xl border p-3.5 text-left transition-[background-color,border-color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                    selected
                      ? "border-accent bg-accent-soft-2 shadow-[inset_0_0_0_1px_var(--accent)]"
                      : "border-border bg-white hover:bg-surface-warm"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <ProviderLogo agent={channel.key} size={20} />
                    <span className="flex min-w-0 flex-col leading-tight">
                      <strong className="text-md font-semibold text-fg">{channel.label}</strong>
                      <span className="text-xs text-muted">本机 {channel.cli} CLI</span>
                    </span>
                    {selected ? (
                      <span className="ml-auto inline-flex h-5 w-5 flex-none items-center justify-center rounded-full bg-accent text-white">
                        <Icon name="check" size={12} />
                      </span>
                    ) : null}
                  </span>
                  <span className={`text-xs ${info.status === "error" ? "text-danger" : "text-muted"}`}>
                    {catalogStatusLabel(info.status, info.catalog)}
                  </span>
                </button>
              );
            })}
          </div>
        ) : initialScanning ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col gap-2 rounded-xl border border-border bg-surface-canvas p-4"
          >
            <span className="flex items-center gap-2 text-md font-semibold text-fg2">
              <Icon name="refresh" size={14} className="animate-spin text-accent" />
              正在扫描本机 CLI…
            </span>
            <p className="m-0 text-sm leading-relaxed text-muted">
              正在检测 PATH 与常见工具链目录中的代码代理 CLI，完成后会自动选择可用的默认渠道。
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="m-0 text-sm font-semibold text-fg">
                已检测到的 CLI（{installedChannels.length}）
              </h4>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {notice ? (
                  <span
                    role={notice.kind === "error" ? "alert" : "status"}
                    className={`text-xs ${notice.kind === "error" ? "text-danger" : "text-muted"}`}
                  >
                    {notice.kind === "success"
                      ? `扫描完成，${notice.count} 个可用。`
                      : "扫描失败，请检查后台进程后重试。"}
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => void handleRescan()}
                  disabled={agentDetection.scanning}
                  title="重新扫描 PATH"
                  className="inline-flex h-7 flex-none items-center gap-1.5 rounded-md border border-border bg-white px-2.5 text-sm font-medium text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Icon
                    name="refresh"
                    size={12}
                    className={agentDetection.scanning ? "animate-spin" : ""}
                  />
                  {agentDetection.scanning ? "扫描中..." : "重新扫描"}
                </button>
              </div>
            </div>

            {installedChannels.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-strong bg-surface-canvas px-3.5 py-4 text-sm leading-relaxed text-muted">
                尚未检测到任何代码代理 CLI。请安装下方任一 CLI，或确认终端中可直接运行后点击「重新扫描」。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 max-[760px]:grid-cols-1">
                {installedChannels.map((channel) => {
                  const detection = detections[channel.key];
                  if (deepSeekHarnessNeedsSetup(detection)) {
                    return (
                      <div
                        key={channel.key}
                        role="group"
                        aria-label={`${channel.label} · 需要准备 profile`}
                        className="flex flex-col gap-2 rounded-xl border border-dashed border-border-strong bg-surface-canvas p-3.5"
                      >
                        <span className="flex items-center gap-2">
                          <ProviderLogo agent={channel.key} size={20} />
                          <span className="flex min-w-0 flex-col leading-tight">
                            <strong className="text-md font-semibold text-fg">{channel.label}</strong>
                            <span className="truncate text-xs text-muted" title={detection?.path}>
                              本机 {channel.cli} CLI
                              {detection?.version ? ` · ${detection.version}` : ""}
                            </span>
                          </span>
                        </span>
                        <p className="m-0 text-xs leading-relaxed text-danger">
                          {detection?.message ?? "已找到 CLI，但缺少所需的 open-design profile。"}
                        </p>
                        <span className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                          {detection?.docsUrl ? (
                            <ExternalLink
                              href={detection.docsUrl}
                              title="查看文档"
                              ariaLabel={`${channel.label} 文档`}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-white px-2 text-xs font-medium text-fg2 no-underline transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm"
                            >
                              <Icon name="file-text" size={13} />
                              查看文档
                            </ExternalLink>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void handleRescan()}
                            disabled={agentDetection.scanning}
                            title="重新扫描 PATH"
                            aria-label={`重新扫描 ${channel.label}`}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-white px-2 text-xs font-medium text-fg2 transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm disabled:opacity-50"
                          >
                            <Icon name="refresh" size={12} />
                            重新扫描
                          </button>
                        </span>
                      </div>
                    );
                  }
                  const info = catalogs[channel.key];
                  const selected = prefs.agent === channel.key;
                  return (
                    <button
                      key={channel.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onChange({ agent: channel.key })}
                      title={detection?.path}
                      className={`flex flex-col gap-2 rounded-xl border p-3.5 text-left transition-[background-color,border-color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                        selected
                          ? "border-accent bg-accent-soft-2 shadow-[inset_0_0_0_1px_var(--accent)]"
                          : "border-border bg-white hover:bg-surface-warm"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <ProviderLogo agent={channel.key} size={20} />
                        <span className="flex min-w-0 flex-col leading-tight">
                          <strong className="text-md font-semibold text-fg">{channel.label}</strong>
                          <span className="truncate text-xs text-muted" title={detection?.path}>
                            本机 {channel.cli} CLI
                            {detection?.version ? ` · ${detection.version}` : ""}
                          </span>
                        </span>
                        {selected ? (
                          <span className="ml-auto inline-flex h-5 w-5 flex-none items-center justify-center rounded-full bg-accent text-white">
                            <Icon name="check" size={12} />
                          </span>
                        ) : null}
                      </span>
                      <span
                        className={`text-xs ${info.status === "error" ? "text-danger" : "text-muted"}`}
                      >
                        {catalogStatusLabel(info.status, info.catalog)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {unavailableChannels.length > 0 ? (
              <details
                className="rounded-xl border border-border bg-surface-canvas px-3 py-2"
                open={installedChannels.length === 0 ? true : undefined}
              >
                <summary className="cursor-pointer select-none py-1 text-sm font-semibold text-fg2">
                  可安装（{unavailableChannels.length}）
                </summary>
                <div className="mt-2 grid grid-cols-2 gap-2 max-[760px]:grid-cols-1">
                  {unavailableChannels.map((channel) => {
                    const detection = detections[channel.key];
                    return (
                      <div
                        key={channel.key}
                        role="group"
                        aria-label={`${channel.label} · 未安装`}
                        className="flex flex-col gap-2 rounded-xl border border-border bg-white p-3.5"
                      >
                        <div className="flex items-start gap-2">
                          <span className="mt-0.5 flex-none">
                            <ProviderLogo agent={channel.key} size={20} />
                          </span>
                          <span className="flex min-w-0 flex-col leading-tight">
                            <strong className="text-md font-semibold text-fg">{channel.label}</strong>
                            <span className="text-xs text-muted">本机 {channel.cli} CLI · 未安装</span>
                          </span>
                        </div>
                        <p className="m-0 text-xs leading-relaxed text-muted">
                          {detection?.message ?? "尚未检测到该 CLI。"}
                        </p>
                        {detection?.detail ? (
                          <p className="m-0 break-all text-xs text-muted">{detection.detail}</p>
                        ) : null}
                        {detection?.searchedDirs?.length ? (
                          <details className="text-xs text-muted">
                            <summary className="cursor-pointer select-none">
                              查看搜索目录（{detection.searchedDirs.length}）
                            </summary>
                            <ul className="m-0 mt-1 max-h-28 list-none overflow-y-auto p-0">
                              {detection.searchedDirs.map((dir) => (
                                <li key={dir} className="truncate font-mono" title={dir}>
                                  {dir}
                                </li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                        <div className="mt-auto flex items-center gap-2 pt-1">
                          {detection?.docsUrl ? (
                            <ExternalLink
                              href={detection.docsUrl}
                              title="查看文档"
                              ariaLabel={`${channel.label} 文档`}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-white px-2 text-xs font-medium text-fg2 no-underline transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm"
                            >
                              <Icon name="file-text" size={13} />
                              文档
                            </ExternalLink>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void handleRescan()}
                            disabled={agentDetection.scanning}
                            title="重新扫描 PATH"
                            aria-label={`重新扫描 ${channel.label}`}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-white px-2 text-xs font-medium text-fg2 transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm disabled:opacity-50"
                          >
                            <Icon name="refresh" size={12} />
                          </button>
                          {detection?.installUrl ? (
                            <ExternalLink
                              href={detection.installUrl}
                              title={`安装 ${channel.label}`}
                              ariaLabel={`安装 ${channel.label}`}
                              className="ml-auto inline-flex h-7 items-center rounded-md border border-accent bg-accent-soft px-2.5 text-xs font-semibold text-accent no-underline transition-[background-color] duration-[180ms] ease-out hover:bg-accent-soft-2"
                            >
                              安装
                            </ExternalLink>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </details>
            ) : null}
          </div>
        )}
      </SettingsCard>

      <SettingsCard
        title="默认模型与推理强度"
        hint={`为 ${activeLabel} 保存默认值；每个渠道分别记住自己的选择，对话输入区仍可临时切换。`}
        action={
          <button
            type="button"
            onClick={activeInfo.reload}
            disabled={activeInfo.status === "loading" || activeBlocked}
            className="inline-flex h-8 flex-none items-center gap-1.5 rounded-md border border-border bg-white px-2.5 text-sm font-medium text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm disabled:opacity-50"
          >
            <Icon name="refresh" size={13} />
            重新读取
          </button>
        }
      >
        {activeBlocked ? (
          <p className={`${hintCls} ${activeDetection?.message ? "text-danger" : ""}`}>
            {agentDetection.scanning
              ? "正在扫描本机 CLI…"
              : activeDetection?.message
                ? activeDetection.message
                : agentDetection.error
                  ? "本机 CLI 扫描失败，请重新扫描后再选择默认渠道。"
                  : `当前默认渠道（${activeLabel}）未检测到可用的 CLI，请先在上方选择已检测到的 CLI，或重新扫描。`}
          </p>
        ) : activeCatalog ? (
          <div className="flex flex-col gap-4">
            <div className={fieldCls}>
              <label htmlFor="settings-default-model" className={labelCls}>
                模型
              </label>
              <select
                id="settings-default-model"
                value={activeSelection.model}
                onChange={(e) => onSelectionChange({ model: e.target.value })}
                className="min-h-9 w-full rounded-md border border-border bg-white px-2.5 py-2 text-md text-fg focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none"
              >
                {activeCatalog.models.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span className={hintCls}>
                {activeCatalog.live ? "模型列表来自本机 CLI 的实时目录。" : "当前使用内置模型列表；可尝试重新读取 CLI 目录。"}
              </span>
            </div>

            <div className={fieldCls}>
              <span id="settings-effort-label" className={labelCls}>
                推理强度
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="settings-effort-label">
                {activeCatalog.efforts.map((option) => {
                  const selected = activeSelection.effort === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onSelectionChange({ effort: option.id })}
                      className={`inline-flex h-8 items-center rounded-full border px-3 text-sm font-medium transition-[background-color,border-color,color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                        selected
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-transparent bg-surface-warm text-fg2 hover:text-fg"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              <span className={hintCls}>选择「默认」则沿用 CLI 自身的配置。</span>
            </div>
          </div>
        ) : (
          <p className={`${hintCls} ${activeInfo.status === "error" ? "text-danger" : ""}`}>
            {activeInfo.status === "error"
              ? "无法读取本机 CLI 目录，仍可使用默认模型与推理强度。"
              : "正在读取本机 CLI 的模型与推理强度…"}
          </p>
        )}
      </SettingsCard>
    </>
  );
}

function InstructionsSection({
  prefs,
  onChange,
}: {
  prefs: Prefs;
  onChange: (patch: Partial<Prefs>) => void;
}) {
  const value = prefs.customInstructions;
  return (
    <SettingsCard
      title="全局规则"
      hint="每次对话都会遵循的固定指令，在所有项目中作为默认规则生效；修改后下一轮生效。"
      action={
        <button
          type="button"
          disabled={value.length === 0}
          onClick={() => onChange({ customInstructions: "" })}
          className="inline-flex h-8 flex-none items-center rounded-md border border-border bg-white px-2.5 text-sm font-medium text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm disabled:opacity-50"
        >
          清空
        </button>
      }
    >
      <div className={fieldCls}>
        <label htmlFor="settings-custom-instructions" className={labelCls}>
          自定义指令
        </label>
        <textarea
          id="settings-custom-instructions"
          rows={10}
          maxLength={CUSTOM_INSTRUCTIONS_MAX}
          value={value}
          onChange={(e) => onChange({ customInstructions: e.target.value })}
          placeholder="例如：回答保持简洁；所有页面默认使用中文；不要使用紫色渐变。"
          spellCheck={false}
          className="min-h-[180px] w-full resize-y rounded-lg border border-border bg-white px-3 py-2.5 text-md leading-[1.6] text-fg focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none"
        />
        <div className="flex items-center justify-between gap-2">
          <span className={hintCls}>留空表示不追加任何全局规则。</span>
          <span className="flex-none text-xs text-muted tabular-nums">
            {value.length}/{CUSTOM_INSTRUCTIONS_MAX}
          </span>
        </div>
      </div>
    </SettingsCard>
  );
}

function AboutSection({
  prefs,
  updater,
  confirmReset,
  onRequestReset,
  onCancelReset,
  onConfirmReset,
}: {
  prefs: Prefs;
  updater: AppUpdater;
  confirmReset: boolean;
  onRequestReset: () => void;
  onCancelReset: () => void;
  onConfirmReset: () => void;
}) {
  const channel = AGENT_CHANNELS.find((c) => c.key === prefs.agent);
  const desktop = isTauri();
  const manualStatus = updater.manualStatus;
  const rows: { label: string; value: string }[] = [
    { label: "应用", value: "Mainline" },
    { label: "版本", value: updater.currentVersion || "读取中…" },
    { label: "运行环境", value: isTauri() ? "Tauri 桌面端" : "浏览器预览" },
    { label: "平台", value: typeof navigator !== "undefined" ? navigator.platform || "未知" : "未知" },
    { label: "默认渠道", value: channel ? `${channel.label}（${channel.cli} CLI）` : prefs.agent },
    { label: "设置存储", value: "本机 mainline.prefs" },
  ];

  return (
    <>
      <SettingsCard title="版本与运行环境" hint="诊断问题或反馈时可以参考以下信息。">
        <dl className="m-0 grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 text-md">
          {rows.map((row) => (
            <div key={row.label} className="contents">
              <dt className="m-0 text-sm text-muted">{row.label}</dt>
              <dd className="m-0 min-w-0 break-words font-medium text-fg">{row.value}</dd>
            </div>
          ))}
        </dl>
      </SettingsCard>

      <SettingsCard
        title="软件更新"
        hint={
          updater.currentVersion
            ? `当前版本 ${updater.currentVersion}，发现新版本时会弹窗展示更新内容，确认后才会下载安装。`
            : "发现新版本时会弹窗展示更新内容，确认后才会下载安装。"
        }
        action={
          <button
            type="button"
            onClick={() => void updater.check("manual")}
            disabled={!desktop || manualStatus.kind === "checking"}
            className="inline-flex h-9 flex-none items-center gap-1.5 rounded-md border border-border bg-white px-3.5 text-md font-medium text-fg transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon
              name="refresh"
              size={15}
              className={manualStatus.kind === "checking" ? "animate-spin" : ""}
            />
            检查更新
          </button>
        }
      >
        <p
          className={`m-0 text-sm ${
            manualStatus.kind === "error" ? "text-danger" : "text-muted"
          }`}
        >
          {!desktop
            ? "浏览器预览不支持检查更新，请在桌面端使用。"
            : manualStatus.kind === "checking"
              ? "正在检查更新…"
              : manualStatus.kind === "uptodate"
                ? "当前已是最新版本。应用启动时也会自动检查一次。"
                : manualStatus.kind === "error"
                  ? `检查失败：${manualStatus.message}`
                  : "应用启动时会自动检查一次，也可以随时手动检查。"}
        </p>
      </SettingsCard>

      <SettingsCard title="重置设置" hint="恢复默认渠道、默认配色、默认导出格式、提示音偏好、各渠道默认模型与推理强度，并清空全局规则。">
        {confirmReset ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-md text-fg2">确定恢复默认设置？</span>
            <button
              type="button"
              onClick={onCancelReset}
              className="inline-flex h-8 items-center rounded-md border border-border bg-white px-3 text-sm font-medium text-fg2 hover:border-border-strong hover:bg-surface-warm"
            >
              取消
            </button>
            <button
              type="button"
              onClick={onConfirmReset}
              className="inline-flex h-8 items-center rounded-md border border-danger bg-danger px-3 text-sm font-semibold text-white hover:opacity-90"
            >
              确认恢复
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRequestReset}
            className="inline-flex h-9 items-center rounded-md border border-border bg-white px-3.5 text-md font-medium text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm"
          >
            恢复默认设置
          </button>
        )}
      </SettingsCard>
    </>
  );
}

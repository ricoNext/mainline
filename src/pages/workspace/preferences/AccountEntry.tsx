import { useState } from "react";
import type { AgentDetectionControl } from "../../../hooks/useAgentDetection";
import type { AppUpdater } from "../../../hooks/useUpdater";
import type { CloudAuthControl } from "../../../hooks/useAuth";
import type { Prefs } from "../../../types";
import { Icon } from "../../../icons";
import { SettingsDialog, type SectionId } from "./SettingsDialog";

interface AccountEntryProps {
  prefs: Prefs;
  onChange: (next: Prefs) => void;
  updater: AppUpdater;
  /** 本机 CLI 探测状态（设置页的可用/可安装分组与重新扫描） */
  agentDetection: AgentDetectionControl;
  /** 云账号登录状态与操作 */
  auth: CloudAuthControl;
  /** 重新展示首次启动欢迎页 */
  onResetWelcome: () => void;
}

/** 账户入口：自己管理设置弹窗的开关；设置修改即时保存后交给页面处理 */
export function AccountEntry({
  prefs,
  onChange,
  updater,
  agentDetection,
  auth,
  onResetWelcome,
}: AccountEntryProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SectionId>("general");

  const openSettings = (section: SectionId) => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  const cloudLabel = (() => {
    switch (auth.phase.kind) {
      case "authenticated":
        return auth.phase.user.email || auth.phase.user.name;
      case "signing_in":
      case "starting":
        return "等待授权登录…";
      case "loading":
        return "检查云账号…";
      case "unavailable":
        return "云账号不可用";
      default:
        return "登录云账号";
    }
  })();
  const cloudBusy = auth.phase.kind === "loading" || auth.phase.kind === "starting" || auth.phase.kind === "signing_in";

  return (
    <>
      <button
        type="button"
        onClick={() => openSettings("account")}
        title="云账号"
        aria-label="打开云账号设置"
        className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-1 py-1.5 text-left transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm focus-visible:bg-surface-warm focus-visible:outline-none"
      >
        <span
          aria-hidden="true"
          className="flex h-7 w-7 flex-none items-center justify-center rounded-full border border-border bg-white text-fg2"
        >
          {cloudBusy ? (
            <Icon name="refresh" size={14} className="animate-spin" />
          ) : (
            <Icon name="user" size={15} />
          )}
        </span>
        <span className="truncate text-md font-medium text-fg2">{cloudLabel}</span>
        {auth.phase.kind === "authenticated" ? (
          <span className="ml-auto flex-none text-success" aria-label="已登录">
            <Icon name="check" size={14} />
          </span>
        ) : auth.phase.kind === "signed_out" ? (
          <span className="ml-auto flex-none text-xs font-semibold text-accent">登录</span>
        ) : null}
      </button>

      <button
        type="button"
        onClick={() => openSettings("general")}
        title="打开设置"
        aria-label="打开设置"
        className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-1 py-1.5 text-left transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm focus-visible:bg-surface-warm focus-visible:outline-none"
      >
        <span
          aria-hidden="true"
          className="flex h-7 w-7 flex-none items-center justify-center rounded-full text-xs font-semibold text-white"
          style={{ background: prefs.profile.color }}
        >
          {prefs.profile.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="truncate text-md font-medium text-fg2">{prefs.profile.name}</span>
        <span className="ml-auto flex-none text-meta">
          <Icon name="settings" size={15} />
        </span>
      </button>

      <SettingsDialog
        open={settingsOpen}
        prefs={prefs}
        onChange={onChange}
        onClose={() => setSettingsOpen(false)}
        updater={updater}
        agentDetection={agentDetection}
        auth={auth}
        initialSection={settingsSection}
        onResetWelcome={onResetWelcome}
      />
    </>
  );
}

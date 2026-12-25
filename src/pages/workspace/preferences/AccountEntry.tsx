import { useState } from "react";
import type { AgentDetectionControl } from "../../../hooks/useAgentDetection";
import type { AppUpdater } from "../../../hooks/useUpdater";
import type { Prefs } from "../../../types";
import { Icon } from "../../../icons";
import { SettingsDialog } from "./SettingsDialog";

interface AccountEntryProps {
  prefs: Prefs;
  onChange: (next: Prefs) => void;
  updater: AppUpdater;
  /** 本机 CLI 探测状态（设置页的可用/可安装分组与重新扫描） */
  agentDetection: AgentDetectionControl;
}

/** 账户入口：自己管理设置弹窗的开关；设置修改即时保存后交给页面处理 */
export function AccountEntry({ prefs, onChange, updater, agentDetection }: AccountEntryProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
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
      />
    </>
  );
}

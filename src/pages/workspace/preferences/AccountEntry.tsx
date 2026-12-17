import { useState } from "react";
import type { Prefs } from "../../../types";
import { SettingsDialog } from "./SettingsDialog";

interface AccountEntryProps {
  prefs: Prefs;
  onSave: (next: Prefs) => void;
}

/** 账户入口：自己管理设置弹窗的开关，保存后交给页面处理 */
export function AccountEntry({ prefs, onSave }: AccountEntryProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
        title="偏好设置"
        aria-label="打开偏好设置"
        className="flex items-center gap-2 border-t border-border-soft pt-3 text-left max-[760px]:hidden"
      >
        <span
          aria-hidden="true"
          className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-fg text-xs font-semibold text-white"
        >
          R
        </span>
        <span className="text-md font-medium text-fg2">ricolee</span>
      </button>

      <SettingsDialog
        open={settingsOpen}
        prefs={prefs}
        onClose={() => setSettingsOpen(false)}
        onSave={(next) => {
          onSave(next);
          setSettingsOpen(false);
        }}
      />
    </>
  );
}

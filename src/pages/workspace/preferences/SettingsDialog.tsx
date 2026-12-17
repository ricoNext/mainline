import { useEffect, useState } from "react";
import { AGENT_CHANNELS, PALETTE_SWATCHES } from "../../../data";
import { Icon } from "../../../icons";
import {
  DialogShell,
  btnCls,
  btnPrimary,
  dlgBody,
  dlgClose,
  dlgFoot,
  dlgHead,
  dlgTitle,
  fieldCls,
  hintCls,
  labelCls,
  selectCls,
} from "../../../components/DialogShell";
import type { AgentChannel, ExportFmt, PaletteKey, Prefs } from "../../../types";

interface SettingsDialogProps {
  open: boolean;
  prefs: Prefs;
  onClose: () => void;
  onSave: (prefs: Prefs) => void;
}

/** 偏好设置弹窗：草稿态在本地维护，点击保存才提交 */
export function SettingsDialog({ open, prefs, onClose, onSave }: SettingsDialogProps) {
  const [agent, setAgent] = useState<AgentChannel>(prefs.agent);
  const [palette, setPalette] = useState<PaletteKey>(prefs.palette);
  const [exportFormat, setExportFormat] = useState<ExportFmt>(prefs.exportFormat);

  // 每次打开时用最新偏好重置草稿
  useEffect(() => {
    if (!open) return;
    setAgent(prefs.agent);
    setPalette(prefs.palette);
    setExportFormat(prefs.exportFormat);
  }, [open, prefs]);

  return (
    <DialogShell open={open} onClose={onClose} labelledBy="dlg-settings-title">
      <div className={dlgHead}>
        <h2 className={dlgTitle} id="dlg-settings-title">
          偏好设置
        </h2>
        <button type="button" className={dlgClose} aria-label="关闭设置" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className={dlgBody}>
        <div className={fieldCls}>
          <label htmlFor="set-agent" className={labelCls}>
            对话渠道
          </label>
          <select
            id="set-agent"
            value={agent}
            onChange={(e) => setAgent(e.target.value as AgentChannel)}
            className={selectCls}
          >
            {AGENT_CHANNELS.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}（本机 {c.cli} CLI）
              </option>
            ))}
          </select>
          <span className={hintCls}>聊天时由 Rust 层拉起哪个本机 coding agent CLI。</span>
        </div>

        <div className={fieldCls}>
          <span className={labelCls} id="palette-label">
            默认配色
          </span>
          <div className="flex gap-2" role="group" aria-labelledby="palette-label">
            {PALETTE_SWATCHES.map((s) => (
              <button
                key={s.key}
                type="button"
                aria-label={s.label}
                aria-pressed={palette === s.key}
                onClick={() => setPalette(s.key)}
                className={`swatch-btn inline-flex h-[30px] w-[30px] items-center justify-center rounded-full border-2 bg-transparent p-0 ${
                  palette === s.key ? "border-fg" : "border-transparent"
                }`}
              >
                <i
                  className="block h-[22px] w-[22px] rounded-full border border-black/10"
                  style={{ background: s.color }}
                />
              </button>
            ))}
          </div>
          <p className={hintCls}>用作新生成设计的强调色与主色。</p>
        </div>

        <div className={fieldCls}>
          <label htmlFor="set-export-format" className={labelCls}>
            默认导出格式
          </label>
          <select
            id="set-export-format"
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as ExportFmt)}
            className={selectCls}
          >
            <option value="html">HTML（可直接打开）</option>
            <option value="png">PNG（高清图片）</option>
            <option value="pdf">PDF（打印/分享）</option>
          </select>
          <span className={hintCls}>导出时优先使用的文件类型。</span>
        </div>
      </div>
      <div className={dlgFoot}>
        <button type="button" className={btnCls} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          id="settings-save"
          className={`${btnCls} ${btnPrimary}`}
          onClick={() => onSave({ ...prefs, agent, palette, exportFormat })}
        >
          保存设置
        </button>
      </div>
    </DialogShell>
  );
}

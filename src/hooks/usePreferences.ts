import { useEffect, useState } from "react";
import { AGENT_CHANNELS, CUSTOM_INSTRUCTIONS_MAX, DEFAULT_PREFS, DEFAULT_PROFILE, PALETTES } from "../data";
import type { LocalUserProfile, PaletteKey, Prefs } from "../types";

const STORAGE_KEY = "mainline.prefs";

/** 生成本地用户 ID（仅用于评论作者标识，不涉及账号） */
function makeLocalUserId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `local-${crypto.randomUUID()}`;
    }
  } catch {
    // 忽略，走时间戳回退
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 把偏好里保存的个人档案归一化；缺失时补一个稳定的本地用户 ID */
function normalizeProfile(raw: Partial<LocalUserProfile> | undefined): LocalUserProfile {
  const name = typeof raw?.name === "string" ? raw.name.trim().slice(0, 24) : "";
  const color =
    typeof raw?.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(raw.color)
      ? raw.color
      : DEFAULT_PROFILE.color;
  const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 128) : makeLocalUserId();
  return { id, name: name || DEFAULT_PROFILE.name, color };
}

/** 把配色写入 CSS 变量（与原型 applyPalette 一致） */
function applyPalette(key: PaletteKey): void {
  const p = PALETTES[key] ?? PALETTES.blue;
  const style = document.documentElement.style;
  style.setProperty("--primary", p.primary);
  style.setProperty("--tint", p.tint);
  style.setProperty("--primary-deep", p.deep);
  style.setProperty("--primary-press", p.press);
  style.setProperty("--accent", p.primary);
  style.setProperty("--accent-hover", p.deep);
  style.setProperty("--pill-blue-bg", p.tint);
}

/** 读取本地偏好；数据损坏或缺字段时回退到默认值 */
function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS, profile: normalizeProfile(undefined) };
    const saved = JSON.parse(raw) as Partial<Prefs>;
    const agent = AGENT_CHANNELS.some((c) => c.key === saved.agent) ? saved.agent! : DEFAULT_PREFS.agent;
    const palette = saved.palette && saved.palette in PALETTES ? saved.palette : DEFAULT_PREFS.palette;
    const exportFormat =
      saved.exportFormat === "html" ||
      saved.exportFormat === "zip" ||
      saved.exportFormat === "png" ||
      saved.exportFormat === "pdf"
        ? saved.exportFormat
        : DEFAULT_PREFS.exportFormat;
    const customInstructions =
      typeof saved.customInstructions === "string"
        ? saved.customInstructions.slice(0, CUSTOM_INSTRUCTIONS_MAX)
        : DEFAULT_PREFS.customInstructions;
    return {
      ...DEFAULT_PREFS,
      ...saved,
      agent,
      palette,
      exportFormat,
      customInstructions,
      agentSelections: {
        ...DEFAULT_PREFS.agentSelections,
        ...saved.agentSelections,
      },
      profile: normalizeProfile(saved.profile),
    };
  } catch {
    return { ...DEFAULT_PREFS, profile: normalizeProfile(undefined) };
  }
}

/** 偏好设置状态（由工作区容器持有）；配色变化时同步到全局 CSS 变量，并写入本地存储 */
export function usePreferences() {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);

  useEffect(() => {
    applyPalette(prefs.palette);
  }, [prefs.palette]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // 存储不可用（如隐私模式）时仅保留内存中的状态
    }
  }, [prefs]);

  return { prefs, savePrefs: setPrefs };
}

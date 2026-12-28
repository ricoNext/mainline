import type { IconName } from "./icons";
import { DEFAULT_FAILURE_SOUND_ID, DEFAULT_SUCCESS_SOUND_ID } from "./sound";
import type {
  AgentChannel,
  AgentSelection,
  Device,
  ExportFmt,
  Histories,
  KindMeta,
  LocalUserProfile,
  NotificationPrefs,
  PaletteKey,
  Prefs,
  ProjectKind,
} from "./types";

export const KIND_META: Record<ProjectKind, KindMeta> = {
  landing: {
    label: "落地页",
    glyph: "layout",
    summary: "极简落地页 · 蓝白配色",
    url: "mainline.design/preview/landing",
  },
  mobile: {
    label: "移动端",
    glyph: "phone",
    summary: "移动端首页 · 卡片式",
    url: "mainline.design/preview/mobile-home",
  },
  slide: {
    label: "幻灯片",
    glyph: "slide",
    summary: "幻灯片 · 三页结构",
    url: "mainline.design/preview/slide",
  },
};

export interface Palette {
  label: string;
  primary: string;
  tint: string;
  deep: string;
  press: string;
}

export const PALETTES: Record<PaletteKey, Palette> = {
  blue: {
    label: "蓝白",
    primary: "#0075de",
    tint: "#f2f9ff",
    deep: "#005bab",
    press: "color-mix(in oklab, #0075de, black 14%)",
  },
  green: {
    label: "青绿",
    primary: "#1aae39",
    tint: "#e8faf0",
    deep: "#158f2f",
    press: "color-mix(in oklab, #1aae39, black 14%)",
  },
  ink: {
    label: "墨黑",
    primary: "#31302e",
    tint: "#f6f5f4",
    deep: "#1c1b1a",
    press: "color-mix(in oklab, #31302e, black 14%)",
  },
  sky: {
    label: "天蓝",
    primary: "#097fe8",
    tint: "#eff7ff",
    deep: "#0a66be",
    press: "color-mix(in oklab, #097fe8, black 14%)",
  },
};

export const PALETTE_SWATCHES: { key: PaletteKey; label: string; color: string }[] = [
  { key: "blue", label: "蓝白", color: "#0075de" },
  { key: "green", label: "青绿", color: "#1aae39" },
  { key: "ink", label: "墨黑", color: "#31302e" },
  { key: "sky", label: "天蓝", color: "#097fe8" },
];

/** 对话渠道（模型供应商）：由 Rust 层拉起对应的本机 coding agent CLI */
export const AGENT_CHANNELS: { key: AgentChannel; label: string; cli: string }[] = [
  { key: "claude", label: "Claude Code", cli: "claude" },
  { key: "codebuddy", label: "CodeBuddy Code", cli: "codebuddy" },
  { key: "codex", label: "Codex CLI", cli: "codex" },
  { key: "grok-build", label: "Grok Build", cli: "grok" },
  { key: "opencode", label: "OpenCode", cli: "opencode" },
  { key: "qoder", label: "Qoder CLI", cli: "qodercli" },
  { key: "trae-cli", label: "Trae CLI", cli: "traecli" },
  { key: "pi", label: "Pi", cli: "pi" },
  { key: "qwen", label: "Qwen Code", cli: "qwen" },
  { key: "kimi", label: "Kimi CLI", cli: "kimi" },
  { key: "deepseek", label: "DeepSeek", cli: "deepseek" },
  { key: "deepseek-harness", label: "DeepSeek Harness", cli: "dsh" },
  { key: "mimo", label: "MiMo Code", cli: "mimo" },
];

/** 模型 / 推理强度的「不指定」哨兵值，与 daemon 的 DEFAULT_ID 一致 */
export const CHOICE_DEFAULT = "default";

const DEFAULT_SELECTION: AgentSelection = { model: CHOICE_DEFAULT, effort: CHOICE_DEFAULT };

/** 全局规则的最大长度（按 UTF-16 code unit 计数，与后端截断长度一致） */
export const CUSTOM_INSTRUCTIONS_MAX = 5000;

/** 本地头像可选颜色（评论作者头像底色） */
export const AVATAR_COLORS = ["#1677ff", "#0f9d8a", "#7c3aed", "#d9480f", "#c2255c", "#2b8a3e"];

export const DEFAULT_PROFILE: LocalUserProfile = {
  id: "",
  name: "本地用户",
  color: AVATAR_COLORS[0],
};

/** 系统偏好默认值：完成提示音开启，成功用「叮」、失败用「蜂鸣」（对齐 OpenDesign 默认值） */
export const DEFAULT_NOTIFICATIONS: NotificationPrefs = {
  soundEnabled: true,
  successSoundId: DEFAULT_SUCCESS_SOUND_ID,
  failureSoundId: DEFAULT_FAILURE_SOUND_ID,
};

export const DEFAULT_PREFS: Prefs = {
  agent: "claude",
  palette: "blue",
  exportFormat: "html",
  agentSelections: {
    claude: DEFAULT_SELECTION,
    codebuddy: DEFAULT_SELECTION,
    codex: DEFAULT_SELECTION,
    "grok-build": DEFAULT_SELECTION,
    opencode: DEFAULT_SELECTION,
    qoder: DEFAULT_SELECTION,
    "trae-cli": DEFAULT_SELECTION,
    pi: DEFAULT_SELECTION,
    qwen: DEFAULT_SELECTION,
    kimi: DEFAULT_SELECTION,
    deepseek: DEFAULT_SELECTION,
    "deepseek-harness": DEFAULT_SELECTION,
    mimo: DEFAULT_SELECTION,
  },
  customInstructions: "",
  profile: DEFAULT_PROFILE,
  notifications: DEFAULT_NOTIFICATIONS,
};

export interface DeviceMeta {
  label: string;
  ico: IconName;
  hint: string;
}

export const DEVICE_META: Record<Device, DeviceMeta> = {
  desktop: { label: "桌面端", ico: "monitor", hint: "1280" },
  tablet: { label: "平板端", ico: "tablet", hint: "768" },
  mobile: { label: "手机端", ico: "phone", hint: "390" },
};

/** 导出文案里的设备称呼（与原型一致：桌面端 / 平板端 / 手机端） */
export const DEVICE_TEXT: Record<Device, string> = {
  desktop: "桌面端",
  tablet: "平板端",
  mobile: "手机端",
};

export const DEVICE_ORDER: Device[] = ["desktop", "tablet", "mobile"];

export const FMT_LABEL: Record<ExportFmt, string> = {
  html: "HTML",
  zip: "ZIP",
  png: "PNG",
  pdf: "PDF",
};

export const INITIAL_HISTORIES: Histories = {
  p1: [
    {
      id: "h1a",
      kind: "landing",
      prompt: "做一个极简风格的落地页，蓝白配色，突出核心卖点。",
      time: "刚刚",
      current: true,
    },
  ],
  p2: [
    {
      id: "h2a",
      kind: "mobile",
      prompt: "设计一个移动端记账应用的首页，卡片式布局。",
      time: "2 小时前",
      current: true,
    },
  ],
  p3: [
    {
      id: "h3a",
      kind: "slide",
      prompt: "生成一份年度产品回顾的幻灯片，三页结构。",
      time: "昨天",
      current: true,
    },
  ],
};

export function detectKind(raw: string): ProjectKind {
  const t = raw.toLowerCase();
  if (/手机|移动|mobile|app|首页|小程序|记账/.test(t)) return "mobile";
  if (/幻灯片|演示|ppt|slide|deck|回顾|汇报/.test(t)) return "slide";
  return "landing";
}

export function replyFor(kind: ProjectKind, _raw: string): string {
  if (kind === "mobile")
    return "已经按移动端来做：顶部卡片突出关键信息，下面是列表与底部导航。右侧预览已切到手机尺寸，可以切换设备对比效果。";
  if (kind === "slide")
    return "已生成一份 16:9 的幻灯片：大标题 + 强调线，三个要点占位方便你继续补充。可以在右侧切换尺寸检查排版。";
  return "已按极简、蓝白的方向更新：顶部一句话价值主张，中间三栏卖点，底部留白收尾。右侧预览已刷新。";
}

/** 未命名草稿项目：根据首轮对话内容自动命名（逻辑与原型一致） */
export function makeProjectName(raw: string, kind: ProjectKind): string {
  let t = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  // 去掉常见客套前缀
  t = t.replace(/^(请|帮我|帮忙|我想|我想做|想)+/, "").trim();
  t = t.replace(/^(做一个|做|设计一个|设计|生成一个|生成|来一个|来|画一个|画)/, "").trim();
  // 取第一句
  t = t.split(/[，。,.!！?？；;：:\n]/)[0].trim();
  // 开头是泛指量词/修饰，删掉
  t = t.replace(/^(一个|一份|一页|一张|这款|这个)/, "").trim();
  // 去掉开头的风格/配色形容词，让名字更像标题
  t = t
    .replace(
      /^(极简风格|极简|简洁|简约|现代|高级感|高级|可爱|清新|科技感|蓝色|蓝白|白色|深色|浅色|卡片式|卡片|蓝白配色)(的|配色)?/g,
      "",
    )
    .trim();
  // 去掉残留的「的」
  t = t.replace(/^的/, "").trim();
  if (!t) {
    t = "新的" + (KIND_META[kind] || KIND_META.landing).label;
  }
  if (t.length > 14) t = t.slice(0, 14) + "…";
  return t;
}

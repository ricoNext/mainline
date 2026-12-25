/**
 * 完成提示音：配置项、音色列表与 Web Audio 合成播放。
 * 音色与合成参数对齐 OpenDesign 的完成提示音实现（不依赖任何音频文件）。
 */
import type { NotificationPrefs, SoundId } from "./types";

export interface SoundOption {
  id: SoundId;
  label: string;
}

export const SUCCESS_SOUNDS: SoundOption[] = [
  { id: "ding", label: "叮" },
  { id: "chime", label: "风铃" },
  { id: "two-tone-up", label: "上行双音" },
  { id: "pluck", label: "拨弦" },
];

export const FAILURE_SOUNDS: SoundOption[] = [
  { id: "buzz", label: "蜂鸣" },
  { id: "two-tone-down", label: "下行双音" },
  { id: "thud", label: "低响" },
];

export const DEFAULT_SUCCESS_SOUND_ID: SoundId = "ding";
export const DEFAULT_FAILURE_SOUND_ID: SoundId = "buzz";

type AudioCtxCtor = typeof AudioContext;

let ctx: AudioContext | null = null;
let prepareTimer: number | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor: AudioCtxCtor | undefined =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioCtxCtor }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
  }
  if (ctx && ctx.state === "suspended") {
    // 浏览器 / WebView 的自动播放策略可能拒绝恢复，静默等待下一次用户手势重试
    void ctx.resume().catch(() => {});
  }
  return ctx;
}

interface ToneSpec {
  freq: number;
  type: OscillatorType;
  start: number;
  duration: number;
  gain?: number;
  /** 拨弦类音色使用的低通截止频率 */
  lowpass?: number;
}

function playTones(c: AudioContext, tones: ToneSpec[]): void {
  const now = c.currentTime;
  for (const tone of tones) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = tone.type;
    osc.frequency.value = tone.freq;
    const peak = tone.gain ?? 0.18;
    const startAt = now + tone.start;
    const endAt = startAt + tone.duration;
    // 短起音避免爆音；用线性爬升 + 指数衰减到近零（exponentialRamp 不能到 0）
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + Math.min(0.005, tone.duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, endAt);

    let last: AudioNode = osc;
    if (tone.lowpass) {
      const lp = c.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = tone.lowpass;
      osc.connect(lp);
      last = lp;
    }
    last.connect(gain);
    gain.connect(c.destination);
    osc.start(startAt);
    osc.stop(endAt + 0.02);
  }
}

const SOUND_PLAYERS: Record<SoundId, (c: AudioContext) => void> = {
  ding: (c) => {
    playTones(c, [{ freq: 880, type: "sine", start: 0, duration: 0.25, gain: 0.22 }]);
  },
  chime: (c) => {
    playTones(c, [
      { freq: 880, type: "triangle", start: 0, duration: 0.4, gain: 0.18 },
      { freq: 1320, type: "triangle", start: 0, duration: 0.4, gain: 0.12 },
    ]);
  },
  "two-tone-up": (c) => {
    playTones(c, [
      { freq: 660, type: "square", start: 0, duration: 0.08, gain: 0.16 },
      { freq: 990, type: "square", start: 0.09, duration: 0.08, gain: 0.16 },
    ]);
  },
  pluck: (c) => {
    playTones(c, [
      { freq: 220, type: "sawtooth", start: 0, duration: 0.15, gain: 0.22, lowpass: 1200 },
    ]);
  },
  buzz: (c) => {
    playTones(c, [
      { freq: 165, type: "square", start: 0, duration: 0.06, gain: 0.2 },
      { freq: 165, type: "square", start: 0.1, duration: 0.06, gain: 0.2 },
      { freq: 165, type: "square", start: 0.2, duration: 0.06, gain: 0.2 },
    ]);
  },
  "two-tone-down": (c) => {
    playTones(c, [
      { freq: 880, type: "sine", start: 0, duration: 0.12, gain: 0.2 },
      { freq: 440, type: "sine", start: 0.13, duration: 0.12, gain: 0.2 },
    ]);
  },
  thud: (c) => {
    playTones(c, [{ freq: 80, type: "sine", start: 0, duration: 0.12, gain: 0.32 }]);
  },
};

/** 播放一个提示音；未知音色或音频节点失败时静默忽略 */
export function playSound(id: SoundId): void {
  const player = SOUND_PLAYERS[id];
  if (!player) return;
  const c = getCtx();
  if (!c) return;
  try {
    player(c);
  } catch {
    // 节点创建 / 连接失败不应抛回界面层
  }
}

/**
 * 在真实用户手势内预先创建 / 恢复 AudioContext，保证任务结束时的自动播放不被自动播放策略拦截。
 * 稍微延后创建，避免构造 AudioContext 卡住首次发送点击的反馈绘制。
 */
export function prepareCompletionSound(): void {
  if (typeof window === "undefined") return;
  if (ctx && ctx.state !== "suspended") return;
  if (prepareTimer !== null) window.clearTimeout(prepareTimer);
  prepareTimer = window.setTimeout(() => {
    prepareTimer = null;
    getCtx();
  }, 300);
}

/** 按当前偏好播放一轮结束的提示音；未开启时什么都不做 */
export function playCompletionSound(
  notifications: NotificationPrefs,
  outcome: "succeeded" | "failed",
): void {
  if (!notifications.soundEnabled) return;
  playSound(outcome === "succeeded" ? notifications.successSoundId : notifications.failureSoundId);
}

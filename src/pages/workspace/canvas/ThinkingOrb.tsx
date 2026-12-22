/**
 * 生成中原型占位的「点阵球」—— 移植自 OpenDesign 的 `composer/ThinkingOrb.tsx`
 * （源自 thinking-orbs@0.3.1 的 solving / rubik draw，MIT）。
 *
 * 点阵球面逐带扭转再复原，OpenDesign 用它在输入区停止按钮上表示「这一轮在跑」。
 * 这里保留同一套几何与帧循环，只把墨色换成浅底的主色（accent），画在
 * CanvasPending 的生成中徽标里，让「正在生成」有真实的运行态动效。
 */
import { useEffect, useRef } from "react";

interface Dot {
  x: number;
  y: number;
  z: number;
  r: number;
  /** 墨色深浅：越大越淡（0 = 最实的近处圆点） */
  white: number;
  a?: number;
}

type ModeOpts = Record<string, number | undefined>;

/** Deterministic hash in [0, 1). */
function hashD(a: number, b: number): number {
  const t = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return t - Math.floor(t);
}

type Projector = (x: number, y: number, z: number) => [number, number, number];

/** Shared spin + tilt + orthographic projection. */
function makeProj(yaw: number, tilt: number, cx: number, cy: number, scale: number): Projector {
  const st = Math.sin(tilt);
  const ct = Math.cos(tilt);
  const sy = Math.sin(yaw);
  const cy2 = Math.cos(yaw);
  return (x, y, z) => {
    const rx = x * cy2 + z * sy;
    const rz = -x * sy + z * cy2;
    const ty = y * ct - rz * st;
    const tz = y * st + rz * ct;
    return [cx + rx * scale, cy - ty * scale, tz];
  };
}

/** 浅底上的主色圆点：越近的圆点越实，远的自然变淡。 */
function paint(ctx: CanvasRenderingContext2D, dots: Dot[], rgb: [number, number, number]): void {
  for (const dot of dots) {
    const ink = Math.min(1, Math.max(0, dot.white));
    const alpha = (dot.a ?? 1) * Math.min(1, Math.max(0, 1 - ink));
    if (alpha <= 0.01) continue;
    ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function finalizeFrame(dots: Dot[], rMin = 0.3): Dot[] {
  const kept: Dot[] = [];
  for (const dot of dots) {
    if ((dot.a ?? 1) < 0.02) continue;
    dot.r = Math.max(rMin, dot.r);
    kept.push(dot);
  }
  return kept.sort((a, b) => a.z - b.z);
}

function radiusScale(size: number, pow: number): number {
  return (size / 300) ** pow;
}

interface RubikMove {
  axis: number;
  lo: number;
  hi: number;
  ang: number;
}

function rubikPhase(t: number, moveCount: number, moveDur: number, restDur: number) {
  const cycle = 2 * moveCount * moveDur + restDur;
  const local = t % cycle;
  const amount = new Array<number>(moveCount).fill(0);
  let active = -1;
  if (local < 2 * moveCount * moveDur) {
    const step = Math.floor(local / moveDur);
    const frac = (local - step * moveDur) / moveDur;
    const eased = 1 - (1 - Math.min(1, frac / 0.7)) ** 3;
    if (step < moveCount) {
      for (let i = 0; i < step; i++) amount[i] = 1;
      amount[step] = eased;
      active = step;
    } else {
      const back = 2 * moveCount - 1 - step;
      for (let i = 0; i < back; i++) amount[i] = 1;
      amount[back] = 1 - eased;
      active = back;
    }
  }
  return { amount, active };
}

function rubikTwist(
  point: [number, number, number],
  moves: RubikMove[],
  phase: { amount: number[]; active: number },
): [number, number, number, boolean] {
  let [x, y, z] = point;
  let onActive = false;
  for (let i = 0; i < moves.length; i++) {
    const amount = phase.amount[i] ?? 0;
    if (amount <= 0) continue;
    const move = moves[i]!;
    const coord = move.axis === 0 ? x : move.axis === 1 ? y : z;
    if (coord < move.lo || coord >= move.hi) continue;
    if (i === phase.active) onActive = true;
    const ang = move.ang * amount;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    if (move.axis === 0) {
      const ny = y * c - z * s;
      z = y * s + z * c;
      y = ny;
    } else if (move.axis === 1) {
      const nx = x * c + z * s;
      z = -x * s + z * c;
      x = nx;
    } else {
      const nx = x * c - y * s;
      y = x * s + y * c;
      x = nx;
    }
  }
  return [x, y, z, onActive];
}

function rubikMoves(count: number): RubikMove[] {
  const moves: RubikMove[] = [];
  for (let i = 0; i < count; i++) {
    const axis = Math.min(2, Math.floor(hashD(i, 2.3) * 3));
    const lo = -1 + 0.5 * Math.min(3, Math.floor(hashD(i, 5.9) * 4));
    const dir = hashD(i, 7.7) < 0.5 ? 1 : -1;
    moves.push({ axis, lo, hi: lo + 0.5, ang: (dir * Math.PI) / 2 });
  }
  return moves;
}

function rubikFrame(size: number, t: number, opts: ModeOpts): Dot[] {
  const cx = size / 2;
  const cy = size / 2;
  const radius = (size / 2) * 0.82;
  const proj = makeProj(t * 0.55, 0.35 + 0.1 * Math.sin(t * 0.9), cx, cy, radius);
  const rs = radiusScale(size, opts.rsPow ?? 0.6);
  const moveCount = opts.moveCount ?? 14;
  const moves = rubikMoves(moveCount);
  const phase = rubikPhase(t, moveCount, 0.42, 1.2);
  const dots: Dot[] = [];
  const latRings = opts.latRings ?? 15;
  const lonDensity = opts.lonDensity ?? 40;
  for (let ring = 0; ring <= latRings; ring++) {
    const lat = -Math.PI / 2 + (ring / latRings) * Math.PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    const count = Math.max(1, Math.round(Math.abs(cosLat) * lonDensity));
    for (let i = 0; i < count; i++) {
      const lon = (i / count) * 2 * Math.PI;
      const [tx, ty, tz, onActive] = rubikTwist(
        [cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon)],
        moves,
        phase,
      );
      const [px, py, pz] = proj(tx, ty, tz);
      const depth = (pz + 1) / 2;
      dots.push({
        x: px,
        y: py,
        z: pz,
        r: ((opts.rBase ?? 0.6) + (opts.rDepth ?? 1.7) * depth + (onActive ? opts.rActive ?? 0.3 : 0)) * rs,
        white: (opts.inkFar ?? 0.62) - (opts.inkSpan ?? 0.54) * depth - (onActive ? 0.14 : 0),
      });
    }
  }
  return finalizeFrame(dots, opts.rMin);
}

const RUBIK_BASE: ModeOpts = {
  latRings: 15,
  lonDensity: 40,
  moveCount: 14,
  rBase: 0.6,
  rDepth: 1.7,
  rActive: 0.3,
  inkFar: 0.62,
  inkSpan: 0.54,
  rsPow: 0.6,
  rMin: 0.3,
};
const RUBIK_20 = { speed: 1.95, count: 0.088, size: 1.9 };
const COUNT_PAIRS: Array<[string, string]> = [
  ["latRings", "lonDensity"],
  ["rings", "lonDensity"],
  ["lanes", "segs"],
];
const COUNT_KEYS = ["orbitN", "ghostN", "nodeN", "strandN", "signals"];
const DENSITY_KEYS = ["iconD"];
const RADIUS_KEYS = [
  "rBase",
  "rDepth",
  "rActive",
  "rDot",
  "ghostR",
  "partR",
  "partRDepth",
  "nodeR",
  "nodeRDepth",
];

function scaleCounts(opts: ModeOpts, scale: number): ModeOpts {
  const next = { ...opts };
  const seen = new Set<string>();
  const sqrt = Math.sqrt(scale);
  for (const [a, b] of COUNT_PAIRS) {
    const va = next[a];
    const vb = next[b];
    if (va != null && vb != null && !seen.has(a) && !seen.has(b)) {
      next[a] = Math.max(2, Math.round(va * sqrt));
      next[b] = Math.max(2, Math.round(vb * sqrt));
      seen.add(a);
      seen.add(b);
    }
  }
  for (const key of COUNT_KEYS) {
    const v = next[key];
    if (v != null && v !== 0 && !seen.has(key)) next[key] = Math.max(1, Math.round(v * scale));
  }
  for (const key of DENSITY_KEYS) {
    const v = next[key];
    if (v != null) next[key] = Math.max(0.02, v * scale);
  }
  return next;
}

function scaleRadii(opts: ModeOpts, scale: number): ModeOpts {
  const next = { ...opts };
  for (const key of RADIUS_KEYS) {
    const v = next[key];
    if (v != null) next[key] = v * scale;
  }
  next.rSizeMul = (next.rSizeMul ?? 1) * scale;
  return next;
}

function resolveSolving20(): { speed: number; opts: ModeOpts } {
  let opts: ModeOpts = { ...RUBIK_BASE };
  if (RUBIK_20.count !== 1) opts = scaleCounts(opts, RUBIK_20.count);
  if (RUBIK_20.size !== 1) opts = scaleRadii(opts, RUBIK_20.size);
  return { speed: RUBIK_20.speed, opts };
}

const SOLVING_20 = resolveSolving20();
/** 减弱动效时停在这一帧（与 OpenDesign 一致）。 */
const STATIC_FRAME_T = 0.6;

function hexRgb(raw: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(raw.trim());
  if (!match) return null;
  const n = Number.parseInt(match[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 墨色：显式传入的 hex 优先（如停止按钮的亮绿 #00ff08），否则取主题 --accent。 */
function accentRgb(color?: string): [number, number, number] {
  if (color) {
    const explicit = hexRgb(color);
    if (explicit) return explicit;
  }
  if (typeof window !== "undefined") {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    const themed = hexRgb(raw);
    if (themed) return themed;
  }
  return [26, 115, 232];
}

interface ThinkingOrbProps {
  size?: number;
  className?: string;
  /** 覆盖墨色（CSS hex），默认取主题 --accent */
  color?: string;
}

export function ThinkingOrb({ size = 40, className, color }: ThinkingOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, (typeof devicePixelRatio !== "undefined" && devicePixelRatio) || 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { speed, opts } = SOLVING_20;
    const rgb = accentRgb(color);
    const draw = (t: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      paint(ctx, rubikFrame(size, t, opts), rgb);
    };
    const reduceMotion =
      typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      draw(STATIC_FRAME_T);
      return;
    }
    let raf = 0;
    let running = false;
    const loop = () => {
      draw((performance.now() / 1e3) * speed);
      if (running) raf = requestAnimationFrame(loop);
    };
    const start = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(loop);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };
    draw((performance.now() / 1e3) * speed);
    let visible = true;
    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            visible = entry?.isIntersecting ?? true;
            if (visible && document.visibilityState !== "hidden") start();
            else stop();
          })
        : null;
    observer?.observe(canvas);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") stop();
      else if (visible) start();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (!observer) start();
    return () => {
      stop();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [size, color]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={className}
      style={{ width: size, height: size, display: "block" }}
    />
  );
}

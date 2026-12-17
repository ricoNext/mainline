/**
 * 消息列表的"跟随"状态机，对齐 OpenDesign 的 `runtime/chat/stick-to-bottom.ts`。
 *
 * 核心原则：跟随意图只由用户的动作改变。内容变长、变短，或者我们自己写 `scrollTop`，
 * 都不能改变它。否则用户往上滚一格，下一块内容到达前就会被拽回底部。
 *
 * 三条规则：
 * - 往上滚 := 位置变小，并且 `scrollHeight` 没变。内容引起的位置变化必然伴随
 *   `scrollHeight` 变化，所以能被排除。
 * - 离开跟随：往上滚，并且离底部超过容差。
 * - 重新跟随：往下滚，并且真的回到底部（容差内）。
 *
 * 每次我们自己写 `scrollTop` 之后，都要把新位置记为基线，否则下一次用户滚动的位移会
 * 拿旧基线计算，方向会算反。
 */

export interface ScrollSample {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface FollowIntent {
  /** 此刻是否应该贴着最新输出 */
  following: boolean;
  /** 用户主动滚开过。只有主动滚回底部才能清掉 */
  escaped: boolean;
}

/**
 * 离底部小于等于这个距离仍算"在底部"。不能取 1px：高 DPI 屏幕上 `scrollTop` 会被截断，
 * 严格判据会永远不成立。
 */
export const AT_BOTTOM_TOLERANCE_PX = 8;

export function sampleOf(el: HTMLElement): ScrollSample {
  return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
}

/** 离内容底部还有多远。内容比视口矮时为 0 */
export function distanceFromBottom({ scrollTop, scrollHeight, clientHeight }: ScrollSample): number {
  return Math.max(0, scrollHeight - scrollTop - clientHeight);
}

/** 内容装不满一屏，或者贴在底部 */
export function isAtBottom(sample: ScrollSample): boolean {
  if (sample.scrollHeight <= sample.clientHeight) return true;
  return distanceFromBottom(sample) <= AT_BOTTOM_TOLERANCE_PX;
}

/** 能滚到的最大位置 */
function maxScrollTop(sample: ScrollSample): number {
  return Math.max(0, sample.scrollHeight - sample.clientHeight);
}

/**
 * 一次往上的滚轮手势，在当前几何下是否有可能真的离开底部。
 * 快速流式输出时，同一帧里我们写过 `scrollTop`，浏览器可能取消这次滚轮，不发 scroll 事件。
 * 所以在 wheel 事件里提前判断，避免跟随被错误地保持住。
 */
export function upwardGestureCanEscapeBottom(sample: ScrollSample): boolean {
  if (sample.scrollTop <= 0) return false;
  return maxScrollTop(sample) > AT_BOTTOM_TOLERANCE_PX;
}

/** 要滚过视口的这个比例才算"很上面"，显示「回到最新」 */
const JUMP_SHOW_RATIO = 0.75;
/** 已显示时放宽到这个比例收起。两个门槛之间的差距就是迟滞，避免临界点附近闪烁 */
const JUMP_HIDE_RATIO = 0.5;
const JUMP_MIN_SHOW_PX = 320;
const JUMP_MAX_SHOW_PX = 1200;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export interface JumpToLatestInput {
  /** 离底部还有多远 */
  distance: number;
  clientHeight: number;
  scrollHeight: number;
  /** 此刻是否已经显示，迟滞要用 */
  shown: boolean;
  /** 此刻是否正在跟随最新输出 */
  following: boolean;
}

/**
 * 「回到最新」按钮什么时候该出现。对齐 OpenDesign `runtime/chat/jump-to-latest.ts`。
 * 门槛按视口高度计算，不钉死像素。
 */
export function shouldShowJumpToLatest({
  distance,
  clientHeight,
  scrollHeight,
  shown,
  following,
}: JumpToLatestInput): boolean {
  // 正在跟随就不给入口：你已经在最新上
  if (following) return false;
  const height = Number.isFinite(clientHeight) && clientHeight > 0 ? clientHeight : 0;
  // 滚不动就没有"最新"可回。1px 余量用于亚像素误差
  if (scrollHeight <= height + 1) return false;
  const showAt = clamp(height * JUMP_SHOW_RATIO, JUMP_MIN_SHOW_PX, JUMP_MAX_SHOW_PX);
  if (!shown) return distance > showAt;
  const hideAt = clamp(height * JUMP_HIDE_RATIO, JUMP_MIN_SHOW_PX / 2, JUMP_MAX_SHOW_PX);
  return distance > hideAt;
}

/** 一次滚动之后，跟随意图应该变成什么 */
export function nextFollowIntent(
  current: FollowIntent,
  previous: ScrollSample,
  next: ScrollSample,
): FollowIntent {
  // 位置变小且内容总高没变，才是用户的手。内容变化引起的位移会改变 scrollHeight，在这里被排除
  const layoutStable = next.scrollHeight === previous.scrollHeight && next.clientHeight === previous.clientHeight;
  const scrolledUp = next.scrollTop < previous.scrollTop && layoutStable;

  // 往下滚不要求布局静止，只要求底部没有朝用户挪过来。流式输出期间内容每一帧都在变长，
  // 严格要求布局静止会让用户永远回不到跟随
  const bottomDidNotApproach = maxScrollTop(next) >= maxScrollTop(previous);
  const scrolledDown = next.scrollTop > previous.scrollTop && bottomDidNotApproach;

  let { following, escaped } = current;
  if (scrolledUp && !isAtBottom(next)) {
    escaped = true;
    following = false;
  }
  // 清掉 escaped 和重新跟随，必须是同一次用户下滚到底
  if (scrolledDown && isAtBottom(next)) {
    escaped = false;
    following = true;
  }
  return { following, escaped };
}

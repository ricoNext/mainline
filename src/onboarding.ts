/** 首次启动欢迎/登录页是否已完成：完成过一次后不再在启动时出现 */
const ONBOARDING_COMPLETED_KEY = "mainline.onboarding.completed";

export function hasCompletedOnboarding(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_COMPLETED_KEY) === "1";
  } catch {
    // localStorage 不可用时按未完成处理，不影响本地使用（仍有跳过登录入口）
    return false;
  }
}

export function markOnboardingCompleted(): void {
  try {
    window.localStorage.setItem(ONBOARDING_COMPLETED_KEY, "1");
  } catch {
    // 忽略存储失败：本次会话仍会进入工作区
  }
}

export function clearOnboardingCompleted(): void {
  try {
    window.localStorage.removeItem(ONBOARDING_COMPLETED_KEY);
  } catch {
    // 忽略存储失败
  }
}

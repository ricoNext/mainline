import { createContext, useContext } from "react";

/**
 * 当前已就绪的工作空间作用域。
 * 深层组件（如引用项目弹窗）无需层层传 props 即可拿到 workspaceId；
 * 未就绪时为 null，调用方必须失败关闭（不发请求 / 不展示跨空间数据）。
 */
export const WorkspaceScopeContext = createContext<string | null>(null);

export function useWorkspaceScope(): string | null {
  return useContext(WorkspaceScopeContext);
}

import { useCallback, useEffect, useRef, useState } from "react";

const TOAST_DURATION_MS = 2200;

/**
 * Toast 状态：显示一条消息并在一段时间后自动隐藏。
 * 由页面容器持有，并通过 props 传给需要提示的子组件（显式数据流，不用 Context）。
 */
export function useToast() {
  const [state, setState] = useState({ message: "", visible: false });
  const timerRef = useRef<number | null>(null);

  const show = useCallback((message: string) => {
    setState({ message, visible: true });
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setState((s) => ({ ...s, visible: false }));
    }, TOAST_DURATION_MS);
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return { message: state.message, visible: state.visible, show };
}

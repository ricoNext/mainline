interface ToastProps {
  message: string;
  visible: boolean;
}

/** 底部居中的轻提示（纯展示组件），被多个功能共用 */
export function Toast({ message, visible }: ToastProps) {
  return (
    <div
      id="toast"
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed bottom-[46px] left-1/2 z-50 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-full bg-fg px-4 py-2.5 text-sm text-white shadow-deep transition-[opacity,transform] duration-[180ms] ease-out ${
        visible ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0"
      }`}
    >
      {message}
    </div>
  );
}

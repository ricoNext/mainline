import type { ReactNode } from "react";

const hintCls = "m-0 text-sm text-muted";

/** 设置分区的通用卡片：标题 + 说明 + 可选右侧操作 + 内容 */
export function SettingsCard({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mb-4 rounded-xl border border-border bg-white p-4 last:mb-0">
      <div className="mb-3 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-md font-semibold text-fg">{title}</h3>
          {hint ? <p className={`${hintCls} mt-1`}>{hint}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

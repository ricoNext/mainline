import type { MouseEvent, ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

interface ExternalLinkProps {
  href: string;
  children: ReactNode;
  title?: string;
  ariaLabel?: string;
  className?: string;
}

/** 外部链接：桌面端经系统浏览器打开，浏览器预览使用新标签页 */
export function ExternalLink({ href, children, title, ariaLabel, className }: ExternalLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (isTauri()) {
      void openUrl(href).catch((err) => console.error("[external] 打开链接失败：", err));
    } else {
      window.open(href, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={title}
      aria-label={ariaLabel}
      onClick={handleClick}
      className={className}
    >
      {children}
    </a>
  );
}

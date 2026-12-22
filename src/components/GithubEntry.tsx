import type { MouseEvent } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { GITHUB_REPO_URL, formatStars, useGithubStars } from "../hooks/useGithubStars";
import { GitHubIcon } from "../icons";

const FALLBACK_LABEL = "Star";

/**
 * 顶部栏 GitHub 入口：图标 + star 数，点击在系统浏览器中打开仓库。
 * 与 OpenDesign 顶部的 GitHub star 胶囊对齐。
 */
export function GithubEntry() {
  const stars = useGithubStars();
  const label = stars == null ? FALLBACK_LABEL : formatStars(stars);
  const title = `在 GitHub 上为 Mainline 点亮 Star · ${label}`;

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (isTauri()) {
      void openUrl(GITHUB_REPO_URL).catch((err) => console.error("[github] 打开链接失败：", err));
    } else {
      window.open(GITHUB_REPO_URL, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <a
      href={GITHUB_REPO_URL}
      target="_blank"
      rel="noreferrer noopener"
      onClick={handleClick}
      aria-label={`GitHub · ${label} stars`}
      title={title}
      data-testid="github-entry"
      className="inline-flex h-7 flex-none items-center gap-1.5 rounded-full border border-border bg-white px-3 text-sm font-semibold leading-none text-fg2 no-underline transition-[background-color,border-color,color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm hover:text-fg focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none"
    >
      <GitHubIcon size={15} className="text-muted" />
      <span>{label}</span>
    </a>
  );
}

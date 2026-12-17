import { useState, type ReactNode } from "react";
import { KIND_META } from "../../../data";
import { Icon } from "../../../icons";
import { formatRelativeTime } from "../../../time";
import type { Project } from "../../../types";

interface ProjectSidebarProps {
  projects: Project[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  /** 侧栏底部插槽（由页面注入账户入口），避免为它传递一堆 props */
  footer?: ReactNode;
}

/**
 * 项目侧栏：自己持有搜索词（只有侧栏内部用到），
 * 项目数据与操作全部通过 props 传入。
 */
export function ProjectSidebar({ projects, activeId, onSelect, onCreate, footer }: ProjectSidebarProps) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const list = projects.filter((p) => {
    const meta = KIND_META[p.kind] || KIND_META.landing;
    return !q || p.name.toLowerCase().includes(q) || meta.label.toLowerCase().includes(q);
  });

  return (
    <aside
      aria-label="项目导航"
      className="flex w-[268px] flex-none flex-col gap-2 overflow-y-auto border-r border-border-soft bg-white px-4 pb-3 pt-4 max-[1120px]:w-[232px] max-[760px]:w-full max-[760px]:flex-row max-[760px]:items-center max-[760px]:gap-2 max-[760px]:overflow-x-auto max-[760px]:overflow-y-hidden max-[760px]:border-b max-[760px]:border-b-border-soft max-[760px]:border-r-0 max-[760px]:px-3 max-[760px]:py-2.5"
    >
      <button
        id="newProjectBtn"
        type="button"
        onClick={onCreate}
        className="flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-white text-md font-medium text-fg transition-[border-color,background-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm active:border-accent-border active:bg-accent-soft max-[760px]:w-auto max-[760px]:flex-none max-[760px]:whitespace-nowrap max-[760px]:px-3.5"
      >
        <Icon name="plus" size={15} />
        新建项目
      </button>

      <div className="relative max-[760px]:hidden">
        <label htmlFor="projectSearch" className="absolute h-px w-px overflow-hidden [clip:rect(0_0_0_0)]">
          搜索项目
        </label>
        <input
          id="projectSearch"
          type="search"
          placeholder="搜索项目"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-[34px] w-full rounded-md border border-border bg-white px-3 text-sm text-fg placeholder:text-meta focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none"
        />
      </div>

      <div className="flex items-center justify-between px-0.5 text-sm font-semibold text-fg2 max-[760px]:hidden">
        <span>工作区</span>
        <span id="projectCount" className="side-count text-sm font-medium text-muted">
          {projects.length}
        </span>
      </div>

      <div
        id="projectList"
        role="listbox"
        aria-label="项目列表"
        className="flex flex-col gap-0.5 max-[760px]:flex-row"
      >
        {list.length === 0 ? (
          <p className="m-0 px-1 py-2 text-sm text-muted max-[760px]:whitespace-nowrap">
            {q ? `没有匹配「${query}」的项目` : "还没有项目，点击上方新建"}
          </p>
        ) : (
          list.map((p) => (
            <ProjectItem key={p.id} project={p} selected={p.id === activeId} onSelect={onSelect} />
          ))
        )}
      </div>

      <div className="min-h-2 flex-auto max-[760px]:hidden" />

      {footer}
    </aside>
  );
}

interface ProjectItemProps {
  project: Project;
  selected: boolean;
  onSelect: (id: string) => void;
}

/** 侧栏中的单个项目条目（仅在本文件内使用） */
function ProjectItem({ project, selected, onSelect }: ProjectItemProps) {
  const meta = KIND_META[project.kind] || KIND_META.landing;
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      data-project-id={project.id}
      onClick={() => onSelect(project.id)}
      className={`project flex w-full items-center gap-2 rounded-md border p-2.5 text-left text-fg transition-[background-color,border-color] duration-[180ms] ease-out max-[760px]:flex-none max-[760px]:whitespace-nowrap max-[760px]:px-2.5 max-[760px]:py-2 ${
        selected
          ? "border-border bg-white shadow-card"
          : "border-transparent bg-transparent hover:bg-surface-warm"
      }`}
    >
      <span
        className={`flex h-8 w-8 flex-none items-center justify-center rounded-lg ${
          selected ? "bg-accent text-white" : "bg-surface-warm text-muted"
        }`}
      >
        <Icon name={meta.glyph} size={15} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-semibold leading-[1.35] text-fg">
          {project.name}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted">{meta.summary}</span>
      </span>
      <span className="flex-none self-start whitespace-nowrap pt-0.5 text-xs text-meta">
        {formatRelativeTime(project.updatedAt)}
      </span>
    </button>
  );
}

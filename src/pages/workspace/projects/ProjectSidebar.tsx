import { useState, type ReactNode } from "react";
import { KIND_META } from "../../../data";
import { Icon } from "../../../icons";
import { formatRelativeTime } from "../../../time";
import type { Project } from "../../../types";
import { folderName } from "../chat/WorkingDirPicker";
import { DeleteProjectDialog, RenameProjectDialog } from "./ProjectDialogs";
import { ProjectItemMenu } from "./ProjectItemMenu";

type SectionKey = "prototype" | "chat";

/** 分组折叠状态存在本机：重启后保持用户的展开/收起选择 */
const COLLAPSED_KEY = "mainline.projectGroupsCollapsed";
/** 对话分组内按关联项目（工作目录）聚合的子分组折叠状态，按目录绝对路径记录 */
const CHAT_PROJECT_COLLAPSED_KEY = "mainline.chatProjectGroupsCollapsed";

type ChatEntry =
  | { type: "linked"; path: string; name: string; items: Project[] }
  | { type: "chat"; project: Project };

function readCollapsed(): Record<SectionKey, boolean> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<SectionKey, boolean>>;
      return { prototype: !!parsed.prototype, chat: !!parsed.chat };
    }
  } catch {
    // 存储不可用时使用默认展开
  }
  return { prototype: false, chat: false };
}

function writeCollapsed(next: Record<SectionKey, boolean>) {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
  } catch {
    // 存储不可用时只在本次运行内保留
  }
}

function readChatProjectCollapsed(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(CHAT_PROJECT_COLLAPSED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"),
      );
    }
  } catch {
    // 存储不可用时使用默认展开
  }
  return {};
}

function writeChatProjectCollapsed(next: Record<string, boolean>) {
  try {
    window.localStorage.setItem(CHAT_PROJECT_COLLAPSED_KEY, JSON.stringify(next));
  } catch {
    // 存储不可用时只在本次运行内保留
  }
}

interface ProjectSidebarProps {
  projects: Project[];
  activeId: string | null;
  /** 本次运行中正在生成的项目（侧栏显示「生成中」；切换项目不会中断它们） */
  runningProjectIds?: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** 侧栏底部插槽（由页面注入账户入口），避免为它传递一堆 props */
  footer?: ReactNode;
}

/**
 * 项目侧栏：自己持有搜索词与弹窗状态（只有侧栏内部用到），
 * 项目数据与操作全部通过 props 传入。
 */
export function ProjectSidebar({
  projects,
  activeId,
  runningProjectIds,
  onSelect,
  onCreate,
  onRename,
  onDuplicate,
  onDelete,
  footer,
}: ProjectSidebarProps) {
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  // 分组展开状态：默认都展开；点分组标题可折叠，折叠状态随侧栏一起保存在本机
  const [collapsed, setCollapsed] = useState<Record<SectionKey, boolean>>(readCollapsed);
  const toggleSection = (key: SectionKey) => {
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeCollapsed(next);
      return next;
    });
  };
  const [chatProjectCollapsed, setChatProjectCollapsed] = useState<Record<string, boolean>>(readChatProjectCollapsed);
  const toggleChatProject = (path: string) => {
    setChatProjectCollapsed((prev) => {
      const next = { ...prev, [path]: !prev[path] };
      writeChatProjectCollapsed(next);
      return next;
    });
  };
  const q = query.trim().toLowerCase();
  const modeLabel = (project: Project) =>
    project.metadata.intent === "web-clone"
      ? "网站复刻"
      : project.mode === "prototype"
        ? "原型"
        : "对话";
  const list = projects.filter((p) => {
    const meta = KIND_META[p.kind] || KIND_META.landing;
    return (
      !q ||
      p.name.toLowerCase().includes(q) ||
      meta.label.toLowerCase().includes(q) ||
      modeLabel(p).includes(q) ||
      p.linkedDirs.some(
        (dir) => dir.toLowerCase().includes(q) || folderName(dir).toLowerCase().includes(q),
      )
    );
  });
  // 原型项目在前（项目列表里通常更受关注），各自保持创建时间倒序
  const prototypeList = list.filter((p) => p.mode === "prototype");
  const chatList = list.filter((p) => p.mode !== "prototype");
  // 普通对话中，有工作目录的按第一个工作目录聚合到关联项目下；没有的单独列出。
  // 按项目在对话列表中首次出现的位置排序，分组内保持原有时间顺序。
  const chatEntries: ChatEntry[] = [];
  const linkedGroups = new Map<string, Extract<ChatEntry, { type: "linked" }>>();
  for (const p of chatList) {
    const dir = p.linkedDirs[0];
    if (!dir) {
      chatEntries.push({ type: "chat", project: p });
      continue;
    }
    let group = linkedGroups.get(dir);
    if (!group) {
      group = { type: "linked", path: dir, name: folderName(dir), items: [] };
      linkedGroups.set(dir, group);
      chatEntries.push(group);
    }
    group.items.push(p);
  }
  const allSections: { key: SectionKey; title: string; items: Project[] }[] = [
    { key: "prototype", title: "原型", items: prototypeList },
    { key: "chat", title: "对话", items: chatList },
  ];
  const sections = allSections.filter((section) => section.items.length > 0 || q === "");
  const renderProjectItem = (p: Project) => (
    <ProjectItem
      key={p.id}
      project={p}
      selected={p.id === activeId}
      running={!!p.running || !!runningProjectIds?.has(p.id)}
      onSelect={onSelect}
      onRename={() => setRenaming(p)}
      onDuplicate={() => onDuplicate(p.id)}
      onDelete={() => setDeleting(p)}
    />
  );

  return (
    <aside
      aria-label="项目导航"
      className="flex w-full min-w-0 flex-none flex-col gap-2 overflow-y-auto bg-white px-4 pb-3 pt-4"
    >
      <button
        id="newProjectBtn"
        type="button"
        onClick={onCreate}
        className="flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-white text-md font-medium text-fg transition-[border-color,background-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm active:border-accent-border active:bg-accent-soft"
      >
        <Icon name="plus" size={15} />
        新建项目
      </button>

      <div className="relative">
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

      <div
        id="projectList"
        role="listbox"
        aria-label="项目列表"
        className="flex flex-col gap-0.5"
      >
        {list.length === 0 ? (
          <p className="m-0 px-1 py-2 text-sm text-muted">
            {q ? `没有匹配「${query}」的项目` : "还没有项目，点击上方新建"}
          </p>
        ) : (
          sections.map((section) => {
            const open = q.length > 0 || !collapsed[section.key];
            const sectionId = `project-group-${section.key}`;
            return (
              <div key={section.key} className="flex flex-col gap-0.5">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={sectionId}
                  data-testid={`project-group-${section.key}`}
                  onClick={() => toggleSection(section.key)}
                  className="mb-0.5 flex w-full items-center justify-between rounded-md px-0.5 py-1 text-sm font-semibold text-fg2 transition-colors duration-[180ms] ease-out hover:text-fg"
                >
                  <span className="flex items-center gap-1">
                    <Icon
                      name="chevron-down"
                      size={13}
                      className={`transition-transform duration-[180ms] ease-out ${open ? "" : "-rotate-90"}`}
                    />
                    {section.title}
                  </span>
                  <span className="text-sm font-medium text-muted">{section.items.length}</span>
                </button>
                {open && (
                  <div id={sectionId} className="flex flex-col gap-0.5">
                    {section.items.length === 0 ? (
                      <p className="m-0 px-1 py-2 text-xs text-muted">暂无</p>
                    ) : section.key === "prototype" ? (
                      section.items.map(renderProjectItem)
                    ) : (
                      chatEntries.map((entry, index) => {
                        if (entry.type === "chat") return renderProjectItem(entry.project);
                        const groupOpen = q.length > 0 || !chatProjectCollapsed[entry.path];
                        const groupId = `chat-linked-project-${index}`;
                        return (
                          <div key={`linked:${entry.path}`} className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              aria-expanded={groupOpen}
                              aria-controls={groupId}
                              title={entry.path}
                              data-testid={`chat-linked-project-group-${index}`}
                              data-linked-dir={entry.path}
                              onClick={() => toggleChatProject(entry.path)}
                              className="mb-0.5 flex w-full min-w-0 items-center justify-between gap-1 rounded-md px-0.5 py-1 text-sm font-semibold text-fg2 transition-colors duration-[180ms] ease-out hover:text-fg"
                            >
                              <span className="flex min-w-0 items-center gap-1">
                                <Icon
                                  name="chevron-down"
                                  size={13}
                                  className={`flex-none transition-transform duration-[180ms] ease-out ${groupOpen ? "" : "-rotate-90"}`}
                                />
                                <Icon name="folder" size={14} className="flex-none text-muted" />
                                <span className="truncate">{entry.name}</span>
                              </span>
                              <span className="flex-none text-sm font-medium text-muted">{entry.items.length}</span>
                            </button>
                            {groupOpen && (
                              <div
                                id={groupId}
                                className="ml-1.5 flex flex-col gap-0.5 border-l border-border-soft pl-2"
                              >
                                {entry.items.map(renderProjectItem)}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="min-h-2 flex-auto" />

      {footer}

      <RenameProjectDialog
        project={renaming}
        onClose={() => setRenaming(null)}
        onSubmit={(name) => {
          if (renaming) onRename(renaming.id, name);
          setRenaming(null);
        }}
      />
      <DeleteProjectDialog
        project={deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) onDelete(deleting.id);
          setDeleting(null);
        }}
      />
    </aside>
  );
}

interface ProjectItemProps {
  project: Project;
  selected: boolean;
  /** 该项目有进行中的回合（后台生成时也显示「生成中」） */
  running: boolean;
  onSelect: (id: string) => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/**
 * 侧栏中的单个项目条目（仅在本文件内使用）。
 * 选择按钮与 ⋮ 菜单是并列的两个按钮（按钮不能嵌套），外层 group 负责悬停显示 ⋮。
 * 生成中不禁用切换与菜单：运行在后端继续，切回来会恢复进行中的状态。
 */
function ProjectItem({
  project,
  selected,
  running,
  onSelect,
  onRename,
  onDuplicate,
  onDelete,
}: ProjectItemProps) {
  return (
    <div role="none" className="group relative">
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-project-id={project.id}
        data-running={running ? "true" : undefined}
        onClick={() => onSelect(project.id)}
        className={`project flex w-full items-center gap-2 rounded-md border p-2.5 text-left text-fg transition-[background-color,border-color] duration-[180ms] ease-out ${
          selected
            ? "border-transparent bg-surface-warm"
            : "border-transparent bg-transparent hover:bg-surface-warm/70"
        }`}
      >
        {/* 名称占满整行；悬停或菜单打开时才为 ⋮ 按钮让出右侧位置，平时尽量多显示名称 */}
        <span className="min-w-0 flex-1 transition-[padding] duration-[180ms] ease-out group-focus-within:pr-7 group-hover:pr-7 group-has-[[aria-expanded=true]]:pr-7">
          <span className="flex items-center gap-1.5">
            <span className="block min-w-0 flex-1 truncate text-base font-semibold leading-[1.35] text-fg">
              {project.name}
            </span>
            {running && <LoadingBars />}
          </span>
          <span className="mt-0.5 block truncate text-xs text-meta">
            {formatRelativeTime(project.updatedAt)}
          </span>
        </span>
      </button>
      <div className="absolute right-1.5 top-1/2 -translate-y-1/2">
        <ProjectItemMenu
          projectName={project.name}
          disabled={false}
          onRename={onRename}
          onDuplicate={onDuplicate}
          onDelete={onDelete}
        />
      </div>
    </div>
  );
}

/** 生成中的加载效果：三根高低起伏的小竖条（位于项目名称后面） */
function LoadingBars() {
  return (
    <span
      aria-hidden="true"
      data-testid="project-loading"
      className="inline-flex h-3 flex-none items-center gap-[2.5px]"
    >
      <span className="h-[6px] w-[3px] animate-loading-bar rounded-[2px] bg-accent" style={{ animationDelay: "0ms" }} />
      <span className="h-[11px] w-[3px] animate-loading-bar rounded-[2px] bg-accent" style={{ animationDelay: "150ms" }} />
      <span className="h-[7px] w-[3px] animate-loading-bar rounded-[2px] bg-accent" style={{ animationDelay: "300ms" }} />
    </span>
  );
}

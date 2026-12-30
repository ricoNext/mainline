import { useState, type ReactNode } from "react";
import { Icon, type IconName } from "../../../icons";
import type { Project, ProjectVisibility } from "../../../types";
import { folderName } from "../chat/WorkingDirPicker";
import {
  DeleteProjectDialog,
  RenameProjectDialog,
  type MoveVisibilityAction,
} from "./ProjectDialogs";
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
  /** 侧栏顶部插槽（由页面注入工作空间切换器） */
  workspaceSwitcher?: ReactNode;
  /** 打开「全部项目」页 */
  onOpenAllProjects: () => void;
  /** 「全部项目」页当前是否激活 */
  allProjectsActive: boolean;
  /** 当前工作空间是否允许共享到团队 */
  canShareToTeam: boolean;
  /** 请求转入 / 移出团队空间 */
  onRequestVisibilityChange: (project: Project, action: MoveVisibilityAction) => void;
  /** 侧栏底部插槽（由页面注入账户入口），避免为它传递一堆 props */
  footer?: ReactNode;
}

/** 侧栏导航行（对齐 OpenDesign 的 `.entry-nav-rail__btn`）：38px 高、12px 圆角、18px 图标 */
const NAV_ROW_BASE =
  "flex w-full items-center justify-start gap-[9px] rounded-[12px] border-0 py-2.5 pr-2.5 pl-4 text-left text-md font-semibold transition-[background-color,color] duration-[120ms] ease-out";

function RailNavButton({
  icon,
  label,
  active = false,
  testId,
  onClick,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  testId?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      data-testid={testId}
      className={`${NAV_ROW_BASE} ${
        active
          ? "bg-rail-fill text-rail-ink-strong"
          : "bg-transparent text-rail-ink hover:bg-rail-fill hover:text-fg"
      }`}
    >
      <span aria-hidden className="inline-flex flex-none items-center justify-center">
        <Icon name={icon} size={18} />
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

/**
 * 侧栏分组（对齐 OpenDesign 的最近项目折叠头）：标题在左、箭头在右，
 * 13px/500 未选中墨色，悬停/展开使用 10% 墨色底。
 */
function RailSection({
  id,
  title,
  open,
  testId,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  testId: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="mt-[14px] flex flex-col">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        data-testid={testId}
        className="flex min-h-[38px] w-full items-center justify-between gap-[9px] rounded-[12px] border-0 bg-transparent py-2 pr-2.5 pl-4 text-left text-rail-ink transition-[background-color,color] duration-[120ms] ease-out hover:bg-rail-fill hover:text-fg"
      >
        <span className="truncate text-md font-medium">{title}</span>
        <span aria-hidden className="flex w-3.5 flex-none items-center justify-center">
          <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
        </span>
      </button>
      <div
        className={`grid transition-[grid-template-rows] duration-200 ease-out ${
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        <div id={id} className="min-h-0 overflow-hidden" inert={open ? undefined : true}>
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * 项目侧栏：对齐 OpenDesign 的 entry-nav-rail 结构
 * （工作空间切换器 → 首页 → 分隔线 → 全部项目 → 搜索 → 最近项目（原型）/ 对话 → 底部账户入口）。
 * 「首页」即 OpenDesign 的 home 入口：点击进入欢迎区（新建项目）。
 * 自己持有搜索词、分组折叠与弹窗状态，项目数据与操作全部通过 props 传入。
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
  workspaceSwitcher,
  onOpenAllProjects,
  allProjectsActive,
  canShareToTeam,
  onRequestVisibilityChange,
  footer,
}: ProjectSidebarProps) {
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [collapsed, setCollapsed] = useState<Record<SectionKey, boolean>>(readCollapsed);
  const toggleSection = (key: SectionKey) => {
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeCollapsed(next);
      return next;
    });
  };
  const [chatProjectCollapsed, setChatProjectCollapsed] = useState<Record<string, boolean>>(
    readChatProjectCollapsed,
  );
  const toggleChatProject = (path: string) => {
    setChatProjectCollapsed((prev) => {
      const next = { ...prev, [path]: !prev[path] };
      writeChatProjectCollapsed(next);
      return next;
    });
  };

  const q = query.trim().toLowerCase();
  const list = projects.filter(
    (p) =>
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.linkedDirs.some(
        (dir) => dir.toLowerCase().includes(q) || folderName(dir).toLowerCase().includes(q),
      ),
  );
  // 原型项目在前（最近项目），各自保持更新时间倒序
  const prototypeList = list
    .filter((p) => p.mode === "prototype")
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const chatList = list
    .filter((p) => p.mode !== "prototype")
    .sort((a, b) => b.updatedAt - a.updatedAt);
  // 普通对话中，有工作目录的按第一个工作目录聚合到关联项目下；没有的单独列出。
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

  const renderRow = (p: Project) => (
    <ProjectRow
      key={p.id}
      project={p}
      selected={p.id === activeId}
      running={!!p.running || !!runningProjectIds?.has(p.id)}
      onSelect={onSelect}
      onRename={() => setRenaming(p)}
      onDuplicate={() => onDuplicate(p.id)}
      onDelete={() => setDeleting(p)}
      canShareToTeam={canShareToTeam}
      onRequestVisibilityChange={onRequestVisibilityChange}
    />
  );

  return (
    <aside
      aria-label="项目导航"
      className="flex w-full min-w-0 flex-none flex-col overflow-y-auto bg-white px-3 pb-2 pt-2.5"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-0.5">
        {workspaceSwitcher}
        <RailNavButton
          icon="home"
          label="首页"
          active={!allProjectsActive && activeId === null}
          testId="entry-nav-home"
          onClick={onCreate}
        />

        <div className="mt-2.5 flex flex-col gap-0.5 border-t border-rail-separator pt-2.5">
          <RailNavButton
            icon="file"
            label="全部项目"
            active={allProjectsActive}
            testId="all-projects-entry"
            onClick={onOpenAllProjects}
          />

          <div className="relative mt-1 flex h-[34px] items-center gap-[7px] rounded-lg px-2.5 text-muted transition-[background-color,color] duration-[120ms] ease-out hover:bg-rail-fill focus-within:bg-rail-fill">
            <Icon name="search" size={16} className="flex-none" />
            <input
              id="projectSearch"
              type="search"
              placeholder="搜索项目"
              aria-label="搜索项目"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-full min-w-0 flex-1 border-0 bg-transparent text-md text-fg placeholder:text-meta focus:outline-none"
            />
          </div>

          {projects.length === 0 ? (
            <p className="m-0 px-4 py-2 text-sm text-muted">还没有项目，点击「首页」开始</p>
          ) : list.length === 0 ? (
            <p className="m-0 px-4 py-2 text-sm text-muted">没有匹配「{query}」的项目</p>
          ) : (
            <>
              {prototypeList.length > 0 && (
                <RailSection
                  id="project-group-prototype-list"
                  title="最近项目"
                  open={q.length > 0 || !collapsed.prototype}
                  testId="project-group-prototype"
                  onToggle={() => toggleSection("prototype")}
                >
                  <ul
                    role="listbox"
                    aria-label="最近项目"
                    className="m-0 flex max-h-[440px] list-none flex-col gap-0.5 overflow-y-auto overscroll-contain p-0 pt-0.5"
                  >
                    {prototypeList.map((p) => (
                      <li key={p.id} role="none" className="min-w-0">
                        {renderRow(p)}
                      </li>
                    ))}
                  </ul>
                </RailSection>
              )}

              {chatList.length > 0 && (
                <RailSection
                  id="project-group-chat-list"
                  title="对话"
                  open={q.length > 0 || !collapsed.chat}
                  testId="project-group-chat"
                  onToggle={() => toggleSection("chat")}
                >
                  <div className="flex flex-col gap-0.5 pt-0.5">
                    {chatEntries.map((entry, index) => {
                      if (entry.type === "chat") return renderRow(entry.project);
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
                            className="flex min-h-[38px] w-full min-w-0 items-center gap-[9px] rounded-[12px] border-0 bg-transparent py-2 pr-2.5 pl-4 text-left text-md font-medium text-rail-ink transition-[background-color,color] duration-[120ms] ease-out hover:bg-rail-fill hover:text-fg"
                          >
                            <span aria-hidden className="flex w-[18px] flex-none items-center justify-center">
                              <Icon name="folder" size={16} />
                            </span>
                            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                            <span aria-hidden className="flex w-3.5 flex-none items-center justify-center">
                              <Icon name={groupOpen ? "chevron-down" : "chevron-right"} size={14} />
                            </span>
                          </button>
                          <div
                            className={`grid transition-[grid-template-rows] duration-200 ease-out ${
                              groupOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                            }`}
                          >
                            <div
                              id={groupId}
                              className="min-h-0 overflow-hidden"
                              inert={groupOpen ? undefined : true}
                            >
                              <ul
                                role="listbox"
                                aria-label={entry.name}
                                className="m-0 ml-3 flex list-none flex-col gap-0.5 border-l border-border-soft p-0 pl-1"
                              >
                                {entry.items.map((p) => (
                                  <li key={p.id} role="none" className="min-w-0">
                                    {renderRow(p)}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </RailSection>
              )}
            </>
          )}
        </div>
      </div>

      <div className="mt-auto flex flex-col gap-0.5 pt-2">{footer}</div>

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

interface ProjectRowProps {
  project: Project;
  selected: boolean;
  /** 该项目有进行中的回合（后台生成时也显示加载条） */
  running: boolean;
  onSelect: (id: string) => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  canShareToTeam: boolean;
  onRequestVisibilityChange: (project: Project, action: MoveVisibilityAction) => void;
}

/**
 * 侧栏项目行中的单个项目条目（对齐 OpenDesign 的 RailRecentRow）：
 * 左侧 18px 图标槽（文件夹或生成中加载条）+ 单行名称；悬停/聚焦时右侧 ⋮ 出现，
 * 同时名称区让出右侧空间；菜单开在行的右侧。
 */
function ProjectRow({
  project,
  selected,
  running,
  onSelect,
  onRename,
  onDuplicate,
  onDelete,
  canShareToTeam,
  onRequestVisibilityChange,
}: ProjectRowProps) {
  return (
    <div className="group relative flex items-center">
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-project-id={project.id}
        data-running={running ? "true" : undefined}
        onClick={() => onSelect(project.id)}
        className={`flex w-full items-center justify-start gap-[9px] rounded-[12px] border-0 bg-transparent py-2.5 pr-2.5 pl-4 text-left text-md font-medium leading-[18px] transition-[background-color,color,padding] duration-[120ms] ease-out group-hover:pr-9 group-focus-within:pr-9 group-has-[[aria-expanded=true]]:pr-9 ${
          selected
            ? "bg-rail-fill text-rail-ink-strong"
            : "text-rail-ink hover:bg-rail-fill hover:text-fg"
        }`}
      >
        <span aria-hidden className="flex w-[18px] flex-none items-center justify-center">
          {running ? <LoadingBars /> : <Icon name="folder" size={16} />}
        </span>
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
      </button>
      <div className="absolute right-1.5 top-1/2 -translate-y-1/2">
        <ProjectItemMenu
          variant="sidebar"
          projectName={project.name}
          disabled={false}
          visibility={project.workspaceVisibility}
          canShareToTeam={canShareToTeam}
          onSetVisibility={(visibility: ProjectVisibility) =>
            onRequestVisibilityChange(
              project,
              visibility === "team" ? "to-team" : "to-personal",
            )
          }
          onRename={onRename}
          onDuplicate={onDuplicate}
          onDelete={onDelete}
        />
      </div>
    </div>
  );
}

/** 生成中的加载效果：三根高低起伏的小竖条（位于项目行的图标槽内） */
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

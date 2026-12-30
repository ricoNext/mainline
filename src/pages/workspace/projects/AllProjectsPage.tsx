import { useEffect, useState } from "react";
import { Icon } from "../../../icons";
import { formatRelativeTime } from "../../../time";
import type { Project, ProjectVisibility } from "../../../types";
import {
  DeleteProjectDialog,
  RenameProjectDialog,
  type MoveVisibilityAction,
} from "./ProjectDialogs";
import { ProjectItemMenu } from "./ProjectItemMenu";

export type ProjectCollectionScope = "recent" | "personal" | "team";

interface CollectionOption {
  id: ProjectCollectionScope;
  label: string;
}

const COLLECTION_OPTIONS: CollectionOption[] = [
  { id: "recent", label: "最近浏览过" },
  { id: "personal", label: "个人项目" },
  { id: "team", label: "团队项目" },
];

function projectTagLabel(project: Project): string {
  if (project.metadata.intent === "web-clone") return "网站复刻";
  if (project.kind === "slide") return "幻灯片";
  if (project.mode === "prototype") return "原型";
  return "对话";
}

/** 无封面卡片：按项目 ID 生成饱和色渐变，与卡片缩略图一致 */
function fallbackCoverStyle(projectId: string): { background: string } {
  let hash = 0;
  for (let i = 0; i < projectId.length; i += 1) {
    hash = (hash * 31 + projectId.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  const hue2 = (hue + 38) % 360;
  return {
    background: `radial-gradient(circle at 30% 28%, hsl(${hue} 70% 78% / 0.55), transparent 42%), linear-gradient(135deg, hsl(${hue} 65% 88%), hsl(${hue2} 70% 90%))`,
  };
}

function projectInitial(name: string): string {
  const trimmed = name.trim();
  return (trimmed ? Array.from(trimmed)[0]! : "?").toUpperCase();
}

interface AllProjectsPageProps {
  projects: Project[];
  /** 当前工作空间是否具备云端身份（决定是否显示「团队项目」tab） */
  teamCollectionAvailable: boolean;
  /** 当前工作空间是否允许共享到团队（决定是否显示转入 / 移出菜单项） */
  canShareToTeam: boolean;
  /** 当前用户展示名（用于卡片上的「{name}创建」） */
  creatorName: string;
  onOpen: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** 请求转入 / 移出团队空间（由上层弹出确认弹窗或直接执行） */
  onRequestVisibilityChange: (project: Project, action: MoveVisibilityAction) => void;
  /** 便于测试与外部定位 */
  initialCollection?: ProjectCollectionScope;
}

/**
 * 「全部项目」页（对齐 OpenDesign 的 drafts 视图）：
 * 最近浏览过 / 个人项目 / 团队项目三个集合 tab，卡片网格展示项目；
 * 团队项目卡片带「共享」徽标，菜单可转入 / 移出团队空间。
 */
export function AllProjectsPage({
  projects,
  teamCollectionAvailable,
  canShareToTeam,
  creatorName,
  onOpen,
  onRename,
  onDuplicate,
  onDelete,
  onRequestVisibilityChange,
  initialCollection = "recent",
}: AllProjectsPageProps) {
  const [collection, setCollection] = useState<ProjectCollectionScope>(initialCollection);
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);

  const collectionOptions = teamCollectionAvailable
    ? COLLECTION_OPTIONS
    : COLLECTION_OPTIONS.filter((option) => option.id !== "team");

  // 工作空间没有团队能力（或从团队空间切到本机空间）时，团队 tab 回退到最近浏览过
  useEffect(() => {
    if (!teamCollectionAvailable && collection === "team") setCollection("recent");
  }, [teamCollectionAvailable, collection]);

  const activeCollection: ProjectCollectionScope =
    collection === "team" && !teamCollectionAvailable ? "recent" : collection;

  const visibleProjects = (() => {
    if (activeCollection === "team") {
      return projects
        .filter((project) => project.workspaceVisibility === "team")
        .sort((a, b) => b.updatedAt - a.updatedAt);
    }
    if (activeCollection === "personal") {
      return projects
        .filter((project) => project.workspaceVisibility !== "team")
        .sort((a, b) => b.updatedAt - a.updatedAt);
    }
    return [...projects].sort((a, b) => b.updatedAt - a.updatedAt);
  })();

  const creator = creatorName.trim() || "我";
  const creatorInitial = projectInitial(creator);

  const emptyCopy =
    activeCollection === "team"
      ? {
          title: "还没有团队项目",
          description: "共享到团队空间的项目会出现在这里，工作空间成员都可以访问。",
        }
      : activeCollection === "personal"
        ? {
            title: "开始一个私人草稿",
            description: "先在这里创建项目。移入团队空间之前，只有你自己可见。",
          }
        : {
            title: "还没有项目",
            description: "输入 Prompt 即可开始。",
          };

  return (
    <section
      aria-label="全部项目"
      data-testid="all-projects-page"
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-white"
    >
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-6 py-6">
        <header className="flex flex-col gap-6">
          <h2 className="m-0 font-serif text-[18px] font-semibold tracking-[-0.01em] text-fg">
            全部项目
          </h2>
          <div
            role="radiogroup"
            aria-label="全部项目"
            className="flex flex-wrap items-center gap-0.5"
          >
            {collectionOptions.map((option) => {
              const checked = activeCollection === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-testid={`all-projects-collection-${option.id}`}
                  onClick={() => setCollection(option.id)}
                  className={`inline-flex items-center justify-center rounded-full border border-transparent px-3 py-3 text-md font-semibold leading-none whitespace-nowrap transition-[background-color,border-color,color,transform] duration-150 ease-out active:translate-y-px ${
                    checked
                      ? "bg-surface-warm text-fg"
                      : "bg-transparent text-muted hover:bg-surface-warm hover:text-fg"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </header>

        {visibleProjects.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
            <p className="m-0 text-lg font-semibold text-fg">{emptyCopy.title}</p>
            <p className="m-0 max-w-[420px] text-md leading-[1.5] text-muted">
              {emptyCopy.description}
            </p>
          </div>
        ) : (
          <div
            role="list"
            className="grid grid-cols-4 gap-4 @max-[755px]:grid-cols-3 @max-[563px]:grid-cols-2 @max-[371px]:grid-cols-1"
          >
            {visibleProjects.map((project) => {
              const shared = project.workspaceVisibility === "team";
              const menuOpen = menuOpenId === project.id;
              return (
                <div
                  key={project.id}
                  role="listitem"
                  data-project-id={project.id}
                  data-shared={shared ? "true" : undefined}
                  className="group relative min-w-0 rounded-[16px] border border-transparent bg-transparent text-left"
                >
                  <button
                    type="button"
                    onClick={() => onOpen(project.id)}
                    title={project.name}
                    className="flex h-full w-full min-w-0 flex-col rounded-[16px] border-0 bg-transparent p-0 text-left text-inherit focus-visible:outline-none"
                  >
                    <div
                      aria-hidden
                      style={fallbackCoverStyle(project.id)}
                      className={`relative flex aspect-video w-full flex-none items-center justify-center overflow-hidden rounded-[16px] shadow-[inset_0_0_0_1px_rgba(31,35,41,.12)] transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${
                        menuOpen ? "" : "group-hover:scale-[1.03] group-focus-within:scale-[1.03]"
                      }`}
                    >
                      <span className="font-serif text-[32px] font-semibold tracking-[-0.02em] text-white/85">
                        {projectInitial(project.name)}
                      </span>
                    </div>
                    <div className="mt-2 flex w-full min-w-0 flex-none flex-col gap-1">
                      <span className="truncate text-md font-semibold leading-[1.25] text-fg">
                        {project.name}
                      </span>
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2">
                        <div className="flex min-w-0 flex-[1_1_96px] items-center gap-1 overflow-hidden whitespace-nowrap text-xs font-medium text-muted">
                          <span
                            aria-hidden
                            className="flex h-4 w-4 flex-none items-center justify-center rounded-full bg-surface-warm text-[9px] font-semibold text-fg2 ring-1 ring-border"
                          >
                            {creatorInitial}
                          </span>
                          <span className="min-w-0 truncate">{creator}创建</span>
                          <span aria-hidden>·</span>
                          <span className="flex-none">{formatRelativeTime(project.updatedAt)}</span>
                        </div>
                        <span className="flex-none rounded-full bg-surface-warm px-2 py-0.5 text-[11px] font-medium leading-[1.4] text-fg2">
                          {projectTagLabel(project)}
                        </span>
                      </div>
                    </div>
                  </button>

                  {shared && (
                    <span
                      data-testid="project-shared-badge"
                      className="pointer-events-none absolute left-2 top-2 z-[3] inline-flex h-[26px] items-center gap-1 rounded-full border-0 bg-white px-2 text-xs font-semibold text-accent opacity-0 shadow-[0_1px_2px_rgba(16,24,40,.08)] transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100"
                    >
                      <Icon name="swap" size={13} />
                      共享
                    </span>
                  )}

                  <div className="absolute right-2 top-2 z-[4]">
                    <ProjectItemMenu
                      variant="card"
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
                      onOpenChange={(open) => setMenuOpenId(open ? project.id : null)}
                      onRename={() => setRenaming(project)}
                      onDuplicate={() => onDuplicate(project.id)}
                      onDelete={() => setDeleting(project)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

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
    </section>
  );
}

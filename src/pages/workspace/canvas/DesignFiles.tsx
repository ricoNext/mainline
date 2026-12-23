import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PrototypeFile } from "../../../daemon/api";
import { pickAttachmentPaths, pickWorkingDirectory } from "../../../daemon/dialog";
import { Icon } from "../../../icons";
import {
  CATEGORY_LABEL,
  CATEGORY_ORDER,
  FileGlyph,
  fileCategory,
  fileKindLabel,
  formatFileSize,
  type FileCategory,
} from "./fileKinds";
import { prototypeFrameSrc } from "./PrototypeView";

interface DesignFilesProps {
  projectId: string;
  /** 项目主目录（外部文件夹）；未设置时显示“项目” */
  baseDir: string | null;
  files: PrototypeFile[];
  /** 当前已打开的文件标签，用于在面板中标记打开状态 */
  openFiles: string[];
  entryFile: string | null;
  onOpen: (relativePath: string) => void;
  onRename: (from: string, to: string) => Promise<void>;
  onDelete: (path: string) => Promise<void>;
  onCreateDesignSystem: () => Promise<void> | void;
  /** 为当前项目绑定 / 解绑设计系统 */
  onBindDesignSystem?: () => Promise<void> | void;
  /** 当前项目绑定的设计系统名称（未绑定为 null） */
  designSystemName?: string | null;
  onDuplicateProject: () => Promise<void> | void;
  onChangeBaseDir: (baseDir: string | null) => Promise<void> | void;
  /** 上传文件到当前目录（C-43）：folder 是面包屑所在子目录，空串表示项目根目录 */
  onUpload?: (folder: string, paths: string[]) => Promise<void>;
  /** 把文件加入当前对话输入区的待发送上下文（C-40） */
  onAddContext?: (file: PrototypeFile) => void;
  /** 页面级提示（上传选择失败等） */
  notify?: (message: string) => void;
}

interface EditingState {
  target: string;
  value: string;
}

type ViewTab = FileCategory | "folders";

const THUMB_LAYOUT_WIDTH = 1200;
const THUMB_LAYOUT_HEIGHT = 675;

function relativeTime(timestampMs: number): string {
  const diff = Date.now() - timestampMs;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(timestampMs).toLocaleDateString("zh-CN");
}

/** HTML 页面卡片缩略图：按桌面宽度渲染后整体缩放到卡片宽度（对齐 OpenDesign） */
function PageThumbnail({ file }: { file: PrototypeFile }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.2);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const update = () => {
      const width = host.clientWidth;
      if (width > 0) setScale(width / THUMB_LAYOUT_WIDTH);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={hostRef} className="relative aspect-video w-full overflow-hidden bg-white">
      <iframe
        title={file.relativePath}
        src={prototypeFrameSrc(file.path, `${file.mtimeMs}-${file.size}`)}
        sandbox="allow-scripts allow-forms allow-same-origin"
        loading="lazy"
        tabIndex={-1}
        className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-white"
        style={{
          width: THUMB_LAYOUT_WIDTH,
          height: THUMB_LAYOUT_HEIGHT,
          transform: `scale(${scale})`,
        }}
      />
    </div>
  );
}

/**
 * 设计文件面板（对齐 OpenDesign DesignFilesPanel）：
 * 目录面包屑、分类标签（页面默认选中）、页面预览卡片、图片卡片与文件列表。
 */
export function DesignFiles({
  projectId,
  baseDir,
  files,
  openFiles,
  entryFile,
  onOpen,
  onRename,
  onDelete,
  onCreateDesignSystem,
  onBindDesignSystem,
  designSystemName,
  onDuplicateProject,
  onChangeBaseDir,
  onUpload,
  onAddContext,
  notify,
}: DesignFilesProps) {
  const [folder, setFolder] = useState("");
  const [uploading, setUploading] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeView, setActiveView] = useState<ViewTab>("pages");
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [projectActionBusy, setProjectActionBusy] = useState(false);
  const projectMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFolder("");
    setSelectedPath(null);
    setEditing(null);
    setConfirmDelete(null);
    setActiveView("pages");
    setProjectMenuOpen(false);
  }, [projectId]);

  useEffect(() => {
    if (!projectMenuOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (projectMenuRef.current?.contains(event.target as Node)) return;
      setProjectMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProjectMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [projectMenuOpen]);

  // 文件被删除或切换项目后，目录不存在时回到根目录
  useEffect(() => {
    if (!folder) return;
    if (!files.some((file) => file.relativePath.startsWith(`${folder}/`))) {
      setFolder("");
    }
  }, [files, folder]);

  const prefix = folder ? `${folder}/` : "";

  const subfolders = useMemo(() => {
    const names = new Set<string>();
    for (const file of files) {
      if (!file.relativePath.startsWith(prefix)) continue;
      const rest = file.relativePath.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash > 0) names.add(rest.slice(0, slash));
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [files, prefix]);

  const directFiles = useMemo(
    () =>
      files
        .filter((file) => {
          if (!file.relativePath.startsWith(prefix)) return false;
          return !file.relativePath.slice(prefix.length).includes("/");
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    [files, prefix],
  );

  const grouped = useMemo(
    () =>
      CATEGORY_ORDER.map((category) => ({
        category,
        label: CATEGORY_LABEL[category],
        files: directFiles.filter((file) => fileCategory(file.kind) === category),
      })).filter((group) => group.files.length > 0),
    [directFiles],
  );

  const viewTabs = useMemo(() => {
    const tabs: { id: ViewTab; label: string; count: number }[] = [];
    if (subfolders.length > 0) {
      tabs.push({ id: "folders", label: "文件夹", count: subfolders.length });
    }
    for (const group of grouped) {
      tabs.push({ id: group.category, label: group.label, count: group.files.length });
    }
    return tabs;
  }, [subfolders.length, grouped]);

  // 默认落在“页面”；当前分类不存在时回落到页面或第一个可用分类
  const resolvedView =
    viewTabs.find((tab) => tab.id === activeView)?.id ??
    viewTabs.find((tab) => tab.id === "pages")?.id ??
    viewTabs[0]?.id ??
    null;
  const activeGroup = grouped.find((group) => group.category === resolvedView) ?? null;

  const breadcrumbs = useMemo(() => {
    if (!folder) return [];
    const parts = folder.split("/");
    return parts.map((label, index) => ({
      label,
      path: parts.slice(0, index + 1).join("/"),
    }));
  }, [folder]);

  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };

  const startRename = (file: PrototypeFile) => {
    setConfirmDelete(null);
    setEditing({ target: file.relativePath, value: file.relativePath });
  };

  const submitEditing = () => {
    if (!editing) return;
    const value = editing.value.trim();
    if (!value || editing.target === value) {
      setEditing(null);
      return;
    }
    setEditing(null);
    void run(() => onRename(editing.target, value));
  };

  const uploadFiles = async () => {
    if (!onUpload || uploading) return;
    let paths: string[] = [];
    try {
      paths = await pickAttachmentPaths();
    } catch (err) {
      notify?.(`选择文件失败：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (paths.length === 0) return;
    setUploading(true);
    try {
      await onUpload(folder, paths);
    } catch (err) {
      notify?.(`上传文件失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploading(false);
    }
  };

  const deleteFile = (file: PrototypeFile) => {
    if (file.relativePath === entryFile) return;
    if (confirmDelete !== file.relativePath) {
      setConfirmDelete(file.relativePath);
      return;
    }
    setConfirmDelete(null);
    void run(async () => {
      await onDelete(file.relativePath);
      if (selectedPath === file.relativePath) setSelectedPath(null);
    });
  };

  const renderFileActions = (file: PrototypeFile, overlay = false) => {
    const confirming = confirmDelete === file.relativePath;
    return (
      <div
        className={`flex flex-none items-center gap-0.5 ${
          overlay
            ? "absolute right-2 top-2 z-10 rounded-lg bg-white/95 p-0.5 opacity-0 shadow-card transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
            : "opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
        }`}
      >
        {onAddContext ? (
          <button
            type="button"
            aria-label={`将 ${file.relativePath} 添加到对话上下文`}
            title="添加到对话上下文"
            onClick={(event) => {
              event.stopPropagation();
              onAddContext(file);
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-surface-warm hover:text-fg"
          >
            <Icon name="chat" size={13} />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={`重命名 ${file.relativePath}`}
          title="重命名"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            startRename(file);
          }}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-surface-warm hover:text-fg disabled:opacity-40"
        >
          <Icon name="pen" size={13} />
        </button>
        {file.relativePath === entryFile ? null : confirming ? (
          <button
            type="button"
            title="再次点击确认删除"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              deleteFile(file);
            }}
            className="inline-flex h-7 items-center rounded-lg border-0 bg-danger px-2 text-[11px] font-semibold text-white disabled:opacity-40"
          >
            确认删除
          </button>
        ) : (
          <button
            type="button"
            aria-label={`删除 ${file.relativePath}`}
            title="删除"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              deleteFile(file);
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-surface-warm hover:text-danger disabled:opacity-40"
          >
            <Icon name="trash" size={13} />
          </button>
        )}
      </div>
    );
  };

  const renderPageCard = (file: PrototypeFile) => (
    <article
      key={file.relativePath}
      className="group relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-soft bg-white shadow-card transition-colors hover:border-border"
    >
      {renderFileActions(file, true)}
      <button
        type="button"
        title={`打开 ${file.relativePath}`}
        aria-label={`打开 ${file.relativePath}`}
        onClick={() => onOpen(file.relativePath)}
        className="block w-full cursor-pointer border-0 border-b border-border-soft bg-white p-0"
      >
        <PageThumbnail file={file} />
      </button>
      <div className="flex min-w-0 items-center gap-2 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onOpen(file.relativePath)}
            className="block max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left text-[13px] font-semibold text-fg hover:text-accent"
            title={file.name}
          >
            {file.name}
          </button>
          <div className="mt-0.5 text-[11px] text-muted">
            {fileKindLabel(file.kind)} · {relativeTime(file.mtimeMs)}
          </div>
        </div>
      </div>
    </article>
  );

  const renderImageCard = (file: PrototypeFile) => (
    <article
      key={file.relativePath}
      className="group relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-soft bg-white shadow-card transition-colors hover:border-border"
    >
      {renderFileActions(file, true)}
      <button
        type="button"
        title={`打开 ${file.relativePath}`}
        aria-label={`打开 ${file.relativePath}`}
        onClick={() => onOpen(file.relativePath)}
        className="flex aspect-[4/3] w-full cursor-pointer items-center justify-center border-0 border-b border-border-soft bg-surface-warm p-0"
      >
        <img
          src={prototypeFrameSrc(file.path, `${file.mtimeMs}-${file.size}`)}
          alt={file.name}
          loading="lazy"
          className="block max-h-full max-w-full object-contain"
        />
      </button>
      <div className="flex min-w-0 items-center gap-2 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onOpen(file.relativePath)}
            className="block max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left text-[13px] font-semibold text-fg hover:text-accent"
            title={file.name}
          >
            {file.name}
          </button>
          <div className="mt-0.5 text-[11px] text-muted">
            {fileKindLabel(file.kind)} · {relativeTime(file.mtimeMs)}
          </div>
        </div>
      </div>
    </article>
  );

  const renderFileRow = (file: PrototypeFile) => {
    const isEntry = file.relativePath === entryFile;
    const isOpen = openFiles.includes(file.relativePath);
    const isSelected = selectedPath === file.relativePath;
    const confirming = confirmDelete === file.relativePath;
    return (
      <div
        key={file.relativePath}
        role="button"
        tabIndex={0}
        title="双击打开文件"
        onClick={() => {
          setSelectedPath(file.relativePath);
          setConfirmDelete(null);
        }}
        onDoubleClick={() => onOpen(file.relativePath)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onOpen(file.relativePath);
          if (event.key === "F2") startRename(file);
        }}
        className={`group flex items-center gap-3 border-b border-border-soft px-3 py-2.5 last:border-b-0 ${
          isSelected ? "bg-accent-soft-2" : "bg-transparent hover:bg-surface-warm"
        }`}
      >
        <FileGlyph file={file} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium text-fg">{file.name}</span>
            {isEntry ? (
              <span className="flex-none rounded bg-white px-1 text-[9px] font-semibold uppercase text-accent">
                entry
              </span>
            ) : null}
            {isOpen ? (
              <span className="flex-none rounded bg-white px-1 text-[9px] font-medium text-muted">
                已打开
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
            <span>{fileKindLabel(file.kind)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatFileSize(file.size)}</span>
          </div>
        </div>
        <div className="flex flex-none items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {onAddContext ? (
            <button
              type="button"
              aria-label={`将 ${file.relativePath} 添加到对话上下文`}
              title="添加到对话上下文"
              onClick={(event) => {
                event.stopPropagation();
                onAddContext(file);
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-white hover:text-fg"
            >
              <Icon name="chat" size={13} />
            </button>
          ) : null}
          <button
            type="button"
            aria-label={`打开 ${file.relativePath}`}
            title="打开"
            onClick={(event) => {
              event.stopPropagation();
              onOpen(file.relativePath);
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-white hover:text-fg"
          >
            <Icon name="eye" size={14} />
          </button>
          <button
            type="button"
            aria-label={`重命名 ${file.relativePath}`}
            title="重命名"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              startRename(file);
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-white hover:text-fg disabled:opacity-40"
          >
            <Icon name="pen" size={13} />
          </button>
          {isEntry ? null : confirming ? (
            <button
              type="button"
              title="再次点击确认删除"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                deleteFile(file);
              }}
              className="inline-flex h-7 items-center rounded-lg border-0 bg-danger px-2 text-[11px] font-semibold text-white disabled:opacity-40"
            >
              确认删除
            </button>
          ) : (
            <button
              type="button"
              aria-label={`删除 ${file.relativePath}`}
              title="删除"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                deleteFile(file);
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-fg2 hover:bg-white hover:text-danger disabled:opacity-40"
            >
              <Icon name="trash" size={13} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const rootLabel = baseDir?.split(/[/\\]/).filter(Boolean).pop() || "项目";

  const runProjectAction = (task: () => Promise<void> | void) => {
    if (projectActionBusy) return;
    setProjectMenuOpen(false);
    setProjectActionBusy(true);
    void Promise.resolve(task()).finally(() => setProjectActionBusy(false));
  };

  const chooseBaseDir = async () => {
    if (projectActionBusy) return;
    setProjectMenuOpen(false);
    const path = await pickWorkingDirectory().catch(() => null);
    if (!path) return;
    runProjectAction(() => onChangeBaseDir(path));
  };

  return (
    <div
      aria-label="设计文件"
      className="relative flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface-canvas"
    >
      {/* 项目栏：项目名称 + 目录面包屑 + 项目更多操作菜单（对齐 OpenDesign） */}
      <div className="sticky top-0 z-10 flex flex-none items-center gap-2 border-b border-border-soft bg-white/95 px-4 py-2.5 backdrop-blur">
        <nav aria-label="当前目录" className="flex min-w-0 flex-1 items-center gap-0.5 text-sm">
          {folder ? (
            <button
              type="button"
              onClick={() => setFolder("")}
              title={baseDir ?? undefined}
              className="inline-flex h-7 flex-none items-center rounded-lg border-0 bg-transparent px-2 text-[15px] font-semibold text-fg hover:bg-surface-warm"
            >
              {rootLabel}
            </button>
          ) : (
            <span
              className="inline-flex h-7 flex-none items-center px-2 text-[15px] font-semibold text-fg"
              title={baseDir ?? undefined}
            >
              {rootLabel}
            </span>
          )}
          {breadcrumbs.map((crumb, index) => (
            <span key={crumb.path} className="flex min-w-0 items-center">
              <Icon name="chevron-right" size={13} className="flex-none text-muted" />
              <button
                type="button"
                onClick={() => setFolder(crumb.path)}
                className={`inline-flex h-7 min-w-0 max-w-[180px] items-center truncate rounded-lg border-0 px-2 text-sm ${
                  index === breadcrumbs.length - 1
                    ? "bg-surface-warm font-semibold text-fg"
                    : "bg-transparent text-fg2 hover:bg-surface-warm hover:text-fg"
                }`}
              >
                <span className="truncate">{crumb.label}</span>
              </button>
            </span>
          ))}
        </nav>
        {onUpload ? (
          <button
            type="button"
            data-testid="design-files-upload"
            aria-label={folder ? `上传文件到 ${folder}` : "上传文件到项目根目录"}
            title={folder ? `上传文件到 ${folder}` : "上传文件到项目根目录"}
            disabled={uploading}
            onClick={() => void uploadFiles()}
            className="inline-flex h-8 flex-none items-center gap-1.5 rounded-lg border border-border-soft bg-white px-2.5 text-xs font-medium text-fg2 transition-colors hover:bg-surface-warm hover:text-fg disabled:opacity-50"
          >
            <Icon name={uploading ? "refresh" : "upload"} size={14} className={uploading ? "animate-spin" : ""} />
            <span>{uploading ? "上传中…" : "上传"}</span>
          </button>
        ) : null}
        <div ref={projectMenuRef} className="relative flex-none">
          <button
            type="button"
            aria-label="项目更多操作"
            aria-haspopup="menu"
            aria-expanded={projectMenuOpen}
            title="项目更多操作"
            onClick={() => setProjectMenuOpen((open) => !open)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent text-fg2 hover:bg-surface-warm hover:text-fg"
          >
            <Icon name="more" size={16} />
          </button>
          {projectMenuOpen ? (
            <div
              role="menu"
              aria-label="项目更多操作"
              className="absolute right-0 top-[calc(100%+6px)] z-50 w-[240px] rounded-xl border border-border bg-white p-1.5 shadow-raised"
            >
              <button
                type="button"
                role="menuitem"
                disabled={projectActionBusy}
                onClick={() => {
                  setProjectMenuOpen(false);
                  void onBindDesignSystem?.();
                }}
                className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[13px] text-fg hover:bg-surface-warm disabled:opacity-40"
                data-testid="design-files-bind-design-system"
              >
                <Icon name="cube" size={15} />
                <span className="min-w-0 truncate">
                  {designSystemName ? `更换设计系统（${designSystemName}）` : "绑定设计系统…"}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={projectActionBusy}
                onClick={() => runProjectAction(onCreateDesignSystem)}
                className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[13px] text-fg hover:bg-surface-warm disabled:opacity-40"
              >
                <Icon name="cube" size={15} />
                <span>基于此项目创建设计系统</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={projectActionBusy}
                onClick={() => runProjectAction(onDuplicateProject)}
                className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[13px] text-fg hover:bg-surface-warm disabled:opacity-40"
              >
                <Icon name="copy" size={15} />
                <span>复制项目</span>
              </button>
              <div className="my-1 h-px bg-border-soft" />
              <button
                type="button"
                role="menuitem"
                disabled={projectActionBusy}
                title={baseDir ?? "选择本地文件夹作为项目根目录"}
                onClick={() => void chooseBaseDir()}
                className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[13px] text-fg hover:bg-surface-warm disabled:opacity-40"
              >
                <Icon name="folder" size={15} />
                <span>{baseDir ? "更换项目目录…" : "使用本地文件夹作为项目目录…"}</span>
              </button>
              {baseDir ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={projectActionBusy}
                  title="恢复使用应用托管目录"
                  onClick={() => runProjectAction(() => onChangeBaseDir(null))}
                  className="flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[13px] text-fg hover:bg-surface-warm disabled:opacity-40"
                >
                  <Icon name="refresh" size={15} />
                  <span>恢复默认项目目录</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {editing ? (
        <div className="flex flex-none items-center gap-2 border-b border-border-soft bg-accent-soft-2 px-4 py-2">
          <span className="flex-none text-xs font-semibold text-fg2">重命名</span>
          <input
            autoFocus
            value={editing.value}
            onChange={(event) => setEditing({ ...editing, value: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter") submitEditing();
              if (event.key === "Escape") setEditing(null);
            }}
            placeholder="新路径"
            aria-label="重命名文件"
            className="h-8 min-w-0 flex-1 rounded-lg border border-accent-border bg-white px-2.5 text-xs text-fg outline-none"
          />
          <button
            type="button"
            disabled={busy || !editing.value.trim()}
            onClick={submitEditing}
            className="inline-flex h-8 flex-none items-center rounded-lg border-0 bg-fg px-3 text-xs font-semibold text-white disabled:opacity-40"
          >
            确定
          </button>
          <button
            type="button"
            onClick={() => setEditing(null)}
            className="inline-flex h-8 flex-none items-center rounded-lg border-0 bg-white px-3 text-xs text-fg2 hover:bg-surface-warm"
          >
            取消
          </button>
        </div>
      ) : null}

      <div className="w-full flex-1 px-4 pb-5 pt-2">
        {files.length === 0 ? (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-white/70 px-6 py-12 text-center">
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-warm text-fg2">
              <Icon name="folder" size={22} />
            </span>
            <div>
              <p className="m-0 text-sm font-semibold text-fg">还没有文件</p>
              <p className="m-0 mt-1 text-xs text-muted">上传文件到项目目录，或在对话中生成文件。</p>
            </div>
            {onUpload ? (
              <button
                type="button"
                disabled={uploading}
                onClick={() => void uploadFiles()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-soft bg-white px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-warm disabled:opacity-50"
              >
                <Icon name={uploading ? "refresh" : "upload"} size={14} className={uploading ? "animate-spin" : ""} />
                <span>{uploading ? "上传中…" : "上传文件"}</span>
              </button>
            ) : null}
          </div>
        ) : (
          <>
            {viewTabs.length > 0 ? (
              <div role="tablist" aria-label="文件分类" className="flex flex-wrap items-center gap-1 py-2">
                {viewTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={resolvedView === tab.id}
                    onClick={() => setActiveView(tab.id)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full border-0 px-3.5 text-[13px] font-medium transition-colors ${
                      resolvedView === tab.id
                        ? "bg-surface-warm font-semibold text-fg"
                        : "bg-transparent text-muted hover:bg-surface-warm hover:text-fg"
                    }`}
                  >
                    {tab.label}
                    <span className="text-[11px] font-medium text-muted">{tab.count}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {resolvedView === "folders" ? (
              <div className="mt-1 overflow-hidden rounded-xl border border-border-soft bg-white shadow-card">
                {subfolders.map((name) => {
                  const path = `${prefix}${name}`;
                  const count = files.filter((file) => file.relativePath.startsWith(`${path}/`)).length;
                  return (
                    <button
                      key={path}
                      type="button"
                      onClick={() => {
                        setFolder(path);
                        setSelectedPath(null);
                        setEditing(null);
                        setConfirmDelete(null);
                      }}
                      className="flex w-full items-center gap-2.5 border-0 border-b border-border-soft bg-transparent px-3 py-2.5 text-left last:border-b-0 hover:bg-surface-warm"
                    >
                      <span className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg bg-[#fff6e5] text-[#b45309]">
                        <Icon name="folder" size={15} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{name}</span>
                      <span className="flex-none text-xs text-muted">{count} 个文件</span>
                      <Icon name="chevron-right" size={14} className="flex-none text-muted" />
                    </button>
                  );
                })}
              </div>
            ) : activeGroup ? (
              activeGroup.category === "pages" ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3.5 pt-1">
                  {activeGroup.files.map(renderPageCard)}
                </div>
              ) : activeGroup.category === "images" ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3.5 pt-1">
                  {activeGroup.files.map(renderImageCard)}
                </div>
              ) : (
                <div className="mt-1 overflow-hidden rounded-xl border border-border-soft bg-white shadow-card">
                  {activeGroup.files.map(renderFileRow)}
                </div>
              )
            ) : (
              <div className="mt-2 rounded-xl border border-dashed border-border bg-white/70 px-6 py-10 text-center text-xs text-muted">
                这个文件夹是空的。
              </div>
            )}
          </>
        )}
      </div>

      <footer className="flex flex-none items-center justify-between gap-3 border-t border-border-soft bg-white px-4 py-2 text-[11px] text-muted">
        <span>共 {files.length} 个文件{entryFile ? ` · 入口 ${entryFile}` : ""}</span>
        <span>{resolvedView === "pages" ? "单击卡片打开页面" : "单击选中，双击打开"}</span>
      </footer>
    </div>
  );
}

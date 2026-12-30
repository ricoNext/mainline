import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createProject,
  deleteProject,
  duplicateProject,
  listProjects,
  setProjectVisibility,
  updateProject,
  type ProjectPatch,
  type ProjectRecord,
} from "../daemon/api";
import type {
  ChatMode,
  Device,
  LinkedDirContext,
  Project,
  ProjectKind,
  ProjectMetadata,
  ProjectVisibility,
} from "../types";
import { LOCAL_WORKSPACE_ID } from "../workspace";

/** 当前激活项目的 ID 按工作空间存 localStorage；本机空间沿用旧 key 以保留升级前的选中项 */
const LEGACY_ACTIVE_KEY = "mainline.activeProjectId";

function activeKey(workspaceId: string): string {
  return workspaceId === LOCAL_WORKSPACE_ID
    ? LEGACY_ACTIVE_KEY
    : `${LEGACY_ACTIVE_KEY}:${workspaceId}`;
}

function readActiveId(workspaceId: string | null): string | null {
  if (!workspaceId) return null;
  try {
    return window.localStorage.getItem(activeKey(workspaceId));
  } catch {
    return null;
  }
}

function writeActiveId(workspaceId: string, id: string | null) {
  try {
    const key = activeKey(workspaceId);
    if (id) window.localStorage.setItem(key, id);
    else window.localStorage.removeItem(key);
  } catch {
    // 存储不可用时忽略：只影响下次启动时的激活项目
  }
}

function toProject(record: ProjectRecord): Project {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    generated: record.status === "generated",
    draft: record.status === "draft",
    device: record.device,
    mode: record.mode,
    workspaceId: record.workspaceId,
    workspaceVisibility: record.workspaceVisibility ?? "personal",
    updatedAt: record.updatedAt,
    linkedDirs: record.linkedDirs,
    linkedDirContexts: record.linkedDirContexts ?? [],
    running: record.running ?? false,
    metadata: record.metadata ?? {},
  };
}

interface UseProjectsOptions {
  /** 当前已就绪的工作空间；为 null 时不读取也不读写任何项目（失败关闭） */
  workspaceId: string | null;
  /** 持久化失败时的回调（由上层决定如何提示用户） */
  onError?: (error: unknown) => void;
}

interface ProjectsState {
  workspaceId: string | null;
  projects: Project[];
  activeId: string | null;
  /** 该工作空间的项目是否已至少读取一次 */
  loaded: boolean;
}

const EMPTY_PROJECTS: Project[] = [];

/**
 * 项目状态（由工作区容器持有）：列表、选中项、新建、切换设备、草稿转已生成。
 * 数据以本地数据库为准，并且严格按 workspaceId 隔离：
 * - workspaceId 变化时立即清空旧列表（渲染期通过 data.workspaceId 判定，不会露出上一个空间的项目）
 * - 所有读写命令都携带 workspaceId，由后端再次校验归属
 * - 新建项目与 OpenDesign 一致：点「新建」只进入欢迎区（`startNew`，不写库），
 *   项目在第一次发送时才创建（`createDraft` → `adopt` → 发送）。
 */
export function useProjects({ workspaceId, onError }: UseProjectsOptions) {
  const [data, setData] = useState<ProjectsState>({
    workspaceId: null,
    projects: [],
    activeId: null,
    loaded: false,
  });

  // 工作空间切换后、effect 尚未执行的那一帧也不能返回旧空间的数据
  const isCurrentWorkspace = data.workspaceId === workspaceId && data.loaded;
  const projects = isCurrentWorkspace ? data.projects : EMPTY_PROJECTS;
  const activeId = isCurrentWorkspace ? data.activeId : null;

  // 镜像最新列表：异步流程读取最新状态，不依赖调用时的闭包
  const projectsRef = useRef<Project[]>(projects);
  projectsRef.current = projects;
  // 异步回调返回时可能已切换工作空间：用它丢弃过期提交
  const workspaceIdRef = useRef<string | null>(workspaceId);
  workspaceIdRef.current = workspaceId;

  /** 仅当回调仍属于当前工作空间时提交新列表（同步更新镜像与界面） */
  const commitProjects = useCallback(
    (next: Project[]) => {
      if (workspaceIdRef.current !== workspaceId) return;
      projectsRef.current = next;
      setData((prev) =>
        prev.workspaceId === workspaceId ? { ...prev, projects: next } : prev,
      );
    },
    [workspaceId],
  );

  const updateProjects = useCallback(
    (updater: (prev: Project[]) => Project[]) => {
      if (workspaceIdRef.current !== workspaceId) return;
      commitProjects(updater(projectsRef.current));
    },
    [workspaceId, commitProjects],
  );

  const setActiveSelection = useCallback(
    (id: string | null) => {
      if (workspaceIdRef.current !== workspaceId) return;
      setData((prev) => (prev.workspaceId === workspaceId ? { ...prev, activeId: id } : prev));
    },
    [workspaceId],
  );

  useEffect(() => {
    if (!workspaceId) {
      projectsRef.current = [];
      setData({ workspaceId: null, projects: [], activeId: null, loaded: false });
      return;
    }
    let cancelled = false;
    const stored = readActiveId(workspaceId);
    // 立刻进入新工作空间的加载态，避免渲染上一个空间的数据
    projectsRef.current = [];
    setData({ workspaceId, projects: [], activeId: stored, loaded: false });
    listProjects(workspaceId)
      .then((records) => {
        if (cancelled) return;
        const list = records.map(toProject);
        setData((prev) => {
          if (prev.workspaceId !== workspaceId) return prev;
          const wanted =
            prev.activeId && list.some((p) => p.id === prev.activeId)
              ? prev.activeId
              : (list[0]?.id ?? null);
          return { workspaceId, projects: list, activeId: wanted, loaded: true };
        });
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[projects] 读取项目失败：", err);
        onError?.(err);
        setData((prev) =>
          prev.workspaceId === workspaceId ? { ...prev, loaded: true } : prev,
        );
      });
    return () => {
      cancelled = true;
    };
    // 只在工作空间变化时读取（onError 不参与依赖，避免重复读取）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  // 记住当前激活项目（按工作空间隔离）
  useEffect(() => {
    if (!workspaceId || data.workspaceId !== workspaceId || !data.loaded) return;
    writeActiveId(workspaceId, data.activeId);
  }, [workspaceId, data.workspaceId, data.loaded, data.activeId]);

  const current = useMemo(
    () => projects.find((p) => p.id === activeId) ?? null,
    [projects, activeId],
  );

  const select = useCallback(
    (id: string) => {
      if (!projects.some((p) => p.id === id)) return;
      setActiveSelection(id);
    },
    [projects, setActiveSelection],
  );

  /** 写入数据库；失败只回调，界面保持已更新的状态 */
  const persist = useCallback(
    (id: string, patch: ProjectPatch) => {
      if (!workspaceId) return;
      updateProject(workspaceId, id, patch).catch((err) => {
        console.error("[projects] 保存项目失败：", err);
        onError?.(err);
      });
    },
    [workspaceId, onError],
  );

  /** 「新建」：取消选中，进入欢迎区；不写库 */
  const startNew = useCallback(() => setActiveSelection(null), [setActiveSelection]);

  /** 首次发送时才写库创建草稿项目；只返回记录，不改界面（由 `adopt` 决定何时切入） */
  const createDraft = useCallback(
    async (
      name: string,
      mode: ChatMode,
      linkedDirContexts: LinkedDirContext[] = [],
      metadata: ProjectMetadata = {},
    ): Promise<Project> => {
      if (!workspaceId) throw new Error("工作空间尚未就绪，请稍后重试");
      return toProject(
        await createProject(
          workspaceId,
          name,
          mode,
          linkedDirContexts.map((context) => context.dir),
          metadata,
          linkedDirContexts,
        ),
      );
    },
    [workspaceId],
  );

  /** 首条消息的前置步骤失败（如附件保存失败）时，撤销刚建的草稿项目 */
  const discardDraft = useCallback(
    async (id: string) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      await deleteProject(workspaceId, id);
    },
    [workspaceId],
  );

  /** 把已写库的草稿项目放进列表顶部并选中 */
  const adopt = useCallback(
    (project: Project) => {
      if (workspaceIdRef.current !== workspaceId || project.workspaceId !== workspaceId) return;
      commitProjects([project, ...projectsRef.current.filter((p) => p.id !== project.id)]);
      setActiveSelection(project.id);
    },
    [workspaceId, commitProjects, setActiveSelection],
  );

  /**
   * 从后端刷新各项目的「生成中」标记（只合并 running，不覆盖其他字段）。
   * 用于生成开始/结束、或重新接入进行中的回合后同步侧栏状态。
   */
  const syncRunning = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const records = await listProjects(workspaceId);
      if (workspaceIdRef.current !== workspaceId) return;
      const flags = new Map(records.map((r) => [r.id, r.running]));
      updateProjects((prev) =>
        prev.map((p) => ({
          ...p,
          running: flags.has(p.id) ? Boolean(flags.get(p.id)) : Boolean(p.running),
        })),
      );
    } catch (err) {
      console.error("[projects] 刷新运行状态失败：", err);
    }
  }, [workspaceId, updateProjects]);

  /** 仅对已生成的项目生效，草稿项目忽略设备切换 */
  const setDevice = useCallback(
    (device: Device) => {
      if (!activeId) return;
      const target = projectsRef.current.find((p) => p.id === activeId);
      if (!target?.generated) return;
      updateProjects((prev) => prev.map((p) => (p.id === activeId ? { ...p, device } : p)));
      persist(activeId, { device });
    },
    [activeId, updateProjects, persist],
  );

  /**
   * 首轮对话成功后：草稿项目转为已生成（按内容命名、识别类型、切到对应设备）。
   * 已生成的项目只刷新更新时间。
   */
  const finishGeneration = useCallback(
    (id: string, result: { kind: ProjectKind; name: string }) => {
      const target = projectsRef.current.find((p) => p.id === id);
      if (!target) return;
      const now = Date.now();

      if (!target.draft) {
        updateProjects((prev) => prev.map((p) => (p.id === id ? { ...p, updatedAt: now } : p)));
        persist(id, {});
        return;
      }

      const device: Device = result.kind === "mobile" ? "mobile" : "desktop";
      updateProjects((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                name: result.name,
                kind: result.kind,
                generated: true,
                draft: false,
                device,
                updatedAt: now,
              }
            : p,
        ),
      );
      persist(id, { name: result.name, kind: result.kind, status: "generated", device });
    },
    [updateProjects, persist],
  );

  /** 设置或清除项目主目录 baseDir（外部文件夹）；后端会校验目录有效性 */
  const setBaseDir = useCallback(
    async (id: string, baseDir: string | null) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      const target = projectsRef.current.find((p) => p.id === id);
      if (!target) throw new Error("项目不存在");
      const metadata: ProjectMetadata = { ...target.metadata };
      if (baseDir && baseDir.trim()) metadata.baseDir = baseDir.trim();
      else delete metadata.baseDir;
      const record = await updateProject(workspaceId, id, { metadata });
      updateProjects((prev) =>
        prev.map((p) =>
          p.id === id
            ? { ...p, metadata: record.metadata ?? {}, updatedAt: record.updatedAt }
            : p,
        ),
      );
      return record;
    },
    [workspaceId, updateProjects],
  );

  /**
   * 整组替换某个项目的工作目录。与 OpenDesign 一致：后端校验，失败时抛出错误（由调用方提示），
   * 成功后以后端返回的规范化路径更新界面。
   */
  const setLinkedDirs = useCallback(
    async (id: string, dirs: string[]) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      const record = await updateProject(workspaceId, id, { linkedDirs: dirs });
      updateProjects((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                linkedDirs: record.linkedDirs,
                linkedDirContexts: record.linkedDirContexts ?? [],
                updatedAt: record.updatedAt,
              }
            : p,
        ),
      );
    },
    [workspaceId, updateProjects],
  );

  /**
   * 绑定或解绑设计系统：只写入项目 metadata.designSystemId，不自动继承给关联项目。
   * 后端会校验设计系统存在。
   */
  const setDesignSystemId = useCallback(
    async (id: string, designSystemId: string | null) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      const target = projectsRef.current.find((p) => p.id === id);
      if (!target) throw new Error("项目不存在");
      const metadata: ProjectMetadata = { ...target.metadata };
      const trimmed = designSystemId?.trim() ?? "";
      if (trimmed) metadata.designSystemId = trimmed;
      else delete metadata.designSystemId;
      const record = await updateProject(workspaceId, id, { metadata });
      updateProjects((prev) =>
        prev.map((p) =>
          p.id === id
            ? { ...p, metadata: record.metadata ?? {}, updatedAt: record.updatedAt }
            : p,
        ),
      );
      return record;
    },
    [workspaceId, updateProjects],
  );

  /**
   * 整组替换某个项目的工作目录来源上下文（引用项目 / 关联本地代码）。
   * 后端校验失败时抛出错误；成功时以后端返回的 canonical 路径与上下文更新界面。
   */
  const setLinkedDirContexts = useCallback(
    async (id: string, contexts: LinkedDirContext[]) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      const record = await updateProject(workspaceId, id, { linkedDirContexts: contexts });
      updateProjects((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                linkedDirs: record.linkedDirs,
                linkedDirContexts: record.linkedDirContexts ?? [],
                updatedAt: record.updatedAt,
              }
            : p,
        ),
      );
    },
    [workspaceId, updateProjects],
  );

  /**
   * 重命名：去掉首尾空白后与原名相同或为空时不写库（返回 false）。
   * 与 setLinkedDirs 一样等待后端结果，失败时抛出错误由调用方提示。
   */
  const rename = useCallback(
    async (id: string, name: string) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      const target = projectsRef.current.find((p) => p.id === id);
      const next = name.trim();
      if (!target || !next || next === target.name) return false;
      const record = await updateProject(workspaceId, id, { name: next });
      updateProjects((prev) =>
        prev.map((p) => (p.id === id ? { ...p, name: record.name, updatedAt: record.updatedAt } : p)),
      );
      return true;
    },
    [workspaceId, updateProjects],
  );

  /** 复制项目：新项目插入列表顶部（与后端的创建时间排序一致），可按需切换到副本 */
  const duplicate = useCallback(
    async (id: string, options?: { name?: string; select?: boolean }) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      const record = await duplicateProject(workspaceId, id, options?.name);
      const project = toProject(record);
      commitProjects([project, ...projectsRef.current.filter((p) => p.id !== project.id)]);
      if (options?.select) setActiveSelection(project.id);
      return project;
    },
    [workspaceId, commitProjects, setActiveSelection],
  );

  /** 设置项目可见性（转入 / 移出团队空间）；后端成功后更新列表 */
  const setVisibility = useCallback(
    async (id: string, visibility: ProjectVisibility) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      const record = await setProjectVisibility(workspaceId, id, visibility);
      updateProjects((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                workspaceVisibility: record.workspaceVisibility ?? visibility,
                updatedAt: record.updatedAt,
              }
            : p,
        ),
      );
      return record;
    },
    [workspaceId, updateProjects],
  );

  /**
   * 删除项目：后端成功后再更新界面。删除的是当前项目时，选中列表中的第一个（没有则为空）。
   */
  const remove = useCallback(
    async (id: string) => {
      if (!workspaceId) throw new Error("工作空间尚未就绪");
      await deleteProject(workspaceId, id);
      if (workspaceIdRef.current !== workspaceId) return;
      const remaining = projectsRef.current.filter((p) => p.id !== id);
      commitProjects(remaining);
      setData((prev) => {
        if (prev.workspaceId !== workspaceId) return prev;
        if (prev.activeId !== id) return prev;
        return { ...prev, activeId: remaining[0]?.id ?? null };
      });
    },
    [workspaceId, commitProjects],
  );

  return {
    projects,
    activeId,
    current,
    select,
    startNew,
    createDraft,
    discardDraft,
    adopt,
    syncRunning,
    setDevice,
    finishGeneration,
    setLinkedDirs,
    setLinkedDirContexts,
    setBaseDir,
    setDesignSystemId,
    rename,
    duplicate,
    setVisibility,
    remove,
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createProject,
  deleteProject,
  duplicateProject,
  listProjects,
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
} from "../types";

/** 当前激活项目的 ID 存在 localStorage 中，与偏好设置保持一致 */
const ACTIVE_KEY = "mainline.activeProjectId";

interface UseProjectsOptions {
  /** 持久化失败时的回调（由上层决定如何提示用户） */
  onError?: (error: unknown) => void;
}

function readActiveId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

function writeActiveId(id: string | null) {
  try {
    if (id) window.localStorage.setItem(ACTIVE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_KEY);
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
    updatedAt: record.updatedAt,
    linkedDirs: record.linkedDirs,
    linkedDirContexts: record.linkedDirContexts ?? [],
    running: record.running ?? false,
    metadata: record.metadata ?? {},
  };
}

/**
 * 项目状态（由工作区容器持有）：列表、选中项、新建、切换设备、草稿转已生成。
 * 数据以本地数据库为准：启动时读取，写操作先更新界面、再落库，失败时回调 `onError`。
 *
 * 新建项目与 OpenDesign 一致：点「新建」只进入欢迎区（`startNew`，不写库），
 * 项目在第一次发送时才创建（`createDraft` → `adopt` → 发送）。
 */
export function useProjects({ onError }: UseProjectsOptions = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeId, setActiveId] = useState<string | null>(readActiveId);
  // 镜像最新列表：异步流程（如发送完成后标记已生成）读取的是最新状态，而不是调用时的闭包
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  /** 同步更新镜像与界面：镜像立即生效，供紧随其后的异步流程（如发送完成后标记已生成）读取 */
  const commitProjects = useCallback((next: Project[]) => {
    projectsRef.current = next;
    setProjects(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    listProjects()
      .then((records) => {
        if (cancelled) return;
        const list = records.map(toProject);
        setProjects(list);
        // 记住的项目仍存在则保持选中，否则选中列表第一个
        setActiveId((prev) => (prev && list.some((p) => p.id === prev) ? prev : (list[0]?.id ?? null)));
      })
      .catch((err) => {
        console.error("[projects] 读取项目失败：", err);
        onError?.(err);
      });
    return () => {
      cancelled = true;
    };
    // 只在挂载时读取一次（onError 不参与依赖，避免重复读取）
  }, []);

  useEffect(() => {
    writeActiveId(activeId);
  }, [activeId]);

  const current = useMemo(
    () => projects.find((p) => p.id === activeId) ?? null,
    [projects, activeId],
  );

  const select = useCallback(
    (id: string) => {
      if (!projects.some((p) => p.id === id)) return;
      setActiveId(id);
    },
    [projects],
  );

  /** 写入数据库；失败只回调，界面保持已更新的状态 */
  const persist = useCallback(
    (id: string, patch: ProjectPatch) => {
      updateProject(id, patch).catch((err) => {
        console.error("[projects] 保存项目失败：", err);
        onError?.(err);
      });
    },
    [onError],
  );

  /** 「新建」：取消选中，进入欢迎区；不写库 */
  const startNew = useCallback(() => setActiveId(null), []);

  /** 首次发送时才写库创建草稿项目；`mode` 是项目类型（普通对话或原型），`linkedDirContexts` 是欢迎区已选的工作目录上下文。只返回记录，不改界面（由 `adopt` 决定何时切入） */
  const createDraft = useCallback(
    async (
      name: string,
      mode: ChatMode,
      linkedDirContexts: LinkedDirContext[] = [],
      metadata: ProjectMetadata = {},
    ): Promise<Project> =>
      toProject(
        await createProject(
          name,
          mode,
          linkedDirContexts.map((context) => context.dir),
          metadata,
          linkedDirContexts,
        ),
      ),
    [],
  );

  /** 首条消息的前置步骤失败（如附件保存失败）时，撤销刚建的草稿项目 */
  const discardDraft = useCallback(async (id: string) => {
    await deleteProject(id);
  }, []);

  /** 把已写库的草稿项目放进列表顶部并选中 */
  const adopt = useCallback((project: Project) => {
    commitProjects([project, ...projectsRef.current.filter((p) => p.id !== project.id)]);
    setActiveId(project.id);
  }, [commitProjects]);

  /**
   * 从后端刷新各项目的「生成中」标记（只合并 running，不覆盖其他字段）。
   * 用于生成开始/结束、或重新接入进行中的回合后同步侧栏状态。
   */
  const syncRunning = useCallback(async () => {
    try {
      const records = await listProjects();
      const flags = new Map(records.map((r) => [r.id, r.running]));
      commitProjects(
        projectsRef.current.map((p) => ({
          ...p,
          running: flags.has(p.id) ? Boolean(flags.get(p.id)) : Boolean(p.running),
        })),
      );
    } catch (err) {
      console.error("[projects] 刷新运行状态失败：", err);
    }
  }, [commitProjects]);

  /** 仅对已生成的项目生效，草稿项目忽略设备切换 */
  const setDevice = useCallback(
    (device: Device) => {
      if (!activeId) return;
      const target = projects.find((p) => p.id === activeId);
      if (!target?.generated) return;
      setProjects((prev) => prev.map((p) => (p.id === activeId ? { ...p, device } : p)));
      persist(activeId, { device });
    },
    [activeId, projects, persist],
  );

  /**
   * 首轮对话成功后：草稿项目转为已生成（与原型一致：按内容命名、识别类型、切到对应设备）。
   * 已生成的项目只刷新更新时间。
   */
  const finishGeneration = useCallback(
    (id: string, result: { kind: ProjectKind; name: string }) => {
      const target = projectsRef.current.find((p) => p.id === id);
      if (!target) return;
      const now = Date.now();

      if (!target.draft) {
        commitProjects(projectsRef.current.map((p) => (p.id === id ? { ...p, updatedAt: now } : p)));
        persist(id, {});
        return;
      }

      const device: Device = result.kind === "mobile" ? "mobile" : "desktop";
      commitProjects(
        projectsRef.current.map((p) =>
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
    [commitProjects, persist],
  );

  /** 设置或清除项目主目录 baseDir（外部文件夹）；后端会校验目录有效性 */
  const setBaseDir = useCallback(
    async (id: string, baseDir: string | null) => {
      const target = projectsRef.current.find((p) => p.id === id);
      if (!target) throw new Error("项目不存在");
      const metadata: ProjectMetadata = { ...target.metadata };
      if (baseDir && baseDir.trim()) metadata.baseDir = baseDir.trim();
      else delete metadata.baseDir;
      const record = await updateProject(id, { metadata });
      commitProjects(
        projectsRef.current.map((p) =>
          p.id === id
            ? { ...p, metadata: record.metadata ?? {}, updatedAt: record.updatedAt }
            : p,
        ),
      );
      return record;
    },
    [commitProjects],
  );

  /**
   * 整组替换某个项目的工作目录。与 OpenDesign 一致：后端校验，失败时抛出错误（由调用方提示），
   * 成功后以后端返回的规范化路径更新界面。
   */
  const setLinkedDirs = useCallback(
    async (id: string, dirs: string[]) => {
      const record = await updateProject(id, { linkedDirs: dirs });
      setProjects((prev) =>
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
    [],
  );

  /**
   * 绑定或解绑设计系统：只写入项目 metadata.designSystemId，不自动继承给关联项目。
   * 后端会校验设计系统存在。
   */
  const setDesignSystemId = useCallback(
    async (id: string, designSystemId: string | null) => {
      const target = projectsRef.current.find((p) => p.id === id);
      if (!target) throw new Error("项目不存在");
      const metadata: ProjectMetadata = { ...target.metadata };
      const trimmed = designSystemId?.trim() ?? "";
      if (trimmed) metadata.designSystemId = trimmed;
      else delete metadata.designSystemId;
      const record = await updateProject(id, { metadata });
      commitProjects(
        projectsRef.current.map((p) =>
          p.id === id
            ? { ...p, metadata: record.metadata ?? {}, updatedAt: record.updatedAt }
            : p,
        ),
      );
      return record;
    },
    [commitProjects],
  );

  /**
   * 整组替换某个项目的工作目录来源上下文（引用项目 / 关联本地代码）。
   * 后端校验失败时抛出错误；成功时以后端返回的 canonical 路径与上下文更新界面。
   */
  const setLinkedDirContexts = useCallback(
    async (id: string, contexts: LinkedDirContext[]) => {
      const record = await updateProject(id, { linkedDirContexts: contexts });
      setProjects((prev) =>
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
    [],
  );

  /**
   * 重命名：去掉首尾空白后与原名相同或为空时不写库（返回 false）。
   * 与 setLinkedDirs 一样等待后端结果，失败时抛出错误由调用方提示。
   */
  const rename = useCallback(
    async (id: string, name: string) => {
      const target = projects.find((p) => p.id === id);
      const next = name.trim();
      if (!target || !next || next === target.name) return false;
      const record = await updateProject(id, { name: next });
      setProjects((prev) =>
        prev.map((p) => (p.id === id ? { ...p, name: record.name, updatedAt: record.updatedAt } : p)),
      );
      return true;
    },
    [projects],
  );

  /** 复制项目：新项目插入列表顶部（与后端的创建时间排序一致），可按需切换到副本 */
  const duplicate = useCallback(
    async (id: string, options?: { name?: string; select?: boolean }) => {
      const record = await duplicateProject(id, options?.name);
      const project = toProject(record);
      setProjects((prev) => [project, ...prev]);
      if (options?.select) setActiveId(project.id);
      return project;
    },
    [],
  );

  /**
   * 删除项目：后端成功后再更新界面。删除的是当前项目时，选中列表中的第一个（没有则为空）。
   */
  const remove = useCallback(
    async (id: string) => {
      await deleteProject(id);
      const remaining = projects.filter((p) => p.id !== id);
      setProjects(remaining);
      if (activeId === id) setActiveId(remaining[0]?.id ?? null);
    },
    [projects, activeId],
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
    remove,
  };
}

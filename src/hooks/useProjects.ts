import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createProject,
  deleteProject,
  duplicateProject,
  listProjects,
  updateProject,
  type ProjectPatch,
  type ProjectRecord,
} from "../daemon/api";
import type { Device, Project, ProjectKind } from "../types";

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
    updatedAt: record.updatedAt,
    linkedDirs: record.linkedDirs,
  };
}

/** 下一个草稿名：在已有的「未命名项目 N」中取最大的 N 再加一 */
function nextDraftName(projects: Project[]): string {
  let max = 0;
  for (const p of projects) {
    const match = /^未命名项目 (\d+)$/.exec(p.name);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `未命名项目 ${max + 1}`;
}

/**
 * 项目状态（由工作区容器持有）：列表、选中项、新建、切换设备、草稿转已生成。
 * 数据以本地数据库为准：启动时读取，写操作先更新界面、再落库，失败时回调 `onError`。
 */
export function useProjects({ onError }: UseProjectsOptions = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeId, setActiveId] = useState<string | null>(readActiveId);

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

  const create = useCallback(async () => {
    const record = await createProject(nextDraftName(projects));
    const project = toProject(record);
    setProjects((prev) => [project, ...prev]);
    setActiveId(project.id);
  }, [projects]);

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
      const target = projects.find((p) => p.id === id);
      if (!target) return;
      const now = Date.now();

      if (!target.draft) {
        setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, updatedAt: now } : p)));
        persist(id, {});
        return;
      }

      const device: Device = result.kind === "mobile" ? "mobile" : "desktop";
      setProjects((prev) =>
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
    [projects, persist],
  );

  /**
   * 整组替换某个项目的工作目录。与 OpenDesign 一致：后端校验，失败时抛出错误（由调用方提示），
   * 成功后以后端返回的规范化路径更新界面。
   */
  const setLinkedDirs = useCallback(
    async (id: string, dirs: string[]) => {
      const record = await updateProject(id, { linkedDirs: dirs });
      setProjects((prev) =>
        prev.map((p) => (p.id === id ? { ...p, linkedDirs: record.linkedDirs, updatedAt: record.updatedAt } : p)),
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

  /** 复制项目：新项目插入列表顶部（与后端的创建时间排序一致），当前选中项不变 */
  const duplicate = useCallback(async (id: string) => {
    const record = await duplicateProject(id);
    const project = toProject(record);
    setProjects((prev) => [project, ...prev]);
    return project;
  }, []);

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
    create,
    setDevice,
    finishGeneration,
    setLinkedDirs,
    rename,
    duplicate,
    remove,
  };
}

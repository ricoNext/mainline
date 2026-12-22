import { useCallback, useEffect, useState } from "react";
import { agentCatalog } from "../daemon/api";
import { CHOICE_DEFAULT } from "../data";
import type { AgentCatalog, AgentChannel, AgentSelection } from "../types";

export type CatalogStatus = "loading" | "ready" | "error";

type CatalogEntry = AgentCatalog | "error";

/**
 * 读取某个渠道的模型 / 推理强度目录。
 * 每个渠道只读取一次（CLI 的 --help 约 1 秒），之后从缓存返回；读取失败时状态为 error，界面只保留「默认」。
 */
export function useAgentCatalog(
  agent: AgentChannel,
  enabled = true,
): {
  catalog: AgentCatalog | null;
  status: CatalogStatus;
  /** 丢弃缓存并重新读取该渠道目录（设置页的「重新读取」） */
  reload: () => void;
} {
  const [entries, setEntries] = useState<Partial<Record<AgentChannel, CatalogEntry>>>({});
  const entry = entries[agent];

  useEffect(() => {
    if (!enabled || entry) return;
    let cancelled = false;
    agentCatalog(agent)
      .then((next) => {
        if (!cancelled) setEntries((prev) => ({ ...prev, [agent]: next }));
      })
      .catch((err) => {
        console.warn("[catalog] 读取渠道目录失败：", agent, err);
        if (!cancelled) setEntries((prev) => ({ ...prev, [agent]: "error" }));
      });
    return () => {
      cancelled = true;
    };
  }, [agent, entry, enabled]);

  const reload = useCallback(() => {
    setEntries((prev) => {
      if (!(agent in prev)) return prev;
      const next = { ...prev };
      delete next[agent];
      return next;
    });
  }, [agent]);

  if (!entry) return { catalog: null, status: "loading", reload };
  if (entry === "error") return { catalog: null, status: "error", reload };
  return { catalog: entry, status: "ready", reload };
}

/**
 * 把保存的选择对齐到当前目录：不在目录内的值（例如 CLI 升级后移除的模型）回退为「默认」，
 * 避免把已失效的值发送给 daemon 而失败。目录未加载时原样返回。
 */
export function resolveSelection(catalog: AgentCatalog | null, selection: AgentSelection): AgentSelection {
  if (!catalog) return selection;
  const model = catalog.models.some((o) => o.id === selection.model) ? selection.model : CHOICE_DEFAULT;
  const effort = catalog.efforts.some((o) => o.id === selection.effort) ? selection.effort : CHOICE_DEFAULT;
  return { model, effort };
}

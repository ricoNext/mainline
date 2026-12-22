import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  prototypeVersion,
  prototypeVersions,
  restorePrototypeVersion,
  type ProjectFileVersion,
  type ProjectFileVersionSource,
} from "../../../daemon/api";
import { Icon } from "../../../icons";
import { buildVersionPreviewDocument, prototypeBaseHref } from "./prototypeBridge";

interface VersionHistoryPanelProps {
  projectId: string;
  /** 当前查看的 HTML 文件（相对工作目录） */
  file: string;
  /** 当前文件的绝对路径：历史版本预览据此拼 `<base href>`，让相对资源仍能加载 */
  artifactPath: string;
  /** 外部刷新键（产物版本号）：每轮生成或回退后变化，重新拉取版本列表 */
  reloadKey: string | number;
  onClose: () => void;
  /** 回退成功：父级刷新画布并给出提示 */
  onRestored: (version: ProjectFileVersion) => void;
}

function formatVersionDateTime(value: number | undefined): string {
  const date = new Date(Number(value) || Date.now());
  try {
    return date.toLocaleString("zh-CN", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return date.toLocaleString();
  }
}

function versionSourceLabel(source: ProjectFileVersionSource): string {
  if (source === "sync") return "云端同步";
  if (source === "manual") return "手动编辑";
  if (source === "restore") return "回退生成";
  return "AI 编辑";
}

function versionSourceClassName(source: ProjectFileVersionSource): string {
  if (source === "sync") return "sync";
  if (source === "manual") return "manual";
  if (source === "restore") return "restore";
  return "ai";
}

/** 自动生成的版本标题（「版本 N」「版本 N · 回退自 vM」）不抢占卡片标题位 */
function isAutoVersionLabel(label: string | undefined): boolean {
  return /^版本\s*\d+(?:\s*·\s*回退自\s*v\d+)?$/u.test(label?.trim() ?? "");
}

/**
 * 历史版本浮动面板（对齐 OpenDesign 的 artifact-version-panel）：
 * - 固定在窗口右上角、点击外部关闭；上方是选中版本的 16:9 沙箱预览；
 * - 中间是按新到旧排列的时间线卡片（当前版本、来源徽标、时间、回退来源）；
 * - 底部「回退到此版本」带面板内二次确认。
 */
export function VersionHistoryPanel({
  projectId,
  file,
  artifactPath,
  reloadKey,
  onClose,
  onRestored,
}: VersionHistoryPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const [versions, setVersions] = useState<ProjectFileVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [contentVersionId, setContentVersionId] = useState<string | null>(null);
  const [loadingContent, setLoadingContent] = useState(false);
  const [loadedSrcDoc, setLoadedSrcDoc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  // 历史版本内容按版本 ID 缓存：反复切换零请求；悬停预取让点击直接命中
  const contentCacheRef = useRef<Map<string, string>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const versionById = useMemo(() => {
    const map = new Map<string, ProjectFileVersion>();
    for (const version of versions) map.set(version.id, version);
    return map;
  }, [versions]);

  const selectedVersion =
    (selectedId ? versionById.get(selectedId) : undefined) ??
    versions.find((version) => version.current) ??
    versions[0] ??
    null;

  const versionCountLabel =
    versions.length === 1 ? "1 个版本" : `${versions.length} 个版本`;
  const showSearch = versions.length > 3;
  const normalizedSearch = search.trim().toLowerCase();
  const visibleVersions = useMemo(() => {
    if (!showSearch || !normalizedSearch) return versions;
    return versions.filter((version) => {
      const restoredFrom = version.restoreFromVersionId
        ? versionById.get(version.restoreFromVersionId)
        : null;
      const haystack = [
        `v${version.version}`,
        `版本 ${version.version}`,
        version.prompt ?? "",
        version.label ?? "",
        versionSourceLabel(version.source),
        formatVersionDateTime(version.createdAt),
        restoredFrom ? `v${restoredFrom.version}` : "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedSearch);
    });
  }, [showSearch, normalizedSearch, versions, versionById]);

  const baseHref = useMemo(() => prototypeBaseHref(artifactPath), [artifactPath]);
  const srcDoc = useMemo(
    () =>
      content === null
        ? null
        : buildVersionPreviewDocument(content, {
            baseHref,
            version: contentVersionId ?? "unknown",
          }),
    [content, contentVersionId, baseHref],
  );
  /** 拉取单个版本的内容并写入缓存；并发调用复用同一个请求 */
  const primeVersionContent = useCallback(
    (versionId: string): Promise<void> => {
      if (contentCacheRef.current.has(versionId)) return Promise.resolve();
      const pending = inFlightRef.current.get(versionId);
      if (pending) return pending;
      const request = prototypeVersion(projectId, file, versionId)
        .then((result) => {
          if (result) contentCacheRef.current.set(versionId, result.content);
        })
        .catch(() => {})
        .finally(() => {
          inFlightRef.current.delete(versionId);
        });
      inFlightRef.current.set(versionId, request);
      return request;
    },
    [projectId, file],
  );

  // 拉取版本列表；reloadKey 变化（新一轮产物写入 / 回退）时重新拉取
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    prototypeVersions(projectId, file)
      .then((list) => {
        if (!alive) return;
        const sorted = [...list].sort((a, b) => b.version - a.version);
        setVersions(sorted);
        setLoading(false);
        setSelectedId((previous) => {
          if (previous && sorted.some((version) => version.id === previous)) return previous;
          return (
            sorted.find((version) => version.current)?.id ??
            sorted[0]?.id ??
            null
          );
        });
      })
      .catch((err) => {
        if (!alive) return;
        console.error("[versions] 读取历史版本失败：", err);
        setVersions([]);
        setLoading(false);
        setError("无法加载历史版本，请稍后重试");
      });
    return () => {
      alive = false;
    };
  }, [projectId, file, reloadKey]);

  // 选中版本变化：命中缓存直接切换；未命中保留上一帧画面，叠加载入遮罩
  useEffect(() => {
    if (!selectedId) {
      setContent(null);
      setContentVersionId(null);
      setLoadingContent(false);
      return;
    }
    const cached = contentCacheRef.current.get(selectedId);
    if (cached !== undefined) {
      setContent(cached);
      setContentVersionId(selectedId);
      setLoadingContent(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoadingContent(true);
    setError(null);
    void primeVersionContent(selectedId).then(() => {
      if (cancelled) return;
      const next = contentCacheRef.current.get(selectedId);
      if (next === undefined) {
        setContent(null);
        setContentVersionId(null);
        setError("无法加载此版本预览");
      } else {
        setContent(next);
        setContentVersionId(selectedId);
      }
      setLoadingContent(false);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, primeVersionContent]);

  // 切换选中版本时复位二次确认
  useEffect(() => {
    setConfirmRestore(false);
  }, [selectedId]);

  // 点击外部关闭面板；二次确认打开时，点击外部只关确认层
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (confirmRestore) {
        if (target.closest(".version-restore-confirm, .version-restore-btn")) return;
        setConfirmRestore(false);
        return;
      }
      if (target.closest(".version-history-panel, [data-version-entry]")) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [confirmRestore, onClose]);

  // Esc：先收起确认层，再关闭面板
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (confirmRestore) {
        setConfirmRestore(false);
      } else {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [confirmRestore, onClose]);

  const selectedContentMatches = Boolean(
    selectedId && contentVersionId === selectedId && content !== null,
  );
  const restoreDisabled =
    !selectedVersion ||
    selectedVersion.current ||
    restoring ||
    loadingContent ||
    !selectedContentMatches;

  const handleRestore = async () => {
    if (restoreDisabled || !selectedVersion) return;
    setRestoring(true);
    setError(null);
    try {
      const result = await restorePrototypeVersion(projectId, file, selectedVersion.id);
      onRestored(result.version);
    } catch (err) {
      console.error("[versions] 回退版本失败：", err);
      setError("回退失败，请重试");
      setRestoring(false);
    }
  };

  return createPortal(
    <aside
      ref={panelRef}
      className="version-history-panel"
      role="dialog"
      aria-label="历史版本"
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <strong
            className="block truncate text-[16px] font-bold leading-tight text-fg"
            title={selectedVersion?.fileName ?? file}
          >
            {selectedVersion?.fileName ?? file}
          </strong>
          <p className="mt-1 text-sm text-muted">历史版本 · {versionCountLabel}</p>
        </div>
        <button
          type="button"
          aria-label="关闭"
          title="关闭"
          onClick={onClose}
          className="inline-flex size-7 flex-none items-center justify-center rounded-lg border border-border bg-white text-muted transition-colors duration-150 ease-out hover:bg-surface-warm hover:text-fg"
        >
          <Icon name="x" size={15} />
        </button>
      </header>

      <div className="version-preview">
        {srcDoc !== null ? (
          <iframe
            title={
              selectedVersion
                ? `${selectedVersion.fileName} v${selectedVersion.version}`
                : "历史版本预览"
            }
            sandbox="allow-scripts allow-forms"
            srcDoc={srcDoc}
            onLoad={() => setLoadedSrcDoc(srcDoc)}
          />
        ) : null}
        {selectedVersion ? (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-[1] flex items-center gap-2">
            <span className="w-max rounded-full bg-accent-soft px-2 py-[3px] text-sm font-bold text-accent">
              {`v${selectedVersion.version}`}
            </span>
            <strong className="text-[16px] font-bold text-fg">
              {formatVersionDateTime(selectedVersion.createdAt)}
            </strong>
          </div>
        ) : null}
        {loading || loadingContent || (srcDoc !== null && loadedSrcDoc !== srcDoc) ? (
          <div
            className="absolute inset-0 z-[2] flex items-center justify-center bg-white/70"
            role="status"
            aria-label="正在加载版本预览"
          >
            <span className="size-5 animate-spin rounded-full border-2 border-border-strong border-t-fg2" />
          </div>
        ) : null}
      </div>

      {error ? (
        <p
          role="alert"
          className="m-0 rounded-lg border border-accent-border bg-accent-soft-2 px-2.5 py-2 text-md leading-[1.45] text-fg"
        >
          {error}
        </p>
      ) : null}

      {showSearch ? (
        <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-surface-warm px-2.5 text-muted focus-within:border-accent-border focus-within:bg-white">
          <Icon name="search" size={14} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索版本…"
            aria-label="搜索版本"
            className="min-w-0 flex-1 border-0 bg-transparent text-md text-fg outline-none placeholder:text-meta"
          />
          {search ? (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setSearch("")}
              className="inline-flex size-5 flex-none items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted hover:text-fg"
            >
              <Icon name="x" size={13} />
            </button>
          ) : null}
        </div>
      ) : null}

      <div
        className="flex min-h-0 flex-col gap-2 overflow-auto pr-1"
        role="listbox"
        aria-label="历史版本列表"
      >
        {loading ? (
          <div role="status" aria-label="正在加载版本">
            {[0, 1, 2, 3].map((row) => (
              <div
                key={row}
                className="mb-2 flex animate-pulse items-start gap-2.5 rounded-lg p-2.5"
              >
                <span className="size-[34px] flex-none rounded-full bg-surface-warm" />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span className="h-3.5 w-2/3 rounded bg-surface-warm" />
                  <span className="h-3 w-1/2 rounded bg-surface-warm" />
                </div>
              </div>
            ))}
          </div>
        ) : versions.length === 0 ? (
          <div className="px-2 py-6 text-center text-md text-muted">
            暂无历史版本。
          </div>
        ) : visibleVersions.length === 0 ? (
          <div className="px-2 py-6 text-center text-md text-muted">
            没有匹配「{search.trim()}」的版本
          </div>
        ) : (
          visibleVersions.map((version) => {
            const selected = version.id === selectedVersion?.id;
            const restoredFrom = version.restoreFromVersionId
              ? versionById.get(version.restoreFromVersionId)
              : null;
            const prompt = version.prompt?.trim() ?? "";
            const autoLabel = isAutoVersionLabel(version.label);
            const versionTitle = prompt || (autoLabel ? "" : version.label?.trim() ?? "");
            const prefetch = () => {
              void primeVersionContent(version.id);
            };
            return (
              <button
                key={version.id}
                type="button"
                role="option"
                aria-selected={selected}
                className={`version-card${selected ? " is-selected" : ""}${version.current ? " is-current" : ""}`}
                onClick={() => setSelectedId(version.id)}
                onMouseEnter={prefetch}
                onFocus={prefetch}
              >
                <span className="version-card__mark">{`v${version.version}`}</span>
                <span className="flex min-w-0 flex-col gap-1">
                  {versionTitle || version.current ? (
                    <span className="flex flex-wrap items-start gap-1.5 text-md font-bold leading-[1.4] text-fg">
                      {versionTitle ? (
                        <span className="version-card__title min-w-0">{versionTitle}</span>
                      ) : null}
                      {version.current ? (
                        <em className="flex-none rounded-full bg-success-bg px-1.5 py-0.5 text-sm font-bold not-italic text-success">
                          当前
                        </em>
                      ) : null}
                    </span>
                  ) : null}
                  <span className="flex flex-wrap items-center gap-1.5 text-sm leading-[1.4] text-muted">
                    <span
                      className={`version-source-badge ${versionSourceClassName(version.source)}`}
                    >
                      {versionSourceLabel(version.source)}
                    </span>
                    <span>{formatVersionDateTime(version.createdAt)}</span>
                  </span>
                  {restoredFrom ? (
                    <span className="text-sm leading-[1.4] text-muted">
                      {`从 v${restoredFrom.version} 回退`}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })
        )}
      </div>

      <footer className="grid grid-cols-[minmax(0,1fr)] pt-0.5">
        <button
          type="button"
          className={`version-restore-btn inline-flex h-[34px] items-center justify-center gap-1.5 rounded-full border border-fg bg-fg px-3 text-md font-semibold text-white transition-colors duration-150 ease-out hover:bg-fg2 disabled:cursor-not-allowed disabled:opacity-45 ${
            confirmRestore ? "is-active" : ""
          }`}
          disabled={restoreDisabled}
          aria-haspopup="dialog"
          aria-expanded={confirmRestore}
          onClick={() => {
            if (!selectedVersion) return;
            setConfirmRestore((value) => !value);
          }}
        >
          <Icon name="undo" size={15} />
          {restoring ? "正在回退…" : "回退到此版本"}
        </button>
      </footer>

      {selectedVersion && confirmRestore ? (
        <div
          className="version-restore-confirm absolute inset-x-3.5 bottom-[62px] z-[3] rounded-xl border border-border bg-white p-3 shadow-deep"
          role="dialog"
          aria-label="确认回退版本"
        >
          <h3 className="m-0 text-base font-bold text-fg">
            {`回退到 v${selectedVersion.version}？`}
          </h3>
          <p className="mb-0 mt-1.5 text-md leading-[1.5] text-muted">
            当前页面会替换为该版本的内容，并生成一个新版本，可随时再回退。
          </p>
          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              className="inline-flex h-8 items-center justify-center rounded-lg border border-border bg-white px-3 text-md font-medium text-fg2 transition-colors duration-150 ease-out hover:bg-surface-warm"
              onClick={() => setConfirmRestore(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="inline-flex h-8 items-center justify-center rounded-lg border border-fg bg-fg px-3 text-md font-semibold text-white transition-colors duration-150 ease-out hover:bg-fg2 disabled:cursor-not-allowed disabled:opacity-45"
              disabled={restoreDisabled}
              onClick={() => {
                setConfirmRestore(false);
                void handleRestore();
              }}
            >
              {restoring ? "正在回退…" : "确认回退"}
            </button>
          </div>
        </div>
      ) : null}
    </aside>,
    document.body,
  );
}

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  importAttachmentBytes,
  prototypeFileWrite,
  prototypeSource,
  type ProjectFileVersion,
} from "../../../daemon/api";
import { Icon } from "../../../icons";
import {
  MANUAL_EDIT_STYLE_PROPS,
  type ManualEditBridgeMessage,
  type ManualEditHistoryEntry,
  type ManualEditPatch,
  type ManualEditStyles,
  type ManualEditTarget,
} from "./edit-mode/types";
import {
  applyManualEditPatch,
  isManualEditFullHtmlDocument,
  readManualEditAttributes,
  readManualEditFields,
  readManualEditOuterHtml,
  readManualEditStyles,
} from "./edit-mode/source-patches";
import {
  ManualEditPanel,
  emptyManualEditDraft,
  type ManualEditDraft,
} from "./ManualEditPanel";
import { buildEditPreviewDocument, prototypeBaseHref } from "./prototypeBridge";

interface ManualEditPreviewProps {
  projectId: string;
  relativePath: string;
  /** 文件绝对路径（用于拼 base href） */
  path: string;
  mobile: boolean;
  /** 预览缩放比例（1 为 100%） */
  scale: number;
  /** 递增即请求安全退出编辑（先提交未保存的文本 / 样式） */
  exitRequest: number;
  onExit: () => void;
  onSaved?: (version: ProjectFileVersion | null) => void;
  onScreenshot?: () => void;
}

interface PendingStyleSave {
  id: string;
  styles: Partial<ManualEditStyles>;
  label: string;
}

interface ManualEditSelectionSnapshot {
  id: string;
  draft: ManualEditDraft;
}

const PREVIEW_STYLE_VERSION_START = 1;

function mergeInspectorStyles(
  sourceStyles: ManualEditStyles,
  previewStyles: ManualEditStyles,
): ManualEditStyles {
  return MANUAL_EDIT_STYLE_PROPS.reduce<ManualEditStyles>((acc, key) => {
    const sourceValue = sourceStyles[key]?.trim();
    const previewValue = previewStyles[key]?.trim();
    const value = sourceValue || previewValue || "";
    acc[key] = normalizeInspectorStyleValue(key, value);
    return acc;
  }, {} as ManualEditStyles);
}

function normalizeInspectorStyleValue(key: keyof ManualEditStyles, value: string): string {
  if (!value) return "";
  if (key === "color" || key === "backgroundColor" || key === "borderColor") {
    return normalizeInspectorColor(value);
  }
  return value;
}

function normalizeInspectorColor(value: string): string {
  const trimmed = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const rgba = trimmed.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
  );
  if (!rgba) return trimmed;
  if (rgba[4] !== undefined && Number(rgba[4]) === 0) return "";
  const toHex = (raw: string) =>
    Math.max(0, Math.min(255, Math.round(Number(raw))))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rgba[1]!)}${toHex(rgba[2]!)}${toHex(rgba[3]!)}`;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/** 从 HTML 文件路径到工作目录内资源路径的相对地址 */
function relativeAssetUrl(filePath: string, assetPath: string): string {
  const fromParts = filePath.split("/").filter(Boolean);
  fromParts.pop();
  const targetParts = assetPath.split("/").filter(Boolean);
  let common = 0;
  while (
    common < fromParts.length &&
    common < targetParts.length &&
    fromParts[common] === targetParts[common]
  ) {
    common += 1;
  }
  const up = fromParts.slice(common).map(() => "..");
  const down = targetParts.slice(common).map((part) => encodeURIComponent(part));
  return [...up, ...down].join("/") || assetPath;
}

function asciiImageName(file: File): string {
  const match = /\.([a-zA-Z0-9]+)$/.exec(file.name);
  const ext = (match?.[1] ?? "png").toLowerCase();
  return `edit-image-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
}

export function ManualEditPreview({
  projectId,
  relativePath,
  path,
  mobile,
  scale,
  exitRequest,
  onExit,
  onSaved,
  onScreenshot,
}: ManualEditPreviewProps) {
  const baseHref = prototypeBaseHref(path);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const sourceRef = useRef<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [docHtml, setDocHtml] = useState<string | null>(null);
  const [docNonce, setDocNonce] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [targets, setTargets] = useState<ManualEditTarget[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<ManualEditTarget | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const selectedTargetRef = useRef<ManualEditTarget | null>(null);
  const selectionDraftRef = useRef<ManualEditSelectionSnapshot | null>(null);
  const [draft, setDraft] = useState<ManualEditDraft>(() => emptyManualEditDraft());
  const [draftDirty, setDraftDirty] = useState(false);
  const [pageStylesOpen, setPageStylesOpen] = useState(false);
  const [hoverTarget, setHoverTarget] = useState<ManualEditTarget | null>(null);
  const [panelPosition, setPanelPosition] = useState<{ left: number; top: number } | null>(null);
  const [panelLocked, setPanelLocked] = useState(false);
  const panelLockedRef = useRef(false);
  const [history, setHistory] = useState<ManualEditHistoryEntry[]>([]);
  const [undone, setUndone] = useState<ManualEditHistoryEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [viewportTick, setViewportTick] = useState(0);

  const pendingStyleRef = useRef<PendingStyleSave | null>(null);
  const savingRef = useRef(false);
  const previewVersionRef = useRef(PREVIEW_STYLE_VERSION_START);
  const textSessionIdRef = useRef<string | null>(null);
  const textFinishWaiterRef = useRef<(() => void) | null>(null);
  const textCommitMapRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const textCommitSeqRef = useRef(0);
  const textInFlightRef = useRef<Promise<boolean> | null>(null);
  const textFailedIdsRef = useRef<Set<string>>(new Set());
  const historyRef = useRef<ManualEditHistoryEntry[]>([]);
  const undoneRef = useRef<ManualEditHistoryEntry[]>([]);
  const pendingReselectIdRef = useRef<string | null>(null);
  const refreshSelectedDraftRef = useRef(false);
  const hoverClearTimerRef = useRef<number | null>(null);
  const exitingRef = useRef(false);
  const mountedRef = useRef(true);

  selectedTargetRef.current = selectedTarget;
  panelLockedRef.current = panelLocked;
  historyRef.current = history;
  undoneRef.current = undone;

  const postToIframe = useCallback((message: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(message, "*");
  }, []);

  const postSelectedToIframe = useCallback(
    (id: string | null) => {
      postToIframe({ type: "od-edit-selected-target", id });
    },
    [postToIframe],
  );

  const previewStyleToIframe = useCallback(
    (id: string, styles: Partial<ManualEditStyles>) => {
      previewVersionRef.current += 1;
      postToIframe({
        type: "od-edit-preview-style",
        id,
        styles,
        version: previewVersionRef.current,
      });
    },
    [postToIframe],
  );

  const rebuildDocument = useCallback(
    (nextSource: string, keepSelectedId: string | null) => {
      sourceRef.current = nextSource;
      setSource(nextSource);
      pendingReselectIdRef.current = keepSelectedId;
      setDocHtml(
        buildEditPreviewDocument(nextSource, {
          baseHref,
          version: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        }),
      );
      setDocNonce((value) => value + 1);
      setLoaded(false);
    },
    [baseHref],
  );

  // 首次加载源码并构建带编辑桥的预览文档
  useEffect(() => {
    let alive = true;
    setLoadError(null);
    setSource(null);
    setDocHtml(null);
    setLoaded(false);
    setTargets([]);
    setSelectedTarget(null);
    selectedIdRef.current = null;
    selectedTargetRef.current = null;
    selectionDraftRef.current = null;
    setDraft(emptyManualEditDraft());
    setDraftDirty(false);
    setPageStylesOpen(false);
    setHoverTarget(null);
    setPanelPosition(null);
    setPanelLocked(false);
    setHistory([]);
    setUndone([]);
    setError(null);
    pendingStyleRef.current = null;
    textSessionIdRef.current = null;
    textCommitMapRef.current.clear();
    textCommitSeqRef.current = 0;
    textInFlightRef.current = null;
    textFailedIdsRef.current.clear();
    panelLockedRef.current = false;
    pendingReselectIdRef.current = null;
    refreshSelectedDraftRef.current = false;
    prototypeSource(projectId, relativePath)
      .then((nextSource) => {
        if (!alive) return;
        if (nextSource == null) {
          setLoadError("未找到可编辑的 HTML 文件");
          return;
        }
        sourceRef.current = nextSource;
        setSource(nextSource);
        setDocHtml(
          buildEditPreviewDocument(nextSource, {
            baseHref,
            version: `${Date.now()}`,
          }),
        );
        setDocNonce((value) => value + 1);
      })
      .catch((err) => {
        console.error("[manual-edit] 读取源码失败：", err);
        if (alive) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [projectId, relativePath, baseHref]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (hoverClearTimerRef.current) window.clearTimeout(hoverClearTimerRef.current);
    };
  }, []);

  // 预览缩放 / 滚动变化时更新悬浮面板与 hover 按钮的屏幕坐标
  useEffect(() => {
    const bump = () => setViewportTick((value) => value + 1);
    window.addEventListener("resize", bump);
    window.addEventListener("scroll", bump, true);
    return () => {
      window.removeEventListener("resize", bump);
      window.removeEventListener("scroll", bump, true);
    };
  }, []);

  const applyManualEdit = useCallback(
    async (
      patch: ManualEditPatch,
      label: string,
      options: { keepLiveDocument?: boolean; deferReload?: boolean } = {},
    ): Promise<boolean> => {
      if (savingRef.current) return false;
      const baseSource = sourceRef.current;
      if (baseSource == null) return false;
      const result = applyManualEditPatch(baseSource, patch);
      if (!result.ok) {
        setError(result.error ?? "无法应用修改。");
        return false;
      }

      const handleExternalConflict = async (message: string): Promise<false> => {
        try {
          const persisted = await prototypeSource(projectId, relativePath);
          if (persisted != null) {
            rebuildDocument(persisted, null);
            setSelectedTarget(null);
            selectedIdRef.current = null;
            selectionDraftRef.current = null;
            setDraft(emptyManualEditDraft(persisted));
            setDraftDirty(false);
            setHistory([]);
            setUndone([]);
            pendingStyleRef.current = null;
            textCommitMapRef.current.clear();
            textFailedIdsRef.current.clear();
            textInFlightRef.current = null;
            textSessionIdRef.current = null;
          }
        } catch {
          // 读取失败时保留旧源码，只展示错误
        }
        setError(message);
        return false;
      };

      savingRef.current = true;
      setSaving(true);
      setError(null);
      try {
        // 写盘前确认没有外部修改（Rust 侧还会做一次原子校验）
        const persisted = await prototypeSource(projectId, relativePath);
        if (persisted == null || persisted !== baseSource) {
          return handleExternalConflict(
            "文件已被其他操作修改，已重新加载，请重新执行本次编辑。",
          );
        }
        const savedVersion = await prototypeFileWrite(
          projectId,
          relativePath,
          result.source,
          label,
          baseSource,
        );
        sourceRef.current = result.source;
        setSource(result.source);
        const entry: ManualEditHistoryEntry = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          label,
          patch,
          beforeSource: baseSource,
          afterSource: result.source,
          createdAt: Date.now(),
        };
        setHistory((current) => [entry, ...current]);
        setUndone([]);
        setDraft((current) => ({ ...current, fullSource: result.source }));

        if (patch.kind === "set-text") {
          postToIframe({ type: "od-edit-preview-text", id: patch.id, value: patch.value });
          setSelectedTarget((current) =>
            current?.id === patch.id
              ? { ...current, text: patch.value, fields: { ...current.fields, text: patch.value } }
              : current,
          );
          if (selectedIdRef.current === patch.id) {
            setDraft((current) => ({
              ...current,
              text: patch.value,
              fullSource: result.source,
            }));
          }
        } else if (patch.kind === "set-link") {
          setSelectedTarget((current) =>
            current?.id === patch.id
              ? {
                  ...current,
                  text: patch.text,
                  fields: { ...current.fields, text: patch.text, href: patch.href },
                }
              : current,
          );
          if (selectedIdRef.current === patch.id) {
            setDraft((current) => ({
              ...current,
              text: patch.text,
              href: patch.href,
              fullSource: result.source,
            }));
          }
        } else if (patch.kind === "set-image") {
          setSelectedTarget((current) =>
            current?.id === patch.id
              ? { ...current, fields: { ...current.fields, src: patch.src, alt: patch.alt } }
              : current,
          );
          if (selectedIdRef.current === patch.id) {
            setDraft((current) => ({
              ...current,
              src: patch.src,
              alt: patch.alt,
              fullSource: result.source,
            }));
          }
        } else if (patch.kind === "remove-element") {
          if (pendingStyleRef.current?.id === patch.id) pendingStyleRef.current = null;
          pendingReselectIdRef.current = null;
          refreshSelectedDraftRef.current = false;
          selectedIdRef.current = null;
          selectedTargetRef.current = null;
          selectionDraftRef.current = null;
          setSelectedTarget(null);
          setTargets((current) => current.filter((target) => target.id !== patch.id));
          setDraft(emptyManualEditDraft(result.source));
          setDraftDirty(false);
          setPanelPosition(null);
          postSelectedToIframe(null);
        } else if (patch.kind === "set-outer-html") {
          const nextOuter = readManualEditOuterHtml(result.source, patch.id);
          setSelectedTarget((current) =>
            current?.id === patch.id ? { ...current, outerHtml: nextOuter } : current,
          );
          if (selectedIdRef.current === patch.id) {
            setDraft((current) => ({
              ...current,
              outerHtml: nextOuter || current.outerHtml,
              fullSource: result.source,
            }));
          }
        }

        const liveDocument =
          options.deferReload !== true && (
            options.keepLiveDocument === true ||
            patch.kind === "set-style" ||
            patch.kind === "set-text"
          );
        if (!liveDocument) {
          const keepId =
            patch.kind === "set-full-source" || patch.kind === "set-token"
              ? selectedIdRef.current
              : patch.kind === "remove-element"
                ? null
                : selectedIdRef.current;
          refreshSelectedDraftRef.current = keepId != null;
          rebuildDocument(result.source, keepId);
        }
        setError(null);
        onSaved?.(savedVersion ?? null);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("文件已被其他操作修改")) {
          return handleExternalConflict(
            "文件已被其他操作修改，已重新加载，请重新执行本次编辑。",
          );
        }
        setError(`保存失败：${message}`);
        return false;
      } finally {
        savingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    },
    [
      onSaved,
      postSelectedToIframe,
      postToIframe,
      projectId,
      rebuildDocument,
      relativePath,
    ],
  );

  const inspectorStyles = useCallback((target: ManualEditTarget, base: string) => {
    const inlineStyles = readManualEditStyles(base, target.id);
    return mergeInspectorStyles(inlineStyles, target.styles);
  }, []);

  const draftForTarget = useCallback(
    (target: ManualEditTarget, base: string): ManualEditDraft => {
      const fields = readManualEditFields(base, target.id);
      return {
        text: fields.text ?? target.fields.text ?? target.text,
        href: fields.href ?? target.fields.href ?? "",
        src: fields.src ?? target.fields.src ?? "",
        alt: fields.alt ?? target.fields.alt ?? "",
        styles: inspectorStyles(target, base),
        attributesText: JSON.stringify(readManualEditAttributes(base, target.id), null, 2),
        outerHtml: readManualEditOuterHtml(base, target.id) || target.outerHtml,
        fullSource: base,
      };
    },
    [inspectorStyles],
  );

  const cancelPendingStyleDraft = useCallback(() => {
    const pending = pendingStyleRef.current;
    if (!pending) return;
    pendingStyleRef.current = null;
    const base = sourceRef.current ?? "";
    const sourceStyles = readManualEditStyles(base, pending.id);
    const resetStyles: Partial<ManualEditStyles> = {};
    for (const key of MANUAL_EDIT_STYLE_PROPS) resetStyles[key] = sourceStyles[key] ?? "";
    previewStyleToIframe(pending.id, resetStyles);
  }, [previewStyleToIframe]);

  const cancelPendingStyleKeys = useCallback(
    (id: string, keys: Array<keyof ManualEditStyles>) => {
      const pending = pendingStyleRef.current;
      if (!pending || pending.id !== id) return;
      const nextStyles = { ...pending.styles };
      for (const key of keys) delete nextStyles[key];
      pendingStyleRef.current =
        Object.keys(nextStyles).length > 0 ? { ...pending, styles: nextStyles } : null;
      // 无效输入不进入待保存快照，同时把实时预览还原为已保存的源码值
      const base = sourceRef.current ?? "";
      const sourceStyles = readManualEditStyles(base, id);
      const resetStyles: Partial<ManualEditStyles> = {};
      for (const key of keys) resetStyles[key] = sourceStyles[key] ?? "";
      if (Object.keys(resetStyles).length > 0) previewStyleToIframe(id, resetStyles);
    },
    [previewStyleToIframe],
  );

  const handleStyleChange = useCallback(
    (id: string, styles: Partial<ManualEditStyles>, label: string) => {
      const current = pendingStyleRef.current;
      const merged = current?.id === id ? { ...current.styles, ...styles } : { ...styles };
      pendingStyleRef.current = { id, styles: merged, label };
      setError(null);
      previewStyleToIframe(id, styles);
    },
    [previewStyleToIframe],
  );

  const flushPendingStyleSave = useCallback(async (): Promise<boolean> => {
    const pending = pendingStyleRef.current;
    if (!pending) return true;
    if (savingRef.current) return false;
    const ok = await applyManualEdit(
      { id: pending.id, kind: "set-style", styles: pending.styles },
      pending.label,
      { keepLiveDocument: true },
    );
    if (ok && pendingStyleRef.current === pending) pendingStyleRef.current = null;
    return ok;
  }, [applyManualEdit]);

  const selectTarget = useCallback(
    (target: ManualEditTarget) => {
      if (!target?.id) return;
      setPageStylesOpen(false);
      setHoverTarget(null);
      if (pendingStyleRef.current && pendingStyleRef.current.id !== target.id) {
        cancelPendingStyleDraft();
      }
      const base = sourceRef.current ?? "";
      const nextDraft = draftForTarget(target, base);
      selectedIdRef.current = target.id;
      selectedTargetRef.current = target;
      selectionDraftRef.current = { id: target.id, draft: nextDraft };
      setSelectedTarget(target);
      setDraft(nextDraft);
      setDraftDirty(false);
      setError(null);
      if (!panelLockedRef.current) setPanelPosition(null);
      postSelectedToIframe(target.id);
    },
    [cancelPendingStyleDraft, draftForTarget, postSelectedToIframe],
  );

  const settlePendingText = useCallback(async (commitActive = true): Promise<boolean> => {
    const sessionId = textSessionIdRef.current;
    if (sessionId) {
      const ended = new Promise<void>((resolve) => {
        textFinishWaiterRef.current = resolve;
        window.setTimeout(resolve, 1200);
      });
      postToIframe({ type: "od-edit-text-finish", commit: commitActive });
      await ended;
      const commit = textCommitMapRef.current.get(sessionId);
      if (commit) {
        const ok = await commit.catch(() => false);
        if (!ok) return false;
      }
    }
    for (const promise of Array.from(textCommitMapRef.current.values())) {
      await promise.catch(() => false);
    }
    return textFailedIdsRef.current.size === 0;
  }, [postToIframe]);

  const clearSelection = useCallback(async () => {
    if (!(await settlePendingText(true))) return;
    cancelPendingStyleDraft();
    pendingReselectIdRef.current = null;
    refreshSelectedDraftRef.current = false;
    selectedIdRef.current = null;
    selectedTargetRef.current = null;
    selectionDraftRef.current = null;
    setSelectedTarget(null);
    setPanelPosition(null);
    setDraft(emptyManualEditDraft(sourceRef.current ?? ""));
    setDraftDirty(false);
    setError(null);
    postSelectedToIframe(null);
  }, [cancelPendingStyleDraft, postSelectedToIframe, settlePendingText]);

  const dismissPanel = useCallback(async () => {
    if (!(await settlePendingText(true))) return;
    if (!(await flushPendingStyleSave())) return;
    cancelPendingStyleDraft();
    if (selectedIdRef.current) {
      pendingReselectIdRef.current = null;
      refreshSelectedDraftRef.current = false;
      selectedIdRef.current = null;
      selectedTargetRef.current = null;
      selectionDraftRef.current = null;
      setSelectedTarget(null);
      setPanelPosition(null);
      setDraft(emptyManualEditDraft(sourceRef.current ?? ""));
      setDraftDirty(false);
      setError(null);
      postSelectedToIframe(null);
    } else {
      setPageStylesOpen(false);
    }
  }, [flushPendingStyleSave, cancelPendingStyleDraft, postSelectedToIframe, settlePendingText]);

  const cancelPanel = useCallback(async () => {
    if (textSessionIdRef.current) {
      await settlePendingText(false);
    }
    if (selectedIdRef.current) {
      cancelPendingStyleDraft();
      pendingReselectIdRef.current = null;
      refreshSelectedDraftRef.current = false;
      selectedIdRef.current = null;
      selectedTargetRef.current = null;
      selectionDraftRef.current = null;
      setSelectedTarget(null);
      setPanelPosition(null);
      setDraft(emptyManualEditDraft(sourceRef.current ?? ""));
      setDraftDirty(false);
      setError(null);
      postSelectedToIframe(null);
    } else {
      cancelPendingStyleDraft();
      setPageStylesOpen(false);
    }
  }, [cancelPendingStyleDraft, postSelectedToIframe, settlePendingText]);

  const contentPatchForDraft = useCallback(
    (
      target: ManualEditTarget,
      currentDraft: ManualEditDraft,
      base: string,
    ): { patch: ManualEditPatch; label: string } | null => {
      const fields = readManualEditFields(base, target.id);
      if (target.kind === "text" || target.kind === "token") {
        const currentText = fields.text ?? target.fields.text ?? target.text;
        if (currentDraft.text !== currentText) {
          return { patch: { id: target.id, kind: "set-text", value: currentDraft.text }, label: "编辑文本" };
        }
        return null;
      }
      if (target.kind === "link") {
        const currentText = fields.text ?? target.fields.text ?? target.text;
        const currentHref = fields.href ?? target.fields.href ?? "";
        if (currentDraft.text !== currentText || currentDraft.href !== currentHref) {
          return {
            patch: { id: target.id, kind: "set-link", text: currentDraft.text, href: currentDraft.href },
            label: "编辑链接",
          };
        }
        return null;
      }
      if (target.kind === "image") {
        const currentSrc = fields.src ?? target.fields.src ?? "";
        const currentAlt = fields.alt ?? target.fields.alt ?? "";
        if (currentDraft.src !== currentSrc || currentDraft.alt !== currentAlt) {
          return {
            patch: { id: target.id, kind: "set-image", src: currentDraft.src, alt: currentDraft.alt },
            label: "编辑图片",
          };
        }
        return null;
      }
      const currentOuterHtml = readManualEditOuterHtml(base, target.id) || target.outerHtml;
      if (currentDraft.outerHtml !== currentOuterHtml) {
        return {
          patch: { id: target.id, kind: "set-outer-html", html: currentDraft.outerHtml },
          label: "编辑 HTML",
        };
      }
      return null;
    },
    [],
  );

  const savePanelDraft = useCallback(async () => {
    const target = selectedTargetRef.current;
    const contentPatchBeforeText = target
      ? contentPatchForDraft(target, draft, sourceRef.current ?? "")
      : null;
    const panelContentChanged = contentPatchBeforeText !== null;
    const textSeqBeforeSave = textCommitSeqRef.current;
    const hadTextInFlight = textInFlightRef.current !== null;
    if (!(await settlePendingText(!panelContentChanged))) return;
    const inlineTextCommitted = hadTextInFlight || textCommitSeqRef.current !== textSeqBeforeSave;
    let contentPatch: { patch: ManualEditPatch; label: string } | null = null;
    if (target && (panelContentChanged || !inlineTextCommitted)) {
      const base = sourceRef.current ?? "";
      contentPatch = panelContentChanged
        ? contentPatchBeforeText
        : contentPatchForDraft(target, draft, base);
    }
    // 先保存实时预览中的样式，再应用内容补丁；这样内容补丁重建预览时也包含新样式
    if (!(await flushPendingStyleSave())) return;
    const needsReload = (patch: ManualEditPatch | undefined): boolean =>
      !!patch && patch.kind !== "set-text" && patch.kind !== "set-style";
    if (contentPatch) {
      const ok = await applyManualEdit(contentPatch.patch, contentPatch.label, {
        deferReload: true,
      });
      if (!ok) return;
    }
    cancelPendingStyleDraft();
    const shouldReload = needsReload(contentPatch?.patch);
    pendingReselectIdRef.current = null;
    refreshSelectedDraftRef.current = false;
    if (selectedIdRef.current) {
      selectedIdRef.current = null;
      selectedTargetRef.current = null;
      selectionDraftRef.current = null;
      setSelectedTarget(null);
      setPanelPosition(null);
      setDraft(emptyManualEditDraft(sourceRef.current ?? ""));
      setDraftDirty(false);
      setError(null);
      if (shouldReload) {
        rebuildDocument(sourceRef.current ?? "", null);
      } else {
        postSelectedToIframe(null);
      }
    } else {
      setPageStylesOpen(false);
      if (shouldReload) rebuildDocument(sourceRef.current ?? "", null);
    }
  }, [
    applyManualEdit,
    cancelPendingStyleDraft,
    contentPatchForDraft,
    draft,
    flushPendingStyleSave,
    postSelectedToIframe,
    rebuildDocument,
    settlePendingText,
  ]);

  const resetPanelDraft = useCallback(async () => {
    if (textSessionIdRef.current) await settlePendingText(false);
    cancelPendingStyleDraft();
    const target = selectedTargetRef.current;
    if (!target) {
      setDraft(emptyManualEditDraft(sourceRef.current ?? ""));
      setError(null);
      setDraftDirty(false);
      return;
    }
    const snapshot =
      selectionDraftRef.current?.id === target.id
        ? selectionDraftRef.current.draft
        : draftForTarget(target, sourceRef.current ?? "");
    const base = sourceRef.current ?? "";
    const currentOuterHtml = readManualEditOuterHtml(base, target.id);
    if (snapshot.outerHtml && currentOuterHtml && snapshot.outerHtml !== currentOuterHtml) {
      const ok = await applyManualEdit(
        { id: target.id, kind: "set-outer-html", html: snapshot.outerHtml },
        "重置元素",
      );
      if (!ok) return;
    }
    const refreshedBase = sourceRef.current ?? base;
    setDraft({
      ...snapshot,
      fullSource: refreshedBase,
      styles: inspectorStyles(target, refreshedBase),
    });
    setDraftDirty(false);
    setError(null);
    postSelectedToIframe(target.id);
  }, [
    applyManualEdit,
    cancelPendingStyleDraft,
    draftForTarget,
    inspectorStyles,
    postSelectedToIframe,
    settlePendingText,
  ]);

  const writeHistorySource = useCallback(
    async (
      entry: ManualEditHistoryEntry,
      targetSource: string,
      expectedSource: string,
      label: string,
    ): Promise<boolean> => {
      if (savingRef.current) return false;
      savingRef.current = true;
      setSaving(true);
      setError(null);
      try {
        const persisted = await prototypeSource(projectId, relativePath);
        if (persisted == null || persisted !== expectedSource) {
          throw new Error("文件已被其他操作修改");
        }
        const version = await prototypeFileWrite(
          projectId,
          relativePath,
          targetSource,
          label,
          expectedSource,
        );
        pendingStyleRef.current = null;
        refreshSelectedDraftRef.current = selectedIdRef.current != null;
        rebuildDocument(targetSource, selectedIdRef.current);
        onSaved?.(version);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("文件已被其他操作修改")) {
          try {
            const persisted = await prototypeSource(projectId, relativePath);
            if (persisted != null) {
              rebuildDocument(persisted, null);
              setDraft(emptyManualEditDraft(persisted));
            }
          } catch {
            // 保留当前源码
          }
          setHistory([]);
          setUndone([]);
          setError("文件已被其他操作修改，历史记录已清空，避免覆盖更新的内容。");
          return false;
        }
        setError(`保存失败：${message}`);
        void entry;
        return false;
      } finally {
        savingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    },
    [onSaved, projectId, rebuildDocument, relativePath],
  );

  const undoEdit = useCallback(async () => {
    if (!(await settlePendingText(true))) return;
    const latest = historyRef.current[0];
    if (!latest) return;
    pendingStyleRef.current = null;
    const ok = await writeHistorySource(
      latest,
      latest.beforeSource,
      latest.afterSource,
      `撤销 · ${latest.label}`,
    );
    if (!ok) return;
    setHistory((current) => current.slice(1));
    setUndone((current) => [latest, ...current]);
  }, [settlePendingText, writeHistorySource]);

  const redoEdit = useCallback(async () => {
    if (!(await settlePendingText(true))) return;
    const latest = undoneRef.current[0];
    if (!latest) return;
    pendingStyleRef.current = null;
    const ok = await writeHistorySource(
      latest,
      latest.afterSource,
      latest.beforeSource,
      `重做 · ${latest.label}`,
    );
    if (!ok) return;
    setUndone((current) => current.slice(1));
    setHistory((current) => [latest, ...current]);
  }, [settlePendingText, writeHistorySource]);

  const pickImage = useCallback(
    async (file: File): Promise<string | null> => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const uploaded = await importAttachmentBytes(projectId, asciiImageName(file), bytes);
        if (!uploaded?.path) {
          setError("无法上传图片。");
          return null;
        }
        setError(null);
        return relativeAssetUrl(relativePath, uploaded.path);
      } catch (err) {
        setError(`无法上传图片：${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    },
    [projectId, relativePath],
  );

  const clearHover = useCallback(() => {
    setHoverTarget(null);
    postToIframe({ type: "od-edit-hover-reset" });
  }, [postToIframe]);

  const scheduleHoverClear = useCallback(() => {
    if (hoverClearTimerRef.current) window.clearTimeout(hoverClearTimerRef.current);
    hoverClearTimerRef.current = window.setTimeout(() => {
      hoverClearTimerRef.current = null;
      clearHover();
    }, 140);
  }, [clearHover]);

  const cancelHoverClear = useCallback(() => {
    if (hoverClearTimerRef.current) {
      window.clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
  }, []);

  // iframe 消息：目标上报 / 选择 / hover / 背景 / 拖动 / 内联文本会话
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      const data = event.data as ManualEditBridgeMessage | null;
      if (!data?.type) return;
      if (data.type === "od-edit-targets" && Array.isArray(data.targets)) {
        setTargets(data.targets);
        const selectedId = selectedIdRef.current;
        if (selectedId) {
          const found = data.targets.find((target) => target.id === selectedId);
          if (found) {
            setSelectedTarget(found);
            if (refreshSelectedDraftRef.current) {
              refreshSelectedDraftRef.current = false;
              selectTarget(found);
            } else {
              window.setTimeout(() => postSelectedToIframe(selectedId), 0);
            }
          }
        } else if (pendingReselectIdRef.current) {
          const found = data.targets.find(
            (target) => target.id === pendingReselectIdRef.current,
          );
          pendingReselectIdRef.current = null;
          if (found) selectTarget(found);
        }
        return;
      }
      if (data.type === "od-edit-select") {
        setHoverTarget(null);
        selectTarget(data.target);
        return;
      }
      if (data.type === "od-edit-hover") {
        if (textSessionIdRef.current) return;
        const id = data.target.id === selectedIdRef.current ? null : data.target;
        setHoverTarget(id);
        return;
      }
      if (data.type === "od-edit-background") {
        setHoverTarget(null);
        if (typeof sourceRef.current === "string" && isManualEditFullHtmlDocument(sourceRef.current)) {
          void (async () => {
            if (!(await settlePendingText(true))) return;
            if (!(await flushPendingStyleSave())) return;
            cancelPendingStyleDraft();
            selectedIdRef.current = null;
            selectedTargetRef.current = null;
            selectionDraftRef.current = null;
            setSelectedTarget(null);
            setPanelPosition(null);
            setDraft(emptyManualEditDraft(sourceRef.current ?? ""));
            setDraftDirty(false);
            setError(null);
            setPageStylesOpen(true);
            postSelectedToIframe(null);
          })();
        }
        return;
      }
      if (data.type === "od-edit-text-commit") {
        const sessionId = String(data.id);
        textCommitSeqRef.current += 1;
        const commit = applyManualEdit(
          { id: sessionId, kind: "set-text", value: String(data.value) },
          "编辑文本",
        );
        textCommitMapRef.current.set(sessionId, commit);
        textInFlightRef.current = commit;
        void commit.then(
          (ok) => {
            if (ok) textFailedIdsRef.current.delete(sessionId);
            else textFailedIdsRef.current.add(sessionId);
          },
          () => textFailedIdsRef.current.add(sessionId),
        ).finally(() => {
          if (textInFlightRef.current === commit) textInFlightRef.current = null;
        });
        return;
      }
      if (data.type === "od-edit-text-session") {
        const sessionId = String(data.id || "");
        if (data.active) {
          textSessionIdRef.current = sessionId;
          return;
        }
        if (textSessionIdRef.current === sessionId) textSessionIdRef.current = null;
        const waiter = textFinishWaiterRef.current;
        textFinishWaiterRef.current = null;
        waiter?.();
        return;
      }
      if ((data as { type?: string }).type === "od-edit-screenshot-hotkey") {
        onScreenshot?.();
        return;
      }
      if (data.type === "od-edit-drag-commit") {
        const id = String(data.id || "");
        if (!id) return;
        const transform = String(data.transform || "");
        const dragStyles: Partial<ManualEditStyles> = { transform };
        if (typeof data.display === "string" && data.display) dragStyles.display = data.display;
        handleStyleChange(id, dragStyles, "移动元素");
        if (selectedIdRef.current === id) {
          setDraft((current) => ({
            ...current,
            styles: { ...current.styles, ...dragStyles },
          }));
          setDraftDirty(true);
        }
        return;
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    applyManualEdit,
    cancelPendingStyleDraft,
    flushPendingStyleSave,
    handleStyleChange,
    onScreenshot,
    postSelectedToIframe,
    selectTarget,
    settlePendingText,
  ]);

  // 工具栏点击退出：先提交未保存文本 / 样式，失败则留在编辑模式并展示错误
  useEffect(() => {
    if (exitRequest <= 0) return;
    if (exitingRef.current) return;
    exitingRef.current = true;
    void (async () => {
      try {
        if (!(await settlePendingText(true))) return;
        if (!(await flushPendingStyleSave())) return;
        cancelPendingStyleDraft();
        onExit();
      } finally {
        exitingRef.current = false;
      }
    })();
  }, [cancelPendingStyleDraft, exitRequest, flushPendingStyleSave, onExit, settlePendingText]);

  const handleIframeLoad = useCallback(() => {
    setLoaded(true);
    postToIframe({ type: "od-edit-mode", enabled: true });
    postToIframe({ type: "od-edit-guides-mode", enabled: true });
    if (selectedIdRef.current) postSelectedToIframe(selectedIdRef.current);
  }, [postSelectedToIframe, postToIframe]);

  // ---- 屏幕坐标换算（iframe 位于缩放 / 滚动容器中，面板渲染到 fixed 层）----
  const iframeScreenRect = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return null;
    const rect = iframe.getBoundingClientRect();
    const width = iframe.clientWidth || rect.width;
    const height = iframe.clientHeight || rect.height;
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width,
      height,
      scaleX: rect.width / Math.max(1, width),
      scaleY: rect.height / Math.max(1, height),
    };
  }, []);

  const targetScreenRect = useCallback(
    (target: ManualEditTarget | null) => {
      if (!target || !target.rect) return null;
      const frame = iframeScreenRect();
      if (!frame) return null;
      const width = target.rect.width * frame.scaleX;
      const height = target.rect.height * frame.scaleY;
      const left = frame.left + target.rect.x * frame.scaleX;
      const top = frame.top + target.rect.y * frame.scaleY;
      return { left, top, right: left + width, bottom: top + height, width, height };
    },
    [iframeScreenRect],
  );

  const effectiveHover = hoverTarget && hoverTarget.id !== selectedTarget?.id ? hoverTarget : null;
  void viewportTick;
  void scale;
  void targets;
  void loaded;
  void saving;

  const hoverRect = targetScreenRect(effectiveHover);
  const hoverStyle: CSSProperties | undefined = hoverRect
    ? {
        left: clamp(hoverRect.right - 26 - 4, 4, Math.max(4, window.innerWidth - 30)),
        top: clamp(hoverRect.top + 4, 4, Math.max(4, window.innerHeight - 30)),
        width: 26,
        height: 26,
      }
    : undefined;

  const selectedScreenRect = targetScreenRect(selectedTarget);
  const computedPanelStyle: CSSProperties = selectedTarget
    ? (() => {
        if (panelPosition) {
          return {
            left: panelPosition.left,
            top: panelPosition.top,
            width: 320,
            maxHeight: Math.min(380, Math.max(260, window.innerHeight - 24)),
          };
        }
        const rect = selectedScreenRect;
        const panelWidth = 320;
        const preferredHeight = 380;
        const pad = 12;
        const panelHeight = Math.min(preferredHeight, Math.max(260, window.innerHeight - pad * 2));
        let left = (rect?.right ?? window.innerWidth - panelWidth - pad) + pad;
        if (left + panelWidth > window.innerWidth - pad) {
          left = Math.max(pad, (rect?.left ?? window.innerWidth) - panelWidth - pad);
        }
        const top = clamp(rect?.top ?? pad, pad, Math.max(pad, window.innerHeight - panelHeight - pad));
        return { left, top, width: panelWidth, maxHeight: panelHeight };
      })()
    : { top: 12, right: 12, width: 320 };

  const panelActive =
    selectedTarget !== null || (source !== null && pageStylesOpen);
  const panel = panelActive ? (
    <ManualEditPanel
      targets={targets}
      selectedTarget={selectedTarget}
      draft={draft}
      history={history}
      error={error}
      canUndo={history.length > 0}
      canRedo={undone.length > 0}
      busy={saving}
      resetAvailable={selectedTarget ? draftDirty : false}
      pageStylesEnabled={typeof source === "string" && isManualEditFullHtmlDocument(source)}
      onSelectTarget={selectTarget}
      onDraftChange={(nextDraft) => {
        setDraft(nextDraft);
        if (selectedTarget) setDraftDirty(true);
      }}
      onStyleChange={(id, styles, label) => {
        handleStyleChange(id, styles, label);
      }}
      onInvalidStyle={cancelPendingStyleKeys}
      onApplyPatch={(patch, label) => {
        void applyManualEdit(patch, label);
      }}
      onPickImage={pickImage}
      onError={setError}
      onClearSelection={() => {
        void clearSelection();
      }}
      onExit={() => {
        void dismissPanel();
      }}
      onCancelDraft={() => {
        void cancelPanel();
      }}
      onSaveDraft={() => {
        void savePanelDraft();
      }}
      onResetDraft={() => {
        void resetPanelDraft();
      }}
      onUndo={() => {
        void undoEdit();
      }}
      onRedo={() => {
        void redoEdit();
      }}
      floatingClassName={selectedTarget ? undefined : "manual-edit-page-card"}
      floatingStyle={computedPanelStyle}
      onFloatingPositionChange={
        selectedTarget
          ? (position) => setPanelPosition({ left: position.left, top: position.top })
          : undefined
      }
      locked={panelLocked}
      onToggleLock={() => {
        if (panelLocked) {
          panelLockedRef.current = false;
          setPanelLocked(false);
          return;
        }
        const styleLeft = typeof computedPanelStyle.left === "number" ? computedPanelStyle.left : 12;
        const styleTop = typeof computedPanelStyle.top === "number" ? computedPanelStyle.top : 12;
        setPanelPosition({ left: styleLeft, top: styleTop });
        panelLockedRef.current = true;
        setPanelLocked(true);
      }}
    />
  ) : null;

  const iframeClass = `block w-full border-0 bg-white ${
    mobile ? "h-[min(760px,82vh)]" : "h-[min(820px,80vh)]"
  }`;

  return (
    <>
      <div ref={rootRef} className="relative" onMouseLeave={scheduleHoverClear}>
        {loadError ? (
          <div
            className={`flex items-center justify-center text-sm text-muted ${iframeClass}`}
          >
            {loadError}
          </div>
        ) : docHtml ? (
          <iframe
            key={`edit-${projectId}|${relativePath}|${docNonce}`}
            ref={iframeRef}
            title="原型编辑预览"
            srcDoc={docHtml}
            sandbox="allow-scripts allow-forms allow-same-origin"
            onLoad={handleIframeLoad}
            className={iframeClass}
          />
        ) : (
          <div
            className={`flex items-center justify-center text-sm text-muted ${iframeClass}`}
          >
            正在加载编辑预览…
          </div>
        )}
      </div>
      {createPortal(
        <div
          className="manual-edit-layer manual-edit-workspace"
          style={{ position: "fixed", left: 0, top: 0, width: "100vw", height: "100vh" }}
        >
          {effectiveHover && hoverStyle ? (
            <button
              type="button"
              className="manual-edit-hover-action"
              data-testid="manual-edit-hover-open"
              aria-label="编辑参数"
              title="编辑参数"
              style={hoverStyle}
              onMouseEnter={cancelHoverClear}
              onMouseLeave={scheduleHoverClear}
              onClick={() => {
                const target = effectiveHover;
                setHoverTarget(null);
                selectTarget(target);
              }}
            >
              <Icon name="sliders" size={15} />
            </button>
          ) : null}
          {panel}
        </div>,
        document.body,
      )}
    </>
  );
}

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { PhysicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  attachmentPathDirectories,
  deleteAttachment,
  importAttachmentBytes,
  importAttachmentPaths,
} from "../daemon/api";
import type { ChatAttachment } from "../types";

/** 同时上传的文件数（与 OpenDesign 的 `STAGED_UPLOAD_CONCURRENCY` 一致）。每个文件一个请求，失败只影响它自己。 */
const UPLOAD_CONCURRENCY = 4;

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

/** 待发送托盘里的一张卡：上传中、上传失败，或已经就绪（可以随消息发出）。 */
export interface StagedAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
  size?: number | null;
  /** 挑选顺序：托盘与发送时都按它排列，而不是按上传完成的先后 */
  order: number;
  /** pending：还没有项目可保存（首次发送前挑选的），等项目建好后统一上传 */
  state: "pending" | "uploading" | "failed" | "ready";
  /** 就绪后的附件（路径相对工作目录） */
  attachment?: ChatAttachment;
  /** 粘贴的图片在上传前就能显示：本地对象 URL */
  previewUrl?: string;
  error?: string;
}

/** 上传来源：磁盘路径（选择器 / 拖拽），或粘贴进来的字节。失败时保留，便于单独重试。 */
type Source = { kind: "path"; path: string } | { kind: "bytes"; name: string; file: File };

/** 文件树 / 查看器把文件加入对话上下文的自定义事件（C-40）。 */
export const ATTACH_CONTEXT_EVENT = "mainline:attach-context";

/** 事件详情：附件形状 + 目标项目 ID（避免广播到其他项目的输入区）。 */
export type ContextAttachmentDetail = ChatAttachment & { projectId?: string | null };

function baseName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

/** 由相对路径（可带文件信息）生成随消息发送的上下文附件。 */
export function contextAttachmentFor(
  path: string,
  meta?: { name?: string | null; kind?: "image" | "file" | null; size?: number | null },
): ChatAttachment {
  const name = meta?.name?.trim() || baseName(path);
  const kind = meta?.kind ?? (IMAGE_NAME.test(name) ? "image" : "file");
  return { path, name, kind, size: meta?.size ?? null };
}

/**
 * 当前打开的文件自动作为上下文（C-40）：已存在同样路径的附件时不重复追加，
 * 否则放在最前面，与 OpenDesign 的 activeFileContext 一致。
 */
export function withActiveFileContext(
  attachments: ChatAttachment[],
  activeFile: ChatAttachment | null | undefined,
): ChatAttachment[] {
  if (!activeFile?.path) return attachments;
  if (attachments.some((item) => item.path === activeFile.path)) return attachments;
  return [activeFile, ...attachments];
}

/** 把文件加入当前对话输入区的待发送托盘（文件树「添加到对话上下文」入口）。 */
export function stageContextAttachment(detail: ContextAttachmentDetail): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(new CustomEvent<ContextAttachmentDetail>(ATTACH_CONTEXT_EVENT, { detail }));
}

/** 预览截图等场景直接把本地 File 放进当前对话输入区托盘的自定义事件。 */
export const ATTACH_FILES_EVENT = "mainline:attach-files";

/** 事件详情：要放进托盘的本地文件 + 目标项目 ID（避免广播到其他项目的输入区）。 */
export interface AttachFilesDetail {
  projectId?: string | null;
  files: File[];
}

/** 把本地 File 放进当前对话输入区的待发送托盘（预览截图等）。 */
export function stageAttachmentFiles(projectId: string | null, files: File[]): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function" || files.length === 0) return;
  window.dispatchEvent(new CustomEvent<AttachFilesDetail>(ATTACH_FILES_EVENT, { detail: { projectId, files } }));
}

/** 输入区监听本地文件添加事件：走与粘贴图片相同的上传与缩略图流程，并把焦点放回输入框。 */
export function useAttachmentFileEvents(
  projectId: string | null,
  addFiles: (files: File[]) => void,
  focus?: RefObject<HTMLTextAreaElement | null>,
): void {
  useEffect(() => {
    const onFiles = (event: Event) => {
      const detail = (event as CustomEvent<AttachFilesDetail | undefined>).detail;
      if (!detail?.files?.length) return;
      if (detail.projectId && detail.projectId !== projectId) return;
      addFiles(detail.files);
      if (focus) window.requestAnimationFrame(() => focus.current?.focus());
    };
    window.addEventListener(ATTACH_FILES_EVENT, onFiles);
    return () => window.removeEventListener(ATTACH_FILES_EVENT, onFiles);
  }, [projectId, addFiles, focus]);
}

/** 输入区监听上下文添加事件（文件树按钮等），把文件作为就绪附件放进托盘。 */
export function useContextAttachmentEvents(
  projectId: string | null,
  restore: (attachments: ChatAttachment[]) => void,
): void {
  useEffect(() => {
    const onAttach = (event: Event) => {
      const detail = (event as CustomEvent<ContextAttachmentDetail | undefined>).detail;
      if (!detail?.path) return;
      if (detail.projectId && detail.projectId !== projectId) return;
      restore([
        contextAttachmentFor(detail.path, {
          name: detail.name,
          kind: detail.kind,
          size: detail.size,
        }),
      ]);
    };
    window.addEventListener(ATTACH_CONTEXT_EVENT, onAttach);
    return () => window.removeEventListener(ATTACH_CONTEXT_EVENT, onAttach);
  }, [projectId, restore]);
}

function isAscii(text: string): boolean {
  return /^[\x20-\x7e]+$/.test(text);
}

/** 粘贴的文件若名字不是 ASCII 或没有扩展名，按 MIME 生成一个（请求头只能放 ASCII）。 */
function pastedName(file: File, index: number): string {
  if (file.name && isAscii(file.name) && IMAGE_NAME.test(file.name)) return file.name;
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") || "bin";
  return `pasted-${Date.now()}-${index}.${ext}`;
}

/**
 * 当前项目的待发送附件：挑选 / 粘贴 / 拖拽进来后逐个上传，就绪的附件随下一条消息发出。
 * 状态只属于挂载它的输入区；切换项目时由外层 key 重新挂载，从而清空。
 */
export function useAttachments(projectId: string | null) {
  const [items, setItems] = useState<StagedAttachment[]>([]);
  const sources = useRef(new Map<string, Source>());
  const queue = useRef<Array<() => Promise<void>>>([]);
  const running = useRef(0);
  const seq = useRef(0);
  // 镜像最新的列表，供异步回调与副作用（撤销对象 URL）读取，避免在 setState 更新函数里做副作用
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // 并发上传：同时最多 UPLOAD_CONCURRENCY 个在飞，其余排队
  const runNext = useCallback(() => {
    while (running.current < UPLOAD_CONCURRENCY) {
      const job = queue.current.shift();
      if (!job) return;
      running.current += 1;
      void job().finally(() => {
        running.current -= 1;
        runNext();
      });
    }
  }, []);

  /** 撤销某张卡的本地预览地址（上传完成或移除时） */
  const revokePreview = useCallback((id: string) => {
    const preview = itemsRef.current.find((item) => item.id === id)?.previewUrl;
    if (preview) URL.revokeObjectURL(preview);
  }, []);

  const enqueueUpload = useCallback(
    (id: string, pid: string) => {
      queue.current.push(async () => {
        const source = sources.current.get(id);
        if (!source) return;
        try {
          const result =
            source.kind === "path"
              ? (await importAttachmentPaths(pid, [source.path]))[0]
              : await importAttachmentBytes(pid, source.name, new Uint8Array(await source.file.arrayBuffer()));
          if (!result) throw new Error("附件保存失败");
          // 选择器 / 拖拽 / 粘贴上传的都是工作目录里的新副本（C-46 移除时可清理）
          const saved: ChatAttachment = { ...result, owned: true };
          // 上传期间被移除：文件已经落进工作目录，清理掉这份不再使用的副本
          if (!sources.current.has(id)) {
            void deleteAttachment(pid, saved.path).catch((err) =>
              console.warn("[attachments] 清理已取消上传的附件失败：", err),
            );
            return;
          }
          sources.current.delete(id);
          revokePreview(id);
          setItems((prev) =>
            prev.map((item) =>
              item.id === id
                ? { ...item, state: "ready", attachment: saved, kind: saved.kind, size: saved.size ?? item.size, previewUrl: undefined }
                : item,
            ),
          );
        } catch (err) {
          if (!sources.current.has(id)) return;
          const message = err instanceof Error ? err.message : String(err);
          setItems((prev) => prev.map((item) => (item.id === id ? { ...item, state: "failed", error: message } : item)));
        }
      });
      runNext();
    },
    [runNext, revokePreview],
  );

  const addItem = useCallback(
    (item: Omit<StagedAttachment, "id" | "order" | "state">, source: Source) => {
      seq.current += 1;
      const id = `att-${seq.current}`;
      sources.current.set(id, source);
      if (!projectId) {
        // 还没有项目：先停在托盘里，发送时建好项目再保存
        setItems((prev) => [...prev, { ...item, id, order: seq.current, state: "pending" }]);
        return;
      }
      setItems((prev) => [...prev, { ...item, id, order: seq.current, state: "uploading" }]);
      enqueueUpload(id, projectId);
    },
    [enqueueUpload, projectId],
  );

  /** 选择器 / 拖拽：磁盘上的文件路径 */
  const addPaths = useCallback(
    (paths: string[]) => {
      for (const path of paths) {
        const name = baseName(path);
        addItem({ name, kind: IMAGE_NAME.test(name) ? "image" : "file" }, { kind: "path", path });
      }
    },
    [addItem],
  );

  /**
   * 拖入的路径：先向后端确认是否包含文件夹（C-33）。
   * 只要含文件夹就整次拒绝并返回 `directories`，由输入区提示，不生成无法重试的失败卡。
   */
  const addDropPaths = useCallback(
    async (paths: string[]): Promise<{ accepted: boolean; directories: number }> => {
      if (paths.length === 0) return { accepted: false, directories: 0 };
      let directories: string[] = [];
      try {
        directories = await attachmentPathDirectories(paths);
      } catch {
        // 检测不可用（例如浏览器预览）时按原路径尝试导入
      }
      if (directories.length > 0) return { accepted: false, directories: directories.length };
      addPaths(paths);
      return { accepted: true, directories: 0 };
    },
    [addPaths],
  );

  /** 粘贴：图片没有磁盘路径，直接发送字节 */
  const addFiles = useCallback(
    (files: File[]) => {
      files.forEach((file, index) => {
        const name = pastedName(file, index);
        const isImage = file.type.startsWith("image/") || IMAGE_NAME.test(name);
        const previewUrl = isImage && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : undefined;
        addItem(
          { name, kind: isImage ? "image" : "file", size: file.size, previewUrl },
          { kind: "bytes", name, file },
        );
      });
    },
    [addItem],
  );

  /** 只重传这一个文件（失败的卡上的「重试」）；没有项目时改回待保存，由下一次发送统一处理 */
  const retry = useCallback(
    (id: string) => {
      if (!sources.current.has(id)) return;
      if (!projectId) {
        setItems((prev) => prev.map((item) => (item.id === id ? { ...item, state: "pending", error: undefined } : item)));
        return;
      }
      setItems((prev) => prev.map((item) => (item.id === id ? { ...item, state: "uploading", error: undefined } : item)));
      enqueueUpload(id, projectId);
    },
    [enqueueUpload, projectId],
  );

  /**
   * 首次发送时项目刚建好：把挑选时还停在托盘里的附件（pending）保存进该项目。
   * 全部成功：从托盘移除并按挑选顺序返回附件；任一失败：失败的卡显示「重试」，其余改回待保存，并抛出错误。
   */
  const uploadPending = useCallback(async (pid: string): Promise<ChatAttachment[]> => {
    const pending = itemsRef.current
      .filter((item) => item.state === "pending")
      .sort((a, b) => a.order - b.order);
    if (pending.length === 0) return [];
    const pendingIds = new Set(pending.map((item) => item.id));
    setItems((prev) =>
      prev.map((item) => (pendingIds.has(item.id) ? { ...item, state: "uploading", error: undefined } : item)),
    );

    const results = await Promise.all(
      pending.map(async (item): Promise<{ ok: true; value: ChatAttachment } | { ok: false; error: string }> => {
        const source = sources.current.get(item.id);
        if (!source) return { ok: false, error: "附件已失效" };
        try {
          const value =
            source.kind === "path"
              ? (await importAttachmentPaths(pid, [source.path]))[0]
              : await importAttachmentBytes(pid, source.name, new Uint8Array(await source.file.arrayBuffer()));
          if (!value) throw new Error("附件保存失败");
          return { ok: true, value: { ...value, owned: true } };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }),
    );

    const errors = new Map<string, string>();
    pending.forEach((item, index) => {
      const result = results[index];
      if (!result.ok) errors.set(item.id, result.error);
    });

    if (errors.size > 0) {
      // 部分失败：失败的卡显示「重试」；已保存的仍待保存（调用方会撤销这次建的项目，下次发送会重新保存）
      setItems((prev) =>
        prev.map((item) => {
          if (!pendingIds.has(item.id)) return item;
          const error = errors.get(item.id);
          return error !== undefined
            ? { ...item, state: "failed" as const, error }
            : { ...item, state: "pending" as const };
        }),
      );
      throw new Error([...errors.values()][0]);
    }

    // 全部成功：移出托盘，附件按挑选顺序返回
    const saved: ChatAttachment[] = [];
    for (const [index, item] of pending.entries()) {
      const result = results[index];
      if (result.ok) saved.push(result.value);
      sources.current.delete(item.id);
      revokePreview(item.id);
    }
    setItems((prev) => prev.filter((item) => !pendingIds.has(item.id)));
    return saved;
  }, [revokePreview]);

  /**
   * 移除一张卡（C-46）：未就绪的取消登记（已在上传中的会在结果到达时清理落盘文件）；
   * 就绪的从待发列表去掉，若它是输入区上传产生的副本（`owned`），同时删除磁盘文件。
   * 被已发送 / 待重试消息引用的附件由后端引用检查保留。
   */
  const remove = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((candidate) => candidate.id === id);
      const path = item?.attachment?.path;
      if (projectId && path && item?.attachment?.owned) {
        void deleteAttachment(projectId, path).catch((err) =>
          console.warn("[attachments] 删除未发送附件失败：", err),
        );
      }
      sources.current.delete(id);
      revokePreview(id);
      setItems((prev) => prev.filter((candidate) => candidate.id !== id));
    },
    [projectId, revokePreview],
  );

  /**
   * 把已保存的附件放回托盘（编辑排队消息时使用）：直接作为就绪项加入，
   * 不重新上传，保留原有顺序并追加在现有待发项之后。
   */
  const restore = useCallback((attachments: ChatAttachment[]) => {
    if (attachments.length === 0) return;
    setItems((prev) => {
      const existing = new Set(prev.map((item) => item.attachment?.path).filter(Boolean));
      const added: StagedAttachment[] = [];
      for (const attachment of attachments) {
        if (existing.has(attachment.path)) continue;
        seq.current += 1;
        added.push({
          id: `att-${seq.current}`,
          name: attachment.name,
          kind: attachment.kind,
          size: attachment.size,
          order: seq.current,
          state: "ready",
          attachment,
        });
      }
      return added.length > 0 ? [...prev, ...added] : prev;
    });
  }, []);

  /** 发送时取走全部就绪的附件（按挑选顺序），并从托盘里移除它们 */
  const consume = useCallback((): ChatAttachment[] => {
    const ready = items
      .filter((item) => item.state === "ready" && item.attachment)
      .sort((a, b) => a.order - b.order)
      .map((item) => item.attachment as ChatAttachment);
    const readyIds = new Set(items.filter((item) => item.state === "ready").map((item) => item.id));
    setItems((prev) => prev.filter((item) => !readyIds.has(item.id)));
    return ready;
  }, [items]);

  const uploading = items.some((item) => item.state === "uploading");
  const readyCount = items.filter((item) => item.state === "ready").length;
  const pendingCount = items.filter((item) => item.state === "pending").length;

  return { items, addPaths, addDropPaths, addFiles, restore, retry, remove, consume, uploading, readyCount, pendingCount, uploadPending };
}

/**
 * 异步剪贴板兜底（C-34）：部分 WebView 的 paste 事件拿不到 `clipboardData.files`，
 * 此时用 `navigator.clipboard.read()` 读取图片项并包装成 File。
 */
export async function readClipboardImageFiles(): Promise<File[]> {
  if (!navigator.clipboard?.read) return [];
  try {
    const items = await navigator.clipboard.read();
    const files: File[] = [];
    const stamp = Date.now();
    for (const item of items) {
      const imageType = item.types.find((type) => type.startsWith("image/"));
      if (!imageType) continue;
      const blob = await item.getType(imageType);
      const extension = imageType.split("/")[1]?.replace("jpeg", "jpg") || "png";
      files.push(
        new File([blob], `clipboard-screenshot-${stamp}-${files.length}.${extension}`, { type: imageType }),
      );
    }
    return files;
  } catch (err) {
    console.warn("[attachments] 读取异步剪贴板失败：", err);
    return [];
  }
}

/**
 * 把原生拖放坐标换算成 CSS 像素（相对 webview 左上角）。
 *
 * 坐标的单位因平台而异，Tauri 统一标成「物理像素」，但实际来源不同（见 wry 的实现）：
 * - macOS（WKWebView）：NSView 的逻辑点，未乘缩放比例，按 1:1 使用。
 *   Retina 屏上若再除以 devicePixelRatio，坐标会缩小一半，命中判断全部失效。
 * - Linux（WebKitGTK）：GTK 的逻辑坐标，按 1:1 使用。
 * - Windows（WebView2）：经 `ScreenToClient` 得到的窗口客户区物理像素，需要除以 devicePixelRatio。
 */
function dragPointToCss(position: PhysicalPosition): { x: number; y: number } {
  const isWindows = /Windows/i.test(navigator.userAgent);
  const scale = isWindows ? window.devicePixelRatio || 1 : 1;
  return { x: position.x / scale, y: position.y / scale };
}

/**
 * 拖入文件：只接收落在 `zoneRef`（输入区）内的文件，与 OpenDesign 的输入区 `onDrop` 一致。
 *
 * Tauri 的拖放事件由原生层发出（浏览器自己的 DnD 拿不到磁盘路径），坐标相对 webview
 * 左上角，换算后与输入区的矩形比对。返回是否正拖着文件悬停在输入区内，供输入区显示高亮。
 */
export function useAttachmentDrop(zoneRef: RefObject<HTMLElement | null>, onDropPaths: (paths: string[]) => void): boolean {
  const [active, setActive] = useState(false);
  const onDropRef = useRef(onDropPaths);
  onDropRef.current = onDropPaths;

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    const insideZone = (position: PhysicalPosition): boolean => {
      const el = zoneRef.current;
      if (!el) return false;
      const point = dragPointToCss(position);
      const rect = el.getBoundingClientRect();
      return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
    };

    try {
      getCurrentWebview()
        .onDragDropEvent((event) => {
          const payload = event.payload;
          if (payload.type === "leave") {
            setActive(false);
            return;
          }
          if (payload.type === "drop") {
            setActive(false);
            if (insideZone(payload.position)) onDropRef.current(payload.paths);
            return;
          }
          // enter / over：只有指针位于输入区内时才高亮
          setActive(insideZone(payload.position));
        })
        .then((stop) => {
          if (cancelled) stop();
          else unlisten = stop;
        })
        .catch(() => undefined);
    } catch {
      // 不在 Tauri 窗口中（例如浏览器预览）：没有拖拽能力
    }

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [zoneRef]);

  return active;
}

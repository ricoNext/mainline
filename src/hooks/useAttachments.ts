import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { importAttachmentBytes, importAttachmentPaths } from "../daemon/api";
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
  state: "uploading" | "failed" | "ready";
  /** 就绪后的附件（路径相对工作目录） */
  attachment?: ChatAttachment;
  /** 粘贴的图片在上传前就能显示：本地对象 URL */
  previewUrl?: string;
  error?: string;
}

/** 上传来源：磁盘路径（选择器 / 拖拽），或粘贴进来的字节。失败时保留，便于单独重试。 */
type Source = { kind: "path"; path: string } | { kind: "bytes"; name: string; file: File };

function baseName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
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
          // 上传期间被移除：文件已经落进工作目录，但不进入待发列表（与「传完再点 ×」一致）
          if (!sources.current.has(id)) return;
          sources.current.delete(id);
          revokePreview(id);
          setItems((prev) =>
            prev.map((item) =>
              item.id === id
                ? { ...item, state: "ready", attachment: result, kind: result.kind, size: result.size ?? item.size, previewUrl: undefined }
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
      setItems((prev) => [...prev, { ...item, id, order: seq.current, state: "uploading" }]);
      if (projectId) enqueueUpload(id, projectId);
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

  /** 只重传这一个文件（失败的卡上的「重试」） */
  const retry = useCallback(
    (id: string) => {
      if (!projectId || !sources.current.has(id)) return;
      setItems((prev) => prev.map((item) => (item.id === id ? { ...item, state: "uploading", error: undefined } : item)));
      enqueueUpload(id, projectId);
    },
    [enqueueUpload, projectId],
  );

  /** 移除一张卡：未就绪的取消登记（已在上传中的会被丢弃结果），就绪的只从待发列表去掉 */
  const remove = useCallback(
    (id: string) => {
      sources.current.delete(id);
      revokePreview(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
    },
    [revokePreview],
  );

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

  // 拖拽进窗口的文件：与选择器一样按路径复制进工作目录
  const addPathsRef = useRef(addPaths);
  addPathsRef.current = addPaths;
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    try {
      getCurrentWebview()
        .onDragDropEvent((event) => {
          if (event.payload.type === "drop") addPathsRef.current(event.payload.paths);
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
  }, []);

  const uploading = items.some((item) => item.state === "uploading");
  const readyCount = items.filter((item) => item.state === "ready").length;

  return { items, addPaths, addFiles, retry, remove, consume, uploading, readyCount };
}

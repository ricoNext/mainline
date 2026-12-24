import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Icon } from "../../../icons";
import {
  prototypeProject,
  prototypeSource,
  type PrototypeFile,
  type PrototypeProject,
} from "../../../daemon/api";
import { buildCommentPreviewDocument, prototypeBaseHref } from "./prototypeBridge";

/**
 * 原型预览地址：用 asset 协议加载工作目录里的文件。
 *
 * `convertFileSrc` 会把整条路径编码成一段，相对引用（css / js / 图片）就解析不到同目录的文件。
 * 这里只编码开头的 `/`，其余路径段各自编码，相对引用才会落在同一目录下。
 * `revision` 作为查询参数：每轮产物变化后递增，迫使 iframe 重新加载最新文件。
 */
export function prototypeFrameSrc(absolutePath: string, revision: string | number): string {
  if (!absolutePath.startsWith("/")) return `${convertFileSrc(absolutePath)}?rev=${revision}`;
  const root = convertFileSrc("/"); // asset://localhost/%2F
  const rest = absolutePath.slice(1).split("/").map(encodeURIComponent).join("/");
  return `${root}${rest}?rev=${revision}`;
}

/** 原型项目状态；`version` 由跨文件 revision 与入口 mtime 拼成，变化即重新加载 */
export interface PrototypeProjectInfo extends PrototypeProject {
  version: string;
}

/** 入口文件信息（保留旧名称，供预览/构建/演示组件使用） */
export interface PrototypeArtifactInfo extends PrototypeFile {
  version: string;
}

/** 运行中轮询原型项目的间隔（毫秒）：每个写盘批次后尽快刷新构建预览 */
const POLL_MS = 400;

/**
 * 预览内容签名：排除截图附件（screenshot-*.png）、标记合成图（drawing-*.png）
 * 与评论附图（comment-image-*.png），它们落盘不应触发预览重载。
 */
function previewSignature(files: PrototypeFile[]): string {
  return files
    .filter(
      (file) =>
        !/^screenshot-.*\.png$/i.test(file.name) &&
        !/^drawing-.*\.png$/i.test(file.name) &&
        !/^comment-image-.*\.png$/i.test(file.name),
    )
    .map((file) => `${file.relativePath}:${file.size}:${file.mtimeMs}`)
    .join("\n");
}

/** 全部文件签名：用于判断文件列表是否需要更新（如新增截图）。 */
function filesSignature(files: PrototypeFile[]): string {
  return files.map((file) => `${file.relativePath}:${file.size}:${file.mtimeMs}`).join("\n");
}

/**
 * 原型项目的状态。返回值：
 * - `PrototypeProjectInfo`：已有文件，入口/文件列表可用；
 * - `null`：还没有原型文件；
 * - `undefined`：尚未读到（切换项目后的第一次读取）。
 *
 * 回合运行中按固定间隔轮询：任一文件出现或改写都会更新 `version`，
 * 构建预览据此实时重载；回合结束后停止轮询（由 `revision` 触发最后一次读取）。
 */
export function usePrototypeProject(
  projectId: string | null,
  revision: number,
  running: boolean,
  entryFile?: string | null,
  baseDir?: string | null,
): PrototypeProjectInfo | null | undefined {
  const baseKey = baseDir ?? "";
  const [entry, setEntry] = useState<{
    projectId: string;
    baseKey: string;
    project: PrototypeProjectInfo | null;
  } | null>(null);

  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    let timer: number | undefined;

    const load = () => {
      prototypeProject(projectId, entryFile)
        .then((record) => {
          if (!alive) return;
          const project: PrototypeProjectInfo | null =
            record && record.files.length > 0
              ? {
                  ...record,
                  version: `${record.revision}-${record.entry?.mtimeMs ?? 0}-${record.entry?.size ?? 0}`,
                }
              : null;
          setEntry((prev) => {
            const prevProject =
              prev && prev.projectId === projectId && prev.baseKey === baseKey ? prev.project : null;
            if (!prevProject && !project) {
              return prev && prev.projectId === projectId && prev.baseKey === baseKey
                ? prev
                : { projectId, baseKey, project };
            }
            let next = project;
            if (
              prevProject &&
              next &&
              prevProject.entry?.relativePath === next.entry?.relativePath &&
              previewSignature(prevProject.files) === previewSignature(next.files)
            ) {
              // 只有截图附件等非预览文件变化：沿用旧 version，避免预览 iframe 重新加载闪烁
              next = { ...next, version: prevProject.version };
            }
            if (
              prevProject &&
              next &&
              prevProject.version === next.version &&
              filesSignature(prevProject.files) === filesSignature(next.files)
            ) {
              return prev;
            }
            return { projectId, baseKey, project: next };
          });
        })
        .catch((err) => {
          console.error("[prototype] 读取原型信息失败：", err);
          if (!alive) return;
          setEntry((prev) =>
            prev && prev.projectId === projectId && prev.baseKey === baseKey
              ? prev
              : { projectId, baseKey, project: null },
          );
        });
    };

    load();
    if (running) timer = window.setInterval(load, POLL_MS);
    return () => {
      alive = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [projectId, revision, running, entryFile, baseKey]);

  return entry && entry.projectId === projectId && entry.baseKey === baseKey
    ? entry.project
    : undefined;
}

interface PrototypePreviewProps {
  path: string;
  revision: string | number;
  mobile: boolean;
  /** 所属项目与相对路径：提供时走 srcDoc 注入注释桥 */
  projectId?: string | null;
  relativePath?: string | null;
}

/** 原型预览：iframe 加载工作目录里的 HTML，原型内的按钮、链接、表单可以直接操作 */
export function PrototypePreview({
  path,
  revision,
  mobile,
  projectId,
  relativePath,
}: PrototypePreviewProps) {
  const [doc, setDoc] = useState<{ key: string; html: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const sourceKey = projectId && relativePath ? `${projectId}|${relativePath}|${revision}` : null;

  useEffect(() => {
    if (!projectId || !relativePath) {
      setDoc(null);
      setFailed(false);
      return;
    }
    let alive = true;
    setFailed(false);
    prototypeSource(projectId, relativePath)
      .then((source) => {
        if (!alive) return;
        if (source === null) {
          setFailed(true);
          return;
        }
        setDoc({
          key: `${projectId}|${relativePath}|${revision}`,
          html: buildCommentPreviewDocument(source, {
            baseHref: prototypeBaseHref(path),
            version: String(revision),
          }),
        });
      })
      .catch((err) => {
        console.error("[prototype] 读取预览源码失败：", err);
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [projectId, relativePath, revision, path]);

  const iframeClass = `block w-full border-0 bg-white ${mobile ? "h-[min(760px,82vh)]" : "h-[min(820px,80vh)]"}`;

  // 没有项目上下文、读取失败或还在加载时：退回直接加载 asset URL（无注释桥）
  if (!sourceKey || failed) {
    return (
      <iframe
        title="原型预览"
        src={prototypeFrameSrc(path, revision)}
        // 允许脚本与表单；同源仅限于 asset 地址本身，与应用窗口的 tauri 源不同
        sandbox="allow-scripts allow-forms allow-same-origin"
        className={iframeClass}
      />
    );
  }
  if (!doc || doc.key !== sourceKey) {
    return <div className={`flex items-center justify-center text-sm text-muted ${iframeClass}`}>正在加载预览…</div>;
  }
  return (
    <iframe
      title="原型预览"
      srcDoc={doc.html}
      // 允许脚本、表单与同源（与普通 asset 预览保持一致）；注释桥由宿主协议驱动
      sandbox="allow-scripts allow-forms allow-same-origin"
      className={iframeClass}
    />
  );
}

interface PrototypeCodeProps {
  projectId: string;
  /** 要查看的文件（相对路径）；缺省为入口 HTML */
  file?: string | null;
  revision: string | number;
  /** 用于展示的非文本文件信息（图片等） */
  fileInfo?: PrototypeFile | null;
}

/** 文件视图：HTML/CSS/JS 等显示源码，图片直接按 asset 地址展示 */
export function PrototypeCode({ projectId, file, revision, fileInfo }: PrototypeCodeProps) {
  const [state, setState] = useState<{ source: string | null; error: string | null } | null>(null);
  const isImage = fileInfo?.kind === "image";
  // 字体等二进制文件无法当文本读取，直接显示文件信息占位
  const isBinary = fileInfo?.kind === "font" || fileInfo?.kind === "binary";

  useEffect(() => {
    if (isImage || isBinary) {
      setState({ source: null, error: null });
      return;
    }
    let alive = true;
    setState(null);
    prototypeSource(projectId, file)
      .then((source) => {
        if (alive) setState({ source, error: null });
      })
      .catch((err) => {
        if (alive) setState({ source: null, error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
    };
  }, [projectId, file, revision, isImage, isBinary]);

  if (isImage && fileInfo) {
    return (
      <div className="flex flex-col items-center gap-3">
        <img
          src={prototypeFrameSrc(fileInfo.path, revision)}
          alt={fileInfo.name}
          className="max-h-[min(760px,78vh)] max-w-full rounded-lg border border-border-soft bg-[repeating-conic-gradient(#f3f4f6_0%_25%,#fff_0%_50%)] bg-[length:16px_16px] object-contain"
        />
        <p className="m-0 text-sm text-muted">
          {fileInfo.relativePath} · {fileInfo.mime} · {Math.max(1, Math.round(fileInfo.size / 1024))} KB
        </p>
      </div>
    );
  }

  if (isBinary && fileInfo) {
    return (
      <div
        data-testid="file-binary-view"
        className="flex max-w-md flex-col items-center gap-2 rounded-xl border border-border-soft bg-surface-warm px-6 py-8 text-center"
      >
        <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-white text-fg2 shadow-card">
          <Icon name="file-text" size={20} />
        </span>
        <p className="m-0 max-w-full truncate text-sm font-semibold text-fg" title={fileInfo.relativePath}>
          {fileInfo.name}
        </p>
        <p className="m-0 text-xs text-muted">
          {fileInfo.relativePath} · {fileInfo.mime} · {Math.max(1, Math.round(fileInfo.size / 1024))} KB
        </p>
        <p className="m-0 text-xs text-muted">该文件为二进制格式，暂不支持直接预览；可在对话中引用它。</p>
      </div>
    );
  }

  if (!state) return <p className="m-0 text-sm text-muted">正在读取源码…</p>;
  if (state.error) return <p className="m-0 text-sm text-danger">{state.error}</p>;
  return (
    <pre className="m-0 whitespace-pre-wrap break-all font-mono text-[12px] leading-[1.6] text-fg2">
      {state.source ?? ""}
    </pre>
  );
}

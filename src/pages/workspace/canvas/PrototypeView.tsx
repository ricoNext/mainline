import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { prototypeArtifact, prototypeSource, type PrototypeArtifact } from "../../../daemon/api";

/**
 * 原型预览地址：用 asset 协议加载工作目录里的 `index.html`。
 *
 * `convertFileSrc` 会把整条路径编码成一段，相对引用（css / js / 图片）就解析不到同目录的文件。
 * 这里只编码开头的 `/`，其余路径段各自编码，相对引用才会落在同一目录下。
 * `revision` 作为查询参数：每轮产物变化后递增，迫使 iframe 重新加载最新文件。
 */
export function prototypeFrameSrc(absolutePath: string, revision: string | number): string {
  // 非 POSIX 路径（Windows）退回标准写法
  if (!absolutePath.startsWith("/")) return `${convertFileSrc(absolutePath)}?rev=${revision}`;
  const root = convertFileSrc("/"); // asset://localhost/%2F
  const rest = absolutePath.slice(1).split("/").map(encodeURIComponent).join("/");
  return `${root}${rest}?rev=${revision}`;
}

/** 原型的当前文件信息；`version` 由 mtime 与大小拼成，变化即表示文件被改写 */
export interface PrototypeArtifactInfo extends PrototypeArtifact {
  version: string;
}

/** 运行中轮询原型文件的间隔（毫秒）：每个写盘批次后尽快刷新构建预览 */
const POLL_MS = 400;

/** 两次结果是否指同一份文件内容（路径、mtime、大小都没变） */
function sameArtifact(a: PrototypeArtifactInfo | null, b: PrototypeArtifactInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.path === b.path && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

/**
 * 项目原型入口的状态。返回值：
 * - `PrototypeArtifactInfo`：已生成，路径可用；
 * - `null`：还没有生成原型；
 * - `undefined`：尚未读到（切换项目后的第一次读取）。
 *
 * 回合运行中按固定间隔轮询：文件一出现或每次改写都会更新 `version`，
 * 构建预览据此实时重载；回合结束后停止轮询（由 `revision` 触发最后一次读取）。
 */
export function usePrototypeArtifact(
  projectId: string | null,
  revision: number,
  running: boolean,
): PrototypeArtifactInfo | null | undefined {
  const [entry, setEntry] = useState<{
    projectId: string;
    artifact: PrototypeArtifactInfo | null;
  } | null>(null);

  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    let timer: number | undefined;

    const load = () => {
      prototypeArtifact(projectId)
        .then((record) => {
          if (!alive) return;
          const artifact: PrototypeArtifactInfo | null = record
            ? { ...record, version: `${Math.round(record.mtimeMs)}-${record.size}` }
            : null;
          setEntry((prev) => {
            if (prev && prev.projectId === projectId && sameArtifact(prev.artifact, artifact)) {
              return prev;
            }
            return { projectId, artifact };
          });
        })
        .catch((err) => {
          console.error("[prototype] 读取原型信息失败：", err);
          if (!alive) return;
          setEntry((prev) =>
            prev && prev.projectId === projectId ? prev : { projectId, artifact: null },
          );
        });
    };

    load();
    if (running) timer = window.setInterval(load, POLL_MS);
    return () => {
      alive = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [projectId, revision, running]);

  // 只采用同一项目的结果：切换项目时先显示未读取状态，避免串用上一个项目的路径
  return entry && entry.projectId === projectId ? entry.artifact : undefined;
}

interface PrototypePreviewProps {
  path: string;
  revision: string | number;
  mobile: boolean;
}

/** 原型预览：iframe 加载工作目录里的 index.html，原型内的按钮、链接、表单可以直接操作 */
export function PrototypePreview({ path, revision, mobile }: PrototypePreviewProps) {
  return (
    <iframe
      title="原型预览"
      src={prototypeFrameSrc(path, revision)}
      // 允许脚本与表单；同源仅限于 asset 地址本身，与应用窗口的 tauri 源不同
      sandbox="allow-scripts allow-forms allow-same-origin"
      className={`block w-full border-0 bg-white ${mobile ? "h-[min(760px,82vh)]" : "h-[min(820px,80vh)]"}`}
    />
  );
}

interface PrototypeCodeProps {
  projectId: string;
  revision: string | number;
}

/** 代码视图：显示 index.html 的源码；读取失败时显示原因 */
export function PrototypeCode({ projectId, revision }: PrototypeCodeProps) {
  const [state, setState] = useState<{ source: string | null; error: string | null } | null>(null);

  useEffect(() => {
    let alive = true;
    prototypeSource(projectId)
      .then((source) => {
        if (alive) setState({ source, error: null });
      })
      .catch((err) => {
        if (alive) setState({ source: null, error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
    };
  }, [projectId, revision]);

  if (!state) return <p className="m-0 text-sm text-muted">正在读取源码…</p>;
  if (state.error) return <p className="m-0 text-sm text-danger">{state.error}</p>;
  return (
    <pre className="m-0 whitespace-pre-wrap break-all font-mono text-[12px] leading-[1.6] text-fg2">
      {state.source ?? ""}
    </pre>
  );
}

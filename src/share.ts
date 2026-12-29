import { invoke } from "@tauri-apps/api/core";

export type PublicShareStatus = "none" | "active" | "stopped";
export type ShareFreshness = "current" | "outdated" | "unknown";

/** Rust `public_share_state` / 发布 / 停止命令的返回值 */
export interface PublicShareState {
  status: PublicShareStatus;
  slug: string | null;
  url: string | null;
  version: number;
  publishedAt: number | null;
  entryPath: string | null;
  freshness: ShareFreshness;
  /** 服务端不可达时沿用的本地缓存记录 */
  stale: boolean;
}

/** 入口冲突详情（Rust `EntryIndexConflict` 的镜像） */
export interface EntryIndexConflictReferrer {
  file: string;
  reference: string;
  attribute: string;
  line?: number;
  replacement: string;
}

export interface EntryIndexConflictDetails {
  path: string;
  entryPath: string;
  referencedFrom: string;
  referrers: EntryIndexConflictReferrer[];
  suggestedName: string;
  agentPrompt: string;
}

/** Rust `ShareCommandError` 的镜像 */
export interface ShareCommandErrorShape {
  code: string;
  message: string;
  data?: unknown;
  retryable: boolean;
}

export class ShareError extends Error {
  code: string;
  data: unknown;
  retryable: boolean;

  constructor(shape: ShareCommandErrorShape) {
    super(shape.message);
    this.name = "ShareError";
    this.code = shape.code;
    this.data = shape.data;
    this.retryable = shape.retryable;
  }
}

function isShareErrorShape(value: unknown): value is ShareCommandErrorShape {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ShareCommandErrorShape>;
  return typeof candidate.code === "string" && typeof candidate.message === "string";
}

export function toShareError(error: unknown): ShareError {
  if (error instanceof ShareError) return error;
  if (isShareErrorShape(error)) {
    return new ShareError({
      code: error.code,
      message: error.message,
      data: error.data,
      retryable: error.retryable !== false,
    });
  }
  if (typeof error === "string") {
    return new ShareError({ code: "PUBLISH_FILE_FAILED", message: error, retryable: true });
  }
  if (error instanceof Error) {
    return new ShareError({ code: "PUBLISH_FILE_FAILED", message: error.message, retryable: true });
  }
  return new ShareError({ code: "PUBLISH_FILE_FAILED", message: "操作失败，请稍后重试。", retryable: true });
}

/** 把错误码映射成面板内展示的中文文案（不直接暴露服务端内部错误文本）。 */
export function shareFailureMessage(error: ShareError): string {
  switch (error.code) {
    case "PUBLISH_FILE_SIGN_IN_REQUIRED":
      return "无法验证登录状态，请重新登录。";
    case "PUBLISH_FILE_ACCESS_DENIED":
      return "没有执行此分享操作的权限。";
    case "PUBLISH_FILE_TOO_LARGE":
      return "内容超过服务端分享容量上限，请减少文件大小后重试。";
    case "PUBLISH_FILE_CONTENT_UNAVAILABLE":
      return "部分上传文件缺失或内容校验失败，请重试。";
    case "PUBLISH_FILE_CONFLICT":
      return "分享版本或上传状态已变化，请刷新分享面板后重试。";
    case "PUBLISH_FILE_CONNECTION_FAILED":
      return "连接失败或超时。请检查网络及分享状态后再重试。";
    case "PUBLISH_FILE_UNCONFIRMED":
    case "UNPUBLISH_FILE_UNCONFIRMED":
      return "无法确认分享结果，请先检查分享状态，避免重复发布。";
    case "PUBLISH_FILE_SERVICE_REJECTED":
      return "分享服务拒绝了请求，请检查账号及分享状态。";
    case "PUBLISH_FILE_LOCAL_SESSION_FAILED":
      return "本地分享准备失败，请检查客户端配置。";
    case "PUBLISH_FILE_FAILED":
      return "生成分享链接失败，请稍后重试。";
    case "SHARE_STATE_UNAVAILABLE":
      return "无法完成分享检查，请重试。";
    case "UNPUBLISH_FILE_FAILED":
      return "停止分享失败，请稍后重试。";
    case "PUBLIC_SHARE_NOT_FOUND":
      return "没有找到分享链接，请刷新分享面板后重试。";
    case "SHARE_STOPPED_RESUME_REQUIRED":
      return "该链接已停止分享，请重新开启链接。";
    case "PUBLISH_FILE_ENTRY_INDEX_CONFLICT": {
      const conflict = entryIndexConflictOf(error);
      if (conflict) {
        return `「${conflict.referencedFrom}」引用了项目根目录的 index.html，它与分享页面的发布位置冲突。请把该 index.html 改名（如 ${conflict.suggestedName}）并更新引用，或直接分享 index.html。`;
      }
      return "入口页面引用了项目根目录的 index.html，与分享页面发布位置冲突。";
    }
    default:
      return "生成分享链接失败，请稍后重试。";
  }
}

export function entryIndexConflictOf(error: ShareError): EntryIndexConflictDetails | null {
  if (error.code !== "PUBLISH_FILE_ENTRY_INDEX_CONFLICT") return null;
  const data = error.data;
  if (!data || typeof data !== "object") return null;
  const candidate = data as Partial<EntryIndexConflictDetails>;
  if (
    typeof candidate.referencedFrom !== "string" ||
    typeof candidate.suggestedName !== "string" ||
    typeof candidate.agentPrompt !== "string"
  ) {
    return null;
  }
  return {
    path: typeof candidate.path === "string" ? candidate.path : "index.html",
    entryPath: typeof candidate.entryPath === "string" ? candidate.entryPath : "",
    referencedFrom: candidate.referencedFrom,
    referrers: Array.isArray(candidate.referrers) ? candidate.referrers : [],
    suggestedName: candidate.suggestedName,
    agentPrompt: candidate.agentPrompt,
  };
}

export function publicShareState(projectId: string, filePath: string): Promise<PublicShareState> {
  return invoke<PublicShareState>("public_share_state", { projectId, filePath }).catch((error) => {
    throw toShareError(error);
  });
}

export function publicShareFreshness(
  projectId: string,
  filePath: string,
): Promise<{ freshness: ShareFreshness }> {
  return invoke<{ freshness: ShareFreshness }>("public_share_freshness", { projectId, filePath }).catch(
    (error) => {
      throw toShareError(error);
    },
  );
}

export function publicSharePublish(
  projectId: string,
  filePath: string,
  mode?: "resume",
): Promise<PublicShareState> {
  return invoke<PublicShareState>("public_share_publish", {
    projectId,
    filePath,
    mode: mode ?? null,
  }).catch((error) => {
    throw toShareError(error);
  });
}

export function publicShareStop(
  projectId: string,
  filePath: string,
  slug: string,
): Promise<PublicShareState> {
  return invoke<PublicShareState>("public_share_stop", { projectId, filePath, slug }).catch(
    (error) => {
      throw toShareError(error);
    },
  );
}

/** 时间进度条：只表示等待时间，不代表已上传字节；只有成功才能到 1。 */
export function boundedPublishProgress(elapsedMs: number, completed = false): number {
  if (completed) return 1;
  const elapsed = Number.isNaN(elapsedMs) ? 0 : Math.max(0, elapsedMs);
  return Math.min(0.9, 0.9 * (1 - Math.exp(-elapsed / 5000)));
}

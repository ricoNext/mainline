import { useCallback, useEffect, useState } from "react";
import {
  deletePreviewComment,
  listPreviewComments,
  savePreviewComment,
  setPreviewCommentStatus,
} from "../../../daemon/api";
import { COMMENT_STATUS_EVENT, type CommentStatusDetail } from "../../../comments";
import type { PreviewComment, PreviewCommentInput, PreviewCommentStatus } from "../../../types";

/** 当前项目 + 文件的原型注释列表与读写；切项目或文件时自动重新加载。 */
export function usePreviewComments(projectId: string | null, filePath: string | null) {
  const [comments, setComments] = useState<PreviewComment[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setComments([]);
    if (!projectId || !filePath) return;
    let alive = true;
    setLoading(true);
    listPreviewComments(projectId, filePath)
      .then((list) => {
        if (alive) setComments(list);
      })
      .catch((err) => {
        console.error("[comments] 读取评论失败：", err);
        if (alive) setComments([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [projectId, filePath]);

  // 发送任务开始 / 成功 / 失败时同步本地状态，画布与侧栏只展示 open 评论
  useEffect(() => {
    if (!projectId) return;
    function onStatus(event: Event) {
      const detail = (event as CustomEvent<CommentStatusDetail | undefined>).detail;
      if (!detail || detail.projectId !== projectId || detail.ids.length === 0) return;
      const ids = new Set(detail.ids);
      setComments((prev) =>
        prev.map((comment) =>
          ids.has(comment.id)
            ? { ...comment, status: detail.status, updatedAt: Date.now() }
            : comment,
        ),
      );
    }
    window.addEventListener(COMMENT_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(COMMENT_STATUS_EVENT, onStatus);
  }, [projectId]);

  const save = useCallback(
    async (input: PreviewCommentInput): Promise<PreviewComment> => {
      if (!projectId) throw new Error("没有当前项目");
      const saved = await savePreviewComment(projectId, input);
      setComments((prev) => {
        const exists = prev.some((item) => item.id === saved.id);
        const next = exists ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev];
        return next.sort((a, b) => b.sortKey - a.sortKey);
      });
      return saved;
    },
    [projectId],
  );

  const remove = useCallback(
    async (id: string) => {
      if (!projectId) throw new Error("没有当前项目");
      await deletePreviewComment(projectId, id);
      setComments((prev) => prev.filter((item) => item.id !== id));
    },
    [projectId],
  );

  const setStatus = useCallback(
    async (id: string, status: PreviewCommentStatus) => {
      if (!projectId) throw new Error("没有当前项目");
      const ok = await setPreviewCommentStatus(projectId, id, status);
      if (!ok) return;
      setComments((prev) =>
        prev.map((item) => (item.id === id ? { ...item, status, updatedAt: Date.now() } : item)),
      );
    },
    [projectId],
  );

  return { comments, loading, save, remove, setStatus };
}

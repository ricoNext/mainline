import { useEffect, useMemo, useState } from "react";
import { Icon } from "../../../icons";
import { canDeletePreviewComment, commentAuthor } from "../../../comments";
import type { LocalUserProfile, PreviewComment } from "../../../types";
import { CommentSavedAttachments } from "./CommentAttachments";

interface CommentSidePanelProps {
  projectId: string;
  projectName: string;
  filePath: string;
  comments: PreviewComment[];
  /** 当前本地用户档案：用于权限预留判断 */
  profile?: LocalUserProfile | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (comment: PreviewComment) => void;
  onSend: (comment: PreviewComment) => void;
  /** 批量发送所选评论到对话输入区 */
  onSendMany?: (comments: PreviewComment[]) => void;
  /** 新建整页评论（未选中画布目标时） */
  onCreate?: (note: string) => Promise<boolean>;
  onClose: () => void;
}

function formatTime(value: number): string {
  try {
    return new Date(value).toLocaleString("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

/** 右侧评论列表：查看当前 HTML 上的 open 评论，可多选发送、新建整页评论或删除。 */
export function CommentSidePanel({
  projectId,
  projectName,
  filePath,
  comments,
  profile,
  selectedId,
  onSelect,
  onDelete,
  onSend,
  onSendMany,
  onCreate,
  onClose,
}: CommentSidePanelProps) {
  const openComments = useMemo(
    () => comments.filter((comment) => comment.status === "open"),
    [comments],
  );
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState("");
  const [creating, setCreating] = useState(false);

  // 评论被删除 / 状态变化后，清掉已经不存在的勾选
  useEffect(() => {
    setCheckedIds((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(openComments.map((comment) => comment.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (alive.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [openComments]);

  const allChecked = openComments.length > 0 && openComments.every((comment) => checkedIds.has(comment.id));
  const checkedComments = openComments.filter((comment) => checkedIds.has(comment.id));

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setCheckedIds(allChecked ? new Set() : new Set(openComments.map((comment) => comment.id)));
  };

  const sendChecked = () => {
    if (checkedComments.length === 0) return;
    if (onSendMany) onSendMany(checkedComments);
    else checkedComments.forEach((comment) => onSend(comment));
    setCheckedIds(new Set());
  };

  const submitCreate = async () => {
    const note = draft.trim();
    if (!note || !onCreate || creating) return;
    setCreating(true);
    try {
      const ok = await onCreate(note);
      if (ok) setDraft("");
    } finally {
      setCreating(false);
    }
  };

  return (
    <aside
      data-testid="comment-side-panel"
      aria-label="原型评论"
      className="flex w-[288px] flex-none flex-col border-l border-border-soft bg-white"
    >
      <div className="flex flex-none items-center gap-2 border-b border-border-soft px-3 py-2.5">
        <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <Icon name="chat" size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 truncate text-sm font-semibold text-fg">评论</p>
          <p className="m-0 truncate text-[11px] text-muted" title={`${projectName} · ${filePath}`}>
            {filePath} · {openComments.length} 条
          </p>
        </div>
        <button
          type="button"
          aria-label="关闭评论面板"
          title="关闭"
          onClick={onClose}
          className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border-0 bg-transparent text-muted hover:bg-surface-warm hover:text-fg"
        >
          <Icon name="x" size={14} />
        </button>
      </div>

      {openComments.length > 0 ? (
        <div className="flex flex-none items-center gap-2 border-b border-border-soft px-3 py-1.5 text-[11px] text-muted">
          <label className="inline-flex select-none items-center gap-1.5">
            <input
              type="checkbox"
              checked={allChecked}
              onChange={toggleAll}
              className="h-3.5 w-3.5 accent-[#1677ff]"
            />
            全选
          </label>
          <span className="min-w-0 flex-1 truncate">点击评论可定位到画布</span>
        </div>
      ) : null}

      {openComments.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-muted">
          <Icon name="comment-plus" size={22} className="text-meta" />
          <p className="m-0">打开工具栏的「注释」，点击预览里的元素或任意空白位置即可添加评论。</p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
          {openComments.map((comment) => {
            const active = comment.id === selectedId;
            const checked = checkedIds.has(comment.id);
            const author = commentAuthor(comment);
            const canDelete = canDeletePreviewComment(comment, profile);
            return (
              <div
                key={comment.id}
                data-testid={`comment-card-${comment.id}`}
                className={`rounded-xl border bg-white p-2.5 transition-colors ${
                  active ? "border-accent shadow-[0_0_0_2px_rgba(26,115,232,0.12)]" : "border-border-soft"
                }`}
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    aria-label={`选择评论 ${comment.pinSeq}`}
                    checked={checked}
                    onChange={() => toggleChecked(comment.id)}
                    className="mt-1 h-3.5 w-3.5 flex-none accent-[#1677ff]"
                  />
                  <button
                    type="button"
                    onClick={() => onSelect(comment.id)}
                    className="flex min-w-0 flex-1 items-start gap-2 border-0 bg-transparent p-0 text-left"
                  >
                    <span className="inline-flex h-5 min-w-5 flex-none items-center justify-center rounded-[50%_50%_50%_4px] bg-[#1677ff] px-1.5 text-[11px] font-semibold text-white">
                      {comment.pinSeq}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-fg">{comment.label}</span>
                      {comment.note ? (
                        <span className="mt-1 line-clamp-6 block whitespace-pre-wrap break-words text-xs leading-[1.5] text-fg2">
                          {comment.note}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </div>
                <CommentSavedAttachments
                  projectId={projectId}
                  attachments={comment.attachments}
                  size="md"
                />
                {comment.text ? (
                  <p className="m-0 mt-1.5 truncate text-[11px] text-muted" title={comment.text}>
                    元素文字：{comment.text}
                  </p>
                ) : null}
                <div className="mt-2 flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    title={author.name}
                    className="inline-flex h-4 w-4 flex-none items-center justify-center rounded-full text-[9px] font-semibold text-white"
                    style={{ background: author.color }}
                  >
                    {author.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="max-w-[72px] truncate text-[10px] font-medium text-fg2" title={author.name}>
                    {author.name}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[10px] text-meta">{formatTime(comment.createdAt)}</span>
                  <button
                    type="button"
                    onClick={() => onSend(comment)}
                    title="发送到对话输入区"
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-border-soft bg-white px-2 text-[11px] font-medium text-fg2 hover:border-border-strong hover:bg-surface-warm"
                  >
                    <Icon name="send" size={12} />
                    发送到对话
                  </button>
                  {canDelete ? (
                    <button
                      type="button"
                      aria-label={`删除评论 ${comment.pinSeq}`}
                      title="删除评论"
                      onClick={() => onDelete(comment)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-muted hover:bg-surface-warm hover:text-danger"
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {checkedComments.length > 0 ? (
        <div className="flex flex-none items-center gap-2 border-t border-border-soft bg-surface-warm px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[11px] text-fg2">已选 {checkedComments.length} 条</span>
          <button
            type="button"
            onClick={() => setCheckedIds(new Set())}
            className="inline-flex h-7 items-center rounded-lg border-0 bg-transparent px-2 text-[11px] text-muted hover:bg-white hover:text-fg"
          >
            清除
          </button>
          <button
            type="button"
            onClick={sendChecked}
            className="inline-flex h-7 items-center gap-1 rounded-lg border-0 bg-accent px-2.5 text-[11px] font-semibold text-white hover:brightness-95"
          >
            <Icon name="send" size={12} />
            发送到对话
          </button>
        </div>
      ) : null}

      {onCreate ? (
        <div className="flex flex-none flex-col gap-1.5 border-t border-border-soft p-2.5">
          <textarea
            value={draft}
            rows={2}
            maxLength={2000}
            placeholder="评论整页…"
            aria-label="新建整页评论"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void submitCreate();
              }
            }}
            className="w-full resize-none rounded-lg border border-border-soft bg-white px-2.5 py-2 text-xs leading-[1.5] text-fg outline-none placeholder:text-meta focus:border-accent"
          />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void submitCreate()}
              disabled={!draft.trim() || creating}
              className="inline-flex h-7 items-center rounded-lg border-0 bg-accent px-3 text-[11px] font-semibold text-white hover:brightness-95 disabled:cursor-default disabled:opacity-50"
            >
              {creating ? "保存中…" : "保存评论"}
            </button>
          </div>
        </div>
      ) : null}
    </aside>
  );
}

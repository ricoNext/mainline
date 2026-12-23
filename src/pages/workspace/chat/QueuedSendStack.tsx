import { useState, type CSSProperties } from "react";
import { Icon } from "../../../icons";
import type { QueuedSend } from "../../../types";

interface QueuedSendStackProps {
  items: QueuedSend[];
  /** 引导对话：把这条追加到正在运行的回合（无法引导时停止后重发） */
  onSendNow: (id: string) => void;
  /** 编辑：取回输入框并移出队列 */
  onEdit: (item: QueuedSend) => void;
  /** 移除这一条排队消息 */
  onRemove: (id: string) => void;
}

function summarize(item: QueuedSend): string {
  const text = item.text.replace(/\s+/g, " ").trim();
  if (text) return text;
  return item.attachments.length > 0 ? `仅附件（${item.attachments.length}）` : "（空消息）";
}

/**
 * 排队发送堆栈（C-12）：生成中追加的消息排成叠卡，默认最多露出 3 张，
 * 悬停或聚焦展开成列表（超过 5 条可滚动）。每行可「引导对话」/「编辑」/「移除」。
 */
export function QueuedSendStack({ items, onSendNow, onEdit, onRemove }: QueuedSendStackProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  if (items.length === 0) return null;
  const expanded = hovered || focused;
  const preview = Math.min(items.length, 3);
  const collapsedHeight = 36 + (preview - 1) * 10;
  const expandedHeight = Math.min(items.length * 40, 220);
  const style = {
    height: expanded ? expandedHeight : collapsedHeight,
    "--queue-column-height": `${items.length * 40}px`,
  } as CSSProperties;

  return (
    <div
      className={`chat-queue${expanded ? " is-expanded" : ""}`}
      style={style}
      data-testid="chat-queued-send-strip"
      data-expanded={expanded}
      role="region"
      aria-label={`待发送队列，${items.length} 条`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div className="chat-queue-column">
        {items.map((item, index) => {
          const depth = items.length - 1 - index;
          const hidden = !expanded && depth > 0;
          return (
            <div
              key={item.id}
              className="chat-queue-banner"
              data-testid="queued-send-banner"
              data-depth={depth}
              data-depth-preview={Math.min(depth, 3)}
              data-overflow={depth > 2 ? "true" : "false"}
              aria-hidden={hidden || undefined}
              style={{ zIndex: depth === 0 ? 10 : Math.max(1, 10 - depth) }}
            >
              <div className="chat-queue-main">
                <span className="chat-queue-title" title={item.text || undefined}>
                  {summarize(item)}
                </span>
                {item.attachments.length > 0 && (
                  <span className="chat-queue-attachments" title={`${item.attachments.length} 个附件`}>
                    <Icon name="attach" size={11} />
                    {item.attachments.length}
                  </span>
                )}
              </div>
              <div className="chat-queue-actions">
                <button
                  type="button"
                  className="chat-queue-action chat-queue-action-steer"
                  data-testid="chat-queued-send-steer"
                  aria-label="引导对话"
                  title="引导对话：把这条追加到正在运行的回合"
                  onClick={() => onSendNow(item.id)}
                >
                  <Icon name="arrow-up" size={13} />
                  <span>引导对话</span>
                </button>
                <button
                  type="button"
                  className="chat-queue-action"
                  data-testid="chat-queued-send-edit"
                  aria-label="编辑排队消息"
                  title="编辑"
                  onClick={() => onEdit(item)}
                >
                  <Icon name="pen" size={13} />
                </button>
                <button
                  type="button"
                  className="chat-queue-action"
                  data-testid="chat-queued-send-remove"
                  aria-label="移除排队消息"
                  title="移除"
                  onClick={() => onRemove(item.id)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

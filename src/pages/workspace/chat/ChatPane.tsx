import { useEffect, useRef, useState, type ClipboardEvent, type RefObject } from "react";
import { AgentPicker, type AgentControl } from "../../../components/AgentPicker";
import {
  COMMENT_DRAFT_EVENT,
  PREVIEW_ANNOTATION_EVENT,
  PROMPT_APPEND_EVENT,
  annotationUploadName,
  buildVisualAnnotationAttachment,
  type AnnotationEventDetail,
  type CommentDraftDetail,
  type PromptAppendDetail,
} from "../../../comments";
import { importAttachmentBytes, prototypeProject, type PrototypeFile } from "../../../daemon/api";
import { composeQuotedPrompt, normalizeQuoteText } from "../../../quoteText";
import { pickAttachmentPaths } from "../../../daemon/dialog";
import {
  readClipboardImageFiles,
  useAttachmentFileEvents,
  useContextAttachmentEvents,
  useAttachmentDrop,
  useAttachments,
  withActiveFileContext,
} from "../../../hooks/useAttachments";
import { Icon } from "../../../icons";
import type {
  ChatAttachment,
  ChatCommentAttachment,
  ChatMessage,
  ChatMessageFeedbackChange,
  ChatMode,
  ChatQuote,
  QueuedSend,
} from "../../../types";
import { ThinkingOrb } from "../canvas/ThinkingOrb";
import { ActiveFileChip, AttachmentTray } from "./Attachments";
import { ComposerPlusMenu } from "./ComposerPlusMenu";
import { MessageList } from "./MessageList";
import { QueuedSendStack } from "./QueuedSendStack";
import { QuoteSelectionBar } from "./QuoteSelectionBar";
import { QuotedRefs } from "./QuotedRefs";
import { WelcomeHome, type StartProjectHandler } from "./WelcomeHome";
import type { WorkingDirControl } from "./WorkingDirPicker";

interface ChatPaneProps {
  /** 当前项目 id（欢迎区用它作为 key，切换项目时清空输入） */
  projectId: string | null;
  messages: ChatMessage[];
  thinking: boolean;
  /** 模型正在思考（收到思考事件后为真） */
  reasoning: boolean;
  /** 新建草稿且尚无消息：展示欢迎区，而不是对话流 + 输入框 */
  fresh: boolean;
  /** 是否允许发送（生成中为 false） */
  canSend: boolean;
  /** 生成中：输入区把发送按钮换成停止按钮 */
  busy: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** 已有项目：发送文字与已就绪的附件（附件已复制进工作目录）；返回是否受理 */
  onSend: (
    text: string,
    attachments: ChatAttachment[],
    commentAttachments?: ChatCommentAttachment[],
  ) => Promise<boolean>;
  /** 生成期间排队发送：把标注消息放进队列 */
  onQueue: (
    text: string,
    attachments: ChatAttachment[],
    commentAttachments: ChatCommentAttachment[],
  ) => void;
  /** 尚无项目：首次发送时才创建项目 */
  onStartProject: StartProjectHandler;
  onStop: () => void;
  /** 重试上一轮失败的回合（错误卡片上的「重试」） */
  onRetry: () => void;
  /** 提交澄清问题表单的答案：作为下一条用户消息发送 */
  onSubmitQuestionForm: (text: string) => Promise<boolean>;
  /** 生成期间排队等待发送的消息（C-12） */
  queued: QueuedSend[];
  /** 从队列移除一条 */
  onRemoveQueued: (id: string) => void;
  /** 引导对话：把这一条追加到正在运行的回合（无法引导时中断后优先发送） */
  onSendQueuedNow: (id: string) => void;
  notify: (message: string) => void;
  /** 供应商 / 模型 / 推理强度控件（欢迎区与输入区共用同一份） */
  agentControl: AgentControl;
  /** 项目的工作目录（欢迎区与输入区共用） */
  workingDir: WorkingDirControl;
  /** 发送模式（普通对话 / 原型），欢迎区与输入区共用 */
  chatMode: ChatMode;
  onChatModeChange: (mode: ChatMode) => void;
  /** 是否选中网站复刻（欢迎区模式选择） */
  webClone: boolean;
  onWebCloneChange: (selected: boolean) => void;
  /** 文件查看器当前打开的文件（C-40）：自动作为下一条消息的上下文附件 */
  activeFileContext?: ChatAttachment | null;
  /** 点击已发送附件卡打开项目文件（C-37） */
  onOpenFile?: (path: string) => void;
  /** 重试发送失败的用户消息（C-45） */
  onResendFailed?: (message: ChatMessage) => void;
  /** 保存助手回复完成行的赞 / 踩反馈（C-19） */
  onFeedback?: (message: ChatMessage, change: ChatMessageFeedbackChange | null) => void;
}

/** 对话栏：布局组件，自身不持有状态 */
export function ChatPane({
  projectId,
  messages,
  thinking,
  reasoning,
  fresh,
  canSend,
  busy,
  textareaRef,
  onSend,
  onQueue,
  onStartProject,
  onStop,
  onRetry,
  onSubmitQuestionForm,
  queued,
  onRemoveQueued,
  onSendQueuedNow,
  notify,
  agentControl,
  workingDir,
  chatMode,
  onChatModeChange,
  webClone,
  onWebCloneChange,
  activeFileContext = null,
  onOpenFile,
  onResendFailed,
  onFeedback,
}: ChatPaneProps) {
  // 正文选区引用（C-11）：选中的文字留在输入区引用列表里，发送时折成 Markdown 引用块
  const [quotes, setQuotes] = useState<ChatQuote[]>([]);
  const quoteSeqRef = useRef(0);
  useEffect(() => {
    setQuotes([]);
  }, [projectId]);
  const addQuote = (raw: string) => {
    const text = normalizeQuoteText(raw);
    if (text.length < 2) return;
    if (quotes.some((quote) => quote.text === text)) {
      notify("这段文字已经在引用里了");
      return;
    }
    setQuotes((prev) => {
      if (prev.some((quote) => quote.text === text)) return prev;
      return [...prev, { id: `quote-${Date.now()}-${++quoteSeqRef.current}`, text }];
    });
  };
  const restoreQuotes = (restored: ChatQuote[]) => {
    setQuotes((prev) => {
      const missing = restored.filter(
        (quote) => !prev.some((candidate) => candidate.text === quote.text),
      );
      return missing.length > 0 ? [...missing, ...prev] : prev;
    });
  };

  return (
    <section
      aria-label="项目工作区"
      className="flex min-w-0 flex-[1_1_0px] flex-col bg-white"
    >
      <QuoteSelectionBar onQuote={addQuote} />
      <div id="chatPane" className="flex min-h-0 flex-[1_1_0px] flex-col">
        {fresh ? (
          <WelcomeHome
            key={projectId ?? "none"}
            projectId={projectId}
            canSend={canSend}
            agentControl={agentControl}
            workingDir={workingDir}
            onSend={onSend}
            onStartProject={onStartProject}
            notify={notify}
            chatMode={chatMode}
            onChatModeChange={onChatModeChange}
            webClone={webClone}
            onWebCloneChange={onWebCloneChange}
            activeFileContext={activeFileContext}
          />
        ) : (
          <>
            <MessageList
              messages={messages}
              thinking={thinking}
              reasoning={reasoning}
              resetKey={projectId}
              projectId={projectId}
              agent={agentControl.agent}
              busy={busy}
              onRetry={onRetry}
              onSubmitQuestionForm={onSubmitQuestionForm}
              onOpenFile={onOpenFile}
              onResendFailed={onResendFailed}
              onFeedback={onFeedback}
            />
            <PromptComposer
              key={projectId ?? "none"}
              projectId={projectId}
              canSend={canSend}
              busy={busy}
              textareaRef={textareaRef}
              onSend={onSend}
              onQueue={onQueue}
              onStop={onStop}
              quotes={quotes}
              onClearQuotes={() => setQuotes([])}
              onRestoreQuotes={restoreQuotes}
              queued={queued}
              onRemoveQueued={onRemoveQueued}
              onSendQueuedNow={onSendQueuedNow}
              agentControl={agentControl}
              workingDir={workingDir}
              notify={notify}
              activeFileContext={activeFileContext}
            />
          </>
        )}
      </div>
    </section>
  );
}

interface PromptComposerProps {
  projectId: string | null;
  canSend: boolean;
  busy: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (
    text: string,
    attachments: ChatAttachment[],
    commentAttachments?: ChatCommentAttachment[],
  ) => Promise<boolean>;
  onQueue: (
    text: string,
    attachments: ChatAttachment[],
    commentAttachments: ChatCommentAttachment[],
  ) => void;
  onStop: () => void;
  quotes: ChatQuote[];
  onClearQuotes: () => void;
  onRestoreQuotes: (quotes: ChatQuote[]) => void;
  queued: QueuedSend[];
  onRemoveQueued: (id: string) => void;
  onSendQueuedNow: (id: string) => void;
  agentControl: AgentControl;
  workingDir: WorkingDirControl;
  notify: (message: string) => void;
  activeFileContext?: ChatAttachment | null;
}

/** 输入区：输入内容只属于输入框本身，因此由它自己持有 */
function PromptComposer({
  projectId,
  canSend,
  busy,
  textareaRef,
  onSend,
  onQueue,
  onStop,
  quotes,
  onClearQuotes,
  onRestoreQuotes,
  queued,
  onRemoveQueued,
  onSendQueuedNow,
  agentControl,
  workingDir,
  notify,
  activeFileContext = null,
}: PromptComposerProps) {
  const [prompt, setPrompt] = useState("");
  const [commentAttachments, setCommentAttachments] = useState<ChatCommentAttachment[]>([]);
  const staging = useAttachments(projectId);
  // 标记上传附件的顺序号：从现有托盘附件之后接着排，避免与已暂存附件冲突
  const annotationOrderRef = useRef(0);
  // 画布上的原型注释「发送到对话」：放进当前输入区，等待用户补充说明后一起发送
  useEffect(() => {
    const onCommentDraft = (event: Event) => {
      const detail = (event as CustomEvent<CommentDraftDetail | undefined>).detail;
      if (!detail?.comment) return;
      if (detail.projectId && detail.projectId !== projectId) return;
      setCommentAttachments((prev) =>
        prev.some((item) => item.id === detail.comment.id)
          ? prev
          : [...prev, { ...detail.comment, order: prev.length }],
      );
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    };
    window.addEventListener(COMMENT_DRAFT_EVENT, onCommentDraft);
    return () => window.removeEventListener(COMMENT_DRAFT_EVENT, onCommentDraft);
  }, [projectId, textareaRef]);
  // 标记（Draw）「发送到输入框」：把标注说明追加到输入框正文，与评论 chip 一起作为下一条消息
  useEffect(() => {
    const onPromptAppend = (event: Event) => {
      const detail = (event as CustomEvent<PromptAppendDetail | undefined>).detail;
      if (!detail?.text) return;
      if (detail.projectId && detail.projectId !== projectId) return;
      setPrompt((prev) => {
        if (!prev.trim()) return detail.text;
        return prev.endsWith("\n") ? `${prev}${detail.text}` : `${prev}\n${detail.text}`;
      });
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    };
    window.addEventListener(PROMPT_APPEND_EVENT, onPromptAppend);
    return () => window.removeEventListener(PROMPT_APPEND_EVENT, onPromptAppend);
  }, [projectId, textareaRef]);
  // 文件树「添加到对话上下文」按钮把文件放进当前输入区的托盘（C-40）
  useContextAttachmentEvents(projectId, staging.restore);
  // 预览工具栏「截图发送到对话输入框」：本地截图文件走与粘贴图片相同的上传与托盘流程
  useAttachmentFileEvents(projectId, staging.addFiles, textareaRef);
  // @ 引用项目文件（C-11）：列出工作目录里的文件，选中后插入 `@path` 并作为附件随消息发出
  const [projectFiles, setProjectFiles] = useState<PrototypeFile[]>([]);
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const refreshProjectFiles = () => {
    if (!projectId) {
      setProjectFiles([]);
      return;
    }
    void prototypeProject(projectId)
      .then((result) => setProjectFiles(result.files))
      .catch(() => setProjectFiles([]));
  };
  useEffect(() => {
    refreshProjectFiles();
    // 切换项目时清空输入与引用状态（PromptComposer 本身按 projectId key 重挂）
  }, [projectId]);
  useEffect(() => {
    if (mention) refreshProjectFiles();
    // 只在 @ 弹层打开时刷新；每次键入查询不重复扫描文件
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mention !== null]);
  // 输入区本身是拖入的落点：只有落在它上面才接收，悬停时高亮
  const zoneRef = useRef<HTMLDivElement>(null);
  const dropPaths = (paths: string[]) => {
    void staging.addDropPaths(paths).then((result) => {
      if (result.directories > 0) notify("文件夹无法作为附件拖入，请改为选择其中的文件。");
    });
  };
  const dragActive = useAttachmentDrop(zoneRef, dropPaths);
  // 附件还在上传时不能发送：否则消息里会缺少尚未就绪的文件。
  // 生成中仍可发送：workspace 会把消息收进该项目队列（C-12），本轮结束后按顺序发出。
  const hasActiveFile = !!activeFileContext?.path;
  const hasDraftContent =
    prompt.trim().length > 0 ||
    staging.items.length > 0 ||
    quotes.length > 0 ||
    commentAttachments.length > 0 ||
    hasActiveFile;
  const sendable =
    !staging.uploading &&
    (prompt.trim().length > 0 ||
      staging.readyCount > 0 ||
      quotes.length > 0 ||
      commentAttachments.length > 0 ||
      hasActiveFile) &&
    (canSend || busy);

  // 输入框自适应高度（与原型 autoGrow 一致）；编辑中模式高度与 OpenDesign 对齐
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = hasActiveFile ? Math.min(300, window.innerHeight * 0.32) : 120;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, maxHeight) + "px";
  }, [prompt, hasActiveFile, textareaRef]);

  const submit = () => {
    if (!sendable) return;
    const body = prompt.trim();
    const text = composeQuotedPrompt(body, quotes);
    const sentQuotes = quotes;
    const sentComments = commentAttachments;
    const consumed = staging.consume();
    // 当前打开的文件自动随消息发出（C-40）；已在托盘里时不重复追加
    const sentAttachments = withActiveFileContext(consumed, activeFileContext);
    setPrompt("");
    onClearQuotes();
    setCommentAttachments([]);
    void onSend(text, sentAttachments, sentComments).then((accepted) => {
      if (accepted) return;
      // 发送未被受理时把草稿恢复回来，避免引用/文字/附件丢失；活动文件仍会自动附带
      onRestoreQuotes(sentQuotes);
      setPrompt((prev) => (prev ? prev : body));
      if (consumed.length > 0) staging.restore(consumed);
      if (sentComments.length > 0) {
        setCommentAttachments((prev) => {
          const ids = new Set(prev.map((item) => item.id));
          return [...prev, ...sentComments.filter((item) => !ids.has(item.id))];
        });
      }
    });
  };

  // 编辑排队消息：取回正文与附件，移出队列后把焦点放回输入框
  const editQueued = (item: QueuedSend) => {
    setPrompt(item.text);
    onClearQuotes();
    staging.restore(item.attachments);
    setCommentAttachments(item.commentAttachments ?? []);
    onRemoveQueued(item.id);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  // 标记（Draw / Mark）提交：上传截图与附图 → 构造 visual 评论上下文 → 按动作放入输入框 / 入队 / 直接发送。
  // 对齐 OpenDesign：queue / send 会把输入框已有正文、引用、暂存附件和评论 chip 一起带走并清空。
  const annotationHandlerRef = useRef<(detail: AnnotationEventDetail) => void>(() => undefined);
  useEffect(() => {
    const onAnnotation = (event: Event) => {
      const detail = (event as CustomEvent<AnnotationEventDetail | undefined>).detail;
      if (!detail) return;
      if (detail.projectId && detail.projectId !== projectId) return;
      annotationHandlerRef.current(detail);
    };
    window.addEventListener(PREVIEW_ANNOTATION_EVENT, onAnnotation);
    return () => window.removeEventListener(PREVIEW_ANNOTATION_EVENT, onAnnotation);
  }, [projectId]);
  annotationHandlerRef.current = (detail: AnnotationEventDetail) => {
    void (async () => {
      let acked = false;
      const ack = (result: { ok: boolean; message?: string }) => {
        if (acked) return;
        acked = true;
        detail.ack?.(result);
      };
      try {
        if (!projectId) {
          ack({ ok: false, message: "标注发送失败，请重试" });
          return;
        }
        const annotationFiles = [detail.file, ...(detail.extraFiles ?? [])].filter(
          (file): file is File => Boolean(file),
        );
        const existingMax = staging.items.reduce((max, item) => {
          const order = item.attachment?.order;
          return typeof order === "number" && Number.isFinite(order) ? Math.max(max, order) : max;
        }, -1);
        let orderStart = Math.max(existingMax + 1, annotationOrderRef.current);
        let uploaded: ChatAttachment[] = [];
        let screenshot: ChatAttachment | null = null;
        if (annotationFiles.length > 0) {
          annotationOrderRef.current = orderStart + annotationFiles.length;
          let uploadFailed = false;
          for (const file of annotationFiles) {
            const isScreenshot = file === detail.file;
            try {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const saved = await importAttachmentBytes(
                projectId,
                annotationUploadName(file, isScreenshot ? "drawing" : "annotation-image"),
                bytes,
              );
              const withOrder: ChatAttachment = { ...saved, order: orderStart++ };
              uploaded.push(withOrder);
              if (isScreenshot) screenshot = withOrder;
            } catch (err) {
              console.warn("[mark] 上传标注附件失败：", err);
              uploadFailed = true;
            }
          }
          if (uploadFailed) {
            if (uploaded.length === 0) {
              ack({ ok: false, message: "附件上传失败，请重试" });
              return;
            }
            notify("部分标注附件上传失败");
          }
        }
        // 与 OpenDesign 一致：只要有 markKind 与位置就构造 visual；截图缺失时仍保留位置锚点
        let visual: ChatCommentAttachment | null = null;
        if (detail.markKind && detail.bounds) {
          const screenshotAttachment = screenshot;
          const targetInput = detail.target
            ? {
                filePath: detail.target.filePath || detail.filePath || screenshotAttachment?.path || "",
                elementId: detail.target.elementId,
                selector: detail.target.selector,
                label: detail.target.label,
                text: detail.target.text,
                position: detail.target.position,
                htmlHint: detail.target.htmlHint,
                style: detail.target.style,
              }
            : {
                filePath: detail.filePath || screenshotAttachment?.path || "",
                position: detail.bounds,
              };
          visual = buildVisualAnnotationAttachment({
            order: screenshotAttachment?.order ?? 1,
            idSeed:
              screenshotAttachment?.path ??
              `${detail.filePath || "preview"}-${detail.markKind}-${Math.round(detail.bounds.x * 1000)}-${Math.round(detail.bounds.y * 1000)}`,
            ...(screenshotAttachment ? { screenshotPath: screenshotAttachment.path } : {}),
            markKind: detail.markKind,
            note: detail.note,
            bounds: detail.bounds,
            target: targetInput,
          });
        }
        if (detail.action === "draft") {
          if (uploaded.length > 0) staging.restore(uploaded);
          if (visual) {
            const nextVisual = visual;
            setCommentAttachments((prev) =>
              prev.some((item) => item.id === nextVisual.id) ? prev : [...prev, nextVisual],
            );
          }
          if (detail.note) {
            setPrompt((prev) => (prev ? `${prev}\n${detail.note}` : detail.note));
          }
          window.requestAnimationFrame(() => textareaRef.current?.focus());
          ack({ ok: true });
          return;
        }
        // queue / send：把输入框已有内容一并带走
        const outgoingBody = [prompt.trim(), detail.note].filter(Boolean).join("\n");
        const text = composeQuotedPrompt(outgoingBody, quotes);
        const sentQuotes = quotes;
        const sentBaseComments = commentAttachments;
        const consumed = staging.consume();
        const sentAttachments = withActiveFileContext([...consumed, ...uploaded], activeFileContext);
        const sentComments = visual ? [...sentBaseComments, visual] : sentBaseComments;
        setPrompt("");
        onClearQuotes();
        setCommentAttachments([]);
        const restoreComposer = () => {
          onRestoreQuotes(sentQuotes);
          setPrompt((prev) => (prev ? prev : prompt));
          if (consumed.length > 0) staging.restore(consumed);
          if (sentBaseComments.length > 0) {
            setCommentAttachments((prev) => {
              const ids = new Set(prev.map((item) => item.id));
              return [...prev, ...sentBaseComments.filter((item) => !ids.has(item.id))];
            });
          }
        };
        if (detail.action === "queue") {
          try {
            onQueue(text, sentAttachments, sentComments);
            ack({ ok: true });
          } catch (err) {
            console.warn("[mark] 加入队列失败：", err);
            restoreComposer();
            ack({ ok: false, message: "标注发送失败，请重试" });
          }
          return;
        }
        if (detail.action === "send") {
          try {
            const accepted = await onSend(text, sentAttachments, sentComments);
            if (accepted) {
              ack({ ok: true });
            } else {
              restoreComposer();
              ack({ ok: false, message: "标注发送失败，请重试" });
            }
          } catch (err) {
            console.warn("[mark] 发送标注失败：", err);
            restoreComposer();
            ack({ ok: false, message: "标注发送失败，请重试" });
          }
          return;
        }
        restoreComposer();
        ack({ ok: false, message: "标注发送失败，请重试" });
      } catch (err) {
        console.warn("[mark] 处理标注失败：", err);
        ack({ ok: false, message: "标注发送失败，请重试" });
      }
    })();
  };

  const filteredFiles = mention
    ? projectFiles
        .filter((file) =>
          `${file.relativePath} ${file.name}`.toLowerCase().includes(mention.query.toLowerCase()),
        )
        .slice(0, 8)
    : [];

  const syncMention = (value: string, caret: number | null) => {
    if (caret === null) {
      setMention(null);
      return;
    }
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!match) {
      setMention(null);
      return;
    }
    const query = match[1] ?? "";
    const start = caret - query.length - 1;
    setMention((prev) =>
      prev && prev.start === start && prev.end === caret && prev.query === query
        ? prev
        : { start, end: caret, query },
    );
    setMentionIndex(0);
  };

  const pickMention = (file: PrototypeFile) => {
    if (!mention) return;
    const inserted = `@${file.relativePath} `;
    const next = prompt.slice(0, mention.start) + inserted + prompt.slice(mention.end);
    const caret = mention.start + inserted.length;
    setPrompt(next);
    setMention(null);
    const isImage = file.kind === "image" || (file.mime ?? "").startsWith("image/");
    staging.restore([
      {
        path: file.relativePath,
        name: file.name,
        kind: isImage ? "image" : "file",
        size: file.size,
      },
    ]);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const attach = async () => {
    try {
      staging.addPaths(await pickAttachmentPaths());
    } catch (err) {
      notify(`选择附件失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 粘贴的图片没有磁盘路径：拦截后按字节保存为附件；纯文字照常粘贴。
  // 同步 files 为空时退回异步剪贴板（部分 WebView 只在那里暴露截图，C-34）。
  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length > 0) {
      e.preventDefault();
      staging.addFiles(files);
      return;
    }
    void readClipboardImageFiles().then((images) => {
      if (images.length > 0) staging.addFiles(images);
    });
  };

  return (
    <div className="flex-none border-t border-border-soft bg-white px-5 pb-5 pt-4 max-[760px]:p-3">
      <div className="mx-auto w-full max-w-[800px]">
      <QueuedSendStack
        items={queued}
        onSendNow={onSendQueuedNow}
        onEdit={editQueued}
        onRemove={onRemoveQueued}
      />
      <div
        ref={zoneRef}
        data-drag-active={dragActive}
        className={`flex flex-col gap-2 rounded-lg border border-border bg-white px-3 pb-2.5 pt-3 transition-[border-color,box-shadow] duration-[180ms] ease-out focus-within:border-accent focus-within:shadow-[0_0_0_3px_rgba(26,115,232,.22)] ${dragActive ? "outline-2 outline-dashed outline-accent -outline-offset-4 bg-accent-soft" : ""}`}
      >
        <AttachmentTray
          projectId={projectId}
          items={staging.items}
          onRemove={staging.remove}
          onRetry={staging.retry}
        />
        {activeFileContext ? <ActiveFileChip path={activeFileContext.path} /> : null}
        {commentAttachments.length > 0 && (
          <div
            data-testid="comment-context-tray"
            className="flex flex-wrap items-center gap-1.5"
            aria-label="随消息发送的评论"
          >
            {commentAttachments.map((item) => (
              <span
                key={item.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border-soft bg-surface-warm px-2 py-1 text-xs text-fg2"
                title={item.comment}
              >
                <Icon name="chat" size={12} className="flex-none text-accent" />
                <span className="max-w-[180px] truncate">{item.label}</span>
                {item.comment ? (
                  <span className="max-w-[180px] truncate text-muted">· {item.comment}</span>
                ) : null}
                <button
                  type="button"
                  aria-label={`移除评论 ${item.label}`}
                  className="ml-0.5 inline-flex h-4 w-4 flex-none items-center justify-center rounded-full border-0 bg-transparent p-0 text-muted hover:bg-white hover:text-fg"
                  onClick={() =>
                    setCommentAttachments((prev) => prev.filter((candidate) => candidate.id !== item.id))
                  }
                >
                  <Icon name="x" size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
        {quotes.length > 0 && <QuotedRefs quotes={quotes} onClear={onClearQuotes} />}
        {mention && (
          <div
            data-mention-popover
            data-testid="mention-popover"
            role="listbox"
            aria-label="引用项目文件"
            className="flex max-h-[220px] flex-col overflow-y-auto rounded-lg border border-border-soft bg-white p-1 shadow-raised"
          >
            {filteredFiles.length === 0 ? (
              <div className="px-2 py-1.5 text-xs text-muted">没有匹配的项目文件</div>
            ) : (
              filteredFiles.map((file, index) => (
                <button
                  key={file.relativePath}
                  type="button"
                  role="option"
                  aria-selected={index === Math.min(mentionIndex, filteredFiles.length - 1)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pickMention(file)}
                  className={`flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left ${
                    index === Math.min(mentionIndex, filteredFiles.length - 1)
                      ? "bg-surface-warm"
                      : "hover:bg-surface-warm"
                  }`}
                >
                  <Icon name={file.kind === "image" ? "image" : "file-text"} size={14} className="text-muted" />
                  <span className="min-w-0 flex-1 truncate text-sm text-fg">{file.name}</span>
                  <span className="max-w-[45%] truncate text-xs text-muted">{file.relativePath}</span>
                </button>
              ))
            )}
          </div>
        )}
        <label htmlFor="promptInput" className="absolute h-px w-px overflow-hidden [clip:rect(0_0_0_0)]">
          描述你想生成的设计
        </label>
        <textarea
          id="promptInput"
          rows={1}
          ref={textareaRef}
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            syncMention(e.target.value, e.target.selectionStart);
          }}
          onPaste={handlePaste}
          onBlur={() => {
            // 让 @ 弹层内的点击（mousedown 已 preventDefault）先完成，再收起
            window.setTimeout(() => setMention(null), 120);
          }}
          onKeyDown={(e) => {
            // 输入法组合中（如中文拼音确认候选词）按回车不发送
            if (e.nativeEvent.isComposing) return;
            if (mention) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setMentionIndex((index) =>
                  filteredFiles.length > 0 ? (index + 1) % filteredFiles.length : 0,
                );
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setMentionIndex((index) =>
                  filteredFiles.length > 0
                    ? (index - 1 + filteredFiles.length) % filteredFiles.length
                    : 0,
                );
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMention(null);
                return;
              }
              if ((e.key === "Enter" || e.key === "Tab") && filteredFiles.length > 0) {
                e.preventDefault();
                pickMention(filteredFiles[Math.min(mentionIndex, filteredFiles.length - 1)]);
                return;
              }
            }
            // 与欢迎区一致：Enter 发送，Shift+Enter 换行；Cmd/Ctrl+Enter 同样发送
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={
            hasActiveFile
              ? `让 Mainline 修改 ${activeFileContext?.name ?? activeFileContext?.path ?? ""}...`
              : "描述你想生成的设计，例如：做一个极简风格的落地页，蓝白配色……"
          }
          className={`w-full resize-none border-0 bg-transparent px-0.5 pt-0.5 text-base leading-[1.55] outline-none placeholder:text-meta ${
            hasActiveFile
              ? "min-h-[clamp(150px,20vh,210px)] max-h-[min(300px,32vh)]"
              : "max-h-[132px] min-h-[46px]"
          }`}
        />
        <div className="flex items-center gap-2">
          <ComposerPlusMenu
            onAttachFiles={() => void attach()}
            attachLoading={staging.uploading}
            workingDir={workingDir}
            notify={notify}
            triggerClassName="inline-flex h-[30px] w-[30px] flex-none items-center justify-center rounded-full border border-border bg-white text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm"
          />
          <span className="min-w-0 flex-1" />
          <AgentPicker control={agentControl} notify={notify} />
          {busy && !hasDraftContent ? (
            <button
              id="stopBtn"
              type="button"
              onClick={onStop}
              aria-label="停止"
              title="停止"
              className="group relative inline-flex h-8 w-8 flex-none items-center justify-center overflow-hidden rounded-[14px] border-0 bg-[#202020] p-0 text-[#00ff08] transition-transform duration-[180ms] ease-out active:scale-[.97]"
            >
              {/* 对齐 OpenDesign：静息是绿色点阵球，hover/聚焦切换成实心圆角停止方块 */}
              <span className="pointer-events-none flex items-center justify-center transition-opacity duration-[120ms] ease-out group-hover:opacity-0 group-focus-visible:opacity-0">
                <ThinkingOrb size={20} color="#00ff08" />
              </span>
              <Icon
                name="stop-fill"
                size={16}
                className="pointer-events-none absolute inset-0 m-auto opacity-0 transition-opacity duration-[120ms] ease-out group-hover:opacity-100 group-focus-visible:opacity-100"
              />
            </button>
          ) : (
            <button
              id="sendBtn"
              type="button"
              disabled={!sendable}
              onClick={submit}
              aria-label={busy ? "加入发送队列" : "发送"}
              title={busy ? "加入发送队列" : "发送"}
              data-queue={busy ? "true" : undefined}
              className="inline-flex h-8 w-8 flex-none items-center justify-center rounded-[14px] border-0 bg-[#202020] p-0 text-[#00ff08] transition-[background-color,transform] duration-[180ms] ease-out hover:bg-[#1c3b1d] active:scale-[.97] disabled:cursor-default disabled:active:scale-100"
            >
              <Icon name="arrow-up" size={20} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}

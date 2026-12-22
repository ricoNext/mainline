import { useEffect, useRef, useState, type ClipboardEvent, type RefObject } from "react";
import { AgentPicker, type AgentControl } from "../../../components/AgentPicker";
import { pickAttachmentPaths } from "../../../daemon/dialog";
import { useAttachmentDrop, useAttachments } from "../../../hooks/useAttachments";
import { Icon } from "../../../icons";
import type { ChatAttachment, ChatMessage, ChatMode } from "../../../types";
import { ModeChip } from "./ChatModeSwitch";
import { ThinkingOrb } from "../canvas/ThinkingOrb";
import { AttachmentTray } from "./Attachments";
import { MessageList } from "./MessageList";
import { WelcomeHome, type StartProjectHandler } from "./WelcomeHome";
import { WorkingDirPicker, type WorkingDirControl } from "./WorkingDirPicker";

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
  onSend: (text: string, attachments: ChatAttachment[]) => Promise<boolean>;
  /** 尚无项目：首次发送时才创建项目 */
  onStartProject: StartProjectHandler;
  onStop: () => void;
  /** 重试上一轮失败的回合（错误卡片上的「重试」） */
  onRetry: () => void;
  /** 提交澄清问题表单的答案：作为下一条用户消息发送 */
  onSubmitQuestionForm: (text: string) => Promise<boolean>;
  notify: (message: string) => void;
  /** 供应商 / 模型 / 推理强度控件（欢迎区与输入区共用同一份） */
  agentControl: AgentControl;
  /** 项目的工作目录（欢迎区与输入区共用） */
  workingDir: WorkingDirControl;
  /** 发送模式（普通对话 / 原型），欢迎区与输入区共用 */
  chatMode: ChatMode;
  onChatModeChange: (mode: ChatMode) => void;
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
  onStartProject,
  onStop,
  onRetry,
  onSubmitQuestionForm,
  notify,
  agentControl,
  workingDir,
  chatMode,
  onChatModeChange,
}: ChatPaneProps) {
  return (
    <section
      aria-label="项目工作区"
      className="flex min-w-0 flex-[1_1_0px] flex-col bg-white max-[760px]:border-b max-[760px]:border-b-border-soft max-[760px]:border-r-0"
    >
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
          />
        ) : (
          <>
            <MessageList
              messages={messages}
              thinking={thinking}
              reasoning={reasoning}
              resetKey={projectId}
              projectId={projectId}
              busy={busy}
              onRetry={onRetry}
              onSubmitQuestionForm={onSubmitQuestionForm}
            />
            <PromptComposer
              key={projectId ?? "none"}
              projectId={projectId}
              canSend={canSend}
              busy={busy}
              textareaRef={textareaRef}
              onSend={onSend}
              onStop={onStop}
              agentControl={agentControl}
              workingDir={workingDir}
              notify={notify}
              chatMode={chatMode}
              onChatModeChange={onChatModeChange}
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
  onSend: (text: string, attachments: ChatAttachment[]) => Promise<boolean>;
  onStop: () => void;
  agentControl: AgentControl;
  workingDir: WorkingDirControl;
  notify: (message: string) => void;
  chatMode: ChatMode;
  onChatModeChange: (mode: ChatMode) => void;
}

/** 输入区：输入内容只属于输入框本身，因此由它自己持有 */
function PromptComposer({
  projectId,
  canSend,
  busy,
  textareaRef,
  onSend,
  onStop,
  agentControl,
  workingDir,
  notify,
  chatMode,
  onChatModeChange,
}: PromptComposerProps) {
  const [prompt, setPrompt] = useState("");
  const staging = useAttachments(projectId);
  // 输入区本身是拖入的落点：只有落在它上面才接收，悬停时高亮
  const zoneRef = useRef<HTMLDivElement>(null);
  const dragActive = useAttachmentDrop(zoneRef, staging.addPaths);
  // 附件还在上传时不能发送：否则消息里会缺少尚未就绪的文件
  const sendable = canSend && !staging.uploading && (prompt.trim().length > 0 || staging.readyCount > 0);

  // 输入框自适应高度（与原型 autoGrow 一致）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 120) + "px";
  }, [prompt, textareaRef]);

  const submit = () => {
    const text = prompt.trim();
    if (!sendable) return;
    setPrompt("");
    void onSend(text, staging.consume());
  };

  const attach = async () => {
    try {
      staging.addPaths(await pickAttachmentPaths());
    } catch (err) {
      notify(`选择附件失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 粘贴的图片没有磁盘路径：拦截后按字节保存为附件；纯文字照常粘贴
  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return;
    e.preventDefault();
    staging.addFiles(files);
  };

  return (
    <div className="flex-none border-t border-border-soft bg-white px-5 pb-5 pt-4 max-[760px]:p-3">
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
        <label htmlFor="promptInput" className="absolute h-px w-px overflow-hidden [clip:rect(0_0_0_0)]">
          描述你想生成的设计
        </label>
        <textarea
          id="promptInput"
          rows={1}
          ref={textareaRef}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            // 输入法组合中（如中文拼音确认候选词）按回车不发送
            if (e.nativeEvent.isComposing) return;
            // 与欢迎区一致：Enter 发送，Shift+Enter 换行；Cmd/Ctrl+Enter 同样发送
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="描述你想生成的设计，例如：做一个极简风格的落地页，蓝白配色……"
          className="max-h-[132px] min-h-[46px] w-full resize-none border-0 bg-transparent px-0.5 pt-0.5 text-base leading-[1.55] outline-none placeholder:text-meta"
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={attach}
            aria-label="添加附件"
            title="添加附件"
            className="inline-flex h-[30px] w-[30px] flex-none items-center justify-center rounded-full border border-border bg-white text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm"
          >
            <Icon name="plus" size={15} />
          </button>
          <ModeChip value={chatMode} onChange={onChatModeChange} />
          <span className="min-w-0 flex-1" />
          <WorkingDirPicker control={workingDir} notify={notify} variant="pill" />
          <AgentPicker control={agentControl} notify={notify} />
          {busy ? (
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
              aria-label="发送"
              title="发送"
              className="inline-flex h-8 w-8 flex-none items-center justify-center rounded-[14px] border-0 bg-[#202020] p-0 text-[#00ff08] transition-[background-color,transform] duration-[180ms] ease-out hover:bg-[#1c3b1d] active:scale-[.97] disabled:cursor-default disabled:active:scale-100"
            >
              <Icon name="arrow-up" size={20} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

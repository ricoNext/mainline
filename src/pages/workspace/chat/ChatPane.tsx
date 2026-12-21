import { useEffect, useState, type RefObject } from "react";
import { AgentPicker, type AgentControl } from "../../../components/AgentPicker";
import { Icon } from "../../../icons";
import type { ChatMessage } from "../../../types";
import { MessageList } from "./MessageList";
import { WelcomeHome } from "./WelcomeHome";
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
  /** 是否允许发送（无激活项目或生成中时为 false） */
  canSend: boolean;
  /** 生成中：输入区把发送按钮换成停止按钮 */
  busy: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string) => void;
  onStop: () => void;
  /** 重试上一轮失败的回合（错误卡片上的「重试」） */
  onRetry: () => void;
  notify: (message: string) => void;
  /** 供应商 / 模型 / 推理强度控件（欢迎区与输入区共用同一份） */
  agentControl: AgentControl;
  /** 项目的工作目录（欢迎区与输入区共用） */
  workingDir: WorkingDirControl;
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
  onStop,
  onRetry,
  notify,
  agentControl,
  workingDir,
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
            canSend={canSend}
            agentControl={agentControl}
            workingDir={workingDir}
            onSend={onSend}
            notify={notify}
          />
        ) : (
          <>
            <MessageList
              messages={messages}
              thinking={thinking}
              reasoning={reasoning}
              resetKey={projectId}
              busy={busy}
              onRetry={onRetry}
            />
            <PromptComposer
              canSend={canSend}
              busy={busy}
              textareaRef={textareaRef}
              onSend={onSend}
              onStop={onStop}
              agentControl={agentControl}
              workingDir={workingDir}
              notify={notify}
            />
          </>
        )}
      </div>
    </section>
  );
}

interface PromptComposerProps {
  canSend: boolean;
  busy: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string) => void;
  onStop: () => void;
  agentControl: AgentControl;
  workingDir: WorkingDirControl;
  notify: (message: string) => void;
}

/** 输入区：输入内容只属于输入框本身，因此由它自己持有 */
function PromptComposer({
  canSend,
  busy,
  textareaRef,
  onSend,
  onStop,
  agentControl,
  workingDir,
  notify,
}: PromptComposerProps) {
  const [prompt, setPrompt] = useState("");

  // 输入框自适应高度（与原型 autoGrow 一致）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 120) + "px";
  }, [prompt, textareaRef]);

  const submit = () => {
    const text = prompt.trim();
    if (!text || !canSend) return;
    setPrompt("");
    onSend(text);
  };

  return (
    <div className="@container flex-none border-t border-border-soft bg-white px-5 pb-5 pt-4 max-[760px]:p-3">
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-white px-3 pb-2.5 pt-3 transition-[border-color,box-shadow] duration-[180ms] ease-out focus-within:border-accent focus-within:shadow-[0_0_0_3px_rgba(26,115,232,.22)]">
        <label htmlFor="promptInput" className="absolute h-px w-px overflow-hidden [clip:rect(0_0_0_0)]">
          描述你想生成的设计
        </label>
        <textarea
          id="promptInput"
          rows={1}
          ref={textareaRef}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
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
          <span className="hidden whitespace-nowrap text-xs text-muted @min-[520px]:inline">Enter 发送 · Shift+Enter 换行</span>
          <span className="min-w-0 flex-1" />
          <WorkingDirPicker control={workingDir} notify={notify} variant="pill" />
          <AgentPicker control={agentControl} notify={notify} />
          {busy ? (
            <button
              id="stopBtn"
              type="button"
              onClick={onStop}
              className="inline-flex h-[34px] flex-none items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-white px-3.5 text-md font-semibold text-fg transition-[background-color,border-color,transform] duration-[180ms] ease-out hover:bg-surface-warm active:scale-[.97]"
            >
              <Icon name="stop" size={14} />
              停止
            </button>
          ) : (
            <button
              id="sendBtn"
              type="button"
              disabled={!canSend}
              onClick={submit}
              className="inline-flex h-[34px] flex-none items-center gap-1.5 whitespace-nowrap rounded-md border border-accent bg-accent px-3.5 text-md font-semibold text-white transition-[background-color,border-color,transform] duration-[180ms] ease-out hover:border-accent-hover hover:bg-accent-hover active:scale-[.97] active:bg-accent-press disabled:scale-100 disabled:cursor-not-allowed disabled:border-[#c3d3ea] disabled:bg-[#c3d3ea] disabled:text-white"
            >
              <Icon name="send" size={14} />
              发送
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

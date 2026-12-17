import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AgentPicker, type AgentControl } from "../../../components/AgentPicker";
import { Icon } from "../../../icons";

const homeIcoCls =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-full border border-border bg-white text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm active:bg-accent-soft";

interface WelcomeHomeProps {
  /** 是否允许发送（生成中为 false） */
  canSend: boolean;
  /** 供应商 / 模型 / 推理强度控件（与项目对话输入区共用） */
  agentControl: AgentControl;
  onSend: (text: string) => void;
  /** 由页面提供的提示能力 */
  notify: (message: string) => void;
}

/**
 * 新建对话欢迎区：草稿项目且尚无消息时展示（与原型 homeView 一致）。
 * 输入内容只属于本组件；切换项目时由外层 key 重新挂载，从而清空输入。
 */
export function WelcomeHome({ canSend, agentControl, onSend, notify }: WelcomeHomeProps) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 输入框自适应高度（与原型 autoGrowHome 一致，最高 180px）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [value]);

  const canSubmit = canSend && value.trim().length > 0;

  const submit = () => {
    const text = value.trim();
    if (!text || !canSend) return;
    setValue("");
    onSend(text);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // 与原型一致：Enter 发送，Shift+Enter 换行；Cmd/Ctrl+Enter 同样发送
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div
      aria-label="新建对话"
      className="flex min-h-0 flex-[1_1_0px] flex-col items-center justify-center overflow-y-auto bg-white px-5 py-6 max-[760px]:px-4 max-[760px]:py-5"
    >
      <h1 className="m-0 text-center font-serif text-[clamp(28px,3.4vw,40px)] font-semibold leading-[1.2] tracking-[-.01em] text-fg max-[560px]:text-[26px]">
        你想创作什么？
      </h1>
      <p className="mb-0 mt-2.5 text-center text-sm text-muted">好的作品，从这里开始</p>

      <div className="mt-8 w-[min(680px,100%)] rounded-2xl border border-border-soft bg-white shadow-[0_1px_2px_rgba(16,24,40,.04),0_2px_8px_rgba(16,24,40,.05)] transition-[border-color,box-shadow] duration-[180ms] ease-out focus-within:border-border focus-within:shadow-[0_2px_4px_rgba(16,24,40,.05),0_6px_18px_rgba(16,24,40,.08)] max-[760px]:mt-6 max-[560px]:rounded-[14px]">
        <label htmlFor="homeInput" className="absolute h-px w-px overflow-hidden [clip:rect(0_0_0_0)]">
          描述你想创作的内容
        </label>
        <textarea
          id="homeInput"
          ref={textareaRef}
          rows={1}
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          placeholder="把我的笔记变成演示文稿"
          className="block min-h-[76px] max-h-[180px] w-full resize-none border-0 bg-transparent px-5 pb-2 pt-[18px] text-lg leading-[1.55] text-fg outline-none placeholder:text-meta max-[560px]:px-4 max-[560px]:pb-1.5 max-[560px]:pt-3.5 max-[560px]:text-base"
        />

        <div className="flex items-center gap-2 px-4 pb-3.5 pt-1.5">
          <button
            type="button"
            className={homeIcoCls}
            aria-label="添加附件"
            title="添加附件"
            onClick={() => notify("添加附件（原型示意）")}
          >
            <Icon name="plus" size={16} />
          </button>
          <button
            type="button"
            className={homeIcoCls}
            aria-label="参考风格"
            title="参考风格"
            onClick={() => notify("参考风格（原型示意）")}
          >
            <Icon name="spark" size={15} />
          </button>
          <span className="min-w-0 flex-1" aria-hidden="true" />
          <AgentPicker control={agentControl} notify={notify} />

          <button
            type="button"
            aria-label="发送"
            title="发送"
            disabled={!canSubmit}
            onClick={submit}
            className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-full border-0 bg-fg text-white transition-[background-color,opacity] duration-[180ms] ease-out hover:bg-black disabled:cursor-not-allowed disabled:opacity-35 max-[560px]:h-8 max-[560px]:w-8"
          >
            <Icon name="send" size={16} />
          </button>
        </div>

        <button
          type="button"
          onClick={() => notify("工作目录：mainline.design（原型示意）")}
          className="flex w-full items-center gap-2 border-t border-border-soft px-5 pb-3 pt-1.5 text-left text-md font-medium text-fg2 max-[560px]:px-4 max-[560px]:pb-2.5"
        >
          <Icon name="folder" size={16} className="text-muted" />
          <span>工作目录</span>
          <Icon name="chevron-down" size={14} className="ml-0.5 text-muted" />
        </button>
      </div>
    </div>
  );
}

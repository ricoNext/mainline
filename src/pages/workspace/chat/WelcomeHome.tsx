import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { AgentPicker, type AgentControl } from "../../../components/AgentPicker";
import { pickAttachmentPaths } from "../../../daemon/dialog";
import { useAttachmentDrop, useAttachments } from "../../../hooks/useAttachments";
import { Icon } from "../../../icons";
import type { ChatAttachment, ChatMode, ProjectMetadata } from "../../../types";
import { AttachmentTray } from "./Attachments";
import { ModeChip, ModePillRow } from "./ChatModeSwitch";
import { WorkingDirPicker, type WorkingDirControl } from "./WorkingDirPicker";

const homeIcoCls =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-full border border-border bg-white text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm active:bg-accent-soft";

/** 未发送的新项目文字草稿保存在本机：刷新或切换页面后仍在，发送成功后清除 */
const NEW_PROJECT_DRAFT_KEY = "mainline.newProjectDraft";

function readDraft(): string {
  try {
    return window.localStorage.getItem(NEW_PROJECT_DRAFT_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(value: string) {
  try {
    if (value) window.localStorage.setItem(NEW_PROJECT_DRAFT_KEY, value);
    else window.localStorage.removeItem(NEW_PROJECT_DRAFT_KEY);
  } catch {
    // 存储不可用（隐私模式 / 配额不足）时只在本次运行内保留
  }
}

/**
 * 尚无项目时的首次发送：建项目、保存挑选的附件、发出第一条消息。
 * 返回是否已受理；受理后输入框清空，失败则保留文字与附件。
 */
export type StartProjectHandler = (
  text: string,
  /** 项目名的依据：没有文字时使用附件名 */
  attachmentNames: string[],
  uploadPending: (projectId: string) => Promise<ChatAttachment[]>,
) => Promise<boolean>;

interface WelcomeHomeProps {
  /** 当前项目（附件保存到它的工作目录）；为 null 时表示还没有项目 */
  projectId: string | null;
  /** 是否允许发送（生成中为 false） */
  canSend: boolean;
  /** 供应商 / 模型 / 推理强度控件（与项目对话输入区共用） */
  agentControl: AgentControl;
  /** 工作目录（项目级，与项目对话输入区共用） */
  workingDir: WorkingDirControl;
  /** 已有项目：发送文字与已就绪的附件 */
  onSend: (text: string, attachments: ChatAttachment[]) => Promise<boolean>;
  /** 还没有项目：首次发送时才创建 */
  onStartProject: StartProjectHandler;
  /** 由页面提供的提示能力 */
  notify: (message: string) => void;
  /** 发送模式（普通对话 / 原型），与项目对话输入区共用 */
  chatMode: ChatMode;
  onChatModeChange: (mode: ChatMode) => void;
  /** 原型项目元数据（平台目标 / 落地页 / OS 小组件），新建原型时随首条消息保存 */
  prototypeMetadata?: ProjectMetadata;
  onPrototypeMetadataChange?: (metadata: ProjectMetadata) => void;
}

/**
 * 新建对话欢迎区：没有项目，或草稿项目且尚无消息时展示（与原型 homeView 一致）。
 * 输入内容只属于本组件；切换项目时由外层 key 重新挂载。尚无项目时文字会保存在本机草稿中。
 */
export function WelcomeHome({
  projectId,
  canSend,
  agentControl,
  workingDir,
  onSend,
  onStartProject,
  notify,
  chatMode,
  onChatModeChange,
  prototypeMetadata = {},
  onPrototypeMetadataChange,
}: WelcomeHomeProps) {
  const isNewProject = projectId === null;
  const [value, setValue] = useState(() => (isNewProject ? readDraft() : ""));
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const staging = useAttachments(projectId);
  // 输入区本身是拖入的落点：只有落在它上面才接收，悬停时高亮
  const zoneRef = useRef<HTMLDivElement>(null);
  const dragActive = useAttachmentDrop(zoneRef, staging.addPaths);

  // 尚无项目时持续保存文字草稿
  useEffect(() => {
    if (isNewProject) writeDraft(value);
  }, [isNewProject, value]);

  // 输入框自适应高度（与原型 autoGrowHome 一致，最高 180px）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [value]);

  // 附件还在上传时不能发送；发送中不允许重复提交
  const canSubmit =
    canSend &&
    !sending &&
    !staging.uploading &&
    (value.trim().length > 0 || staging.readyCount > 0 || staging.pendingCount > 0);

  const submit = async () => {
    const text = value.trim();
    if (!canSubmit) return;
    setSending(true);
    try {
      const accepted = projectId
        ? await onSend(text, staging.consume())
        : await onStartProject(
            text,
            staging.items.map((item) => item.name),
            staging.uploadPending,
          );
      // 只有受理后才清空；失败时文字与附件保留，便于直接重试
      if (accepted) {
        setValue("");
        writeDraft("");
      }
    } finally {
      setSending(false);
    }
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

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // 与原型一致：Enter 发送，Shift+Enter 换行；Cmd/Ctrl+Enter 同样发送
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  const metadata = prototypeMetadata;
  const targets = metadata.platformTargets ?? ["responsive"];
  const selectedTargets = targets.filter((target) => target !== "responsive");
  const updateMetadata = (patch: Partial<ProjectMetadata>) => {
    onPrototypeMetadataChange?.({ ...metadata, ...patch });
  };
  const toggleTarget = (target: string) => {
    const next = selectedTargets.includes(target)
      ? selectedTargets.filter((item) => item !== target)
      : [...selectedTargets, target];
    updateMetadata({
      platformTargets: next.length > 0 ? next : ["responsive"],
      platform: next.length > 1 ? "multi-platform" : next.length === 1 ? next[0] : "responsive",
    });
  };

  return (
    <div
      aria-label="新建对话"
      className="flex min-h-0 flex-[1_1_0px] flex-col items-center overflow-y-auto bg-white px-5 py-6 max-[760px]:px-4 max-[760px]:py-5"
    >
      {/* 上下用 auto 外边距居中：内容超出视口时自动退为顶对齐，不会被裁掉顶部 */}
      <h1 className="m-0 mt-auto text-center font-serif text-[clamp(28px,3.4vw,40px)] font-semibold leading-[1.2] tracking-[-.01em] text-fg max-[560px]:text-[26px]">
        {chatMode === "prototype" ? "让我们创建原型" : "你想创作什么？"}
      </h1>
      <p className="mb-0 mt-2.5 text-center text-sm text-muted">好的作品，从这里开始</p>

      <div
        ref={zoneRef}
        data-drag-active={dragActive}
        className={`mt-8 w-[min(680px,100%)] rounded-2xl border border-border-soft bg-white shadow-[0_1px_2px_rgba(16,24,40,.04),0_2px_8px_rgba(16,24,40,.05)] transition-[border-color,box-shadow] duration-[180ms] ease-out focus-within:border-border focus-within:shadow-[0_2px_4px_rgba(16,24,40,.05),0_6px_18px_rgba(16,24,40,.08)] max-[760px]:mt-6 max-[560px]:rounded-[14px] ${dragActive ? "outline-2 outline-dashed outline-accent -outline-offset-4 bg-accent-soft" : ""}`}
      >
        {staging.items.length > 0 && (
          <div className="px-4 pt-4">
            <AttachmentTray projectId={projectId} items={staging.items} onRemove={staging.remove} onRetry={staging.retry} />
          </div>
        )}
        <label htmlFor="homeInput" className="absolute h-px w-px overflow-hidden [clip:rect(0_0_0_0)]">
          描述你想创作的内容
        </label>
        <textarea
          id="homeInput"
          ref={textareaRef}
          rows={1}
          autoFocus
          value={value}
          readOnly={sending}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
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
            onClick={attach}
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
          <ModeChip value={chatMode} onChange={onChatModeChange} />
          <span className="min-w-0 flex-1" aria-hidden="true" />
          <AgentPicker control={agentControl} notify={notify} />

          <button
            type="button"
            aria-label="发送"
            title="发送"
            disabled={!canSubmit}
            onClick={() => void submit()}
            className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-[16px] border-0 bg-[#202020] p-0 text-[#00ff08] transition-[background-color,transform] duration-[180ms] ease-out hover:bg-[#1c3b1d] active:scale-[.97] disabled:cursor-default disabled:active:scale-100 max-[560px]:h-8 max-[560px]:w-8"
          >
            <Icon name="arrow-up" size={22} strokeWidth={2.4} />
          </button>
        </div>

        {chatMode === "prototype" && onPrototypeMetadataChange ? (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border-soft px-4 py-2.5 text-xs text-muted">
            <span className="mr-0.5 font-semibold text-fg2">平台目标</span>
            {[
              { id: "desktop", label: "桌面端" },
              { id: "mobile", label: "移动端" },
              { id: "tablet", label: "平板" },
            ].map((target) => {
              const active = selectedTargets.includes(target.id);
              return (
                <button
                  key={target.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleTarget(target.id)}
                  className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${
                    active
                      ? "border-accent-border bg-accent-soft-2 text-fg"
                      : "border-border-soft bg-surface-warm text-fg2 hover:border-border"
                  }`}
                >
                  {target.label}
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={Boolean(metadata.includeLandingPage)}
              onClick={() => updateMetadata({ includeLandingPage: !metadata.includeLandingPage })}
              className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${
                metadata.includeLandingPage
                  ? "border-accent-border bg-accent-soft-2 text-fg"
                  : "border-border-soft bg-surface-warm text-fg2 hover:border-border"
              }`}
            >
              落地页
            </button>
            <button
              type="button"
              aria-pressed={Boolean(metadata.includeOsWidgets)}
              onClick={() => updateMetadata({ includeOsWidgets: !metadata.includeOsWidgets })}
              className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${
                metadata.includeOsWidgets
                  ? "border-accent-border bg-accent-soft-2 text-fg"
                  : "border-border-soft bg-surface-warm text-fg2 hover:border-border"
              }`}
            >
              OS 小组件
            </button>
            <span className="w-full text-[11px] text-meta">
              不选平台时默认响应式单页；选择多个平台时提示词会按目标拆分 HTML 文件。
            </span>
          </div>
        ) : null}

        <WorkingDirPicker control={workingDir} notify={notify} variant="strip" />
      </div>
      {/* 选中原型后这里为空（示例列表暂不展示），占位仍保留以维持居中 */}
      <div className="mb-auto flex w-full justify-center">
        {chatMode === "chat" && <ModePillRow onPick={() => onChatModeChange("prototype")} />}
      </div>
    </div>
  );
}

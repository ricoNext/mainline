import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { AgentPicker, type AgentControl } from "../../../components/AgentPicker";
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
import type { ChatAttachment, ChatMode } from "../../../types";
import { ActiveFileChip, AttachmentTray } from "./Attachments";
import { ComposerPlusMenu } from "./ComposerPlusMenu";
import { ModeChip, ModePillRow } from "./ChatModeSwitch";
import { WorkingDirPicker, type WorkingDirControl } from "./WorkingDirPicker";

const homeIcoCls =
  "inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-full border border-border bg-white text-fg2 transition-[background-color,border-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm active:bg-accent-soft";

/** 未发送的新项目文字草稿保存在本机：刷新或切换页面后仍在，发送成功后清除 */
const NEW_PROJECT_DRAFT_KEY = "mainline.newProjectDraft";

/** 网站复刻模式本地化预填文案（与 OpenDesign 对齐：以冒号结尾，由宿主自动写入/收回） */
const WEB_CLONE_SEED = "想要复刻的网站链接：";
const WEB_CLONE_URL_RE = /https?:\/\/\S+/i;

/** 网站复刻示例站点（对应 OpenDesign 欢迎区站点示例卡片） */
const WEB_CLONE_EXAMPLES = [
  { domain: "stripe.com", url: "https://stripe.com" },
  { domain: "linear.app", url: "https://linear.app" },
  { domain: "vercel.com", url: "https://vercel.com" },
  { domain: "tailwindcss.com", url: "https://tailwindcss.com" },
];

function WebCloneExampleCard({
  domain,
  url,
  onPick,
}: {
  domain: string;
  url: string;
  onPick: (url: string) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  return (
    <button
      type="button"
      onClick={() => onPick(url)}
      title={domain}
      className="flex min-w-0 items-center gap-2.5 rounded-xl border border-border-soft bg-white px-3 py-2.5 text-left transition-[border-color,background-color] duration-[180ms] ease-out hover:border-border-strong hover:bg-surface-warm active:bg-accent-soft"
    >
      <span className="inline-flex h-11 w-11 flex-none items-center justify-center overflow-hidden rounded-lg border border-border-soft bg-surface-warm text-base font-semibold text-fg2">
        {imgFailed ? (
          domain.charAt(0).toUpperCase()
        ) : (
          <img
            src={`https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`}
            alt=""
            width={28}
            height={28}
            className="h-7 w-7 rounded"
            onError={() => setImgFailed(true)}
          />
        )}
      </span>
      <span className="min-w-0 truncate text-sm font-medium text-fg">{domain}</span>
    </button>
  );
}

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
  /** 是否选中网站复刻（与原型模式互斥，沿用原型的两轮流程与画布） */
  webClone: boolean;
  onWebCloneChange: (selected: boolean) => void;
  /** 文件查看器当前打开的文件（C-40）：自动作为下一条消息的上下文附件 */
  activeFileContext?: ChatAttachment | null;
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
  webClone,
  onWebCloneChange,
  activeFileContext = null,
}: WelcomeHomeProps) {
  const isNewProject = projectId === null;
  const [value, setValue] = useState(() => (isNewProject ? readDraft() : ""));
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 网站复刻：选中且输入为空时写入本地化 scaffold；切走时若用户未修改则自动收回
  const webCloneScaffoldRef = useRef<string | null>(null);
  useEffect(() => {
    if (webClone) {
      setValue((prev) => {
        if (prev.trim().length > 0) return prev;
        webCloneScaffoldRef.current = WEB_CLONE_SEED;
        return WEB_CLONE_SEED;
      });
    } else {
      const scaffold = webCloneScaffoldRef.current;
      if (scaffold !== null) {
        webCloneScaffoldRef.current = null;
        setValue((prev) => (prev === scaffold ? "" : prev));
      }
    }
  }, [webClone]);
  const staging = useAttachments(projectId);
  // 文件树「添加到对话上下文」按钮把文件放进当前输入区的托盘（C-40）
  useContextAttachmentEvents(projectId, staging.restore);
  // 预览工具栏「截图发送到对话输入框」：本地截图文件走与粘贴图片相同的上传与托盘流程
  useAttachmentFileEvents(projectId, staging.addFiles, textareaRef);
  // 输入区本身是拖入的落点：只有落在它上面才接收，悬停时高亮
  const zoneRef = useRef<HTMLDivElement>(null);
  const dropPaths = (paths: string[]) => {
    void staging.addDropPaths(paths).then((result) => {
      if (result.directories > 0) notify("文件夹无法作为附件拖入，请改为选择其中的文件。");
    });
  };
  const dragActive = useAttachmentDrop(zoneRef, dropPaths);

  // 尚无项目时持续保存文字草稿
  useEffect(() => {
    if (isNewProject) writeDraft(value);
  }, [isNewProject, value]);

  // 附件还在上传时不能发送；发送中不允许重复提交
  const hasActiveFile = !!activeFileContext?.path;

  // 输入框自适应高度（与原型 autoGrowHome 一致）；编辑中模式高度与 OpenDesign 对齐
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = hasActiveFile ? Math.min(300, window.innerHeight * 0.32) : 180;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, maxHeight) + "px";
  }, [value, hasActiveFile]);
  const canSubmit =
    canSend &&
    !sending &&
    !staging.uploading &&
    (value.trim().length > 0 ||
      staging.readyCount > 0 ||
      staging.pendingCount > 0 ||
      hasActiveFile);

  const submit = async () => {
    const text = value.trim();
    if (!canSubmit) return;
    if (webClone && !WEB_CLONE_URL_RE.test(text)) {
      notify("请输入想要复刻的网站链接（以 http:// 或 https:// 开头）");
      return;
    }
    setSending(true);
    try {
      const consumed = staging.consume();
      const sentAttachments = withActiveFileContext(consumed, activeFileContext);
      const accepted = projectId
        ? await onSend(text, sentAttachments)
        : await onStartProject(
            text,
            staging.items.map((item) => item.name),
            staging.uploadPending,
          );
      // 只有受理后才清空；失败时文字与附件保留，便于直接重试
      if (accepted) {
        webCloneScaffoldRef.current = null;
        setValue("");
        writeDraft("");
      } else if (projectId && consumed.length > 0) {
        staging.restore(consumed);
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

  // 粘贴的图片没有磁盘路径：拦截后按字节保存为附件；纯文字照常粘贴。
  // 同步 files 为空时退回异步剪贴板（C-34）。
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

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // 与原型一致：Enter 发送，Shift+Enter 换行；Cmd/Ctrl+Enter 同样发送
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div
      aria-label="新建对话"
      className="flex min-h-0 flex-[1_1_0px] flex-col items-center overflow-y-auto bg-white px-5 py-6 max-[760px]:px-4 max-[760px]:py-5"
    >
      {/* 上下用 auto 外边距居中：内容超出视口时自动退为顶对齐，不会被裁掉顶部 */}
      <h1 className="m-0 mt-auto text-center font-serif text-[clamp(28px,3.4vw,40px)] font-semibold leading-[1.2] tracking-[-.01em] text-fg max-[560px]:text-[26px]">
        {webClone
          ? "让我们创建网站复刻"
          : chatMode === "prototype"
            ? "让我们创建原型"
            : "你想创作什么？"}
      </h1>
      <p className="mb-0 mt-2.5 text-center text-sm text-muted">好的作品，从这里开始</p>

      <div
        ref={zoneRef}
        data-drag-active={dragActive}
        className={`mt-8 w-[min(680px,100%)] rounded-2xl border border-border-soft bg-white shadow-[0_1px_2px_rgba(16,24,40,.04),0_2px_8px_rgba(16,24,40,.05)] transition-[border-color,box-shadow] duration-[180ms] ease-out focus-within:border-border focus-within:shadow-[0_2px_4px_rgba(16,24,40,.05),0_6px_18px_rgba(16,24,40,.08)] max-[760px]:mt-6 max-[560px]:rounded-[14px] ${dragActive ? "outline-2 outline-dashed outline-accent -outline-offset-4 bg-accent-soft" : ""}`}
      >
        {(staging.items.length > 0 || activeFileContext) && (
          <div className="flex flex-col gap-2 px-4 pt-4">
            {staging.items.length > 0 && (
              <AttachmentTray projectId={projectId} items={staging.items} onRemove={staging.remove} onRetry={staging.retry} />
            )}
            {activeFileContext ? <ActiveFileChip path={activeFileContext.path} /> : null}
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
          placeholder={
            hasActiveFile
              ? `让 Mainline 修改 ${activeFileContext?.name ?? activeFileContext?.path ?? ""}...`
              : webClone
                ? "粘贴想要复刻的网站链接，例如 https://example.com"
                : "把我的笔记变成演示文稿"
          }
          className={`block w-full resize-none border-0 bg-transparent px-5 pb-2 pt-[18px] text-lg leading-[1.55] text-fg outline-none placeholder:text-meta max-[560px]:px-4 max-[560px]:pb-1.5 max-[560px]:pt-3.5 max-[560px]:text-base ${
            hasActiveFile
              ? "min-h-[clamp(150px,20vh,210px)] max-h-[min(300px,32vh)]"
              : "min-h-[76px] max-h-[180px]"
          }`}
        />

        <div className="flex items-center gap-2 px-4 pb-3.5 pt-1.5">
          <ComposerPlusMenu
            onAttachFiles={() => void attach()}
            attachLoading={staging.uploading}
            workingDir={workingDir}
            notify={notify}
            triggerClassName={homeIcoCls}
          />
          <ModeChip
            value={chatMode}
            webClone={webClone}
            onChange={onChatModeChange}
            onWebCloneChange={onWebCloneChange}
          />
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

        <WorkingDirPicker control={workingDir} notify={notify} variant="strip" />
      </div>
      {/* 未选网站复刻时展示模式胶囊（原型 / 网站复刻）；选中网站复刻时展示示例站点卡片 */}
      <div className="mb-auto flex w-full flex-col items-center">
        {!webClone && (
          <ModePillRow
            onPickPrototype={() => onChatModeChange("prototype")}
            onPickWebClone={() => {
              onChatModeChange("prototype");
              onWebCloneChange(true);
            }}
          />
        )}
        {webClone && (
          <div className="mt-7 w-[min(680px,100%)]" data-testid="web-clone-examples">
            <p className="mb-2.5 text-center text-xs font-medium text-muted">试试复刻这些网站</p>
            <div className="grid grid-cols-4 gap-2.5 max-[560px]:grid-cols-2">
              {WEB_CLONE_EXAMPLES.map((example) => (
                <WebCloneExampleCard
                  key={example.domain}
                  domain={example.domain}
                  url={example.url}
                  onPick={(url) => {
                    webCloneScaffoldRef.current = null;
                    setValue(`${WEB_CLONE_SEED}${url}`);
                    textareaRef.current?.focus();
                  }}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

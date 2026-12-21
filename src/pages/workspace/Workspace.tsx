import { useRef, useState } from "react";
import { Toast } from "../../components/Toast";
import { detectKind, makeProjectName } from "../../data";
import type { AgentControl } from "../../components/AgentPicker";
import { useAgentCatalog, resolveSelection } from "../../hooks/useAgentCatalog";
import { useChat } from "../../hooks/useChat";
import { useColumnWidths, useMediaQuery } from "../../hooks/useColumnWidths";
import { usePreferences } from "../../hooks/usePreferences";
import { useProjects } from "../../hooks/useProjects";
import { useToast } from "../../hooks/useToast";
import type { ChatAttachment, ChatMode, Prefs } from "../../types";
import { CanvasPanel } from "./canvas/CanvasPanel";
import { ColumnDivider } from "./ColumnDivider";
import { ChatPane } from "./chat/ChatPane";
import type { WorkingDirControl } from "./chat/WorkingDirPicker";
import { AccountEntry } from "./preferences/AccountEntry";
import { ProjectSidebar } from "./projects/ProjectSidebar";

/**
 * 工作区页面：唯一的状态汇聚点，只持有被多个功能共享的数据：
 * - 项目（侧栏 / 对话 / 画布都要用）
 * - 生成状态 busy（对话与侧栏的切换策略要用）
 * - 偏好（设置弹窗 / 导出 / 全局配色要用）
 * - Toast（多处触发）
 * 其余状态（搜索词、输入内容、弹窗开关、视图模式等）都留在各自组件里。
 */
export function Workspace() {
  const toast = useToast();
  const projects = useProjects({ onError: () => toast.show("项目保存失败，请检查本地数据库") });
  const { prefs, savePrefs } = usePreferences();

  // 供应商控件：当前渠道的目录与选择（选择先对齐到目录，失效值回退为「默认」）
  const { catalog, status: catalogStatus } = useAgentCatalog(prefs.agent);
  const selection = resolveSelection(catalog, prefs.agentSelections[prefs.agent]);

  // 发送模式：输入区的「原型」开关，欢迎区与对话区共用同一份状态
  const [chatMode, setChatMode] = useState<ChatMode>("chat");

  const chat = useChat({
    activeProjectId: projects.current?.id ?? null,
    agent: prefs.agent,
    model: selection.model,
    effort: selection.effort,
    mode: chatMode,
    onError: () => toast.show("请求 daemon 失败"),
  });

  // 工作目录：属于当前项目，项目内所有对话共享；后端校验，失败由选择器提示
  const workingDir: WorkingDirControl = {
    dirs: projects.current?.linkedDirs ?? [],
    disabled: projects.current === null,
    onChange: async (dirs) => {
      const id = projects.current?.id;
      if (!id) return;
      await projects.setLinkedDirs(id, dirs);
    },
  };

  const agentControl: AgentControl = {
    agent: prefs.agent,
    selection,
    catalog,
    catalogStatus,
    onAgentChange: (agent) => savePrefs({ ...prefs, agent }),
    onSelectionChange: (patch) =>
      savePrefs({
        ...prefs,
        agentSelections: {
          ...prefs.agentSelections,
          [prefs.agent]: { ...selection, ...patch },
        },
      }),
  };
  const promptRef = useRef<HTMLTextAreaElement>(null);

  // 新建草稿且尚无消息：对话栏展示欢迎区（与原型 homeView 一致）
  const current = projects.current;
  const freshDraft = !!current && !!current.draft && !current.generated && chat.messages.length === 0;

  // 三栏宽度：窄屏（上下堆叠）时不使用拖动后的像素宽度
  const rowRef = useRef<HTMLDivElement>(null);
  const stacked = useMediaQuery("(max-width: 759.98px)");
  const columns = useColumnWidths(rowRef);
  const sidebarFixed = !stacked && columns.widths.sidebar !== null;
  const chatFixed = !stacked && columns.widths.chat !== null;

  // 策略：生成中禁止切换 / 新建项目
  const handleSelect = (id: string) => {
    if (chat.busy) return;
    projects.select(id);
  };

  const handleCreate = async () => {
    if (chat.busy) return;
    try {
      await projects.create();
      toast.show("已新建项目，开始描述你的需求吧");
    } catch (err) {
      console.error("[projects] 新建项目失败：", err);
      toast.show("新建项目失败");
    }
  };

  // 项目更多操作：生成中禁用（与切换、新建的策略一致）
  const handleRename = async (id: string, name: string) => {
    if (chat.busy) return;
    try {
      if (await projects.rename(id, name)) toast.show("已重命名");
    } catch (err) {
      console.error("[projects] 重命名失败：", err);
      toast.show("重命名失败");
    }
  };

  const handleDuplicate = async (id: string) => {
    if (chat.busy) return;
    try {
      const copy = await projects.duplicate(id);
      toast.show(`已复制为「${copy.name}」`);
    } catch (err) {
      console.error("[projects] 复制项目失败：", err);
      toast.show("复制项目失败");
    }
  };

  const handleDelete = async (id: string) => {
    if (chat.busy) return;
    const name = projects.projects.find((p) => p.id === id)?.name ?? "";
    try {
      await projects.remove(id);
      toast.show(`已删除「${name}」`);
    } catch (err) {
      console.error("[projects] 删除项目失败：", err);
      toast.show("删除项目失败");
    }
  };

  // 发送：首轮成功后，草稿项目按内容命名并转为已生成（与原型一致）
  const handleSend = async (text: string, attachments: ChatAttachment[]) => {
    const id = current?.id;
    if (!id) return;
    const wasDraft = !!current?.draft;
    // 只发附件时，项目名以附件名为依据
    const basis = text || attachments.map((item) => item.name).join(" ");
    const kind = detectKind(basis);
    const name = makeProjectName(basis, kind);
    const ok = await chat.send(text, { attachments });
    if (!ok) return;
    projects.finishGeneration(id, { kind, name });
    if (wasDraft) toast.show(`已生成：${name}`);
  };

  // 重试：沿用上一条用户消息；成功后与首轮一样，草稿项目按这条内容命名并转为已生成
  const handleRetry = async () => {
    const id = current?.id;
    const user = [...chat.messages].reverse().find((m) => m.role === "user");
    if (!id || !user) return;
    const wasDraft = !!current?.draft;
    const kind = detectKind(user.text);
    const name = makeProjectName(user.text, kind);
    const ok = await chat.retry();
    if (!ok) return;
    projects.finishGeneration(id, { kind, name });
    if (wasDraft) toast.show(`已生成：${name}`);
  };

  const handleSaveSettings = (next: Prefs) => {
    savePrefs(next);
    toast.show("已保存偏好设置");
  };

  return (
    <div
      role="application"
      aria-label="Mainline：AI 设计工作台"
      className="flex h-full w-full flex-col overflow-hidden bg-white"
    >
      <div ref={rowRef} className="flex min-h-0 flex-[1_1_0px] max-[760px]:flex-col">
        {/* 默认宽度与未拖动前的布局一致；拖动后改用保存的像素宽度（窄屏堆叠时不生效） */}
        <div
          data-column="sidebar"
          style={sidebarFixed ? { width: columns.widths.sidebar ?? undefined } : undefined}
          className={
            sidebarFixed
              ? "flex min-w-0 flex-none"
              : "flex w-[268px] min-w-0 flex-none max-[1120px]:w-[232px] max-[760px]:w-full"
          }
        >
          <ProjectSidebar
            projects={projects.projects}
            activeId={projects.activeId}
            onSelect={handleSelect}
            onCreate={handleCreate}
            onRename={handleRename}
            onDuplicate={handleDuplicate}
            onDelete={handleDelete}
            actionsDisabled={chat.busy}
            footer={<AccountEntry prefs={prefs} onSave={handleSaveSettings} />}
          />
        </div>
        <ColumnDivider
          kind="sidebar"
          label="调整项目栏宽度"
          active={columns.dragging === "sidebar"}
          handlers={columns.handlersFor("sidebar")}
        />
        <div
          data-column="chat"
          style={chatFixed ? { flex: `0 0 ${columns.widths.chat}px` } : undefined}
          className={chatFixed ? "flex min-w-0 flex-none" : "flex min-w-0 flex-[1_1_0px]"}
        >
          <ChatPane
            projectId={current?.id ?? null}
            messages={chat.messages}
            thinking={chat.thinking}
            reasoning={chat.reasoning}
            fresh={freshDraft}
            canSend={!chat.busy && current !== null}
            busy={chat.busy}
            textareaRef={promptRef}
            onSend={handleSend}
            onStop={chat.stop}
            onRetry={handleRetry}
            notify={toast.show}
            agentControl={agentControl}
            workingDir={workingDir}
            chatMode={chatMode}
            onChatModeChange={setChatMode}
            />
          </div>
        <ColumnDivider
          kind="canvas"
          label="调整对话栏宽度"
          active={columns.dragging === "canvas"}
          handlers={columns.handlersFor("canvas")}
        />
        <CanvasPanel
          project={projects.current}
          prefs={prefs}
          onSelectDevice={projects.setDevice}
          notify={toast.show}
        />
      </div>
      <Toast message={toast.message} visible={toast.visible} />
    </div>
  );
}

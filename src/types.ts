export type ProjectKind = "landing" | "mobile" | "slide";
export type Device = "desktop" | "tablet" | "mobile";
export type PaletteKey = "blue" | "green" | "ink" | "sky";
export type ExportFmt = "html" | "zip" | "png" | "pdf";
export type CanvasMode = "preview" | "code";
/** 预览注释状态（与 OpenDesign 的 PreviewCommentStatus 对齐） */
export type PreviewCommentStatus =
  | "open"
  | "attached"
  | "applying"
  | "needs_review"
  | "resolved"
  | "failed";

export interface PreviewCommentPosition {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 标记（Draw / Mark）类别：纯框 / 笔画 / 点选元素叠加笔画 */
export type PreviewVisualMarkKind = "click" | "stroke" | "click+stroke";

/** 评论附件选择类型：元素 / 多元素圈选 / 画布标记（视觉截图） */
export type PreviewCommentSelectionKind = "element" | "pod" | "visual";

/** 目标元素的计算样式白名单快照 */
export type PreviewCommentStyle = Record<string, string>;

/** 评论图片附件（Rust `PreviewCommentAttachment` 的镜像）：项目工作目录内相对路径 */
export interface PreviewCommentAttachment {
  path: string;
  name: string;
}

/** 预览上的持久化注释（Rust `PreviewComment` 的镜像） */
export interface PreviewComment {
  id: string;
  filePath: string;
  elementId: string;
  selector: string;
  label: string;
  /** 目标元素当时文本摘要 */
  text: string;
  /** 用户写的评论正文 */
  note: string;
  position: PreviewCommentPosition;
  htmlHint: string;
  style: PreviewCommentStyle;
  status: PreviewCommentStatus;
  pinSeq: number;
  sortKey: number;
  createdAt: number;
  updatedAt: number;
  /** 作者快照（本地用户档案）；旧评论可能为空 */
  authorId: string;
  authorName: string;
  authorColor: string;
  /** 作者类型：member（本地 / 团队成员）或 user（分享页外部作者） */
  authorKind: "member" | "user";
  /** 评论附带图片 */
  attachments: PreviewCommentAttachment[];
}

/** 本地用户档案：评论作者快照的唯一来源（单机应用，无账号体系） */
export interface LocalUserProfile {
  id: string;
  name: string;
  /** 头像底色（十六进制） */
  color: string;
}

/** 保存 / 编辑注释时提交的输入 */
export interface PreviewCommentInput {
  id?: string;
  filePath: string;
  elementId: string;
  selector: string;
  label: string;
  text: string;
  note: string;
  position: PreviewCommentPosition;
  htmlHint: string;
  style: PreviewCommentStyle;
  status?: PreviewCommentStatus;
  /** 编辑时省略表示保留原附件；新建时即图片列表 */
  attachments?: PreviewCommentAttachment[];
}

/** 随用户消息发送的评论上下文（Rust `CommentAttachment` 的镜像） */
export interface ChatCommentAttachment {
  id: string;
  order?: number | null;
  filePath: string;
  elementId: string;
  selector: string;
  label: string;
  comment: string;
  currentText?: string;
  pagePosition?: PreviewCommentPosition | null;
  htmlHint?: string;
  style?: PreviewCommentStyle;
  source?: "saved-comment" | "board-batch";
  /** 选择类型（缺省 element；标记为 visual） */
  selectionKind?: PreviewCommentSelectionKind;
  /** 标记合成截图的项目相对路径 */
  screenshotPath?: string;
  /** 标记类别（visual 使用） */
  markKind?: PreviewVisualMarkKind;
  /** 标记意图说明（visual 使用） */
  intent?: string;
  /** 多元素圈选成员数量（pod 使用） */
  memberCount?: number;
  /** 评论正文已作为任务正文发送时标记为 query，避免在提示词里重复 */
  commentContext?: "query" | "context";
  /** 随评论一起发送的图片 */
  imageAttachments?: PreviewCommentAttachment[];
}
export type AgentChannel =
  | "claude"
  | "codebuddy"
  | "codex"
  | "grok-build"
  | "opencode"
  | "qoder"
  | "trae-cli"
  | "pi"
  | "qwen"
  | "kimi"
  | "deepseek"
  | "deepseek-harness"
  | "mimo";

/** 本机 CLI 不可用的诊断原因（Rust `AgentDetection.reason` 的镜像） */
export type AgentDetectionReason =
  | "not-on-path"
  | "configured-bin-invalid"
  | "not-executable"
  | "shim-broken"
  | "runtime-profile-incompatible";

/** daemon `detect_agents` 返回的单渠道探测结果（Rust `AgentDetection` 的镜像） */
export interface AgentDetection {
  id: AgentChannel;
  name: string;
  /** 展示用命令名 */
  bin: string;
  /** 是否可调用；启动 `--version` 成功、超时或普通非零退出都视为可用 */
  available: boolean;
  /** 解析到的可执行文件路径（找不到或配置无效时缺省） */
  path?: string;
  /** `--version` 首行；读不到时为缺省（仍算可用） */
  version?: string | null;
  reason?: AgentDetectionReason;
  /** 可直接展示的中文诊断消息 */
  message?: string;
  /** 补充信息：无效的覆盖值、不可执行的路径等 */
  detail?: string;
  /** `not-on-path` 时已搜索的目录（最多 24 个） */
  searchedDirs?: string[];
  installUrl?: string;
  docsUrl?: string;
}
/** 发送模式：普通对话，或按原型生成（输入区的「原型」开关决定） */
export type ChatMode = "chat" | "prototype";

/** 原型项目元数据（与 OpenDesign 的 ProjectMetadata 常用字段对齐） */
export interface ProjectMetadata {
  /** 目标平台：responsive / web / mobile / desktop / multi-platform 等 */
  platform?: string;
  /** 多平台目标列表；多个目标时提示词会按目标拆分 HTML 文件 */
  platformTargets?: string[];
  includeLandingPage?: boolean;
  includeOsWidgets?: boolean;
  entryFile?: string;
  fidelity?: string;
  /** 项目主目录（外部文件夹）；缺省时使用应用托管目录 */
  baseDir?: string;
  /** 绑定的设计系统包 ID */
  designSystemId?: string;
  /** 项目意图：`web-clone` 表示网站复刻 */
  intent?: string;
}

/** 关联目录来源：引用其它项目，或关联本地代码目录 */
export type LinkedDirKind = "project" | "local-code";

/** 带来源语义的关联目录上下文（对应 Rust `LinkedDirContext`） */
export interface LinkedDirContext {
  /** canonical 绝对路径 */
  dir: string;
  kind: LinkedDirKind;
  /** 展示名称：项目名或文件夹名 */
  label?: string;
  /** kind 为 project 时的来源项目 ID */
  sourceProjectId?: string;
}

/** 可被引用的其它项目及其真实工作目录 */
export interface ReferenceProject {
  id: string;
  name: string;
  dir: string;
  kind: ProjectKind;
  updatedAt: number;
}

export type ProjectVisibility = "personal" | "team";

export interface Project {
  id: string;
  name: string;
  kind: ProjectKind;
  generated: boolean;
  device: Device;
  /** 项目类型：普通对话或原型项目；首轮发送时按发送模式确定，之后不随发送模式改变 */
  mode: ChatMode;
  /** 所属工作空间（旧项目为 local-personal 本机空间） */
  workspaceId: string;
  /** 项目可见性：personal 仅自己可见（默认），team 共享到当前团队空间 */
  workspaceVisibility: ProjectVisibility;
  /** 最后更新时间（毫秒时间戳），展示时再换算为相对时间 */
  updatedAt: number;
  draft?: boolean;
  /** 是否有进行中的回合（侧栏据此显示「生成中」；切换项目不会中断运行） */
  running?: boolean;
  /** 本地工作目录（绝对路径）：agent 经 `--add-dir` 读取，项目内所有对话共享 */
  linkedDirs: string[];
  /** 与 linkedDirs 一一对应的来源上下文（project / local-code + label） */
  linkedDirContexts: LinkedDirContext[];
  /** 原型项目元数据（平台目标、落地页、OS 小组件等） */
  metadata: ProjectMetadata;
}

/** 工具行的语义类别（对齐 OpenDesign 的分类：读 / 写 / 改 / 删 / 搜 / 执行 / 生成 / 未知） */
export type ToolKind = "read" | "write" | "edit" | "delete" | "search" | "exec" | "image" | "other";

/** 工具行里的文件引用：完整路径与展示用文件名 */
export interface ToolFile {
  path: string;
  label: string;
}

/** 文件改动量（按入参里的正文行数统计；拿不到时不伪造） */
export interface ToolDelta {
  added: number;
  removed: number;
}

/** 一次工具调用的展示信息（实时与历史还原共用同一套派生字段） */
export interface ToolCall {
  id: string;
  name: string;
  /** 输入的简短摘要，例如文件路径或命令 */
  summary: string;
  /** 展开详情中的完整输入（格式化 JSON） */
  input: string;
  /** 本步写入 HTML 的最后一段可见文字：构建预览的焦点光标据此定位（没有则为 null） */
  anchor?: string | null;
  /** 工具输出，运行中时为 undefined */
  output?: string;
  /** stopped：回合被停止时仍未结束的工具（中性显示，不是失败） */
  status: "running" | "done" | "error" | "stopped";
  /** 语义类别：决定行首图标与展示方式 */
  kind: ToolKind;
  /** 行标题：description 优先，其次命令 / 搜索模式，最后工具名 */
  title: string;
  /** 标题是原始命令（命令工具没有 description）：展示为「执行 <命令>」 */
  rawTitle: boolean;
  /** 工具入参直指的文件，或从静态 shell 命令里恢复出的唯一目标文件 */
  file?: ToolFile;
  /** 命令工具的原始命令 */
  command?: string;
  /** 搜索工具搜索的模式（从入参或命令里抽取；抽不出则不伪造） */
  pattern?: string;
  /** 文件改动量 */
  delta?: ToolDelta;
}

/**
 * 用户随消息发送的附件（与 OpenDesign 的 `ChatAttachment` 一致的形状）。
 * `path` 是相对项目工作目录的路径，文件已经复制进工作目录，agent 按路径读取。
 */
export interface ChatAttachment {
  path: string;
  name: string;
  kind: "image" | "file";
  size?: number | null;
  /** 用户挑选的顺序（从 0 开始） */
  order?: number | null;
  /**
   * 仅前端：输入区上传创建的副本（C-46）。未发送前从托盘移除时清理磁盘文件；
   * 后端不持久化此字段，已发送/已入库的附件由后端引用检查保护。
   */
  owned?: boolean;
}

/** 从消息正文选中的引用（C-11）：发送时折成 Markdown 引用块放在消息正文前 */
export interface ChatQuote {
  id: string;
  text: string;
}

/** 生成期间排队的下一条发送（C-12）：附件已保存在项目工作目录里 */
export interface QueuedSend {
  id: string;
  text: string;
  attachments: ChatAttachment[];
  /** 随消息排队的原型评论上下文 */
  commentAttachments?: ChatCommentAttachment[];
  createdAt: number;
}

export type FeedbackRating = "positive" | "negative";

export type FeedbackReasonCode =
  | "matched_request"
  | "strong_visual"
  | "useful_structure"
  | "easy_to_continue"
  | "followed_design_system"
  | "missed_request"
  | "weak_visual"
  | "could_not_run"
  | "too_slow"
  | "incomplete_output"
  | "hard_to_use"
  | "missed_design_system"
  | "other";

/** 助手回复完成行的反馈（C-19）：赞 / 踩与可选原因 */
export interface ChatMessageFeedback {
  rating: FeedbackRating;
  reasonCodes?: FeedbackReasonCode[];
  customReason?: string;
  reasonsSubmittedAt?: number;
  createdAt?: number;
  updatedAt?: number;
}

/** 完成行上的一次反馈变更：`null` 表示取消赞 / 踩 */
export interface ChatMessageFeedbackChange {
  rating: FeedbackRating;
  reasonCodes?: FeedbackReasonCode[];
  customReason?: string;
  reasonsSubmittedAt?: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  /** 用户消息随附的附件；没有附件时缺省 */
  attachments?: ChatAttachment[];
  /** 用户消息随附的原型评论上下文；没有时缺省 */
  commentAttachments?: ChatCommentAttachment[];
  /** 存在时此消息渲染为工具行，而不是文字气泡 */
  tool?: ToolCall;
  /** 存在时此消息渲染为可折叠的思考过程（默认收起），text 为空 */
  thinking?: string;
  /** 存在时为执行过程中的文字叙述（完成标记之前的文字）：收进执行壳，不显示为气泡 */
  narration?: boolean;
  /** 原型两轮机制：规划轮的可读结论（固定为气泡，后续生产轮的过程叙述不会折叠它） */
  plan?: boolean;
  /** 原型两轮机制：生产轮开始的分界标记（空文本，仅用于渲染分隔与阶段提示） */
  phase?: "production";
  /**
   * 存在时此消息渲染为错误卡片：本轮运行失败的原因。
   * retryable 表示可以重试（失败的回合已记录在库中，重试沿用同一条用户消息）
   */
  error?: { message: string; retryable: boolean };
  /**
   * 仅用于回合的起点（用户消息）：本轮被用户停止。执行壳头显示「已停止」，秒数定格在停止时刻。
   */
  stopped?: boolean;
  /** 运行中追加的引导消息（C-13）：显示为用户气泡，但不作为新回合的计时起点 */
  steer?: boolean;
  /** 乐观插入的引导消息标识：delivered 失败时仅回滚这一条 */
  steerId?: string;
  /** 消息自身的创建/发送时刻：用户消息为发送时刻，助手消息为落库时刻（用于时间显示） */
  createdAt?: number;
  /** 本消息开始出现的时刻（毫秒时间戳）；仅实时产生的消息有，历史消息没有 */
  startedAt?: number;
  /** 最近一次收到该消息相关事件的时刻（毫秒时间戳），用于计算执行过程的耗时 */
  updatedAt?: number;
  /** 乐观插入消息的本地标识：用于回写发送失败状态与重试（C-45） */
  localId?: string;
  /** 启动回合前发送失败（C-45）：用户气泡保留、显示原因并常驻「重试」 */
  sendFailed?: boolean;
  /** 发送失败的原因（用户气泡下方红字） */
  sendError?: string;
  /** 数据库中的消息序号：历史还原与实时结束时用于保存反馈 / 重试失败发送 */
  seq?: number;
  /** 助手回复完成行的赞 / 踩反馈（C-19） */
  feedback?: ChatMessageFeedback;
}

export interface HistoryItem {
  id: string;
  kind: ProjectKind;
  prompt: string;
  time: string;
  current?: boolean;
}

export type Chats = Record<string, ChatMessage[]>;
export type Histories = Record<string, HistoryItem[]>;

export interface KindMeta {
  label: string;
  glyph: "layout" | "phone" | "slide";
  summary: string;
  url: string;
}

/** 某个供应商下的模型与推理强度；`default` 表示不指定，交给 CLI 决定 */
export interface AgentSelection {
  model: string;
  effort: string;
}

/** 供应商可选项（模型 / 推理强度共用的形状） */
export interface AgentOption {
  id: string;
  label: string;
}

/** daemon `agent_catalog` 返回的目录（Rust `AgentCatalog` 的镜像） */
export interface AgentCatalog {
  models: AgentOption[];
  efforts: AgentOption[];
  /** 是否从本机 CLI 实时读取到了列表 */
  live: boolean;
}

/** 可选的完成提示音音色（与 OpenDesign 的提示音集合一致） */
export type SoundId =
  | "ding"
  | "chime"
  | "two-tone-up"
  | "pluck"
  | "buzz"
  | "two-tone-down"
  | "thud";

/** 系统偏好里的通知与提示音配置 */
export interface NotificationPrefs {
  /** 完成提示音总开关：一轮任务结束时播放 */
  soundEnabled: boolean;
  successSoundId: SoundId;
  failureSoundId: SoundId;
}

export interface Prefs {
  agent: AgentChannel;
  palette: PaletteKey;
  exportFormat: ExportFmt;
  /** 每个供应商各自记住自己的模型与推理强度 */
  agentSelections: Record<AgentChannel, AgentSelection>;
  /** 全局规则：注入每轮系统提示词，在所有项目中作为默认指令生效 */
  customInstructions: string;
  /** 本地用户档案：用于评论作者展示与后续「我的评论」筛选 */
  profile: LocalUserProfile;
  /** 系统偏好：完成提示音开关与成功 / 失败音色 */
  notifications: NotificationPrefs;
}

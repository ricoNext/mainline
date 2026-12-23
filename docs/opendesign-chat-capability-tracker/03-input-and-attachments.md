# 输入体验与附件（P1）

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

## P1：输入体验与扩展性

- [x] `C-10` 附件
  - OpenDesign：`ChatAttachment`，`runtime/chat/attachment.ts`，
    `ComposerPlusMenu.tsx`，`server.ts` 中的 `uniqueUploadFileName` 与 `handleProjectUpload`，
    `chat-prompt-inputs.ts` 中的 `formatProjectAttachmentHint`
  - Mainline 现状（已完成）：附件复制到项目工作目录根下（与 OpenDesign 一致），同名时在扩展名
    前追加 `-N`；类型由扩展名与 MIME 判断；单个文件上限 200MB。欢迎区与输入区的「+」按钮
    选择文件，支持拖入输入区（悬停时虚线高亮，只在输入区内接收）与粘贴图片（粘贴的图片没有
    磁盘路径，按字节保存）。上传最多 4 个并发，
    失败项显示「重试」，可移除。发送时只带已就绪的附件，并按添加顺序（`order`）以相对路径写入
    本轮指令段（位于用户请求之后），附带“第一个附件”等指代的映射说明。发送后的用户消息上方
    显示附件卡片；附件存入 `messages.attachments_json`（迁移 006），历史回放时同样提示 agent。
  - 与 OpenDesign 的差异：
    - 每个请求只上传一个文件（OpenDesign 每次最多 12 个）；上传字节时文件名必须是 ASCII
      （请求头的限制）。
    - 发送时失败的附件不会被带走，仍留在输入区，便于重试或移除。
    - 目前只有 Rust 单元测试与无头 Chrome 的界面验证；尚未用真实 agent 实测读取附件。
    - 其余未对齐的附件能力与缺陷见 `C-33` 至 `C-48`。
  - 验证：`cargo test --lib` 82 项通过（新增附件与历史的测试），`tsc --noEmit` 通过，无头 Chrome
    验证选择文件、上传失败与重试、粘贴图片、托盘计数、发送参数（仅成功项）、仅附件发送、
    发送后的附件卡片与历史显示
  - 目标：支持选择文件、图片并随消息发送

- [x] `C-11` `@` 引用与选区引用
  - OpenDesign：`composer/MentionNode.ts`，`quote-selection.ts`，`QuoteBar.tsx`
  - Mainline 现状（已完成）：
    - `@` 项目文件引用：输入框中以空白开头的 `@query` 打开项目文件列表（`prototype_project`，按路径/文件名过滤，最多 8 条），支持 `↑`/`↓`、`Enter`/`Tab` 选择与 `Esc` 收起；选中后插入 `@相对路径 `，并把该文件以已就绪附件放入托盘（引用已有文件，不重复复制到工作目录）。
    - 选区引用：消息区选中至少 2 个字符时，在选区上方（空间不足则下方）显示固定「引用」浮条（`QuoteSelectionBar`）；点击后把折叠空白的引文加入输入区（按项目保存在 ChatPane），重复选择提示“这段文字已经在引用里了”。引用以 OpenDesign 同款的 `N 条引用` 芯片展示（hover 查看全文、前导图标换成清除键）。发送时按 `> 引文` 每条一行折在正文前，空一行后接正文；只引用不写正文也可发送；发送未受理时恢复引用、正文与附件。
    - 差异：尚未关联具体消息 id（暂不支持回跳定位）；`@` 弹层显示在输入区内部的托盘下方，不是独立定位浮层。
  - 验证：`npx tsc --noEmit`、`npm run build`、Vite SSR 冒烟（引用纯函数折叠/规整、`QuotedRefs` 芯片与浮层、`QuoteSelectionBar` 空渲染）通过；尚未在真实窗口中点验选区定位与 @ 按键交互。

- [x] `C-12` 排队发送
  - OpenDesign：`QueuedSendStack.tsx`
  - Mainline 现状（已完成）：按项目在 Workspace 维护队列（`queuedSends: Record<projectId, QueuedSend[]>`）；生成中发送不打断当前回合并入队。当前项目空闲时自动按顺序派发队首（`dispatchQueuedSend`，防重入），发送成功后走原有的命名/生成状态更新。队列行折叠成最多 3 层并显示摘要（空正文显示“仅附件（N）”）；支持「引导对话」（优先按 `C-13` 追加到运行中的回合，无法引导时回退为把该项提到队首并停止当前回合后由自动派发立即发出）、编辑（取回正文与附件、移除该项并聚焦输入框）与移除。输入区在生成中且无草稿时显示停止按钮，有草稿时显示发送按钮（title「加入发送队列」）。
  - 差异：队列只在内存中，未做 localStorage 持久化；未做拖拽重排；派发失败时该项已从队列移除（不自动重新入队）。
  - 验证：`npx tsc --noEmit`、`npm run build`、Vite SSR 冒烟（4 条队列的层叠/摘要/引导对话按钮、空队列、busy 且有草稿时显示停止按钮）通过；尚未在真实窗口中点验队列切换与自动派发。

- [x] `C-13` 运行中追加指令（steer）
  - OpenDesign：`POST /api/runs/:id/steer`（`routes/runs.ts`）
  - Mainline 现状（已完成）：Claude Code 兼容 CLI 在 `stream-json` 输入模式下保持 stdin 打开时，可接收运行中追加的 `user` 帧并将其作为本轮中途引导交给模型，不重启进程、不结束回合（工具执行中写入会等当前工具完成后交给模型）。`claude::run_stream` 把本轮 stdin 存入 `SharedStdin` 槽位，`RunningSessions` 随 `chat` 的占用登记（`RunLease::set_stdin`）并在收到 `result`、读取出错或取消时关闭；新增 `steer_chat` 命令：校验项目、附件与运行中 stdin，写入 `message + attachments::prompt_hint` 后把引导消息与附件入库，送达返回 `true`，无可用 stdin 或写入失败返回 `false`。前端 `useChat.steer` 先乐观插入带 `steer` 标记的用户气泡（`isTurnAnchor` 排除 steer，沿用原回合的计时、过程归属与结束行；失败只回滚该 `steerId`），队列行「引导对话」优先调用它，送达后移除队列项并提示“已引导当前回合”，未送达则回退“停止当前回合后优先发送”；`MessageList` 对 steer 气泡前后的过程段落继续沿用原回合起点。
  - 差异与边界：依赖 CLI 支持运行中 `user` 帧（本机 Claude Code 2.1.355 已实测，CodeBuddy 未实测）；CLI 会在当前工具调用完成后才处理引导，并非硬中断；历史库不保存 steer 标记，重新打开后按普通用户消息展示；本轮 `result` 与引导写入的极小并发窗口按未送达回退。
  - 验证：`cargo test --lib` 132 项通过（含 `encodes_user_message_as_stream_json_line`、`steering_writes_to_same_cli_stdin_before_result`、`stdin_slot_is_registered_per_lease_for_steering`），`npx tsc --noEmit`、`npm run build`、Vite SSR 冒烟（steer 用户气泡渲染与 `isTurnAnchor` 排除）通过；本机 Claude Code 2.1.355 原始 stream-json 探针实测运行中追加后同一轮输出 `STEER_OK`；尚未通过真实窗口中的 Mainline 全链路点验 steer。
  - 目标：生成过程中可向 agent 补充指令，无需等待本轮结束

- [ ] `C-14` 多 agent 运行时
  - OpenDesign：`runtimes/defs/` 下约 25 个 CLI 定义，例如 Claude、Codex、
    Copilot、Cursor Agent、OpenCode、Kimi 等
  - Mainline 现状：仅 `claude` 与 `codebuddy` 两个渠道
  - 目标：抽象 agent 适配层，便于接入更多 CLI

- [ ] `C-15` 多协议接入
  - OpenDesign：`agent-protocol/` 下有 `acp`、`codex-app-server`、
    `pi-rpc`、`dsh-profile` 等协议实现
  - Mainline 现状：仅使用 Claude Code 的 stream-json 协议
  - 目标：按协议分层实现，至少支持 ACP

## P1 补充：附件后续

以下能力在 `C-10` 之后仍未与 OpenDesign 对齐，或已有实现但存在缺陷。
按编号逐项跟进，完成后将复选框改为 `[x]`。

- [x] `C-33` 拖入文件夹时的拒绝提示
  - OpenDesign：`ChatComposer.tsx` 的 `handleDrop`（`dataTransferContainsDirectory`），
    提示文案 `chat.attachmentFolderUnsupported`
  - Mainline 现状（已完成）：新增 Rust `attachment_path_directories`（纯函数 `directory_paths` + 单元测试）与前端 `addDropPaths`；拖入前先检查路径，包含文件夹时整次拒绝并提示“文件夹无法作为附件拖入，请改为选择其中的文件。”，不创建失败卡。欢迎区与输入区都已接入。
  - 验证：`cargo test --lib` 129 项通过（含 `directory_paths_only_reports_folders`）；Vite SSR 冒烟通过。

- [x] `C-34` 粘贴截图的剪贴板兜底
  - OpenDesign：`ChatComposer.tsx` 的 `handlePasteFiles` 与
    `uploadClipboardImagesFromAsyncClipboard`（`navigator.clipboard.read()`）
  - Mainline 现状（已完成）：`handlePaste` 优先读取同步的 `clipboardData.files`；为空时调用 `readClipboardImageFiles()`，通过 `navigator.clipboard.read()` 读取图片项并生成截图文件加入托盘；不支持或失败时静默返回空列表。

- [x] `C-35` 图片预览弹窗
  - OpenDesign：`ChatComposer.tsx` 中的图片预览层，Esc 关闭
  - Mainline 现状（已完成）：待发送托盘与已发送行中的就绪图片可点击（`attachment-preview`），通过 portal 打开预览弹窗，显示文件名与图片，支持 Esc、点击遮罩、关闭按钮关闭（`AttachmentPreviewModal`）。

- [x] `C-36` 托盘翻页箭头
  - OpenDesign：`ChatComposer.tsx` 的 `composer-att-wrap`，附件溢出时显示左右箭头
  - Mainline 现状（已完成）：待发送托盘与已发送附件行改为单行横向滚动、隐藏滚动条；根据 `attachmentNavState` 只在对应方向还有内容时显示左右翻页按钮（`staged-att-nav-prev/next`、`sent-att-nav-prev/next`），点击按 `attachmentNavDelta` 平滑滚动（兼容 RTL）。

- [x] `C-37` 发送后的附件可点开
  - OpenDesign：`ChatPane.tsx` 的 `UserAttachmentRow`，文件卡通过 `onRequestOpenFile`
    打开项目中对应的文件
  - Mainline 现状（已完成）：已发送的图片继续点击预览（见 `C-35`）；文件卡新增可点击按钮（`attachment-open`，
    支持键盘操作与 `aria-label="打开 <文件名>"`），点击后经 `MessageList` 上下文把路径交给 `Workspace`，
    生成 `openFileRequest` 交给 `CanvasPanel` 在右侧文件工作区打开对应项目标签；文件不存在时提示
    “未找到文件：<路径>”。待发送托盘的卡片仍保持原有移除/重试行为。
  - 验证：Vite SSR 冒烟验证文件卡为可点击按钮、图片不渲染打开按钮、无回调时保持不可点，
    以及 `MessageList` 把回调透传到已发送附件；真实窗口点击尚未点验。

- [x] `C-38` 发送时间悬停显示
  - OpenDesign：`ChatPane.tsx` 中用户消息 hover 时显示 `HH:mm`（`formatMessageClock`）
  - Mainline 现状：用户气泡下方 hover/focus-within 显示 `HH:mm`，并附带复制按钮；历史与实时消息均通过 `createdAt` 取时间
  - 目标：用户消息 hover 时显示发送时刻

- [x] `C-39` 文件名截断规则
  - OpenDesign：`runtime/chat/attachment.ts` 的 `splitFileName`、`fileNameTail`、
    `middleTruncateFileName`：扩展名与末尾的版本号或英文词不参与截断，按实际宽度测量
  - Mainline 现状（已完成）：抽出 `attachmentText.ts`，实现 `splitFileName`、`fileNameTail`、`middleTruncateFileName`（按 canvas 实际测宽，保留后缀与末尾版本号/英文词，从中间省略）、`formatAttachmentSize`、`attachmentNavState` / `attachmentNavDelta`。文档卡固定宽 180px，主名按可用宽度中间省略、扩展名完整显示；滚动监听、字体加载完成与窗口尺寸变化时重新测量。
  - 验证：Vite SSR 冒烟断言了切分、后缀、截断与导航方向规则通过。

- [x] `C-40` 当前打开的文件自动附带为上下文
  - OpenDesign：`ChatComposer.tsx` 的 `sendComposedTurn` 会把 `activeFileContext` 作为附件发出；
    `appendContextAttachment` 由文件树与 `@` 引用添加
  - Mainline 现状（已完成）：
    - 文件工作区：右侧 `CanvasPanel` 对所有已创建项目显示，普通对话项目展示文件标签栏、`DesignFiles`
      文件面板与查看器（普通项目空目录展示上传入口；原型项目保留构建预览与生成占位）；任意 HTML
      文件都可直接预览，字体/二进制文件显示信息占位。当前打开标签通过 `onActiveFileChange` 回传给
      `Workspace`，并映射为 `ChatAttachment`（图片按 `kind/mime` 判定）。
    - 输入区：`PromptComposer` 与 `WelcomeHome` 都显示 `composer-active-file`「编辑中」芯片，发送时通过
      `withActiveFileContext` 把活动文件放在附件最前（已有同路径附件时不重复）；仅活动文件上下文也可发送，
      发送未受理时恢复用户消费的附件，活动文件继续自动附带。
    - 文件树与 `@`：`DesignFiles` 的文件卡与文件行增加「添加到对话上下文」按钮，通过
      `mainline:attach-context` 自定义事件把就绪附件放入当前输入区托盘（`useContextAttachmentEvents`
      按项目过滤）；`@` 引用的原有托盘添加逻辑保持不变。
  - 验证：Vite SSR 冒烟验证活动文件前置/去重/类型推断、两处「编辑中」芯片、仅活动文件可发送、
    文件面板与文件行的添加上下文按钮；TS 类型检查与构建通过；真实窗口的交互与持久化尚未点验。

- [x] `C-41` 加号菜单统一入口
  - OpenDesign：`ComposerPlusMenu.tsx`，菜单包含添加文件、Figma 导入、插件、连接器、MCP、
    工作目录等入口。素材库入口由 `features/libraryUi.ts` 的 `LIBRARY_UI_VISIBLE` 控制，当前隐藏
  - Mainline 现状（已完成）：新增 `ComposerPlusMenu`，向上弹出菜单；当前提供「添加文件」（上传中禁用并显示旋转图标）、选择/更换工作目录、当前工作目录列表与清除、最近使用目录（最多 5 条）。点击菜单外部或 Esc 收起；欢迎区与输入区的「+」按钮都改为打开该菜单。未加入的入口按需后续逐步补充，素材库暂不做。
  - 验证：Vite SSR 冒烟验证触发按钮与菜单挂载；尚未在真实窗口中点验弹层定位与工作目录选择流程。

- [ ] `C-42` 标注截图与评论附件
  - OpenDesign：`ChatComposer.tsx` 的 `ChatCommentAttachment`，标注截图随消息发送
  - Mainline 现状：没有标注能力
  - 依赖：对话内评论（`C-21`）

- [x] `C-43` 子目录上传
  - OpenDesign：`server.ts` 的 `projectUpload`，表单字段 `dir` 把文件放入当前查看的子目录
  - Mainline 现状（已完成）：`DesignFiles` 顶部与空态新增「上传」按钮，目标为面包屑当前目录
    （`data-testid="design-files-upload"`），上传成功后刷新文件列表并打开最后上传的文件。后端
    `attachments::import_paths_into` 通过 `prototype::normalize_relative_path` 与
    `resolve_relative_path` 校验并解析目标子目录（拒绝绝对路径、`..`、隐藏目录与越界符号链接），
    在子目录内按同名 `-N` 规则保存，附件 `path` 返回相对工作目录的 `dir/file`；`import_attachment_paths`
    新增可选 `dir` 参数，前端 `importAttachmentPaths(projectId, paths, dir?)` 透传。
  - 验证：`cargo test --lib` 134 项通过，新增子目录导入与非法目标目录两项单测；Vite SSR 冒烟验证
    文件面板上传按钮与空态文案；真实系统文件选择器和上传流程尚未在窗口中点验。

- [ ] `C-44` 附件存放位置
  - OpenDesign：`server.ts` 的 `projectUpload`。导入本地文件夹的项目（`metadata.baseDir`）
    附件直接写入用户目录，与 agent 看到的路径一致；普通项目写入 `.od/projects/<id>/`
  - Mainline 现状：所有附件写入 `app_data/workspaces/<id>`，不写入用户关联的目录
    （`C-32` 的 `linkedDirs`）
  - 目标：决定是否与关联目录统一；若统一，需同时调整路径校验与清理策略

- [x] `C-45` 发送失败的用户消息
  - OpenDesign：`types.ts` 的 `sendFailed`，用户气泡下方显示红字说明，并常驻「重试」
  - Mainline 现状：启动前发送失败（未受理）不再伪造助手错误卡片，改为保留用户气泡并标红原因，
    操作行（时间 → 复制 → 常驻「重试」）与 OpenDesign 一致；无文字仅附件的失败也会显示重试，
    已提交的表单答案失败时不被隐藏。
  - 实现：数据库迁移 008 为 `messages` 增加 `send_failed`、`send_error`、`feedback_json`；
    新增 `record_failed_send`（首次插入失败用户行，重试失败只更新原因）与 `chat` 的
    `retry_failed_seq`（重新发送时清掉失败标记并复用同一条消息，成功后沿用该序号）；
    `build_prompt` 排除尚未成功发出的失败用户消息。前端 `useChat.resendFailed` 重发失败气泡，
    运行期错误仍保留 `C-08` 的错误卡片与重试。
  - 验证：Rust `history` 往返/清除/附件引用单测，`cargo test --lib` 137 项通过；Vite SSR 冒烟覆盖
    红字原因、常驻重试、仅附件失败、表单答案保留与不产生执行壳；尚未在真实窗口点验重试全链路。

- [x] `C-46` 移除附件后清理磁盘文件
  - OpenDesign：同样不删除磁盘文件（`removeStaged` 只更新列表），属于两边共有的问题
  - Mainline 现状：Mainline 已补齐。输入区移除/取消上传的未发送附件副本会删除磁盘文件；从项目文件
    引用（`@`、文件树上下文、活动文件）恢复的项不带 `owned`，不删项目文件；上传过程中被移除的项
    在上传完成后立即清理。
  - 实现：新增后端命令 `delete_attachment`，仅允许工作目录内的普通文件（拒绝绝对路径、`..`、
    符号链接与目录），并先检查是否被任何用户消息附件引用（已发送、失败待重试、失败后恢复草稿的附件
    均保留）。前端 `useAttachments` 为上传副本标记 `owned`，移除时调用删除命令。
  - 验证：Rust `attachments` 越界/符号链接/目录/隐藏文件与引用保护单测，`cargo test --lib` 通过；
    真实窗口中的移除与上传竞态尚未点验。

- [ ] `C-47` 真实 agent 读取附件的验证
  - Mainline 现状：只有 Rust 单元测试与无头 Chrome 测试，尚未用 CodeBuddy 或 Claude
    实际验证 agent 能按相对路径读取附件
  - 目标：用真实 CLI 完成一轮带附件的对话，并记录结果

- [ ] `C-48` 真实窗口中的拖放验证
  - Mainline 现状：拖放坐标已按平台修正（macOS 与 Linux 为逻辑坐标，Windows 为物理像素），
    但只在模拟环境中验证，尚未在真实窗口中完整验证
  - 目标：在 macOS 与 Windows 上各拖入一次文件，确认高亮与导入正常

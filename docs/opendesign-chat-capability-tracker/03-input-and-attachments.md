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

- [ ] `C-11` `@` 引用与选区引用
  - OpenDesign：`composer/MentionNode.ts`，`quote-selection.ts`，`QuoteBar.tsx`
  - Mainline 现状：无
  - 目标：可引用项目文件或消息中的选中文本

- [ ] `C-12` 排队发送
  - OpenDesign：`QueuedSendStack.tsx`
  - Mainline 现状：无，生成中无法输入下一条
  - 目标：生成中可继续输入，消息按顺序排队发送

- [ ] `C-13` 运行中追加指令（steer）
  - OpenDesign：`POST /api/runs/:id/steer`（`routes/runs.ts`）
  - Mainline 现状：无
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

- [ ] `C-33` 拖入文件夹时的拒绝提示
  - OpenDesign：`ChatComposer.tsx` 的 `handleDrop`（`dataTransferContainsDirectory`），
    提示文案 `chat.attachmentFolderUnsupported`
  - Mainline 现状：后端拒绝非文件并返回错误，前端生成一张失败卡，点击「重试」无效。
    这是需要优先修复的缺陷
  - 目标：拖入文件夹时直接提示“不支持文件夹”，不生成失败卡

- [ ] `C-34` 粘贴截图的剪贴板兜底
  - OpenDesign：`ChatComposer.tsx` 的 `handlePasteFiles` 与
    `uploadClipboardImagesFromAsyncClipboard`（`navigator.clipboard.read()`）
  - Mainline 现状：只读取 `clipboardData.files`，部分 WebView 中粘贴截图会静默失败
  - 目标：没有同步文件时，退回异步剪贴板读取图片

- [ ] `C-35` 图片预览弹窗
  - OpenDesign：`ChatComposer.tsx` 中的图片预览层，Esc 关闭
  - Mainline 现状：没有预览，缩略图只能通过 `title` 看到文件名
  - 目标：点击缩略图弹出预览，Esc 或点击遮罩关闭

- [ ] `C-36` 托盘翻页箭头
  - OpenDesign：`ChatComposer.tsx` 的 `composer-att-wrap`，附件溢出时显示左右箭头
  - Mainline 现状：只能横向滚动，没有按钮
  - 目标：附件溢出时显示左右翻页按钮

- [ ] `C-37` 发送后的附件可点开
  - OpenDesign：`ChatPane.tsx` 的 `UserAttachmentRow`，文件卡通过 `onRequestOpenFile`
    打开项目中对应的文件
  - Mainline 现状：已发送的附件卡不可点击
  - 目标：图片可预览，文件可在文件查看器中打开（依赖 `C-40` 的文件查看器）

- [ ] `C-38` 发送时间悬停显示
  - OpenDesign：`ChatPane.tsx` 中用户消息 hover 时显示 `HH:mm`（`formatMessageClock`）
  - Mainline 现状：消息没有时间展示（数据已保存在 `createdAt`）
  - 目标：用户消息 hover 时显示发送时刻

- [ ] `C-39` 文件名截断规则
  - OpenDesign：`runtime/chat/attachment.ts` 的 `splitFileName`、`fileNameTail`、
    `middleTruncateFileName`：扩展名与末尾的版本号或英文词不参与截断，按实际宽度测量
  - Mainline 现状：`middleTruncate` 按字符数截断，固定保留扩展名与末 4 个字符
  - 目标：按 OpenDesign 的规则切分文件名，并按测量宽度截断

- [ ] `C-40` 当前打开的文件自动附带为上下文
  - OpenDesign：`ChatComposer.tsx` 的 `sendComposedTurn` 会把 `activeFileContext` 作为附件发出；
    `appendContextAttachment` 由文件树与 `@` 引用添加
  - Mainline 现状：没有此能力，也没有文件查看器
  - 目标：查看的项目文件自动随消息发出，文件树与 `@` 引用也可以添加
  - 依赖：文件查看器，以及 `C-11`（`@` 引用）

- [ ] `C-41` 加号菜单统一入口
  - OpenDesign：`ComposerPlusMenu.tsx`，菜单包含添加文件、Figma 导入、插件、连接器、MCP、
    工作目录等入口。素材库入口由 `features/libraryUi.ts` 的 `LIBRARY_UI_VISIBLE` 控制，当前隐藏
  - Mainline 现状：只有一个「+」按钮，直接打开文件选择框
  - 目标：入口按需逐步加入；素材库 OpenDesign 当前也隐藏，暂不做

- [ ] `C-42` 标注截图与评论附件
  - OpenDesign：`ChatComposer.tsx` 的 `ChatCommentAttachment`，标注截图随消息发送
  - Mainline 现状：没有标注能力
  - 依赖：对话内评论（`C-21`）

- [ ] `C-43` 子目录上传
  - OpenDesign：`server.ts` 的 `projectUpload`，表单字段 `dir` 把文件放入当前查看的子目录
  - Mainline 现状：附件一律放在工作目录根下
  - 目标：配合文件查看器，支持上传到当前子目录

- [ ] `C-44` 附件存放位置
  - OpenDesign：`server.ts` 的 `projectUpload`。导入本地文件夹的项目（`metadata.baseDir`）
    附件直接写入用户目录，与 agent 看到的路径一致；普通项目写入 `.od/projects/<id>/`
  - Mainline 现状：所有附件写入 `app_data/workspaces/<id>`，不写入用户关联的目录
    （`C-32` 的 `linkedDirs`）
  - 目标：决定是否与关联目录统一；若统一，需同时调整路径校验与清理策略

- [ ] `C-45` 发送失败的用户消息
  - OpenDesign：`types.ts` 的 `sendFailed`，用户气泡下方显示红字说明，并常驻「重试」
  - Mainline 现状：失败记录是助手侧的错误卡片（见 `C-08`），用户消息本身没有状态
  - 目标：与 `C-08` 一并调整，对齐用户消息侧的失败状态

- [ ] `C-46` 移除附件后清理磁盘文件
  - OpenDesign：同样不删除磁盘文件（`removeStaged` 只更新列表），属于两边共有的问题
  - Mainline 现状：移除或取消的附件仍留在工作目录，长期使用会堆积
  - 目标：未发送的附件在移除时删除；已发送的附件保留

- [ ] `C-47` 真实 agent 读取附件的验证
  - Mainline 现状：只有 Rust 单元测试与无头 Chrome 测试，尚未用 CodeBuddy 或 Claude
    实际验证 agent 能按相对路径读取附件
  - 目标：用真实 CLI 完成一轮带附件的对话，并记录结果

- [ ] `C-48` 真实窗口中的拖放验证
  - Mainline 现状：拖放坐标已按平台修正（macOS 与 Linux 为逻辑坐标，Windows 为物理像素），
    但只在模拟环境中验证，尚未在真实窗口中完整验证
  - 目标：在 macOS 与 Windows 上各拖入一次文件，确认高亮与导入正常

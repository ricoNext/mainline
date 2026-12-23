# 变更记录

返回总览：[OpenDesign 对话能力对标与跟踪](../opendesign-chat-capability-tracker.md)

- 2026-12-17：初版创建，对比基准为 OpenDesign commit `a23b2a34d5`
- 2026-12-17：`C-01`、`C-02`、`C-04` 标记为完成；「⌘ Enter 发送」更新为
  `Enter` 发送；更新总览与各项现状描述
- 2026-12-17：`C-03` 停止运行标记为完成
- 2026-12-17：`C-07` 思考过程展示标记为完成：默认收起，思考片段随事件一起入库
- 2026-12-17：`C-06` Markdown 与代码高亮标记为完成：助手消息使用
  react-markdown + remark-gfm，代码块使用 shiki 高亮
- 2026-12-17：`C-05` 工具调用展示标记为完成：工具输出与展开详情、终端样式、工具事件入库（迁移 004，`messages.events_json`）
- 2026-12-17：补充执行过程与滚动体验相关差距：新增 `C-23` 至 `C-31`；`C-23`、
  `C-24`、`C-25` 标记为完成（提交 `3c15927`、`f2482a7`、`0d35390`）；更新总览、
  已具备能力与 `C-07` 的现状描述；`C-19` 补充完成行的说明
- 2026-12-17：实现对话 UI 协议（完成标记）：`C-26`、`C-27` 标记为完成。新增
  `daemon/chat_protocol.rs`（系统提示词、每轮标记指令、流式 `DoneScanner`），
  `events` 增加 `done` 事件，前端增加 `narration` 消息与兜底规则；历史消息同样还原。
  验证：`cargo test --lib` 52 项通过，`tsc --noEmit` 通过，无头 Chrome 验证
  有标记 / 无标记 / 纯回答 / 历史还原四种情况
- 2026-12-18：`C-28`、`C-30` 标记为完成：`events_json` 的工具与思考事件记录
  可选的时间戳（旧数据兼容），`list_messages` 返回每条消息的 `createdAt`，
  用户消息与助手回复的时刻还原整轮用时；工具行与思考块显示单项耗时。
  保活帧只刷新紧挨着的思考块，不再改写已结束工具的耗时。
  验证：`cargo test --lib` 54 项通过，`tsc --noEmit` 通过，无头 Chrome 验证
  实时采样（工具耗时逐秒递增）与历史还原（整轮用时、单项耗时）
- 2026-12-18：`C-08` 标记为完成：新增错误卡片与重试。失败记录为助手消息（含
  `error` 事件），不推进会话游标、不回放给 agent；仅最后一张卡片显示「重试」，
  重试沿用已有用户消息。修正：错误卡片之后的文字不再并入卡片。
  验证：`cargo test --lib` 56 项通过，`tsc --noEmit` 通过，无头 Chrome 验证
  实时失败→重试成功、历史失败记录仍可重试、历史已重试后卡片无按钮四种情况
- 2026-12-18：`C-09` 标记为完成：进行中的回合由 `daemon/live.rs` 缓存已发出的事件，
  `open_chat` 返回数据库消息与快照事件并接管接收端（替代原 `list_messages`）。
  前端抽出 `createTurnHandler`，实时发送与重新打开共用同一套事件规则；打开请求
  返回前到达的事件排队处理。
  验证：`cargo test --lib` 62 项通过（新增注册表测试），`tsc --noEmit` 通过，无头 Chrome
  验证重连后快照与排队事件各出现一次、之后的实时事件继续显示直到结束

- 2026-12-18：`C-29` 标记为完成：停止且有输出时记录 `stopped` 事件，壳头显示
  “已停止”并定格秒数，未完成的工具显示“已停止”；移除正文末尾的停止说明。
  验证：`cargo test --lib` 63 项通过，`tsc --noEmit` 通过，无头 Chrome 验证实时停止、
  停止后秒数不再变化、展开后的工具行状态，以及重新打开后的已停止回合

- 2026-12-21：新增 `C-32` 项目级本地工作目录并标记为完成：项目上保存经校验的目录（迁移 005），
  每轮经 `--add-dir` 挂载并在指令段中说明；“最近使用”跨项目保存，最多 5 条；欢迎区与输入区
  提供选择器。验证：`cargo test --lib` 72 项通过，`tsc --noEmit` 通过，无头 Chrome 验证选择、
  最近使用、移除与系统目录被拒绝的提示；CodeBuddy 实测读取与续传换目录。
- 2026-12-21：`C-10` 附件标记为完成：附件复制到项目工作目录（同名加 `-N`，上限 200MB），
  选择、拖入与粘贴三种入口，上传并发 4，失败可重试；发送时以相对路径写入指令段，历史入库
  （迁移 006，`messages.attachments_json`）。验证：`cargo test --lib` 82 项通过，`tsc --noEmit`
  通过，无头 Chrome 验证托盘状态、粘贴、发送参数与历史卡片。

- 2026-12-21：新增 `C-33` 至 `C-48`（附件后续），记录与 OpenDesign 未对齐的附件能力与缺陷，
  并标出其中的一项缺陷（拖入文件夹）。`C-10` 的拖放现状更新为“输入区内接收并高亮”，
  坐标换算按平台修正（待 `C-48` 在真实窗口中验证）。
- 2026-12-22：`C-31` 逐字显现、`C-38` 发送时间标记为完成；消息区切换为 OpenDesign 无头像全宽流：
  用户消息改为右对齐深色气泡（6 行折叠、查看全部/收起、悬停显示 `HH:mm` 与复制），
  助手消息按回合分组显示供应商图标角色行，正文 68ch 无气泡，最新一轮展示完成行（复制 + 时间），
  历史轮悬停显现；同时改版错误卡片。反馈、Fork、导出运行日志与复制整轮仍未实现，`C-19` 保持未完成。
  验证：`tsc --noEmit`、`npm run build` 与 Vite SSR 冒烟（实时、失败、停止、规划四类回合）通过；
  折叠测量、hover 与逐字动画尚未在真实窗口中点验

- 2026-12-23：实现第 3 步输入区交互与附件体验，`C-11`、`C-12`、`C-33`、`C-34`、`C-35`、`C-36`、`C-39`、`C-41` 标记为完成：
  - `C-11`：`@` 项目文件引用（项目文件列表过滤、键盘选择、选中后以已就绪附件加入托盘）；消息选区引用浮条
    （选区至少 2 字符，动态定位上下翻转，点击加入引用芯片，支持悬停全文与清除），发送时按 `> 引文`
    折进正文，未受理时恢复。新增 `src/quoteText.ts` 纯函数与 `QuoteSelectionBar`、`QuotedRefs`。
  - `C-12`：按项目排队与自动派发（Workspace `queuedSends` + `QueuedSendStack`），支持引导对话
    （停止当前回合后优先发送）、编辑恢复正文/附件、移除；输入区按有无草稿切换停止/入队发送。
  - 附件后续：拖入文件夹整次拒绝并提示（Rust `attachment_path_directories`）、异步剪贴板读取截图、
    图片预览弹窗、托盘/已发送行翻页箭头、基于 canvas 测宽的文件名中间省略、加号菜单（添加文件与
    工作目录/最近使用）。
  - 验证：`cargo test --lib` 129 项通过，`npx tsc --noEmit` 与 `npm run build` 通过，Vite SSR
    冒烟覆盖附件托盘/已发送行、加号菜单、队列 4 条与空态、busy 停止按钮、引用芯片与折叠纯函数。
  - 当时保持未完成：`C-13` 运行中 steer（随后同日补齐，见下）；`C-37` 文件卡打开（依赖 `C-40` 文件查看器）；
    其余附件后续条目按需跟进。尚未在真实窗口中进行点验（选区定位、队列自动派发、拖入与弹层交互）。

- 2026-12-23：`C-13` 运行中追加指令（steer）标记为完成：
  - 后端：`claude::run_stream` 在 `stream-json` 输入模式下保持 CLI stdin 打开到本轮 `result`，用 `SharedStdin`
    槽位登记到 `RunningSessions`（`RunLease::set_stdin` / `stdin_for`），`steer_stdin` 在本轮运行中写入追加的
    `user` 帧，收到 `result`、读取失败或取消时关闭；新增 `steer_chat` 命令（校验项目、附件与槽位，送达后把
    引导消息入库，无可用 stdin 或写入失败返回 `false`）。
  - 前端：`useChat.steer` 乐观插入带 `steer` 标记的用户气泡，`isTurnAnchor` 排除 steer 以沿用原回合计时与过程
    归属，未送达只回滚该条；`MessageList` 在 steer 气泡前后继续沿用原回合执行壳起点、最终回复与等待提示；
    队列行「引导对话」优先走 steer，送达后移除队列项并提示“已引导当前回合”，否则回退停止当前回合后优先发送。
  - 验证：`cargo test --lib` 132 项通过（新增编码、运行中写入 stdin、占用表登记三项测试），`npx tsc --noEmit`、
    `npm run build`、Vite SSR 冒烟通过；本机 Claude Code 2.1.355 原始 stream-json 探针实测运行中追加成功。
    尚未在真实窗口中通过 Mainline 全链路点验 steer，CodeBuddy 未实测。

- 2026-12-23：实现文件查看器并打通 `C-37`、`C-40`、`C-43`（均标记为完成）：
  - 文件工作区：`Workspace` 对所有已创建项目显示右侧 `CanvasPanel`；普通对话项目展示文件标签栏、
    `DesignFiles`（空目录也提供上传入口）与查看器，原型项目保留构建预览/生成占位；任意 HTML 文件可
    直接预览，字体/二进制文件显示信息占位。当前活动标签回传为 `ChatAttachment`（`onActiveFileChange`）。
  - `C-37`：已发送文件卡点击（`attachment-open`）经 `MessageList` 上下文与 `Workspace.openFileRequest`
    在文件工作区打开对应标签；图片仍走预览弹窗。
  - `C-40`：`PromptComposer` 与 `WelcomeHome` 展示 `composer-active-file`「编辑中」芯片；发送时
    `withActiveFileContext` 自动前置当前文件附件（同路径不重复，仅活动文件也可发送）；`DesignFiles`
    文件卡/文件行增加「添加到对话上下文」，通过 `mainline:attach-context` 事件加入当前输入区托盘；
    `@` 引用保持原逻辑。
  - `C-43`：`DesignFiles` 上传按钮以当前面包屑目录为目标；Rust `attachments::import_paths_into`
    校验并解析子目录、在目标目录内唯一命名，附件路径返回相对工作目录的 `dir/file`；
    `import_attachment_paths` 增加可选 `dir`，`importAttachmentPaths` 透传。
  - 验证：`cargo test --lib` 134 项通过（附件模块新增子目录导入与非法目录两项测试），
    `npx tsc --noEmit`、`npm run build` 通过，新增 Vite SSR 冒烟 21 项与既有冒烟脚本通过；
    真实窗口中的文件卡点击、文件树添加上下文、上传选择器与视觉布局尚未点验。

- 2026-12-23：实现输入与反馈细节，`C-45`、`C-46` 标记为完成，`C-19` 完成反馈部分（保持未完成）：
  - `C-45`：启动前发送失败改为用户气泡保留 + 红字原因 + 常驻「重试」（时间 → 复制 → 重试），
    仅附件失败与表单答案失败同样保留；运行期错误仍使用 `C-08` 错误卡片。迁移 008 增加
    `messages.send_failed/send_error/feedback_json`，新增 `record_failed_send` 与 `chat(retry_failed_seq)`
    复用原用户消息行；`build_prompt` 排除未成功发出的失败用户消息。
  - `C-46`：新增后端命令 `delete_attachment`，仅删除工作目录内的普通文件并先检查消息附件引用；
    前端上传副本标记 `owned`，移除/上传中取消时清理磁盘文件，项目已有文件引用不删。
  - `C-19` 反馈：完成行增加赞/踩按钮（`assistant-feedback-positive/negative`），点击即保存并展开原因
    面板（原因胶囊 + 常驻补充框 + 取消/提交），再点同项取消；新增 `set_message_feedback` 写入
    SQLite，前端乐观更新与失败回滚；`End` 事件增加 `replySeq` 以便实时回复绑定行号。
    复制整轮与导出运行日志仍未实现。
  - 验证：`cargo test --lib` 137 项通过，`npx tsc --noEmit`、`npm run build` 通过，既有 Vite SSR
    冒烟全部通过并新增失败发送与完成行反馈冒烟；尚未在真实窗口点验重试、附件移除与反馈交互。
- 2026-12-23：新增并完成 `C-49`、`C-50`（工作区）：
  - `C-49`：`linkedDirContexts` 数据模型（迁移 009，`linkedDirs` 保留 `--add-dir` 路径）、
    引用项目弹窗与本地代码选择/最近使用、工作目录控件逐项移除、每轮 `## Active workspace context`
    注入（规划/生产轮均带，不进入稳定 system prompt）。
  - `C-50`：`design_systems` 表（迁移 009/010）与 `design_systems.rs` 命令；本地代码证据采集
    （64/120 文件、120KB/1.5MB 限制、快照与 `context/source-context.md`、资产/字体/组件示例
    物化）、设计系统创建提示词、`audit_design_system` 包审计与自动修复轮、项目绑定弹窗与
    固定顺序的设计系统提示词注入（web-clone 跳过）。验证：`cargo test --lib` 147 项通过、
    `npx tsc --noEmit`、`npm run build`、SSR 冒烟通过。

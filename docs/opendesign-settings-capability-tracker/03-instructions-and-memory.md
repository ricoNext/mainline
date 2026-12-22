# 指令与记忆（S-31 至 S-43）

返回总览：[OpenDesign 设置能力梳理与跟踪](../opendesign-settings-capability-tracker.md)

对应 OpenDesign 主导航中的「指令与规则」与「记忆」两个分区。
记忆实现主要在 `apps/web/src/components/MemorySection.tsx`、
`MemoryModelInline.tsx`、`MemoryProfilePanel.tsx`、`MemoryHooksPanel.tsx`。

## 指令与规则

- [x] `S-31` 全局规则（自定义指令）
  - OpenDesign：`instructions` 分区提供一个多行文本框（上限 5000 字），
    写入 `cfg.customInstructions`，对后续所有对话生效
  - Mainline 现状：已实现。`Prefs.customInstructions` 经 `usePreferences`
    校验并截断至 5000 字；「指令与规则」分区提供多行文本框、清空按钮与
    字数统计；通过 `useChat` → `chat` Tauri 命令 `instructions` →
    `prompts::system_prompt_with_instructions` 追加到系统提示词末尾，
    普通对话与原型生成均生效（修改后下一轮生效）
  - 目标：支持保存注入到所有对话的全局规则

## 记忆

- [ ] `S-32` 记忆总开关
  - OpenDesign：显示已启用 / 已关闭状态，可开关「启用记忆注入」；
    关闭时展示说明横幅
  - Mainline 现状：无记忆能力
  - 目标：提供记忆功能总开关与状态提示

- [ ] `S-33` 记忆列表管理
  - OpenDesign：按记忆条目列出标题与描述，支持预览（Markdown 渲染）、
    新建、编辑、删除；空状态给出示例提示
  - Mainline 现状：无
  - 目标：可查看、创建、修改、删除长期记忆

- [ ] `S-34` 记忆类型与字段
  - OpenDesign：条目包含标题、类型（用户 / 反馈 / 项目 / 引用 / 画像 / 规则）、
    描述、内容；内容支持 Markdown 与「为什么 / 何时适用」可选段落；
    保存后闪现「已创建 / 已保存 / 已删除」提示，且不会自动保存
  - Mainline 现状：无
  - 目标：用结构化字段管理记忆，并区分类型

- [ ] `S-35` 记忆起始模板
  - OpenDesign：新建表单提供起始模板（如「我的角色」「UI 偏好」「当前项目」），
    点击一键填入表单
  - Mainline 现状：无
  - 目标：降低首次创建记忆的成本

- [ ] `S-36` 工作画像
  - OpenDesign：`profile` 子页展示「你的工作画像」，单独编辑名称、描述与内容，
    保存按钮与保存状态
  - Mainline 现状：无
  - 目标：维护一份可复用的用户画像记忆

- [ ] `S-37` 记忆来源入口
  - OpenDesign：记忆页分「工作画像 / 手动添加 / 从应用导入」三个入口，
    并保留「记忆 / 工作原理」视图切换
  - Mainline 现状：无
  - 目标：将手动录入、画像与连接器导入统一在同一分区

- [ ] `S-38` 记忆索引 MEMORY.md 编辑
  - OpenDesign：可编辑记忆索引（`MEMORY.md`），显示未保存修改提示，
    提供保存索引与重置按钮，保存后闪现确认；支持复制索引路径
  - Mainline 现状：无
  - 目标：允许用户直接维护记忆索引文件

- [ ] `S-39` 记忆模型选择
  - OpenDesign：`MemoryModelInline` 为记忆提取单独选择模型，可选
    「与聊天一致 / 本地 CLI / BYOK 模型」；按当前执行模式给出受限提示，
    保存后闪现确认
  - Mainline 现状：无
  - 目标：为记忆处理配置独立模型

- [ ] `S-40` 从已连接应用扫描导入
  - OpenDesign：选择已连接的连接器应用，调用记忆建议接口扫描可读内容，
    展示找到的条数 / 无结果 / 部分成功，支持勾选并保存为记忆
  - Mainline 现状：无连接器与记忆导入
  - 目标：从外部连接器抽取可复用的记忆

- [ ] `S-41` 记忆提取扫描与历史
  - OpenDesign：支持从对话轮次或连接器触发记忆提取，展示运行阶段、
    启发式 / LLM 类型、写入条数、跳过原因（无提供商 / 模型不支持 /
    记忆关闭 / 空消息 / 无匹配）；支持删除单条与清空历史（确认）
  - Mainline 现状：无
  - 目标：展示记忆提取的任务状态与历史记录

- [ ] `S-42` 记忆钩子开关
  - OpenDesign：`MemoryHooksPanel` 提供「使用我的画像」（注入每个任务）、
    「改写简短请求」（PRE 扩写为任务简报）、「自检输出」、
    「从对话中学习」等记忆钩子开关
  - Mainline 现状：无
  - 目标：可细粒度控制记忆在各环节的启用行为

- [ ] `S-43` 记忆工作原理说明
  - OpenDesign：「工作原理」页说明记忆的两个循环及其控制项，
    与「记忆」页签并列
  - Mainline 现状：无
  - 目标：向用户解释记忆机制与可控项

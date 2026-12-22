# 设置框架与通用（S-01 至 S-13）

返回总览：[OpenDesign 设置能力梳理与跟踪](../opendesign-settings-capability-tracker.md)

## 设置框架

- [x] `S-01` 分区设置弹窗与侧栏导航
  - OpenDesign：`apps/web/src/components/SettingsDialog.tsx`，
    `SettingsSection` 类型定义全部分区，侧栏按当前可用项渲染导航按钮，
    头部标题 / 副标题随活动分区切换；侧栏菜单项带名称与一句说明
  - Mainline 现状：已实现。`SettingsDialog.tsx` 为宽弹窗
    （`DialogShell size="wide"`），左侧 `nav[aria-label="设置分区"]` 导航
    通用、模型与提供商、指令与规则、关于 4 个分区，每项带图标、名称与说明；
    头部显示当前分区标题、副标题与自动保存状态
  - 目标：提供左侧分区导航 + 右侧内容区，标题与说明随分区变化

- [ ] `S-02` 模态与整页两种呈现
  - OpenDesign：`presentation: 'modal' | 'page'`；`page` 模式以 `region`
    角色渲染，提供「返回首页」按钮
  - Mainline 现状：仅模态弹窗
  - 目标：同一套设置内容支持弹窗与整页两种承载方式

- [ ] `S-03` 全屏与侧栏折叠
  - OpenDesign：右上角全屏 / 退出全屏按钮；侧栏折叠按钮，带
    `aria-expanded` / `aria-controls` 与折叠样式
  - Mainline 现状：无
  - 目标：支持全屏编辑与窄屏下折叠侧栏

- [x] `S-04` 自动保存与保存状态指示
  - OpenDesign：除 Composio 密钥和外部 MCP 外均为自动保存；防抖提交，
    顶部状态层显示 saving / pending / saved / error，失败自动重试，
    成功短暂显示后回到 idle
  - Mainline 现状：已实现基础形态。设置修改即通过 `onChange` 写入
    `localStorage`（同步写入，无需防抖与重试），头部 `role="status"` 状态
    默认显示「更改自动保存」，变更后短暂闪烁「已保存」；无失败态提示
  - 目标：设置修改即时持久化，并展示保存中 / 已保存 / 失败状态

- [ ] `S-05` 深链接分区与历史别名归一化
  - OpenDesign：`initialSection` 可直达指定分区；`normalizeSettingsSection`
    将 `language` / `appearance` / `notifications` / `pet` /
    `projectLocations` / `critiqueTheater` 归一到 `general`；
    `workspace` / `mcpClient` / `composio` / `designSystems` 保留独立寻址
  - Mainline 现状：无设置深链接
  - 目标：支持从其他界面打开设置并定位到指定分区

- [ ] `S-06` 设置草稿保护与完整性校验
  - OpenDesign：跨分区切换时不把未完成的 BYOK 草稿写回配置；
    在非执行分区修改语言 / 通知等配置时，不会静默提交不完整的执行配置；
    切回执行分区继续保留草稿
  - Mainline 现状：无草稿态与校验
  - 目标：编辑中的执行配置与已保存配置隔离，避免半成品配置被保存

- [ ] `S-07` 首次欢迎与新手引导
  - OpenDesign：`welcome` 模式展示欢迎页（欢迎标题、步骤图标、
    连接 / 设计系统 / 了解你 / 获取最新动态），并支持「重置引导流程」
  - Mainline 现状：无
  - 目标：首次使用可进入引导流程，并可重新触发

## 通用（General）

- [ ] `S-08` 界面语言
  - OpenDesign：通用页首项，下拉切换 locale；设置保存在当前浏览器，
    i18n 文案表覆盖多语言
  - Mainline 现状：界面仅中文，无语言切换
  - 目标：支持界面语言切换并本地持久化

- [ ] `S-09` 完成提示音
  - OpenDesign：`NotificationsSection`，提醒总开关（启用 / 停用）、
    成功音效与失败音效分别选择，点击即试听
  - Mainline 现状：无
  - 目标：任务完成 / 失败时播放可选提示音

- [ ] `S-10` 桌面通知
  - OpenDesign：申请浏览器通知权限后启用桌面通知；支持发送测试通知；
    不可用 / 被拒绝时给出说明
  - Mainline 现状：无
  - 目标：支持桌面通知授权、测试与状态提示

- [ ] `S-11` 宠物
  - OpenDesign：`pet/PetSettings.tsx`，分「内置 / 自定义 / 社区」三类；
    支持领养、显示 / 隐藏、自定义名字 / emoji / 问候语 / 主题色，
    可导入 Codex 精灵图；宠物浮窗展示运行中的 Agent 任务摘要
  - Mainline 现状：无
  - 目标：可选桌面宠物，作为任务运行状态的可视化入口

- [ ] `S-12` 项目位置
  - OpenDesign：`ProjectLocationsSection.tsx`，管理工作区存储根目录；
    内置默认位置、添加 / 移除文件夹、设为默认、重复检测、扫描项目、
    保存失败与扫描结果提示
  - Mainline 现状：项目工作目录按项目单独选择（`WorkingDirPicker`），
    无全局根目录配置
  - 目标：配置默认项目存储位置，管理多个根目录

- [ ] `S-13` 设计评审团
  - OpenDesign：`CritiqueTheaterSection`，开关控制代理运行期间是否显示
    五人设计评审；开关同时写入 localStorage 与当前项目 metadata，
    无打开项目时提示仅全局生效
  - Mainline 现状：无
  - 目标：可开关设计评审能力，并支持项目级持久化

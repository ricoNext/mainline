# 隐私、Labs、关于与工作区（S-82 至 S-95）

返回总览：[OpenDesign 设置能力梳理与跟踪](../opendesign-settings-capability-tracker.md)

对应主导航「隐私」「关于」「Labs（仅存在实验时）」，以及无导航项的
工作区（workspace）分区。实现见 `PrivacySection.tsx`、
`PrivacyConsentModal.tsx`、`LabsSection.tsx`、`labs-experiments.ts`、
`SettingsWorkspaceSection.tsx` 与 `SettingsDialog.tsx` 的关于渲染块。

## 隐私

- [ ] `S-82` 隐私首次同意卡
  - OpenDesign：尚未做出隐私选择时展示同意卡片，说明匿名指标与对话 /
    工具内容两类数据，提供「不分享 / 分享」二选一
  - Mainline 现状：无遥测与隐私同意流程
  - 目标：首次使用明确征询数据共享意愿

- [ ] `S-83` 匿名指标开关
  - OpenDesign：同意后以开关形式单独控制匿名使用指标上报
  - Mainline 现状：无
  - 目标：可独立开关匿名指标

- [ ] `S-84` 对话和工具内容开关
  - OpenDesign：单独控制是否共享对话与工具内容，附带说明文案
  - Mainline 现状：无
  - 目标：可独立开关对话与工具内容上报

- [ ] `S-85` 匿名安装 ID 与退出状态
  - OpenDesign：只读展示匿名安装 ID；未共享任何数据时显示「已退出」；
    只要有任一上报开启即自动生成 ID
  - Mainline 现状：无
  - 目标：透明展示匿名标识并随开关启停

- [ ] `S-86` 删除我的数据
  - OpenDesign：点击后轮换匿名安装 ID、关闭两类上报并记录同意时间
  - Mainline 现状：无
  - 目标：提供一键撤回数据共享的入口

- [ ] `S-87` 隐私政策入口
  - OpenDesign：隐私同意流程中提供「阅读隐私政策」链接，可在 设置 → 隐私
    随时修改选项
  - Mainline 现状：无
  - 目标：提供隐私政策查看入口

## Labs

- [ ] `S-88` Labs 实验分区
  - OpenDesign：`LabsSection` 渲染实验列表，实验通过
    `LABS_EXPERIMENTS` 注册（当前为空）；无实验时导航项不显示；
    实验可接收共享的 autosave 控制器
  - Mainline 现状：无实验机制
  - 目标：为实验性功能提供可插拔的开关页

## 关于

- [ ] `S-89` 版本与运行时信息
  - OpenDesign：展示应用版本、渠道、运行时（打包 / 开发）、平台、架构；
    版本信息不可用时显示占位卡片
  - Mainline 现状：已在「关于」分区展示应用名、版本（`useUpdater` 在 Tauri 下
    经 `getVersion()` 读取，浏览器预览为「开发预览」）、运行环境、平台、默认渠道与
    设置存储位置；「软件更新」卡片同时展示当前版本；另提供「恢复默认设置」
    两步确认；尚无渠道（打包 / 开发）与架构字段
  - 目标：展示版本与环境信息，便于排查问题

- [x] `S-90` 更新检查与操作
  - OpenDesign：展示更新状态（可检查 / 下载 / 安装 / 退出等主操作）与
    发行说明入口，操作失败弹出提示
  - Mainline 现状：已接入 Tauri updater（`@tauri-apps/plugin-updater` 与
    `@tauri-apps/plugin-process`，更新源为 GitHub Releases 的 `latest.json`）：
    工作区挂载 4 秒后静默检查一次更新，设置「关于」分区提供「检查更新」按钮并
    展示状态（检查中 / 已是最新 / 检查失败提示）；发现新版本弹出 `UpdateDialog`
    展示 release 说明，用户确认后下载、显示进度并安装后重启，失败回退到可重试
    状态；浏览器预览禁用检查并给出说明
  - 目标：支持应用内检查与安装更新

- [ ] `S-91` 静默更新偏好
  - OpenDesign：「允许以后自动安装应用内更新」开关，独立于全局自动保存路径，
    串行化写入并在失败时回滚；说明下次启动生效、安装器更新仍会询问
  - Mainline 现状：无
  - 目标：可配置后台自动安装更新

- [ ] `S-92` 清理更新缓存
  - OpenDesign：桌面端且支持更新时提供「清理缓存」按钮，两步确认，
    清理已下载更新与残留缓存并重置更新状态，成功 / 失败有提示
  - Mainline 现状：无
  - 目标：更新卡住时可手动清理缓存

- [ ] `S-93` 导出诊断
  - OpenDesign：关于页提供导出诊断入口（`ExportDiagnosticsRow`），
    说明用途并导出诊断信息
  - Mainline 现状：无
  - 目标：可导出运行日志与诊断包用于反馈问题

- [ ] `S-94` 重置引导流程
  - OpenDesign：提供「重置」按钮，重新进行首次设置（含品牌提取），
    按钮带说明文案
  - Mainline 现状：无
  - 目标：可重新触发新手引导

## 工作区

- [ ] `S-95` 工作区（团队）设置入口
  - OpenDesign：`SettingsWorkspaceSection` 仅对团队工作区且有权限的成员显示，
    不承载成员 / 账单管理，而是跳转云端控制台；工作区被锁定时展示提示，
    若允许计费恢复则提供恢复链接
  - Mainline 现状：无团队 / 工作区概念
  - 目标：如有云端团队功能，提供权限受控的设置入口与锁定态引导

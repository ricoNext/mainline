# 媒体与连接器（S-44 至 S-53）

返回总览：[OpenDesign 设置能力梳理与跟踪](../opendesign-settings-capability-tracker.md)

对应 OpenDesign 主导航中的「媒体生成提供商」与通过入口 / 深链接打开的
「连接器（composio）」分区。实现见 `SettingsDialog.tsx` 内的
`MediaProvidersSection`、`ConnectorSection`，以及
`apps/web/src/components/ConnectorsBrowser.tsx`。

## 媒体生成提供商

- [ ] `S-44` 媒体提供商目录与能力标签
  - OpenDesign：按提供商分 pill 标签（带已配置 / 未配置状态点），
    每张提供商卡片标注能力标签（Image / Video / Audio / Research /
    Custom configuration / API key / 无需密钥），可用提供商优先排序已配置项
  - Mainline 现状：无媒体生成提供商配置
  - 目标：集中展示可接入的图片 / 视频 / 音频 / 搜索生成提供商

- [ ] `S-45` 媒体提供商密钥与地址配置
  - OpenDesign：为所选提供商配置 API key（可显示 / 隐藏）、Base URL
    （可覆盖默认值）、模型字段；保存状态区分已配置 / 未配置
  - Mainline 现状：无
  - 目标：让用户自行配置各媒体生成服务的凭证与端点

- [ ] `S-46` 媒体提供商模型选择
  - OpenDesign：支持从提供商拉取模型列表或手动填写模型；部分提供商
    不需要凭证即可使用
  - Mainline 现状：无
  - 目标：为每个媒体提供商选择默认模型

- [ ] `S-47` 清除媒体提供商配置
  - OpenDesign：提供清除配置按钮，并进行二次确认，清除后回到未配置状态
  - Mainline 现状：无
  - 目标：可安全移除已保存的提供商配置

- [ ] `S-48` 从守护进程刷新媒体提供商
  - OpenDesign：刷新按钮重新读取 daemon 的提供商配置，保留本地未提交的
    编辑项；成功短暂反馈，失败显示错误
  - Mainline 现状：无
  - 目标：支持与后端同步最新提供商状态

- [ ] `S-49` 即将上线的媒体提供商公示
  - OpenDesign：未集成的提供商收进「即将上线」折叠区，说明已列入计划
    但暂不可配置，避免误导
  - Mainline 现状：无
  - 目标：区分可用与规划中的提供商

## 连接器（Composio）

- [ ] `S-50` Composio API Key 管理
  - OpenDesign：输入并显式「保存密钥」（不走全局自动保存）；已保存时只显示
    末 4 位状态标记；加载中显示骨架并锁定保存 / 清除；清除需两阶段确认
    （先警告影响、再等待短暂布防的最终确认），清除会断开所有依赖连接器
  - Mainline 现状：无连接器体系
  - 目标：安全管理 Composio 凭证，防止误清除

- [ ] `S-51` 连接器目录与搜索分类
  - OpenDesign：`ConnectorsBrowser` 拉取连接器目录，懒加载 Composio
    discovery；支持关键词搜索、分类筛选（数十个业务分类本地化标签）、
    卡片展示工具数与状态
  - Mainline 现状：无
  - 目标：可浏览并搜索可接入的第三方连接器

- [ ] `S-52` 连接器授权与状态管理
  - OpenDesign：每个连接器支持连接 / 等待授权（在新窗口完成）/ 取消授权 /
    断开连接 / 刷新；展示 token 过期时间或不可过期；窗口重新聚焦时
    自动刷新状态；操作失败有错误提示
  - Mainline 现状：无
  - 目标：完成 OAuth 授权生命周期与连接状态同步

- [ ] `S-53` 连接器门禁与前置引导
  - OpenDesign：未配置 Composio Key 时显示门禁卡片，引导粘贴密钥；
    Orbit 等功能在无连接器时同样提示先完成连接器配置并可跳转
  - Mainline 现状：无
  - 目标：对依赖连接器的能力给出明确的前置条件与跳转入口

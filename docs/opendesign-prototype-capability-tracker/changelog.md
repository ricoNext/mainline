# 变更记录

返回总览：[OpenDesign 原型生成能力梳理与跟踪](../opendesign-prototype-capability-tracker.md)

- 2026-12-22：实现 `PG-149` 文件版本历史（Mainline：`.file-versions` 存储、
  Tauri 命令 `prototype_versions / prototype_version / prototype_version_restore`、
  轮次结束自动快照与画布右上角历史版本浮动面板），勾选该能力。
- 2026-12-21：第二轮深化梳理，参照 OpenDesign commit `a23b2a34d5`（2026-12-16）。
  在不改动 `PG-01` 至 `PG-49` 编号的前提下，新增 6 个模块文件与
  `PG-50` 至 `PG-170` 共 121 项能力：
  - `01-design-language-and-quality.md`（`PG-50` 至 `PG-84`）：画像字段解析、
    设计方向、反陈词滥调扩展、视觉风格 / 信息密度 / 动效强度、Design Spec、
    交互状态、焦点与弹窗、状态一致性、表单、导航、感知性能、内容真实性、
    响应式与设备壳规则、文本与容器表、图表 / 图标几何、质量底线、拆分约束。
  - `02-orchestration-and-context.md`（`PG-85` 至 `PG-104`）：请求分诊、
    规划 / 生产 / 直接编辑边界、指令优先级、场景默认非排他、澄清表单、
    既有产物探测、ship-on-write 禁止清单、子代理约束、输入边界、
    任务输入快照、冻结技能包与冻结提示词上下文。
  - `03-skills-templates-design-systems.md`（`PG-105` 至 `PG-122`）：
    原型渲染模板库（49 个 `od.mode: prototype`）、模板包结构与选择语义、
    功能技能清单与注册、设计系统包契约（151 包）与提示词注入顺序、
    Craft 知识库与引用机制、品牌 / 参考资产、示例绑定、创建元数据。
  - `04-anti-slop-linter.md`（`PG-123` 至 `PG-139`）：`lint-artifact` 接入、
    P0 / P1 / P2 全部规则与阈值、与 `craft/anti-ai-slop.md` 的同步约束。
  - `05-preview-edit-version-export.md`（`PG-140` 至 `PG-159`）：手动编辑补丁 /
    样式 / 测量 / 键盘守卫、srcdoc 预览桥（deck / comment / edit / tweaks / pod）、
    文件版本历史、artifact manifest 契约、语法终结器、导出与发布、包装文件识别、
    Live Artifact 包结构与安全边界。
  - `06-device-frames-and-strategy.md`（`PG-160` 至 `PG-170`）：平台判定、
    设备壳资源与所有权清单、上下文事实注入、`layout.css` 原语清单、
    策略包结构与版本、任务画像映射、rollout、生产标记流解析、提示词变体轴，
    以及待确认的自动简单生产 / 冷启动生产模块。
- 2026-12-21：总览更新：新增模块文件索引、更新 Mainline 现状对照
  （原型模式临时指令、首次发送才建项目、预览仍为 mock）、补充建议实现顺序
  与待确认事项。
- 2026-12-23：对齐 OpenDesign 的关联项目/本地代码、网站复刻与设计系统证据链：
  - 提示词：核心提示词新增参考资源探索与视觉对齐规则；`general-orchestration.md` 增加
    Brand & Visual Direction 与 `brand-spec.md` 工作流；任务档案与两套模板 SKILL 改为有参考
    证据先映射真实值、无证据再自选；新增 `prompts/prototype/web-clone.md` 保真复刻档案。
  - 网站复刻：`metadata.intent = web-clone` 时跳过通用 Craft 与设计系统规则，改为注入
    `web-clone` 任务档案；前端新增「网站复刻」胶囊与原型元数据切换，缺少来源时阻止发送。
  - 设计系统：`design_systems.rs` 与迁移 009/010 实现本地代码证据采集（64/120 文件上限、
    大小限制、快照、资产/字体/组件示例物化、`context/source-context.md`）、创建提示词、
    包审计（必需文件/最小篇幅/preview 清单/ui_kits/证据/资产字体/规则同步）与项目绑定；
    原型提示词按固定顺序注入设计系统，`web-clone` 跳过。
  - 标记 `PG-05`、`PG-91`、`PG-115` 为完成；`PG-113`、`PG-114`、`PG-116`、`PG-117`、
    `PG-118`、`PG-120` 记录 Mainline 现状与剩余差距。

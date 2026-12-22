# 设备壳、布局原语与 OD Next 策略包

返回总览：[OpenDesign 原型生成能力梳理与跟踪](../opendesign-prototype-capability-tracker.md)

本模块细化总览「2.3 手机设备壳与布局原语」（`PG-14` 至 `PG-18`）与
「2.2 路由与两轮生产」（`PG-08` 至 `PG-13`），并梳理 OD Next 策略包的
结构、版本、上下文注入与生产标记协议。

## 平台判定与设备壳资源

- [ ] `PG-160` 平台判定优先级（细化 `PG-14`）
  - OpenDesign：`assets/task-profiles/prototype.md`「Handheld device shell」表格
  - 要点：用户文字提到 iPhone / iOS / SwiftUI / UIKit / App Store → 选
    `.od-frames/iphone.html`；提到 Android / Material / Pixel / Galaxy /
    HarmonyOS / APK → 选 `.od-frames/android.html`；只说是手机 / 移动端 App
    而未指定平台 → 选 `.od-frames/neutral.html`；Web 应用、落地页、响应式站点、
    桌面应用、平板 → 不使用设备壳（页面本身就是产品）；
    不得把 Android 应用放进 iPhone 壳或反过来。

- [ ] `PG-161` 设备壳资源与暂存（细化 `PG-15` 至 `PG-17`）
  - OpenDesign：`plugins/_official/scenarios/od-next-strategy/open-design.json`
    （prototype 画像的 `resources`）；`apps/daemon/src/strategies/od-next/device-frames.ts`
  - 要点：`iphone.html`、`android.html`、`neutral.html` 与 `layout.css` 作为
    任务画像的 `resources` 随策略包版本化声明，不拼接进提示词头；
    由 Open Design 在生产前暂存到项目目录 `.od-frames/`，
    供规则卡（`device-frame` / `layout-primitives` 事实）引用。

- [ ] `PG-162` 设备壳所有权清单与用户文件保护（细化 `PG-17`）
  - OpenDesign：`device-frames.ts`（`OD_NEXT_DEVICE_FRAME_MANIFEST` 等）
  - 要点：暂存目录内维护 `.od-next-device-frames.json`
    （schema `open-design.od-next-device-frames/v1`，`files: 文件名 → sha256`）；
    只有文件名在受管集合（`OD_NEXT_MANAGED_RESOURCE_FILES`）且磁盘字节摘要
    与记录一致时，文件才算“我们的”（provisional ownership）；
    用户自己的同名文件、暂存后被用户编辑过的壳、以及清单文件本身被非我方内容
    占用时，都不覆盖、不删除（清单被占时整个目录不碰）；
    清单中的键集合与 64 位 hex 摘要也用于拒绝伪造清单。

- [ ] `PG-163` 设备壳与布局原语的事实注入
  - OpenDesign：`packages/contracts/src/prompts/od-next-strategy.ts`；
    `apps/daemon/src/strategies/od-next/device-frames.ts`
  - 要点：OD Next 以 `<od-next-context kind="fact|instruction" name="…">` 块
    注入上下文事实：`device-frame`（platform、resolvedFrom、shell、
    availableShells）、`device-frame-shell`（选定壳的完整源码）、
    `layout-primitives`（`layout.css` 原文）；
    同时注入 `project-metadata`、`project-template`、`example-reference`、
    `active-design-system-identity` / `-design` / `-usage` / `-tokens` /
    `-components` / `-fixture`、`deck-framework` 指令、
    `runtime-plan-tool`、`comment-identity-edit`、`personal-memory`、
    `user-custom-instructions`、`project-custom-instructions` 等块。

- [ ] `PG-164` `layout.css` 原语清单与规则（细化 `PG-18`）
  - OpenDesign：`plugins/_official/scenarios/od-next-strategy/assets/task-profiles/prototype/layout.css`
  - 要点：整块放入产物 `<style>` 的最前面（`@layer od-layout` 必须最先，
    产品普通布局 CSS 才能覆盖）；保留 `OD-LAYOUT-PRIMITIVES v1` 标记注释；
    强制规则：`[hidden]:not([hidden="until-found" i]) { display: none !important }`
    与 `dialog:not([open]) { display: none !important }`；
    容器：`.od-stack` / `.od-row` / `.od-row-top` / `.od-cluster` /
    `.od-fill` / `.od-fixed` / `.od-grid`（`--od-cols`、`--od-gap`）；
    堆叠信息：`.od-stat` / `.od-field` / `.od-cell` / `.od-tile`；
    媒体：`.od-media`（按 `--od-ratio` 保持比例）与 `.od-media-cover`
    （显式裁剪 opt-in）；图标：`.od-icon`（`--od-icon-size`，默认 1em）；
    文本：`.od-truncate` / `.od-clamp-2` / `.od-clamp-3` / `.od-lines-2` /
    `.od-nowrap` / `.od-keep`；屏幕骨架：`.od-screen` / `.od-scroll`；
    横向轨道：`.od-rail`（下一项边缘露出、隐藏滚动条）；
    辅助：`.od-spacer`（不可见占位）/ `.od-touch`（最小 44×44px）。

## OD Next 策略包

- [ ] `PG-165` 策略包结构与版本
  - OpenDesign：`plugins/_official/scenarios/od-next-strategy/open-design.json`、
    `SKILL.md`；`docs/prompt-composition.md`
  - 要点：插件清单 `specVersion: "1.0.0"`，`od.kind: "scenario"`、
    `od.mode: "scenario"`、`od.hidden: true`，`od.strategy` 使用
    `open-design.bundled-strategy/v2`，`id: "od-next-strategy"`，
    `promptRecipe: "od-next-plan-build-v2"`；`assets` 声明 core / orchestration /
    taskProfiles（各自带 `version`、`rollout`、`projectKinds`、`resources`）
    与 `taskProfileMapping` 的路径与版本；`context.assets` 列出可注入资产；
    `pipeline.stages` 声明阶段与原子能力：`discovery`
    （`discovery-question-form`）→ `plan`（`direction-picker`、`todo-write`）→
    `generate`（`file-write`、`live-artifact`）；`capabilities` 声明
    `prompt:inject`、`pipeline:*`、`fs:write`。
    `SKILL.md` 规定加载顺序：`assets/core-system-prompt.md` →
    `assets/general-orchestration.md` → 恰好一个任务画像
    （经 `references/task-profile-mapping.md` 选择）。

- [ ] `PG-166` 任务画像映射（task-profile-mapping）
  - OpenDesign：`plugins/_official/scenarios/od-next-strategy/references/task-profile-mapping.md`
  - 要点：先看显式项目元数据，再解释自由文本；映射表：
    `prototype`（项目 kind `prototype`）→ `prototype.md`；
    `ppt`（kind `deck`）→ `ppt.md`；`marketing`（kind `image` 或显式
    marketing 元数据）→ `marketing.md`；`hyperframes`（kind `video` 且带
    HyperFrames 元数据）→ `hyperframes.md`；`motion-design`
    （kind `video` 且 `intent: motion-design`）→ `motion-design.md`；
    元数据无法可靠识别时，足够则用 `generic`，否则报告 blocked 与缺失的
    映射事实，绝不靠猜选择最接近的专用画像。

- [ ] `PG-167` 策略路由与灰度（细化 `PG-08`）
  - OpenDesign：`apps/daemon/src/strategies/od-next/rollout.ts`；
    `docs/prompt-composition.md`「Which runs take which path」
  - 要点：OD Next 默认开启但受门控：`evaluateOdNextRollout` 是对策略与
    单次运行事实的 AND；场景来源需 `provenance === 'automatic_default'`
    （用户显式选了场景 / 固定插件时 taskType 解析为 null，走旧链路）；
    agent 作用域来自有效运行时注册表且 `sourceKind` 必须为 `bundled`；
    环境变量 `OD_NEXT_STRATEGY_ROLLOUT`、
    `OD_NEXT_STRATEGY_ASSIGNMENT_PERCENT`、`OD_NEXT_STRATEGY_TASK_TYPES`、
    `OD_NEXT_STRATEGY_AGENTS` 可覆盖；旧的“失败运行写停用锁存”已移除，
    Labs 页的 OD Next 开关已退役（历史个人偏好不再禁用默认激活路由），
    `OD_NEXT_STRATEGY_ROLLOUT` 保留为工程流程覆盖。

- [ ] `PG-168` 生产标记流解析与结算（细化 `PG-10`、`PG-11`）
  - OpenDesign：`apps/daemon/src/strategies/od-next/production-marker.ts`、
    `marker-continuation.ts`、`marker-settlement.ts`、`request-resume.ts`；
    `packages/contracts/src/prompts/od-next-production-marker.ts`
  - 要点：`ProductionMarkerStream` 按行流式解析助手文本，跟踪 Markdown 代码围栏、
    行内代码、引用与 4 空格缩进；只有可信助手文本中的
    `<od-production-ready key="…" />` 且 key 等于当前轮 key 才计为匹配，
    并且必须是最后一个非空行（其后只有空白）才 `ready`；
    容忍观察到的轻微格式漂移（标签粘在上一句末尾、缺少斜杠 / 闭合引号、
    裸控制行），但未闭合的流式前缀永不当作信号；标记行从展示文本中剥除；
    宿主在规划轮成功后结算标记、冻结上下文并自动开始生产轮；
    用户提问未回答时不续接。

- [ ] `PG-169` 提示词组装的多条变体轴与宿主契约
  - OpenDesign：`docs/prompt-composition.md`
  - 要点：生成运行可能由两套独立实现之一组装（OD Next 策略 vs 旧链路），
    `composeSystemPrompt` 在存在 `odNextStrategyRecipe` 时提前返回 OD Next 版本，
    两边不共享组合底座；变体轴包括策略（OD Next / 旧链路）、旧链路核心
    （`OD_PROMPT_CORE` 默认 `slim`，`classic` 为退出项）、执行模式
    （daemon 与 contracts 的 API/BYOK 镜像手写同步，已有多处漂移）、
    OD Next 内部阶段契约（`OD_NEXT_PROMPT_STAGE_CONTRACT_V2` 与插件
    `od.pipeline.stages` 两处声明同一列表）；宿主运行契约（deck 协议、
    `<question-form>`、`data-od-comment-id`、`.od-frames/` 仅 OD Next）
    属于宿主而非任一策略，详见该文档表格。

- [ ] `PG-170` 自动简单生产与冷启动生产（待确认）
  - OpenDesign：`apps/daemon/src/strategies/od-next/automatic-simple-production.ts`、
    `cold-production.ts`、`task-handoff.ts`、`discovery-observation.ts`、
    `intent-resolution-store.ts`、`run-write-evidence.ts`
  - 要点：这些模块参与 OD Next 的自动简单生产、冷启动生产、任务交接、
    发现阶段观察、意图解析与运行写证据；具体触发条件与行为尚未逐行核对，
    列入总览「待确认事项」，确认后再拆成独立能力条目。

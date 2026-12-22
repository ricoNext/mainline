# 预览、生成后编辑、版本与导出

返回总览：[OpenDesign 原型生成能力梳理与跟踪](../opendesign-prototype-capability-tracker.md)

本模块细化总览「2.7 生成后的编辑」（`PG-39` 至 `PG-43`）与「2.8 Live Artifact」
（`PG-44` 至 `PG-46`），并补充预览桥、版本历史、交付物清单、导出与发布能力。

## 生成后手动编辑（Edit）

- [ ] `PG-140` 手动编辑元素发现与类型判定
  - OpenDesign：`apps/web/src/edit-mode/bridge.ts`
  - 要点：可发现元素选择器覆盖 main / nav / section / article / aside / header /
    footer / div / h1–h6 / p / a / button / img / 列表 / 表格 / figure / label /
    summary / pre / code / strong / em / b / i / small / mark / span；
    元素类型 `text` / `link` / `image` / `container`（另有 `token` 级补丁）；
    显式 `data-od-edit` 属性优先；`text leaf` 判定为“有可见文本且无元素子节点”
    （裸 `div` / `li` / `td` / `h4` 同样可编辑）；元素必须可映射回源码
    （`data-od-id` 或 `data-od-source-path`）；宿主注入节点
    （sandbox shim / deck / comment / edit bridge）不参与编辑。

- [ ] `PG-141` 手动编辑补丁类型（细化 `PG-39`）
  - OpenDesign：`apps/web/src/edit-mode/types.ts`「ManualEditPatch」
  - 要点：`set-text`、`set-link`（文本 + href）、`set-image`（src + alt）、
    `remove-element`、`set-token`（设计 token 值）、`set-style`、
    `set-attributes`、`set-outer-html`、`set-full-source`（整份源码替换）；
    补丁经源码映射直接写回 HTML 文件，不进入对话或守护进程。

- [ ] `PG-142` 手动编辑样式面板字段
  - OpenDesign：`edit-mode/types.ts`「ManualEditStyles」
  - 要点：字体族 / 字号 / 字重 / 颜色 / 对齐 / 行高 / 字距 / 宽高 / minHeight /
    gap / flex 方向 / 主轴与交叉轴对齐 / 背景色 / 透明度 / 内外边距（含四边） /
    边框宽度 / 边框样式 / 边框色 / 圆角 / transform / display；
    自由拖拽位移写入 `transform: translate()` 并像其他内联样式一样持久化，
    行内元素为让位移生效会把 `display` 提升为 `inline-block`。

- [ ] `PG-143` 手动编辑测量与对齐辅助
  - OpenDesign：`edit-mode/types.ts`「ManualEditTarget」「ManualEditMeasurement」
  - 要点：目标携带 rect、parentRect、siblingRects、measurements
    （带标签与方向的间距测量）、alignmentGuides（水平 / 垂直对齐参考线）、
    computedSummary（display / position / 字体 / 颜色 / 边框 / 圆角 / 间距等计算值）
    与 outerHtml，供编辑面板显示参考线与测量。

- [ ] `PG-144` 手动编辑键盘守卫与编辑桥
  - OpenDesign：`edit-mode/bridge.ts`「buildManualEditKeyboardGuard」
  - 要点：注入 `__odEditGuard`，正在编辑文本的元素仍连接时拦截全局快捷键，
    避免编辑输入触发宿主快捷键；编辑桥（`data-od-edit-bridge`）与
    `data-od-source-path` 共同完成 DOM → 源码定位。

## 预览桥（srcdoc）

- [ ] `PG-145` 沙箱预览与宿主桥注入
  - OpenDesign：`apps/web/src/runtime/srcdoc.ts`
  - 要点：产物 HTML 包进沙箱 iframe（`sandbox="allow-scripts"`，不含
    `allow-same-origin`，宿主不能直接读取 iframe DOM）；注入
    sandbox shim、预览存储桥、base href 桥、可观测性桥与运行态桥；
    支持 comment / edit / deck / tweaks 等宿主桥脚本与样式；
    产物为片段时包最小 doctype 外壳，完整文档原样透传。

- [ ] `PG-146` Deck 桥与宿主驱动翻页
  - OpenDesign：`srcdoc.ts`（`data-od-deck-bridge`、`od:deck-ready`、
    `od:slide-state`、`od:slide` 监听）；`docs/prompt-composition.md`「Host runtime contracts」
  - 要点：v1 原生 deck 在 `<html>` 标 `data-od-deck-protocol="1"`、
    发出带 `protocolVersion: 1` 的 `od:deck-ready`、每次导航后发
    `od:slide-state {active, count}`；宿主通过 `od:slide`
    （next / prev / first / last / go）驱动翻页；`id="deck-stage"` 与
    `@media print` 块供 PDF 拼接；旧 deck 由注入的键盘 / hash / DOM 适配器兼容。

- [ ] `PG-147` 评论桥与标注（Draw / Pod）
  - OpenDesign：`srcdoc.ts`（comment bridge、pod 标注绘制）；`apps/daemon/src/routes/project/comments.ts`
  - 要点：评论模式依赖产物中的 `data-od-id` 锚点定位区域；
    pod 工具在评论模式下绘制标注；编辑 HTML 时需保留 `data-od-comment-id`
    等评论身份（宿主指令，classic / slim / API-BYOK / OD Next 共用）。

- [ ] `PG-148` Tweaks 桥
  - OpenDesign：`srcdoc.ts`（`data-od-tweaks-bridge` / `data-od-tweaks-bridge-style`）
  - 要点：宿主通过 `data-od-tweaks-hidden` 切换产物内 tweak 面板的显示 / 隐藏；
    桥脚本在 `<head>` 同步设置初始隐藏属性，避免首屏闪烁；
    对应生成后 Tweaks 调节全局 token 与参数（`PG-41`）。

## 版本历史与交付物

- [x] `PG-149` 文件版本历史
  - OpenDesign：`apps/daemon/src/routes/project/index.ts`
    （`/api/projects/:id/files/:name/versions` 系列路由）
  - 要点：仅对 HTML 文件开放版本历史；支持列出、创建 / 保存、读取单个版本、
    恢复（`POST .../versions/:vid/restore`）；恢复时优先使用请求携带的 prompt，
    否则用版本记录的 prompt，再回退项目最近 prompt；版本存于 `.file-versions`
    目录（不进入协作者镜像）；首次读取时可由有写权限的调用方引导生成基线版本
    （`bootstrap=0` 可关闭），只读成员看到真实空历史而非伪造历史。
  - Mainline 实现：`src-tauri/src/daemon/file_versions.rs` 与 Tauri 命令
    `prototype_versions` / `prototype_version` / `prototype_version_restore`；
    原型轮次成功结束时自动快照 `index.html`（内容未变去重），首次打开为已有
    页面补基线版本，回退写回文件并生成 `restore` 版本；前端浮动面板见
    `src/pages/workspace/canvas/VersionHistoryPanel.tsx`。

- [ ] `PG-150` 产物清单（artifact manifest）契约
  - OpenDesign：`apps/daemon/src/artifacts/manifest.ts`
  - 要点：manifest 版本 1；kind 允许 `html`、`deck`、`react-component`、
    `markdown-document`、`svg`、`diagram`、`code-snippet`、`mini-app`、
    `design-system`；renderer 允许 `html`、`deck-html`、`react-component`、
    `markdown`、`svg`、`diagram`、`code`、`mini-app`、`design-system`；
    exports 允许 `html`、`pdf`、`zip`、`jsx`、`md`、`svg`、`txt`；
    status 允许 `streaming`、`complete`、`error`；
    上限：title 200、entry 260、supportingFiles 128 条、单条 260、
    sourceSkillId / designSystemId 128、metadata 16KB。

- [ ] `PG-151` 交付物校验与语法终结器
  - OpenDesign：`apps/daemon/src/artifacts/successful-run-deliverable-finalization.ts`、
    `deliverable-syntax-finalization.ts`、`deliverable-syntax-*.ts`；
    `apps/daemon/src/run-deliverable-validation.ts`
  - 要点：每次成功的物理运行先校验规范产物（`validateRunDeliverable`），
    再对交付物执行语法终结（引号 / 修复 / 安全修复 / 指标），
    由环境变量 `OD_DELIVERABLE_SYNTAX_FINALIZER` 控制
    （`0` / `false` / `no` / `off` 关闭，默认开启）；
    媒体导出有效性由导出器负责，不依赖任务编排或模型计划。

- [ ] `PG-152` 交付物静态处理辅助模块
  - OpenDesign：`apps/daemon/src/artifacts/` 其余模块：`standalone-html.ts`、
    `inline-assets.ts`、`stub-guard.ts`、`publication-guard.ts`、
    `linked-page-delivery.ts`、`runtime-compat.ts`、`motion-delivery.ts`、
    `javascript-image-references.ts`、`text-suppression.ts`、`create.ts`
  - 要点：独立 HTML 化、内联资源、占位桩守卫、发布守卫、链接页交付、
    运行时兼容、动效交付与 JS 图片引用检查、文本抑制等后处理辅助，
    属于交付物生成链路的一部分。

## 导出、发布与文件访问

- [ ] `PG-153` 导出端点（细化 `PG-35` 之后的导出能力）
  - OpenDesign：`apps/daemon/src/import-export-routes.ts`；
    `apps/web/src/runtime/exports.ts`
  - 要点：`POST /api/projects/:id/export/html`、`/export/pdf`、
    `/export/pdf-image`、`/export/image`；`GET /api/projects/:id/archive`
    （zip 打包，可带 root 子目录）与 `POST /api/projects/:id/archive/batch`；
    导出格式集合 `html / pdf / zip / jsx / md / svg / txt`；
    导出文件名由 Content-Disposition 或回退标题生成。

- [ ] `PG-154` 发布、分享与部署
  - OpenDesign：`apps/daemon/src/routes/project/index.ts`、
    `apps/daemon/src/import-export-routes.ts`、`apps/daemon/src/deploy.ts`、
    `apps/daemon/src/deploy/cloudflare-pages-helpers.ts`、
    `apps/daemon/src/routes/deploy.ts`
  - 要点：文件级公开分享（`publish-public`，支持 `localOnly`）、
    `share-plan` / preflight 预检、分享状态（share-state）与失败重试；
    项目部署（`POST /api/projects/:id/deploy`，如 Cloudflare Pages）、
    部署列表与 `check-link` 链接检查；部署失败原因归类为封闭 token。

- [ ] `PG-155` 预览与文件读取
  - OpenDesign：`apps/web/src/providers/registry.ts`（preview-url / preview /
    text-preview / raw / versions）；`apps/daemon/src/routes/project/index.ts`
  - 要点：`preview-url` 生成项目预览地址并校验预期前缀；
    文件预览（`files/:name/preview`）、文本预览（`text-preview`）、
    原始文件（`raw`）；预览在沙箱 iframe 中运行，资源经同源路由加载。

- [ ] `PG-156` 预览 / 导出中的包装文件识别
  - OpenDesign：`apps/web/src/runtime/exports.ts`「FRAME_WRAPPER_FILE_RE」
    「designFileMap」「buildDesignManifestContent」
  - 要点：仅当文件位于 `frames/`、`device-frames/` 目录，或文件名是明确的
    包装模板（`browser-chrome.html`、`device-frame.html`）时才视为预览外壳包装；
    `phone.html`、`iphone-upgrade.html` 等真实屏幕交付物不得被丢弃；
    `screenHtmlFiles` 排除包装文件，入口若指向包装文件则回退到
    `index.html` 或第一个屏幕文件；`designFileMap` 划分 files / htmlFiles /
    screenHtmlFiles / cssFiles / jsFiles / assetFiles / entryFile。

- [ ] `PG-157` 产物文件操作与导入
  - OpenDesign：`apps/web/src/providers/registry.ts`；
    `apps/daemon/src/routes/project/index.ts`
  - 要点：项目文件列表、创建 / 重命名 / 删除、上传（`/upload`）、
    文件夹（`/folders`）、Figma 导入（`/figma/import`）、
    `working-dir`、`open-in`；配合 `/api/import/folder` 与
    `/api/import/claude-design` 导入为项目。

## Live Artifact（数据型原型）

- [ ] `PG-158` Live Artifact 包结构与服务（细化 `PG-44` 至 `PG-46`）
  - OpenDesign：`apps/daemon/src/live-artifacts/`
    （`schema.ts`、`store.ts`、`render.ts`、`refresh.ts`、`refresh-service.ts`、
    `http-helpers.ts`）；`apps/daemon/src/routes/live-artifact.ts`
  - 要点：产物包含 `template.html`、`data.json`、`artifact.json`、
    `provenance.json`；守护进程提供 schema 校验、存储、渲染与刷新服务；
    任务画像 `assets/task-profiles/live-artifact.md` 与模板
    `design-templates/live-artifact/` 对应此模式。

- [ ] `PG-159` Live Artifact 模板语法与安全边界
  - OpenDesign：`assets/task-profiles/live-artifact.md`；`docs/prompt-composition.md`
  - 要点：模板只允许转义的 `{{data.path}}` 插值与单层 `data-od-repeat`；
    数据源优先使用已连接的只读连接器，本地刷新工具目前只支持 JSON；
    不自行创建定时刷新或外部写入；不保存凭据与完整原始响应；
    注册为实时产物属于生产步骤（直到真实产物存在）。

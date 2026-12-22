# 设计语言与质量底线

返回总览：[OpenDesign 原型生成能力梳理与跟踪](../opendesign-prototype-capability-tracker.md)

本模块细化 OpenDesign 原型任务画像（`prototype.md`）中的设计规则与质量底线，
是对总览中 `PG-19` 至 `PG-30` 的补充与展开（原编号不变）。

## 画像解析与设计方向

- [ ] `PG-50` 画像字段解析与保真度默认
  - OpenDesign：`plugins/_official/scenarios/od-next-strategy/assets/task-profiles/prototype.md`「Profile fields」
  - 要点：解析产品形态与目标设备、受众、主流程、必需页面与交互、保真度、
    基线产物、内容锁定项、品牌参考、输出格式；缺失字段不得静默略过——
    按通用编排决定进入澄清，或转为显式假设并在文字中披露风险；
    保真度为线框 / 低保真时，内容与交互状态要求降级为结构草图，
    且不适用视觉方向规则；未指定保真度时默认高保真。
  - 质量关注点：信息层级、交互清晰度、流程完整度、视觉一致性、响应式表现、参考还原度。

- [ ] `PG-51` 统一设计方向与延续既有设计语言
  - OpenDesign：`prototype.md`「Hold a clear design direction」
  - 要点：从产品目标、用户、使用场景、参考资产形成一个统一视觉方向；
    新产物中字体、颜色、间距、圆角、图形、动效服务同一种产品气质；
    修改基线产物时优先延续其设计语言，保留既有路由、组件约定与授权范围。

- [ ] `PG-52` 反陈词滥调规则扩展（补充 `PG-20`）
  - OpenDesign：`prototype.md`「Anti-cliché rules」
  - 要点：默认不用暖米色 / 奶油色页面底色、不用常见 UI 字体作展示字体、
    不用紫色渐变洗底；此外避免无业务理由的渐变、玻璃拟态、霓虹发光、
    过大圆角、装饰性卡片堆叠；产物中不得出现设计器 / 演示者控件
    （视口选择器、平台切换、demo 面板、生成设计元数据）。

- [ ] `PG-53` 风格方向推断示例与“一句话告知”
  - OpenDesign：`prototype.md`「Style-direction inference examples」；
    `assets/general-orchestration.md`「Drafting the Task Profile」
  - 要点：无品牌、无既有产物时先按场景、受众、内容气质推断方向
    （如政务 / 备考→克制可信的低饱和蓝绿；工具 / 效率→中性高对比极简；
    儿童 / 教育→明亮圆角插画感），写入 Design Spec，并在回复中用一句话
    说明所选方向，方便用户低成本改向。

- [ ] `PG-54` 视觉风格 / 信息密度 / 动效强度三参数（细化 `PG-07`）
  - OpenDesign：`prototype.md`「When task configuration provides the following values」
  - 要点：视觉风格决定色板气质、字体搭配、圆角与阴影强度（不豁免反陈词滥调规则）；
    信息密度决定间距档：宽松 24–96px、标准 16–64px、紧凑 8–32px
    （紧凑不等于缩字号或压平留白层级）；动效强度分三档：克制=仅状态反馈、
    标准=加过渡与列表入场、丰富=可用滚动驱动与多元素编排，
    三档都须在基线时长内并支持 reduced-motion。

- [ ] `PG-55` Design Spec（设计规格）内容
  - OpenDesign：`prototype.md`「Profile fields」；`general-orchestration.md`「Drafting the Task Profile」
  - 要点：把解析出的调色板、字号阶梯、间距、组件语言、图标族、
    交互状态与动效规则写入规划轮的共享 Design Spec；用自然语言表达，
    不序列化为机器契约或固定字段 JSON。

## 信息层级、状态与交互

- [ ] `PG-56` 信息层级建立方式
  - OpenDesign：`prototype.md`「Build a clear information hierarchy」
  - 要点：首屏可见页面目标、主内容与主操作；用字号、字重、颜色、留白、
    对齐、对比、位置建立层级，不能只靠边框、卡片或装饰；
    复杂页面保持稳定的阅读顺序与视觉锚点。

- [ ] `PG-57` 完整交互状态覆盖（细化 `PG-22`）
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：关键操作有明确可点击提示与结果反馈，按声明流程处理
    默认 / 悬停 / 焦点 / 选中 / 加载 / 空 / 成功 / 失败 / 禁用状态；
    弹窗、菜单、抽屉与页面转场有明确的进入、退出与返回路径。

- [ ] `PG-58` 原生 `<dialog>` 与焦点管理（细化 `PG-24`）
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：弹窗表单优先原生 `<dialog>` + `showModal()`；初始焦点在弹窗可见后放置；
    每条关闭路径把焦点还给可用控件（列表重建后按稳定 item ID 找新触发器，
    找不到则聚焦主操作而不是已脱离文档的节点）；行内重建 / 移动条目后同样归还焦点。

- [ ] `PG-59` 局部状态单一来源与一致性
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：每次本地修改提交到渲染界面所用的同一份状态；列表、筛选结果、合计、
    库存、图表标签都从这份已提交状态派生后再显示成功；不能只保存副本导致
    界面或汇总过期；抽屉 / 编辑器后方的评审页也要刷新，基于旧值的确认要失效；
    关闭编辑器不得展示旧评审，最终确认使用评审中看到的同一组当前值。

- [ ] `PG-60` 搜索匹配一致性
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：热搜建议与输入搜索使用同一匹配规则；可见建议必须能命中其指向的已有内容
    （包括建议缩写自更长标题的情况）；清空搜索恢复对应列表与筛选。

- [ ] `PG-61` 状态文案与数值一致
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：状态措辞与展示的合计来自同一组值；区分无记录、零净额、正净额、负净额，
    零不能称作正余额或增长；空周期展示诚实的空状态，不留旧图表片段或编造百分比。

- [ ] `PG-62` 视图切换与重定向不依赖 `location.hash`
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：按钮驱动的视图切换与成功跳转由本地状态驱动并直接调用视图渲染；
    不依赖给 `location.hash` 赋值或原生文档导航；URL 元数据可选，
    URL 更新被拒绝时不得阻塞导航、已提交结果或保留筛选的返回路径。

- [ ] `PG-63` 沙箱预览兼容（细化 `PG-23`）
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：本地增删保存用 `type="button"` 点击处理与 Enter 键处理调用同一份本地更新，
    不只依赖表单 submit；localStorage 不可用时使用内存回退，
    不承诺在禁用存储的预览中持久化；不得弱化宿主沙箱。

- [ ] `PG-64` 无障碍与语义控件
  - OpenDesign：`prototype.md`「Design complete interaction states」
  - 要点：语义化控件、可见键盘焦点、可访问名称、有效 alt 文本、
    非颜色状态提示、reduced-motion 支持。

- [ ] `PG-65` 真实使用环境适配
  - OpenDesign：`prototype.md`「Fit the real usage environment」
  - 要点：移动端优先触控可达、单手使用、内容滚动与系统安全区，
    点击目标 ≥ 44×44pt、相邻目标间距 ≥ 8px；Web 应用优先应对窗口宽度变化、
    内容重排与键鼠操作，可点击元素使用 pointer 光标与悬停反馈；
    落地页建立清晰叙事顺序，尽早露出核心价值与主 CTA。

- [ ] `PG-66` 响应式断点与固定栏（细化 `PG-21`）
  - OpenDesign：`prototype.md`「Fit the real usage environment」
  - 要点：断点组织为 375 / 768 / 1024 / 1440，重排内容而非整页缩放；
    每个断点适配时不隐藏关键操作、不破坏阅读顺序；移动端不横向滚动、不禁止缩放；
    固定顶栏 / 底栏 / 悬浮控件为其覆盖的内容预留对应 padding。

## 设备壳与文本布局

- [ ] `PG-67` 手机构建规则（细化 `PG-14` 至 `PG-17`）
  - OpenDesign：`prototype.md`「Handheld device shell」
  - 要点：整份复制选定壳文件为入口后替换 `APP CONTENT START/END` 插槽，
    应用只挂载在 `.phone-content`；壳的 `--phone-*` 声明放在独立 `:root` 块，
    保留 `var(--phone-*, fallback)` 回退值，不被产品 token 覆盖；
    一个原型只用一个机身，屏内切换内容；保留硬件与系统 chrome
    （金属边框、外圆角、侧键、摄像头处理、SVG 状态栏时钟、Home 指示条）；
    内容在 `.phone-content` 内滚动并尊重 `--phone-safe-top/bottom`；
    壳只是展示，不提供字体、色板、间距、组件或导航；浮层挂载在壳的屏幕内，
    产品 token 放 `:root`；保留窄屏回退（<480px 机身 chrome 收起、屏幕铺满视口）。

- [ ] `PG-68` 作者文案长度预算与两类文本处理（细化 `PG-29`）
  - OpenDesign：`prototype.md`「Variable-length text and stacked information」
  - 要点：作者文案（标题、标语、chip 标签、按钮、磁贴与分区标题）按长度预算撰写，
    永不截断 / clamp：chip ≤ 4 汉字；磁贴名 ≤ 5 汉字且 ≥ 14px；
    媒体上标语 1–2 行、每行 ≤ 12 汉字；按钮标签一行；放不下就改文案或改容器；
    数据文本（姓名、地址、描述、评论等）可在列表 / chip / 轨道中截断或 clamp
    2–3 行，在确认、订单、详情页完整换行，截断值可点开查看全文
    （仅 `title` 不算移动端可达路径）；价格、时间、数量、库存与状态、
    主操作标签、错误信息永不截断 / clamp / 换行。

- [ ] `PG-69` 堆叠信息与容器形状表
  - OpenDesign：`prototype.md`「Variable-length text and stacked information」表格
  - 要点：数字 + 说明用 `.od-stat`（上下两块）；标签 + 帮助文本用
    `.od-row > .od-field.od-fill + control.od-fixed`（帮助文本在标签下、≤ 2 行）；
    星期 + 日期 + 可约状态用 `.od-cell`（三块，约满整体变淡但保留文字）；
    商品 / 服务卡用 `.od-tile > .od-media + body`（名称 ≤ 5 汉字一行、
    卖点 ≤ 3 个 tag chip、价格 `¥98起` 在 `.od-nowrap` 中不换行）；
    筛选条用 `.od-rail`（下一 chip 在边缘露出，chip ≤ 4 汉字）；
    屏幕骨架用 `.od-screen > header + .od-scroll + footer`（栏占自身空间、
    中间滚动，不复用栏高度常量作 padding）；顶栏居中占位用 `.od-spacer`
    （尺寸与对侧控件一致，不用空按钮）；费用 / 条款等说明用 ≥ 44px ⓘ 控件点开 sheet。

- [ ] `PG-70` 文本与排版细节
  - OpenDesign：`prototype.md`「Variable-length text and stacked information」末段
  - 要点：一条信息一个块级行，兄弟 `<span>` 不承载两段信息（按钮内也一样）；
    `width` / `height` / `min-height` 只放在已声明 block 或 flex 的元素上；
    数字与单位、价格与“起”、日期与星期放 `.od-nowrap`；短 CJK 标签用
    `.od-keep` + `<wbr>` 在短语边界换行（如 精油洗护`<wbr>`SPA）；
    pointer 专属样式放 `@media (hover: hover)`；`<img>` 保留 `width` / `height`
    属性并用 `.od-media` 定尺寸，不在图片上写 CSS 高度；
    基于 `<a>` 的卡片 / 磁贴 / 行自行设置 `color` 与 `text-decoration: none`。

## 图表、图标与动态结构

- [ ] `PG-71` 图表真实图形（细化 `PG-28`）
  - OpenDesign：`prototype.md`「Render charts as real graphics」
  - 要点：绘图元素必须位于真正的 `<svg viewBox="...">` 根内；JS 构造时用
    `document.createElementNS('http://www.w3.org/2000/svg', ...)` 或写入已有 SVG 根，
    不把裸 `path` / `line` / `text` 注入 HTML `div`；给图表可见视口与明确尺寸，
    图形、坐标轴、标签在目标屏幕尺寸下位于视口内，空容器不算已渲染图表。

- [ ] `PG-72` 图标几何契约（细化 `PG-27`）
  - OpenDesign：`prototype.md`「Bound functional icon geometry」
  - 要点：所有 UI 图标生产者（`icon()` 辅助或直接内联）输出
    `<svg class="od-icon" ...>`，不依赖 `viewBox` 单独决定布局几何；
    复制暂存的 `.od-icon` 原语进产物，默认 `1em`，需要其他尺寸时设
    `--od-icon-size` 或语义修饰类；禁止在父选择器（如 `.menu-item svg`）
    或全局 `svg` 规则里散落定尺寸；内容型 SVG（图表、地图、logo、插画）
    保留自己的显式几何，不套 `.od-icon`。

- [ ] `PG-73` 动态结构与数据分离
  - OpenDesign：`prototype.md`「Keep dynamic structure and data separate」
  - 要点：动态 UI 优先把 DOM 结构与数据分开；纯文本用 `textContent`，
    属性用 DOM 属性或 `setAttribute`；生成 HTML 时复杂片段优先模板字符串
    `${...}` 而非长拼接与嵌套引号；按插入上下文转义数据；
    只在结构与语义一致时复用渲染函数，不为遵循本规则强行抽象。

## 表单、导航与性能

- [ ] `PG-74` 表单设计与反馈（细化 `PG-25`）
  - OpenDesign：`prototype.md`「Design usable forms and feedback」
  - 要点：每个输入有常驻可见标签（不用 placeholder 代替），必填清晰标记；
    错误信息贴近问题字段并说明原因与修复方法（不能只说“无效输入”），
    多个错误在顶部给汇总并链接到各字段；失焦校验而非每次按键；
    提交时显示加载态，结束给成功或失败反馈；复杂选项渐进披露；
    高频操作突出，危险操作视觉区分并要求确认。

- [ ] `PG-75` 可预期的导航
  - OpenDesign：`prototype.md`「Organize predictable navigation」
  - 要点：底部导航最多 5 项、图标配文字标签，当前项有明显选中态；
    同一层级不混用底部导航、侧栏与顶部 tab（大屏优先侧栏，小屏底部或顶部）；
    返回上一级恢复滚动位置与已输入内容，不静默跳回首页；
    弹窗与抽屉有明确关闭方式，不用弹窗承载主流程导航；导航位置跨页固定。

- [ ] `PG-76` 感知性能
  - OpenDesign：`prototype.md`「Control perceived performance」
  - 要点：图片声明宽高或宽高比，异步内容预留空间避免加载后位移；
    等待超过 300ms 给骨架屏或进度指示（不能长空白或裸转圈）；
    超过 50 项的列表分页、虚拟化或分批加载；只动画 `transform` 与 `opacity`，
    不动 `width`、`height`、`top`、`left`。

## 内容真实性与健壮性

- [ ] `PG-77` 真实一致的内容与不编造事实
  - OpenDesign：`prototype.md`「Use real, consistent content」
  - 要点：优先用户提供的文案、图片、品牌资产与真实数据；没有真实数据时使用
    与业务一致的可信示例（名称、日期、数字、状态保持一致），不用无意义占位文案；
    图片、图标、插画语义匹配且风格统一；不编造用户未提供或未确认的品牌事实、
    功能承诺或业务数据。

- [ ] `PG-78` 演示内容默认真实参照物与本地化图片匹配
  - OpenDesign：`prototype.md`「Use real, consistent content」
  - 要点：原型示例数据默认使用真实知名实体与其真实抓取图片
    （书架展示真实书籍与封面、音乐 App 展示真实专辑与封面）；
    仅在用户要求虚构或授权受限时使用虚构替身，并在交付说明披露；
    本地化图片与可见主体匹配，不把无关图片改标为请求的地点或对象，
    找不到精确图片时用明确披露的中性占位而非误导照片。

- [ ] `PG-79` DOM 查询基数与初始化健壮性
  - OpenDesign：`prototype.md`「Artifact contract」
  - 要点：`querySelector` 返回单个元素或 null，`querySelectorAll` 返回集合，
    不遍历单元素查询结果、不混用返回类型；初始化错误不得让预置内容与控件失去绑定；
    切换 `hidden` 时保留 `layout.css` 的原生隐藏规则（含 `until-found` 例外），
    组件 flex/grid 显示规则不得让隐藏的弹窗、校验消息、空状态露出来；
    原生 dialog 无 `open` 时保持不可见，开关保持原生 dialog 状态；
    未动过或成功重置的表单不显示错误，仅在用户校验了非法值后显示字段错误；
    结果与其空状态不同时出现。

- [ ] `PG-80` 选择器一致性与动态元素事件委托
  - OpenDesign：`prototype.md`「Artifact contract」
  - 要点：handler、label、校验反馈选择器与真实渲染的 ID 一致；
    不混用 input 与 field 命名方案推导反馈 ID；可选反馈节点 null-safe，
    缺失消息元素不能抛错或阻塞合法状态更新；渲染器插入 / 替换的控件
    从稳定祖先委托事件或插入后绑定，初始化时的一次查找绑不到尚不存在的
    详情 / 购物车动作；重新打开视图保留可用 handler 且不累积重复动作。

- [ ] `PG-81` 质量底线（一次通过清单）
  - OpenDesign：`prototype.md`「Quality floor」
  - 要点：字体引用可解析；布局无溢出或裁切风险、对齐结构完整；
    本地化图片容器按实测内在比例展示完整画面（cover 只用于装饰背景，
    内容图不裁切不变形）；UI 图标几何成立（生产者带 `.od-icon`、
    尺寸来自 `--od-icon-size`、不依赖父级或全局 svg 规则）；
    堆叠文本、截断、chip 轨道、屏幕栏均由暂存原语组合，相邻内容区域不重叠、
    流内容保持正常流、不复用 chrome 高度常量作内容 padding；
    核心流程每一步真实实现；覆盖 375px 与宽屏断点、无横向滚动、
    固定栏预留 padding；正文与背景对比 ≥ 4.5:1，深色模式独立选色；
    主控件同时设置前景与背景（含 hover / focus / disabled），
    继承的正文文字不能消失在深色操作填充里，反色分区辅助文字保持可读；
    主要交互键盘可达、焦点样式与顺序在源码中显式定义；
    锁定内容、用户指定资产与非目标区域保持不动。

- [ ] `PG-82` 简单 / 复杂模式拆分约束（细化 `PG-38`）
  - OpenDesign：`prototype.md`「Build Packages」；`general-orchestration.md`「Production turn」
  - 要点：默认简单模式单上下文；复杂模式仅在通用编排的独立输出条件满足时拆分，
    且只在导航、内容锁定与 Design Spec 冻结之后，按可独立交付的功能循环、
    角色或设备界面拆分；不把一个交互循环拆给多个子代理。

- [ ] `PG-83` 修改任务的锁定边界
  - OpenDesign：`prototype.md`「Build Requirements」「Hold a clear design direction」
  - 要点：修改任务先延续已确认的品牌、设计系统与既有设计语言，
    保留现有路由、组件约定与授权范围；除非用户明确要求，
    不得随意重做或误改锁定内容、用户指定资产与无关区域。

- [ ] `PG-84` 计划草稿必含字段
  - OpenDesign：`assets/general-orchestration.md`「Drafting the Task Profile」
  - 要点：任务目标；使用场景与目标受众；输入、资产与参考（含每张必需图片
    及其按 Core imagery-by-type 规则的取源路径）；必须遵守与保留的约束；
    规范产物与预期交付物；Design Spec（延续既有产物 / 来自品牌指南 / 基于基线新建）；
    已确认信息；合理假设；缺失项、冲突与不确定项。

import type { PreviewCommentPosition, PreviewCommentStyle } from "../../../types";

/** 宿主 → iframe：开关注释模式并同步需要跟踪位置的已保存评论选择器 */
export const COMMENT_SYNC_TYPE = "mainline:comment-sync";
/** iframe → 宿主：评论桥就绪 */
export const COMMENT_READY_TYPE = "mainline:comment-ready";
/** iframe → 宿主：悬停目标（null 表示离开） */
export const COMMENT_HOVER_TYPE = "mainline:comment-hover";
/** iframe → 宿主：点击选中的目标 */
export const COMMENT_TARGET_TYPE = "mainline:comment-target";
/** iframe → 宿主：已保存评论选择器的实时位置 */
export const COMMENT_POSITIONS_TYPE = "mainline:comment-positions";
/** iframe → 宿主：Esc 键（退出注释模式 / 关闭编辑框） */
export const COMMENT_ESCAPE_TYPE = "mainline:comment-escape";
/** 宿主 → iframe：保存前校验目标仍然存在 */
export const COMMENT_VALIDATE_TYPE = "mainline:comment-validate";
/** iframe → 宿主：校验结果 */
export const COMMENT_VALIDATE_RESULT_TYPE = "mainline:comment-validate-result";

/** 预览桥采集到的目标快照（坐标相对 iframe 视口） */
export interface PreviewCommentTargetSnapshot {
  elementId: string;
  selector: string;
  label: string;
  text: string;
  htmlHint: string;
  style: PreviewCommentStyle;
  position: PreviewCommentPosition;
  hoverPoint?: { x: number; y: number };
  /** 点击时 iframe 的滚动偏移（自由图钉用文档坐标保存，渲染时按滚动换算） */
  scroll?: { x: number; y: number };
  isPin?: boolean;
}

const MAX_SELECTOR_CHARS = 2000;
const MAX_LABEL_CHARS = 160;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parsePosition(value: unknown): PreviewCommentPosition | null {
  if (!isRecord(value)) return null;
  const x = finite(value.x);
  const y = finite(value.y);
  const width = finite(value.width);
  const height = finite(value.height);
  if (x === null || y === null || width === null || height === null) return null;
  return { x, y, width: Math.max(0, width), height: Math.max(0, height) };
}

function parseStyle(value: unknown): PreviewCommentStyle {
  if (!isRecord(value)) return {};
  const style: PreviewCommentStyle = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "string" && raw.length <= 200) style[key] = raw;
  }
  return style;
}

function parseTarget(value: unknown): PreviewCommentTargetSnapshot | null {
  if (!isRecord(value)) return null;
  const position = parsePosition(value.position);
  if (
    typeof value.elementId !== "string" ||
    !value.elementId ||
    typeof value.selector !== "string" ||
    !value.selector ||
    typeof value.label !== "string" ||
    !position
  ) {
    return null;
  }
  const hoverPoint = isRecord(value.hoverPoint)
    ? (() => {
        const x = finite(value.hoverPoint.x);
        const y = finite(value.hoverPoint.y);
        return x !== null && y !== null ? { x, y } : undefined;
      })()
    : undefined;
  const scroll = isRecord(value.scroll)
    ? (() => {
        const x = finite(value.scroll.x);
        const y = finite(value.scroll.y);
        return x !== null && y !== null ? { x, y } : undefined;
      })()
    : undefined;
  return {
    elementId: value.elementId.slice(0, 512),
    selector: value.selector.slice(0, MAX_SELECTOR_CHARS),
    label: value.label.slice(0, MAX_LABEL_CHARS),
    text: typeof value.text === "string" ? value.text.slice(0, 400) : "",
    htmlHint: typeof value.htmlHint === "string" ? value.htmlHint.slice(0, 400) : "",
    style: parseStyle(value.style),
    position,
    hoverPoint,
    scroll,
    isPin: value.isPin === true,
  };
}

export function isCommentReady(value: unknown): boolean {
  return isRecord(value) && value.type === COMMENT_READY_TYPE;
}

export function isCommentEscape(value: unknown): boolean {
  return isRecord(value) && value.type === COMMENT_ESCAPE_TYPE;
}

/** 返回 undefined 表示不是悬停消息 / 格式不合法；null 表示清除悬停。 */
export function parseCommentHover(value: unknown): PreviewCommentTargetSnapshot | null | undefined {
  if (!isRecord(value) || value.type !== COMMENT_HOVER_TYPE) return undefined;
  if (value.target === null) return null;
  const target = parseTarget(value.target);
  return target ?? undefined;
}

export function parseCommentTarget(value: unknown): PreviewCommentTargetSnapshot | null {
  if (!isRecord(value) || value.type !== COMMENT_TARGET_TYPE) return null;
  return parseTarget(value.target);
}

export interface CommentGeometry {
  positions: Record<string, PreviewCommentPosition | null>;
  scroll: { x: number; y: number };
}

export function parseCommentPositions(value: unknown): CommentGeometry | null {
  if (!isRecord(value) || value.type !== COMMENT_POSITIONS_TYPE || !isRecord(value.positions)) return null;
  const positions: Record<string, PreviewCommentPosition | null> = {};
  for (const [selector, raw] of Object.entries(value.positions)) {
    positions[selector.slice(0, MAX_SELECTOR_CHARS)] = raw === null ? null : parsePosition(raw);
  }
  const scroll =
    isRecord(value.scroll) && finite(value.scroll.x) !== null && finite(value.scroll.y) !== null
      ? { x: finite(value.scroll.x) as number, y: finite(value.scroll.y) as number }
      : { x: 0, y: 0 };
  return { positions, scroll };
}

export function parseCommentValidateResult(
  value: unknown,
): { requestId: string; found: boolean; position: PreviewCommentPosition | null } | null {
  if (!isRecord(value) || value.type !== COMMENT_VALIDATE_RESULT_TYPE) return null;
  if (typeof value.requestId !== "string" || typeof value.found !== "boolean") return null;
  return {
    requestId: value.requestId.slice(0, 64),
    found: value.found,
    position: value.position === null || value.position === undefined ? null : parsePosition(value.position),
  };
}

export function commentSyncMessage(enabled: boolean, selectors: string[]): Record<string, unknown> {
  return {
    type: COMMENT_SYNC_TYPE,
    enabled,
    selectors: selectors.filter((selector) => typeof selector === "string" && selector).slice(0, 200),
  };
}

export function commentValidateMessage(requestId: string, selector: string): Record<string, unknown> {
  return { type: COMMENT_VALIDATE_TYPE, requestId, selector };
}

/**
 * 注入 HTML 预览 iframe 的注释桥：元素 / 自由图钉拾取、悬停快照、
 * 已保存选择器位置跟踪与保存前校验。协议与宿主侧的 `commentBridge.ts` 保持一致。
 */
export const COMMENT_BRIDGE = String.raw`<script data-mainline-comment-bridge>(function(){
  if (window.__mainlineCommentBridge) return;
  window.__mainlineCommentBridge = true;
  var READY = "mainline:comment-ready";
  var SYNC = "mainline:comment-sync";
  var HOVER = "mainline:comment-hover";
  var TARGET = "mainline:comment-target";
  var POSITIONS = "mainline:comment-positions";
  var ESCAPE = "mainline:comment-escape";
  var VALIDATE = "mainline:comment-validate";
  var VALIDATE_RESULT = "mainline:comment-validate-result";
  var STYLE_KEYS = ["color","backgroundColor","fontSize","fontWeight","lineHeight","textAlign","fontFamily","paddingTop","paddingRight","paddingBottom","paddingLeft","borderRadius"];
  var enabled = false;
  var tracked = [];
  var hoverEl = null;
  var posRaf = 0;

  function post(message){
    try { window.parent.postMessage(message, "*"); } catch (_) {}
  }
  function round(value){ return Math.round(value * 10) / 10; }
  function scrollOffset(){
    var doc = document.scrollingElement || document.documentElement;
    return {
      x: round(window.scrollX || (doc && doc.scrollLeft) || 0),
      y: round(window.scrollY || (doc && doc.scrollTop) || 0)
    };
  }
  function escAttr(value){
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(value);
    return String(value).replace(/"/g, "\\\"");
  }
  // 与 OpenDesign 的 domSelectorFor 一致：始终生成 body > tag:nth-of-type(n) 路径，
  // 不使用 #id 之类的简化选择器（预览里的 id 可能不稳定或重复）。
  function domSelectorFor(el){
    if (!el || !el.tagName || el === document.documentElement || el === document.body) return null;
    var parts = [];
    var node = el;
    while (node && node !== document.documentElement && node !== document.body) {
      var tag = node.tagName ? node.tagName.toLowerCase() : "";
      if (!tag || /^(script|style|template|meta|link|title|noscript)$/.test(tag)) return null;
      var parent = node.parentElement;
      if (!parent) return null;
      var index = 1;
      var sibling = node.previousElementSibling;
      while (sibling) {
        if (sibling.tagName && sibling.tagName.toLowerCase() === tag) index++;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(tag + ":nth-of-type(" + index + ")");
      node = parent;
    }
    if (!parts.length) return null;
    return "body > " + parts.join(" > ");
  }
  function annotatedElementIdFor(el){
    if (!el || !el.getAttribute) return null;
    var odId = el.getAttribute("data-od-id");
    if (odId) return odId;
    var label = el.getAttribute("data-screen-label");
    return label || null;
  }
  function annotatedSelectorFor(el){
    if (!el || !el.getAttribute) return null;
    var odId = el.getAttribute("data-od-id");
    if (odId) return "[data-od-id=\"" + escAttr(odId) + "\"]";
    var label = el.getAttribute("data-screen-label");
    if (label) return "[data-screen-label=\"" + escAttr(label) + "\"]";
    return null;
  }
  function generatedRootAnnotation(el, id){
    return id === "path-0" && !!el && el.parentElement === document.body && el.id === "root";
  }
  function selectorFor(el){
    if (!el || el.nodeType !== 1) return "";
    return annotatedSelectorFor(el) || domSelectorFor(el) || "";
  }
  function elementIdFor(el){
    var id = annotatedElementIdFor(el);
    if (id) return id;
    var selector = domSelectorFor(el);
    return selector ? "dom:" + selector : "";
  }
  function labelFor(el){
    var tag = el.tagName ? el.tagName.toLowerCase() : "element";
    var classes = typeof el.className === "string" && el.className.trim()
      ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
      : "";
    return (tag + classes).slice(0, 160);
  }
  function rectOf(el){
    var box = el.getBoundingClientRect();
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.max(0, Math.round(box.width)), height: Math.max(0, Math.round(box.height)) };
  }
  function styleOf(el){
    var computed = window.getComputedStyle(el);
    var out = {};
    for (var i = 0; i < STYLE_KEYS.length; i++) {
      var key = STYLE_KEYS[i];
      var prop = key === "borderRadius" ? "borderTopLeftRadius" : key;
      var value = computed && computed[prop];
      if (typeof value === "string") out[key] = value.slice(0, 160);
    }
    return out;
  }
  function elementVisibleForComment(el, rect){
    if (!el || !rect || rect.width <= 0 || rect.height <= 0) return false;
    try {
      var cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    } catch (_) {}
    return true;
  }
  function snapshot(el, clickPoint){
    if (!el) return null;
    var id = annotatedElementIdFor(el);
    var selector = annotatedSelectorFor(el);
    if (id && generatedRootAnnotation(el, id)) return null;
    // 与 OpenDesign targetFrom 一致：运行时生成的注释标识不写入评论，
    // 有意义的元素回退到 DOM 选择器。
    if (id && el.getAttribute && el.getAttribute("data-od-runtime-id") === id) {
      id = "";
      selector = "";
    }
    if (!id && meaningfulDomFallbackTarget(el)) {
      selector = domSelectorFor(el);
      if (selector) id = "dom:" + selector;
    }
    if (!id || !selector) return null;
    var position = rectOf(el);
    if (!elementVisibleForComment(el, position)) return null;
    var html = "";
    try { html = ((el.outerHTML || "").replace(/\s+/g, " ").match(/^<[^>]+>/) || [""])[0]; } catch (_) {}
    var result = {
      elementId: id,
      selector: selector,
      label: labelFor(el),
      text: String(el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160),
      htmlHint: html.slice(0, 180),
      style: styleOf(el),
      position: position
    };
    if (clickPoint) result.hoverPoint = { x: Math.round(clickPoint.x), y: Math.round(clickPoint.y) };
    result.scroll = scrollOffset();
    return result;
  }
  function makePin(x, y){
    var id = "pin-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    // 图钉保存文档坐标（点击点 + 当前滚动），滚动时由宿主换算回视口坐标
    var scroll = scrollOffset();
    return {
      elementId: "pin:" + id,
      selector: "[data-mainline-pin=\"" + id + "\"]",
      label: "pin",
      text: "",
      htmlHint: "",
      style: {},
      position: { x: round(x + scroll.x - 12), y: round(y + scroll.y - 12), width: 24, height: 24 },
      hoverPoint: { x: round(x), y: round(y) },
      scroll: scroll,
      isPin: true
    };
  }
  function positionOf(selector){
    try {
      var el = document.querySelector(selector);
      if (!el) return null;
      var rect = rectOf(el);
      if (rect.width <= 0 && rect.height <= 0) return null;
      return rect;
    } catch (_) { return null; }
  }
  function readGeometry(){
    var out = {};
    for (var i = 0; i < tracked.length; i++) out[tracked[i]] = positionOf(tracked[i]);
    return { positions: out, scroll: scrollOffset() };
  }
  function emitPositions(){
    var geometry = readGeometry();
    post({ type: POSITIONS, positions: geometry.positions, scroll: geometry.scroll });
  }
  function schedulePositions(){
    if (posRaf) return;
    posRaf = window.requestAnimationFrame(function(){ posRaf = 0; emitPositions(); });
  }
  function setEnabled(next){
    enabled = !!next;
    if (document.documentElement) {
      document.documentElement.classList.toggle("__mainline-comment-mode", enabled);
    }
    if (!enabled) {
      hoverEl = null;
      post({ type: HOVER, target: null });
    }
  }
  function visibleTarget(el){
    if (!el || !el.getBoundingClientRect) return false;
    if (el === document.documentElement || el === document.body) return false;
    if (/^(script|style|template|meta|link|title|noscript)$/.test(el.tagName ? el.tagName.toLowerCase() : "")) return false;
    try {
      var rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      var cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.pointerEvents === "none") return false;
    } catch (_) {
      return false;
    }
    return true;
  }
  // 页面骨架 / 布局容器（app、shell、section、container、grid 等）：
  // Mainline 的原型会把 section 外面再包一层 container，这些布局容器
  // 往往只有「一个有意义子元素」，按 OpenDesign 单子元素规则会被误当成
  // 可注释组件，导致点击「没有组件」的空白区域时选中父级 section / 骨架。
  // 这里统一跳过布局容器，让空白点击落到自由图钉，和 OpenDesign 体验一致。
  function pageLayoutContainer(el){
    if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) return false;
    var tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (tag === "main" || tag === "section") return true;
    if (tag !== "div" && tag !== "template") return false;
    try {
      if (el.querySelector && el.querySelector('main, [role="main"]')) return true;
      if (el.parentElement === document.body && el.querySelector) {
        var landmarks = el.querySelectorAll('header, nav, aside, footer, main, [role="main"], [role="navigation"]');
        if (landmarks.length > 0) return true;
      }
      var cls = typeof el.className === "string" ? el.className : "";
      if (cls) {
        var tokens = cls.trim().split(/\s+/);
        for (var i = 0; i < tokens.length; i++) {
          var t = tokens[i];
          if (/^(container|shell|wrapper|page|layout|content|main|inner|section)$/.test(t)) return true;
          if (/(^|[-_])(grid|row|stack|split)([-_]|$)/.test(t)) return true;
        }
      }
    } catch (_) {}
    return false;
  }
  // 与 OpenDesign 的 meaningfulDomFallbackTarget 完全对齐：文字 / 交互控件 /
  // 语义元素等「有意义」的元素才作为元素注释目标；空白、背景、容器留白等
  // 点击位置直接落自由图钉（任意一点都能写注释）。
  function hasDirectText(el){
    try {
      for (var node = el.firstChild; node; node = node.nextSibling) {
        if (node.nodeType === 3 && /\S/.test(node.nodeValue || "")) return true;
      }
    } catch (_) {}
    return false;
  }
  function meaningfulDomFallbackTarget(el){
    if (!visibleTarget(el)) return false;
    var tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (/^(a|button|input|textarea|select|label|img|video|canvas|h1|h2|h3|h4|h5|h6|p|li|td|th)$/.test(tag)) {
      return true;
    }
    if (el.getAttribute && (el.getAttribute("role") || el.getAttribute("aria-label") || el.getAttribute("title"))) {
      return true;
    }
    if (tag === "svg") {
      return !!(el.getAttribute && (el.getAttribute("role") || el.getAttribute("aria-label") || el.getAttribute("title")));
    }
    var text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!text) return false;
    if (/^(span|strong|em|b|i|small|code|mark)$/.test(tag)) return true;
    var meaningfulChildren = 0;
    for (var child = el.firstElementChild; child; child = child.nextElementSibling) {
      var childTag = child.tagName ? child.tagName.toLowerCase() : "";
      if (/^(script|style|template|meta|link|title|noscript)$/.test(childTag)) continue;
      if ((child.textContent || "").replace(/\s+/g, " ").trim() || /^(img|video|canvas|svg|input|textarea|select)$/.test(childTag)) {
        meaningfulChildren++;
        if (meaningfulChildren > 1) return false;
      }
    }
    return true;
  }
  // 与 OpenDesign eventCandidateElements 一致：优先事件 composedPath，
  // 其次是 event.target 和命中点下的元素栈。
  function eventCandidateElements(ev){
    var items = [];
    function push(node){
      if (!node || node.nodeType !== 1) return;
      if (items.indexOf(node) >= 0) return;
      items.push(node);
    }
    try {
      if (ev && typeof ev.composedPath === "function") {
        var path = ev.composedPath();
        for (var i = 0; i < path.length; i++) push(path[i]);
      }
    } catch (_) {}
    push(ev && ev.target);
    try {
      if (ev && typeof ev.clientX === "number" && typeof ev.clientY === "number" && document.elementsFromPoint) {
        var stack = document.elementsFromPoint(ev.clientX, ev.clientY);
        for (var s = 0; s < stack.length; s++) push(stack[s]);
      } else if (ev && typeof ev.clientX === "number" && typeof ev.clientY === "number" && document.elementFromPoint) {
        push(document.elementFromPoint(ev.clientX, ev.clientY));
      }
    } catch (_) {}
    return items;
  }
  // 与 OpenDesign closestTarget 一致：对每个候选向上遍历，命中
  // meaningfulDomFallbackTarget 立即返回（因此会选中深层 span 等），
  // 否则记录最近的 data-od-id / data-screen-label 元素作为兜底，
  // 跳过生成器根节点 path-0 + #root；都没有则返回 null 走自由图钉。
  function closestTarget(ev){
    var candidates = eventCandidateElements(ev);
    var annotatedFallback = null;
    for (var i = 0; i < candidates.length; i++) {
      var clicked = candidates[i];
      var el = clicked;
      while (el && el !== document.documentElement) {
        var layout = pageLayoutContainer(el);
        if (layout && hasDirectText(el)) layout = false;
        if (!layout && meaningfulDomFallbackTarget(el)) return el;
        if (el.getAttribute && (el.hasAttribute("data-od-id") || el.hasAttribute("data-screen-label"))) {
          var id = el.getAttribute("data-od-id") || el.getAttribute("data-screen-label");
          if (layout || generatedRootAnnotation(el, id)) {
            el = el.parentElement;
            continue;
          }
          if (!annotatedFallback) annotatedFallback = el;
          break;
        }
        el = el.parentElement;
      }
    }
    return annotatedFallback;
  }
  function isInteractiveNode(node){
    var walk = node;
    while (walk && walk !== document.documentElement) {
      var tag = walk.tagName;
      if (tag === "A" || tag === "BUTTON" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "LABEL") return true;
      if (walk.isContentEditable) return true;
      walk = walk.parentElement;
    }
    return false;
  }
  function onMove(ev){
    if (!enabled) return;
    var el = closestTarget(ev);
    if (el === hoverEl) return;
    hoverEl = el;
    post({ type: HOVER, target: el ? snapshot(el) : null });
  }
  function onLeave(){
    if (!hoverEl) return;
    hoverEl = null;
    post({ type: HOVER, target: null });
  }
  function onDown(ev){
    if (!enabled) return;
    if (typeof ev.button === "number" && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
  }
  function onClick(ev){
    if (!enabled) return;
    // 按住 Alt / Option 点击：无论是否落在元素上，都在点击位置落自由图钉
    var el = ev.altKey ? null : closestTarget(ev);
    if (el) {
      var target = snapshot(el, { x: ev.clientX, y: ev.clientY });
      if (target) {
        ev.preventDefault();
        ev.stopPropagation();
        post({ type: TARGET, target: target });
      }
      return;
    }
    // 与 OpenDesign 一致：交互控件保留原生行为，不在其上落自由图钉。
    if (!ev.altKey && isInteractiveNode(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    post({ type: TARGET, target: makePin(ev.clientX, ev.clientY) });
  }
  window.addEventListener("message", function(event){
    var data = event && event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === SYNC) {
      setEnabled(data.enabled === true);
      tracked = Array.isArray(data.selectors)
        ? data.selectors.filter(function(value){ return typeof value === "string" && value; }).slice(0, 200)
        : [];
      emitPositions();
      return;
    }
    if (data.type === VALIDATE) {
      var requestId = typeof data.requestId === "string" ? data.requestId.slice(0, 64) : "";
      var selector = typeof data.selector === "string" ? data.selector : "";
      var el = null;
      try { el = selector ? document.querySelector(selector) : null; } catch (_) { el = null; }
      var position = el ? rectOf(el) : null;
      post({
        type: VALIDATE_RESULT,
        requestId: requestId,
        found: !!(el && position && (position.width > 0 || position.height > 0)),
        position: position
      });
    }
    if (data.type === "mainline:preview-scroll-by") {
      var dx = Number(data.left);
      var dy = Number(data.top);
      try { window.scrollBy(Number.isFinite(dx) ? dx : 0, Number.isFinite(dy) ? dy : 0); } catch (_) {}
    }
  });
  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("mouseleave", onLeave, true);
  document.addEventListener("mousedown", onDown, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", function(ev){
    if (ev && ev.key === "Escape") post({ type: ESCAPE });
  }, true);
  window.addEventListener("scroll", schedulePositions, true);
  window.addEventListener("resize", schedulePositions);
  window.addEventListener("load", schedulePositions);
  // 页面内容 / 布局变化时也要重新计算已保存评论的位置（动画、切页、动态内容）
  try {
    if (window.MutationObserver && document.body) {
      var layoutObserver = new MutationObserver(function(){ schedulePositions(); });
      layoutObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "open", "aria-expanded", "aria-hidden"]
      });
    }
    if (window.ResizeObserver && document.body) {
      var bodyResize = new ResizeObserver(function(){ schedulePositions(); });
      bodyResize.observe(document.body);
    }
  } catch (_) {}
  // 同源宿主（srcDoc 预览）可直接同步调用读取几何，在滚动事件当帧提交覆盖层位置，
  // 避免 postMessage → React 调度跨帧造成的选中框滞后 / 漂移。
  window.__mainlineCommentReadGeometry = readGeometry;
  try {
    var style = document.createElement("style");
    style.setAttribute("data-mainline-comment-style", "");
    style.textContent = "html.__mainline-comment-mode, html.__mainline-comment-mode * { cursor: crosshair !important; }";
    (document.head || document.documentElement).appendChild(style);
  } catch (_) {}
  function ready(){
    post({ type: READY });
    emitPositions();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ready);
  } else {
    ready();
  }
  window.addEventListener("load", ready);
})();</script>`;

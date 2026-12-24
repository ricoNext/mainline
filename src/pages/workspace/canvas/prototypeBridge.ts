import { convertFileSrc } from "@tauri-apps/api/core";
import { COMMENT_BRIDGE } from "./commentBridge";
import {
  MANUAL_EDIT_DISCOVERY_SELECTOR,
  MANUAL_EDIT_SOURCE_PATH_ATTR,
  buildManualEditBridge,
  buildManualEditBridgeStyle,
  buildManualEditKeyboardGuard,
} from "./edit-mode/bridge";

/**
 * 生成中构建预览的文档组装与宿主 ↔ iframe 桥协议。
 *
 * 与 OpenDesign 的构建预览桥一致：
 * - 预览文档加 `<base>`，让相对资源仍走 asset 协议解析到项目工作目录；
 * - `sandbox="allow-scripts"`（不含 allow-same-origin）时注入内存存储垫片，
 *   避免 localStorage / sessionStorage 直接抛错中断整段脚本；
 * - 注入桥脚本：上报页面顶层区块，并接收宿主「定位某个区块 / 某段文字」的请求，
 *   滚动到目标后把它在 iframe 视口里的位置回报给宿主画光标。
 */

/** 桥协议版本：宿主与注入脚本必须一致 */
const PROTOCOL_VERSION = 1;
/** iframe → 宿主：桥可以接收请求了 */
const READY_TYPE = "mainline:preview-build-focus-ready";
/** 宿主 → iframe：定位某段文字或某个区块 */
const REQUEST_TYPE = "mainline:preview-build-focus";
/** iframe → 宿主：定位结果（iframe 视口坐标） */
const RESULT_TYPE = "mainline:preview-build-focus-rect";
/** iframe → 宿主：加载后主动上报页面顶层区块 */
const SECTIONS_TYPE = "mainline:preview-build-focus-sections";

/** 区块上限：区块太多的页面像一份清单，逐个巡游会超过它描述的那轮生成 */
const MAX_SECTIONS = 24;
/** 区块名是说明标签，不是段落 */
const MAX_LABEL_CHARS = 40;
const MAX_SECTION_KEY_CHARS = 96;
/** 锚点文字上限（与注入脚本保持一致） */
const MAX_ANCHOR_CHARS = 96;
/** 坐标上限：越界值视为异常或恶意页面，直接夹到合法范围 */
const MAX_COORDINATE = 20_000;

export interface PreviewSection {
  key: string;
  label: string;
}

export interface PreviewBuildFocusRequest {
  type: typeof REQUEST_TYPE;
  version: typeof PROTOCOL_VERSION;
  requestId: string;
  anchor: string | null;
  section: string | null;
}

export interface PreviewFocusRect {
  requestId: string;
  found: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

function finiteCoordinate(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < -MAX_COORDINATE || value > MAX_COORDINATE) {
    return value < 0 ? -MAX_COORDINATE : MAX_COORDINATE;
  }
  return value;
}

/** iframe 桥就绪通知 */
export function isBuildFocusReady(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  return message.type === READY_TYPE && message.version === PROTOCOL_VERSION;
}

/** 校验 iframe 上报的区块列表并重建为有界的新对象（内容来自不可信页面） */
export function parseBuildFocusSections(value: unknown): PreviewSection[] | null {
  if (!value || typeof value !== "object") return null;
  const message = value as Record<string, unknown>;
  if (message.type !== SECTIONS_TYPE || message.version !== PROTOCOL_VERSION) return null;
  if (!Array.isArray(message.sections)) return null;
  const sections: PreviewSection[] = [];
  for (const entry of message.sections) {
    if (sections.length >= MAX_SECTIONS) break;
    if (!entry || typeof entry !== "object") continue;
    const section = entry as Record<string, unknown>;
    if (typeof section.key !== "string" || !section.key) continue;
    if (typeof section.label !== "string") continue;
    sections.push({
      key: section.key.slice(0, MAX_SECTION_KEY_CHARS),
      label: section.label.slice(0, MAX_LABEL_CHARS),
    });
  }
  return sections;
}

/** 校验 iframe 回报的定位框 */
export function parseBuildFocusResult(value: unknown): PreviewFocusRect | null {
  if (!value || typeof value !== "object") return null;
  const message = value as Record<string, unknown>;
  if (message.type !== RESULT_TYPE || message.version !== PROTOCOL_VERSION) return null;
  if (typeof message.requestId !== "string" || !message.requestId) return null;
  if (typeof message.found !== "boolean") return null;
  const x = finiteCoordinate(message.x);
  const y = finiteCoordinate(message.y);
  const width = finiteCoordinate(message.width);
  const height = finiteCoordinate(message.height);
  if (x === null || y === null || width === null || height === null) return null;
  return {
    requestId: message.requestId.slice(0, 64),
    found: message.found,
    x,
    y,
    width: Math.max(0, width),
    height: Math.max(0, height),
  };
}

/** 宿主发给 iframe 的定位请求（只比较锚点文字，不拼选择器） */
export function previewBuildFocusRequest(
  requestId: string,
  anchor: string | null,
  section: string | null = null,
): PreviewBuildFocusRequest {
  const trimmed = typeof anchor === "string" ? anchor.trim() : "";
  const key = typeof section === "string" ? section.trim() : "";
  return {
    type: REQUEST_TYPE,
    version: PROTOCOL_VERSION,
    requestId,
    anchor: trimmed ? trimmed.slice(0, MAX_ANCHOR_CHARS) : null,
    section: key ? key.slice(0, MAX_SECTION_KEY_CHARS) : null,
  };
}

/**
 * 原型工作目录作为 `<base href>` 的 asset 地址。
 * `convertFileSrc` 把整条路径编码成一段会导致相对引用解析错位，这里与
 * `prototypeFrameSrc` 一样只编码开头的 `/`，其余路径段各自编码、保留分隔符。
 */
export function prototypeBaseHref(absolutePath: string): string {
  if (!absolutePath.startsWith("/")) {
    const dir = absolutePath.replace(/[\\/][^\\/]*$/, "");
    return `${convertFileSrc(dir)}/`;
  }
  const slash = absolutePath.lastIndexOf("/");
  const dir = slash <= 0 ? "" : absolutePath.slice(1, slash);
  const root = convertFileSrc("/");
  if (!dir) return root;
  return `${root}${dir.split("/").map(encodeURIComponent).join("/")}/`;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 在 `<head>` 打开标签之后插入；没有 head 时在 `<html>` 后补一个 */
function injectAfterHeadOpen(doc: string, snippet: string): string {
  const head = /<head\b[^>]*>/i.exec(doc);
  if (head) {
    const at = head.index + head[0].length;
    return `${doc.slice(0, at)}${snippet}${doc.slice(at)}`;
  }
  const html = /<html\b[^>]*>/i.exec(doc);
  if (html) {
    const at = html.index + html[0].length;
    return `${doc.slice(0, at)}<head>${snippet}</head>${doc.slice(at)}`;
  }
  return `${snippet}${doc}`;
}

/** 在 `</body>` 之前插入；没有 body 结束标签时追加到末尾 */
function injectBeforeBodyClose(doc: string, snippet: string): string {
  const at = doc.toLowerCase().lastIndexOf("</body>");
  if (at >= 0) return `${doc.slice(0, at)}${snippet}${doc.slice(at)}`;
  return `${doc}${snippet}`;
}

/** 片段自动包一层最小文档壳（与 OpenDesign 一致）；完整文档原样透传 */
function wrapDocument(source: string): string {
  const trimmed = source.trimStart();
  const isFullDocument = /^<!doctype/i.test(trimmed) || /^<html\b/i.test(trimmed);
  return isFullDocument
    ? source
    : `<!doctype html><html><head></head><body>${source}</body></html>`;
}

/**
 * 组装构建预览文档：
 * - 片段自动包一层最小文档壳（与 OpenDesign 一致）；
 * - head 开头注入 `<base>`、存储垫片与构建桥；
 * - body 结尾带版本注释：内容不变但版本变化时也强制 iframe 重载。
 */
export function buildPreviewDocument(
  source: string,
  options: { baseHref: string; version: string },
): string {
  let doc = wrapDocument(source);
  doc = injectAfterHeadOpen(
    doc,
    `<base href="${escapeAttr(options.baseHref)}" data-mainline-preview-base>${SANDBOX_SHIM}${BUILD_FOCUS_BRIDGE}`,
  );
  doc = injectBeforeBodyClose(doc, `<!-- mainline-preview:${options.version.replace(/--/g, "")} -->`);
  return doc;
}

/**
 * 组装普通 HTML 预览文档：与构建预览同样带 `<base>` 与存储垫片，
 * 并注入注释桥（元素拾取 / 悬停 / 已保存评论位置跟踪）；不注入构建焦点桥。
 */
export function buildCommentPreviewDocument(
  source: string,
  options: { baseHref: string; version: string },
): string {
  let doc = wrapDocument(source);
  doc = injectAfterHeadOpen(
    doc,
    `<base href="${escapeAttr(options.baseHref)}" data-mainline-preview-base>${SANDBOX_SHIM}${COMMENT_BRIDGE}`,
  );
  doc = injectBeforeBodyClose(doc, `<!-- mainline-comment:${options.version.replace(/--/g, "")} -->`);
  return doc;
}

/** 在 `</head>` 之前插入；没有 head 时追加到文档开头 */
function injectBeforeHeadClose(doc: string, snippet: string): string {
  const at = doc.toLowerCase().lastIndexOf("</head>");
  if (at >= 0) return `${doc.slice(0, at)}${snippet}${doc.slice(at)}`;
  return `${snippet}${doc}`;
}

function serializeHtmlDocument(parsed: Document): string {
  const doctype = parsed.doctype ? "<!doctype html>\n" : "";
  return `${doctype}${parsed.documentElement.outerHTML}`;
}

/** 为可编辑元素写入基于源文档子元素索引的稳定路径（仅注入预览文档，不写回磁盘） */
function annotateManualEditSourcePaths(doc: string): string {
  if (typeof DOMParser === "undefined") return doc;
  try {
    const parsed = new DOMParser().parseFromString(doc, "text/html");
    parsed.body.querySelectorAll(MANUAL_EDIT_DISCOVERY_SELECTOR).forEach((el) => {
      if (el.hasAttribute(MANUAL_EDIT_SOURCE_PATH_ATTR) || el.hasAttribute("data-od-id")) return;
      const parts: number[] = [];
      let node: Element | null = el;
      while (node && node !== parsed.body) {
        const parent: Element | null = node.parentElement;
        if (!parent) break;
        parts.unshift(Array.prototype.indexOf.call(parent.children, node));
        node = parent;
      }
      if (parts.length > 0) {
        el.setAttribute(MANUAL_EDIT_SOURCE_PATH_ATTR, `path-${parts.join("-")}`);
      }
    });
    return serializeHtmlDocument(parsed);
  } catch {
    return doc;
  }
}

/**
 * 组装手动编辑预览文档：在普通预览的基础上为元素补稳定路径，并注入
 * 键盘守卫、编辑桥与桥样式。编辑桥只在编辑模式文档中使用，普通预览不注入。
 */
export function buildEditPreviewDocument(
  source: string,
  options: { baseHref: string; version: string },
): string {
  let doc = wrapDocument(source);
  doc = annotateManualEditSourcePaths(doc);
  doc = injectAfterHeadOpen(
    doc,
    `<base href="${escapeAttr(options.baseHref)}" data-mainline-preview-base>${SANDBOX_SHIM}${buildManualEditKeyboardGuard()}`,
  );
  doc = injectBeforeHeadClose(doc, buildManualEditBridgeStyle());
  doc = injectBeforeBodyClose(
    doc,
    `${buildManualEditBridge(true)}<!-- mainline-edit:${options.version.replace(/--/g, "")} -->`,
  );
  return doc;
}

/** 演示视图：iframe → 宿主，按下 Esc 后请求退出演示 */
export const PRESENT_ESCAPE_TYPE = "mainline:present-escape";

/** 演示桥：捕获 Esc 并通知宿主（iframe 沙箱里的按键不会冒泡到宿主文档） */
const PRESENT_BRIDGE = `<script data-mainline-present-bridge>(function(){
  window.addEventListener('keydown', function(ev){
    if (!ev || ev.key !== 'Escape') return;
    try { window.parent.postMessage({ type: '${PRESENT_ESCAPE_TYPE}' }, '*'); } catch (_) {}
  }, true);
})();</script>`;

/** 校验 iframe 发来的退出演示消息（内容来自不可信页面，只认精确类型） */
export function isPresentEscape(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    (value as Record<string, unknown>).type === PRESENT_ESCAPE_TYPE
  );
}

/**
 * 组装演示文档：
 * - 与构建预览相同的最小文档壳、`<base>` 与存储垫片；
 * - 注入 Esc 桥，让 iframe 内的按键也能退出演示；
 * - 不注入构建焦点桥（演示态不跟随生成步骤定位）。
 */
export function buildPresentDocument(
  source: string,
  options: { baseHref: string; version: string },
): string {
  let doc = wrapDocument(source);
  doc = injectAfterHeadOpen(
    doc,
    `<base href="${escapeAttr(options.baseHref)}" data-mainline-preview-base>${SANDBOX_SHIM}${PRESENT_BRIDGE}`,
  );
  doc = injectBeforeBodyClose(doc, `<!-- mainline-present:${options.version.replace(/--/g, "")} -->`);
  return doc;
}

/**
 * 组装历史版本预览文档：
 * - 与构建预览相同的最小文档壳、`<base>` 与存储垫片；
 * - 不注入构建焦点桥与演示 Esc 桥（历史预览只读展示）。
 */
export function buildVersionPreviewDocument(
  source: string,
  options: { baseHref: string; version: string },
): string {
  let doc = wrapDocument(source);
  doc = injectAfterHeadOpen(
    doc,
    `<base href="${escapeAttr(options.baseHref)}" data-mainline-preview-base>${SANDBOX_SHIM}`,
  );
  doc = injectBeforeBodyClose(doc, `<!-- mainline-version:${options.version.replace(/--/g, "")} -->`);
  return doc;
}

/** 沙箱 iframe（无 allow-same-origin）里的存储与历史 API 垫片：不可用时退回内存实现 */
const SANDBOX_SHIM = String.raw`<script data-mainline-preview-sandbox-shim>(function(){
  function makeStore(){
    var data = {};
    var api = {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function(k, v){ data[k] = String(v); },
      removeItem: function(k){ delete data[k]; },
      clear: function(){ data = {}; },
      key: function(i){ return Object.keys(data)[i] || null; }
    };
    Object.defineProperty(api, 'length', { get: function(){ return Object.keys(data).length; } });
    return api;
  }
  function tryShim(name){
    var works = false;
    try { works = !!window[name] && typeof window[name].getItem === 'function'; void window[name].length; }
    catch (_) { works = false; }
    if (works) return;
    try { Object.defineProperty(window, name, { configurable: true, value: makeStore() }); }
    catch (_) { try { window[name] = makeStore(); } catch (__) {} }
  }
  tryShim('localStorage');
  tryShim('sessionStorage');
  function shimHistory(name){
    try {
      var h = window.history;
      var original = h && h[name];
      if (typeof original !== 'function') return;
      h[name] = function(state, title, url){
        try { return original.call(h, state, title, url); }
        catch (_) { return undefined; }
      };
    } catch (_) {}
  }
  shimHistory('pushState');
  shimHistory('replaceState');
})();</script>`;

/**
 * 构建焦点桥：上报顶层区块；收到请求后滚动到目标（区块优先，其次文字锚点），
 * 并把目标框回报给宿主。坐标在 iframe 自己的视口内，宿主叠加层与 iframe 重合即可对齐。
 */
const BUILD_FOCUS_BRIDGE = String.raw`<script data-mainline-preview-build-focus>(function(){
  if (window.__mainlinePreviewBuildFocus) return;
  window.__mainlinePreviewBuildFocus = true;
  var READY = "__READY__";
  var REQUEST = "__REQUEST__";
  var RESULT = "__RESULT__";
  var SECTIONS = "__SECTIONS__";
  var VERSION = __VERSION__;
  var MAX_TEXT_NODES = 4000;
  var MAX_FALLBACK = 2000;
  var MAX_SECTIONS = __MAX_SECTIONS__;
  var MAX_LABEL = __MAX_LABEL__;
  var lastRequestId = null;
  var lastAnchor = null;
  var lastSection = null;
  var pending = false;
  function reduced(){
    try {
      return typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) { return false; }
  }
  function collapse(value){ return String(value || '').replace(/\s+/g, ' ').trim(); }
  function findByText(anchor){
    var needle = collapse(anchor);
    if (!needle || !document.body) return null;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    var seen = 0;
    var loose = null;
    while (walker.nextNode() && seen < MAX_TEXT_NODES) {
      seen++;
      var node = walker.currentNode;
      var raw = node.nodeValue || '';
      if (!raw) continue;
      var parent = node.parentElement;
      if (!parent) continue;
      if (raw.indexOf(anchor) !== -1) return parent;
      if (!loose && collapse(raw).indexOf(needle) !== -1) loose = parent;
    }
    return loose;
  }
  function skippable(el){
    var tag = String(el && el.tagName || '').toLowerCase();
    return tag === 'script' || tag === 'style' || tag === 'template' ||
      tag === 'link' || tag === 'meta' || tag === 'noscript' || tag === 'title';
  }
  // 页面顶层区块：body 只有一个包装层（main 或布局 div）时，用包装层的子元素，
  // 否则整页会只剩一个覆盖全部内容的区块。
  function sectionRoots(){
    if (!document.body) return [];
    var parent = document.body;
    for (var depth = 0; depth < 3; depth++) {
      var kids = [];
      var children = parent.children || [];
      for (var i = 0; i < children.length; i++) {
        if (!skippable(children[i])) kids.push(children[i]);
      }
      if (kids.length === 0) return [];
      var only = kids.length === 1 ? kids[0] : null;
      if (!only || !only.children || only.children.length < 2) return kids;
      parent = only;
    }
    return [];
  }
  function labelFor(el, index){
    var heading = null;
    try { heading = el.querySelector('h1, h2, h3, h4'); } catch (_) {}
    var text = heading ? collapse(heading.textContent) : '';
    if (!text && el.id) text = collapse(el.id);
    if (!text && el.getAttribute) text = collapse(el.getAttribute('aria-label'));
    if (!text) text = collapse(el.tagName).toLowerCase() + ' ' + (index + 1);
    return text.slice(0, MAX_LABEL);
  }
  // 位置、标签与标题同时决定 key：标题刚被改写的区块视为新落下的部分
  function sectionList(){
    var roots = sectionRoots();
    var out = [];
    for (var i = 0; i < roots.length && out.length < MAX_SECTIONS; i++) {
      var el = roots[i];
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      var box = el.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      var label = labelFor(el, i);
      out.push({
        el: el,
        key: i + '|' + collapse(el.tagName).toLowerCase() + '|' + label,
        label: label
      });
    }
    return out;
  }
  function postSections(){
    var list = sectionList();
    var plain = [];
    for (var i = 0; i < list.length; i++) plain.push({ key: list[i].key, label: list[i].label });
    try {
      window.parent.postMessage({ type: SECTIONS, version: VERSION, sections: plain }, '*');
    } catch (_) {}
  }
  function findSection(key){
    var list = sectionList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].key === key) return list[i].el;
    }
    return null;
  }
  function lastVisibleElement(){
    if (!document.body) return null;
    var all = document.body.querySelectorAll('*');
    var start = all.length - 1;
    var limit = Math.max(0, all.length - MAX_FALLBACK);
    for (var i = start; i >= limit; i--) {
      var el = all[i];
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      var box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) return el;
    }
    return document.body;
  }
  function post(requestId, found, el){
    var box = found && el && typeof el.getBoundingClientRect === 'function'
      ? el.getBoundingClientRect()
      : null;
    try {
      window.parent.postMessage({
        type: RESULT,
        version: VERSION,
        requestId: requestId,
        found: Boolean(found && box),
        x: box ? box.left : 0,
        y: box ? box.top : 0,
        width: box ? box.width : 0,
        height: box ? box.height : 0
      }, '*');
    } catch (_) {}
  }
  function locate(requestId, anchor, section){
    var target = section ? findSection(section) : null;
    if (!target && anchor) target = findByText(anchor);
    var found = Boolean(target);
    if (!target) target = lastVisibleElement();
    if (!target) { post(requestId, false, null); return; }
    try {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
    } catch (_) {
      try { target.scrollIntoView(); } catch (__) {}
    }
    var el = target;
    // 锚点没匹配上时 found 保持 false：页面仍滚到最新内容，但宿主不能自信地画一个猜出来的光标。
    // 量两次：平滑滚动两帧后可能还在动，第一帧是滚动前的位置；同一 requestId，宿主取最新值。
    requestAnimationFrame(function(){
      requestAnimationFrame(function(){ post(requestId, found, el); });
    });
    var settled = false;
    function settle(){
      if (settled) return;
      settled = true;
      requestAnimationFrame(function(){ post(requestId, found, el); });
    }
    if ('onscrollend' in window) {
      window.addEventListener('scrollend', settle, { once: true });
    }
    setTimeout(settle, 520);
  }
  window.addEventListener('message', function(event){
    var data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type !== REQUEST || data.version !== VERSION) return;
    if (typeof data.requestId !== 'string' || !data.requestId) return;
    lastRequestId = data.requestId;
    lastAnchor = typeof data.anchor === 'string' ? data.anchor : null;
    lastSection = typeof data.section === 'string' ? data.section : null;
    locate(lastRequestId, lastAnchor, lastSection);
  });
  window.addEventListener('resize', function(){
    if (!lastRequestId || pending) return;
    pending = true;
    requestAnimationFrame(function(){
      pending = false;
      if (lastRequestId) locate(lastRequestId, lastAnchor, lastSection);
    });
  });
  function ready(){
    try { window.parent.postMessage({ type: READY, version: VERSION }, '*'); } catch (_) {}
    // 晚一帧：DOMContentLoaded 时区块已在但可能还没有盒模型，没盒子的区块光标没法停
    requestAnimationFrame(postSections);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ready);
  } else {
    ready();
  }
  window.addEventListener('load', ready);
})();</script>`
  .replace("__READY__", READY_TYPE)
  .replace("__REQUEST__", REQUEST_TYPE)
  .replace("__RESULT__", RESULT_TYPE)
  .replace("__SECTIONS__", SECTIONS_TYPE)
  .replace("__VERSION__", String(PROTOCOL_VERSION))
  .replace("__MAX_SECTIONS__", String(MAX_SECTIONS))
  .replace("__MAX_LABEL__", String(MAX_LABEL_CHARS));

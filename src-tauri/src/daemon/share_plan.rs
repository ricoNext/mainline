//! 公开分享打包计划：从入口 HTML 出发收集全部被引用文件，按发布目录重写
//! HTML/CSS 中的相对引用，并计算内容指纹。
//!
//! 打包规则：
//! - 入口 HTML 发布为根 `index.html`，其他文件保持项目相对路径；
//! - BFS 收集 HTML 属性（src / poster / link href / srcset / style）、内联
//!   `<style>`、`style` 属性、CSS `url()` / `@import`、内联与外部 JS 的图片
//!   字面量与本地模块引用；
//! - HTML / CSS 重写相对引用（root-absolute 也改为相对，保留 `?` / `#` 后缀），
//!   JS 字节不变；
//! - 入口不是根 `index.html` 且引用了项目根 `index.html` 时报告入口冲突；
//! - 缺失或无效引用只记录为诊断，不阻断发布。

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};

pub const PUBLISHED_ENTRY_PATH: &str = "index.html";
/// 公开分享单次发布的总字节上限，与服务端保持一致（20 MiB）。
pub const SHARE_MAX_TOTAL_BYTES: usize = 20 * 1024 * 1024;
/// 单次发布允许的最大文件数，与服务端保持一致。
pub const SHARE_MAX_FILES: usize = 2000;

static TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<([A-Za-z][A-Za-z0-9:-]*)([^<>]*?)>").unwrap());
static ATTR_PARSE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?"#).unwrap()
});
static ATTR_REWRITE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)([^\s"'<>/=]+)(\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#).unwrap()
});
static COMMENT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").unwrap());
static RAW_OPEN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<(script|style)\b[^<>]*>").unwrap());
static STYLE_BLOCK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<style\b[^<>]*>([\s\S]*?)</style\s*>").unwrap());
static SCRIPT_BLOCK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<script\b([^<>]*)>([\s\S]*?)</script\s*>").unwrap());
static CSS_URL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)url\(\s*([^)]*?)\s*\)"#).unwrap());
static CSS_IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(@import\s+)(?:"([^"]*?)"|'([^']*?)')"#).unwrap()
});
static JS_STRING_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`"#).unwrap()
});
static LOCAL_MODULE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\.{1,2}/|/(?!/))").unwrap());
static IMAGE_PATH_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)^[^<>"'`\r\n{}()]+\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|apng)(?:[?#][^<>"'`\r\n]*)?$"#)
        .unwrap()
});

#[derive(Debug, Clone)]
pub struct SharePlannedFile {
    pub path: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug)]
#[allow(dead_code)]
pub struct SharePlan {
    pub entry_source_path: String,
    pub files: Vec<SharePlannedFile>,
    pub total_bytes: usize,
    pub fingerprint: String,
    pub missing: Vec<String>,
    pub invalid: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryIndexConflictReferrer {
    pub file: String,
    pub reference: String,
    pub attribute: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    pub replacement: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryIndexConflict {
    pub path: String,
    pub entry_path: String,
    pub referenced_from: String,
    pub referrers: Vec<EntryIndexConflictReferrer>,
    pub suggested_name: String,
    pub agent_prompt: String,
}

#[derive(Debug)]
#[allow(dead_code)]
pub enum SharePlanError {
    InvalidEntry(String),
    EntryMissing(String),
    EntryIndexConflict(EntryIndexConflict),
    TooLarge { total_bytes: usize, limit_bytes: usize },
    Io(String),
}

#[derive(Debug, Clone)]
struct RefSite {
    reference: String,
    attribute: String,
    line: Option<usize>,
    relative_to_script: bool,
}

#[derive(Debug, Clone)]
struct PendingRef {
    reference: String,
    attribute: String,
    line: Option<usize>,
    from: String,
    base: String,
    document_base: String,
}

#[derive(Debug, Clone)]
struct HtmlTag {
    name: String,
    attrs_raw: String,
    offset: usize,
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

fn line_of(source: &str, offset: usize) -> usize {
    let end = offset.min(source.len());
    source.as_bytes()[..end]
        .iter()
        .filter(|byte| **byte == b'\n')
        .count()
        + 1
}

fn is_html_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm")
}

fn is_css_path(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".css")
}

fn is_js_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".js") || lower.ends_with(".mjs") || lower.ends_with(".cjs")
}

fn is_external_url(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.starts_with("//") {
        return true;
    }
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    let mut index = 1;
    while index < bytes.len() {
        let ch = bytes[index];
        if ch == b':' {
            return true;
        }
        if !(ch.is_ascii_alphanumeric() || ch == b'+' || ch == b'-' || ch == b'.') {
            return false;
        }
        index += 1;
    }
    false
}

/// 规范化 POSIX 路径；越出根目录返回 None。
fn normalize_posix(path: &str) -> Option<String> {
    let normalized = path.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn validate_project_path(path: &str) -> Option<String> {
    let value = path.trim().replace('\\', "/");
    if value.is_empty() || value.starts_with('/') || value.len() > 512 || value.contains('\0') {
        return None;
    }
    let mut parts = Vec::new();
    for part in value.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.starts_with('.') {
            return None;
        }
        if part.chars().any(|ch| ch.is_control()) {
            return None;
        }
        parts.push(part);
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn resolve_referenced_path(raw: &str, base_dir: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') || is_external_url(trimmed) {
        return None;
    }
    let without_hash = trimmed.split('#').next().unwrap_or("");
    let without_query = without_hash.split('?').next().unwrap_or("");
    if without_query.is_empty() {
        return None;
    }
    if let Some(rest) = without_query.strip_prefix('/') {
        return normalize_posix(rest);
    }
    let joined = if base_dir.is_empty() || base_dir == "." {
        without_query.to_string()
    } else {
        format!("{base_dir}/{without_query}")
    };
    normalize_posix(&joined)
}

fn reference_suffix(raw: &str) -> &str {
    let query = raw.find('?');
    let hash = raw.find('#');
    let index = match (query, hash) {
        (None, None) => return "",
        (Some(q), None) => q,
        (None, Some(h)) => h,
        (Some(q), Some(h)) => q.min(h),
    };
    &raw[index..]
}

fn posix_dirname(path: &str) -> String {
    match path.rsplit_once('/') {
        Some((dir, _)) if !dir.is_empty() => dir.to_string(),
        _ => String::new(),
    }
}

fn posix_relative(from_dir: &str, target: &str) -> String {
    if from_dir.is_empty() || from_dir == "." {
        return target.to_string();
    }
    let from_parts: Vec<&str> = from_dir.split('/').filter(|part| !part.is_empty()).collect();
    let target_parts: Vec<&str> = target.split('/').filter(|part| !part.is_empty()).collect();
    let mut common = 0;
    while common < from_parts.len()
        && common < target_parts.len()
        && from_parts[common] == target_parts[common]
    {
        common += 1;
    }
    let mut parts: Vec<&str> = Vec::new();
    for _ in common..from_parts.len() {
        parts.push("..");
    }
    for part in &target_parts[common..] {
        parts.push(part);
    }
    if parts.is_empty() {
        ".".to_string()
    } else {
        parts.join("/")
    }
}

fn parse_attrs(raw_attrs: &str) -> Vec<(String, String)> {
    ATTR_PARSE_RE
        .captures_iter(raw_attrs)
        .map(|captures| {
            let name = captures
                .get(1)
                .map(|m| m.as_str().to_ascii_lowercase())
                .unwrap_or_default();
            let value = captures
                .get(2)
                .or_else(|| captures.get(3))
                .or_else(|| captures.get(4))
                .map(|m| m.as_str().to_string())
                .unwrap_or_default();
            (name, value)
        })
        .collect()
}

fn attr_value(attrs: &[(String, String)], name: &str) -> Option<String> {
    attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.clone())
}

fn should_collect_href(tag_name: &str, attrs: &[(String, String)]) -> bool {
    if tag_name != "link" {
        return false;
    }
    let Some(rel) = attr_value(attrs, "rel") else {
        return false;
    };
    let rel = rel.to_ascii_lowercase();
    rel.split_whitespace().any(|item| {
        matches!(
            item,
            "stylesheet"
                | "icon"
                | "apple-touch-icon"
                | "manifest"
                | "preload"
                | "modulepreload"
                | "prefetch"
        )
    })
}

// ---------------------------------------------------------------------------
// HTML 解析
// ---------------------------------------------------------------------------

fn html_raw_text_ranges(html: &str) -> Vec<(usize, usize)> {
    let mut ranges: Vec<(usize, usize)> = COMMENT_RE
        .find_iter(html)
        .map(|m| (m.start(), m.end()))
        .collect();
    for captures in RAW_OPEN_RE.captures_iter(html) {
        let Some(open) = captures.get(0) else { continue };
        let tag_name = captures
            .get(1)
            .map(|m| m.as_str().to_ascii_lowercase())
            .unwrap_or_default();
        let content_start = open.end();
        if content_start >= html.len() {
            continue;
        }
        let close_pattern = format!(r"(?i)</{}\s*>", regex::escape(&tag_name));
        let Ok(close_re) = Regex::new(&close_pattern) else {
            continue;
        };
        let rest = &html[content_start..];
        let content_end = match close_re.find(rest) {
            Some(found) => content_start + found.start(),
            None => html.len(),
        };
        if content_end > content_start {
            ranges.push((content_start, content_end));
        }
    }
    ranges
}

fn is_offset_in_ranges(offset: usize, ranges: &[(usize, usize)]) -> bool {
    ranges.iter().any(|(start, end)| offset >= *start && offset < *end)
}

fn parse_html_tags(html: &str, ranges: &[(usize, usize)]) -> Vec<HtmlTag> {
    TAG_RE
        .captures_iter(html)
        .filter_map(|captures| {
            let whole = captures.get(0)?;
            if is_offset_in_ranges(whole.start(), ranges) {
                return None;
            }
            Some(HtmlTag {
                name: captures.get(1)?.as_str().to_ascii_lowercase(),
                attrs_raw: captures.get(2).map(|m| m.as_str().to_string()).unwrap_or_default(),
                offset: whole.start(),
            })
        })
        .collect()
}

/// 去掉 `url(...)` 内部值两端成对的引号，返回（引号, 内容）。
fn strip_css_quotes(raw: &str) -> (&str, &str) {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 {
        let bytes = trimmed.as_bytes();
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            let quote = if first == b'"' { "\"" } else { "'" };
            return (quote, &trimmed[1..trimmed.len() - 1]);
        }
    }
    ("", trimmed)
}

fn css_reference_sites(css: &str, context: &str, first_line: Option<usize>) -> Vec<RefSite> {
    let label = |kind: &str| {
        if context.is_empty() {
            kind.to_string()
        } else {
            format!("{context} {kind}")
        }
    };
    let at = |offset: usize| -> Option<usize> {
        first_line.map(|line| line + line_of(css, offset) - 1)
    };
    let mut sites = Vec::new();
    for captures in CSS_URL_RE.captures_iter(css) {
        let Some(whole) = captures.get(0) else { continue };
        let inner = captures.get(1).map(|m| m.as_str()).unwrap_or("");
        let (_, value) = strip_css_quotes(inner);
        sites.push(RefSite {
            reference: value.to_string(),
            attribute: label("url()"),
            line: at(whole.start()),
            relative_to_script: false,
        });
    }
    for captures in CSS_IMPORT_RE.captures_iter(css) {
        let Some(whole) = captures.get(0) else { continue };
        let value = captures
            .get(2)
            .or_else(|| captures.get(3))
            .map(|m| m.as_str())
            .unwrap_or("");
        sites.push(RefSite {
            reference: value.to_string(),
            attribute: label("@import"),
            line: at(whole.start()),
            relative_to_script: false,
        });
    }
    sites
}

fn unescape_js_string(raw: &str) -> Option<String> {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        match chars.next()? {
            '/' => out.push('/'),
            '\\' => out.push('\\'),
            '\'' => out.push('\''),
            '"' => out.push('"'),
            '`' => out.push('`'),
            'n' => out.push('\n'),
            't' => out.push('\t'),
            'r' => out.push('\r'),
            _ => return None,
        }
    }
    Some(out)
}

fn javascript_reference_sites(source: &str) -> Vec<RefSite> {
    let mut sites = Vec::new();
    for captures in JS_STRING_RE.captures_iter(source) {
        let Some(whole) = captures.get(0) else { continue };
        let raw = captures
            .get(1)
            .or_else(|| captures.get(2))
            .or_else(|| captures.get(3))
            .map(|m| m.as_str())
            .unwrap_or("");
        let Some(value) = unescape_js_string(raw) else {
            continue;
        };
        // 前后文只用于判断字面量所处语法位置；必须落在 UTF-8 字符边界上。
        let mut prefix_start = whole.start().saturating_sub(80);
        while prefix_start > 0 && !source.is_char_boundary(prefix_start) {
            prefix_start -= 1;
        }
        let prefix = &source[prefix_start..whole.start()];
        let prefix_trimmed = prefix.trim_end();
        let mut suffix_end = (whole.end() + 80).min(source.len());
        while suffix_end < source.len() && !source.is_char_boundary(suffix_end) {
            suffix_end += 1;
        }
        let suffix = &source[whole.end()..suffix_end];
        let suffix_trimmed = suffix.trim_start();
        let line = Some(line_of(source, whole.start()));

        let is_import = prefix_trimmed.ends_with("import")
            || prefix_trimmed.ends_with("import(")
            || prefix_trimmed.ends_with("from");
        let is_new_url = prefix_trimmed.ends_with("new URL(") || prefix_trimmed.ends_with("new URL (");

        if is_new_url {
            if suffix_trimmed.starts_with(',') {
                let after = suffix_trimmed[1..].trim_start();
                if after.starts_with("import.meta.url") {
                    if LOCAL_MODULE_RE.is_match(&value) {
                        sites.push(RefSite {
                            reference: value,
                            attribute: "JavaScript module URL".to_string(),
                            line,
                            relative_to_script: true,
                        });
                    }
                } else if after.starts_with("document.baseURI")
                    && IMAGE_PATH_RE.is_match(value.trim())
                {
                    sites.push(RefSite {
                        reference: value,
                        attribute: "JavaScript literal".to_string(),
                        line,
                        relative_to_script: false,
                    });
                }
            }
            continue;
        }
        if is_import {
            if LOCAL_MODULE_RE.is_match(&value) {
                sites.push(RefSite {
                    reference: value,
                    attribute: "JavaScript import".to_string(),
                    line,
                    relative_to_script: true,
                });
            }
            continue;
        }
        // 跳过对象键名（`"key": ...`）与注释中的普通文本。
        if suffix_trimmed.starts_with(':') && !suffix_trimmed.starts_with("://") {
            continue;
        }
        if prefix_trimmed.ends_with("//") || prefix_trimmed.ends_with("/*") {
            continue;
        }
        if IMAGE_PATH_RE.is_match(value.trim()) {
            sites.push(RefSite {
                reference: value,
                attribute: "JavaScript literal".to_string(),
                line,
                relative_to_script: false,
            });
        }
    }
    sites
}

fn inline_js_reference_sites(html: &str, ranges: &[(usize, usize)]) -> Vec<RefSite> {
    let mut sites = Vec::new();
    for captures in SCRIPT_BLOCK_RE.captures_iter(html) {
        let Some(whole) = captures.get(0) else { continue };
        if is_offset_in_ranges(whole.start(), ranges) {
            continue;
        }
        let attrs = parse_attrs(captures.get(1).map(|m| m.as_str()).unwrap_or(""));
        if attr_value(&attrs, "src").is_some() {
            continue;
        }
        let script_type = attr_value(&attrs, "type")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        if !script_type.is_empty()
            && script_type != "module"
            && !matches!(
                script_type.as_str(),
                "text/javascript"
                    | "application/javascript"
                    | "text/ecmascript"
                    | "application/ecmascript"
                    | "text/x-javascript"
                    | "application/x-javascript"
                    | "text/x-ecmascript"
                    | "application/x-ecmascript"
            )
        {
            continue;
        }
        let Some(content) = captures.get(2) else { continue };
        let base_line = line_of(html, content.start());
        for mut site in javascript_reference_sites(content.as_str()) {
            site.attribute = format!("<script> {}", site.attribute);
            site.line = site.line.map(|line| base_line + line - 1);
            sites.push(site);
        }
    }
    sites
}

fn inline_css_reference_sites(html: &str, ranges: &[(usize, usize)]) -> Vec<RefSite> {
    let mut sites = Vec::new();
    for captures in STYLE_BLOCK_RE.captures_iter(html) {
        let Some(whole) = captures.get(0) else { continue };
        if is_offset_in_ranges(whole.start(), ranges) {
            continue;
        }
        let Some(content) = captures.get(1) else { continue };
        let first_line = line_of(html, content.start());
        sites.extend(css_reference_sites(content.as_str(), "<style>", Some(first_line)));
    }
    for tag in parse_html_tags(html, ranges) {
        let attrs = parse_attrs(&tag.attrs_raw);
        if let Some(style) = attr_value(&attrs, "style") {
            let line = line_of(html, tag.offset);
            for mut site in css_reference_sites(&style, &format!("<{} style>", tag.name), None) {
                site.line = Some(line);
                sites.push(site);
            }
        }
    }
    sites
}

fn html_reference_sites(html: &str) -> Vec<RefSite> {
    let ranges = html_raw_text_ranges(html);
    let mut sites = Vec::new();
    for tag in parse_html_tags(html, &ranges) {
        let attrs = parse_attrs(&tag.attrs_raw);
        let line = Some(line_of(html, tag.offset));
        let mut push = |reference: String, attr: &str| {
            sites.push(RefSite {
                reference,
                attribute: format!("<{} {}>", tag.name, attr),
                line,
                relative_to_script: false,
            });
        };
        for name in ["src", "poster"] {
            if let Some(value) = attr_value(&attrs, name) {
                if !value.is_empty() {
                    push(value, name);
                }
            }
        }
        if let Some(href) = attr_value(&attrs, "href") {
            if !href.is_empty() && should_collect_href(&tag.name, &attrs) {
                push(href, "href");
            }
        }
        if let Some(srcset) = attr_value(&attrs, "srcset") {
            for part in srcset.split(',') {
                if let Some(url) = part.split_whitespace().next() {
                    if !url.is_empty() {
                        push(url.to_string(), "srcset");
                    }
                }
            }
        }
    }
    sites
}

fn html_document_references(html: &str, collect_runtime_images: bool) -> Vec<RefSite> {
    let ranges = html_raw_text_ranges(html);
    let mut sites = html_reference_sites(html);
    sites.extend(inline_css_reference_sites(html, &ranges));
    if collect_runtime_images {
        sites.extend(inline_js_reference_sites(html, &ranges));
    }
    sites
}

// ---------------------------------------------------------------------------
// 引用重写
// ---------------------------------------------------------------------------

fn rewrite_html_reference(
    raw: &str,
    base_dir: &str,
    output_base: &str,
    entry_path: &str,
) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return raw.to_string();
    }
    let Some(resolved) = resolve_referenced_path(raw, base_dir) else {
        return raw.to_string();
    };
    let suffix = reference_suffix(trimmed);
    let Some(mut target) = validate_project_path(&resolved) else {
        return raw.to_string();
    };
    if !entry_path.is_empty() && target == entry_path {
        target = PUBLISHED_ENTRY_PATH.to_string();
    }
    format!("{}{}", posix_relative(output_base, &target), suffix)
}

fn rewrite_css_references(
    css: &str,
    base_dir: &str,
    output_base: &str,
    entry_path: &str,
) -> String {
    let url_rewritten = CSS_URL_RE
        .replace_all(css, |captures: &regex::Captures| {
            let Some(whole) = captures.get(0) else {
                return String::new();
            };
            let inner = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            let (quote, value) = strip_css_quotes(inner);
            if value.is_empty() {
                return whole.as_str().to_string();
            }
            let rewritten = rewrite_html_reference(value, base_dir, output_base, entry_path);
            format!("url({quote}{rewritten}{quote})")
        })
        .into_owned();
    CSS_IMPORT_RE
        .replace_all(&url_rewritten, |captures: &regex::Captures| {
            let prefix = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            let double = captures.get(2).map(|m| m.as_str());
            let single = captures.get(3).map(|m| m.as_str());
            let (quote, value) = match (double, single) {
                (Some(value), _) => ("\"", value),
                (_, Some(value)) => ("'", value),
                _ => return String::new(),
            };
            let rewritten = rewrite_html_reference(value, base_dir, output_base, entry_path);
            format!("{prefix}{quote}{rewritten}{quote}")
        })
        .into_owned()
}

fn rewrite_srcset(raw: &str, base_dir: &str, output_base: &str, entry_path: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    let count = chars.len();
    let mut cursor = 0;
    let mut copied = 0;
    let mut result = String::new();
    while cursor < count {
        while cursor < count && (chars[cursor].is_whitespace() || chars[cursor] == ',') {
            cursor += 1;
        }
        let start = cursor;
        while cursor < count && !chars[cursor].is_whitespace() {
            cursor += 1;
        }
        let mut end = cursor;
        while end > start && chars[end - 1] == ',' {
            end -= 1;
        }
        if end > start {
            let prefix: String = chars[copied..start].iter().collect();
            let token: String = chars[start..end].iter().collect();
            result.push_str(&prefix);
            result.push_str(&rewrite_html_reference(
                &token, base_dir, output_base, entry_path,
            ));
            copied = end;
        }
        if end == cursor {
            while cursor < count && chars[cursor] != ',' {
                cursor += 1;
            }
        }
    }
    if copied < count {
        let tail: String = chars[copied..].iter().collect();
        result.push_str(&tail);
    }
    result
}

fn rewrite_html_attributes(
    raw_attrs: &str,
    tag_name: &str,
    attrs: &[(String, String)],
    base_dir: &str,
    output_base: &str,
    entry_path: &str,
) -> String {
    let should_rewrite_href = should_collect_href(tag_name, attrs);
    ATTR_REWRITE_RE
        .replace_all(raw_attrs, |captures: &regex::Captures| {
            let Some(whole) = captures.get(0) else {
                return String::new();
            };
            let raw_name = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            let equals = captures.get(2).map(|m| m.as_str()).unwrap_or("");
            let name = raw_name.to_ascii_lowercase();
            if !matches!(name.as_str(), "src" | "poster" | "srcset" | "href" | "style") {
                return whole.as_str().to_string();
            }
            if name == "href" && !should_rewrite_href {
                return whole.as_str().to_string();
            }
            let double_quoted = captures.get(4).map(|m| m.as_str());
            let single_quoted = captures.get(5).map(|m| m.as_str());
            let unquoted = captures.get(6).map(|m| m.as_str());
            let value = double_quoted.or(single_quoted).or(unquoted).unwrap_or("");
            let next_value = if name == "srcset" {
                rewrite_srcset(value, base_dir, output_base, entry_path)
            } else if name == "style" {
                rewrite_css_references(value, base_dir, output_base, entry_path)
            } else {
                rewrite_html_reference(value, base_dir, output_base, entry_path)
            };
            if double_quoted.is_some() {
                format!("{raw_name}{equals}\"{next_value}\"")
            } else if single_quoted.is_some() {
                format!("{raw_name}{equals}'{next_value}'")
            } else {
                format!("{raw_name}{equals}{next_value}")
            }
        })
        .into_owned()
}

fn replace_outside_ranges<F>(
    source: &str,
    re: &Regex,
    ranges: &[(usize, usize)],
    mut build: F,
) -> String
where
    F: FnMut(&regex::Captures) -> String,
{
    let mut result = String::with_capacity(source.len());
    let mut last = 0;
    for captures in re.captures_iter(source) {
        let Some(whole) = captures.get(0) else { continue };
        if is_offset_in_ranges(whole.start(), ranges) {
            continue;
        }
        result.push_str(&source[last..whole.start()]);
        result.push_str(&build(&captures));
        last = whole.end();
    }
    result.push_str(&source[last..]);
    result
}

fn rewrite_entry_html_references(
    html: &str,
    base_dir: &str,
    output_base: &str,
    entry_path: &str,
) -> String {
    let input_ranges = html_raw_text_ranges(html);
    let style_rewritten = replace_outside_ranges(html, &STYLE_BLOCK_RE, &input_ranges, |captures| {
        let whole = captures.get(0).map(|m| m.as_str()).unwrap_or("");
        let content = captures.get(1).map(|m| m.as_str()).unwrap_or("");
        let Some(open_end) = whole.find('>') else {
            return whole.to_string();
        };
        let open_tag = &whole[..=open_end];
        let close_start = whole
            .rfind("</")
            .unwrap_or(whole.len());
        let close_tag = &whole[close_start..];
        format!(
            "{open_tag}{}{close_tag}",
            rewrite_css_references(content, base_dir, output_base, entry_path)
        )
    });
    let ranges = html_raw_text_ranges(&style_rewritten);
    replace_outside_ranges(&style_rewritten, &TAG_RE, &ranges, |captures| {
        let raw_name = captures.get(1).map(|m| m.as_str()).unwrap_or("");
        let raw_attrs = captures.get(2).map(|m| m.as_str()).unwrap_or("");
        let tag_name = raw_name.to_ascii_lowercase();
        let attrs = parse_attrs(raw_attrs);
        let rewritten = rewrite_html_attributes(
            raw_attrs,
            &tag_name,
            &attrs,
            base_dir,
            output_base,
            entry_path,
        );
        format!("<{raw_name}{rewritten}>")
    })
}

// ---------------------------------------------------------------------------
// 打包计划
// ---------------------------------------------------------------------------

fn read_project_file(root: &Path, relative: &str) -> Result<Vec<u8>, std::io::Error> {
    let canonical_root = root.canonicalize()?;
    let full = root.join(relative);
    let canonical = full.canonicalize()?;
    if !canonical.starts_with(&canonical_root) || !canonical.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "文件不在项目工作目录内",
        ));
    }
    fs::read(canonical)
}

fn free_root_html_name(workspace: &Path) -> String {
    let candidate_for = |n: usize| -> String {
        if n == 1 {
            "home.html".to_string()
        } else {
            format!("home-{n}.html")
        }
    };
    for n in 1..=100 {
        let candidate = candidate_for(n);
        if !workspace.join(&candidate).exists() {
            return candidate;
        }
    }
    candidate_for(101)
}

fn renamed_index_reference(reference: &str, referrer: &str, new_name: &str) -> String {
    let suffix = reference_suffix(reference);
    let target = &reference[..reference.len() - suffix.len()];
    let lower = target.to_ascii_lowercase();
    if lower.ends_with("index.html") && (lower.len() == "index.html".len() || lower.as_bytes()[lower.len() - "index.html".len() - 1] == b'/') {
        let replaced = format!("{}{}", &target[..target.len() - "index.html".len()], new_name);
        return format!("{replaced}{suffix}");
    }
    let dir = posix_dirname(referrer);
    format!("{}{}", posix_relative(&dir, new_name), suffix)
}

fn describe_entry_index_conflict(conflict: &mut EntryIndexConflict) {
    let lines: Vec<String> = conflict
        .referrers
        .iter()
        .map(|referrer| {
            let location = match referrer.line {
                Some(line) => format!("{} line {line}", referrer.file),
                None => referrer.file.clone(),
            };
            format!(
                "   - {location}, {}: change \"{}\" to \"{}\"",
                referrer.attribute, referrer.reference, referrer.replacement
            )
        })
        .collect();
    let mut prompt = vec![
        format!(
            "Mainline cannot share \"{}\" yet. A share publishes the selected page as index.html at the top of the site, but the project also has its own root index.html that this page loads, so both would need the same address.",
            conflict.entry_path
        ),
        String::new(),
        "Please make these changes in the project:".to_string(),
        format!(
            "1. Rename the project's root file \"index.html\" to \"{}\". Do not rename or move any other file.",
            conflict.suggested_name
        ),
        format!(
            "2. Update each reference to the root index.html so it points at \"{}\":",
            conflict.suggested_name
        ),
    ];
    prompt.extend(lines);
    prompt.push(format!(
        "3. Search the rest of the project for other references to the root index.html (for example <a href> links, JavaScript, or CSS) and point them at \"{}\" as well.",
        conflict.suggested_name
    ));
    prompt.push(String::new());
    prompt.push(format!(
        "After these changes, share \"{}\" again.",
        conflict.entry_path
    ));
    conflict.agent_prompt = prompt.join("\n");
}

fn build_entry_index_conflict(
    workspace: &Path,
    entry_path: &str,
    sites: &[PendingRef],
) -> EntryIndexConflict {
    let suggested_name = free_root_html_name(workspace);
    let mut referrers: Vec<EntryIndexConflictReferrer> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for site in sites {
        let reference = site.reference.trim().to_string();
        let key = format!(
            "{}\0{}\0{}\0{}",
            site.from,
            reference,
            site.attribute,
            site.line.map(|l| l.to_string()).unwrap_or_default()
        );
        if !seen.insert(key) {
            continue;
        }
        referrers.push(EntryIndexConflictReferrer {
            file: site.from.clone(),
            replacement: renamed_index_reference(&reference, &site.from, &suggested_name),
            reference,
            attribute: site.attribute.clone(),
            line: site.line,
        });
    }
    let referenced_from = referrers
        .first()
        .map(|referrer| referrer.file.clone())
        .unwrap_or_default();
    let mut conflict = EntryIndexConflict {
        path: PUBLISHED_ENTRY_PATH.to_string(),
        entry_path: entry_path.to_string(),
        referenced_from,
        referrers,
        suggested_name,
        agent_prompt: String::new(),
    };
    describe_entry_index_conflict(&mut conflict);
    conflict
}

/// 计算分享包内容指纹：按路径排序，逐个写入 `[path, byteLength]`、`\0` 与字节。
pub fn fingerprint_share_payload(files: &[SharePlannedFile]) -> String {
    let mut ordered: Vec<&SharePlannedFile> = files.iter().collect();
    ordered.sort_by(|a, b| a.path.cmp(&b.path));
    let mut hasher = Sha256::new();
    for file in ordered {
        let header = serde_json::to_string(&(file.path.as_str(), file.bytes.len()))
            .unwrap_or_else(|_| format!("[\"{}\",{}]", file.path, file.bytes.len()));
        hasher.update(header.as_bytes());
        hasher.update([0u8]);
        hasher.update(&file.bytes);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    format!("share-payload-v1:{hex}")
}

pub fn build_share_plan(workspace: &Path, entry_source_path: &str) -> Result<SharePlan, SharePlanError> {
    let entry_path = validate_project_path(entry_source_path)
        .ok_or_else(|| SharePlanError::InvalidEntry(entry_source_path.to_string()))?;
    if !is_html_path(&entry_path) {
        return Err(SharePlanError::InvalidEntry(entry_path));
    }
    let entry_bytes = read_project_file(workspace, &entry_path)
        .map_err(|_| SharePlanError::EntryMissing(entry_path.clone()))?;
    let entry_html = String::from_utf8_lossy(&entry_bytes).to_string();
    let entry_base = posix_dirname(&entry_path);
    let rewritten_entry = rewrite_entry_html_references(&entry_html, &entry_base, "", &entry_path);

    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    files.insert(PUBLISHED_ENTRY_PATH.to_string(), rewritten_entry.into_bytes());

    let mut pending: Vec<PendingRef> = html_document_references(&entry_html, true)
        .into_iter()
        .map(|site| PendingRef {
            reference: site.reference,
            attribute: site.attribute,
            line: site.line,
            from: entry_path.clone(),
            base: entry_base.clone(),
            document_base: entry_base.clone(),
        })
        .collect();

    let mut visited: HashSet<String> = HashSet::new();
    visited.insert(entry_path.clone());
    let mut missing: Vec<String> = Vec::new();
    let mut invalid: Vec<String> = Vec::new();
    let mut conflict_sites: Vec<PendingRef> = Vec::new();
    let root_index_exists = workspace.join(PUBLISHED_ENTRY_PATH).is_file();
    let entry_is_root_index = entry_path == PUBLISHED_ENTRY_PATH;

    let mut cursor = 0;
    while cursor < pending.len() {
        let item = pending[cursor].clone();
        cursor += 1;
        let Some(resolved) = resolve_referenced_path(&item.reference, &item.base) else {
            continue;
        };
        let Some(safe_path) = validate_project_path(&resolved) else {
            invalid.push(item.reference.clone());
            continue;
        };
        if safe_path == PUBLISHED_ENTRY_PATH && !entry_is_root_index {
            if !root_index_exists {
                missing.push(safe_path);
                continue;
            }
            conflict_sites.push(item);
            continue;
        }
        let is_js = is_js_path(&safe_path);
        let visit_key = if is_js {
            format!("{safe_path}\0{}", item.document_base)
        } else {
            safe_path.clone()
        };
        if !visited.insert(visit_key) {
            continue;
        }
        let bytes = match read_project_file(workspace, &safe_path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                missing.push(safe_path);
                continue;
            }
            Err(_) => {
                invalid.push(safe_path);
                continue;
            }
        };
        if files.len() >= SHARE_MAX_FILES {
            return Err(SharePlanError::TooLarge {
                total_bytes: files.values().map(|value| value.len()).sum(),
                limit_bytes: SHARE_MAX_TOTAL_BYTES,
            });
        }
        let file_dir = posix_dirname(&safe_path);
        if is_js {
            // JS 字节保持不变，只扫描图片字面量与本地模块引用。
            let text = String::from_utf8_lossy(&bytes).to_string();
            files.insert(safe_path.clone(), bytes);
            for site in javascript_reference_sites(&text) {
                let base = if site.relative_to_script {
                    file_dir.clone()
                } else {
                    item.document_base.clone()
                };
                pending.push(PendingRef {
                    reference: site.reference,
                    attribute: site.attribute,
                    line: site.line,
                    from: safe_path.clone(),
                    base,
                    document_base: item.document_base.clone(),
                });
            }
            continue;
        }
        let is_html = is_html_path(&safe_path);
        if !is_html && !is_css_path(&safe_path) {
            files.insert(safe_path, bytes);
            continue;
        }
        let text = String::from_utf8_lossy(&bytes).to_string();
        let rewritten = if is_html {
            rewrite_entry_html_references(&text, &file_dir, &file_dir, &entry_path)
        } else {
            rewrite_css_references(&text, &file_dir, &file_dir, &entry_path)
        };
        files.insert(safe_path.clone(), rewritten.into_bytes());
        let sites = if is_html {
            html_document_references(&text, true)
        } else {
            css_reference_sites(&text, "", Some(1))
        };
        for site in sites {
            pending.push(PendingRef {
                reference: site.reference,
                attribute: site.attribute,
                line: site.line,
                from: safe_path.clone(),
                base: file_dir.clone(),
                document_base: file_dir.clone(),
            });
        }
    }

    if !conflict_sites.is_empty() {
        let conflict = build_entry_index_conflict(workspace, &entry_path, &conflict_sites);
        return Err(SharePlanError::EntryIndexConflict(conflict));
    }

    let total_bytes: usize = files.values().map(|value| value.len()).sum();
    if total_bytes > SHARE_MAX_TOTAL_BYTES {
        return Err(SharePlanError::TooLarge {
            total_bytes,
            limit_bytes: SHARE_MAX_TOTAL_BYTES,
        });
    }
    let planned: Vec<SharePlannedFile> = files
        .into_iter()
        .map(|(path, bytes)| SharePlannedFile { path, bytes })
        .collect();
    let fingerprint = fingerprint_share_payload(&planned);
    Ok(SharePlan {
        entry_source_path: entry_path,
        files: planned,
        total_bytes,
        fingerprint,
        missing,
        invalid,
    })
}

/// 仅用于测试/诊断：构造工作目录路径。
#[allow(dead_code)]
pub fn workspace_path(root: &Path, relative: &str) -> PathBuf {
    root.join(relative)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mainline-share-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn plan_publishes_entry_as_root_index_and_rewrites_references() {
        let dir = temp_workspace();
        fs::create_dir_all(dir.join("pages")).unwrap();
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::create_dir_all(dir.join("css")).unwrap();
        fs::write(dir.join("assets/logo.png"), [137u8, 80, 78, 71]).unwrap();
        fs::write(dir.join("css/site.css"), ".logo{background:url(../assets/logo.png)}").unwrap();
        fs::write(
            dir.join("pages/about.html"),
            r#"<html><head><link rel="stylesheet" href="../css/site.css"></head><body><img src="/assets/logo.png"><a href="../index.html">home</a></body></html>"#,
        )
        .unwrap();
        let plan = build_share_plan(&dir, "pages/about.html").unwrap();
        assert!(plan.files.iter().any(|file| file.path == "index.html"));
        assert!(plan.files.iter().any(|file| file.path == "css/site.css"));
        assert!(plan.files.iter().any(|file| file.path == "assets/logo.png"));
        let entry = plan.files.iter().find(|file| file.path == "index.html").unwrap();
        let html = String::from_utf8_lossy(&entry.bytes);
        assert!(html.contains("href=\"css/site.css\""));
        assert!(html.contains("src=\"assets/logo.png\""));
        let css = plan.files.iter().find(|file| file.path == "css/site.css").unwrap();
        let css_text = String::from_utf8_lossy(&css.bytes);
        assert!(css_text.contains("url(../assets/logo.png)"));
        assert!(plan.fingerprint.starts_with("share-payload-v1:"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_reports_entry_index_conflict() {
        let dir = temp_workspace();
        fs::create_dir_all(dir.join("pages")).unwrap();
        fs::write(dir.join("index.html"), "<h1>root</h1>").unwrap();
        fs::write(
            dir.join("pages/about.html"),
            r#"<iframe src="../index.html"></iframe>"#,
        )
        .unwrap();
        match build_share_plan(&dir, "pages/about.html") {
            Err(SharePlanError::EntryIndexConflict(conflict)) => {
                assert_eq!(conflict.path, "index.html");
                assert_eq!(conflict.entry_path, "pages/about.html");
                assert_eq!(conflict.suggested_name, "home.html");
                assert_eq!(conflict.referrers.len(), 1);
                assert_eq!(conflict.referrers[0].replacement, "../home.html");
                assert!(conflict.agent_prompt.contains("home.html"));
            }
            other => panic!("expected conflict, got {other:?}"),
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fingerprint_is_order_independent_and_content_sensitive() {
        let a = SharePlannedFile {
            path: "index.html".to_string(),
            bytes: b"<h1>a</h1>".to_vec(),
        };
        let b = SharePlannedFile {
            path: "css/site.css".to_string(),
            bytes: b"body{}".to_vec(),
        };
        let first = fingerprint_share_payload(&[a.clone(), b.clone()]);
        let second = fingerprint_share_payload(&[b.clone(), a.clone()]);
        assert_eq!(first, second);
        let changed = SharePlannedFile {
            path: "index.html".to_string(),
            bytes: b"<h1>b</h1>".to_vec(),
        };
        assert_ne!(first, fingerprint_share_payload(&[changed, b]));
    }

    #[test]
    fn js_scanner_handles_multibyte_text_near_literals() {
        let dir = temp_workspace();
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("assets/a.png"), [1u8]).unwrap();
        // 让多字节字符横跨字面量前 80 字节的窗口，验证不会按字节切断 UTF-8。
        let html = format!(
            "<html><body><script>const 标题 = \"{}\"; const img = \"assets/a.png\";</script></body></html>",
            "中文内容".repeat(20)
        );
        fs::write(dir.join("index.html"), html).unwrap();
        let plan = build_share_plan(&dir, "index.html").unwrap();
        assert!(plan.files.iter().any(|file| file.path == "assets/a.png"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn js_image_literals_are_collected_without_rewriting() {
        let dir = temp_workspace();
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("assets/hero.png"), [1u8, 2, 3]).unwrap();
        fs::write(
            dir.join("index.html"),
            r#"<html><body><script>const img = "assets/hero.png";</script></body></html>"#,
        )
        .unwrap();
        let plan = build_share_plan(&dir, "index.html").unwrap();
        assert!(plan.files.iter().any(|file| file.path == "assets/hero.png"));
        let entry = plan.files.iter().find(|file| file.path == "index.html").unwrap();
        assert!(String::from_utf8_lossy(&entry.bytes).contains("assets/hero.png"));
        let _ = fs::remove_dir_all(&dir);
    }
}

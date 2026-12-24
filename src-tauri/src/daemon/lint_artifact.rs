//! 反 AI 味检查器（移植自 OpenDesign `lint-artifact`）。
//!
//! 对生成的 HTML 产物做 grep / 正则式检查，返回结构化 findings：
//! P0 表示回归到典型的 AI 模板味（紫色渐变、默认 indigo、emoji 图标、
//! 编造指标、lorem 占位文案等），P1/P2 为建议项。检查不解析 DOM，
//! 误报可容忍——每条 finding 都带 snippet，方便人（或 agent）核对。
//!
//! 同时提供 `render_findings_for_agent`，把结果渲染成 `<artifact-lint>`
//! 文本块，供后续回合拼进系统提醒让 agent 自纠；不阻断保存。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde::Serialize;

/// 规则严重级别（P0 必须修，P1 应该修，P2 可选）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum LintSeverity {
    #[serde(rename = "P0")]
    P0,
    #[serde(rename = "P1")]
    P1,
    #[serde(rename = "P2")]
    P2,
}

impl LintSeverity {
    fn rank(self) -> u8 {
        match self {
            LintSeverity::P0 => 0,
            LintSeverity::P1 => 1,
            LintSeverity::P2 => 2,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            LintSeverity::P0 => "P0",
            LintSeverity::P1 => "P1",
            LintSeverity::P2 => "P2",
        }
    }
}

/// 单条检查结果；字段名与前端契约一致（`agentMessage` 在报告外层）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LintFinding {
    pub severity: LintSeverity,
    /// 稳定的规则 id，例如 `purple-gradient`、`invented-metric`
    pub id: String,
    pub message: String,
    /// 面向生成 agent 的可执行修复建议
    pub fix: String,
    /// 命中的片段（能定位时提供）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
}

/// `lint_artifact` + `render_findings_for_agent` 的组合响应（对应 OpenDesign 的 DTO）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LintReport {
    pub findings: Vec<LintFinding>,
    /// 预渲染的 `<artifact-lint>` 块；没有 findings 时为空字符串
    pub agent_message: String,
}

impl LintReport {
    pub fn from_findings(findings: Vec<LintFinding>) -> Self {
        let agent_message = render_findings_for_agent(&findings);
        Self { findings, agent_message }
    }
}

const PURPLE_HEXES: &[&str] = &[
    // Tailwind violet / purple
    "#a855f7", "#9333ea", "#7c3aed", "#6d28d9", "#581c87",
    "#8b5cf6", "#a78bfa", "#c4b5fd", "#ddd6fe", "#ede9fe",
    // Tailwind indigo
    "#6366f1", "#4f46e5", "#4338ca", "#3730a3", "#312e81",
    "#818cf8", "#a5b4fc", "#c7d2fe", "#e0e7ff", "#eef2ff",
];

const TRUST_GRADIENT_BLUE_HEXES: &[&str] = &[
    "#3b82f6", "#2563eb", "#1d4ed8", "#1e40af", "#1e3a8a",
    "#60a5fa", "#93c5fd", "#bfdbfe",
    "#0ea5e9", "#0284c7", "#0369a1", "#38bdf8", "#7dd3fc",
];

const TRUST_GRADIENT_CYAN_HEXES: &[&str] = &[
    "#06b6d4", "#0891b2", "#0e7490", "#155e75", "#164e63",
    "#22d3ee", "#67e8f9", "#a5f3fc",
];

const AI_DEFAULT_INDIGO: &[&str] = &[
    "#6366f1", "#4f46e5", "#4338ca", "#3730a3",
    "#8b5cf6", "#7c3aed", "#a855f7",
];

const SLOP_EMOJI: &[&str] = &[
    "✨", "🚀", "🎯", "⚡", "🔥", "💡", "📈", "🎨", "🛡️", "🌟",
    "💪", "🎉", "👋", "🙌", "✅", "⭐", "🏆",
];

const INVENTED_METRIC_PATTERNS: &[&str] = &[
    r"\b10×\s+(faster|better|easier)\b",
    r"\b100×\s+(faster|better)\b",
    r"\b99\.\d+%\s+uptime\b",
    r"\bzero[- ]downtime\b",
    r"\b3×\s+more\s+(productive|efficient)\b",
];

const FILLER_PATTERNS: &[&str] = &[
    r"\bfeature\s+(one|two|three|1|2|3)\b",
    r"\blorem\s+ipsum\b",
    r"\bdolor\s+sit\s+amet\b",
    r"\bplaceholder\s+text\b",
    r"\bsample\s+content\b",
];

const GLOBAL_THEME_ATTRIBUTES: &[&str] = &["data-theme", "data-color-scheme", "data-mode"];

const ROOT_FONT_PX: f64 = 16.0;
const VAR_RESOLVE_MAX_DEPTH: usize = 4;

static HTML_COMMENT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").unwrap());
static STYLE_BLOCK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<style[^>]*>(.*?)</style>").unwrap());
static CSS_COMMENT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)/\*.*?\*/").unwrap());
static WHITESPACE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static BLUE_WORD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bblue\b").unwrap());
static CYAN_WORD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bcyan\b").unwrap());
static LINEAR_GRADIENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)linear-gradient\([^)]*\)").unwrap());
static DISPLAY_SANS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(?:h1|h2|h3|\.h-?(?:hero|xl|lg|md))[^{}]*\{[^}]*font-family\s*:\s*["']?(?:Inter|Roboto|Arial|-apple-system|system-ui|SF\s+Pro)"#,
    )
    .unwrap()
});
static LEFT_ACCENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\.[a-z-]+\s*\{[^}]*border-left\s*:\s*\d+px\s+solid\s+[^;]+;[^}]*border-radius\s*:\s*[1-9]",
    )
    .unwrap()
});
static SCROLL_INTO_VIEW_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\.scrollIntoView\s*\(").unwrap());
static UPPERCASE_RULE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)([^{}]*)\{([^{}]*text-transform\s*:\s*uppercase[^{}]*)\}").unwrap()
});
static UPPERCASE_DECL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)text-transform\s*:\s*uppercase").unwrap());
static INLINE_STYLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)')"#).unwrap()
});
static EXTERNAL_IMAGE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)<img[^>]+src=["']https?://(?:images\.unsplash\.com|placehold\.co|placekitten\.com|via\.placeholder\.com|picsum\.photos|loremflickr\.com)"#,
    )
    .unwrap()
});
static ROOT_BLOCK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r":root\s*\{[^}]*\}").unwrap());
static RAW_HEX_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"#[0-9a-fA-F]{3,8}\b").unwrap());
static STYLE_STRIP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<style.*?</style>").unwrap());
static SECTION_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<section\b[^>]*>").unwrap());
static SECTION_DIV_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<section\b([^>]*)>\s*<div\b([^>]*)>").unwrap());
static CLASS_ATTR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)\bclass\s*=\s*["']([^"']*)["']"#).unwrap());
static OD_ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"data-od-id\s*=").unwrap());
static SCREEN_LABEL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"data-screen-label\s*=").unwrap());
static SLIDE_CLASS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"class\s*=\s*["'][^"']*\bslide\b"#).unwrap());
static SLIDE_SECTION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<section\s+class\s*=\s*["'][^"']*\bslide\b[^"']*["']"#).unwrap()
});
static SLIDE_THEME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(light|dark|hero\s+light|hero\s+dark)\b").unwrap());
static HERO_DARK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"hero\s+dark").unwrap());
static HERO_LIGHT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"hero\s+light").unwrap());
static DARK_WORD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bdark\b").unwrap());
static LIGHT_WORD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\blight\b").unwrap());
static CSS_RULE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"([^{}]*)\{([^{}]*)\}").unwrap());
static TOKEN_DECL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(--[A-Za-z0-9_-]+)\s*:\s*(.+)$").unwrap());
static TOKEN_SHAPE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^--[A-Za-z0-9_-]+\s*:").unwrap());
static COLOR_SCHEME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^color-scheme\s*:").unwrap());
static VAR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^()]*))?\)").unwrap());
static TRACKING_VALUE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(-?\d*\.?\d+)\s*(em|px|rem)\b").unwrap());
static FONT_SIZE_VALUE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(-?\d*\.?\d+)\s*(px|rem)\b").unwrap());
static GLOBAL_SELECTOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(:root|html|body)(?:\[([a-zA-Z-]+)(?:[*^$|~]?=[^\]]*)?\])?$").unwrap()
});
static BARE_ATTR_SELECTOR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[([a-zA-Z-]+)(?:[*^$|~]?=[^\]]*)?\]$").unwrap());
static BARE_GLOBAL_SELECTOR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?::root|html|body)$").unwrap());
static STRIP_STYLE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)(<style[^>]*>)(.*?)(</style>)").unwrap());

#[derive(Debug, Clone)]
struct CssTokenScopeData {
    tokens: HashMap<String, String>,
    is_default: bool,
    theme_keys: HashSet<String>,
}

#[derive(Debug, Clone)]
struct CssDeclaration {
    prop: String,
    value: String,
}

/// 对工作目录里的全部 HTML 文件运行检查，并聚合 findings。
/// 还没有 HTML 时返回 `Ok(None)`；单个文件超过读取上限时跳过该文件。
pub fn lint_workspace(workspace: &Path) -> Result<Option<LintReport>, String> {
    let files = super::prototype::html_files(workspace)?;
    if files.is_empty() {
        return Ok(None);
    }
    let mut findings = Vec::new();
    for file in &files {
        let html = match super::prototype::read_text_file(workspace, Some(file)) {
            Ok(Some(html)) => html,
            Ok(None) => continue,
            Err(_) => continue,
        };
        for mut finding in lint_artifact(&html) {
            if files.len() > 1 {
                finding.message = format!("[{file}] {}", finding.message);
            }
            findings.push(finding);
        }
    }
    Ok(Some(LintReport::from_findings(findings)))
}

/// 对 HTML 产物运行全部检查，返回 findings。
pub fn lint_artifact(raw_html: &str) -> Vec<LintFinding> {
    let mut out = Vec::new();
    if raw_html.is_empty() {
        return out;
    }

    // HTML 注释里常有教学示例（例如 `<section class="slide">`），先剥掉再做匹配
    let html = HTML_COMMENT_RE.replace_all(raw_html, "").into_owned();

    // ── P0-1: purple gradient backgrounds ─────────────────────────────
    for hex in PURPLE_HEXES {
        let pattern = format!(r"(?i)linear-gradient\([^)]*{}[^)]*\)", regex::escape(hex));
        if let Ok(re) = Regex::new(&pattern) {
            if let Some(m) = re.find(&html) {
                out.push(LintFinding {
                    severity: LintSeverity::P0,
                    id: "purple-gradient".into(),
                    message: format!("Found a violet/purple gradient using {hex} — anti-slop list says no."),
                    fix: "Replace the gradient with a flat surface (var(--bg) or var(--surface)) or use the active accent at a single intensity, not in a gradient.".into(),
                    snippet: Some(clip(m.as_str())),
                });
                break;
            }
        }
    }
    if !has_finding(&out, "purple-gradient") {
        if let Ok(re) = Regex::new(r"(?i)linear-gradient\([^)]*\b(purple|violet)\b[^)]*\)") {
            if let Some(m) = re.captures(&html) {
                let keyword = m.get(1).map(|m| m.as_str()).unwrap_or_default();
                out.push(LintFinding {
                    severity: LintSeverity::P0,
                    id: "purple-gradient".into(),
                    message: format!("Found a \"{keyword}\" keyword inside a gradient — anti-slop."),
                    fix: "Remove the gradient or swap to a single solid color from the active design tokens.".into(),
                    snippet: Some(clip(m.get(0).map(|m| m.as_str()).unwrap_or_default())),
                });
            }
        }
    }

    // ── P0-1c: blue→cyan "trust" two-stop gradient ─────────────────────
    if !has_finding(&out, "purple-gradient") {
        if let Some(tg) = detect_blue_cyan_trust_gradient(&html) {
            out.push(LintFinding {
                severity: LintSeverity::P0,
                id: "trust-gradient".into(),
                message: "Found a blue→cyan two-stop \"trust\" gradient — anti-slop list says no.".into(),
                fix: "Replace the gradient with a flat surface (var(--bg) or var(--surface)) or use a single design-token color. Two-stop blue→cyan trust gradients are a SaaS hero cliché.".into(),
                snippet: Some(clip(&tg)),
            });
        }
    }

    // ── P0-1b: solid AI-default indigo as accent ──────────────────────
    if !has_finding(&out, "purple-gradient") {
        let html_for_indigo = strip_token_blocks(&html);
        for hex in AI_DEFAULT_INDIGO {
            if let Ok(re) = Regex::new(&format!("(?i){}", regex::escape(hex))) {
                if let Some(m) = re.find(&html_for_indigo) {
                    out.push(LintFinding {
                        severity: LintSeverity::P0,
                        id: "ai-default-indigo".into(),
                        message: format!("Found a default LLM accent color ({hex}) — this is the most-reported AI design tell."),
                        fix: "Replace with var(--accent) from the active design tokens. If the brief truly requires indigo, encode it as the design system's accent so it reads as intentional, not default.".into(),
                        snippet: Some(clip(m.as_str())),
                    });
                    break;
                }
            }
        }
    }

    // ── P0-2: emoji used as feature/UI icons ──────────────────────────
    'emoji: for emoji in SLOP_EMOJI {
        if html.contains(emoji) {
            let pattern = format!(
                r#"(?i)<(?:h[1-6]|button|li|span class="[^"]*icon[^"]*")[^>]*>[^<]*{}"#,
                regex::escape(emoji)
            );
            if let Ok(re) = Regex::new(&pattern) {
                if let Some(m) = re.find(&html) {
                    out.push(LintFinding {
                        severity: LintSeverity::P0,
                        id: "emoji-icon".into(),
                        message: format!("Emoji \"{emoji}\" used as a UI icon — anti-slop list says SVG monoline only."),
                        fix: "Replace with a small inline SVG icon (1.6–1.8px stroke, currentColor) or remove the icon entirely.".into(),
                        snippet: Some(clip(m.as_str())),
                    });
                    break 'emoji;
                }
            }
        }
    }

    // ── P0-3: rounded card with left-border accent ────────────────────
    if let Some(m) = LEFT_ACCENT_RE.find(&html) {
        out.push(LintFinding {
            severity: LintSeverity::P0,
            id: "left-accent-card".into(),
            message: "Rounded card with a coloured left border — the canonical AI-slop card pattern.".into(),
            fix: "Drop either the border-radius (set 0px) or the border-left. Cards in the seed use hairline borders all-round, no left accent.".into(),
            snippet: Some(clip(m.as_str())),
        });
    }

    // ── P0-4: sans-serif display face ─────────────────────────────────
    if let Some(m) = DISPLAY_SANS_RE.find(&html) {
        out.push(LintFinding {
            severity: LintSeverity::P0,
            id: "sans-display".into(),
            message: "A heading rule uses Inter / Roboto / system-sans as the display face — not the serif the seed binds.".into(),
            fix: "Use `font-family: var(--font-display)` on h1/h2/h3 and let the active design system pick the serif. Override only if the active direction is \"tech / utility\" or \"modern minimal\".".into(),
            snippet: Some(clip(m.as_str())),
        });
    }

    // ── P0-5: invented metric phrasing ────────────────────────────────
    for pattern in INVENTED_METRIC_PATTERNS {
        if let Ok(re) = Regex::new(&format!("(?i){pattern}")) {
            if let Some(m) = re.find(&html) {
                out.push(LintFinding {
                    severity: LintSeverity::P0,
                    id: "invented-metric".into(),
                    message: format!("Suspected invented metric: \"{}\". Anti-slop list says: no numbers without a real source.", m.as_str()),
                    fix: "Either remove the claim or replace with a placeholder (— or a labelled stub) until the user supplies a real number.".into(),
                    snippet: Some(clip(m.as_str())),
                });
                break;
            }
        }
    }

    // ── P0-6: filler / lorem text ─────────────────────────────────────
    for pattern in FILLER_PATTERNS {
        if let Ok(re) = Regex::new(&format!("(?i){pattern}")) {
            if let Some(m) = re.find(&html) {
                out.push(LintFinding {
                    severity: LintSeverity::P0,
                    id: "filler-copy".into(),
                    message: format!("Filler copy detected: \"{}\". Pages should ship with real, brief-derived copy.", m.as_str()),
                    fix: "Replace with copy specific to the brief or delete the section entirely. An empty section is a design problem to solve with composition, not by inventing words.".into(),
                    snippet: Some(clip(m.as_str())),
                });
                break;
            }
        }
    }

    // ── P0-7: scrollIntoView (breaks iframe preview) ──────────────────
    if SCROLL_INTO_VIEW_RE.is_match(&html) {
        out.push(LintFinding {
            severity: LintSeverity::P0,
            id: "scroll-into-view".into(),
            message: "Element.scrollIntoView() detected — yanks the host page when an iframe boundary is crossed.".into(),
            fix: "Use `scrollTo({ left, top, behavior: \"smooth\" })` on the actual scroller (see simple-deck seed for the proven pattern).".into(),
            snippet: None,
        });
    }

    // ── P1-0: ALL-CAPS without letter-spacing ─────────────────────────
    let token_scopes = extract_css_tokens(&html);
    'outer: for style_match in STYLE_BLOCK_RE.captures_iter(&html) {
        let raw_css = style_match.get(1).map(|m| m.as_str()).unwrap_or_default();
        let css = CSS_COMMENT_RE.replace_all(raw_css, "");
        for m in UPPERCASE_RULE_RE.captures_iter(&css) {
            let selector = m.get(1).map(|m| m.as_str()).unwrap_or_default().trim();
            let body = m.get(2).map(|m| m.as_str()).unwrap_or_default();
            if !has_adequate_uppercase_tracking(body, &token_scopes) {
                let trimmed = body.trim();
                out.push(LintFinding {
                    severity: LintSeverity::P1,
                    id: "all-caps-no-tracking".into(),
                    message: format!("Selector `{}` sets text-transform: uppercase without sufficient letter-spacing (≥0.06em).", truncate_chars(selector, 60)),
                    fix: "Add `letter-spacing: 0.08em` (typical) to the same rule. ALL CAPS without tracking looks cramped — Refero's typography rules call this out as a top-tier amateur tell.".into(),
                    snippet: Some(clip(&format!("{selector} {{ {trimmed} }}"))),
                });
                break 'outer;
            }
        }
    }

    // ── P1-0b: ALL-CAPS in inline style attributes ────────────────────
    if !has_finding(&out, "all-caps-no-tracking") {
        for m in INLINE_STYLE_RE.captures_iter(&html) {
            let decl = m
                .get(1)
                .or_else(|| m.get(2))
                .map(|m| m.as_str())
                .unwrap_or_default();
            if !UPPERCASE_DECL_RE.is_match(decl) {
                continue;
            }
            if !has_adequate_uppercase_tracking(decl, &token_scopes) {
                out.push(LintFinding {
                    severity: LintSeverity::P1,
                    id: "all-caps-no-tracking".into(),
                    message: "Inline style sets text-transform: uppercase without sufficient letter-spacing (≥0.06em).".into(),
                    fix: "Add `letter-spacing: 0.08em` (typical) to the same inline style. ALL CAPS without tracking looks cramped — Refero's typography rules call this out as a top-tier amateur tell.".into(),
                    snippet: Some(clip(decl.trim())),
                });
                break;
            }
        }
    }

    // ── P1-1: external image URLs (CDN / unsplash / placehold.co) ─────
    if let Some(m) = EXTERNAL_IMAGE_RE.find(&html) {
        out.push(LintFinding {
            severity: LintSeverity::P1,
            id: "external-image".into(),
            message: "External placeholder image CDN detected — fragile, looks fake when it 404s.".into(),
            fix: "Use the .ph-img placeholder class shipped in the seed templates instead.".into(),
            snippet: Some(clip(m.as_str())),
        });
    }

    // ── P1-2: raw hex outside :root ───────────────────────────────────
    if let Some(style_match) = STYLE_BLOCK_RE.captures(&html) {
        let css = style_match.get(1).map(|m| m.as_str()).unwrap_or_default();
        let css_without_root = ROOT_BLOCK_RE.replace_all(css, "");
        let hexes: Vec<&str> = RAW_HEX_RE
            .find_iter(&css_without_root)
            .map(|m| m.as_str())
            .collect();
        if hexes.len() > 12 {
            out.push(LintFinding {
                severity: LintSeverity::P1,
                id: "raw-hex".into(),
                message: format!("{} raw hex values found outside :root — design tokens probably not honoured.", hexes.len()),
                fix: "Move every color into the :root token block (--bg / --surface / --fg / --muted / --border / --accent) and reference via var(). Use color-mix() for derived tones.".into(),
                snippet: Some(hexes.iter().take(6).copied().collect::<Vec<_>>().join(" ")),
            });
        }
    }

    // ── P1-3: too many accent uses in the rendered body ───────────────
    let style_stripped = STYLE_STRIP_RE.replace_all(&html, "");
    let accent_uses_in_body = style_stripped.matches("var(--accent)").count();
    if accent_uses_in_body > 6 {
        out.push(LintFinding {
            severity: LintSeverity::P1,
            id: "accent-overuse".into(),
            message: format!("var(--accent) used {accent_uses_in_body} times inline in the body — likely overused per screen."),
            fix: "Cap accent usage at 2 visible uses per screen (one eyebrow + one CTA, OR one accent card + one tab). Demote the rest to var(--fg) or var(--muted).".into(),
            snippet: None,
        });
    }

    // ── P2-1: missing comment-mode anchor on <section> ────────────────
    let sections: Vec<&str> = SECTION_RE.find_iter(&html).map(|m| m.as_str()).collect();
    let tagged = sections
        .iter()
        .filter(|s| OD_ID_RE.is_match(s) || SCREEN_LABEL_RE.is_match(s))
        .count();
    if !sections.is_empty() && tagged < sections.len() {
        out.push(LintFinding {
            severity: LintSeverity::P2,
            id: "missing-section-anchor".into(),
            message: format!("{} of {} <section>s lack data-od-id (or data-screen-label).", sections.len() - tagged, sections.len()),
            fix: "Add data-od-id=\"kebab-slug\" (or data-screen-label=\"01 Cover\" for slides) to every top-level <section> so comment mode can target it.".into(),
            snippet: None,
        });
    }

    // ── P2-1b: <section> wrapping everything in a single <div class="container"> ──
    'container_wrap: for caps in SECTION_DIV_RE.captures_iter(&html) {
        let section_attrs = caps.get(1).map(|m| m.as_str()).unwrap_or_default();
        let div_attrs = caps.get(2).map(|m| m.as_str()).unwrap_or_default();
        let has_class = |attrs: &str, name: &str| {
            CLASS_ATTR_RE
                .captures(attrs)
                .and_then(|c| c.get(1))
                .map(|c| c.as_str().split_whitespace().any(|cls| cls == name))
                .unwrap_or(false)
        };
        if has_class(div_attrs, "container") && !has_class(section_attrs, "container") {
            out.push(LintFinding {
                severity: LintSeverity::P2,
                id: "container-wrapper".into(),
                message: "A <section> wraps all its content in a single <div class=\"container\"> — comment mode treats single-child containers as one pickable block, so blank clicks target the whole container.".into(),
                fix: "Move `container` onto the <section> itself (e.g. `class=\"section container hero\"`) and make component blocks direct children of the section.".into(),
                snippet: Some(clip(caps.get(0).map(|m| m.as_str()).unwrap_or_default())),
            });
            break 'container_wrap;
        }
    }

    // ── P2-1c: only section-level anchors, no component-level anchors ──
    if !sections.is_empty() && !SLIDE_CLASS_RE.is_match(&html) {
        let total_anchors = OD_ID_RE.find_iter(&html).count();
        if total_anchors <= sections.len() {
            out.push(LintFinding {
                severity: LintSeverity::P2,
                id: "missing-component-anchor".into(),
                message: format!("{total_anchors} data-od-id anchor(s) for {} <section>(s) — no component block inside the sections carries its own data-od-id.", sections.len()),
                fix: "Add data-od-id=\"kebab-slug\" to each meaningful component block inside the section (feature cell, stat, card, log entry, form, table, CTA button) using ids that name the real content. Never annotate bare layout wrappers (.container, .grid-*, .stack, .row).".into(),
                snippet: None,
            });
        }
    }

    // ── P2-2: missing slide theme classes (deck specifically) ─────────
    if SLIDE_CLASS_RE.is_match(&html) {
        let slide_matches: Vec<&str> = SLIDE_SECTION_RE.find_iter(&html).map(|m| m.as_str()).collect();
        let themed = slide_matches
            .iter()
            .filter(|s| SLIDE_THEME_RE.is_match(s))
            .count();
        if !slide_matches.is_empty() && themed < slide_matches.len() {
            out.push(LintFinding {
                severity: LintSeverity::P0,
                id: "slide-theme-missing".into(),
                message: format!("{} of {} slides lack a theme class (light / dark / hero light / hero dark).", slide_matches.len() - themed, slide_matches.len()),
                fix: "Every <section class=\"slide\"> must include exactly one theme class. Audit your slide list and add light/dark/hero modifiers.".into(),
                snippet: None,
            });
        }
        let theme_seq: Vec<&str> = slide_matches
            .iter()
            .map(|s| {
                if HERO_DARK_RE.is_match(s) {
                    "HD"
                } else if HERO_LIGHT_RE.is_match(s) {
                    "HL"
                } else if DARK_WORD_RE.is_match(s) {
                    "D"
                } else if LIGHT_WORD_RE.is_match(s) {
                    "L"
                } else {
                    "?"
                }
            })
            .filter(|t| *t != "?")
            .collect();
        if theme_seq.len() >= 3 {
            for i in 0..=theme_seq.len() - 3 {
                let a = theme_seq[i];
                let is_light = |t: &str| t == "L" || t == "HL";
                let is_dark = |t: &str| t == "D" || t == "HD";
                let b = theme_seq[i + 1];
                let c = theme_seq[i + 2];
                if (is_light(a) && is_light(b) && is_light(c)) || (is_dark(a) && is_dark(b) && is_dark(c)) {
                    out.push(LintFinding {
                        severity: LintSeverity::P1,
                        id: "slide-rhythm".into(),
                        message: format!("Three same-theme slides in a row at position {}–{} — visual fatigue.", i + 1, i + 3),
                        fix: "Swap the middle slide to the opposite theme (light → dark, or dark → light). For 8+ slides, mix in at least one hero light AND one hero dark.".into(),
                        snippet: None,
                    });
                    break;
                }
            }
        }
    }

    out
}

/// 把 findings 渲染成可直接拼进系统提醒的 `<artifact-lint>` 块；P0 在前。
pub fn render_findings_for_agent(findings: &[LintFinding]) -> String {
    if findings.is_empty() {
        return String::new();
    }
    let mut sorted: Vec<&LintFinding> = findings.iter().collect();
    sorted.sort_by_key(|f| f.severity.rank());
    let p0 = findings.iter().filter(|f| f.severity == LintSeverity::P0).count();
    let p1 = findings.iter().filter(|f| f.severity == LintSeverity::P1).count();
    let p2 = findings.iter().filter(|f| f.severity == LintSeverity::P2).count();
    let mut lines: Vec<String> = vec![
        "<artifact-lint>".into(),
        "The artifact you just produced has the following anti-slop / design-token issues.".into(),
        format!("{p0} P0 (must fix), {p1} P1 (should fix), {p2} P2 (nice to have)."),
        "Re-emit a corrected `index.html` in your next turn — overwrite the file directly; do not write a separate explanation; the user has the previous version already.".into(),
        String::new(),
    ];
    for f in sorted {
        lines.push(format!("**[{}] {}** — {}", f.severity.as_str(), f.id, f.message));
        lines.push(format!("  Fix: {}", f.fix));
        if let Some(snippet) = f.snippet.as_deref().filter(|s| !s.is_empty()) {
            lines.push(format!("  Snippet: `{snippet}`"));
        }
        lines.push(String::new());
    }
    lines.push("</artifact-lint>".into());
    lines.join("\n")
}

fn has_finding(findings: &[LintFinding], id: &str) -> bool {
    findings.iter().any(|f| f.id == id)
}

fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

fn clip(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    let collapsed = WHITESPACE_RE.replace_all(s, " ");
    let trimmed = collapsed.trim();
    if trimmed.chars().count() > 200 {
        let mut out: String = trimmed.chars().take(197).collect();
        out.push('…');
        out
    } else {
        trimmed.to_string()
    }
}

fn detect_blue_cyan_trust_gradient(html: &str) -> Option<String> {
    for m in LINEAR_GRADIENT_RE.find_iter(html) {
        let grad = m.as_str().to_lowercase();
        let has_blue = TRUST_GRADIENT_BLUE_HEXES.iter().any(|h| grad.contains(h)) || BLUE_WORD_RE.is_match(&grad);
        let has_cyan = TRUST_GRADIENT_CYAN_HEXES.iter().any(|h| grad.contains(h)) || CYAN_WORD_RE.is_match(&grad);
        if has_blue && has_cyan {
            return Some(m.as_str().to_string());
        }
    }
    None
}

fn has_adequate_uppercase_tracking(body: &str, scopes: &[CssTokenScopeData]) -> bool {
    let themes = build_resolved_themes(scopes);
    for theme_map in themes {
        let resolved = resolve_css_vars(body, &theme_map);
        if !is_resolved_tracking_adequate(&resolved) {
            return false;
        }
    }
    true
}

fn is_resolved_tracking_adequate(body: &str) -> bool {
    let decls = parse_declarations(body);
    let Some(ls) = find_last_decl(&decls, "letter-spacing") else {
        return false;
    };
    let Some(ls_match) = TRACKING_VALUE_RE.captures(&ls.value) else {
        return false;
    };
    let Some(v) = ls_match.get(1).and_then(|m| m.as_str().parse::<f64>().ok()) else {
        return false;
    };
    let unit = ls_match.get(2).map(|m| m.as_str().to_ascii_lowercase()).unwrap_or_default();
    if unit == "em" {
        return v >= 0.06;
    }
    let tracking_px = if unit == "rem" { v * ROOT_FONT_PX } else { v };
    if let Some(fs_px) = resolve_font_size_px(&decls) {
        return fs_px > 0.0 && tracking_px >= fs_px * 0.06;
    }
    if decls.iter().any(|d| d.prop == "font-size") {
        return false;
    }
    tracking_px >= 1.0
}

fn build_resolved_themes(scopes: &[CssTokenScopeData]) -> Vec<HashMap<String, String>> {
    let mut theme_keys: Vec<String> = vec!["default".into()];
    for scope in scopes {
        for key in &scope.theme_keys {
            if !theme_keys.contains(key) {
                theme_keys.push(key.clone());
            }
        }
    }
    let mut themes: Vec<(String, HashMap<String, String>)> =
        theme_keys.into_iter().map(|k| (k, HashMap::new())).collect();
    for scope in scopes {
        if scope.is_default {
            for (_, map) in themes.iter_mut() {
                for (k, v) in &scope.tokens {
                    map.insert(k.clone(), v.clone());
                }
            }
        } else {
            for theme_key in &scope.theme_keys {
                if let Some((_, map)) = themes.iter_mut().find(|(k, _)| k == theme_key) {
                    for (k, v) in &scope.tokens {
                        map.insert(k.clone(), v.clone());
                    }
                }
            }
        }
    }
    themes.into_iter().map(|(_, map)| map).collect()
}

fn is_bare_global_selector(s: &str) -> bool {
    BARE_GLOBAL_SELECTOR_RE.is_match(s)
}

fn find_last_decl<'a>(decls: &'a [CssDeclaration], prop: &str) -> Option<&'a CssDeclaration> {
    decls.iter().rev().find(|d| d.prop == prop)
}

fn parse_declarations(body: &str) -> Vec<CssDeclaration> {
    let mut out = Vec::new();
    for raw in body.split(';') {
        let Some(idx) = raw.find(':') else {
            continue;
        };
        let prop = raw[..idx].trim().to_ascii_lowercase();
        if prop.is_empty() || prop.starts_with("--") {
            continue;
        }
        let value = raw[idx + 1..].trim();
        if value.is_empty() {
            continue;
        }
        out.push(CssDeclaration { prop, value: value.to_string() });
    }
    out
}

fn resolve_font_size_px(decls: &[CssDeclaration]) -> Option<f64> {
    let fs = find_last_decl(decls, "font-size")?;
    let m = FONT_SIZE_VALUE_RE.captures(&fs.value)?;
    let v = m.get(1)?.as_str().parse::<f64>().ok()?;
    let unit = m.get(2)?.as_str().to_ascii_lowercase();
    Some(if unit == "rem" { v * ROOT_FONT_PX } else { v })
}

fn extract_css_tokens(html: &str) -> Vec<CssTokenScopeData> {
    let mut scopes = Vec::new();
    for style_match in STYLE_BLOCK_RE.captures_iter(html) {
        let raw_css = style_match.get(1).map(|m| m.as_str()).unwrap_or_default();
        let css = CSS_COMMENT_RE.replace_all(raw_css, "");
        for m in CSS_RULE_RE.captures_iter(&css) {
            let sel = m.get(1).map(|m| m.as_str()).unwrap_or_default().trim();
            if !selector_list_is_global_theme_scope(sel) {
                continue;
            }
            let selectors: Vec<String> = sel
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let is_default = selectors.iter().any(|s| is_bare_global_selector(s));
            let theme_keys: HashSet<String> = selectors
                .iter()
                .filter(|s| !is_bare_global_selector(s))
                .cloned()
                .collect();
            let body = m.get(2).map(|m| m.as_str()).unwrap_or_default();
            let mut tokens = HashMap::new();
            for decl in body.split(';').map(|d| d.trim()).filter(|d| !d.is_empty()) {
                if let Some(dm) = TOKEN_DECL_RE.captures(decl) {
                    if let (Some(name), Some(value)) = (dm.get(1), dm.get(2)) {
                        tokens.insert(name.as_str().to_string(), value.as_str().trim().to_string());
                    }
                }
            }
            if tokens.is_empty() {
                continue;
            }
            scopes.push(CssTokenScopeData { tokens, is_default, theme_keys });
        }
    }
    scopes
}

fn resolve_css_vars(body: &str, tokens: &HashMap<String, String>) -> String {
    let mut out = body.to_string();
    for _ in 0..VAR_RESOLVE_MAX_DEPTH {
        let next = VAR_RE
            .replace_all(&out, |caps: &Captures| -> String {
                let full = caps.get(0).map(|m| m.as_str()).unwrap_or_default();
                let name = caps.get(1).map(|m| m.as_str()).unwrap_or_default();
                if let Some(v) = tokens.get(name) {
                    return v.clone();
                }
                if let Some(fallback) = caps.get(2) {
                    return fallback.as_str().trim().to_string();
                }
                full.to_string()
            })
            .into_owned();
        if next == out {
            break;
        }
        out = next;
    }
    out
}

fn strip_token_blocks(input: &str) -> String {
    STRIP_STYLE_RE
        .replace_all(input, |caps: &Captures| -> String {
            let open = caps.get(1).map(|m| m.as_str()).unwrap_or_default();
            let css = caps.get(2).map(|m| m.as_str()).unwrap_or_default();
            let close = caps.get(3).map(|m| m.as_str()).unwrap_or_default();
            format!("{open}{}{close}", strip_token_blocks_from_css(css))
        })
        .into_owned()
}

fn strip_token_blocks_from_css(css: &str) -> String {
    let cleaned = CSS_COMMENT_RE.replace_all(css, "");
    CSS_RULE_RE
        .replace_all(&cleaned, |caps: &Captures| -> String {
            let full = caps.get(0).map(|m| m.as_str()).unwrap_or_default();
            let selector = caps.get(1).map(|m| m.as_str()).unwrap_or_default().trim();
            if !selector_list_is_global_theme_scope(selector) {
                return full.to_string();
            }
            let body = caps.get(2).map(|m| m.as_str()).unwrap_or_default();
            let decls: Vec<&str> = body.split(';').map(|d| d.trim()).filter(|d| !d.is_empty()).collect();
            if decls.is_empty() {
                return full.to_string();
            }
            let token_shaped = decls.iter().all(|d| is_token_shaped_declaration(d));
            if !token_shaped {
                return full.to_string();
            }
            if decls.iter().any(|d| declaration_launders_indigo(d)) {
                return full.to_string();
            }
            String::new()
        })
        .into_owned()
}

fn declaration_launders_indigo(decl: &str) -> bool {
    let Some(m) = TOKEN_DECL_RE.captures(decl) else {
        return false;
    };
    let Some(name) = m.get(1) else {
        return false;
    };
    let Some(value) = m.get(2) else {
        return false;
    };
    if name.as_str().eq_ignore_ascii_case("--accent") {
        return false;
    }
    let value = value.as_str().to_lowercase();
    AI_DEFAULT_INDIGO.iter().any(|hex| value.contains(hex))
}

fn is_token_shaped_declaration(decl: &str) -> bool {
    TOKEN_SHAPE_RE.is_match(decl) || COLOR_SCHEME_RE.is_match(decl)
}

fn selector_list_is_global_theme_scope(selector: &str) -> bool {
    let parts: Vec<&str> = selector
        .split(',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    !parts.is_empty() && parts.iter().all(|s| is_global_theme_scope_selector(s))
}

fn is_global_theme_scope_selector(s: &str) -> bool {
    if let Some(tag_attr) = GLOBAL_SELECTOR_RE.captures(s) {
        match tag_attr.get(2) {
            None => return true,
            Some(attr) => {
                return GLOBAL_THEME_ATTRIBUTES
                    .iter()
                    .any(|a| attr.as_str().eq_ignore_ascii_case(a));
            }
        }
    }
    if let Some(bare_attr) = BARE_ATTR_SELECTOR_RE.captures(s) {
        if let Some(attr) = bare_attr.get(1) {
            return GLOBAL_THEME_ATTRIBUTES
                .iter()
                .any(|a| attr.as_str().eq_ignore_ascii_case(a));
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(findings: &[LintFinding]) -> Vec<&str> {
        findings.iter().map(|f| f.id.as_str()).collect()
    }

    fn required<'a>(findings: &'a [LintFinding], id: &str) -> &'a LintFinding {
        findings
            .iter()
            .find(|f| f.id == id)
            .unwrap_or_else(|| panic!("expected lint finding {id}, got {:?}", ids(findings)))
    }

    #[test]
    fn empty_or_non_artifact_html_has_no_findings() {
        assert!(lint_artifact("").is_empty());
        assert!(lint_artifact("just some text").is_empty());
    }

    #[test]
    fn flags_purple_gradient_hex_and_keyword_without_duplicate() {
        let hex = lint_artifact(r#"<div style="background: linear-gradient(90deg, #8b5cf6, #ec4899)">Hi</div>"#);
        let hit = required(&hex, "purple-gradient");
        assert_eq!(hit.severity, LintSeverity::P0);
        assert!(hit.snippet.as_deref().unwrap().contains("linear-gradient"));

        let keyword = lint_artifact(r#"<div style="background: linear-gradient(90deg, purple, pink)">Hi</div>"#);
        assert!(keyword.iter().any(|f| f.id == "purple-gradient"));
        assert!(keyword.iter().all(|f| f.id != "ai-default-indigo"));
        assert!(keyword.iter().all(|f| f.id != "trust-gradient"));
    }

    #[test]
    fn flags_blue_cyan_trust_gradient_but_not_blue_only() {
        let hit = lint_artifact(r#"<div style="background: linear-gradient(90deg, #3b82f6, #06b6d4)">Hi</div>"#);
        assert_eq!(required(&hit, "trust-gradient").severity, LintSeverity::P0);

        let words = lint_artifact(r#"<div style="background: linear-gradient(90deg, blue, cyan)">Hi</div>"#);
        assert!(words.iter().any(|f| f.id == "trust-gradient"));

        let blue_only = lint_artifact(r#"<div style="background: linear-gradient(90deg, #3b82f6, #1e40af)">Hi</div>"#);
        assert!(blue_only.iter().all(|f| f.id != "trust-gradient"));
    }

    #[test]
    fn flags_solid_ai_default_indigo_except_theme_token_blocks() {
        let direct = lint_artifact(r#"<style>.cta { background: #6366f1; }</style>"#);
        assert_eq!(required(&direct, "ai-default-indigo").severity, LintSeverity::P0);

        for hex in ["#6366f1", "#4f46e5", "#4338ca", "#3730a3", "#8b5cf6", "#7c3aed", "#a855f7"] {
            let html = format!(r#"<div style="background: {hex}">Hi</div>"#);
            assert!(lint_artifact(&html).iter().any(|f| f.id == "ai-default-indigo"), "expected indigo for {hex}");
        }

        for html in [
            r#"<style>:root { --accent: #6366f1; --bg: #fff; } .cta { background: var(--accent); }</style>"#,
            r#"<style>:root[data-theme="dark"] { --accent: #6366f1; }</style>"#,
            r#"<style>:root, [data-theme="light"] { --accent: #6366f1; }</style>"#,
            r#"<style>[data-color-scheme="dark"] { --accent: #6366f1; }</style>"#,
            r#"<style>:root { /* brand accent */ --accent: #6366f1; }</style>"#,
            r#"<style>@media (prefers-color-scheme: dark) { :root { --accent: #6366f1; } }</style>"#,
            r#"<style>:root { color-scheme: light; --accent: #6366f1; }</style>"#,
        ] {
            assert!(lint_artifact(html).iter().all(|f| f.id != "ai-default-indigo"), "should exempt: {html}");
        }

        for html in [
            r#"<style>.cta { --cta-bg: #6366f1; }</style>"#,
            r#"<style>:root { background: #6366f1; }</style>"#,
            r#"<style>:root, .cta { --cta-bg: #6366f1; }</style>"#,
            r#"<style>[data-variant="primary"] { --button-bg: #6366f1; }</style>"#,
            r#"<style>:root[data-variant="primary"] { --button-bg: #6366f1; }</style>"#,
            r#"<style>:root { --primary: #6366f1; }</style>"#,
            r#"<style>@media (prefers-color-scheme: dark) { :root { --primary: #6366f1; } }</style>"#,
        ] {
            assert!(lint_artifact(html).iter().any(|f| f.id == "ai-default-indigo"), "should flag: {html}");
        }
    }

    #[test]
    fn flags_emoji_only_in_structural_context() {
        let icon = lint_artifact(r#"<h2>✨ Launch faster</h2>"#);
        assert_eq!(required(&icon, "emoji-icon").severity, LintSeverity::P0);

        let prose = lint_artifact(r#"<p>We ✨ like this</p>"#);
        assert!(prose.iter().all(|f| f.id != "emoji-icon"));
    }

    #[test]
    fn flags_left_accent_card_sans_display_metrics_filler_and_scroll() {
        let left = lint_artifact(r#"<style>.card { border-left: 4px solid #f00; border-radius: 12px; }</style>"#);
        assert!(left.iter().any(|f| f.id == "left-accent-card"));

        let sans = lint_artifact(r#"<style>h1 { font-family: Inter, sans-serif; }</style>"#);
        assert!(sans.iter().any(|f| f.id == "sans-display"));

        let metric = lint_artifact(r#"<p>10× faster than before</p>"#);
        assert!(metric.iter().any(|f| f.id == "invented-metric"));

        let filler = lint_artifact(r#"<p>Lorem ipsum dolor sit amet</p>"#);
        assert!(filler.iter().any(|f| f.id == "filler-copy"));

        let scroll = lint_artifact(r#"<script>el.scrollIntoView({ behavior: "smooth" });</script>"#);
        assert!(scroll.iter().any(|f| f.id == "scroll-into-view"));
    }

    #[test]
    fn uppercase_tracking_checks_em_px_rem_cascade_and_tokens() {
        let fail = |html: &str| {
            assert!(
                lint_artifact(html).iter().any(|f| f.id == "all-caps-no-tracking"),
                "expected all-caps finding for {html}"
            );
        };
        let pass = |html: &str| {
            assert!(
                lint_artifact(html).iter().all(|f| f.id != "all-caps-no-tracking"),
                "unexpected all-caps finding for {html}"
            );
        };

        fail(r#"<style>.eyebrow { text-transform: uppercase; font-size: 12px; }</style>"#);
        fail(r#"<style>.eyebrow { text-transform: uppercase; letter-spacing: 0.02em; }</style>"#);
        pass(r#"<style>.eyebrow { text-transform: uppercase; letter-spacing: 0.08em; }</style>"#);
        pass(r#"<style>.eyebrow { text-transform: uppercase; letter-spacing: 2px; }</style>"#);
        pass(r#"<style>.eyebrow { font-size: 12px; text-transform: uppercase; letter-spacing: 1px; }</style>"#);
        fail(r#"<style>.badge { font-size: 14px; text-transform: uppercase; letter-spacing: 0.5px; }</style>"#);
        fail(r#"<style>.display { font-size: 48px; text-transform: uppercase; letter-spacing: 0.06rem; }</style>"#);
        pass(r#"<style>.display { font-size: 48px; text-transform: uppercase; letter-spacing: 0.18rem; }</style>"#);
        fail(r#"<style>.display { font-size: 3rem; text-transform: uppercase; letter-spacing: 1px; }</style>"#);
        pass(r#"<span style="text-transform: uppercase; letter-spacing: 0.08em">NEW</span>"#);
        fail(r#"<span style="text-transform: uppercase">NEW</span>"#);
        fail(r#"<span style="text-transform: uppercase; --letter-spacing: 0.08em">NEW</span>"#);
        fail(r#"<style>.eyebrow { text-transform: uppercase; letter-spacing: 0.08em; letter-spacing: 0.02em; }</style>"#);
        pass(r#"<style>.eyebrow { text-transform: uppercase; letter-spacing: 0.02em; letter-spacing: 0.08em; }</style>"#);
        fail(r#"<style>@media (min-width: 768px) { .display { font-size: 48px; text-transform: uppercase; letter-spacing: 1px; } }</style>"#);
        pass(r#"<style>/* .eyebrow { text-transform: uppercase; } */ .eyebrow { font-size: 12px; }</style>"#);

        // token resolution, fallback, cross-theme conservatism, same-scope override
        pass(r#"<style>:root { --caps-tracking: 0.08em; } .eyebrow { text-transform: uppercase; letter-spacing: var(--caps-tracking); }</style>"#);
        fail(r#"<style>:root { --caps-tracking: 0.02em; } .eyebrow { text-transform: uppercase; letter-spacing: var(--caps-tracking); }</style>"#);
        pass(r#"<style>.eyebrow { text-transform: uppercase; letter-spacing: var(--caps-tracking, 0.08em); }</style>"#);
        fail(r#"<style>:root { --caps-tracking: 0.02em; } [data-theme="dark"] { --caps-tracking: 0.08em; } .eyebrow { text-transform: uppercase; letter-spacing: var(--caps-tracking); }</style>"#);
        pass(r#"<style>:root { --caps-tracking: 0.02em; --caps-tracking: 0.08em; } .eyebrow { text-transform: uppercase; letter-spacing: var(--caps-tracking); }</style>"#);
        pass(r#"<style>:root { --caps-tracking: 1px; --display-size: 16px; } [data-theme="dark"] { --caps-tracking: 3px; --display-size: 48px; } .display { font-size: var(--display-size); text-transform: uppercase; letter-spacing: var(--caps-tracking); }</style>"#);
        fail(r#"<style>:root { --caps-tracking: 1px; --display-size: 48px; } [data-theme="dark"] { --caps-tracking: 3px; --display-size: 48px; } .display { font-size: var(--display-size); text-transform: uppercase; letter-spacing: var(--caps-tracking); }</style>"#);
    }

    #[test]
    fn flags_external_images_raw_hex_and_accent_overuse() {
        let img = lint_artifact(r#"<img src="https://images.unsplash.com/photo-1" alt="">"#);
        assert!(img.iter().any(|f| f.id == "external-image"));

        let hexes: String = (0..13).map(|i| format!("#{:06x} ", i + 1)).collect();
        let raw = lint_artifact(&format!("<style>:root {{ --bg: #fff; }} .x {{ color: {hexes}; }}</style>"));
        let hit = required(&raw, "raw-hex");
        assert_eq!(hit.severity, LintSeverity::P1);
        assert!(hit.message.contains("13 raw hex"));

        let uses = r#"<i style="color:var(--accent)"></i>"#.repeat(7);
        let accent = lint_artifact(&uses);
        assert!(accent.iter().any(|f| f.id == "accent-overuse"));
    }

    #[test]
    fn flags_missing_section_anchor_and_slide_rhythm() {
        let sections = lint_artifact(r#"<section><h1>A</h1></section><section data-od-id="b"><h1>B</h1></section>"#);
        let hit = required(&sections, "missing-section-anchor");
        assert_eq!(hit.severity, LintSeverity::P2);
        assert!(hit.message.contains("1 of 2"));

        let slides = lint_artifact(
            r#"<section class="slide dark"></section><section class="slide dark"></section><section class="slide dark"></section>"#,
        );
        assert!(slides.iter().any(|f| f.id == "slide-rhythm"));
        assert!(slides.iter().all(|f| f.id != "slide-theme-missing"));

        let missing_theme = lint_artifact(r#"<section class="slide"></section>"#);
        assert!(missing_theme.iter().any(|f| f.id == "slide-theme-missing"));
    }

    #[test]
    fn flags_container_wrapper_and_missing_component_anchors() {
        let wrapped = lint_artifact(
            r#"<section class="section" data-od-id="stats"><div class="container"><div class="stat">A</div></div></section>"#,
        );
        let hit = required(&wrapped, "container-wrapper");
        assert_eq!(hit.severity, LintSeverity::P2);
        assert!(hit.snippet.as_deref().unwrap().contains("class=\"container\""));

        let anchored_section = lint_artifact(
            r#"<section class="section container" data-od-id="stats"><div class="stat">A</div></section>"#,
        );
        assert!(anchored_section.iter().all(|f| f.id != "container-wrapper"));
        let missing = required(&anchored_section, "missing-component-anchor");
        assert_eq!(missing.severity, LintSeverity::P2);
        assert!(missing.message.contains("1 data-od-id"));
        assert!(missing.message.contains("1 <section>"));

        let annotated = lint_artifact(
            r#"<section class="section container" data-od-id="stats"><div class="stat" data-od-id="stat-a">A</div></section>"#,
        );
        assert!(annotated
            .iter()
            .all(|f| f.id != "missing-component-anchor" && f.id != "container-wrapper"));
    }

    #[test]
    fn renders_agent_message_with_p0_first_and_counts() {
        let findings = lint_artifact(
            r#"<section><h1 style="font-family: Inter">10× faster</h1><div style="background: #6366f1">x</div></section>"#,
        );
        let message = render_findings_for_agent(&findings);
        assert!(message.starts_with("<artifact-lint>\n"));
        assert!(message.ends_with("</artifact-lint>"));
        assert!(message.contains("P0 (must fix)"));
        assert!(message.contains("index.html"));
        assert!(!message.contains("<artifact>"));
        let first_p0 = message.find("**[P0]").unwrap();
        let first_p2 = message.find("**[P2]").unwrap_or(usize::MAX);
        assert!(first_p0 < first_p2);
        assert!(render_findings_for_agent(&[]).is_empty());
    }
}

//! 设计系统项目与包（Phase 4）。
//!
//! 对齐 OpenDesign 的核心链路：
//! - 本地代码证据采集（有界文件选择、快照、`context/local-code/*.md`、`context/source-context.md`）；
//! - 设计系统包记录（创建页字段、导入模式、与项目绑定）；
//! - 生成提示词（先证据后 DESIGN.md / README / SKILL / preview / ui_kits / assets/fonts）；
//! - 生成后包审计（必需文件、最小篇幅、证据与资产/字体保留、清单同步）；
//! - 每轮按固定顺序把激活的设计系统注入原型提示词（`USAGE.md` → `DESIGN.md` → import mode
//!   → `tokens.css` 原文 → 组件清单/fixture → 富文件索引）。

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::daemon::project_workspace_path_for;
use crate::storage::Database;

pub const DEFAULT_LOCAL_CONTEXT_MAX_FILES: usize = 64;
pub const MAX_LOCAL_CONTEXT_FILES: usize = 120;
pub const MAX_CONTEXT_FILE_BYTES: usize = 120_000;
pub const MAX_CONTEXT_ASSET_BYTES: usize = 1_500_000;
const MAX_EXCERPT_CHARS: usize = 2_400;
const MAX_SOURCE_EXAMPLES: usize = 8;
const MAX_COMPONENT_MANIFEST_ITEMS: usize = 120;
const MAX_PULL_INDEX_ITEMS: usize = 300;

const LOCAL_CODE_ROOT: &str = "context/local-code";
const SOURCE_CONTEXT_MANIFEST: &str = "context/source-context.md";

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn regex_match(pattern: &str, value: &str) -> bool {
    Regex::new(pattern).map(|re| re.is_match(value)).unwrap_or(false)
}

fn clean_opt(value: Option<String>) -> Option<String> {
    value
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
}

fn clean_list(values: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if !trimmed.is_empty() && !out.iter().any(|item| item == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn parse_json_list(raw: Option<String>) -> Vec<String> {
    raw.and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok())
        .unwrap_or_default()
}

fn to_json_list(values: &[String]) -> String {
    serde_json::to_string(values).unwrap_or_else(|_| "[]".to_string())
}

fn safe_segment(value: &str) -> String {
    let cleaned: String = value
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-').trim_matches('.');
    if trimmed.is_empty() {
        "local-source".to_string()
    } else {
        trimmed.to_string()
    }
}

fn safe_repo_relative_path(repo_path: &str) -> Option<String> {
    let parts: Vec<String> = repo_path
        .split(['/', '\\'])
        .filter(|segment| !segment.is_empty() && *segment != "." && *segment != "..")
        .map(safe_segment)
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn relative_display(path: &Path, workspace: &Path) -> String {
    path.strip_prefix(workspace)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn truncate_chars(value: &str, max: usize) -> String {
    let mut out: String = value.chars().take(max).collect();
    if value.chars().count() > max {
        out.push_str("\n...");
    }
    out
}

fn file_ext_lower(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

// ───────────────────────── 数据模型与持久化 ─────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemRecord {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub status: String,
    pub import_mode: String,
    pub company: Option<String>,
    pub notes: Option<String>,
    pub source_urls: Vec<String>,
    pub github_urls: Vec<String>,
    pub figma_urls: Vec<String>,
    pub code_folders: Vec<String>,
    pub asset_files: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemInput {
    pub project_id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub company: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub source_urls: Vec<String>,
    #[serde(default)]
    pub github_urls: Vec<String>,
    #[serde(default)]
    pub figma_urls: Vec<String>,
    #[serde(default)]
    pub code_folders: Vec<String>,
    #[serde(default)]
    pub asset_files: Vec<String>,
    #[serde(default)]
    pub import_mode: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemPatch {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub import_mode: Option<String>,
    #[serde(default)]
    pub company: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub source_urls: Option<Vec<String>>,
    #[serde(default)]
    pub github_urls: Option<Vec<String>>,
    #[serde(default)]
    pub figma_urls: Option<Vec<String>>,
    #[serde(default)]
    pub code_folders: Option<Vec<String>>,
    #[serde(default)]
    pub asset_files: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceCollectionReport {
    pub source_path: String,
    pub source_name: String,
    pub evidence_path: String,
    pub snapshot_count: usize,
    pub materialized_files: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemCreationResult {
    pub system: DesignSystemRecord,
    pub creation_prompt: String,
    pub evidence: Vec<EvidenceCollectionReport>,
    pub manifest_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditIssue {
    pub severity: String,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemAudit {
    pub ok: bool,
    pub project_path: String,
    pub files_inspected: usize,
    pub errors: Vec<AuditIssue>,
    pub warnings: Vec<AuditIssue>,
}

impl DesignSystemAudit {
    fn push(&mut self, severity: &str, code: &str, message: impl Into<String>, path: Option<&str>) {
        let issue = AuditIssue {
            severity: severity.to_string(),
            code: code.to_string(),
            message: message.into(),
            path: path.map(str::to_string),
        };
        if severity == "error" {
            self.errors.push(issue);
        } else {
            self.warnings.push(issue);
        }
    }
}

const DESIGN_SYSTEM_COLUMNS: &str = "id, project_id, name, status, import_mode, company, notes, source_urls_json, github_urls_json, figma_urls_json, code_folders_json, asset_files_json, created_at, updated_at";

fn row_to_record(row: &rusqlite::Row) -> rusqlite::Result<DesignSystemRecord> {
    Ok(DesignSystemRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        status: row.get(3)?,
        import_mode: row.get(4)?,
        company: row.get(5)?,
        notes: row.get(6)?,
        source_urls: parse_json_list(row.get(7)?),
        github_urls: parse_json_list(row.get(8)?),
        figma_urls: parse_json_list(row.get(9)?),
        code_folders: parse_json_list(row.get(10)?),
        asset_files: parse_json_list(row.get(11)?),
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

fn normalize_import_mode(value: Option<&str>) -> Result<String, String> {
    let mode = value.unwrap_or("").trim().to_ascii_lowercase();
    match mode.as_str() {
        "" | "normalized" => Ok("normalized".to_string()),
        "hybrid" => Ok("hybrid".to_string()),
        "verbatim" => Ok("verbatim".to_string()),
        other => Err(format!("不支持的设计系统导入模式：{other}（可选：normalized、hybrid、verbatim）")),
    }
}

fn normalize_status(value: &str) -> Result<String, String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "draft" => Ok("draft".to_string()),
        "published" => Ok("published".to_string()),
        other => Err(format!("不支持的设计系统状态：{other}（可选：draft、published）")),
    }
}

fn infer_design_system_title(name: Option<&str>, company: Option<&str>, source_urls: &[String]) -> String {
    let explicit = name.map(str::trim).filter(|value| !value.is_empty());
    let base = if let Some(value) = explicit {
        value.to_string()
    } else {
        let company_text = company.unwrap_or("").trim();
        let first_line = company_text.lines().next().unwrap_or("").trim();
        if !first_line.is_empty() && !first_line.starts_with("http") {
            let before_colon = first_line.split(':').next().unwrap_or(first_line).trim();
            if !before_colon.is_empty() && before_colon.chars().count() <= 48 {
                before_colon.to_string()
            } else {
                first_line.split_whitespace().take(4).collect::<Vec<_>>().join(" ")
            }
        } else if let Some(url) = source_urls.first() {
            infer_title_from_url(url)
        } else {
            "Product".to_string()
        }
    };
    let clean: String = base.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean = if clean.is_empty() { "Product".to_string() } else { clean };
    if clean.to_ascii_lowercase().ends_with("design system") {
        clean
    } else {
        format!("{clean} Design System")
    }
}

fn infer_title_from_url(url: &str) -> String {
    let without_scheme = url.trim().trim_start_matches("https://").trim_start_matches("http://");
    let host = without_scheme.split('/').next().unwrap_or("").trim_start_matches("www.");
    if host.is_empty() {
        return "Product".to_string();
    }
    let label = host.split('.').next().unwrap_or(host);
    if label.is_empty() || label.eq_ignore_ascii_case("localhost") {
        "Product".to_string()
    } else {
        let mut chars = label.chars();
        match chars.next() {
            Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
            None => "Product".to_string(),
        }
    }
}

fn get_record(conn: &Connection, id: &str) -> Result<Option<DesignSystemRecord>, String> {
    conn.query_row(
        &format!("SELECT {DESIGN_SYSTEM_COLUMNS} FROM design_systems WHERE id = ?1"),
        params![id],
        row_to_record,
    )
    .optional()
    .map_err(|err| format!("读取设计系统失败：{err}"))
}

fn list_records(conn: &Connection, workspace_id: &str) -> Result<Vec<DesignSystemRecord>, String> {
    // 设计系统通过所属项目归属工作空间；列表严格按 workspace 过滤
    let columns = DESIGN_SYSTEM_COLUMNS
        .split(", ")
        .map(|column| format!("ds.{column}"))
        .collect::<Vec<_>>()
        .join(", ");
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {columns}
               FROM design_systems ds
               JOIN projects p ON p.id = ds.project_id
              WHERE p.workspace_id = ?1
              ORDER BY ds.updated_at DESC, ds.id ASC"
        ))
        .map_err(|err| format!("读取设计系统失败：{err}"))?;
    let rows = stmt
        .query_map(params![workspace_id], row_to_record)
        .map_err(|err| format!("读取设计系统失败：{err}"))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|err| format!("读取设计系统失败：{err}"))
}

fn project_exists(conn: &Connection, project_id: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT 1 FROM projects WHERE id = ?1",
        params![project_id],
        |row| row.get::<_, i64>(0),
    )
    .optional()
    .map(|row| row.is_some())
    .map_err(|err| format!("读取项目失败：{err}"))
}

fn workspace_for_design_project(app: &AppHandle, conn: &Connection, record: &DesignSystemRecord) -> Result<PathBuf, String> {
    let workspace = project_workspace_path_for(app, conn, &record.project_id)?;
    fs::create_dir_all(&workspace)
        .map_err(|err| format!("创建设计系统工作区失败（{}）：{err}", workspace.display()))?;
    Ok(workspace)
}

// ───────────────────────── 本地代码证据采集 ─────────────────────────

fn is_binary_design_asset_path(normalized: &str) -> bool {
    regex_match(r"\.(svg|png|jpe?g|webp|ico|ttf|otf|woff2?)$", normalized)
}

fn is_text_snapshot_path(normalized: &str) -> bool {
    regex_match(
        r"\.(css|scss|less|tsx|ts|jsx|js|mjs|cjs|md|mdx|json|jsonc|svg|txt|rst|yaml|yml|toml|xml|swift|kt|kts|java|scala|go|rs|rb|py|php|cs|dart|vue|svelte|astro|ex|exs|elm|c|cc|cpp|cxx|h|hpp|hh|m|mm)$",
        normalized,
    )
}

fn is_design_asset_directory(normalized: &str) -> bool {
    regex_match(r"(^|/)(assets?|public|resources|build|fonts?)/$", normalized)
        || regex_match(r"(^|/)src/renderer/src/assets/", normalized)
}

fn is_design_asset_path(normalized: &str) -> bool {
    regex_match(
        r"(^|/)(assets?|public|resources|build|fonts?)/.*(logo|icon|avatar|tray|brand|wordmark|mark|font|ubuntu)[^/]*\.(svg|png|jpe?g|webp|ico|ttf|otf|woff2?)$",
        normalized,
    ) || regex_match(
        r"(^|/)src/renderer/src/assets/.*\.(svg|png|jpe?g|webp|ico|ttf|otf|woff2?)$",
        normalized,
    )
}

pub fn should_skip_repo_path(normalized_path: &str) -> bool {
    if is_design_asset_directory(normalized_path) || is_design_asset_path(normalized_path) {
        return false;
    }
    if regex_match(r"(^|/)\.(vscode|zed|idea|fleet|zenflow|github|husky|gradle|vs|turbo|cache|devcontainer|mainline)/", normalized_path) {
        return true;
    }
    regex_match(
        r"(^|/)(node_modules|vendor|dist|build|coverage|\.next|\.nuxt|\.git|out|target|storybook-static)/",
        normalized_path,
    ) || regex_match(r"(^|/)(package-lock\.json|pnpm-lock\.ya?ml|yarn\.lock|bun\.lockb)$", normalized_path)
        || regex_match(r"(^|/)(__tests__|__snapshots__|test|tests)/", normalized_path)
        || regex_match(r"\.(test|spec|bench)\.(tsx|ts|jsx|js)$", normalized_path)
        || regex_match(r"\.(gif|avif|mp4|mov|zip|tar|gz|pdf)$", normalized_path)
        || (is_binary_design_asset_path(normalized_path) && !is_design_asset_path(normalized_path))
}

pub fn score_design_file(repo_path: &str) -> i32 {
    let normalized = repo_path.to_ascii_lowercase();
    if should_skip_repo_path(&normalized) {
        return -1;
    }
    let mut score = 0;
    if regex_match(
        r"(^|/)(color|colors|colour|colours|theme|themes|palette|palettes|typography|type|fonts?|spacing|sizing|metrics|dimens|tokens?|designsystem|design-?system|design|styles?|styling|appearance|brand|branding)[a-z0-9_]*\.(swift|kt|kts|java|dart|scala|cs|m|mm)$",
        &normalized,
    ) {
        score += 95;
    }
    if regex_match(r"\.(swift|kt|kts|java|scala|go|rs|rb|py|php|cs|dart|vue|svelte|astro|ex|exs|elm|c|cc|cpp|cxx|h|hpp|hh|m|mm)$", &normalized) {
        score += 40;
    }
    if regex_match(r"(^|/)readme\.(md|mdx|txt|rst)$", &normalized) {
        score += 100;
    }
    if regex_match(r"(^|/)package\.json$", &normalized) {
        score += 95;
    }
    if regex_match(
        r"(^|/)(tailwind|theme|themes?|themeprovider|antdprovider|tokens?|colors?|typography|design-system|design|constant|constants|env|style|styles)\.(config\.)?(ts|tsx|js|jsx|json|css|scss|less|md)$",
        &normalized,
    ) {
        score += 95;
    }
    if regex_match(r"(^|/)(globals?|index|style|styles|app|root)\.(css|scss|less)$", &normalized) {
        score += 88;
    }
    if regex_match(r"^(build|assets?|public|resources)/(cherry[-_])?(logo|icon|tray[_-]?icon|avatar|wordmark|brand|mark)[^/]*\.(svg|png|jpe?g|webp|ico)$", &normalized) {
        score += 150;
    }
    if regex_match(r"^(fonts?|assets?/fonts?|public/fonts?|resources/fonts?)/.*\.(ttf|otf|woff2?)$", &normalized) {
        score += 145;
    }
    if regex_match(r"/assets/fonts/.*\.(ttf|otf|woff2?|css)$", &normalized) {
        score += 145;
    }
    if regex_match(r"(^|/)(build|assets?|public|resources|fonts?)/.*(logo|icon|avatar|tray|brand|wordmark|mark)[^/]*\.(svg|png|jpe?g|webp|ico)$", &normalized) {
        score += 86;
    }
    if regex_match(r"(^|/)(build|assets?|public|resources|fonts?)/.*\.(ttf|otf|woff2?)$", &normalized) {
        score += 84;
    }
    if regex_match(r"/(context|providers?|theme|styles?|config|utils?)/", &normalized) {
        score += 70;
    }
    if regex_match(r"/(app|layout|shell|navbar|sidebar|home|chat|settings|inputbar|assistants?|topics?)/", &normalized) {
        score += 68;
    }
    if regex_match(r"/(components?|ui|design-system|primitives?)/", &normalized) {
        score += 65;
    }
    if regex_match(
        r"(button|card|dialog|modal|input|form|nav|navbar|sidebar|table|badge|avatar|toast|menu|tabs|layout|shell|composer|message|assistant|model|provider|settings)\.(tsx|ts|jsx|js|css|scss)$",
        &normalized,
    ) {
        score += 58;
    }
    if regex_match(r"/components/app/(navbar|sidebar)\.(tsx|ts|jsx|js|css|scss)$", &normalized) {
        score += 150;
    }
    if regex_match(r"/pages/home/(homepage|chat|navbar)\.(tsx|ts|jsx|js)$", &normalized) {
        score += 155;
    }
    if regex_match(
        r"/pages/home/(inputbar|messages|tabs)/(inputbar|inputbarcore|messages|message|messagegroup|messagecontent|assistantlist|assistantitem|assistantstab|topicstab|index)\.(tsx|ts|jsx|js)$",
        &normalized,
    ) {
        score += 145;
    }
    if regex_match(r"/pages/home/tabs/components/(assistantlist|assistantitem|topics?)\.(tsx|ts|jsx|js)$", &normalized) {
        score += 90;
    }
    if regex_match(r"/pages/home/inputbar/(components/inputbarcore|sendmessagebutton|attachmentpreview)\.(tsx|ts|jsx|js)$", &normalized) {
        score += 80;
    }
    if regex_match(r"/pages/home/components/chatnavbar/(index|chatnavbarcontent/index|chatnavbarcontent/topiccontent)\.(tsx|ts|jsx|js)$", &normalized) {
        score += 115;
    }
    if regex_match(r"(^|/)(app|pages|src)/(layout|page|app|index|main)\.(tsx|ts|jsx|js|css)$", &normalized) {
        score += 45;
    }
    if is_design_asset_path(&normalized) {
        score += 42;
    }
    if regex_match(r"\.(css|scss|less|tsx|ts|jsx|js|md|mdx|json|svg)$", &normalized) {
        score += 10;
    }
    if is_binary_design_asset_path(&normalized) {
        score += 6;
    }
    if regex_match(r"/pages/home/inputbar/tools/components/", &normalized) {
        score -= 80;
    }
    if regex_match(r"/pages/settings/", &normalized) {
        score -= 120;
    }
    if regex_match(r"/assets/images/providers?/", &normalized) {
        score -= 72;
    }
    score
}

fn preferred_readme_path(paths: &[String]) -> Option<String> {
    let mut matches: Vec<&String> = paths
        .iter()
        .filter(|path| regex_match(r"(^|/)readme\.(md|mdx|txt|rst)$", &path.to_ascii_lowercase()))
        .collect();
    matches.sort_by(|left, right| {
        let left_depth = left.split('/').count();
        let right_depth = right.split('/').count();
        left_depth.cmp(&right_depth).then_with(|| left.cmp(right))
    });
    matches.first().map(|path| (*path).clone())
}

fn select_design_files_with_preferred_readme(paths: &[String], max_files: usize) -> Vec<String> {
    let limit = max_files.clamp(1, MAX_LOCAL_CONTEXT_FILES);
    let mut scored: Vec<(i32, String)> = paths
        .iter()
        .map(|path| (score_design_file(path), path.clone()))
        .filter(|(score, _)| *score > 0)
        .collect();
    scored.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)));
    let mut selected: Vec<String> = scored.into_iter().take(limit).map(|(_, path)| path).collect();
    if let Some(readme) = preferred_readme_path(paths) {
        selected.retain(|path| path != &readme);
        selected.insert(0, readme);
        selected.truncate(limit);
    }
    selected
}

fn list_files_under(root: &Path) -> Result<Vec<String>, String> {
    let root_canon = fs::canonicalize(root)
        .map_err(|err| format!("读取本地目录失败（{}）：{err}", root.display()))?;
    let mut out = Vec::new();
    fn walk(root: &Path, dir: &Path, prefix: &str, out: &mut Vec<String>) -> Result<(), String> {
        let entries = fs::read_dir(dir)
            .map_err(|err| format!("读取目录失败（{}）：{err}", dir.display()))?;
        for entry in entries {
            let entry = entry.map_err(|err| format!("读取目录项失败：{err}"))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let meta = fs::symlink_metadata(&path)
                .map_err(|err| format!("读取文件信息失败（{}）：{err}", path.display()))?;
            if meta.file_type().is_symlink() {
                let target = fs::canonicalize(&path)
                    .map_err(|err| format!("解析符号链接失败（{}）：{err}", path.display()))?;
                if !target.starts_with(root) {
                    return Err(format!("符号链接越界，已停止采集：{rel}"));
                }
                continue;
            }
            if meta.is_dir() {
                let normalized_dir = format!("{}/", rel.to_ascii_lowercase());
                if should_skip_repo_path(&normalized_dir) {
                    continue;
                }
                walk(root, &path, &rel, out)?;
            } else if meta.is_file() {
                let normalized = rel.to_ascii_lowercase();
                if !should_skip_repo_path(&normalized) {
                    out.push(rel);
                }
            }
        }
        Ok(())
    }
    walk(&root_canon, &root_canon, "", &mut out)?;
    out.sort();
    Ok(out)
}

fn list_single_file(source: &Path) -> Result<(PathBuf, String), String> {
    let canon = fs::canonicalize(source)
        .map_err(|err| format!("读取本地文件失败（{}）：{err}", source.display()))?;
    if !canon.is_file() {
        return Err(format!("不是本地文件：{}", source.display()));
    }
    let name = canon.file_name().and_then(|name| name.to_str()).unwrap_or("file").to_string();
    let parent = canon
        .parent()
        .ok_or_else(|| format!("无法定位本地文件所在目录：{}", source.display()))?
        .to_path_buf();
    Ok((parent, name))
}

#[derive(Debug, Clone)]
struct SnapshotFile {
    repo_path: String,
    content: Vec<u8>,
    binary: bool,
    bytes: usize,
    source: &'static str,
    output_path: String,
}

#[derive(Debug, Clone)]
struct ReadmeSnapshot {
    path: String,
    content: String,
}

#[derive(Debug)]
struct LocalEvidence {
    source_path: PathBuf,
    source_name: String,
    tree_paths: Vec<String>,
    readme: Option<ReadmeSnapshot>,
    files: Vec<SnapshotFile>,
    warnings: Vec<String>,
    materialized_files: Vec<String>,
}

fn collect_local_evidence(source_path: &Path, max_files: usize) -> Result<LocalEvidence, String> {
    let resolved = fs::canonicalize(source_path)
        .map_err(|err| format!("无法访问本地代码路径（{}）：{err}", source_path.display()))?;
    let meta = fs::metadata(&resolved)
        .map_err(|err| format!("读取本地代码路径失败（{}）：{err}", resolved.display()))?;
    let (root, paths, source_name) = if meta.is_dir() {
        let name = resolved
            .file_name()
            .and_then(|name| name.to_str())
            .map(safe_segment)
            .unwrap_or_else(|| "local-source".to_string());
        (resolved.clone(), list_files_under(&resolved)?, name)
    } else if meta.is_file() {
        let (parent, file_name) = list_single_file(&resolved)?;
        let stem = Path::new(&file_name)
            .file_stem()
            .and_then(|value| value.to_str())
            .map(safe_segment)
            .unwrap_or_else(|| "local-source".to_string());
        (parent, vec![file_name], stem)
    } else {
        return Err(format!("本地代码路径既不是文件也不是目录：{}", resolved.display()));
    };

    let selected_paths = select_design_files_with_preferred_readme(&paths, max_files);
    let preferred_readme = preferred_readme_path(&paths);
    let mut readme = None;
    let mut files = Vec::new();
    let mut warnings = Vec::new();

    for repo_path in selected_paths {
        let absolute = root.join(&repo_path);
        let file_meta = fs::metadata(&absolute)
            .map_err(|err| format!("读取本地文件失败（{repo_path}）：{err}"))?;
        if !file_meta.is_file() {
            continue;
        }
        let normalized = repo_path.to_ascii_lowercase();
        if is_binary_design_asset_path(&normalized) {
            if file_meta.len() as usize > MAX_CONTEXT_ASSET_BYTES {
                warnings.push(format!(
                    "Skipped {repo_path}: binary asset exceeds {MAX_CONTEXT_ASSET_BYTES} bytes"
                ));
                continue;
            }
            let content = fs::read(&absolute)
                .map_err(|err| format!("读取本地文件失败（{repo_path}）：{err}"))?;
            let bytes = content.len();
            files.push(SnapshotFile {
                repo_path,
                content,
                binary: true,
                bytes,
                source: "local-folder",
                output_path: String::new(),
            });
            continue;
        }
        if !is_text_snapshot_path(&normalized) {
            continue;
        }
        if file_meta.len() as usize > MAX_CONTEXT_FILE_BYTES {
            warnings.push(format!(
                "Skipped {repo_path}: text file exceeds {MAX_CONTEXT_FILE_BYTES} bytes"
            ));
            continue;
        }
        let content = fs::read(&absolute)
            .map_err(|err| format!("读取本地文件失败（{repo_path}）：{err}"))?;
        let text = String::from_utf8_lossy(&content).into_owned();
        if readme.is_none() && preferred_readme.as_deref() == Some(repo_path.as_str()) {
            readme = Some(ReadmeSnapshot { path: repo_path, content: text });
            continue;
        }
        let bytes = content.len();
        files.push(SnapshotFile {
            repo_path,
            content,
            binary: false,
            bytes,
            source: "local-folder",
            output_path: String::new(),
        });
    }

    if readme.is_none() && files.is_empty() {
        return Err(format!(
            "No design-relevant local evidence was selected from {}",
            resolved.display()
        ));
    }

    Ok(LocalEvidence {
        source_path: resolved,
        source_name,
        tree_paths: paths,
        readme,
        files,
        warnings,
        materialized_files: Vec::new(),
    })
}

fn write_relative_if_missing(workspace: &Path, relative: &str, content: &[u8]) -> bool {
    let target = workspace.join(relative);
    if target.exists() {
        return false;
    }
    if let Some(parent) = target.parent() {
        if fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    fs::write(&target, content).is_ok()
}

fn package_build_asset_target(repo_path: &str) -> Option<String> {
    let safe = safe_repo_relative_path(repo_path)?;
    let lower = safe.to_ascii_lowercase();
    if !regex_match(r"\.(svg|png|jpe?g|webp|ico)$", &lower) {
        return None;
    }
    if !regex_match(
        r"(^|/)[^/]*(logo|icon|tray|wordmark|mark)[^/]*\.(svg|png|jpe?g|webp|ico)$",
        &lower,
    ) {
        return None;
    }
    let parts: Vec<&str> = safe.split('/').collect();
    if parts.len() < 2 {
        return None;
    }
    let mut rest_start: Option<usize> = None;
    let mut in_build = false;
    for (index, part) in parts.iter().enumerate() {
        let lower_part = part.to_ascii_lowercase();
        if lower_part == "build" {
            in_build = true;
            rest_start = Some(index + 1);
            break;
        }
        if matches!(lower_part.as_str(), "asset" | "assets" | "public" | "resources" | "public-resources") && rest_start.is_none() {
            rest_start = Some(index + 1);
        }
    }
    let start = rest_start?;
    if start >= parts.len() {
        return None;
    }
    let rest = parts[start..].join("/");
    if in_build {
        Some(format!("build/{rest}"))
    } else {
        Some(format!("assets/{rest}"))
    }
}

fn package_font_asset_target(repo_path: &str) -> Option<String> {
    let safe = safe_repo_relative_path(repo_path)?;
    let lower = safe.to_ascii_lowercase();
    let is_font_binary = regex_match(r"\.(ttf|otf|woff2?)$", &lower);
    let is_font_stylesheet = regex_match(r"(^|/)(fonts?|assets/fonts?|public/fonts?|resources/fonts?)/", &lower)
        && lower.ends_with(".css");
    if !is_font_binary && !is_font_stylesheet {
        return None;
    }
    let file_name = safe.rsplit('/').next().unwrap_or(&safe);
    Some(format!("fonts/{}", safe_segment(file_name)))
}

fn is_source_component_candidate(repo_path: &str) -> bool {
    let normalized = repo_path.to_ascii_lowercase();
    if !regex_match(r"\.(tsx|ts|jsx|js|css|scss|less)$", &normalized) {
        return false;
    }
    regex_match(
        r"(^|/)(components?|ui|app|layout|shell|navbar|sidebar|chat|input|composer|assistant|message|model|pages|src)/",
        &normalized,
    )
}

fn evidence_inventory_category(repo_path: &str) -> &'static str {
    let normalized = repo_path.to_ascii_lowercase();
    if regex_match(r"(^|/)(readme\.(md|mdx|txt|rst)|package\.json)$", &normalized) {
        return "Product docs and manifests";
    }
    if regex_match(
        r"(^|/)(assets?|public|resources|build)/.*(logo|icon|avatar|tray|brand|wordmark|mark)[^/]*\.(svg|png|jpe?g|webp|ico)$",
        &normalized,
    ) {
        return "Brand assets and icons";
    }
    if regex_match(r"\.(ttf|otf|woff2?)$", &normalized) {
        return "Fonts";
    }
    if regex_match(
        r"(^|/)(tailwind|theme|themes?|themeprovider|antdprovider|tokens?|colors?|typography|design-system|design|constant|constants|env|style|styles)\.(config\.)?(ts|tsx|js|jsx|json|css|scss|less|md)$",
        &normalized,
    ) || regex_match(r"/(context|providers?|theme|styles?|config|utils?)/", &normalized)
        || regex_match(r"\.(css|scss|less)$", &normalized)
    {
        return "Theme, tokens, and styling";
    }
    if regex_match(r"/(app|layout|shell|navbar|sidebar|nav|chrome)/", &normalized)
        || regex_match(r"/(navbar|sidebar|layout|shell|window|workspace)\.(tsx|ts|jsx|js|css|scss)$", &normalized)
    {
        return "App shell and navigation";
    }
    if regex_match(r"/(chat|inputbar|composer|messages?|assistants?|topics?|models?)/", &normalized)
        || regex_match(r"/(chat|inputbar|composer|message|assistant|topic|selectmodel|model)\.(tsx|ts|jsx|js|css|scss)$", &normalized)
    {
        return "Chat and input surfaces";
    }
    if regex_match(r"/(components?|ui|primitives?)/", &normalized)
        || regex_match(r"/(button|card|dialog|modal|input|form|table|badge|avatar|toast|menu|tabs|popover|select|settings)\.(tsx|ts|jsx|js|css|scss)$", &normalized)
    {
        return "Reusable components";
    }
    "Other design evidence"
}

fn render_local_evidence_markdown(evidence: &LocalEvidence) -> String {
    let descriptions: [(&str, &str); 8] = [
        ("Product docs and manifests", "Use these to understand product purpose, dependency stack, scripts, and public naming."),
        ("Brand assets and icons", "Preserve source build/runtime paths: files under `build/` should be copied back into root `build/` with their original filenames, while other logos, avatars, or wordmarks belong in `assets/`. Reflect preserved files in `preview/brand-assets.html`."),
        ("Fonts", "Preserve source font files or declarations into `fonts/` and bind them in `colors_and_type.css` when applicable."),
        ("Theme, tokens, and styling", "Extract concrete color, typography, spacing, radius, shadow, and theme-variable values from these files."),
        ("App shell and navigation", "Use these to recreate the product frame, navigation density, sidebars, window chrome, and layout rhythm."),
        ("Chat and input surfaces", "Use these for the applied UI-kit surface and interaction model when the product includes chat or composer flows."),
        ("Reusable components", "Use these to derive buttons, inputs, cards, dialogs, avatars, selectors, menus, and feedback states."),
        ("Other design evidence", "Inspect these only after the primary design evidence above has been used."),
    ];
    let category_order: [&str; 8] = [
        "Product docs and manifests",
        "Brand assets and icons",
        "Fonts",
        "Theme, tokens, and styling",
        "App shell and navigation",
        "Chat and input surfaces",
        "Reusable components",
        "Other design evidence",
    ];
    let mut lines = vec![
        format!("# Local Design Evidence: {}", evidence.source_name),
        String::new(),
        format!("Source path: {}", evidence.source_path.display()),
        "Read method: local-folder".to_string(),
        format!("Local paths discovered: {}", evidence.tree_paths.len()),
        format!("Snapshot files written: {}", evidence.files.len()),
        String::new(),
        "## Intake Status".to_string(),
        String::new(),
        "- Local source folder was read through bounded `local-design-context` intake.".to_string(),
    ];
    if !evidence.warnings.is_empty() {
        lines.push(String::new());
        lines.push("## Warnings".to_string());
        lines.push(String::new());
        for warning in &evidence.warnings {
            lines.push(format!("- {warning}"));
        }
    }
    if let Some(readme) = &evidence.readme {
        lines.push(String::new());
        lines.push(format!("## README ({})", readme.path));
        lines.push(String::new());
        lines.push("```md".to_string());
        lines.push(truncate_chars(&readme.content, MAX_EXCERPT_CHARS));
        lines.push("```".to_string());
    }
    if !evidence.files.is_empty() {
        lines.push(String::new());
        lines.push("## Source Evidence Inventory".to_string());
        for category in category_order {
            let files: Vec<&SnapshotFile> = evidence
                .files
                .iter()
                .filter(|file| evidence_inventory_category(&file.repo_path) == category)
                .collect();
            if files.is_empty() {
                continue;
            }
            let desc = descriptions
                .iter()
                .find(|(title, _)| *title == category)
                .map(|(_, description)| *description)
                .unwrap_or("");
            lines.push(String::new());
            lines.push(format!("### {category}"));
            lines.push(String::new());
            lines.push(desc.to_string());
            lines.push(String::new());
            for file in files {
                let kind = if file.binary { "binary asset" } else { "source" };
                lines.push(format!(
                    "- {} -> `{}` ({kind})",
                    file.repo_path, file.output_path
                ));
            }
        }
        lines.push(String::new());
        lines.push("## Files Inspected".to_string());
        lines.push(String::new());
        for file in &evidence.files {
            let kind = if file.binary { ", binary asset" } else { "" };
            lines.push(format!(
                "- {} -> `{}` ({} bytes, {}{kind})",
                file.repo_path, file.output_path, file.bytes, file.source
            ));
        }
        let binary_files: Vec<&SnapshotFile> = evidence.files.iter().filter(|file| file.binary).collect();
        if !binary_files.is_empty() {
            lines.push(String::new());
            lines.push("## Binary Assets Preserved".to_string());
            lines.push(String::new());
            for file in binary_files {
                lines.push(format!("- {} -> `{}`", file.repo_path, file.output_path));
            }
        }
        let text_files: Vec<&SnapshotFile> = evidence.files.iter().filter(|file| !file.binary).collect();
        if !text_files.is_empty() {
            lines.push(String::new());
            lines.push("## Design-Relevant Excerpts".to_string());
            lines.push(String::new());
            for file in text_files.iter().take(12) {
                let content = String::from_utf8_lossy(&file.content);
                let ext = file_ext_lower(&file.repo_path);
                let info = match ext.as_str() {
                    "tsx" | "ts" | "jsx" | "js" | "json" | "css" | "scss" | "less" => ext.as_str(),
                    _ => "",
                };
                lines.push(format!("### {}", file.repo_path));
                lines.push(String::new());
                lines.push(format!("```{info}"));
                lines.push(truncate_chars(&content, MAX_EXCERPT_CHARS));
                lines.push("```".to_string());
                lines.push(String::new());
            }
        }
    }
    if !evidence.materialized_files.is_empty() {
        lines.push(String::new());
        lines.push("## Package Files Materialized".to_string());
        lines.push(String::new());
        for file in &evidence.materialized_files {
            lines.push(format!("- `{file}`"));
        }
    }
    lines.extend([
        String::new(),
        "## Next Design-System Work".to_string(),
        String::new(),
        "- Use these local source paths and snapshots as evidence before writing `DESIGN.md`.".to_string(),
        "- Convert the inventory above into a reusable design-system package: `README.md`, `SKILL.md`, `colors_and_type.css`, focused `preview/*.html` cards, `ui_kits/app/`, and preserved `assets/`, `build/`, `fonts/`, or `source_examples/` when evidence exists.".to_string(),
        "- `ui_kits/app/index.html` must load `../../colors_and_type.css`, load or compose modular component files under `ui_kits/app/components/`, and render a real composed interface.".to_string(),
        "- Extract concrete colors, typography, spacing, radius, component behavior, assets, and product tone only when supported by inspected files; mark uncertainty instead of inventing tokens.".to_string(),
        String::new(),
    ]);
    lines.join("\n")
}

fn write_local_evidence(workspace: &Path, mut evidence: LocalEvidence) -> Result<EvidenceCollectionReport, String> {
    let evidence_relative = format!("{LOCAL_CODE_ROOT}/{}.md", evidence.source_name);
    let evidence_path = workspace.join(&evidence_relative);
    if let Some(parent) = evidence_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("创建证据目录失败：{err}"))?;
    }
    // 先写入快照，再更新 evidence.files 的 output_path
    let snapshot_root_relative = format!("{LOCAL_CODE_ROOT}/{}/files", evidence.source_name);
    let snapshot_root = workspace.join(&snapshot_root_relative);
    for file in &mut evidence.files {
        let safe = safe_repo_relative_path(&file.repo_path)
            .ok_or_else(|| format!("非法的证据快照路径：{}", file.repo_path))?;
        let target = snapshot_root.join(&safe);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("创建证据快照目录失败：{err}"))?;
        }
        fs::write(&target, &file.content)
            .map_err(|err| format!("写入证据快照失败（{safe}）：{err}"))?;
        file.output_path = relative_display(&target, workspace);
    }
    // 把物化文件真正写入当前工作区（此前只是相对当前目录占位，这里以 workspace 为准）
    let mut materialized: Vec<String> = Vec::new();
    for file in &evidence.files {
        let mut targets: Vec<(String, bool)> = Vec::new();
        if let Some(target) = package_build_asset_target(&file.repo_path) {
            if file.binary {
                targets.push((target, true));
            }
        } else if let Some(target) = package_font_asset_target(&file.repo_path) {
            targets.push((target, true));
        } else if !file.binary && is_source_component_candidate(&file.repo_path) {
            if let Some(safe) = safe_repo_relative_path(&file.repo_path) {
                if materialized.iter().filter(|item| item.starts_with("source_examples/")).count()
                    < MAX_SOURCE_EXAMPLES
                {
                    targets.push((format!("source_examples/{safe}"), true));
                }
            }
        }
        for (target, _) in targets {
            if write_relative_if_missing(workspace, &target, &file.content) {
                materialized.push(target);
            }
        }
    }
    evidence.materialized_files = materialized;
    fs::write(&evidence_path, render_local_evidence_markdown(&evidence))
        .map_err(|err| format!("写入设计证据说明失败：{err}"))?;
    Ok(EvidenceCollectionReport {
        source_path: evidence.source_path.display().to_string(),
        source_name: evidence.source_name.clone(),
        evidence_path: evidence_relative,
        snapshot_count: evidence.files.len(),
        materialized_files: evidence.materialized_files.clone(),
        warnings: evidence.warnings.clone(),
    })
}

fn unique_source_name(workspace: &Path, source_path: &Path, used: &mut HashSet<String>) -> String {
    let base = fs::canonicalize(source_path)
        .ok()
        .and_then(|path| {
            let is_file = path_is_file(&path);
            path.file_name().map(|name| {
                let name = name.to_string_lossy().into_owned();
                if is_file {
                    Path::new(&name)
                        .file_stem()
                        .and_then(|value| value.to_str())
                        .unwrap_or(&name)
                        .to_string()
                } else {
                    name
                }
            })
        })
        .map(|name| safe_segment(&name))
        .unwrap_or_else(|| "local-source".to_string());
    let mut candidate = base.clone();
    let mut index = 2;
    while used.contains(&candidate) || workspace.join(format!("{LOCAL_CODE_ROOT}/{candidate}.md")).exists() {
        candidate = format!("{base}-{index}");
        index += 1;
    }
    used.insert(candidate.clone());
    candidate
}

fn path_is_file(path: &Path) -> bool {
    fs::metadata(path).map(|meta| meta.is_file()).unwrap_or(false)
}

fn collect_and_write_local_evidence(
    workspace: &Path,
    source_path: &Path,
    max_files: usize,
    source_name: String,
) -> Result<EvidenceCollectionReport, String> {
    let mut evidence = collect_local_evidence(source_path, max_files)?;
    evidence.source_name = source_name;
    // collect_local_evidence 在 workspace 未知时只计算 materialized 候选；
    // 清空后由 write_local_evidence 真正写到工作区。
    evidence.materialized_files.clear();
    write_local_evidence(workspace, evidence)
}

fn copy_user_assets(workspace: &Path, asset_files: &[String]) -> Result<Vec<String>, String> {
    let mut copied = Vec::new();
    for raw in asset_files {
        let path = Path::new(raw);
        let canonical = fs::canonicalize(path)
            .map_err(|err| format!("无法访问素材文件（{raw}）：{err}"))?;
        if !canonical.is_file() {
            return Err(format!("素材不是文件：{raw}"));
        }
        let bytes = fs::read(&canonical)
            .map_err(|err| format!("读取素材文件失败（{raw}）：{err}"))?;
        let file_name = canonical
            .file_name()
            .and_then(|name| name.to_str())
            .map(safe_segment)
            .unwrap_or_else(|| "asset".to_string());
        let ext = file_ext_lower(&file_name);
        let folder = if matches!(ext.as_str(), "ttf" | "otf" | "woff" | "woff2") {
            "fonts"
        } else {
            "assets"
        };
        let target = format!("{folder}/{file_name}");
        if !write_relative_if_missing(workspace, &target, &bytes) {
            // 同名文件已存在：保留不同内容，使用唯一后缀，不覆盖已有素材
            let target_path = workspace.join(&target);
            if target_path.exists() && fs::read(&target_path).map(|old| old == bytes).unwrap_or(false) {
                copied.push(target);
                continue;
            }
            let stem = Path::new(&file_name)
                .file_stem()
                .and_then(|name| name.to_str())
                .unwrap_or(&file_name);
            let mut index = 2;
            loop {
                let candidate = if ext.is_empty() {
                    format!("{folder}/{stem}-{index}")
                } else {
                    format!("{folder}/{stem}-{index}.{ext}")
                };
                if write_relative_if_missing(workspace, &candidate, &bytes) {
                    copied.push(candidate);
                    break;
                }
                index += 1;
                if index > 1000 {
                    return Err(format!("无法为素材生成唯一文件名：{file_name}"));
                }
            }
        } else {
            copied.push(target);
        }
    }
    copied.sort();
    copied.dedup();
    Ok(copied)
}

fn build_source_context_manifest(
    record: &DesignSystemRecord,
    evidence: &[EvidenceCollectionReport],
    copied_assets: &[String],
) -> String {
    let mut sections = vec![
        "# Design System Source Context".to_string(),
        String::new(),
        "This file is generated during setup and should be treated as source evidence for the design-system project. Use it before writing or revising DESIGN.md, previews, tokens, UI kit examples, or assets.".to_string(),
        String::new(),
        "## Company / Product".to_string(),
        String::new(),
        format!("Canonical design-system title: {}", record.name),
        String::new(),
        record.company.clone().unwrap_or_else(|| "No company or product context provided yet.".to_string()),
        String::new(),
        "## Source Links".to_string(),
        String::new(),
    ];
    if record.source_urls.is_empty() {
        sections.push("- None linked.".to_string());
    } else {
        sections.extend(record.source_urls.iter().map(|url| format!("- {url}")));
    }
    sections.extend([
        String::new(),
        "## GitHub Repositories".to_string(),
        String::new(),
    ]);
    if record.github_urls.is_empty() {
        sections.push("- None linked.".to_string());
    } else {
        sections.extend(record.github_urls.iter().map(|url| format!("- {url}")));
    }
    sections.extend([
        String::new(),
        "## Local Code".to_string(),
        String::new(),
    ]);
    if record.code_folders.is_empty() {
        sections.push("Local code intake required: no".to_string());
        sections.push(String::new());
        sections.push("Linked folders readable by the local agent: none.".to_string());
    } else {
        sections.push("Local code intake required: yes".to_string());
        sections.push(String::new());
        sections.push("Linked folders readable by the local agent:".to_string());
        sections.extend(record.code_folders.iter().map(|folder| format!("- {folder}")));
        sections.push(String::new());
        sections.push("### Local Folder Intake Runbook".to_string());
        sections.push(String::new());
        sections.push("Local folder intake is completed by Mainline before this prompt is written:".to_string());
        if evidence.is_empty() {
            sections.push("- No snapshot files were recorded; do not invent tokens from folder names.".to_string());
        } else {
            for report in evidence {
                sections.push(format!(
                    "- Source `{}` -> evidence note `{}` ({} snapshot files).",
                    report.source_path, report.evidence_path, report.snapshot_count
                ));
            }
        }
        sections.push("- Inspect the generated evidence notes plus snapshots for README, package manifests, Tailwind/theme/token files, global CSS, font declarations, component source, layout shells, icons/logos/assets, and representative app entry files.".to_string());
        sections.push("- If evidence is missing or ambiguous, stop and explain the local file access problem instead of inventing tokens from the folder name.".to_string());
    }
    sections.extend([
        String::new(),
        "## Design And Brand Resources".to_string(),
        String::new(),
    ]);
    if record.figma_urls.is_empty() {
        sections.push("Figma URLs: none.".to_string());
    } else {
        sections.push("Figma file URLs (canonical design source references):".to_string());
        sections.extend(record.figma_urls.iter().map(|url| format!("- {url}")));
    }
    sections.push(String::new());
    if record.asset_files.is_empty() {
        sections.push("Fonts, logos, and assets selected: none.".to_string());
    } else {
        sections.push("Fonts, logos, and assets selected:".to_string());
        sections.extend(record.asset_files.iter().map(|file| format!("- {file}")));
    }
    if !copied_assets.is_empty() {
        sections.push(String::new());
        sections.push("Copied asset files under assets/ or fonts/:".to_string());
        sections.extend(copied_assets.iter().map(|file| format!("- {file}")));
    }
    sections.extend([
        String::new(),
        "## Notes".to_string(),
        String::new(),
        record.notes.clone().unwrap_or_else(|| "No additional notes provided.".to_string()),
        String::new(),
        "## Review Contract".to_string(),
        String::new(),
        "- DESIGN.md is the canonical source of truth.".to_string(),
        "- Use the canonical design-system title above unless inspected evidence proves a more accurate product name. Never title the system from URL protocol text such as `https`.".to_string(),
        "- colors_and_type.css should hold concrete reusable tokens when source evidence supports them; if fonts/ contains preserved font files, colors_and_type.css must bind those files with @font-face, @import, or url(...) references so typography does not fall back to substitute fonts.".to_string(),
        "- README.md and SKILL.md should make the extracted system reusable; README.md needs a source-backed Product Overview/Product Context section, package contents, a concrete `## Preview Manifest` listing every generated `preview/*.html` card, and a reuse workflow.".to_string(),
        "- SKILL.md should include YAML frontmatter with `name`, `description`, and `user-invocable`, plus Claude-style reusable skill sections: What is inside, Source context, When to use this skill, How to use, and Design system highlights.".to_string(),
        "- README.md, SKILL.md, DESIGN.md, and ui_kits/app/README.md must describe the final focused preview cards and `ui_kits/app/` paths, not old scaffold names such as `preview/typography-scale.html` or `ui_kits/generated_interface/`.".to_string(),
        "- preview/ should contain at least 6 focused reviewable HTML cards (colors-*, typography-specimens, spacing-*, components-*, brand-assets when assets exist).".to_string(),
        "- ui_kits/app/ should contain an applied interface example plus substantive role-based files under `ui_kits/app/components/` when source snapshots include components; `ui_kits/app/index.html` must load `../../colors_and_type.css`, compose the modular components, and render a real interface.".to_string(),
        "- source_examples/ or equivalent root files should preserve selected high-signal original components when snapshots include substantial app/component source; substantive original implementation code, not filename-only stubs.".to_string(),
        "- assets/, build/, fonts/, and context/ should preserve logos, app icons, tray icons, wordmarks, font files, provenance, and source notes for future projects.".to_string(),
        "- Before marking the design system ready, the package must pass the design-system package audit (required files, minimum sizes, current preview manifest, preserved assets/fonts, and synchronized docs).".to_string(),
    ]);
    sections.join("\n") + "\n"
}

fn build_creation_prompt(
    record: &DesignSystemRecord,
    evidence: &[EvidenceCollectionReport],
    manifest_path: &str,
    copied_assets: &[String],
) -> String {
    let source_notes = {
        let mut notes = Vec::new();
        if !record.source_urls.is_empty() {
            notes.push(format!("Source links: {}", record.source_urls.join(", ")));
        }
        if !record.github_urls.is_empty() {
            notes.push(format!("GitHub repositories: {}", record.github_urls.join(", ")));
        }
        if !record.code_folders.is_empty() {
            notes.push(format!("Local code: {}", record.code_folders.join(", ")));
        }
        if !record.figma_urls.is_empty() {
            notes.push(format!("Figma URLs: {}", record.figma_urls.join(", ")));
        }
        if !record.asset_files.is_empty() {
            notes.push(format!("Fonts, logos and assets: {}", record.asset_files.join(", ")));
        }
        if let Some(notes_text) = record.notes.as_deref().filter(|value| !value.trim().is_empty()) {
            notes.push(format!("Additional notes: {}", notes_text.trim()));
        }
        notes.join("\n")
    };
    let evidence_lines = if evidence.is_empty() {
        "- No local code folders were provided. Work from the other provided sources and note any missing evidence.".to_string()
    } else {
        evidence
            .iter()
            .map(|report| {
                format!(
                    "- `{}` -> `{}` ({} snapshot files; warnings: {})",
                    report.source_path,
                    report.evidence_path,
                    report.snapshot_count,
                    if report.warnings.is_empty() { "none".to_string() } else { report.warnings.join("; ") }
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let materialized = evidence
        .iter()
        .flat_map(|report| report.materialized_files.iter().cloned())
        .chain(copied_assets.iter().cloned())
        .collect::<BTreeSet<_>>();
    let materialized_line = if materialized.is_empty() {
        String::new()
    } else {
        format!(
            "\nPackage files already materialized from evidence:\n{}\n",
            materialized.iter().map(|item| format!("- `{item}`")).collect::<Vec<_>>().join("\n")
        )
    };
    vec![
        "Create this project as a complete Mainline design system workspace.".to_string(),
        "".to_string(),
        "Autonomy requirement:".to_string(),
        "- Do not ask setup or clarification questions during design-system generation.".to_string(),
        "- Do not emit `<question-form>`, direction cards, choice cards, or any UI that waits for user input.".to_string(),
        "- The setup dialog already collected the brief. If target surfaces, review priority, or workspace depth are missing, choose sensible defaults and begin generating immediately.".to_string(),
        "".to_string(),
        "Project boundary:".to_string(),
        "- All source review, local evidence inspection, design-system construction, package audit, and final artifact writes must happen inside this project workspace and this project chat run.".to_string(),
        "- Treat the setup dialog as input collection only. The project workspace is the source of truth for generated output.".to_string(),
        "".to_string(),
        "Use the files in this project as the design system source for future projects. Update `DESIGN.md` as the canonical rules document, and update supporting files when they make the system easier to review or reuse.".to_string(),
        "".to_string(),
        "Expected output:".to_string(),
        "- A clear `DESIGN.md` with product context, visual foundations, color, type, spacing, layout, components, motion, voice, and anti-patterns.".to_string(),
        "- A complete reusable package: `README.md`, `SKILL.md`, `colors_and_type.css`, provenance notes, `assets/`, `build/` when runtime icons exist, `fonts/` when fonts exist, focused `preview/` cards, and a reusable `ui_kits/app/` example.".to_string(),
        "- Write `README.md` as a reusable package guide, not only a generated file list. Include a source-backed Product Overview/Product Context section, source repository or source folder references, package contents, a concrete `## Preview Manifest` listing every generated `preview/*.html` card, and a reuse workflow.".to_string(),
        "- Preserve real source assets when evidence provides them: logos, app icons, tray icons, avatars, wordmarks, and font files belong in `assets/`, `build/`, or `fonts/`, not in prose-only notes. When multiple source logos/icons/fonts are captured, preserve a representative set instead of collapsing everything into one generic logo or font. If font files are preserved, bind them in `colors_and_type.css` with `@font-face`, `@import`, or `url(...)` references.".to_string(),
        "- Preserve high-signal source component examples when evidence provides substantial app/component code. Copy a few real, substantive source-backed examples outside `context/` (for example `source_examples/SelectModelButton.tsx`) so future agents can inspect original implementation patterns.".to_string(),
        "- Split review previews into focused cards instead of one generic page. Include at least 6 cards across `preview/colors-*.html`, `preview/typography-specimens.html`, `preview/spacing-*.html`, `preview/components-*.html`, and `preview/brand-assets.html` when assets exist. `preview/brand-assets.html` must visibly load preserved files from `assets/` or `build/` with real `img`, `picture`, or CSS `url(...)` references.".to_string(),
        "- Write `SKILL.md` with YAML frontmatter (`name`, `description`, `user-invocable`), then reusable sections for What is inside, Source context, When to use this skill, How to use, and Design system highlights. Point future agents at README.md, DESIGN.md, colors_and_type.css, preview/, assets/, build/, fonts/, source_examples/, and ui_kits/app/.".to_string(),
        "- Build `ui_kits/app/` as an applied interface kit with `index.html`, a reusable README, and modular component files when evidence includes representative product surfaces. `ui_kits/app/README.md` should document kit structure, component files, usage workflow, design notes, and source basis. `ui_kits/app/index.html` must load `../../colors_and_type.css`, load/compose modular component files under `ui_kits/app/components/`, and render a composed interface. For chat/workspace evidence, cover role-based components such as App, Sidebar, a list/rail component, ChatArea, InputBar, and MessageBubble; the app shell must compose them.".to_string(),
        "- Preview cards and UI-kit visuals should name or model high-signal source components from the evidence. Avoid anonymous generic examples when concrete source component names are available.".to_string(),
        "- Keep README.md, SKILL.md, DESIGN.md, and ui_kits/app/README.md in sync with the final file structure; do not leave manifest text pointing to older preview names or `ui_kits/generated_interface/`.".to_string(),
        "- Reviewable previews must show real modules and cards, not a standalone marketing page or a single placeholder panel.".to_string(),
        "".to_string(),
        "Core execution order:".to_string(),
        "1. Read `context/source-context.md` first, then read every local evidence note and snapshot listed for linked local folders before editing design-system files.".to_string(),
        "2. Review linked website/source URLs when they are public and reachable. Treat them as source references, not repository snapshots; if a site cannot be reached, state that limitation and continue from available evidence.".to_string(),
        "3. Do not write `DESIGN.md`, token files, previews, UI-kit examples, or asset notes from URL text alone. When local code, Figma, or assets were provided, preserve concrete evidence under `context/` and use it as the basis for design-system files.".to_string(),
        "4. Before writing design-system files, inventory the local evidence for product identity, real color/theme tokens, font families, brand assets, app shell layout, navigation, chat/input surfaces, and reusable components.".to_string(),
        "5. Copy high-signal source component examples from snapshots when they explain the design system better than prose alone. Keep these examples outside `context/` as reusable package artifacts.".to_string(),
        "6. After evidence is collected, write the project files directly and keep the package reviewable.".to_string(),
        "".to_string(),
        "Completion gate:".to_string(),
        "- For each linked local code folder, there must be `context/local-code/*.md` plus snapshot files under `context/local-code/*/files/` before final design-system rules or previews are trusted.".to_string(),
        "- If local evidence cannot be read or is missing, stop and explain the local file access problem instead of inventing tokens from the folder name.".to_string(),
        "- Finish only after the project contains: `DESIGN.md`, `README.md`, `SKILL.md`, `colors_and_type.css`, at least 6 focused `preview/*.html` cards, `ui_kits/app/index.html`, preserved assets/fonts when supported, and provenance/context notes.".to_string(),
        "- Before your final response, make the package pass a design-system package audit: required files present, minimum content sizes, README preview manifest listing every preview card, preserved assets/fonts bound, source examples preserved, and docs synchronized. Mainline runs the audit after this turn and will request fixes if it fails.".to_string(),
        "".to_string(),
        format!("Design system workspace title:\n{}", record.name),
        "".to_string(),
        format!("Company / design system context:\n{}", record.company.clone().unwrap_or_default().trim()),
        format!("Source context manifest:\n- Read `{manifest_path}` before drafting. It records source links, local folder links, copied code snapshots, uploaded resources, and the review contract for this design system project."),
        if source_notes.is_empty() { String::new() } else { format!("Provided resources:\n{source_notes}") },
        format!("Local evidence collected before this turn:\n{evidence_lines}"),
        materialized_line,
        "Keep this scoped to the design-system project. When finished, summarize which files should be reviewed first.".to_string(),
    ]
    .into_iter()
    .filter(|line| !line.is_empty())
    .collect::<Vec<_>>()
    .join("\n")
}

// ───────────────────────── 激活设计系统装载 ─────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveDesignSystem {
    pub id: String,
    pub name: String,
    pub import_mode: String,
    pub usage_md: Option<String>,
    pub design_md: String,
    pub tokens_css: Option<String>,
    pub components_manifest: Option<String>,
    pub fixture_html: Option<String>,
    pub pull_index: Option<String>,
}

fn read_text(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok().filter(|text| !text.trim().is_empty())
}

fn list_rich_files(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    fn walk(root: &Path, dir: &Path, prefix: &str, out: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                if regex_match(r"(^|/)(node_modules|vendor|dist|coverage|\.next|\.nuxt|\.git|out|target|\.mainline)$", &rel.to_ascii_lowercase()) {
                    continue;
                }
                walk(root, &path, &rel, out);
            } else if meta.is_file() {
                out.push(rel);
            }
        }
    }
    walk(root, root, "", &mut out);
    out.sort();
    out.into_iter()
        .filter(|rel| {
            rel.starts_with("preview/")
                || rel.starts_with("ui_kits/app/")
                || rel.starts_with("source_examples/")
                || rel.starts_with("context/")
                || rel.starts_with("assets/")
                || rel.starts_with("fonts/")
                || rel.starts_with("build/")
        })
        .take(MAX_PULL_INDEX_ITEMS)
        .collect()
}

fn components_manifest_from_package(root: &Path) -> Option<String> {
    let components_dir = root.join("ui_kits/app/components");
    let mut entries = Vec::new();
    if let Ok(read_dir) = fs::read_dir(&components_dir) {
        for entry in read_dir.flatten() {
            let path = entry.path();
            if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                if name.starts_with('.') {
                    continue;
                }
                entries.push(format!("ui_kits/app/components/{name}"));
            }
        }
    }
    entries.sort();
    if entries.is_empty() {
        return None;
    }
    let mut lines = vec!["Component files (use as reference shapes and roles):".to_string()];
    for entry in entries.into_iter().take(MAX_COMPONENT_MANIFEST_ITEMS) {
        lines.push(format!("- {entry}"));
    }
    Some(lines.join("\n"))
}

pub fn load_active_design_system(
    app: &AppHandle,
    conn: &Connection,
    metadata: &crate::projects::ProjectMetadata,
) -> Option<ActiveDesignSystem> {
    let id = metadata.design_system_id.as_deref()?.trim();
    if id.is_empty() {
        return None;
    }
    let record = get_record(conn, id).ok().flatten()?;
    let root = project_workspace_path_for(app, conn, &record.project_id).ok()?;
    let design_md = read_text(&root.join("DESIGN.md"))?;
    let tokens_css = read_text(&root.join("tokens.css")).or_else(|| read_text(&root.join("colors_and_type.css")));
    let usage_md = read_text(&root.join("USAGE.md"));
    let fixture_html = read_text(&root.join("components.html"))
        .or_else(|| read_text(&root.join("ui_kits/app/index.html")));
    let components_manifest = components_manifest_from_package(&root);
    let rich_files = list_rich_files(&root);
    let excluded: HashSet<&str> = ["DESIGN.md", "README.md", "SKILL.md", "colors_and_type.css", "tokens.css", "USAGE.md", "components.html"].into_iter().collect();
    let pull_index = {
        let lines: Vec<String> = rich_files
            .into_iter()
            .filter(|path| !excluded.contains(path.as_str()))
            .collect();
        if lines.is_empty() {
            None
        } else {
            Some(lines.iter().map(|path| format!("- {path}")).collect::<Vec<_>>().join("\n"))
        }
    };
    Some(ActiveDesignSystem {
        id: record.id,
        name: record.name,
        import_mode: record.import_mode,
        usage_md,
        design_md,
        tokens_css,
        components_manifest,
        fixture_html,
        pull_index,
    })
}

// ───────────────────────── 设计系统包审计 ─────────────────────────

fn list_audit_files(root: &Path) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) -> Result<(), String> {
        let entries = fs::read_dir(dir).map_err(|err| format!("读取设计系统目录失败：{err}"))?;
        for entry in entries {
            let entry = entry.map_err(|err| format!("读取设计系统目录项失败：{err}"))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            let normalized = rel.to_ascii_lowercase();
            let meta = fs::symlink_metadata(&path)
                .map_err(|err| format!("读取设计系统文件信息失败（{rel}）：{err}"))?;
            if meta.file_type().is_symlink() {
                let target = fs::canonicalize(&path)
                    .map_err(|err| format!("解析设计系统符号链接失败（{rel}）：{err}"))?;
                let root_canon = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
                if !target.starts_with(&root_canon) {
                    return Err(format!("设计系统包内符号链接越界：{rel}"));
                }
                continue;
            }
            if meta.is_dir() {
                if regex_match(
                    r"(^|/)(node_modules|vendor|dist|coverage|\.next|\.nuxt|\.git|out|target|storybook-static|\.mainline)/",
                    &format!("{normalized}/"),
                ) {
                    continue;
                }
                walk(&path, &rel, out)?;
            } else if meta.is_file() && !regex_match(r"(^|/)(package-lock\.json|pnpm-lock\.ya?ml|yarn\.lock|bun\.lockb|\.ds_store)$", &normalized) {
                out.push(rel);
            }
        }
        Ok(())
    }
    walk(root, "", &mut out)?;
    out.sort();
    Ok(out)
}

fn read_audit_text(root: &Path, relative: &str) -> Option<String> {
    fs::read_to_string(root.join(relative)).ok()
}

fn validate_html_document(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    if !(lower.contains("<html") || lower.contains("<!doctype html")) || !lower.contains("</html>") {
        return Some("Expected a complete HTML document (doctype/html root and closing </html>).".to_string());
    }
    None
}

fn validate_design_rules(text: &str) -> Option<String> {
    if text.contains("#") || text.contains("DESIGN") || text.len() >= 800 {
        None
    } else {
        Some("DESIGN.md should read like reusable design rules, not raw notes.".to_string())
    }
}

fn validate_skill_instructions(text: &str) -> Option<String> {
    let has_heading = text.lines().any(|line| line.trim_start().starts_with("# "));
    let has_frontmatter = text.starts_with("---") && text.contains("description:");
    if has_heading || has_frontmatter {
        None
    } else {
        Some("Expected a top-level markdown heading or skill frontmatter with usage instructions.".to_string())
    }
}

fn validate_token_css(text: &str, companion: Option<&str>) -> Option<String> {
    let combined = format!("{}\n{}", text, companion.unwrap_or(""));
    if !combined.contains("--") || !combined.contains(':') {
        return Some("colors_and_type.css should define CSS custom properties (tokens).".to_string());
    }
    None
}

fn file_has_preview_manifest(readme: &str, preview_files: &[String]) -> bool {
    if preview_files.is_empty() {
        return true;
    }
    let lower = readme.to_ascii_lowercase();
    let section = lower.find("preview manifest").map(|index| &lower[index..]).unwrap_or(&lower);
    let missing: Vec<&String> = preview_files
        .iter()
        .filter(|path| {
            let name = path.rsplit('/').next().unwrap_or(path);
            !section.contains(&name.to_ascii_lowercase())
        })
        .collect();
    missing.is_empty()
}

pub fn audit_design_system_package(project_path: &Path) -> Result<DesignSystemAudit, String> {
    let meta = fs::metadata(project_path)
        .map_err(|err| format!("读取设计系统包失败（{}）：{err}", project_path.display()))?;
    if !meta.is_dir() {
        return Err(format!("设计系统包路径不是目录：{}", project_path.display()));
    }
    let files = list_audit_files(project_path)?;
    let file_set: HashSet<String> = files.iter().cloned().collect();
    let mut audit = DesignSystemAudit {
        ok: true,
        project_path: project_path.display().to_string(),
        files_inspected: files.len(),
        errors: Vec::new(),
        warnings: Vec::new(),
    };
    let require_file = |audit: &mut DesignSystemAudit, path: &str, message: &str| {
        if !file_set.contains(path) {
            audit.push("error", "missing_required_file", message, Some(path));
        }
    };
    require_file(&mut audit, "DESIGN.md", "Design-system packages need DESIGN.md as the canonical system rules.");
    require_file(&mut audit, "README.md", "Design-system packages need README.md so the system is reusable outside this project.");
    require_file(&mut audit, "SKILL.md", "Design-system packages need SKILL.md with agent-facing usage instructions.");
    require_file(
        &mut audit,
        "colors_and_type.css",
        "Design-system packages need colors_and_type.css for reusable color and typography foundations.",
    );

    let require_content = |audit: &mut DesignSystemAudit,
                           path: &str,
                           min_bytes: usize,
                           code: &str,
                           message: &str,
                           validate: Option<fn(&str) -> Option<String>>| {
        if !file_set.contains(path) {
            return;
        }
        let Some(text) = read_audit_text(project_path, path) else {
            audit.push("error", "unreadable_file", format!("无法读取 {path}"), Some(path));
            return;
        };
        if text.len() < min_bytes {
            audit.push("error", code, message.to_string(), Some(path));
            return;
        }
        if let Some(validator) = validate {
            if let Some(issue) = validator(&text) {
                audit.push("error", code, issue, Some(path));
            }
        }
    };

    let companion_tokens = if file_set.contains("tokens.css") {
        read_audit_text(project_path, "tokens.css")
    } else {
        None
    };
    require_content(
        &mut audit,
        "DESIGN.md",
        800,
        "thin_design_rules",
        "DESIGN.md is too thin to be a reusable rules document; include source-backed context, foundations, tokens, components, motion, voice, and anti-patterns.",
        Some(validate_design_rules),
    );
    require_content(
        &mut audit,
        "README.md",
        600,
        "thin_readme",
        "README.md is too thin to explain the package, source evidence, generated files, and reuse workflow.",
        Some(|text: &str| if text.lines().any(|line| line.trim_start().starts_with("# ")) { None } else { Some("Expected a top-level markdown heading.".to_string()) }),
    );
    require_content(
        &mut audit,
        "SKILL.md",
        500,
        "thin_skill",
        "SKILL.md is too thin to guide future agents on how to use this design system.",
        Some(validate_skill_instructions),
    );
    if let Some(text) = file_set.contains("colors_and_type.css").then(|| read_audit_text(project_path, "colors_and_type.css")).flatten() {
        if text.len() < 500 {
            audit.push("error", "thin_token_css", "colors_and_type.css is too thin to carry reusable color and typography foundations.", Some("colors_and_type.css"));
        } else if let Some(issue) = validate_token_css(&text, companion_tokens.as_deref()) {
            audit.push("error", "thin_token_css", issue, Some("colors_and_type.css"));
        }
    }

    let preview_files: Vec<String> = files
        .iter()
        .filter(|path| regex_match(r"^preview/.+\.html$", path))
        .cloned()
        .collect();
    if preview_files.len() < 6 {
        audit.push(
            "error",
            "insufficient_preview_cards",
            format!("Expected at least 6 focused preview HTML cards, found {}.", preview_files.len()),
            Some("preview/"),
        );
    }
    let require_preview_category = |audit: &mut DesignSystemAudit, pattern: &str, code: &str, message: &str| {
        if !preview_files.iter().any(|path| regex_match(pattern, &path.to_ascii_lowercase())) {
            audit.push("error", code, message, Some("preview/"));
        }
    };
    require_preview_category(&mut audit, r"^preview/colors-[^/]+\.html$", "missing_color_preview", "Expected at least one focused color preview card such as preview/colors-primary.html.");
    require_preview_category(&mut audit, r"^preview/typography-specimens\.html$", "missing_typography_preview", "Expected preview/typography-specimens.html.");
    require_preview_category(&mut audit, r"^preview/spacing-[^/]+\.html$", "missing_spacing_preview", "Expected at least one focused spacing preview card such as preview/spacing-tokens.html.");
    require_preview_category(&mut audit, r"^preview/components-[^/]+\.html$", "missing_component_preview", "Expected at least one focused component preview card such as preview/components-buttons.html.");
    for file_path in &preview_files {
        require_content(
            &mut audit,
            file_path,
            900,
            "thin_preview_card",
            &format!("{file_path} is too thin to be a reviewable focused preview card."),
            Some(validate_html_document),
        );
    }

    require_file(&mut audit, "ui_kits/app/index.html", "Design-system packages need an applied interface kit at ui_kits/app/index.html.");
    require_content(
        &mut audit,
        "ui_kits/app/index.html",
        900,
        "thin_ui_kit",
        "ui_kits/app/index.html is too thin; include an applied interface example with real layout, components, and states.",
        Some(validate_html_document),
    );
    if !file_set.contains("ui_kits/app/README.md") {
        audit.push("warning", "missing_ui_kit_readme", "Add ui_kits/app/README.md so future projects know how to reuse the applied UI kit.", Some("ui_kits/app/README.md"));
    }

    // 规则与清单同步
    let readme_text = read_audit_text(project_path, "README.md");
    let skill_text = read_audit_text(project_path, "SKILL.md");
    let design_text = read_audit_text(project_path, "DESIGN.md");
    if let Some(text) = &readme_text {
        for needle in ["DESIGN.md", "colors_and_type.css", "preview/", "ui_kits/app"] {
            if !text.contains(needle) {
                audit.push("warning", "readme_missing_reference", format!("README.md should reference `{needle}` so the package is self-describing."), Some("README.md"));
            }
        }
        if !file_has_preview_manifest(text, &preview_files) {
            audit.push("error", "readme_missing_preview_manifest", "README.md should include a concrete `## Preview Manifest` listing every generated preview/*.html card.", Some("README.md"));
        }
        let lower = text.to_ascii_lowercase();
        if !lower.contains("product overview") && !lower.contains("product context") && !lower.contains("overview") {
            audit.push("warning", "readme_missing_product_overview", "README.md should include a source-backed Product Overview or Product Context section.", Some("README.md"));
        }
    }
    if let Some(text) = &skill_text {
        if !text.starts_with("---") || !text.contains("name:") || !text.contains("description:") {
            audit.push("warning", "missing_skill_frontmatter", "SKILL.md should include YAML frontmatter with name, description, and user-invocable.", Some("SKILL.md"));
        }
        for needle in ["DESIGN.md", "colors_and_type.css", "preview/", "ui_kits/app"] {
            if !text.contains(needle) {
                audit.push("warning", "skill_missing_reference", format!("SKILL.md should tell future agents to read `{needle}`."), Some("SKILL.md"));
            }
        }
    }
    if design_text.as_deref().map(str::trim).unwrap_or("").is_empty() && file_set.contains("DESIGN.md") {
        audit.push("error", "empty_design_rules", "DESIGN.md must contain reusable rules.", Some("DESIGN.md"));
    }

    const STALE_PATHS: [&str; 6] = [
        "preview/colors-node-types.html",
        "preview/colors-ui-palette.html",
        "preview/typography-scale.html",
        "preview/spacing-system.html",
        "preview/logo-variants.html",
        "ui_kits/generated_interface/",
    ];
    for doc_path in ["DESIGN.md", "README.md", "SKILL.md", "ui_kits/app/README.md"] {
        if let Some(text) = read_audit_text(project_path, doc_path) {
            let stale: Vec<&str> = STALE_PATHS.iter().copied().filter(|stale| text.contains(stale)).collect();
            if !stale.is_empty() {
                audit.push(
                    "error",
                    "stale_package_manifest_references",
                    format!("Package documentation still references old scaffold paths: {}. Rewrite it to point at preview/* focused cards and ui_kits/app/.", stale.join(", ")),
                    Some(doc_path),
                );
            }
        }
    }

    // 证据链与资产/字体保留
    let evidence_notes: Vec<String> = files
        .iter()
        .filter(|path| regex_match(r"^context/(github|local-code)/[^/]+\.md$", path))
        .cloned()
        .collect();
    let snapshot_files: Vec<String> = files
        .iter()
        .filter(|path| regex_match(r"^context/(github|local-code)/[^/]+/files/", path))
        .cloned()
        .collect();
    let manifest_text = read_audit_text(project_path, SOURCE_CONTEXT_MANIFEST);
    if let Some(manifest) = &manifest_text {
        let requires_local = manifest.contains("Local code intake required: yes");
        if requires_local && !evidence_notes.iter().any(|path| path.starts_with("context/local-code/")) {
            audit.push("error", "missing_local_evidence", "Linked local folders require context/local-code/*.md evidence notes before final design-system files are trusted.", Some("context/local-code/"));
        }
        if requires_local && !snapshot_files.iter().any(|path| path.starts_with("context/local-code/")) {
            audit.push("error", "missing_evidence_snapshot_files", "Evidence notes exist but no command-written snapshot files were found under context/local-code/*/files/.", Some("context/local-code/"));
        }
    }
    for note in &evidence_notes {
        if let Some(text) = read_audit_text(project_path, note) {
            let count = Regex::new(r"Snapshot files written:\s*(\d+)")
                .ok()
                .and_then(|re| re.captures(&text))
                .and_then(|captures| captures.get(1))
                .and_then(|value| value.as_str().parse::<usize>().ok())
                .unwrap_or(0);
            if count == 0 {
                audit.push("error", "empty_evidence_snapshot", "Evidence note reports zero snapshot files; rerun bounded intake before drafting final artifacts.", Some(note));
            }
        }
    }

    let snapshot_image_assets: Vec<&String> = snapshot_files
        .iter()
        .filter(|path| regex_match(r"\.(svg|png|jpe?g|webp|ico)$", &path.to_ascii_lowercase()))
        .filter(|path| regex_match(r"(logo|icon|avatar|tray|brand|wordmark|mark)", &path.to_ascii_lowercase()))
        .collect();
    let snapshot_fonts: Vec<&String> = snapshot_files
        .iter()
        .filter(|path| regex_match(r"\.(ttf|otf|woff2?)$", &path.to_ascii_lowercase()))
        .collect();
    let preserved_assets: Vec<String> = files
        .iter()
        .filter(|path| regex_match(r"^(assets|build)/.+\.(svg|png|jpe?g|webp|ico)$", &path.to_ascii_lowercase()))
        .cloned()
        .collect();
    let preserved_fonts: Vec<String> = files
        .iter()
        .filter(|path| regex_match(r"^fonts/.+\.(ttf|otf|woff2?|css)$", &path.to_ascii_lowercase()))
        .cloned()
        .collect();
    if !snapshot_image_assets.is_empty() {
        if preserved_assets.is_empty() {
            audit.push("error", "missing_preserved_assets", "Source evidence includes brand assets; preserve selected logos/icons/avatars under assets/ or build/.", Some("assets/"));
        }
        let required = snapshot_image_assets.len().min(3);
        if snapshot_image_assets.len() >= 3 && preserved_assets.len() < required {
            audit.push("error", "insufficient_preserved_assets", format!("Source evidence includes {} brand asset snapshots; preserve at least {} representative files under assets/ or build/. Found {}.", snapshot_image_assets.len(), required, preserved_assets.len()), Some("assets/"));
        }
        if !file_set.contains("preview/brand-assets.html") {
            audit.push("error", "missing_brand_assets_preview", "Source evidence includes brand assets; add preview/brand-assets.html.", Some("preview/brand-assets.html"));
        } else if let Some(preview) = read_audit_text(project_path, "preview/brand-assets.html") {
            let referenced = preserved_assets
                .iter()
                .filter(|path| preview.contains(path.rsplit('/').next().unwrap_or(path)))
                .count();
            let required = preserved_assets.len().min(2);
            if referenced < required {
                audit.push("warning", "brand_assets_preview_not_using_preserved_assets", format!("preview/brand-assets.html should visibly reference at least {required} preserved asset file(s) from assets/ or build/. Found {referenced}."), Some("preview/brand-assets.html"));
            }
        }
    }
    if !snapshot_fonts.is_empty() {
        if preserved_fonts.is_empty() {
            audit.push("error", "missing_preserved_fonts", "Source evidence includes font files; preserve selected fonts under fonts/ and bind them in colors_and_type.css.", Some("fonts/"));
        }
        if let Some(css) = read_audit_text(project_path, "colors_and_type.css") {
            let bound = css.contains("@font-face") || css.contains("@import") || css.contains("url(");
            if !bound {
                audit.push("error", "font_tokens_not_bound", "Source font files are preserved under fonts/, but colors_and_type.css does not bind them with @font-face, @import, or a url(...) reference.", Some("colors_and_type.css"));
            }
        }
        let required = snapshot_fonts.len().min(3);
        if snapshot_fonts.len() >= 3 && preserved_fonts.len() < required {
            audit.push("error", "insufficient_preserved_fonts", format!("Source evidence includes {} font snapshots; preserve at least {} representative font files or declarations under fonts/. Found {}.", snapshot_fonts.len(), required, preserved_fonts.len()), Some("fonts/"));
        }
    }

    let component_snapshots: Vec<&String> = snapshot_files
        .iter()
        .filter(|path| {
            let lower = path.to_ascii_lowercase();
            regex_match(r"\.(tsx|ts|jsx|js|css|scss|less)$", &lower)
                && regex_match(r"(components?|ui|app|layout|shell|navbar|sidebar|chat|input|composer|assistant|message)", &lower)
        })
        .collect();
    let ui_kit_components: Vec<String> = files
        .iter()
        .filter(|path| regex_match(r"^ui_kits/app/components/.+\.(jsx|tsx|js|ts|css|html)$", &path.to_ascii_lowercase()))
        .cloned()
        .collect();
    if component_snapshots.len() >= 3 && ui_kit_components.len() < 3 {
        audit.push("error", "missing_modular_ui_kit", format!("Source evidence includes reusable product components; add at least 3 reusable files under ui_kits/app/components/. Found {}.", ui_kit_components.len()), Some("ui_kits/app/components/"));
    }
    if component_snapshots.len() >= 3 {
        let source_examples: Vec<String> = files
            .iter()
            .filter(|path| regex_match(r"^source_examples/.+\.(tsx|ts|jsx|js|css|html)$", &path.to_ascii_lowercase()))
            .cloned()
            .collect();
        if source_examples.is_empty() {
            audit.push("error", "missing_source_component_examples", "Source evidence includes component snapshots; preserve high-signal examples under source_examples/ outside context/.", Some("source_examples/"));
        } else if source_examples.len() < 3 && component_snapshots.len() >= 6 {
            audit.push("warning", "thin_source_component_examples", format!("Source evidence includes {} component snapshots; preserve at least 3 high-signal examples under source_examples/. Found {}.", component_snapshots.len(), source_examples.len()), Some("source_examples/"));
        }
    }
    if let Some(ui_kit_index) = read_audit_text(project_path, "ui_kits/app/index.html") {
        if file_set.contains("colors_and_type.css") && !ui_kit_index.contains("colors_and_type.css") {
            audit.push("error", "ui_kit_missing_token_stylesheet", "ui_kits/app/index.html must load colors_and_type.css so the applied interface kit uses the extracted design tokens.", Some("ui_kits/app/index.html"));
        }
        if ui_kit_components.len() >= 3 {
            let referenced = ui_kit_components
                .iter()
                .filter(|path| {
                    let name = path.rsplit('/').next().unwrap_or(path);
                    ui_kit_index.contains(name)
                })
                .count();
            let required = ui_kit_components.len().min(3);
            if referenced < required {
                audit.push("error", "ui_kit_index_missing_component_references", format!("ui_kits/app/index.html must load or compose at least {required} modular component file(s) from ui_kits/app/components/. Found {referenced}."), Some("ui_kits/app/index.html"));
            }
        }
    }

    audit.ok = audit.errors.is_empty();
    Ok(audit)
}

// ───────────────────────── Tauri 命令 ─────────────────────────

#[tauri::command]
pub fn list_design_systems(
    app: AppHandle,
    db: State<'_, Database>,
    workspace_id: String,
) -> Result<Vec<DesignSystemRecord>, String> {
    let conn = db.connection();
    let workspace_id = workspace_id.trim().to_string();
    crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
    list_records(&conn, &workspace_id)
}

#[tauri::command]
pub fn get_design_system(db: State<'_, Database>, id: String) -> Result<Option<DesignSystemRecord>, String> {
    let conn = db.connection();
    get_record(&conn, &id)
}

#[tauri::command]
pub fn collect_local_design_evidence(
    app: AppHandle,
    db: State<'_, Database>,
    project_id: String,
    folders: Vec<String>,
    max_files: Option<usize>,
) -> Result<Vec<EvidenceCollectionReport>, String> {
    let conn = db.connection();
    let workspace = project_workspace_path_for(&app, &conn, &project_id)?;
    fs::create_dir_all(&workspace).map_err(|err| format!("创建工作区失败：{err}"))?;
    let limit = max_files.unwrap_or(DEFAULT_LOCAL_CONTEXT_MAX_FILES);
    let mut used = HashSet::new();
    let mut reports = Vec::new();
    for folder in clean_list(&folders) {
        let source_name = unique_source_name(&workspace, Path::new(&folder), &mut used);
        let report = collect_and_write_local_evidence(&workspace, Path::new(&folder), limit, source_name)?;
        reports.push(report);
    }
    Ok(reports)
}

#[tauri::command]
pub fn create_design_system(
    app: AppHandle,
    db: State<'_, Database>,
    input: DesignSystemInput,
) -> Result<DesignSystemCreationResult, String> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err("缺少设计系统项目 ID".to_string());
    }
    let conn = db.connection();
    if !project_exists(&conn, &project_id)? {
        return Err(format!("项目不存在：{project_id}"));
    }
    let workspace = project_workspace_path_for(&app, &conn, &project_id)?;
    fs::create_dir_all(&workspace).map_err(|err| format!("创建设计系统工作区失败：{err}"))?;

    let source_urls = clean_list(&input.source_urls);
    let github_urls = clean_list(&input.github_urls);
    let figma_urls = clean_list(&input.figma_urls);
    let code_folders = clean_list(&input.code_folders);
    let asset_files = clean_list(&input.asset_files);
    let company = clean_opt(input.company);
    let notes = clean_opt(input.notes);
    let import_mode = normalize_import_mode(input.import_mode.as_deref())?;
    let name = infer_design_system_title(input.name.as_deref(), company.as_deref(), &source_urls);

    let mut used = HashSet::new();
    let mut evidence = Vec::new();
    for folder in &code_folders {
        let source_name = unique_source_name(&workspace, Path::new(folder), &mut used);
        let report = collect_and_write_local_evidence(
            &workspace,
            Path::new(folder),
            DEFAULT_LOCAL_CONTEXT_MAX_FILES,
            source_name,
        )?;
        evidence.push(report);
    }
    let copied_assets = copy_user_assets(&workspace, &asset_files)?;

    let now = now_ms();
    let record = DesignSystemRecord {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: project_id.clone(),
        name: name.clone(),
        status: "draft".to_string(),
        import_mode,
        company,
        notes,
        source_urls,
        github_urls,
        figma_urls,
        code_folders,
        asset_files,
        created_at: now,
        updated_at: now,
    };
    let manifest = build_source_context_manifest(&record, &evidence, &copied_assets);
    let manifest_path = workspace.join(SOURCE_CONTEXT_MANIFEST);
    if let Some(parent) = manifest_path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("创建来源清单目录失败：{err}"))?;
    }
    fs::write(&manifest_path, manifest).map_err(|err| format!("写入来源清单失败：{err}"))?;

    conn.execute(
        "INSERT INTO design_systems (
            id, project_id, name, status, import_mode, company, notes,
            source_urls_json, github_urls_json, figma_urls_json, code_folders_json, asset_files_json,
            created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
        params![
            record.id,
            record.project_id,
            record.name,
            record.status,
            record.import_mode,
            record.company,
            record.notes,
            to_json_list(&record.source_urls),
            to_json_list(&record.github_urls),
            to_json_list(&record.figma_urls),
            to_json_list(&record.code_folders),
            to_json_list(&record.asset_files),
            now,
        ],
    )
    .map_err(|err| format!("创建设计系统失败：{err}"))?;

    let creation_prompt = build_creation_prompt(&record, &evidence, SOURCE_CONTEXT_MANIFEST, &copied_assets);
    Ok(DesignSystemCreationResult {
        system: record,
        creation_prompt,
        evidence,
        manifest_path: SOURCE_CONTEXT_MANIFEST.to_string(),
    })
}

#[tauri::command]
pub fn update_design_system(
    db: State<'_, Database>,
    id: String,
    patch: DesignSystemPatch,
) -> Result<DesignSystemRecord, String> {
    let conn = db.connection();
    let current = get_record(&conn, &id)?.ok_or_else(|| format!("设计系统不存在：{id}"))?;
    let name = clean_opt(patch.name).unwrap_or(current.name.clone());
    let status = match patch.status {
        Some(value) => normalize_status(&value)?,
        None => current.status.clone(),
    };
    let import_mode = match patch.import_mode {
        Some(value) => normalize_import_mode(Some(&value))?,
        None => current.import_mode.clone(),
    };
    let company = patch.company.map(|value| clean_opt(Some(value))).unwrap_or(current.company);
    let notes = patch.notes.map(|value| clean_opt(Some(value))).unwrap_or(current.notes);
    let source_urls = patch.source_urls.map(|values| clean_list(&values)).unwrap_or(current.source_urls);
    let github_urls = patch.github_urls.map(|values| clean_list(&values)).unwrap_or(current.github_urls);
    let figma_urls = patch.figma_urls.map(|values| clean_list(&values)).unwrap_or(current.figma_urls);
    let code_folders = patch.code_folders.map(|values| clean_list(&values)).unwrap_or(current.code_folders);
    let asset_files = patch.asset_files.map(|values| clean_list(&values)).unwrap_or(current.asset_files);
    let now = now_ms();
    conn.execute(
        "UPDATE design_systems SET
           name = ?2, status = ?3, import_mode = ?4, company = ?5, notes = ?6,
           source_urls_json = ?7, github_urls_json = ?8, figma_urls_json = ?9,
           code_folders_json = ?10, asset_files_json = ?11, updated_at = ?12
         WHERE id = ?1",
        params![
            id,
            name,
            status,
            import_mode,
            company,
            notes,
            to_json_list(&source_urls),
            to_json_list(&github_urls),
            to_json_list(&figma_urls),
            to_json_list(&code_folders),
            to_json_list(&asset_files),
            now,
        ],
    )
    .map_err(|err| format!("更新设计系统失败：{err}"))?;
    get_record(&conn, &id)?.ok_or_else(|| format!("设计系统不存在：{id}"))
}

#[tauri::command]
pub fn delete_design_system(db: State<'_, Database>, id: String) -> Result<(), String> {
    let conn = db.connection();
    let changed = conn
        .execute("DELETE FROM design_systems WHERE id = ?1", params![id])
        .map_err(|err| format!("删除设计系统失败：{err}"))?;
    if changed == 0 {
        return Err(format!("设计系统不存在：{id}"));
    }
    Ok(())
}

#[tauri::command]
pub fn audit_design_system(
    app: AppHandle,
    db: State<'_, Database>,
    id: String,
) -> Result<DesignSystemAudit, String> {
    let conn = db.connection();
    let record = get_record(&conn, &id)?.ok_or_else(|| format!("设计系统不存在：{id}"))?;
    let workspace = workspace_for_design_project(&app, &conn, &record)?;
    audit_design_system_package(&workspace)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "mainline-design-system-{tag}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_file(root: &Path, relative: &str, content: &str) {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    #[test]
    fn select_design_files_prefers_readme_and_skips_noise() {
        let paths = vec![
            "node_modules/pkg/index.css".to_string(),
            "package-lock.json".to_string(),
            "src/components/Button.tsx".to_string(),
            "src/theme/tokens.css".to_string(),
            "README.md".to_string(),
            "tests/button.test.tsx".to_string(),
        ];
        let selected = select_design_files_with_preferred_readme(&paths, 3);
        assert_eq!(selected.first().map(String::as_str), Some("README.md"));
        assert!(selected.iter().any(|path| path == "src/theme/tokens.css"));
        assert!(selected.iter().any(|path| path == "src/components/Button.tsx"));
        assert!(!selected.iter().any(|path| path.contains("node_modules")));
        assert!(!selected.iter().any(|path| path.contains("lock")));
        assert!(!selected.iter().any(|path| path.contains("tests/")));
    }

    #[test]
    fn collect_local_evidence_writes_notes_snapshots_and_preserves_assets() {
        let workspace = temp_workspace("workspace");
        let source = temp_workspace("source");
        write_file(&source, "README.md", "# Product\n\nA chat workspace with a brand palette and tokens.");
        write_file(&source, "package.json", r#"{"name":"demo","dependencies":{"react":"18"}}"#);
        write_file(&source, "src/theme/tokens.css", ":root { --accent: oklch(60% 0.2 30); }");
        write_file(&source, "src/components/ChatInput.tsx", "export function ChatInput() { return <button>Send</button>; }");
        write_file(&source, "assets/brand-logo.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
        write_file(&source, "node_modules/pkg/index.css", "body { color: red; }");

        let report = collect_and_write_local_evidence(&workspace, &source, 10, "demo".to_string()).unwrap();
        assert!(report.snapshot_count >= 4);
        assert!(workspace.join(&report.evidence_path).is_file());
        let note = fs::read_to_string(workspace.join(&report.evidence_path)).unwrap();
        assert!(note.contains("Snapshot files written:"));
        assert!(note.contains("src/components/ChatInput.tsx"));
        assert!(!note.contains("node_modules/pkg/index.css"));
        assert!(workspace.join("assets/brand-logo.svg").is_file());
        assert!(report.materialized_files.iter().any(|path| path == "assets/brand-logo.svg"));
        let _ = fs::remove_dir_all(&workspace);
        let _ = fs::remove_dir_all(&source);
    }

    #[test]
    fn audit_flags_missing_files_and_passes_complete_package() {
        let workspace = temp_workspace("audit");
        let empty = audit_design_system_package(&workspace).unwrap();
        assert!(!empty.ok);
        assert!(empty.errors.iter().any(|issue| issue.code == "missing_required_file"));

        write_file(&workspace, "DESIGN.md", &format!("# Demo Design System\n\n{}", "Color and typography rules. ".repeat(60)));
        write_file(&workspace, "README.md", &format!("# Demo\n\n## Product Overview\n\nA demo product with surfaces and capabilities.\n\n## Preview Manifest\n\n- preview/colors-primary.html\n- preview/typography-specimens.html\n- preview/spacing-tokens.html\n- preview/components-buttons.html\n- preview/colors-dark.html\n- preview/spacing-radius.html\n\nRead DESIGN.md and colors_and_type.css before reuse. preview/ and ui_kits/app are included.\n\n{}", "Reuse workflow. ".repeat(40)));
        write_file(&workspace, "SKILL.md", &format!("---\nname: demo\ndescription: demo design system\nuser-invocable: true\n---\n\n# Demo Skill\n\n**What is inside:** DESIGN.md README.md colors_and_type.css preview/ ui_kits/app/\n\n**Source context:** source evidence local folder\n\n**When to use this skill:** prototypes and interfaces\n\n**How to use:** Read README.md DESIGN.md colors_and_type.css preview/ ui_kits/app/\n\n**Design system highlights:** colors typography spacing radius\n\n{}", "Details. ".repeat(80)));
        write_file(&workspace, "colors_and_type.css", &format!(":root {{ --bg: oklch(1 0 0); --accent: oklch(60% 0.2 30); }}\n{}", "/* tokens */ ".repeat(80)));
        for (name, label) in [
            ("colors-primary", "Color"),
            ("colors-dark", "Dark"),
            ("typography-specimens", "Typography"),
            ("spacing-tokens", "Spacing"),
            ("spacing-radius", "Radius"),
            ("components-buttons", "Buttons"),
        ] {
            write_file(&workspace, &format!("preview/{name}.html"), &format!("<!doctype html><html><head><link rel=\"stylesheet\" href=\"../colors_and_type.css\"></head><body><h1>{label}</h1><button>Action</button>{}</body></html>", "<p>Focused preview content.</p>".repeat(50)));
        }
        write_file(&workspace, "ui_kits/app/index.html", &format!("<!doctype html><html><head><link rel=\"stylesheet\" href=\"../../colors_and_type.css\"></head><body><div id=\"app\"></div>{}</body></html>", "<p>Applied kit.</p>".repeat(80)));
        write_file(&workspace, "ui_kits/app/README.md", "# Applied kit\n\nRead DESIGN.md, colors_and_type.css, preview/ and ui_kits/app/ to reuse this kit with source evidence and preserved assets/fonts.");
        let audit = audit_design_system_package(&workspace).unwrap();
        assert!(audit.ok, "unexpected errors: {:?}", audit.errors);
        let _ = fs::remove_dir_all(&workspace);
    }

    #[test]
    fn audit_requires_local_evidence_and_font_binding_when_manifest_says_so() {
        let workspace = temp_workspace("audit-evidence");
        write_file(&workspace, "DESIGN.md", &format!("# Demo\n\n{}", "Rules. ".repeat(100)));
        write_file(&workspace, "README.md", &format!("# Demo\n\n{}", "Readme. ".repeat(100)));
        write_file(&workspace, "SKILL.md", &format!("# Skill\n\n{}", "Usage. ".repeat(100)));
        write_file(&workspace, "colors_and_type.css", &format!(":root {{ --bg: white; }}\n{}", "/* css */ ".repeat(60)));
        write_file(&workspace, "ui_kits/app/index.html", &format!("<!doctype html><html><body>{}</body></html>", "kit ".repeat(200)));
        for (name, label) in [
            ("colors-primary", "Color"),
            ("colors-dark", "Dark"),
            ("typography-specimens", "Typography"),
            ("spacing-tokens", "Spacing"),
            ("spacing-radius", "Radius"),
            ("components-buttons", "Buttons"),
        ] {
            write_file(&workspace, &format!("preview/{name}.html"), &format!("<!doctype html><html><body><h1>{label}</h1>{}</body></html>", "content ".repeat(120)));
        }
        write_file(&workspace, "context/source-context.md", "## Local Code\n\nLocal code intake required: yes\n\n- /tmp/local\n");
        write_file(&workspace, "context/local-code/demo/files/fonts/Brand.ttf", "font-bytes");
        let audit = audit_design_system_package(&workspace).unwrap();
        assert!(audit.errors.iter().any(|issue| issue.code == "missing_local_evidence"));
        let _ = fs::remove_dir_all(&workspace);
    }
}

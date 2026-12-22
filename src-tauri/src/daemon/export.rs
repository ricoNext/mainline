//! 原型导出：ZIP 归档、独立 HTML（依赖内联）与导出清单。
//!
//! 对齐 OpenDesign 的原型导出能力：ZIP 包含完整项目文件树并补充
//! `design-handoff.md` / `design-manifest.json`；独立 HTML 把本地 CSS、JS、
//! 图片与字体内联成可直接打开的单文件；导出清单描述文件角色与入口。

use std::collections::HashSet;
use std::fs;
use std::io::{Cursor, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

use base64::Engine;
use regex::Regex;
use serde_json::{Value, json};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::storage::Database;
use super::prototype;
use super::sessions;

const MAX_INLINE_FILE_BYTES: u64 = 20 * 1024 * 1024;

static LINK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?is)<link\b[^>]*>"#).unwrap());
static SCRIPT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?is)<script\b([^>]*)>(.*?)</script>"#).unwrap());
static ATTR_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?is)([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')"#).unwrap());
static CSS_URL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)url\(\s*['"]?([^'")]+?)['"]?\s*\)"#).unwrap());
static CSS_IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)@import\s+(?:url\(\s*)?['"]?([^'");]+?)['"]?\s*\)?\s*;"#).unwrap()
});
static IMG_SRC_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)(<img\b[^>]*?\bsrc\s*=\s*)("([^"]*)"|'([^']*)')"#).unwrap()
});
static IFRAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<iframe\b([^>]*?)\bsrc\s*=\s*("([^"]*)"|'([^']*)')([^>]*)>\s*</iframe>"#).unwrap()
});

fn escape_html_attr(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn html_escape(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn parse_attrs(tag: &str) -> Vec<(String, String)> {
    ATTR_RE
        .captures_iter(tag)
        .filter_map(|captures| {
            let name = captures.get(1)?.as_str().to_ascii_lowercase();
            let value = captures
                .get(3)
                .or_else(|| captures.get(4))
                .map(|m| m.as_str().to_string())
                .unwrap_or_default();
            Some((name, value))
        })
        .collect()
}

fn attr(tag: &str, target: &str) -> Option<String> {
    parse_attrs(tag)
        .into_iter()
        .find(|(name, _)| name == target)
        .map(|(_, value)| value)
}

fn is_external(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.is_empty()
        || trimmed.starts_with('#')
        || trimmed.starts_with("data:")
        || trimmed.starts_with("blob:")
        || trimmed.starts_with("http:")
        || trimmed.starts_with("https:")
        || trimmed.starts_with("//")
        || trimmed.starts_with("mailto:")
        || trimmed.starts_with("javascript:")
}

/// 解析相对当前文件的引用为工作目录内的规范相对路径；越界或不存在返回 None。
fn resolve_reference(workspace: &Path, current_rel: &str, reference: &str) -> Option<String> {
    let reference = reference.trim();
    if is_external(reference) {
        return None;
    }
    let clean = reference.split(['?', '#']).next().unwrap_or(reference).trim();
    if clean.is_empty() {
        return None;
    }
    let root = workspace.canonicalize().ok()?;
    let mut parts: Vec<String> = Vec::new();
    if clean.starts_with('/') {
        // 以项目根为基准
    } else if let Some(parent) = Path::new(current_rel).parent() {
        for component in parent.components() {
            if let Component::Normal(part) = component {
                parts.push(part.to_string_lossy().into_owned());
            }
        }
    }
    for part in clean.trim_start_matches('/').replace('\\', "/").split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other.to_string()),
        }
    }
    if parts.is_empty() {
        return None;
    }
    let relative = parts.join("/");
    let full = root.join(&relative);
    let canonical = full.canonicalize().ok()?;
    if !canonical.starts_with(&root) || !canonical.is_file() {
        return None;
    }
    Some(relative)
}

fn mime_for(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "html" | "htm" => "text/html",
        _ => "application/octet-stream",
    }
}

fn read_limited(path: &Path) -> Option<Vec<u8>> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > MAX_INLINE_FILE_BYTES {
        return None;
    }
    fs::read(path).ok()
}

fn data_url(workspace: &Path, relative: &str) -> Option<String> {
    let bytes = read_limited(&workspace.join(relative))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{};base64,{encoded}", mime_for(relative)))
}

fn inline_css(
    workspace: &Path,
    css_rel: &str,
    depth: usize,
    seen: &mut HashSet<String>,
) -> String {
    let path = workspace.join(css_rel);
    let Ok(raw) = fs::read_to_string(path) else {
        return String::new();
    };
    let mut css = raw;
    if depth < 6 && seen.insert(css_rel.to_string()) {
        let mut imports = Vec::new();
        for captures in CSS_IMPORT_RE.captures_iter(&css) {
            let reference = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            if let Some(relative) = resolve_reference(workspace, css_rel, reference) {
                imports.push((captures.get(0).unwrap().as_str().to_string(), relative));
            }
        }
        for (whole, relative) in imports {
            let nested = inline_css(workspace, &relative, depth + 1, seen);
            css = css.replace(&whole, &format!("/* inlined: {relative} */\n{nested}"));
        }
        seen.remove(css_rel);
    }
    // url() 内联为 data URL
    let workspace_owned = workspace.to_path_buf();
    CSS_URL_RE
        .replace_all(&css, move |captures: &regex::Captures| {
            let reference = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            if let Some(relative) = resolve_reference(&workspace_owned, css_rel, reference) {
                if let Some(url) = data_url(&workspace_owned, &relative) {
                    return format!("url(\"{url}\")");
                }
            }
            captures.get(0).map(|m| m.as_str().to_string()).unwrap_or_default()
        })
        .into_owned()
}

fn inline_js(workspace: &Path, js_rel: &str) -> String {
    let Ok(raw) = fs::read_to_string(workspace.join(js_rel)) else {
        return String::new();
    };
    raw.replace("</script", "<\\/script")
}

fn strip_attr(attrs: &str, name: &str) -> String {
    let pattern = format!(r#"(?i)\b{}\s*=\s*("[^"]*"|'[^']*')"#, regex::escape(name));
    Regex::new(&pattern)
        .map(|re| re.replace_all(attrs, "").into_owned())
        .unwrap_or_else(|_| attrs.to_string())
}

fn inline_html_document(
    workspace: &Path,
    relative: &str,
    depth: usize,
    seen: &mut HashSet<String>,
) -> Result<String, String> {
    if depth > 5 {
        return Err("嵌套页面过深，无法内联".to_string());
    }
    let path = workspace.join(relative);
    let raw = fs::read_to_string(&path).map_err(|err| format!("读取 {relative} 失败：{err}"))?;
    let mut html = raw;

    // <link rel="stylesheet" href="..."> -> <style>
    let link_matches: Vec<String> = LINK_RE
        .find_iter(&html)
        .map(|m| m.as_str().to_string())
        .collect();
    for tag in link_matches {
        let rel = attr(&tag, "rel").unwrap_or_default().to_ascii_lowercase();
        let href = attr(&tag, "href").unwrap_or_default();
        if !rel.split_whitespace().any(|part| part == "stylesheet") {
            continue;
        }
        if let Some(css_rel) = resolve_reference(workspace, relative, &href) {
            if seen.insert(css_rel.clone()) {
                let css = inline_css(workspace, &css_rel, depth + 1, seen);
                seen.remove(&css_rel);
                html = html.replace(
                    &tag,
                    &format!("<style data-inlined-from=\"{}\">\n{}\n</style>", escape_html_attr(&css_rel), css),
                );
            }
        }
    }

    // <script src="..."> -> inline script（本地相对脚本）
    let script_matches: Vec<(String, String)> = SCRIPT_RE
        .captures_iter(&html)
        .map(|caps| {
            (
                caps.get(0).unwrap().as_str().to_string(),
                caps.get(1).unwrap().as_str().to_string(),
            )
        })
        .collect();
    for (whole, attrs) in script_matches {
        let Some(src) = attr(&attrs, "src") else { continue };
        if let Some(js_rel) = resolve_reference(workspace, relative, &src) {
            let body = inline_js(workspace, &js_rel);
            let kept = strip_attr(&attrs, "src");
            html = html.replace(
                &whole,
                &format!("<script{kept} data-inlined-from=\"{}\">\n{body}\n</script>", escape_html_attr(&js_rel)),
            );
        }
    }

    // <img src="..."> -> data URL
    let workspace_owned = workspace.to_path_buf();
    let current = relative.to_string();
    html = IMG_SRC_RE
        .replace_all(&html, move |captures: &regex::Captures| {
            let prefix = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            let reference = captures
                .get(3)
                .or_else(|| captures.get(4))
                .map(|m| m.as_str())
                .unwrap_or("");
            if let Some(asset_rel) = resolve_reference(&workspace_owned, &current, reference) {
                if let Some(url) = data_url(&workspace_owned, &asset_rel) {
                    return format!("{prefix}\"{url}\"");
                }
            }
            captures.get(0).map(|m| m.as_str().to_string()).unwrap_or_default()
        })
        .into_owned();

    // <style> 块中的 url() 内联
    let style_re = Regex::new(r"(?is)(<style\b[^>]*>)(.*?)(</style>)").unwrap();
    let workspace_owned = workspace.to_path_buf();
    let current = relative.to_string();
    html = style_re
        .replace_all(&html, move |captures: &regex::Captures| {
            let open = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            let css = captures.get(2).map(|m| m.as_str()).unwrap_or("");
            let close = captures.get(3).map(|m| m.as_str()).unwrap_or("");
            let rewritten = CSS_URL_RE
                .replace_all(css, |url_caps: &regex::Captures| {
                    let reference = url_caps.get(1).map(|m| m.as_str()).unwrap_or("");
                    if let Some(asset_rel) = resolve_reference(&workspace_owned, &current, reference) {
                        if let Some(url) = data_url(&workspace_owned, &asset_rel) {
                            return format!("url(\"{url}\")");
                        }
                    }
                    url_caps.get(0).map(|m| m.as_str().to_string()).unwrap_or_default()
                })
                .into_owned();
            format!("{open}{rewritten}{close}")
        })
        .into_owned();

    // 本地 HTML iframe -> srcdoc 内联（递归）
    let iframe_matches: Vec<(String, String, String)> = IFRAME_RE
        .captures_iter(&html)
        .filter_map(|caps| {
            let whole = caps.get(0)?.as_str().to_string();
            let before = caps.get(1)?.as_str().to_string();
            let after = caps.get(5)?.as_str().to_string();
            let reference = caps
                .get(3)
                .or_else(|| caps.get(4))
                .map(|m| m.as_str())
                .unwrap_or("")
                .to_string();
            Some((whole, format!("{before} {after}"), reference))
        })
        .collect();
    for (whole, attrs, reference) in iframe_matches {
        if let Some(frame_rel) = resolve_reference(workspace, relative, &reference) {
            if prototype::is_html_path(Path::new(&frame_rel)) && seen.insert(frame_rel.clone()) {
                let nested = inline_html_document(workspace, &frame_rel, depth + 1, seen);
                seen.remove(&frame_rel);
                if let Ok(nested) = nested {
                    let cleaned = strip_attr(&attrs, "src");
                    html = html.replace(
                        &whole,
                        &format!(
                            "<iframe{cleaned} data-inlined-from=\"{}\" srcdoc=\"{}\"></iframe>",
                            escape_html_attr(&frame_rel),
                            escape_html_attr(&nested)
                        ),
                    );
                }
            }
        }
    }

    Ok(html)
}

fn build_manifest(project_id: &str, name: &str, workspace: &Path) -> Result<Value, String> {
    let project = prototype::scan_project(workspace)?;
    let entry = project.entry.as_ref().map(|file| file.relative_path.clone());
    let html_count = project.files.iter().filter(|file| file.kind == "html").count();
    let files: Vec<Value> = project
        .files
        .iter()
        .map(|file| {
            let role = match file.kind.as_str() {
                "html" => {
                    if Some(&file.relative_path) == entry.as_ref() {
                        if html_count > 1 && file.relative_path == prototype::PROTOTYPE_FILE {
                            "launcher-overview"
                        } else {
                            "primary-screen"
                        }
                    } else {
                        "screen"
                    }
                }
                "css" => "stylesheet",
                "js" | "jsx" | "ts" | "tsx" => "script",
                "image" => "asset",
                "font" => "asset",
                _ => "supporting",
            };
            json!({
                "path": file.relative_path,
                "name": file.name,
                "role": role,
                "kind": file.kind,
                "mime": file.mime,
                "size": file.size,
                "manifest": file.manifest,
            })
        })
        .collect();
    Ok(json!({
        "schemaVersion": 1,
        "projectId": project_id,
        "name": name,
        "entry": entry,
        "revision": project.revision,
        "exports": ["html", "zip"],
        "files": files,
    }))
}

fn handoff_markdown(name: &str, manifest: &Value) -> String {
    let entry = manifest
        .get("entry")
        .and_then(Value::as_str)
        .unwrap_or("（无 HTML 入口）");
    let mut lines = vec![
        format!("# {name} · Design Handoff"),
        String::new(),
        format!("- 入口文件：`{entry}`"),
        String::new(),
        "## 文件清单".to_string(),
        String::new(),
    ];
    if let Some(files) = manifest.get("files").and_then(Value::as_array) {
        for file in files {
            let path = file.get("path").and_then(Value::as_str).unwrap_or("");
            let role = file.get("role").and_then(Value::as_str).unwrap_or("supporting");
            let mime = file.get("mime").and_then(Value::as_str).unwrap_or("");
            lines.push(format!("- `{path}` — {role}（{mime}）"));
        }
    }
    lines.push(String::new());
    lines.push("## 说明".to_string());
    lines.push(String::new());
    lines.push("本归档由 Mainline 从原型工作目录导出；保留相对路径即可在浏览器或本地服务器中打开入口文件。".to_string());
    lines.join("\n")
}

/// 导出清单（文件角色、入口、revision）。
#[tauri::command]
pub fn prototype_export_manifest(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    name: Option<String>,
) -> Result<Value, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = {
        let conn = db.connection();
        super::project_workspace_path_for(&app, &conn, &project_id)?
    };
    build_manifest(&project_id, name.as_deref().unwrap_or(&project_id), &workspace)
}

/// 导出 ZIP：完整项目文件树 + design-handoff.md + design-manifest.json。
#[tauri::command]
pub fn export_project_zip(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    destination: String,
    name: Option<String>,
) -> Result<String, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = {
        let conn = db.connection();
        super::project_workspace_path_for(&app, &conn, &project_id)?
    };
    let project = prototype::scan_project(&workspace)?;
    if project.files.is_empty() {
        return Err("项目还没有可导出的文件".to_string());
    }
    let display_name = name.unwrap_or_else(|| project_id.to_string());
    let manifest = build_manifest(&project_id, &display_name, &workspace)?;
    let handoff = handoff_markdown(&display_name, &manifest);

    let mut bytes = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut bytes);
        let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for file in &project.files {
            let raw = fs::read(workspace.join(&file.relative_path))
                .map_err(|err| format!("读取 {} 失败：{err}", file.relative_path))?;
            zip.start_file(&file.relative_path, options)
                .map_err(|err| format!("写入归档失败：{err}"))?;
            zip.write_all(&raw).map_err(|err| format!("写入归档失败：{err}"))?;
        }
        let manifest_json = serde_json::to_string_pretty(&manifest)
            .map_err(|err| format!("序列化导出清单失败：{err}"))?;
        for (name, content) in [
            ("design-manifest.json", manifest_json),
            ("design-handoff.md", handoff),
        ] {
            zip.start_file(name, options)
                .map_err(|err| format!("写入归档失败：{err}"))?;
            zip.write_all(content.as_bytes())
                .map_err(|err| format!("写入归档失败：{err}"))?;
        }
        zip.finish().map_err(|err| format!("完成归档失败：{err}"))?;
    }

    let dest = PathBuf::from(&destination);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("创建导出目录失败：{err}"))?;
    }
    fs::write(&dest, bytes.into_inner()).map_err(|err| format!("写入导出文件失败：{err}"))?;
    Ok(dest.display().to_string())
}

/// 导出独立 HTML：内联本地 CSS、classic JS、图片与字体，输出可直接打开的单文件。
#[tauri::command]
pub fn export_project_html(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    destination: String,
    file: Option<String>,
    title: Option<String>,
) -> Result<String, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = {
        let conn = db.connection();
        super::project_workspace_path_for(&app, &conn, &project_id)?
    };
    let relative = match file.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        Some(file) => {
            let normalized = prototype::normalize_relative_path(file)?;
            if !prototype::is_html_path(Path::new(&normalized)) {
                return Err("独立 HTML 导出只支持 HTML 文件".to_string());
            }
            normalized
        }
        None => prototype::scan_project(&workspace)?
            .entry
            .map(|entry| entry.relative_path)
            .ok_or_else(|| "项目还没有 HTML 入口".to_string())?,
    };
    let mut seen = HashSet::new();
    let mut html = inline_html_document(&workspace, &relative, 0, &mut seen)?;
    if let Some(title) = title.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        if !Regex::new(r"(?i)<title\b").unwrap().is_match(&html) {
            let injected = format!("<title>{}</title>", html_escape(title));
            if let Some(idx) = Regex::new(r"(?i)<head\b[^>]*>").unwrap().find(&html) {
                html.insert_str(idx.end(), &injected);
            }
        }
    }
    // 标注来源，便于排查未内联的远程引用
    let comment = format!("<!-- Mainline standalone export: {relative} -->\n");
    if let Some(idx) = Regex::new(r"(?i)<!doctype[^>]*>").unwrap().find(&html) {
        html.insert_str(idx.end(), &format!("\n{comment}"));
    } else {
        html = format!("{comment}{html}");
    }

    let dest = PathBuf::from(&destination);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("创建导出目录失败：{err}"))?;
    }
    fs::write(&dest, html).map_err(|err| format!("写入导出文件失败：{err}"))?;
    Ok(dest.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mainline-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn manifest_reports_roles_and_entry() {
        let dir = temp_workspace();
        fs::create_dir_all(dir.join("css")).unwrap();
        fs::write(dir.join("index.html"), "<h1>home</h1>").unwrap();
        fs::write(dir.join("about.html"), "<h1>about</h1>").unwrap();
        fs::write(dir.join("css/site.css"), "body{color:red}").unwrap();
        let manifest = build_manifest("p1", "Demo", &dir).unwrap();
        assert_eq!(manifest["entry"], "index.html");
        let css = manifest["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == "css/site.css")
            .unwrap();
        assert_eq!(css["role"], "stylesheet");
        let home = manifest["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == "index.html")
            .unwrap();
        assert_eq!(home["role"], "launcher-overview");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inline_html_embeds_css_js_and_images() {
        let dir = temp_workspace();
        fs::create_dir_all(dir.join("css")).unwrap();
        fs::create_dir_all(dir.join("js")).unwrap();
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("assets/logo.png"), [137u8, 80, 78, 71]).unwrap();
        fs::write(dir.join("css/site.css"), ".logo{background:url(../assets/logo.png)}").unwrap();
        fs::write(dir.join("js/app.js"), "console.log('hi')").unwrap();
        fs::write(
            dir.join("index.html"),
            r#"<html><head><link rel="stylesheet" href="css/site.css"></head><body><img class="logo" src="assets/logo.png"><script src="js/app.js"></script></body></html>"#,
        )
        .unwrap();
        let mut seen = HashSet::new();
        let html = inline_html_document(&dir, "index.html", 0, &mut seen).unwrap();
        assert!(html.contains("<style data-inlined-from=\"css/site.css\">"));
        assert!(html.contains("data:image/png;base64,"));
        assert!(html.contains("console.log('hi')"));
        assert!(!html.contains("src=\"assets/logo.png\""));
        assert!(!html.contains("href=\"css/site.css\""));
        let _ = fs::remove_dir_all(&dir);
    }
}

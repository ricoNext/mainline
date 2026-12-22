//! 原型项目：扫描工作目录中的多文件原型，解析入口、manifest 与单文件内容。
//!
//! 对齐 OpenDesign：原型可以是多个 HTML/CSS/JS/资源文件；入口按
//! manifest `primary` / `entry` → 根 `index.html` → 排序后第一个 HTML 的顺序解析。
//! 预览地址由前端用 asset 协议拼出（工作目录已在 asset 作用域内）。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::storage::Database;
use super::sessions;

fn resolve_workspace(
    app: &tauri::AppHandle,
    db: &tauri::State<'_, Database>,
    project_id: &str,
) -> Result<PathBuf, String> {
    let conn = db.connection();
    super::project_workspace_path_for(app, &conn, project_id)
}

/// 默认入口文件名（与原型模式的指令保持一致）
pub const PROTOTYPE_FILE: &str = "index.html";
/// artifact manifest sidecar 的后缀：`<文件名>.artifact.json`
pub const MANIFEST_SUFFIX: &str = ".artifact.json";
/// 源码视图最多读取的字节数，超过时直接拒绝，避免大文件撑爆界面
pub(crate) const MAX_SOURCE_BYTES: u64 = 2 * 1024 * 1024;

/// `.artifact.json` sidecar 的常用字段（保留未知字段，重写时原样写回）
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactManifest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exports: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub supporting_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl ArtifactManifest {
    fn is_primary_owner(&self) -> bool {
        matches!(&self.primary, Some(serde_json::Value::Bool(true)))
    }
}

/// 工作目录里的一个原型文件（返回给前端）
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeFile {
    /// 绝对路径（asset 协议预览用）
    pub path: String,
    /// 相对工作目录的 POSIX 路径，例如 `pages/login.html`
    pub relative_path: String,
    pub name: String,
    pub size: u64,
    pub mtime_ms: u64,
    /// 文件类型：html / css / js / json / image / font / markdown / text / binary
    pub kind: String,
    pub mime: String,
    /// HTML 等文件的 `.artifact.json` sidecar（如有）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest: Option<ArtifactManifest>,
}

/// 原型项目的整体状态：入口 + 文件列表 + 跨文件 revision
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeProject {
    pub entry: Option<PrototypeFile>,
    pub files: Vec<PrototypeFile>,
    /// 所有文件（含 manifest）的指北哈希：任一文件变化都会改变
    pub revision: String,
}

/// 解析并规范化用户提供的相对路径；拒绝绝对路径、`..`、隐藏文件与保留目录。
pub fn normalize_relative_path(input: &str) -> Result<String, String> {
    let value = input.trim().replace('\\', "/");
    if value.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    if value.starts_with('/') || value.contains('\0') {
        return Err("文件路径不合法".to_string());
    }
    let mut parts = Vec::new();
    for part in value.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err("文件路径不能包含 ..".to_string());
        }
        if part.starts_with('.') {
            return Err("不能访问隐藏文件或目录".to_string());
        }
        parts.push(part);
    }
    if parts.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let normalized = parts.join("/");
    if normalized.len() > 512 {
        return Err("文件路径过长".to_string());
    }
    Ok(normalized)
}

/// 把相对路径解析为工作目录下的绝对路径，并防止通过符号链接越界。
pub fn resolve_relative_path(workspace: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = normalize_relative_path(relative)?;
    let root = workspace
        .canonicalize()
        .map_err(|err| format!("读取工作目录失败：{err}"))?;
    let target = root.join(&relative);
    // 校验已经存在的最近祖先：防止工作目录内存在指向外部的符号链接
    let mut probe = target.as_path();
    while !probe.exists() {
        match probe.parent() {
            Some(parent) => probe = parent,
            None => break,
        }
    }
    if let Ok(existing) = probe.canonicalize() {
        if !existing.starts_with(&root) {
            return Err("文件路径超出工作目录".to_string());
        }
    }
    Ok(workspace.join(relative))
}

fn ext_of(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

fn kind_and_mime(ext: &str) -> (&'static str, &'static str) {
    match ext {
        "html" | "htm" => ("html", "text/html"),
        "css" => ("css", "text/css"),
        "js" | "mjs" | "cjs" => ("js", "text/javascript"),
        "jsx" => ("jsx", "text/jsx"),
        "ts" => ("ts", "text/typescript"),
        "tsx" => ("tsx", "text/tsx"),
        "json" => ("json", "application/json"),
        "svg" => ("image", "image/svg+xml"),
        "png" => ("image", "image/png"),
        "jpg" | "jpeg" => ("image", "image/jpeg"),
        "gif" => ("image", "image/gif"),
        "webp" => ("image", "image/webp"),
        "avif" => ("image", "image/avif"),
        "ico" => ("image", "image/x-icon"),
        "woff2" => ("font", "font/woff2"),
        "woff" => ("font", "font/woff"),
        "ttf" => ("font", "font/ttf"),
        "otf" => ("font", "font/otf"),
        "md" | "markdown" => ("markdown", "text/markdown"),
        "txt" | "xml" | "csv" | "yaml" | "yml" => ("text", "text/plain"),
        _ => ("binary", "application/octet-stream"),
    }
}

pub fn is_html_path(path: &std::path::Path) -> bool {
    matches!(ext_of(path).as_str(), "html" | "htm")
}

pub fn is_text_kind(kind: &str) -> bool {
    matches!(kind, "html" | "css" | "js" | "jsx" | "ts" | "tsx" | "json" | "markdown" | "text") || kind == "image_svg"
}

fn mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn manifest_path_for(path: &Path) -> PathBuf {
    let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    path.with_file_name(format!("{file_name}{MANIFEST_SUFFIX}"))
}

fn read_manifest_for(path: &Path) -> Option<ArtifactManifest> {
    let raw = std::fs::read_to_string(manifest_path_for(path)).ok()?;
    serde_json::from_str::<ArtifactManifest>(&raw).ok()
}

/// 递归收集工作目录中的文件；跳过隐藏文件/目录、符号链接与 `.artifact.json` sidecar。
pub fn collect_relative_files(workspace: &Path) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let root = workspace.to_path_buf();
    fn walk(root: &Path, dir: &Path, rel: &str, out: &mut Vec<String>) -> Result<(), String> {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(format!("读取原型目录失败：{err}")),
        };
        for entry in entries {
            let entry = entry.map_err(|err| format!("读取原型目录失败：{err}"))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let file_type = entry.file_type().map_err(|err| format!("读取原型文件失败：{err}"))?;
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            let child_rel = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if file_type.is_dir() {
                walk(root, &path, &child_rel, out)?;
            } else if file_type.is_file() && !name.ends_with(MANIFEST_SUFFIX) {
                out.push(child_rel);
            }
        }
        let _ = root;
        Ok(())
    }
    walk(&root, workspace, "", &mut out)?;
    out.sort();
    Ok(out)
}

fn file_info(workspace: &Path, relative: &str) -> Result<Option<PrototypeFile>, String> {
    let path = workspace.join(relative);
    let meta = match std::fs::metadata(&path) {
        Ok(meta) if meta.is_file() => meta,
        Ok(_) => return Ok(None),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("读取原型信息失败：{err}")),
    };
    let ext = ext_of(&path);
    let (kind, mime) = kind_and_mime(&ext);
    // SVG 按图片展示，但内容是可读文本
    let kind = if ext == "svg" { "image".to_string() } else { kind.to_string() };
    let manifest = if matches!(ext.as_str(), "html" | "htm") || ext == "svg" {
        read_manifest_for(&path)
    } else {
        None
    };
    Ok(Some(PrototypeFile {
        path: path.display().to_string(),
        relative_path: relative.to_string(),
        name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(relative)
            .to_string(),
        size: meta.len(),
        mtime_ms: mtime_ms(&meta),
        kind,
        mime: mime.to_string(),
        manifest,
    }))
}

fn fnv_update(hash: &mut u64, bytes: &[u8]) {
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
}

/// 扫描工作目录，解析入口并计算跨文件 revision。
pub fn scan_project(workspace: &Path) -> Result<PrototypeProject, String> {
    scan_project_with_entry(workspace, None)
}

/// 带显式入口偏好的扫描：项目元数据 `entryFile` 优先于自动解析。
pub fn scan_project_with_entry(
    workspace: &Path,
    preferred_entry: Option<&str>,
) -> Result<PrototypeProject, String> {
    let relative_files = collect_relative_files(workspace)?;
    let mut files = Vec::new();
    let mut revision: u64 = 0xcbf2_9ce4_8422_2325;
    for relative in relative_files {
        let Some(file) = file_info(workspace, &relative)? else {
            continue;
        };
        fnv_update(&mut revision, file.relative_path.as_bytes());
        fnv_update(&mut revision, &file.size.to_le_bytes());
        fnv_update(&mut revision, &file.mtime_ms.to_le_bytes());
        if let Some(manifest) = &file.manifest {
            if let Ok(json) = serde_json::to_string(manifest) {
                fnv_update(&mut revision, json.as_bytes());
            }
        }
        files.push(file);
    }
    let entry = preferred_entry
        .and_then(|preferred| normalize_relative_path(preferred).ok())
        .and_then(|preferred| files.iter().find(|file| file.kind == "html" && file.relative_path == preferred).cloned())
        .or_else(|| resolve_entry(workspace, &files));
    Ok(PrototypeProject {
        entry,
        files,
        revision: format!("{revision:016x}"),
    })
}

fn resolve_manifest_ref(workspace: &Path, owner: &str, reference: &str) -> Option<String> {
    let reference = reference.trim().trim_start_matches("./");
    if reference.is_empty() || reference.starts_with('/') || reference.contains("..") {
        return None;
    }
    let owner_dir = Path::new(owner).parent().and_then(|p| p.to_str()).unwrap_or("");
    let candidates = if owner_dir.is_empty() {
        vec![reference.to_string()]
    } else {
        vec![reference.to_string(), format!("{owner_dir}/{reference}")]
    };
    for candidate in candidates {
        let normalized = normalize_relative_path(&candidate).ok()?;
        let full = workspace.join(&normalized);
        if full.is_file() && is_html_path(&full) {
            return Some(normalized);
        }
    }
    None
}

/// 入口解析：manifest primary / entry → 根 index.html → 排序后的第一个 HTML。
fn resolve_entry(workspace: &Path, files: &[PrototypeFile]) -> Option<PrototypeFile> {
    let html_files: Vec<&PrototypeFile> = files.iter().filter(|file| file.kind == "html").collect();
    if html_files.is_empty() {
        return None;
    }
    // 1. manifest primary: true 的 HTML
    if let Some(file) = html_files.iter().find(|file| {
        file.manifest.as_ref().is_some_and(|manifest| manifest.is_primary_owner())
    }) {
        return Some((*file).clone());
    }
    // 2. manifest entry（或字符串 primary）指向的 HTML
    for file in &html_files {
        if let Some(manifest) = &file.manifest {
            for reference in [
                manifest.entry.as_deref(),
                manifest.primary.as_ref().and_then(|value| value.as_str()),
            ]
            .into_iter()
            .flatten()
            {
                if let Some(relative) = resolve_manifest_ref(workspace, &file.relative_path, reference) {
                    if let Some(target) = html_files.iter().find(|item| item.relative_path == relative) {
                        return Some((*target).clone());
                    }
                }
            }
        }
    }
    // 3. 根 index.html
    if let Some(file) = html_files.iter().find(|file| file.relative_path == PROTOTYPE_FILE) {
        return Some((*file).clone());
    }
    // 4. 排序后的第一个 HTML（files 已排序）
    html_files.first().map(|file| (*file).clone())
}

/// 工作目录里的 HTML 文件（相对路径，排序后）
pub fn html_files(workspace: &Path) -> Result<Vec<String>, String> {
    let mut result = Vec::new();
    for relative in collect_relative_files(workspace)? {
        if is_html_path(&workspace.join(&relative)) {
            result.push(relative);
        }
    }
    Ok(result)
}

/// 工作目录里的原型入口绝对路径（保留给 lint/测试使用）
pub fn entry_file(workspace: &Path) -> Option<PathBuf> {
    scan_project(workspace)
        .ok()
        .and_then(|project| project.entry)
        .map(|entry| PathBuf::from(entry.path))
}

/// 读取文本文件内容（相对路径）；不存在时返回 `None`，超过大小上限时返回错误。
pub fn read_text_file(workspace: &Path, relative: Option<&str>) -> Result<Option<String>, String> {
    let relative = match relative {
        Some(value) => normalize_relative_path(value)?,
        None => match scan_project(workspace)?.entry {
            Some(entry) => entry.relative_path,
            None => return Ok(None),
        },
    };
    let path = resolve_relative_path(workspace, &relative)?;
    let meta = match std::fs::metadata(&path) {
        Ok(meta) if meta.is_file() => meta,
        Ok(_) => return Ok(None),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("读取原型失败：{err}")),
    };
    if meta.len() > MAX_SOURCE_BYTES {
        return Err(format!("{relative} 超过 2 MB，无法在预览中读取"));
    }
    std::fs::read_to_string(&path)
        .map(Some)
        .map_err(|err| format!("读取原型失败：{err}"))
}

/// 项目原型状态：入口 + 文件列表 + revision。
#[tauri::command]
pub fn prototype_project(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    entry_file: Option<String>,
) -> Result<PrototypeProject, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = resolve_workspace(&app, &db, &project_id)?;
    scan_project_with_entry(&workspace, entry_file.as_deref())
}

/// 读取指定文件（缺省为入口文件）的源码文本；不存在时返回 `null`。
#[tauri::command]
pub fn prototype_source(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    file: Option<String>,
) -> Result<Option<String>, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = resolve_workspace(&app, &db, &project_id)?;
    read_text_file(&workspace, file.as_deref())
}

/// 对全部 HTML 文件运行反 AI 味 lint；聚合 findings 并标注来源文件。
#[tauri::command]
pub fn prototype_lint(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
) -> Result<Option<super::lint_artifact::LintReport>, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = resolve_workspace(&app, &db, &project_id)?;
    super::lint_artifact::lint_workspace(&workspace)
}

/// 新建（或覆盖）一个文本文件；父目录自动创建。
#[tauri::command]
pub fn prototype_file_create(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    file: String,
    content: Option<String>,
) -> Result<PrototypeProject, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = resolve_workspace(&app, &db, &project_id)?;
    std::fs::create_dir_all(&workspace).map_err(|err| format!("创建工作目录失败：{err}"))?;
    let relative = normalize_relative_path(&file)?;
    let path = resolve_relative_path(&workspace, &relative)?;
    if path.is_dir() {
        return Err("目标路径是一个目录".to_string());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| format!("创建目录失败：{err}"))?;
    }
    let body = content.unwrap_or_default();
    std::fs::write(&path, body).map_err(|err| format!("写入文件失败：{err}"))?;
    scan_project(&workspace)
}

/// 重命名文件，并同步 `.artifact.json` sidecar 中的引用（entry / primary / supportingFiles）。
#[tauri::command]
pub fn prototype_file_rename(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    from: String,
    to: String,
) -> Result<PrototypeProject, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = resolve_workspace(&app, &db, &project_id)?;
    let from_rel = normalize_relative_path(&from)?;
    let to_rel = normalize_relative_path(&to)?;
    let from_path = resolve_relative_path(&workspace, &from_rel)?;
    let to_path = resolve_relative_path(&workspace, &to_rel)?;
    if !from_path.is_file() {
        return Err("源文件不存在".to_string());
    }
    if to_path.exists() {
        return Err("目标文件已存在".to_string());
    }
    if let Some(parent) = to_path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| format!("创建目录失败：{err}"))?;
    }
    std::fs::rename(&from_path, &to_path).map_err(|err| format!("重命名失败：{err}"))?;

    // 迁移 sidecar 并重写引用
    let old_manifest = manifest_path_for(&from_path);
    let new_manifest = manifest_path_for(&to_path);
    if old_manifest.is_file() {
        std::fs::rename(&old_manifest, &new_manifest).map_err(|err| format!("重命名 manifest 失败：{err}"))?;
    }
    let _ = rewrite_manifests_after_rename(&workspace, &from_rel, &to_rel);
    scan_project(&workspace)
}

fn replace_ref_path(value: &str, old_owner: &str, new_owner: &str) -> String {
    let normalized = value.replace('\\', "/");
    if normalized == old_owner {
        return new_owner.to_string();
    }
    // 同目录下只写了文件名的情况
    let old_name = Path::new(old_owner).file_name().and_then(|n| n.to_str()).unwrap_or(old_owner);
    let new_name = Path::new(new_owner).file_name().and_then(|n| n.to_str()).unwrap_or(new_owner);
    if normalized == old_name {
        return new_name.to_string();
    }
    let old_dir = Path::new(old_owner).parent().and_then(|p| p.to_str()).unwrap_or("");
    let new_dir = Path::new(new_owner).parent().and_then(|p| p.to_str()).unwrap_or("");
    if !old_dir.is_empty() && normalized.starts_with(&format!("{old_dir}/")) {
        return format!("{new_dir}/{}", &normalized[old_dir.len() + 1..]);
    }
    normalized
}

fn rewrite_manifests_after_rename(workspace: &Path, old_rel: &str, new_rel: &str) -> Result<(), String> {
    let mut visited = BTreeSet::new();
    for relative in collect_relative_files(workspace)? {
        let path = workspace.join(&relative);
        if !matches!(ext_of(&path).as_str(), "html" | "htm") && ext_of(&path) != "svg" {
            continue;
        }
        let manifest_path = manifest_path_for(&path);
        if !manifest_path.is_file() || !visited.insert(manifest_path.clone()) {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&manifest_path) else { continue };
        let Ok(mut manifest) = serde_json::from_str::<ArtifactManifest>(&raw) else { continue };
        let mut changed = false;
        if let Some(entry) = manifest.entry.take() {
            let updated = replace_ref_path(&entry, old_rel, new_rel);
            changed |= updated != entry;
            manifest.entry = Some(updated);
        }
        if let Some(serde_json::Value::String(primary)) = manifest.primary.take() {
            let updated = replace_ref_path(&primary, old_rel, new_rel);
            changed |= updated != primary;
            manifest.primary = Some(serde_json::Value::String(updated));
        }
        for supporting in &mut manifest.supporting_files {
            let updated = replace_ref_path(supporting, old_rel, new_rel);
            changed |= updated != *supporting;
            *supporting = updated;
        }
        if changed {
            if let Ok(json) = serde_json::to_string_pretty(&manifest) {
                let _ = std::fs::write(&manifest_path, json);
            }
        }
    }
    Ok(())
}

/// 上传外部文件到项目（缺省放到 `assets/<文件名>`），返回新的项目状态。
#[tauri::command]
pub fn prototype_file_upload(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    source_path: String,
    target_path: Option<String>,
) -> Result<PrototypeProject, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = resolve_workspace(&app, &db, &project_id)?;
    let source = PathBuf::from(source_path);
    let meta = std::fs::metadata(&source).map_err(|err| format!("读取上传文件失败：{err}"))?;
    if !meta.is_file() {
        return Err("只能上传普通文件".to_string());
    }
    if meta.len() > 50 * 1024 * 1024 {
        return Err("单个上传文件不能超过 50 MB".to_string());
    }
    let file_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "上传文件名不合法".to_string())?;
    let relative = normalize_relative_path(
        target_path
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or(&format!("assets/{file_name}")),
    )?;
    std::fs::create_dir_all(&workspace).map_err(|err| format!("创建工作目录失败：{err}"))?;
    let destination = resolve_relative_path(&workspace, &relative)?;
    if destination.is_dir() {
        return Err("目标路径是一个目录".to_string());
    }
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|err| format!("创建目录失败：{err}"))?;
    }
    std::fs::copy(&source, &destination).map_err(|err| format!("保存上传文件失败：{err}"))?;
    scan_project(&workspace)
}

/// 删除文件及其 sidecar；返回新的项目状态。
#[tauri::command]
pub fn prototype_file_delete(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    file: String,
) -> Result<PrototypeProject, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = resolve_workspace(&app, &db, &project_id)?;
    let relative = normalize_relative_path(&file)?;
    let path = resolve_relative_path(&workspace, &relative)?;
    if !path.is_file() {
        return Err("文件不存在".to_string());
    }
    std::fs::remove_file(&path).map_err(|err| format!("删除文件失败：{err}"))?;
    let manifest = manifest_path_for(&path);
    if manifest.is_file() {
        let _ = std::fs::remove_file(manifest);
    }
    scan_project(&workspace)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mainline-prototype-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolves_root_index_html_first() {
        let dir = temp_workspace();
        assert!(scan_project(&dir).unwrap().entry.is_none());
        std::fs::write(dir.join("about.html"), "<h1>about</h1>").unwrap();
        assert_eq!(scan_project(&dir).unwrap().entry.unwrap().relative_path, "about.html");
        std::fs::write(dir.join("index.html"), "<h1>home</h1>").unwrap();
        assert_eq!(scan_project(&dir).unwrap().entry.unwrap().relative_path, "index.html");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn manifest_primary_and_entry_override_root_index() {
        let dir = temp_workspace();
        std::fs::write(dir.join("index.html"), "<h1>home</h1>").unwrap();
        std::fs::create_dir_all(dir.join("pages")).unwrap();
        std::fs::write(dir.join("pages/dashboard.html"), "<h1>dash</h1>").unwrap();
        std::fs::write(
            dir.join("pages/dashboard.html.artifact.json"),
            r#"{"kind":"html","renderer":"html","exports":["html"],"primary":true}"#,
        )
        .unwrap();
        let project = scan_project(&dir).unwrap();
        assert_eq!(project.entry.unwrap().relative_path, "pages/dashboard.html");

        std::fs::remove_file(dir.join("pages/dashboard.html.artifact.json")).unwrap();
        std::fs::write(
            dir.join("index.html.artifact.json"),
            r#"{"kind":"html","renderer":"html","exports":["html"],"entry":"pages/dashboard.html"}"#,
        )
        .unwrap();
        assert_eq!(scan_project(&dir).unwrap().entry.unwrap().relative_path, "pages/dashboard.html");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scans_nested_files_and_skips_hidden_and_sidecars() {
        let dir = temp_workspace();
        std::fs::create_dir_all(dir.join("css")).unwrap();
        std::fs::create_dir_all(dir.join(".file-versions")).unwrap();
        std::fs::write(dir.join("index.html"), "<h1>hi</h1>").unwrap();
        std::fs::write(dir.join("index.html.artifact.json"), "{}").unwrap();
        std::fs::write(dir.join("css/site.css"), "body{}").unwrap();
        std::fs::write(dir.join(".file-versions/x.json"), "{}").unwrap();
        let project = scan_project(&dir).unwrap();
        let names: Vec<_> = project.files.iter().map(|file| file.relative_path.as_str()).collect();
        assert_eq!(names, vec!["css/site.css", "index.html"]);
        assert_eq!(project.files[1].kind, "html");
        assert!(project.files[1].manifest.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_traversal_and_hidden_paths() {
        assert!(normalize_relative_path("../secret.html").is_err());
        assert!(normalize_relative_path("/etc/passwd").is_err());
        assert!(normalize_relative_path(".file-versions/x").is_err());
        assert_eq!(normalize_relative_path("pages/login.html").unwrap(), "pages/login.html");
    }

    #[test]
    fn revision_changes_when_any_file_changes() {
        let dir = temp_workspace();
        std::fs::write(dir.join("index.html"), "<h1>hi</h1>").unwrap();
        let first = scan_project(&dir).unwrap().revision;
        std::fs::write(dir.join("index.html"), "<h1>hello</h1>").unwrap();
        let second = scan_project(&dir).unwrap().revision;
        assert_ne!(first, second);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

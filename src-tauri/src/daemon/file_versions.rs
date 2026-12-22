//! 原型 HTML 文件版本历史（对齐 OpenDesign 的 `.file-versions` 方案）。
//!
//! 只对原型入口 `index.html` 做文件级快照：每个版本是项目工作目录下
//! `.file-versions/<文件名哈希>/` 里的一份完整 HTML 副本 + `manifest.json` 记录。
//!
//! 版本来源（`source`）：
//! - `ai`：原型对话轮次成功结束时自动快照（内容未变不重复建版本）；
//! - `manual`：首次打开历史时给已有页面补的基线版本；
//! - `restore`：从历史版本回退生成的新版本，记录 `restoreFromVersionId`。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::{project_workspace_path, prototype::PROTOTYPE_FILE, sessions};

/// 版本历史目录名（隐藏目录，不进入页面预览与文件复制之外的流程）
const VERSION_ROOT: &str = ".file-versions";
const MANIFEST_FILE: &str = "manifest.json";
/// 版本记录的结构版本号，与 OpenDesign 的 manifest 保持一致
const MANIFEST_SCHEMA_VERSION: u32 = 2;
/// 提示词最多保留的字符数：卡片只展示前几行，完整提示词对历史没有更多价值
const MAX_PROMPT_CHARS: usize = 2000;
/// 版本 ID 的合法字符（UUID + 连字符）
const VERSION_ID_MAX: usize = 64;

/// 进程内的全局写锁：版本清单的读写是读-改-写，串行化避免并发快照/回退互相覆盖
static VERSION_LOCK: Mutex<()> = Mutex::new(());

fn lock<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = VERSION_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    f()
}

/// 持久化的版本条目（`manifest.json` 的 `entries` 元素）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VersionEntry {
    id: String,
    file_name: String,
    version: u32,
    label: String,
    created_at: u64,
    source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    restore_from_version_id: Option<String>,
    size: u64,
    mime: String,
    kind: String,
    content_path: String,
}

/// `manifest.json` 的整体结构
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    file_name: String,
    #[serde(default)]
    current_version_id: Option<String>,
    #[serde(default)]
    entries: Vec<VersionEntry>,
}

impl Manifest {
    fn empty() -> Self {
        Self {
            schema_version: MANIFEST_SCHEMA_VERSION,
            file_name: PROTOTYPE_FILE.to_string(),
            current_version_id: None,
            entries: Vec::new(),
        }
    }
}

/// 返回给前端的版本信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileVersion {
    pub id: String,
    pub file_name: String,
    pub version: u32,
    pub label: String,
    pub created_at: u64,
    pub source: String,
    pub prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restore_from_version_id: Option<String>,
    pub size: u64,
    pub mime: String,
    pub kind: String,
    pub current: bool,
}

/// 单个版本的元数据与完整内容
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileVersionContent {
    pub version: FileVersion,
    pub content: String,
}

/// 回退结果：写回文件并生成的新版本
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub version: FileVersion,
}

struct CreateOptions<'a> {
    source: &'a str,
    prompt: Option<&'a str>,
    prompt_source: Option<&'a str>,
    restore_from_version_id: Option<&'a str>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// 文件名到目录名的稳定映射（FNV-1a）：不引入额外依赖，跨版本稳定
fn file_version_key(file_name: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in file_name.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn version_root(workspace: &Path) -> PathBuf {
    workspace.join(VERSION_ROOT).join(file_version_key(PROTOTYPE_FILE))
}

fn manifest_path(workspace: &Path) -> PathBuf {
    version_root(workspace).join(MANIFEST_FILE)
}

fn prototype_path(workspace: &Path) -> PathBuf {
    workspace.join(PROTOTYPE_FILE)
}

fn read_manifest(workspace: &Path) -> Result<Manifest, String> {
    let path = manifest_path(workspace);
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Manifest::empty()),
        Err(err) => return Err(format!("读取版本记录失败：{err}")),
    };
    let mut manifest: Manifest = serde_json::from_str(&raw)
        .map_err(|err| format!("解析版本记录失败：{err}"))?;
    if manifest.file_name.is_empty() {
        manifest.file_name = PROTOTYPE_FILE.to_string();
    }
    Ok(manifest)
}

fn write_manifest(workspace: &Path, manifest: &Manifest) -> Result<(), String> {
    let root = version_root(workspace);
    fs::create_dir_all(&root).map_err(|err| format!("创建版本目录失败：{err}"))?;
    let json = serde_json::to_string_pretty(manifest)
        .map_err(|err| format!("序列化版本记录失败：{err}"))?;
    // 先写临时文件再重命名，避免写到一半崩溃留下损坏的 manifest
    let temp = root.join(format!("{MANIFEST_FILE}.tmp"));
    fs::write(&temp, json).map_err(|err| format!("写入版本记录失败：{err}"))?;
    fs::rename(&temp, manifest_path(workspace)).map_err(|err| format!("写入版本记录失败：{err}"))
}

fn normalize_prompt(prompt: Option<&str>) -> Option<String> {
    let trimmed = prompt?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(MAX_PROMPT_CHARS).collect())
}

fn public_version(entry: &VersionEntry, current_id: Option<&str>) -> FileVersion {
    FileVersion {
        id: entry.id.clone(),
        file_name: entry.file_name.clone(),
        version: entry.version,
        label: entry.label.clone(),
        created_at: entry.created_at,
        source: entry.source.clone(),
        prompt: entry.prompt.clone(),
        prompt_source: entry.prompt_source.clone(),
        restore_from_version_id: entry.restore_from_version_id.clone(),
        size: entry.size,
        mime: entry.mime.clone(),
        kind: entry.kind.clone(),
        current: current_id == Some(entry.id.as_str()),
    }
}

fn validate_version_id(version_id: &str) -> Result<&str, String> {
    let value = version_id.trim();
    if value.is_empty()
        || value.len() > VERSION_ID_MAX
        || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("版本 ID 不合法".to_string());
    }
    Ok(value)
}

fn entry_content_path(workspace: &Path, entry: &VersionEntry) -> PathBuf {
    version_root(workspace).join(&entry.content_path)
}

/// 新建一个版本条目并写入内容文件；调用方必须已经持有 `VERSION_LOCK`
fn create_entry_locked(
    workspace: &Path,
    content: &str,
    options: CreateOptions<'_>,
) -> Result<FileVersion, String> {
    let mut manifest = read_manifest(workspace)?;
    let root = version_root(workspace);
    fs::create_dir_all(&root).map_err(|err| format!("创建版本目录失败：{err}"))?;

    let next_version = manifest
        .entries
        .iter()
        .map(|entry| entry.version)
        .max()
        .unwrap_or(0)
        + 1;
    let id = uuid::Uuid::new_v4().to_string();
    let content_path = format!("{next_version:04}-{id}.html");
    let restored_from = options
        .restore_from_version_id
        .and_then(|version_id| manifest.entries.iter().find(|entry| entry.id == version_id));

    let prompt = normalize_prompt(options.prompt);
    let entry = VersionEntry {
        id: id.clone(),
        file_name: PROTOTYPE_FILE.to_string(),
        version: next_version,
        label: match restored_from {
            Some(source) => format!("版本 {next_version} · 回退自 v{}", source.version),
            None => format!("版本 {next_version}"),
        },
        created_at: now_ms(),
        source: options.source.to_string(),
        prompt: prompt.clone(),
        prompt_source: options
            .prompt_source
            .map(str::to_string)
            .filter(|_| prompt.is_some()),
        restore_from_version_id: restored_from.map(|source| source.id.clone()),
        size: content.len() as u64,
        mime: "text/html".to_string(),
        kind: "html".to_string(),
        content_path: content_path.clone(),
    };

    fs::write(root.join(&content_path), content)
        .map_err(|err| format!("写入版本文件失败：{err}"))?;

    manifest.current_version_id = Some(id.clone());
    manifest.entries.push(entry.clone());
    write_manifest(workspace, &manifest)?;
    Ok(public_version(&entry, Some(id.as_str())))
}

/// 如果当前版本内容已经一致，直接返回当前版本；否则新建一个版本
fn ensure_current_locked(
    workspace: &Path,
    content: &str,
    options: CreateOptions<'_>,
) -> Result<FileVersion, String> {
    let manifest = read_manifest(workspace)?;
    if let Some(current_id) = manifest.current_version_id.as_deref() {
        if let Some(current) = manifest.entries.iter().find(|entry| entry.id == current_id) {
            if let Ok(prior) = fs::read_to_string(entry_content_path(workspace, current)) {
                if prior == content {
                    return Ok(public_version(current, Some(current_id)));
                }
            }
        }
    }
    create_entry_locked(workspace, content, options)
}

fn list_versions_locked(workspace: &Path) -> Result<Vec<FileVersion>, String> {
    let mut manifest = read_manifest(workspace)?;
    // 首次打开历史：给工作区已有页面补一个基线版本（与 OpenDesign 的 bootstrap 一致）
    if manifest.entries.is_empty() {
        let path = prototype_path(workspace);
        if path.is_file() {
            let content = fs::read_to_string(&path)
                .map_err(|err| format!("读取原型失败：{err}"))?;
            create_entry_locked(
                workspace,
                &content,
                CreateOptions {
                    source: "manual",
                    prompt: None,
                    prompt_source: Some("manual"),
                    restore_from_version_id: None,
                },
            )?;
            manifest = read_manifest(workspace)?;
        }
    }
    let current_id = manifest.current_version_id.as_deref();
    Ok(manifest
        .entries
        .iter()
        .map(|entry| public_version(entry, current_id))
        .collect())
}

fn read_version_locked(workspace: &Path, version_id: &str) -> Result<FileVersionContent, String> {
    let version_id = validate_version_id(version_id)?;
    let manifest = read_manifest(workspace)?;
    let entry = manifest
        .entries
        .iter()
        .find(|entry| entry.id == version_id)
        .ok_or_else(|| "版本不存在".to_string())?;
    let content = fs::read_to_string(entry_content_path(workspace, entry))
        .map_err(|err| format!("读取版本文件失败：{err}"))?;
    Ok(FileVersionContent {
        version: public_version(entry, manifest.current_version_id.as_deref()),
        content,
    })
}

fn restore_version_locked(workspace: &Path, version_id: &str) -> Result<RestoreResult, String> {
    let target = read_version_locked(workspace, version_id)?;
    let prompt = target.version.prompt.clone();
    let restored_from = target.version.id.clone();
    fs::create_dir_all(workspace).map_err(|err| format!("创建工作区失败：{err}"))?;
    fs::write(prototype_path(workspace), &target.content)
        .map_err(|err| format!("恢复原型文件失败：{err}"))?;
    let version = create_entry_locked(
        workspace,
        &target.content,
        CreateOptions {
            source: "restore",
            prompt: prompt.as_deref(),
            prompt_source: Some("restore"),
            restore_from_version_id: Some(&restored_from),
        },
    )?;
    Ok(RestoreResult { version })
}

/// 列出原型文件的历史版本；首次调用会为已有 `index.html` 生成基线版本
pub fn list_versions(workspace: &Path) -> Result<Vec<FileVersion>, String> {
    lock(|| list_versions_locked(workspace))
}

/// 读取单个版本的元数据与完整 HTML 内容
pub fn read_version(workspace: &Path, version_id: &str) -> Result<FileVersionContent, String> {
    lock(|| read_version_locked(workspace, version_id))
}

/// 回退到指定版本：写回 `index.html`，并记录一个 `restore` 来源的新版本
pub fn restore_version(workspace: &Path, version_id: &str) -> Result<RestoreResult, String> {
    lock(|| restore_version_locked(workspace, version_id))
}

/// AI 回合成功后快照 `index.html`：内容与当前版本一致时不重复创建
pub fn snapshot_ai(workspace: &Path, prompt: Option<&str>) -> Result<Option<FileVersion>, String> {
    let path = prototype_path(workspace);
    if !path.is_file() {
        return Ok(None);
    }
    lock(|| {
        let content = fs::read_to_string(&path).map_err(|err| format!("读取原型失败：{err}"))?;
        let prompt = normalize_prompt(prompt);
        let version = ensure_current_locked(
            workspace,
            &content,
            CreateOptions {
                source: "ai",
                prompt: prompt.as_deref(),
                prompt_source: prompt.as_ref().map(|_| "message"),
                restore_from_version_id: None,
            },
        )?;
        Ok(Some(version))
    })
}

/// 原型文件的全部历史版本（按时间从旧到新，`current` 标记当前版本）
#[tauri::command]
pub fn prototype_versions(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<Vec<FileVersion>, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = project_workspace_path(&app, project_id)?;
    list_versions(&workspace)
}

/// 单个版本的元数据与内容（用于历史面板预览）
#[tauri::command]
pub fn prototype_version(
    app: tauri::AppHandle,
    project_id: String,
    version_id: String,
) -> Result<FileVersionContent, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = project_workspace_path(&app, project_id)?;
    read_version(&workspace, &version_id)
}

/// 回退到指定版本（写回 `index.html` 并生成新版本）
#[tauri::command]
pub fn prototype_version_restore(
    app: tauri::AppHandle,
    project_id: String,
    version_id: String,
) -> Result<RestoreResult, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = project_workspace_path(&app, project_id)?;
    restore_version(&workspace, &version_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mainline-versions-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn empty_without_index_html() {
        let dir = temp_workspace();
        assert!(list_versions(&dir).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn first_list_bootstraps_baseline_from_existing_html() {
        let dir = temp_workspace();
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>v1</h1>").unwrap();
        let versions = list_versions(&dir).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].version, 1);
        assert_eq!(versions[0].source, "manual");
        assert!(versions[0].current);
        assert_eq!(versions[0].prompt, None);

        // 再次列出不会重复创建基线
        assert_eq!(list_versions(&dir).unwrap().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_ai_creates_version_and_dedupes_identical_content() {
        let dir = temp_workspace();
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>a</h1>").unwrap();
        let first = snapshot_ai(&dir, Some("做一个落地页")).unwrap().unwrap();
        assert_eq!(first.version, 1);
        assert_eq!(first.source, "ai");
        assert_eq!(first.prompt.as_deref(), Some("做一个落地页"));
        assert_eq!(first.prompt_source.as_deref(), Some("message"));

        // 内容没变：不新建版本
        let again = snapshot_ai(&dir, Some("再做一次")).unwrap().unwrap();
        assert_eq!(again.version, 1);
        assert_eq!(list_versions(&dir).unwrap().len(), 1);

        // 内容变了：追加版本
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>b</h1>").unwrap();
        let second = snapshot_ai(&dir, Some("改成蓝色")).unwrap().unwrap();
        assert_eq!(second.version, 2);
        assert!(second.current);
        let versions = list_versions(&dir).unwrap();
        assert_eq!(versions.len(), 2);
        assert!(!versions[0].current);
        assert!(versions[1].current);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_version_returns_content() {
        let dir = temp_workspace();
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>one</h1>").unwrap();
        let first = snapshot_ai(&dir, None).unwrap().unwrap();
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>two</h1>").unwrap();
        snapshot_ai(&dir, None).unwrap();

        let read = read_version(&dir, &first.id).unwrap();
        assert_eq!(read.content, "<h1>one</h1>");
        assert!(!read.version.current);
        assert!(read_version(&dir, "missing").is_err());
        assert!(read_version(&dir, "../escape").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn restore_writes_file_and_records_restore_version() {
        let dir = temp_workspace();
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>one</h1>").unwrap();
        let first = snapshot_ai(&dir, Some("第一版")).unwrap().unwrap();
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>two</h1>").unwrap();
        snapshot_ai(&dir, Some("第二版")).unwrap();

        let restored = restore_version(&dir, &first.id).unwrap().version;
        assert_eq!(restored.version, 3);
        assert_eq!(restored.source, "restore");
        assert_eq!(restored.restore_from_version_id.as_deref(), Some(first.id.as_str()));
        assert_eq!(restored.prompt.as_deref(), Some("第一版"));
        assert_eq!(restored.prompt_source.as_deref(), Some("restore"));
        assert_eq!(restored.label, "版本 3 · 回退自 v1");
        assert_eq!(fs::read_to_string(dir.join(PROTOTYPE_FILE)).unwrap(), "<h1>one</h1>");

        let versions = list_versions(&dir).unwrap();
        assert_eq!(versions.len(), 3);
        assert!(versions[2].current);
        assert!(!versions[1].current);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn manifest_is_stored_under_hidden_directory() {
        let dir = temp_workspace();
        fs::write(dir.join(PROTOTYPE_FILE), "<h1>a</h1>").unwrap();
        snapshot_ai(&dir, None).unwrap();
        let root = version_root(&dir);
        assert!(root.starts_with(dir.join(".file-versions")));
        assert!(root.join("manifest.json").is_file());
        let _ = fs::remove_dir_all(&dir);
    }
}

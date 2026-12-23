//! 聊天附件（C-10）。
//!
//! 与 OpenDesign 保持一致：附件先复制进项目的工作目录（根目录，与 agent 的产出同处），
//! 消息只记录相对路径。发送时重新校验路径仍在工作目录内且文件存在，然后把列表按用户选择的
//! 顺序写进本轮指令（`Attached project files in user-visible order`），agent 自行读取文件。

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::history;
use super::prototype;
use super::sessions;

/// 单个附件的大小上限（与 OpenDesign 项目上传的 multer 限制一致）
pub const MAX_ATTACHMENT_BYTES: u64 = 200 * 1024 * 1024;
/// 同名文件最多尝试的次数（超过后放弃，不会无限循环）
const MAX_NAME_ATTEMPTS: u32 = 10_000;
/// 视为图片的扩展名（与前端 `looksLikeImageName` 的名单一致）
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AttachmentKind {
    Image,
    File,
}

/// 一个附件。`path` 是相对工作目录的路径，也是持久化与写进指令的形式。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub path: String,
    pub name: String,
    pub kind: AttachmentKind,
    #[serde(default)]
    pub size: Option<u64>,
    /// 用户挑选的顺序（从 0 开始）；缺失时按数组位置
    #[serde(default)]
    pub order: Option<u32>,
}

/// 按扩展名判断附件类型（图片可以显示缩略图）
pub fn kind_for(name: &str) -> AttachmentKind {
    let ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if IMAGE_EXTS.contains(&ext.as_str()) {
        AttachmentKind::Image
    } else {
        AttachmentKind::File
    }
}

/// 清洗文件名：只保留最后一段，替换路径与非法字符，空名退回 `file`。
pub fn sanitize_name(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .map(|c| if c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 在工作目录根下创建一个不重名的新文件。同名时在扩展名前加 `-1`、`-2`……
/// 与 OpenDesign 的 `uniqueUploadFileName` 一致；用 `create_new` 保证不会覆盖已有文件。
fn create_unique(dir: &Path, safe: &str) -> Result<(String, File), String> {
    let path = Path::new(safe);
    let base = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .unwrap_or("file");
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| format!(".{ext}"))
        .unwrap_or_default();
    for index in 0..MAX_NAME_ATTEMPTS {
        let candidate = if index == 0 { safe.to_string() } else { format!("{base}-{index}{ext}") };
        match OpenOptions::new().write(true).create_new(true).open(dir.join(&candidate)) {
            Ok(file) => return Ok((candidate, file)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("无法保存附件：{err}")),
        }
    }
    Err("同名附件过多，无法保存".to_string())
}

fn too_large(name: &str) -> String {
    format!("附件超过 200 MB：{name}")
}

/// 把用户从磁盘选中的文件复制进工作目录（选择器与拖拽都走这里）。
#[cfg(test)]
pub fn import_paths(workspace: &Path, sources: &[String]) -> Result<Vec<Attachment>, String> {
    import_paths_into(workspace, sources, None)
}

/// 把文件复制进工作目录下的指定子目录（C-43）：`dir` 是相对工作目录的 POSIX 路径，
/// 缺省或空白时写入根目录。子目录经 `normalize_relative_path` 校验并防止符号链接越界，
/// 返回的附件 `path` 始终是相对工作目录的路径（含 `dir/` 前缀）。
pub fn import_paths_into(
    workspace: &Path,
    sources: &[String],
    dir: Option<&str>,
) -> Result<Vec<Attachment>, String> {
    fs::create_dir_all(workspace).map_err(|err| format!("创建工作区失败：{err}"))?;
    let target_dir = match dir.map(str::trim).filter(|value| !value.is_empty()) {
        Some(raw) => {
            let normalized = prototype::normalize_relative_path(raw)?;
            let path = prototype::resolve_relative_path(workspace, &normalized)?;
            fs::create_dir_all(&path).map_err(|err| format!("创建上传目录失败：{err}"))?;
            Some((normalized, path))
        }
        None => None,
    };
    let target_path = target_dir
        .as_ref()
        .map(|(_, path)| path.as_path())
        .unwrap_or(workspace);
    sources
        .iter()
        .enumerate()
        .map(|(index, source)| {
            let from = PathBuf::from(source);
            let meta = fs::metadata(&from).map_err(|err| format!("无法读取附件（{source}）：{err}"))?;
            if !meta.is_file() {
                return Err(format!("不是文件，无法作为附件：{source}"));
            }
            if meta.len() > MAX_ATTACHMENT_BYTES {
                return Err(too_large(source));
            }
            let original = from.file_name().and_then(|name| name.to_str()).unwrap_or("file");
            let safe = sanitize_name(original);
            let mut input = File::open(&from).map_err(|err| format!("无法读取附件（{source}）：{err}"))?;
            let (saved, mut output) = create_unique(target_path, &safe)?;
            // 读取上限比声明大 1 字节：文件在读取期间变大时也能发现
            let copied = io::copy(&mut (&mut input).take(MAX_ATTACHMENT_BYTES + 1), &mut output);
            let copied = match copied {
                Ok(copied) => copied,
                Err(err) => {
                    let _ = fs::remove_file(target_path.join(&saved));
                    return Err(format!("复制附件失败（{source}）：{err}"));
                }
            };
            if copied > MAX_ATTACHMENT_BYTES {
                let _ = fs::remove_file(target_path.join(&saved));
                return Err(too_large(&safe));
            }
            let relative = match target_dir.as_ref().map(|(relative, _)| relative.as_str()) {
                Some(prefix) => format!("{prefix}/{saved}"),
                None => saved.clone(),
            };
            Ok(Attachment {
                path: relative,
                kind: kind_for(&safe),
                name: safe,
                size: Some(copied),
                order: Some(index as u32),
            })
        })
        .collect()
}

/// 把粘贴进来的字节保存为附件（粘贴的图片没有磁盘路径）。
pub fn import_bytes(workspace: &Path, raw_name: &str, bytes: &[u8]) -> Result<Attachment, String> {
    if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
        return Err(too_large(raw_name));
    }
    fs::create_dir_all(workspace).map_err(|err| format!("创建工作区失败：{err}"))?;
    let safe = sanitize_name(raw_name);
    let (saved, mut output) = create_unique(workspace, &safe)?;
    if let Err(err) = output.write_all(bytes) {
        let _ = fs::remove_file(workspace.join(&saved));
        return Err(format!("保存附件失败：{err}"));
    }
    Ok(Attachment {
        path: saved,
        kind: kind_for(&safe),
        name: safe,
        size: Some(bytes.len() as u64),
        order: None,
    })
}

/// 相对路径必须只包含普通段（不能是绝对路径，也不能含 `..`）。
fn is_inside_workspace(relative: &str) -> bool {
    !relative.is_empty() && Path::new(relative).components().all(|part| matches!(part, Component::Normal(_)))
}

/// 发送前重新校验：路径仍在工作目录内且文件存在，不通过的直接丢弃
/// （与 OpenDesign 的 `resolveSafeProjectAttachments` 一致）。结果按用户选择的顺序排列。
pub fn existing(workspace: &Path, items: &[Attachment]) -> Vec<Attachment> {
    let mut kept: Vec<(usize, &Attachment)> = items
        .iter()
        .enumerate()
        .filter(|(_, item)| is_inside_workspace(&item.path) && workspace.join(&item.path).exists())
        .collect();
    kept.sort_by_key(|(index, item)| (item.order.unwrap_or(*index as u32), *index));
    kept.into_iter().map(|(_, item)| item.clone()).collect()
}

/// 删除工作目录内一个尚未发送的附件文件（C-46）。
/// 只允许相对工作目录的普通文件；路径越界、是目录或符号链接时拒绝。文件不存在返回 `false`。
pub fn remove_attachment(workspace: &Path, relative: &str) -> Result<bool, String> {
    let trimmed = relative.trim();
    if !is_inside_workspace(trimmed) {
        return Err("附件路径不合法".to_string());
    }
    let candidate = workspace.join(trimmed);
    let meta = match fs::symlink_metadata(&candidate) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(format!("读取附件失败：{err}")),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("只能删除附件文件".to_string());
    }
    let root = workspace.canonicalize().map_err(|err| format!("读取工作目录失败：{err}"))?;
    let target = candidate.canonicalize().map_err(|err| format!("读取附件失败：{err}"))?;
    if !target.starts_with(&root) {
        return Err("附件路径超出工作目录".to_string());
    }
    fs::remove_file(&target).map_err(|err| format!("删除附件失败：{err}"))?;
    Ok(true)
}

/// 本轮指令中的附件段落，格式与 OpenDesign 的 `formatProjectAttachmentHint` 相同。没有附件时为空串。
pub fn prompt_hint(items: &[Attachment]) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut lines = vec![
        String::new(),
        String::new(),
        "Attached project files in user-visible order:".to_string(),
    ];
    lines.extend(items.iter().enumerate().map(|(index, item)| format!("{}. `{}`", index + 1, item.path)));
    lines.push(String::new());
    lines.push(
        "When the user says \"first attachment\", \"second file\", or similar, map those references to the numbered list above."
            .to_string(),
    );
    lines.join("\n")
}

fn header(headers: &tauri::http::HeaderMap, name: &str) -> Result<String, String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
        .ok_or_else(|| format!("缺少请求头 {name}"))
}

/// 选择器 / 拖拽：按磁盘路径复制进项目工作目录。
#[tauri::command]
pub async fn import_attachment_paths(
    app: tauri::AppHandle,
    db: tauri::State<'_, crate::storage::Database>,
    project_id: String,
    paths: Vec<String>,
    dir: Option<String>,
) -> Result<Vec<Attachment>, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let workspace = {
        let conn = db.connection();
        super::workspace_dir_for(&app, &conn, &project_id)?
    };
    import_paths_into(&workspace, &paths, dir.as_deref())
}

/// 粘贴：字节以原始请求体发送，`x-project-id` 与 `x-file-name` 放在请求头中。
#[tauri::command]
pub fn import_attachment_bytes(
    app: tauri::AppHandle,
    db: tauri::State<'_, crate::storage::Database>,
    request: tauri::ipc::Request<'_>,
) -> Result<Attachment, String> {
    let headers = request.headers();
    let project_id = header(headers, "x-project-id")?;
    let file_name = header(headers, "x-file-name")?;
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes,
        _ => return Err("附件内容必须以原始字节发送".to_string()),
    };
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let workspace = {
        let conn = db.connection();
        super::workspace_dir_for(&app, &conn, &project_id)?
    };
    import_bytes(&workspace, &file_name, bytes)
}

/// 拖放路径中属于文件夹的项：前端在加入托盘前先询问，避免生成一张无法重试的失败卡（C-33）。
pub fn directory_paths(paths: &[String]) -> Vec<String> {
    paths.iter().filter(|path| Path::new(path).is_dir()).cloned().collect()
}

/// 拖入的路径里哪些是文件夹（拖拽事件只给路径，浏览器端的 File 判断用不上）。
#[tauri::command]
pub fn attachment_path_directories(paths: Vec<String>) -> Vec<String> {
    directory_paths(&paths)
}

/// 项目工作目录的绝对路径，前端用它拼出缩略图地址。
#[tauri::command]
pub fn attachment_workspace_dir(
    app: tauri::AppHandle,
    db: tauri::State<'_, crate::storage::Database>,
    project_id: String,
) -> Result<String, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let conn = db.connection();
    Ok(super::workspace_dir_for(&app, &conn, &project_id)?.display().to_string())
}

/// 输入区移除尚未发送的附件时清理磁盘文件（C-46）。
/// 已被任何用户消息（含发送失败待重试的记录）引用的附件会保留，返回 `false`。
#[tauri::command]
pub fn delete_attachment(
    app: tauri::AppHandle,
    db: tauri::State<'_, crate::storage::Database>,
    project_id: String,
    path: String,
) -> Result<bool, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let path = path.trim().to_string();
    if !is_inside_workspace(&path) {
        return Err("附件路径不合法".to_string());
    }
    let conn = db.connection();
    let referenced = history::attachment_referenced(&conn, &project_id, &path)
        .map_err(|err| format!("检查附件引用失败：{err}"))?;
    if referenced {
        return Ok(false);
    }
    let workspace = super::workspace_dir_for(&app, &conn, &project_id)?;
    remove_attachment(&workspace, &path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace() -> PathBuf {
        std::env::temp_dir().join(format!("mainline-attachments-{}", uuid::Uuid::new_v4()))
    }

    fn attachment(path: &str, order: Option<u32>) -> Attachment {
        Attachment { path: path.into(), name: path.into(), kind: AttachmentKind::File, size: None, order }
    }

    #[test]
    fn sanitize_keeps_only_the_last_segment() {
        assert_eq!(sanitize_name("../secret/a.png"), "a.png");
        assert_eq!(sanitize_name("C:\\users\\b.txt"), "b.txt");
        assert_eq!(sanitize_name("a:b?.txt"), "a_b_.txt");
        assert_eq!(sanitize_name("   "), "file");
    }

    #[test]
    fn kind_follows_the_extension() {
        assert_eq!(kind_for("hero.PNG"), AttachmentKind::Image);
        assert_eq!(kind_for("spec.md"), AttachmentKind::File);
        assert_eq!(kind_for("noext"), AttachmentKind::File);
    }

    #[test]
    fn duplicate_names_get_a_numeric_suffix_before_the_extension() {
        let dir = temp_workspace();
        fs::create_dir_all(&dir).unwrap();
        let (first, _) = create_unique(&dir, "a.txt").unwrap();
        let (second, _) = create_unique(&dir, "a.txt").unwrap();
        assert_eq!(first, "a.txt");
        assert_eq!(second, "a-1.txt");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_paths_copies_files_into_the_workspace_root() {
        let dir = temp_workspace();
        let source_dir = temp_workspace();
        fs::create_dir_all(&source_dir).unwrap();
        let source = source_dir.join("brief.md");
        fs::write(&source, "hello").unwrap();

        let imported = import_paths(&dir, &[source.display().to_string(), source.display().to_string()]).unwrap();
        assert_eq!(imported.len(), 2);
        assert_eq!(imported[0].path, "brief.md");
        assert_eq!(imported[1].path, "brief-1.md");
        assert_eq!(imported[0].size, Some(5));
        assert_eq!(imported[0].order, Some(0));
        assert_eq!(imported[1].order, Some(1));
        assert_eq!(fs::read_to_string(dir.join("brief-1.md")).unwrap(), "hello");

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&source_dir);
    }

    #[test]
    fn import_paths_rejects_directories_and_missing_files() {
        let dir = temp_workspace();
        assert!(import_paths(&dir, &[dir.display().to_string()]).is_err());
        assert!(import_paths(&dir, &["/definitely/not/here.png".to_string()]).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn directory_paths_only_reports_folders() {
        let dir = temp_workspace();
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("brief.md");
        fs::write(&file, "hi").unwrap();
        let paths = vec![
            dir.display().to_string(),
            file.display().to_string(),
            "/definitely/not/here.png".to_string(),
        ];
        assert_eq!(directory_paths(&paths), vec![dir.display().to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_bytes_saves_pasted_images() {
        let dir = temp_workspace();
        let saved = import_bytes(&dir, "pasted-1.png", &[1, 2, 3]).unwrap();
        assert_eq!(saved.path, "pasted-1.png");
        assert_eq!(saved.kind, AttachmentKind::Image);
        assert_eq!(saved.size, Some(3));
        assert_eq!(fs::read(dir.join("pasted-1.png")).unwrap(), vec![1, 2, 3]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn existing_drops_escapes_and_missing_files_and_keeps_chosen_order() {
        let dir = temp_workspace();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("one.txt"), "1").unwrap();
        fs::write(dir.join("two.txt"), "2").unwrap();
        let items = vec![
            attachment("two.txt", Some(1)),
            attachment("../outside.txt", Some(0)),
            attachment("missing.txt", Some(0)),
            attachment("one.txt", Some(0)),
            attachment("/etc/passwd", Some(2)),
        ];
        let kept: Vec<String> = existing(&dir, &items).into_iter().map(|item| item.path).collect();
        assert_eq!(kept, vec!["one.txt", "two.txt"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_paths_into_copies_files_into_a_subdirectory() {
        let dir = temp_workspace();
        let source_dir = temp_workspace();
        fs::create_dir_all(&source_dir).unwrap();
        let source = source_dir.join("brief.md");
        fs::write(&source, "hello").unwrap();

        let imported = import_paths_into(
            &dir,
            &[source.display().to_string(), source.display().to_string()],
            Some("pages/hero"),
        )
        .unwrap();
        assert_eq!(imported.len(), 2);
        assert_eq!(imported[0].path, "pages/hero/brief.md");
        assert_eq!(imported[1].path, "pages/hero/brief-1.md");
        assert_eq!(imported[0].name, "brief.md");
        assert_eq!(fs::read_to_string(dir.join("pages/hero/brief.md")).unwrap(), "hello");
        assert_eq!(fs::read_to_string(dir.join("pages/hero/brief-1.md")).unwrap(), "hello");
        // 发送前重新校验仍接受子目录路径，并按选择顺序保留
        let kept: Vec<String> = existing(&dir, &imported).into_iter().map(|item| item.path).collect();
        assert_eq!(kept, vec!["pages/hero/brief.md", "pages/hero/brief-1.md"]);

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&source_dir);
    }

    #[test]
    fn import_paths_into_rejects_invalid_target_directories() {
        let dir = temp_workspace();
        let source_dir = temp_workspace();
        fs::create_dir_all(&source_dir).unwrap();
        let source = source_dir.join("brief.md");
        fs::write(&source, "hello").unwrap();
        let sources = vec![source.display().to_string()];

        assert!(import_paths_into(&dir, &sources, Some("../outside")).is_err());
        assert!(import_paths_into(&dir, &sources, Some("/abs")).is_err());
        assert!(import_paths_into(&dir, &sources, Some(".hidden")).is_err());
        // 失败时不会把文件写到工作目录之外
        assert!(!dir.parent().unwrap().join("outside").join("brief.md").exists());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&source_dir);
    }

    #[test]
    fn prompt_hint_lists_paths_in_user_visible_order() {
        assert_eq!(prompt_hint(&[]), "");
        let hint = prompt_hint(&[attachment("a.png", None), attachment("b.md", None)]);
        assert!(hint.starts_with("\n\nAttached project files in user-visible order:\n1. `a.png`\n2. `b.md`\n"));
        assert!(hint.contains("first attachment"));
    }
    #[test]
    fn remove_attachment_deletes_only_safe_regular_files() {
        let workspace = temp_workspace();
        fs::create_dir_all(workspace.join("sub")).unwrap();
        fs::write(workspace.join("a.txt"), b"a").unwrap();
        fs::write(workspace.join("sub/b.txt"), b"b").unwrap();
        fs::write(workspace.join(".env"), b"secret").unwrap();

        assert!(remove_attachment(&workspace, "a.txt").unwrap());
        assert!(!workspace.join("a.txt").exists());
        // 第二次删除：文件已经不存在
        assert!(!remove_attachment(&workspace, "a.txt").unwrap());
        // 子目录里的附件可以删除，目录本身不能被当作附件删除
        assert!(remove_attachment(&workspace, "sub/b.txt").unwrap());
        assert!(remove_attachment(&workspace, "sub").is_err());
        // 越界路径被拒绝，工作目录外的文件不受影响
        let outside = workspace.parent().unwrap().join(format!("outside-{}.txt", uuid::Uuid::new_v4()));
        fs::write(&outside, b"x").unwrap();
        assert!(remove_attachment(&workspace, "../outside.txt").is_err());
        assert!(remove_attachment(&workspace, outside.to_str().unwrap()).is_err());
        assert!(outside.exists());
        let _ = fs::remove_file(&outside);
        // 隐藏文件同样允许（导入时的文件名可能以点开头）
        assert!(remove_attachment(&workspace, ".env").unwrap());
        let _ = fs::remove_dir_all(&workspace);
    }

}

//! 原型预览：读取项目工作目录里的 `index.html`，供画布预览与查看源码。
//!
//! 原型模式下 agent 把交付物写到工作目录根的 `index.html`（见 `chat_mode.rs`）。
//! 这里只负责定位、读取与轮询文件信息；预览地址由前端用 asset 协议拼出（工作目录已在 asset 作用域内）。

use std::path::{Path, PathBuf};

use super::sessions;

/// 原型入口文件名（与原型模式的指令保持一致）
pub const PROTOTYPE_FILE: &str = "index.html";
/// 源码视图最多读取的字节数，超过时直接拒绝，避免大文件撑爆界面
pub(crate) const MAX_SOURCE_BYTES: u64 = 2 * 1024 * 1024;

/// 工作目录里的原型入口：必须是普通文件（目录同名时视为不存在）
pub fn prototype_file(workspace: &Path) -> Option<PathBuf> {
    let path = workspace.join(PROTOTYPE_FILE);
    path.is_file().then_some(path)
}

/// 原型文件的状态：路径、修改时刻与大小。
/// 前端运行中轮询它判断文件是否被改写，据此刷新实时构建预览。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeArtifact {
    pub path: String,
    /// 文件最后修改时刻（毫秒时间戳）
    pub mtime_ms: u64,
    /// 文件字节数（与 mtime 一起判断内容是否被改写）
    pub size: u64,
}

fn artifact_of(path: &Path) -> Result<PrototypeArtifact, String> {
    let meta = std::fs::metadata(path).map_err(|err| format!("读取原型信息失败：{err}"))?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    Ok(PrototypeArtifact {
        path: path.display().to_string(),
        mtime_ms,
        size: meta.len(),
    })
}

/// 工作目录里原型入口的状态；还没有生成时返回 `None`。
fn workspace_artifact(workspace: &Path) -> Result<Option<PrototypeArtifact>, String> {
    let Some(path) = prototype_file(workspace) else {
        return Ok(None);
    };
    artifact_of(&path).map(Some)
}

/// 项目原型入口的状态；还没有生成时返回 `null`。
#[tauri::command]
pub fn prototype_artifact(app: tauri::AppHandle, project_id: String) -> Result<Option<PrototypeArtifact>, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = super::project_workspace_path(&app, &project_id)?;
    workspace_artifact(&workspace)
}

/// 原型入口的源码文本；还没有生成时返回 `null`，超过大小上限时返回错误。
#[tauri::command]
pub fn prototype_source(app: tauri::AppHandle, project_id: String) -> Result<Option<String>, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = super::project_workspace_path(&app, &project_id)?;
    let Some(path) = prototype_file(&workspace) else {
        return Ok(None);
    };
    let size = std::fs::metadata(&path)
        .map_err(|err| format!("读取原型失败：{err}"))?
        .len();
    if size > MAX_SOURCE_BYTES {
        return Err(format!("{PROTOTYPE_FILE} 超过 2 MB，无法在预览中读取"));
    }
    std::fs::read_to_string(&path)
        .map(Some)
        .map_err(|err| format!("读取原型失败：{err}"))
}

/// 对原型入口运行反 AI 味 lint；还没有生成时返回 `null`。
/// 返回的 `agentMessage` 为空表示没有 findings。
#[tauri::command]
pub fn prototype_lint(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<Option<super::lint_artifact::LintReport>, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let workspace = super::project_workspace_path(&app, &project_id)?;
    super::lint_artifact::lint_workspace(&workspace)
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
    fn finds_index_html_at_the_workspace_root() {
        let dir = temp_workspace();
        assert_eq!(prototype_file(&dir), None);
        assert_eq!(workspace_artifact(&dir).unwrap(), None);

        std::fs::write(dir.join(PROTOTYPE_FILE), "<h1>hi</h1>").unwrap();
        assert_eq!(prototype_file(&dir), Some(dir.join(PROTOTYPE_FILE)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_directory_named_index_html_is_not_a_prototype() {
        let dir = temp_workspace();
        std::fs::create_dir_all(dir.join(PROTOTYPE_FILE)).unwrap();
        assert_eq!(prototype_file(&dir), None);
        assert_eq!(workspace_artifact(&dir).unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn artifact_reports_path_size_and_mtime_and_follows_rewrites() {
        let dir = temp_workspace();
        let file = dir.join(PROTOTYPE_FILE);
        std::fs::write(&file, "<h1>hi</h1>").unwrap();
        let first = workspace_artifact(&dir).unwrap().unwrap();
        assert_eq!(first.path, file.display().to_string());
        assert_eq!(first.size, "<h1>hi</h1>".len() as u64);
        assert!(first.mtime_ms > 0);

        std::fs::write(&file, "<h1>hello</h1>").unwrap();
        let second = workspace_artifact(&dir).unwrap().unwrap();
        assert_eq!(second.size, "<h1>hello</h1>".len() as u64);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

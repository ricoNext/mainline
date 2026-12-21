//! 项目的本地工作目录（`linkedDirs`）。
//!
//! 与 OpenDesign 保持一致：
//! - 目录只用于让 agent 读取（经 `--add-dir` 挂载），不复制、不导入。
//! - 对 Claude 而言这是软只读：只通过提示词约定不修改，并非权限层面的硬限制。
//! - 路径校验规则对应 OpenDesign `apps/daemon/src/linked-dirs.ts`。
//! - 运行时每轮把目录列表写进本轮的指令段（不进入稳定的 system prompt）。

use std::path::{Path, PathBuf};

/// 最近使用的工作目录最多保留的条数（与 OpenDesign 的 `RECENT_LINKED_DIRS_MAX` 一致）
pub const RECENT_MAX: usize = 5;

#[cfg(windows)]
const BLOCKED: &[&str] = &["C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)"];
#[cfg(not(windows))]
const BLOCKED: &[&str] = &["/etc", "/proc", "/sys", "/dev", "/boot"];

/// 被拦截的系统目录，包括它们的真实路径（macOS 上 `/etc` 实际指向 `/private/etc`）
fn blocked_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = BLOCKED.iter().map(PathBuf::from).collect();
    for raw in BLOCKED {
        if let Ok(real) = std::fs::canonicalize(raw) {
            roots.push(real);
        }
    }
    roots
}

/// 判断真实路径是否为系统目录，或者是系统目录的祖先（例如文件系统根目录）
fn is_blocked(real: &Path, roots: &[PathBuf]) -> bool {
    if real.parent().is_none() {
        return true;
    }
    roots.iter().any(|root| real.starts_with(root) || root.starts_with(real))
}

/// 校验并规范化工作目录：必须是绝对路径、存在、是目录，且不是系统目录。
/// 返回真实路径（去重后保持输入顺序）。任一项无效即整体失败，错误信息面向用户。
pub fn validate(dirs: &[String]) -> Result<Vec<String>, String> {
    let roots = blocked_roots();
    let mut out: Vec<String> = Vec::new();
    for raw in dirs {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("工作目录不能为空".to_string());
        }
        let path = Path::new(trimmed);
        if !path.is_absolute() {
            return Err(format!("工作目录必须是绝对路径：{trimmed}"));
        }
        let real = std::fs::canonicalize(path)
            .map_err(|_| format!("目录不存在或无法访问：{trimmed}"))?;
        if !real.is_dir() {
            return Err(format!("不是目录：{trimmed}"));
        }
        if is_blocked(&real, &roots) {
            return Err(format!("不允许使用系统目录：{trimmed}"));
        }
        let value = real.to_string_lossy().to_string();
        if !out.contains(&value) {
            out.push(value);
        }
    }
    Ok(out)
}

/// 本轮指令段中的目录说明（与 OpenDesign 的 `linkedDirsHint` 文本一致）。
/// 没有目录时返回空串；有目录时以两个换行结尾，便于直接拼接在用户请求之前。
pub fn prompt_hint(dirs: &[String]) -> String {
    if dirs.is_empty() {
        return String::new();
    }
    let list = dirs
        .iter()
        .map(|dir| format!("- `{dir}`"))
        .collect::<Vec<_>>()
        .join("\n");
    format!("Linked code folders (read-only reference code the user wants you to see):\n{list}\n\n")
}

/// 挂载参数：每个目录一对 `--add-dir <目录>`
pub fn add_dir_args(dirs: &[String]) -> Vec<String> {
    dirs.iter()
        .flat_map(|dir| ["--add-dir".to_string(), dir.clone()])
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mainline-linked-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn accepts_existing_directory_and_returns_real_path() {
        let dir = temp_dir("ok");
        let input = dir.display().to_string();
        let out = validate(std::slice::from_ref(&input)).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0], std::fs::canonicalize(&dir).unwrap().display().to_string());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn deduplicates_and_trims() {
        let dir = temp_dir("dedup");
        let input = dir.display().to_string();
        let out = validate(&[format!("  {input}  "), input.clone()]).unwrap();
        assert_eq!(out.len(), 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_relative_missing_file_and_empty() {
        assert!(validate(&["relative/path".to_string()]).unwrap_err().contains("绝对路径"));
        assert!(validate(&["".to_string()]).is_err());
        let missing = temp_dir("missing").join("nope");
        assert!(validate(&[missing.display().to_string()]).unwrap_err().contains("不存在"));
        let dir = temp_dir("file");
        let file = dir.join("a.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(validate(&[file.display().to_string()]).unwrap_err().contains("不是目录"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_filesystem_root_and_system_directories() {
        let root = if cfg!(windows) { "C:\\" } else { "/" };
        assert!(validate(&[root.to_string()]).unwrap_err().contains("系统目录"));
        if !cfg!(windows) {
            // /etc 在 macOS 上是符号链接，真实路径会命中拦截
            assert!(validate(&["/etc".to_string()]).unwrap_err().contains("系统目录"));
            // /proc 在 macOS 上不存在，报“不存在”即可；Linux 上应命中拦截
            assert!(validate(&["/proc".to_string()]).is_err());
        }
    }

    #[test]
    fn hint_is_empty_without_dirs_and_lists_each_dir() {
        assert_eq!(prompt_hint(&[]), "");
        let hint = prompt_hint(&["/a".to_string(), "/b".to_string()]);
        assert!(hint.starts_with("Linked code folders (read-only reference code the user wants you to see):\n"));
        assert!(hint.contains("- `/a`\n- `/b`"));
        assert!(hint.ends_with("\n\n"));
    }

    #[test]
    fn add_dir_args_pairs_each_directory() {
        assert_eq!(
            add_dir_args(&["/a".to_string(), "/b".to_string()]),
            vec!["--add-dir", "/a", "--add-dir", "/b"]
        );
        assert!(add_dir_args(&[]).is_empty());
    }
}

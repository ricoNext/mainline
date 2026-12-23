//! 项目的本地工作目录（`linkedDirs`）。
//!
//! 与 OpenDesign 保持一致：
//! - 目录只用于让 agent 读取（经 `--add-dir` 挂载），不复制、不导入。
//! - 对 Claude 而言这是软只读：只通过提示词约定不修改，并非权限层面的硬限制。
//! - 路径校验规则对应 OpenDesign `apps/daemon/src/linked-dirs.ts`。
//! - 运行时每轮把目录列表写进本轮的指令段（不进入稳定的 system prompt）。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// 最近使用的工作目录最多保留的条数（与 OpenDesign 的 `RECENT_LINKED_DIRS_MAX` 一致）
pub const RECENT_MAX: usize = 5;

/// 工作目录来源类型：引用其它项目，或关联本地代码目录
pub const KIND_PROJECT: &str = "project";
pub const KIND_LOCAL_CODE: &str = "local-code";

/// 带来源语义的工作目录上下文（持久化在 `linked_dir_contexts_json`）。
/// `linked_dirs` / `linked_dirs_json` 继续作为路径列表保留，`--add-dir` 仍按它挂载。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedDirContext {
    /// canonical 后的绝对路径
    pub dir: String,
    /// `project`（引用其它项目）或 `local-code`（关联本地代码）
    #[serde(default)]
    pub kind: String,
    /// 展示名称：项目名或文件夹名
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// kind 为 project 时的来源项目 ID
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_project_id: Option<String>,
}

/// 路径最后一段，作为默认 label
pub fn folder_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string())
}

/// 校验并规范化整组上下文：任一目录或 kind 无效即整组失败。
/// 保持首次出现的顺序并按 canonical 路径去重；label 为空时回落到文件夹名。
pub fn normalize_contexts(contexts: &[LinkedDirContext]) -> Result<Vec<LinkedDirContext>, String> {
    if contexts.is_empty() {
        return Ok(Vec::new());
    }
    let raw_dirs: Vec<String> = contexts.iter().map(|ctx| ctx.dir.clone()).collect();
    // 复用目录校验：必须绝对、存在、是目录、非系统目录，并返回 canonical 路径
    validate(&raw_dirs)?;
    let mut out: Vec<LinkedDirContext> = Vec::new();
    for ctx in contexts {
        let trimmed = ctx.dir.trim();
        let real = std::fs::canonicalize(trimmed)
            .map_err(|_| format!("目录不存在或无法访问：{trimmed}"))?;
        let dir = real.to_string_lossy().to_string();
        if out.iter().any(|item| item.dir == dir) {
            continue;
        }
        let kind = match ctx.kind.trim().to_ascii_lowercase().as_str() {
            "" | KIND_LOCAL_CODE => KIND_LOCAL_CODE.to_string(),
            KIND_PROJECT => KIND_PROJECT.to_string(),
            other => {
                return Err(format!(
                    "不支持的关联目录类型：{other}（可选：project、local-code）"
                ));
            }
        };
        let label = ctx
            .label
            .as_deref()
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| folder_name(&dir));
        let source_project_id = ctx
            .source_project_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_string);
        out.push(LinkedDirContext {
            dir,
            kind,
            label: Some(label),
            source_project_id,
        });
    }
    Ok(out)
}

/// 旧数据（只有 `linkedDirs` 路径列表）的兜底上下文：按 `local-code` 处理。
pub fn contexts_from_dirs(dirs: &[String]) -> Vec<LinkedDirContext> {
    dirs.iter()
        .map(|dir| LinkedDirContext {
            dir: dir.clone(),
            kind: KIND_LOCAL_CODE.to_string(),
            label: Some(folder_name(dir)),
            source_project_id: None,
        })
        .collect()
}

/// 上下文对应的路径列表（保持顺序、去重）
pub fn dirs_from_contexts(contexts: &[LinkedDirContext]) -> Vec<String> {
    let mut dirs = Vec::with_capacity(contexts.len());
    for ctx in contexts {
        if !dirs.contains(&ctx.dir) {
            dirs.push(ctx.dir.clone());
        }
    }
    dirs
}

/// 每轮 `## Active workspace context` 块（对齐 OpenDesign 的 run context 语义）。
/// 只放在用户消息前，不进入稳定 system prompt，避免破坏缓存。
pub fn context_prompt_hint(contexts: &[LinkedDirContext]) -> String {
    if contexts.is_empty() {
        return String::new();
    }
    let mut lines = vec![
        "## Active workspace context".to_string(),
        String::new(),
        "The user linked these workspace sources as context. Use them as the default target for \
         phrases like \"the referenced code\", \"this project\", or \"that folder\" unless the user says otherwise. \
         Use project-relative paths when reading or editing project files, and treat absolute local paths as \
         reference context unless explicitly asked to edit them."
            .to_string(),
        String::new(),
    ];
    for (index, ctx) in contexts.iter().enumerate() {
        let label = ctx
            .label
            .as_deref()
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| folder_name(&ctx.dir));
        let kind = if ctx.kind == KIND_PROJECT { KIND_PROJECT } else { KIND_LOCAL_CODE };
        lines.push(format!("{}. {kind}: {label} (`{}`)", index + 1, ctx.dir));
    }
    let has_project = contexts.iter().any(|ctx| ctx.kind == KIND_PROJECT);
    let has_local = contexts.iter().any(|ctx| ctx.kind != KIND_PROJECT);
    if has_project {
        lines.push(
            "- Referenced projects: use the absolute path as a read-only reference project when present. \
             Search and read relevant files before applying ideas to the current project; do not edit the \
             referenced project unless the user explicitly asks."
                .to_string(),
        );
    }
    if has_local {
        lines.push(
            "- Local code folders: use the absolute path as read-only implementation context. Inspect files \
             under that folder when useful, align with its conventions, and make edits only in the active \
             project unless the user explicitly asks otherwise."
                .to_string(),
        );
    }
    lines.push(String::new());
    lines.join("\n")
}

/// 本轮实际附加到用户消息前的上下文块：先 `Active workspace context`，再保留
/// `Linked code folders` 路径说明。两者都为空时返回空串。
pub fn workspace_context_hint(contexts: &[LinkedDirContext], dirs: &[String]) -> String {
    let context = context_prompt_hint(contexts);
    let linked = prompt_hint(dirs);
    if context.is_empty() {
        linked
    } else if linked.is_empty() {
        format!("{context}\n")
    } else {
        format!("{context}{linked}")
    }
}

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

    #[test]
    fn normalize_contexts_keeps_kind_label_and_canonical_path() {
        let dir = temp_dir("ctx");
        let other = temp_dir("ctx2");
        let input = vec![
            LinkedDirContext {
                dir: format!(" {} ", dir.display()),
                kind: "project".to_string(),
                label: Some("  参考项目  ".to_string()),
                source_project_id: Some("p1".to_string()),
            },
            LinkedDirContext {
                dir: format!(" {} ", dir.display()),
                kind: "local-code".to_string(),
                label: Some("重复".to_string()),
                source_project_id: None,
            },
        ];
        let contexts = normalize_contexts(&input).unwrap();
        assert_eq!(contexts.len(), 1);
        assert_eq!(contexts[0].kind, "project");
        assert_eq!(contexts[0].label.as_deref(), Some("参考项目"));
        assert_eq!(contexts[0].source_project_id.as_deref(), Some("p1"));

        let fallback = normalize_contexts(&[LinkedDirContext {
            dir: other.display().to_string(),
            kind: "".to_string(),
            label: None,
            source_project_id: None,
        }])
        .unwrap();
        assert_eq!(fallback[0].kind, "local-code");
        assert_eq!(fallback[0].label.as_deref(), Some(super::folder_name(&fallback[0].dir).as_str()));

        assert!(normalize_contexts(&[LinkedDirContext {
            dir: dir.display().to_string(),
            kind: "unknown".to_string(),
            label: None,
            source_project_id: None,
        }])
        .unwrap_err()
        .contains("类型"));

        std::fs::remove_dir_all(&dir).ok();
        std::fs::remove_dir_all(&other).ok();
    }

    #[test]
    fn context_hint_lists_both_kinds_with_read_only_semantics() {
        let contexts = vec![
            LinkedDirContext {
                dir: "/tmp/ref-project".to_string(),
                kind: "project".to_string(),
                label: Some("Shop".to_string()),
                source_project_id: Some("p1".to_string()),
            },
            LinkedDirContext {
                dir: "/tmp/local-code".to_string(),
                kind: "local-code".to_string(),
                label: Some("web".to_string()),
                source_project_id: None,
            },
        ];
        let hint = context_prompt_hint(&contexts);
        assert!(hint.starts_with("## Active workspace context\n"));
        assert!(hint.contains("1. project: Shop (`/tmp/ref-project`)"));
        assert!(hint.contains("2. local-code: web (`/tmp/local-code`)"));
        assert!(hint.contains("do not edit the referenced project"));
        assert!(hint.contains("make edits only in the active project"));

        let combined = workspace_context_hint(&contexts, &["/tmp/ref-project".to_string()]);
        assert!(combined.contains("## Active workspace context"));
        assert!(combined.contains("Linked code folders (read-only reference code the user wants you to see):"));
        assert!(combined.contains("- `/tmp/ref-project`"));

        // 旧数据只有路径时按 local-code 兜底
        let legacy = contexts_from_dirs(&["/tmp/legacy".to_string()]);
        assert_eq!(legacy[0].kind, "local-code");
        assert_eq!(dirs_from_contexts(&legacy), vec!["/tmp/legacy"]);
    }
}

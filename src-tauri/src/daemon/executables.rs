//! 本机 agent CLI 的可执行文件解析与子进程环境。
//!
//! macOS 上从 Finder / 应用程序目录双击启动的 App，继承的是 launchd 的最小
//! PATH（通常只有 `/usr/bin:/bin:/usr/sbin:/sbin`），不会读取 `~/.zshrc`。
//! 开发模式（`pnpm tauri dev`）从终端启动才继承完整 PATH，所以会出现
//! 「本地开发能用、安装包报 `No such file or directory (os error 2)`」。
//!
//! 这里对齐 OpenDesign 的做法：
//! 1. 在 PATH 之外补充常见用户工具链目录（Homebrew、npm/pnpm、Vite+、
//!    nvm/fnm/mise、bun/volta/asdf 等），用于解析 agent CLI；
//! 2. spawn 子进程时重建 `PATH`，把解析出的二进制所在目录、脚本 shebang
//!    解释器目录（例如 `#!/usr/bin/env node` 的 node）放在最前，避免脚本
//!    本身找到了但解释器找不到。

use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use tokio::process::Command;

/// 解析 agent 可执行文件：
/// 1. `env_key` 环境变量显式指定（支持绝对路径或命令名）
/// 2. 在「PATH + 常见用户工具链目录」中按 `names` 顺序查找可执行文件
/// 3. 都找不到时返回首个名字，交给 spawn 报错（错误信息会给出排查提示）
pub fn resolve_agent_bin(env_key: &str, names: &[&str]) -> String {
    resolve_agent_bin_multi(&[env_key], names)
}

/// 与 `resolve_agent_bin` 相同，但按顺序检查多个覆盖环境变量（如 DeepSeek 的
/// `CODEWHALE_BIN` / `DEEPSEEK_BIN`）。
pub fn resolve_agent_bin_multi(env_keys: &[&str], names: &[&str]) -> String {
    for key in env_keys {
        if let Ok(value) = std::env::var(key) {
            let value = value.trim();
            if !value.is_empty() {
                let expanded = expand_user_path(value);
                if Path::new(&expanded).is_absolute() || expanded.contains(['/', '\\']) {
                    return expanded;
                }
                // 裸命令名：同样在合并搜索路径中解析为完整路径，避免 GUI 启动时
                // 子进程 PATH 缺失导致探测成功但实际启动失败。
                if let Some(path) = find_on_path(&expanded) {
                    return path.to_string_lossy().into_owned();
                }
                return expanded;
            }
        }
    }
    for name in names {
        if let Some(path) = find_on_path(name) {
            return path.to_string_lossy().into_owned();
        }
    }
    names.first().copied().unwrap_or("").to_string()
}

/// 展开 `~` / `~/` 前缀（与探测时的覆盖值校验保持一致）。
fn expand_user_path(raw: &str) -> String {
    let Some(home) = home_dir() else {
        return raw.to_string();
    };
    if raw == "~" {
        return home.to_string_lossy().into_owned();
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        return home.join(rest).to_string_lossy().into_owned();
    }
    raw.to_string()
}

/// 在合并后的搜索路径中查找可执行文件。
pub fn find_on_path(name: &str) -> Option<PathBuf> {
    find_executable_in_dirs(name, &search_dirs())
}

/// 解析 agent 时使用的完整搜索目录：当前 PATH → 用户工具链 → 系统目录。
pub fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            if !dir.as_os_str().is_empty() {
                dirs.push(dir);
            }
        }
    }
    dirs.extend(user_toolchain_bin_dirs());
    dedupe_paths(dirs)
}

/// 为 agent CLI 子进程设置环境：重建 PATH，确保 shebang 解释器也可找到。
pub fn apply_child_env(cmd: &mut Command, bin: &str) {
    apply_child_env_with_search(cmd, bin, &search_dirs());
}

/// 与 `apply_child_env` 相同，但由调用方传入搜索目录（探测时与解析使用同一组目录）。
pub(crate) fn apply_child_env_with_search(cmd: &mut Command, bin: &str, search: &[PathBuf]) {
    let mut prepend: Vec<PathBuf> = Vec::new();
    let bin_path = Path::new(bin);
    if bin_path.is_absolute() {
        if let Some(parent) = bin_path.parent() {
            prepend.push(parent.to_path_buf());
        }
    }
    if let Some(interpreter) = shebang_interpreter(bin, search) {
        if let Some(parent) = interpreter.parent() {
            prepend.push(parent.to_path_buf());
        }
    }
    let path = build_child_path(&prepend, search);
    cmd.env("PATH", path);
}

/// 子进程 PATH = 前置目录（二进制目录、解释器目录）+ 当前 PATH + 用户工具链。
fn build_child_path(prepend: &[PathBuf], search: &[PathBuf]) -> OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    dirs.extend(prepend.iter().cloned());
    dirs.extend(search.iter().cloned());
    let dirs = dedupe_paths(dirs);
    std::env::join_paths(&dirs).unwrap_or_else(|_| OsString::from(
        dirs.iter()
            .map(|d| d.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join(":"),
    ))
}

fn dedupe_paths(dirs: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for dir in dirs {
        if dir.as_os_str().is_empty() {
            continue;
        }
        if seen.insert(dir.clone()) {
            out.push(dir);
        }
    }
    out
}

pub(crate) fn find_executable_in_dirs(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    for dir in dirs {
        let candidate = dir.join(name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

pub(crate) fn is_executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        match fs::metadata(path) {
            Ok(meta) => meta.permissions().mode() & 0o111 != 0,
            Err(_) => false,
        }
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// 读取脚本 shebang，返回解释器可执行文件路径：
/// - `#!/usr/bin/env node` → 在搜索目录中找到 `node`
/// - `#!/bin/bash` → `/bin/bash` 本身
fn shebang_interpreter(bin: &str, search: &[PathBuf]) -> Option<PathBuf> {
    let mut file = fs::File::open(bin).ok()?;
    let mut buf = [0u8; 256];
    let n = file.read(&mut buf).ok()?;
    let head = &buf[..n];
    if !head.starts_with(b"#!") {
        return None;
    }
    let line_end = head.iter().position(|&b| b == b'\n').unwrap_or(head.len());
    let line = String::from_utf8_lossy(&head[2..line_end]);
    let mut parts = line.split_whitespace();
    let program = parts.next()?;
    if program.is_empty() {
        return None;
    }
    let program_path = Path::new(program);
    let mention = program_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if mention == "env" {
        // `#!/usr/bin/env node` / `#!/usr/bin/env -S node ...`
        let mut command = None;
        for token in parts {
            if token.starts_with('-') {
                continue;
            }
            command = Some(token);
            break;
        }
        let command = command?;
        if Path::new(command).is_absolute() && is_executable_file(Path::new(command)) {
            return Some(PathBuf::from(command));
        }
        return find_executable_in_dirs(command, search);
    }
    if program_path.is_absolute() && is_executable_file(program_path) {
        return Some(program_path.to_path_buf());
    }
    find_executable_in_dirs(mention, search)
}

/// 用户级工具链目录：GUI 启动时 PATH 里没有、但 CLI 实际可能安装的位置。
pub fn user_toolchain_bin_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let home = home_dir();

    // 显式配置的工具链前缀优先于约定目录。
    if let Ok(vp_home) = std::env::var("VP_HOME") {
        let trimmed = vp_home.trim();
        if !trimmed.is_empty() {
            dirs.push(expand_home(trimmed, home.as_deref()).join("bin"));
        }
    }
    let npm_prefix = std::env::var("NPM_CONFIG_PREFIX")
        .ok()
        .or_else(|| std::env::var("npm_config_prefix").ok());
    if let Some(prefix) = npm_prefix.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        dirs.push(expand_home(prefix, home.as_deref()).join("bin"));
    }

    if let Some(home) = &home {
        for rel in [
            ".local/bin",
            ".vite-plus/bin",
            ".local/share/vite-plus/bin",
            ".kimi-code/bin",
            ".opencode/bin",
            ".mimocode/bin",
            ".codewhale/bin",
            ".qwen/bin",
            ".grok/bin",
            ".qoder/entry",
            ".bun/bin",
            ".volta/bin",
            ".asdf/shims",
            "Library/pnpm",
            ".cargo/bin",
            ".npm-global/bin",
            ".npm-packages/bin",
            ".deno/bin",
            "go/bin",
            ".pyenv/shims",
            ".nix-profile/bin",
        ] {
            dirs.push(home.join(rel));
        }

        // mise shims（尊重 MISE_DATA_DIR）
        let mise_data = std::env::var("MISE_DATA_DIR")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .map(|v| expand_home(&v, Some(home)))
            .unwrap_or_else(|| home.join(".local/share/mise"));
        dirs.push(mise_data.join("shims"));
        if std::env::var("MISE_DATA_DIR").map(|v| v.trim().is_empty()).unwrap_or(true) {
            dirs.push(home.join(".mise/shims"));
        }

        // 版本管理器下的 Node：agent CLI（npm 全局包）与脚本 shebang 都依赖它。
        let node_roots: [(&Path, &[&str]); 6] = [
            (&home.join(".local/share/vite-plus/js_runtime/node"), &["bin"]),
            (&home.join(".nvm/versions/node"), &["bin"]),
            (&home.join(".local/share/fnm/node-versions"), &["installation", "bin"]),
            (&home.join(".fnm/node-versions"), &["installation", "bin"]),
            (&mise_data.join("installs/node"), &["bin"]),
            (&home.join(".mise/installs/node"), &["bin"]),
        ];
        for (root, segments) in node_roots {
            dirs.extend(existing_versioned_bin_dirs(root, segments));
        }
    }

    // GUI 启动时也保证系统目录存在；App 内没有 shell 的 PATH 兜底。
    #[cfg(unix)]
    dirs.extend(
        ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
            .iter()
            .map(PathBuf::from),
    );

    dedupe_paths(dirs)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

fn expand_home(raw: &str, home: Option<&Path>) -> PathBuf {
    if raw == "~" {
        if let Some(home) = home {
            return home.to_path_buf();
        }
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = home {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

/// 枚举 `<root>/<version>/<segments...>` 中实际存在的目录，版本号新的在前。
fn existing_versioned_bin_dirs(root: &Path, segments: &[&str]) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else { return Vec::new() };
    let mut names: Vec<String> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|t| t.is_dir() || t.is_symlink()).unwrap_or(false))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect();
    names.sort_by(|a, b| compare_version_desc(a, b));
    let mut out = Vec::new();
    for name in names {
        let mut dir = root.join(name);
        for seg in segments {
            dir = dir.join(seg);
        }
        if dir.is_dir() {
            out.push(dir);
        }
    }
    out
}

fn compare_version_desc(a: &str, b: &str) -> std::cmp::Ordering {
    match (parse_version(a), parse_version(b)) {
        (Some(va), Some(vb)) => vb.cmp(&va),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => b.cmp(a),
    }
}

fn parse_version(name: &str) -> Option<[u64; 3]> {
    let trimmed = name.strip_prefix('v').unwrap_or(name);
    let mut parts = trimmed.split('.');
    let mut out = [0u64; 3];
    for slot in &mut out {
        *slot = parts.next()?.parse().ok()?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some(out)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mainline-exec-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_executable(path: &Path, body: &str) {
        fs::write(path, body).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn finds_executable_in_fallback_dirs_but_skips_non_executable() {
        let dir = temp_dir("find");
        fs::write(dir.join("codebuddy"), "not executable").unwrap();
        assert_eq!(find_executable_in_dirs("codebuddy", &[dir.clone()]), None);
        write_executable(&dir.join("codebuddy"), "#!/bin/sh\n");
        assert_eq!(
            find_executable_in_dirs("codebuddy", &[dir.clone()]),
            Some(dir.join("codebuddy"))
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn shebang_env_node_resolves_interpreter_from_search_dirs() {
        let dir = temp_dir("shebang");
        let node_dir = dir.join("node-bin");
        fs::create_dir_all(&node_dir).unwrap();
        write_executable(&node_dir.join("node"), "#!/bin/sh\n");
        let script = dir.join("codebuddy");
        write_executable(&script, "#!/usr/bin/env node\nconsole.log('hi');\n");

        let interpreter = shebang_interpreter(script.to_str().unwrap(), &[node_dir.clone()]).unwrap();
        assert_eq!(interpreter, node_dir.join("node"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn child_path_prepends_runtime_dir_and_dedupes() {
        let dir = temp_dir("path");
        let bin_dir = dir.join("bin");
        let node_dir = dir.join("node");
        let search = vec![bin_dir.clone(), PathBuf::from("/usr/bin")];
        let joined = build_child_path(&[node_dir.clone(), bin_dir.clone()], &search);
        let parts: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(parts[0], node_dir);
        assert_eq!(parts[1], bin_dir);
        assert_eq!(parts[2], PathBuf::from("/usr/bin"));
        assert_eq!(parts.iter().filter(|p| *p == &bin_dir).count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn versioned_node_dirs_prefer_newest() {
        let dir = temp_dir("versions");
        for version in ["24.22.2", "26.15.0", "26.15.1"] {
            fs::create_dir_all(dir.join(version).join("bin")).unwrap();
        }
        fs::write(dir.join("26.15.0.lock"), "").unwrap();
        let dirs = existing_versioned_bin_dirs(&dir, &["bin"]);
        let names: Vec<String> = dirs
            .iter()
            .map(|d| d.parent().unwrap().file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["26.15.1", "26.15.0", "24.22.2"]);
        let _ = fs::remove_dir_all(&dir);
    }
}

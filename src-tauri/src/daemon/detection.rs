//! 本机 agent CLI 探测：对齐 OpenDesign 的「先扫描，再决定哪些渠道可用」。
//!
//! 对每个内置渠道（`AGENT_DEFS`）：
//! 1. 若设置了 `*_BIN` 环境变量，则只使用该覆盖值（无效时诊断 `configured-bin-invalid`）；
//! 2. 否则在 PATH + 常见用户工具链目录中按候选名收集已存在的文件（与各适配器的
//!    `bin_names` 保持一致）；
//! 3. 逐个启动 `--version`（带超时）以区分「可调用」与「不可执行 / 坏 shim」，
//!    坏 shim 会继续尝试后续候选（对齐 OpenDesign 的候选遍历）；
//! 4. 找不到文件时给出 `not-on-path` 与已搜索目录；全部候选都无法启动时按最后一次
//!    失败给出 `not-executable` / `shim-broken`；
//! 5. DeepSeek Harness 额外检查 `~/.dsh/profiles/open-design/package.json`，
//!    缺失时返回 `runtime-profile-incompatible`。
//!
//! 所有渠道并行探测，完成一个即可通过 Tauri `Channel` 推送给前端。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tokio::process::Command;
use tokio::task::JoinSet;

use super::deepseek_harness::PROFILE_NAME;
use super::executables;

/// 单次 `--version` 探测默认超时（对齐 OpenDesign）
const DEFAULT_VERSION_TIMEOUT_MS: u64 = 3_000;
/// 最多尝试的候选可执行文件数，避免同一名字在多个目录被遮蔽时无限遍历
const MAX_EXECUTABLE_ATTEMPTS: usize = 8;
/// `not-on-path` 诊断最多附带的搜索目录数
const MAX_SEARCHED_DIRS: usize = 24;

struct AgentDef {
    id: &'static str,
    name: &'static str,
    /// 展示用命令名（与前端 `AGENT_CHANNELS` 的 `cli` 字段一致）
    bin: &'static str,
    /// `*_BIN` 覆盖环境变量（按优先级）
    env_keys: &'static [&'static str],
    /// PATH 中的候选可执行文件名（与各适配器解析时使用的顺序一致）
    bin_names: &'static [&'static str],
    version_timeout_ms: u64,
    install_url: &'static str,
    docs_url: &'static str,
    /// 是否需要 `~/.dsh/profiles/open-design/package.json`（DeepSeek Harness）
    requires_open_design_profile: bool,
}

static AGENT_DEFS: &[AgentDef] = &[
    AgentDef {
        id: "claude",
        name: "Claude Code",
        bin: "claude",
        env_keys: &["CLAUDE_BIN"],
        bin_names: &["claude"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://docs.anthropic.com/en/docs/claude-code/setup",
        docs_url: "https://docs.anthropic.com/en/docs/claude-code",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "codebuddy",
        name: "CodeBuddy Code",
        bin: "codebuddy",
        env_keys: &["CODEBUDDY_BIN"],
        bin_names: &["codebuddy", "cbc"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://www.codebuddy.cn",
        docs_url: "https://www.codebuddy.cn/docs/workbuddy/Overview",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "codex",
        name: "Codex CLI",
        bin: "codex",
        env_keys: &["CODEX_BIN"],
        bin_names: &["codex"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://github.com/openai/codex",
        docs_url: "https://developers.openai.com/codex",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "grok-build",
        name: "Grok Build",
        bin: "grok",
        env_keys: &["GROK_BIN"],
        bin_names: &["grok"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://x.ai/cli",
        docs_url: "https://x.ai/cli",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "opencode",
        name: "OpenCode",
        bin: "opencode",
        env_keys: &["OPENCODE_BIN"],
        bin_names: &["opencode"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://opencode.ai/docs",
        docs_url: "https://github.com/sst/opencode",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "qoder",
        name: "Qoder CLI",
        bin: "qodercli",
        env_keys: &["QODER_BIN"],
        bin_names: &["qodercli", "qoder"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://qoder.com/download",
        docs_url: "https://docs.qoder.com",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "trae-cli",
        name: "Trae CLI",
        bin: "traecli",
        env_keys: &["TRAE_CLI_BIN"],
        bin_names: &["traecli", "trae-cli", "traex"],
        version_timeout_ms: 10_000,
        install_url: "https://www.volcengine.com/docs/86677/2227861?lang=zh",
        docs_url: "https://www.volcengine.com/docs/86677/2227861?lang=zh",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "pi",
        name: "Pi",
        bin: "pi",
        env_keys: &["PI_BIN"],
        bin_names: &["pi"],
        version_timeout_ms: 15_000,
        install_url: "https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/README.md",
        docs_url: "https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/README.md",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "qwen",
        name: "Qwen Code",
        bin: "qwen",
        env_keys: &["QWEN_BIN"],
        bin_names: &["qwen"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://github.com/QwenLM/qwen-code",
        docs_url: "https://qwenlm.github.io/qwen-code-docs/en/index",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "kimi",
        name: "Kimi CLI",
        bin: "kimi",
        env_keys: &["KIMI_BIN"],
        bin_names: &["kimi"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://github.com/MoonshotAI/kimi-cli",
        docs_url: "https://www.kimi.com/code/docs/en/kimi-cli/guides/getting-started.html",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "deepseek",
        name: "DeepSeek",
        bin: "deepseek",
        env_keys: &["CODEWHALE_BIN", "DEEPSEEK_BIN"],
        bin_names: &["codewhale", "codew", "deepseek", "deepseek-tui"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://github.com/Hmbown/CodeWhale",
        docs_url: "https://github.com/Hmbown/CodeWhale/blob/main/README.md",
        requires_open_design_profile: false,
    },
    AgentDef {
        id: "deepseek-harness",
        name: "DeepSeek Harness",
        bin: "dsh",
        env_keys: &["DSH_BIN"],
        bin_names: &["dsh"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://www.deepseek.com/harness/en/",
        docs_url: "https://github.com/deepseek-ai/deepseek-harness",
        requires_open_design_profile: true,
    },
    AgentDef {
        id: "mimo",
        name: "MiMo Code",
        bin: "mimo",
        env_keys: &["MIMO_BIN"],
        bin_names: &["mimo"],
        version_timeout_ms: DEFAULT_VERSION_TIMEOUT_MS,
        install_url: "https://mimo.ai",
        docs_url: "https://mimo.ai/docs",
        requires_open_design_profile: false,
    },
];

/// 单个渠道的探测结果（序列化为 camelCase，前端 `AgentDetection` 对应）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDetection {
    pub id: String,
    pub name: String,
    /// 展示用命令名
    pub bin: String,
    pub available: bool,
    /// 解析到的可执行文件路径（找不到或配置无效时可能为 None）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// `--version` 首行；CLI 不支持或探测超时时为 None（仍算可用）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// 不可用原因：not-on-path / configured-bin-invalid / not-executable /
    /// shim-broken / runtime-profile-incompatible
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// `not-on-path` 时附带的搜索目录（最多 24 个）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub searched_dirs: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub docs_url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NotInvocableCause {
    NotExecutable,
    MissingTarget,
}

/// `--version` 探测结果：either 进程确实启动了（版本可能读不到），or 无法调用。
enum ProbeOutcome {
    Spawned { version: Option<String> },
    NotInvocable(NotInvocableCause),
}

enum Resolution {
    /// 环境变量指定的可用可执行文件
    Configured(PathBuf),
    /// PATH / 工具链目录中的候选文件（按优先级）
    PathCandidates(Vec<PathBuf>),
    /// 找不到任何同名文件
    NotFound,
    /// `*_BIN` 指定了但无效
    ConfiguredInvalid {
        env_key: &'static str,
        raw: String,
    },
}

/// 并行探测所有内置渠道；每个渠道完成时经 `channel` 推送，返回值按渠道定义顺序排列。
pub async fn detect_all(channel: Option<Channel<AgentDetection>>) -> Vec<AgentDetection> {
    let dirs = executables::search_dirs();
    let env: HashMap<String, String> = std::env::vars().collect();
    let mut set: JoinSet<AgentDetection> = JoinSet::new();
    for def in AGENT_DEFS {
        let dirs = dirs.clone();
        let env = env.clone();
        set.spawn(async move { detect_agent_with(def, &dirs, &env).await });
    }
    let mut results = Vec::with_capacity(AGENT_DEFS.len());
    while let Some(joined) = set.join_next().await {
        if let Ok(detection) = joined {
            if let Some(channel) = &channel {
                let _ = channel.send(detection.clone());
            }
            results.push(detection);
        }
    }
    results.sort_by_key(|d| order_of(&d.id));
    results
}

fn order_of(id: &str) -> usize {
    AGENT_DEFS
        .iter()
        .position(|def| def.id == id)
        .unwrap_or(usize::MAX)
}

async fn detect_agent_with(
    def: &'static AgentDef,
    dirs: &[PathBuf],
    env: &HashMap<String, String>,
) -> AgentDetection {
    let base = |available: bool| AgentDetection {
        id: def.id.to_string(),
        name: def.name.to_string(),
        bin: def.bin.to_string(),
        available,
        path: None,
        version: None,
        reason: None,
        message: None,
        detail: None,
        searched_dirs: None,
        install_url: Some(def.install_url.to_string()),
        docs_url: Some(def.docs_url.to_string()),
    };

    let (candidates, from_override) = match resolve_candidates(def, dirs, env) {
        Resolution::Configured(path) => (vec![path], true),
        Resolution::PathCandidates(paths) => (paths, false),
        Resolution::ConfiguredInvalid { env_key, raw } => {
            let mut detection = base(false);
            detection.reason = Some("configured-bin-invalid".to_string());
            detection.message = Some(format!(
                "{} 配置的可执行文件（{env_key}）不存在或不可执行。",
                def.name
            ));
            detection.detail = Some(raw);
            return detection;
        }
        Resolution::NotFound => {
            let mut detection = base(false);
            detection.reason = Some("not-on-path".to_string());
            detection.message = Some(format!("PATH 中未找到 {}（{}）。", def.name, def.bin));
            detection.searched_dirs = Some(
                dirs.iter()
                    .take(MAX_SEARCHED_DIRS)
                    .map(|dir| dir.to_string_lossy().into_owned())
                    .collect(),
            );
            return detection;
        }
    };

    // 环境变量显式指定的路径只尝试一次；PATH 候选中不可调用的坏 shim 会被跳过。
    let attempts: Vec<&PathBuf> = if from_override {
        candidates.iter().collect()
    } else {
        candidates.iter().take(MAX_EXECUTABLE_ATTEMPTS).collect()
    };
    let mut last_failure: Option<(PathBuf, NotInvocableCause)> = None;
    for candidate in attempts {
        match probe_version(candidate, def.version_timeout_ms, dirs).await {
            ProbeOutcome::Spawned { version } => {
                let path = candidate.to_string_lossy().into_owned();
                let version = version
                    .map(|raw| raw.trim().to_string())
                    .filter(|raw| !raw.is_empty());
                if def.requires_open_design_profile && !has_open_design_profile(env) {
                    let mut detection = base(false);
                    detection.path = Some(path);
                    detection.version = version;
                    detection.reason = Some("runtime-profile-incompatible".to_string());
                    detection.message = Some(format!(
                        "{} 已安装，但缺少 OpenDesign profile（{PROFILE_NAME}）或 profile 不兼容。",
                        def.name
                    ));
                    detection.detail =
                        Some(format!("请在 Harness 中安装 {PROFILE_NAME} profile 后重新扫描。"));
                    return detection;
                }
                let mut detection = base(true);
                detection.path = Some(path);
                detection.version = version;
                return detection;
            }
            ProbeOutcome::NotInvocable(cause) => {
                last_failure = Some((candidate.clone(), cause));
            }
        }
    }

    let mut detection = base(false);
    if let Some((path, cause)) = last_failure {
        let path_text = path.to_string_lossy().into_owned();
        detection.path = Some(path_text.clone());
        detection.detail = Some(path_text);
        match cause {
            NotInvocableCause::NotExecutable => {
                detection.reason = Some("not-executable".to_string());
                detection.message = Some(format!(
                    "已找到 {}，但文件不可执行；请恢复执行权限或指定其他可执行文件后重新扫描。",
                    def.name
                ));
            }
            NotInvocableCause::MissingTarget => {
                detection.reason = Some("shim-broken".to_string());
                detection.message = Some(format!(
                    "已找到 {}，但无法启动：它的包装脚本或 shim 指向了不存在的目标。",
                    def.name
                ));
            }
        }
    }
    detection
}

/// 读取环境变量：Windows 环境变量名大小写不敏感，精确匹配不到时做不区分大小写的回退。
fn env_value<'a>(env: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    if let Some(value) = env.get(key) {
        return Some(value);
    }
    env.iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, value)| value.as_str())
}

fn resolve_candidates(
    def: &AgentDef,
    dirs: &[PathBuf],
    env: &HashMap<String, String>,
) -> Resolution {
    for key in def.env_keys {
        let Some(raw) = env_value(env, key)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let expanded = expand_home(raw, env);
        let has_path_separator = expanded.to_string_lossy().contains(['/', '\\']);
        if expanded.is_absolute() || has_path_separator {
            if executables::is_executable_file(&expanded) {
                return Resolution::Configured(expanded);
            }
            return Resolution::ConfiguredInvalid {
                env_key: key,
                raw: raw.to_string(),
            };
        }
        if let Some(found) = executables::find_executable_in_dirs(raw, dirs) {
            return Resolution::Configured(found);
        }
        return Resolution::ConfiguredInvalid {
            env_key: key,
            raw: raw.to_string(),
        };
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    for name in def.bin_names {
        for dir in dirs {
            let candidate = dir.join(name);
            if candidate.is_file() && !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
    }
    if candidates.is_empty() {
        Resolution::NotFound
    } else {
        Resolution::PathCandidates(candidates)
    }
}

fn expand_home(raw: &str, env: &HashMap<String, String>) -> PathBuf {
    let home = env_value(env, "HOME")
        .or_else(|| env_value(env, "USERPROFILE"))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    if let Some(home) = home {
        if raw == "~" {
            return home;
        }
        if let Some(rest) = raw.strip_prefix("~/") {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

fn has_open_design_profile(env: &HashMap<String, String>) -> bool {
    let profile_dir = env_value(env, "DSH_HOME")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|raw| expand_home(raw, env).join("profiles").join(PROFILE_NAME))
        .or_else(|| {
            env_value(env, "HOME")
                .or_else(|| env_value(env, "USERPROFILE"))
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|home| {
                    PathBuf::from(home)
                        .join(".dsh")
                        .join("profiles")
                        .join(PROFILE_NAME)
                })
        });
    profile_dir
        .map(|dir| dir.join("package.json").is_file())
        .unwrap_or(false)
}

async fn probe_version(path: &Path, timeout_ms: u64, dirs: &[PathBuf]) -> ProbeOutcome {
    let mut cmd = Command::new(path);
    cmd.arg("--version");
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    // 超时后丢弃 future 时终止子进程，避免探测进程残留
    cmd.kill_on_drop(true);
    executables::apply_child_env_with_search(&mut cmd, &path.to_string_lossy(), dirs);

    match tokio::time::timeout(Duration::from_millis(timeout_ms), cmd.output()).await {
        // 超时说明进程能够启动，只是没有及时返回版本（对齐 OpenDesign 视为 spawned）
        Err(_) => ProbeOutcome::Spawned { version: None },
        Ok(Err(err)) => classify_spawn_error(&err),
        Ok(Ok(output)) => {
            if output.status.success() {
                return ProbeOutcome::Spawned {
                    version: parse_version(&output.stdout),
                };
            }
            if let Some(code) = output.status.code() {
                // 126：找到但不可执行；127：POSIX 命令未找到；9009：cmd.exe 命令未找到
                if code == 126 {
                    return ProbeOutcome::NotInvocable(NotInvocableCause::NotExecutable);
                }
                if code == 127 || code == 9009 {
                    return ProbeOutcome::NotInvocable(NotInvocableCause::MissingTarget);
                }
            }
            let stderr = String::from_utf8_lossy(&output.stderr);
            if launcher_target_missing(&stderr) {
                ProbeOutcome::NotInvocable(NotInvocableCause::MissingTarget)
            } else {
                // 进程确实启动了，只是 `--version` 不支持或以非零退出
                ProbeOutcome::Spawned { version: None }
            }
        }
    }
}

fn classify_spawn_error(err: &std::io::Error) -> ProbeOutcome {
    if err.kind() == std::io::ErrorKind::PermissionDenied {
        return ProbeOutcome::NotInvocable(NotInvocableCause::NotExecutable);
    }
    if err.kind() == std::io::ErrorKind::NotFound {
        return ProbeOutcome::NotInvocable(NotInvocableCause::MissingTarget);
    }
    #[cfg(unix)]
    {
        if let Some(code) = err.raw_os_error() {
            if code == libc::EACCES {
                return ProbeOutcome::NotInvocable(NotInvocableCause::NotExecutable);
            }
            if code == libc::ENOENT || code == libc::ENOTDIR {
                return ProbeOutcome::NotInvocable(NotInvocableCause::MissingTarget);
            }
        }
    }
    // 其它 spawn 级错误（例如 ETXTBSY）对齐 OpenDesign 的分类：视为 spawned 但读不到版本
    ProbeOutcome::Spawned { version: None }
}

/// 包装脚本（npm .cmd / shell shim）常见的「底层目标缺失」报错片段。
fn launcher_target_missing(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    [
        "module_not_found",
        "cannot find module",
        "is not recognized as an internal or external command",
        "is not recognized as the name of a cmdlet",
        "commandnotfoundexception",
        "the system cannot find the path specified",
        "the system cannot find the file specified",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
}

fn parse_version(stdout: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stdout);
    let line = text.trim().split('\n').next()?.trim();
    if line.is_empty() {
        return None;
    }
    // 限制展示长度，避免异常输出撑爆界面
    Some(line.chars().take(120).collect())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mainline-detect-test-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_script(path: &Path, body: &str, mode: u32) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, body).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }

    fn def(id: &str) -> &'static AgentDef {
        AGENT_DEFS.iter().find(|def| def.id == id).unwrap()
    }

    fn test_env(home: &Path) -> HashMap<String, String> {
        let mut env = HashMap::new();
        env.insert("HOME".to_string(), home.to_string_lossy().into_owned());
        env
    }

    #[test]
    fn detects_installed_agent_and_reads_version() {
        let dir = temp_dir("available");
        write_script(
            &dir.join("claude"),
            "#!/bin/sh\nprintf '2.1.0 (Claude Code)\\n'\n",
            0o755,
        );
        let env = test_env(&dir);
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(detect_agent_with(def("claude"), &[dir.clone()], &env));
        assert!(result.available);
        assert_eq!(result.path.as_deref(), Some(dir.join("claude").to_str().unwrap()));
        assert_eq!(result.version.as_deref(), Some("2.1.0 (Claude Code)"));
        assert!(result.reason.is_none());
        assert_eq!(result.install_url.as_deref(), Some("https://docs.anthropic.com/en/docs/claude-code/setup"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn missing_binary_reports_not_on_path_with_capped_search_dirs() {
        let dir = temp_dir("missing");
        let dirs: Vec<PathBuf> = (0..30).map(|i| dir.join(format!("d{i}"))).collect();
        for d in &dirs {
            fs::create_dir_all(d).unwrap();
        }
        let env = test_env(&dir);
        let result = detect_agent_with(def("codex"), &dirs, &env).await;
        assert!(!result.available);
        assert_eq!(result.reason.as_deref(), Some("not-on-path"));
        assert!(result.path.is_none());
        assert_eq!(result.searched_dirs.as_ref().map(|v| v.len()), Some(MAX_SEARCHED_DIRS));
        assert!(result.message.unwrap().contains("codex"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn non_executable_file_is_reported_as_not_executable() {
        let dir = temp_dir("not-exec");
        write_script(&dir.join("claude"), "#!/bin/sh\necho 1.0.0\n", 0o644);
        let env = test_env(&dir);
        let result = detect_agent_with(def("claude"), &[dir.clone()], &env).await;
        assert!(!result.available);
        assert_eq!(result.reason.as_deref(), Some("not-executable"));
        assert_eq!(result.path.as_deref(), Some(dir.join("claude").to_str().unwrap()));
        assert!(result.detail.is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broken_shim_is_skipped_in_favour_of_later_candidate() {
        let dir = temp_dir("shim-skip");
        let broken = dir.join("first");
        let working = dir.join("second");
        write_script(
            &broken.join("codex"),
            "#!/nonexistent/interpreter\n",
            0o755,
        );
        write_script(&working.join("codex"), "#!/bin/sh\necho 0.9.0\n", 0o755);
        let env = test_env(&dir);
        let result = detect_agent_with(def("codex"), &[broken.clone(), working.clone()], &env).await;
        assert!(result.available);
        assert_eq!(result.path.as_deref(), Some(working.join("codex").to_str().unwrap()));
        assert_eq!(result.version.as_deref(), Some("0.9.0"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broken_shim_only_reports_shim_broken() {
        let dir = temp_dir("shim-broken");
        write_script(
            &dir.join("codex"),
            "#!/usr/bin/env definitely-not-a-real-runtime\n",
            0o755,
        );
        let env = test_env(&dir);
        let result = detect_agent_with(def("codex"), &[dir.clone()], &env).await;
        assert!(!result.available);
        assert_eq!(result.reason.as_deref(), Some("shim-broken"));
        assert_eq!(result.path.as_deref(), Some(dir.join("codex").to_str().unwrap()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn wrapper_exit_127_is_treated_as_missing_target() {
        let dir = temp_dir("shim-127");
        write_script(
            &dir.join("qwen"),
            "#!/bin/sh\necho 'node: not found' >&2\nexit 127\n",
            0o755,
        );
        let env = test_env(&dir);
        let result = detect_agent_with(def("qwen"), &[dir.clone()], &env).await;
        assert!(!result.available);
        assert_eq!(result.reason.as_deref(), Some("shim-broken"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn configured_bin_invalid_is_reported() {
        let dir = temp_dir("configured-invalid");
        let mut env = test_env(&dir);
        env.insert(
            "CLAUDE_BIN".to_string(),
            "/definitely/missing/claude".to_string(),
        );
        let result = detect_agent_with(def("claude"), &[dir.clone()], &env).await;
        assert!(!result.available);
        assert_eq!(result.reason.as_deref(), Some("configured-bin-invalid"));
        assert_eq!(result.detail.as_deref(), Some("/definitely/missing/claude"));
        assert!(result.message.unwrap().contains("CLAUDE_BIN"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn configured_bin_overrides_path_candidates() {
        let dir = temp_dir("configured-valid");
        write_script(&dir.join("claude"), "#!/bin/sh\necho 1.0.0\n", 0o755);
        let custom = dir.join("custom-claude");
        write_script(&custom, "#!/bin/sh\necho 9.9.9\n", 0o755);
        let mut env = test_env(&dir);
        env.insert("CLAUDE_BIN".to_string(), custom.to_string_lossy().into_owned());
        let result = detect_agent_with(def("claude"), &[dir.clone()], &env).await;
        assert!(result.available);
        assert_eq!(result.path.as_deref(), Some(custom.to_str().unwrap()));
        assert_eq!(result.version.as_deref(), Some("9.9.9"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn version_probe_timeout_counts_as_available_without_version() {
        static SLOW: AgentDef = AgentDef {
            id: "slow-cli",
            name: "Slow CLI",
            bin: "slowcli",
            env_keys: &["SLOW_BIN"],
            bin_names: &["slowcli"],
            version_timeout_ms: 100,
            install_url: "",
            docs_url: "",
            requires_open_design_profile: false,
        };
        let dir = temp_dir("timeout");
        write_script(&dir.join("slowcli"), "#!/bin/sh\nexec /bin/sleep 2\n", 0o755);
        let env = test_env(&dir);
        let result = detect_agent_with(&SLOW, &[dir.clone()], &env).await;
        assert!(result.available);
        assert!(result.version.is_none());
        assert_eq!(result.path.as_deref(), Some(dir.join("slowcli").to_str().unwrap()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn non_zero_version_exit_still_counts_as_available() {
        let dir = temp_dir("nonzero");
        write_script(
            &dir.join("pi"),
            "#!/bin/sh\necho 'unknown option: --version' >&2\nexit 2\n",
            0o755,
        );
        let env = test_env(&dir);
        let result = detect_agent_with(def("pi"), &[dir.clone()], &env).await;
        assert!(result.available);
        assert!(result.version.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn deepseek_harness_requires_open_design_profile() {
        let dir = temp_dir("dsh-profile");
        write_script(&dir.join("dsh"), "#!/bin/sh\necho 0.1.2-rc.1\n", 0o755);
        let env = test_env(&dir);
        let missing = detect_agent_with(def("deepseek-harness"), &[dir.clone()], &env).await;
        assert!(!missing.available);
        assert_eq!(missing.reason.as_deref(), Some("runtime-profile-incompatible"));
        assert_eq!(missing.path.as_deref(), Some(dir.join("dsh").to_str().unwrap()));
        assert_eq!(missing.version.as_deref(), Some("0.1.2-rc.1"));

        let profile = dir.join(".dsh/profiles/open-design");
        fs::create_dir_all(&profile).unwrap();
        fs::write(profile.join("package.json"), "{}").unwrap();
        let ready = detect_agent_with(def("deepseek-harness"), &[dir.clone()], &env).await;
        assert!(ready.available);
        assert!(ready.reason.is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}

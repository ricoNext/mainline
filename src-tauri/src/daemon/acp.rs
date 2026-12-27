//! 通用 ACP（Agent Client Protocol）stdio JSON-RPC 2.0 适配器。
//!
//! OpenCode / Trae CLI / Kimi CLI / MiMo Code 都提供 `acp` 子命令：
//! - 实时流式：`session/update` 推送 `agent_message_chunk` / `agent_thought_chunk` /
//!   `tool_call` / `tool_call_update`；
//! - 会话续传：`session/resume`（不回放历史），会话 ID 由服务端在 `session/new` 返回；
//! - 配置项：通过 `session/set_config_option` 设置模型、推理强度（各渠道 configId 不同）；
//! - 权限审批：`session/request_permission` 自动选择允许项。
//!
//! 一轮的生命周期：
//! `initialize` → `session/new`（或 `session/resume`）→ `session/set_config_option`
//! （model / effort / mode，按需）→ `session/prompt` → 若干 `session/update` 通知 →
//! `session/prompt` 响应（`stopReason`）→ 关闭 stdin 让服务退出。
//!
//! 各渠道差异由 `AcpProfile` 描述：
//! - 可执行文件与环境变量（`OPENCODE_BIN` / `TRAE_CLI_BIN` / `KIMI_BIN` / `MIMO_BIN`）；
//! - 启动参数（`acp --cwd` / `acp serve --yolo` / `acp` 或 `--agent-file … acp`）；
//! - 系统提示词注入方式（OpenCode / MiMo 的 instructions 文件与各自的 `*_CONFIG_CONTENT`、
//!   Trae 的 `session/new|resume` `systemPrompt` append、Kimi 的 `--agent-file`）；
//! - 推理强度 configId（`effort` / `reasoning_effort` / `thinking`）与登录提示。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{ChildStdin, ChildStdout, Command};
use tokio_util::sync::CancellationToken;

use super::claude::{MAX_TOOL_OUTPUT_CHARS, diff_artifacts, kill_process_group, snapshot, truncate_chars};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 系统提示词注入方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemPromptMode {
    /// OpenCode / MiMo：写临时 instructions 文件并合并进 `config_env` 指向的配置环境变量。
    EnvInstructions,
    /// Trae CLI：`session/new` / `session/resume` 参数里的 `systemPrompt`（append）。
    SessionAppend,
    /// Kimi：写临时 agent 文件并通过 `--agent-file` 启动。
    AgentFile,
}

/// ACP 启动参数形态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcpArgs {
    /// `acp --cwd <cwd>`
    CwdFlag,
    /// `acp serve --yolo`
    TraeServe,
    /// `[--agent-file <path>] acp`
    KimiAcp,
}

/// 单个 ACP 渠道的差异配置。
#[derive(Debug, Clone, Copy)]
pub struct AcpProfile {
    pub name: &'static str,
    pub env_var: &'static str,
    pub bin_names: &'static [&'static str],
    /// 推理强度对应的 `session/set_config_option` configId。
    pub effort_config_id: &'static str,
    pub system_prompt_mode: SystemPromptMode,
    pub args: AcpArgs,
    /// 是否需要把模式切到 `build`（OpenCode 用；Trae/Kimi/MiMo 不强制）。
    pub force_build_mode: bool,
    pub auth_hint: Option<&'static str>,
    pub search_dirs_hint: &'static str,
    /// `SystemPromptMode::EnvInstructions` 要写入的配置环境变量（其它模式留空）。
    pub config_env: &'static str,
    /// 渠道额外环境变量（例如 MiMo 关闭 models.dev 刷新与项目级配置）。
    pub extra_env: &'static [(&'static str, &'static str)],
}

/// OpenCode CLI（`opencode acp`）。
pub const OPENCODE: AcpProfile = AcpProfile {
    name: "OpenCode",
    env_var: "OPENCODE_BIN",
    bin_names: &["opencode"],
    effort_config_id: "effort",
    system_prompt_mode: SystemPromptMode::EnvInstructions,
    args: AcpArgs::CwdFlag,
    force_build_mode: true,
    auth_hint: Some("请先在终端运行 `opencode auth login` 完成登录"),
    search_dirs_hint: "~/.local/bin、~/.opencode/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等",
    config_env: "OPENCODE_CONFIG_CONTENT",
    extra_env: &[],
};

/// Trae CLI（`traecli acp serve --yolo`）。
pub const TRAE_CLI: AcpProfile = AcpProfile {
    name: "Trae CLI",
    env_var: "TRAE_CLI_BIN",
    bin_names: &["traecli", "trae-cli", "traex"],
    effort_config_id: "reasoning_effort",
    system_prompt_mode: SystemPromptMode::SessionAppend,
    args: AcpArgs::TraeServe,
    force_build_mode: false,
    auth_hint: Some("请先在终端运行 `traecli login` 完成登录"),
    search_dirs_hint: "~/.local/bin、~/.trae/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等",
    config_env: "",
    extra_env: &[],
};

/// Kimi CLI（`kimi acp`，必要时附带 `--agent-file`）。
pub const KIMI: AcpProfile = AcpProfile {
    name: "Kimi CLI",
    env_var: "KIMI_BIN",
    bin_names: &["kimi"],
    effort_config_id: "thinking",
    system_prompt_mode: SystemPromptMode::AgentFile,
    args: AcpArgs::KimiAcp,
    force_build_mode: false,
    auth_hint: Some("请先在终端运行 `kimi login`（或 `kimi acp --login`）完成登录"),
    search_dirs_hint: "~/.kimi-code/bin、~/.local/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等",
    config_env: "",
    extra_env: &[],
};

/// MiMo Code（`mimo acp --cwd <cwd>`，OpenCode fork）。
pub const MIMO: AcpProfile = AcpProfile {
    name: "MiMo Code",
    env_var: "MIMO_BIN",
    bin_names: &["mimo"],
    effort_config_id: "effort",
    system_prompt_mode: SystemPromptMode::EnvInstructions,
    args: AcpArgs::CwdFlag,
    force_build_mode: false,
    auth_hint: Some("请先在终端运行 `mimo auth login`（或 `mimo providers`）完成登录"),
    search_dirs_hint: "~/.mimocode/bin、~/.local/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等",
    config_env: "MIMOCODE_CONFIG_CONTENT",
    // 避免启动时联网刷新 models.dev 卡顿，也避免项目级配置干扰
    extra_env: &[
        ("MIMOCODE_DISABLE_MODELS_FETCH", "true"),
        ("MIMOCODE_DISABLE_PROJECT_CONFIG", "true"),
    ],
};

impl AcpProfile {
    /// 解析当前渠道的可执行文件。
    pub fn bin(&self) -> String {
        executables::resolve_agent_bin(self.env_var, self.bin_names)
    }
}

/// 从通用 extra_args 中解析出 ACP 需要的模型与推理强度。
#[derive(Debug, Default, PartialEq)]
struct SessionConfig {
    model: Option<String>,
    effort: Option<String>,
}

/// 把 `catalog::cli_args` / `linked_dirs` 生成的参数翻译成 ACP 配置项。
/// `--model <id>` → model；`--variant` / `--effort` / `--thinking` → effort；
/// `--add-dir <dir>` 忽略（提示词里已经带上关联目录说明）。
fn parse_extra_args(extra_args: &[String]) -> SessionConfig {
    let mut config = SessionConfig::default();
    let mut index = 0;
    while index < extra_args.len() {
        match extra_args[index].as_str() {
            "--model" | "-m" => {
                if let Some(value) = extra_args.get(index + 1) {
                    config.model = Some(value.clone());
                    index += 2;
                    continue;
                }
            }
            "--variant" | "--effort" | "--thinking" => {
                if let Some(value) = extra_args.get(index + 1) {
                    config.effort = Some(value.clone());
                    index += 2;
                    continue;
                }
            }
            "--add-dir" => {
                index += 2;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    config
}

/// 临时文件：进程结束（包括取消/报错）时由 Drop 清理。
struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// 本次运行准备注入的系统提示词。
enum PromptSetup {
    None,
    Instructions(TempFile),
    AgentFile(TempFile),
    Inline(String),
}

impl PromptSetup {
    fn instructions_path(&self) -> Option<&Path> {
        match self {
            PromptSetup::Instructions(file) => Some(&file.0),
            _ => None,
        }
    }

    fn agent_file_path(&self) -> Option<&Path> {
        match self {
            PromptSetup::AgentFile(file) => Some(&file.0),
            _ => None,
        }
    }

    fn inline(&self) -> Option<&str> {
        match self {
            PromptSetup::Inline(text) => Some(text.as_str()),
            _ => None,
        }
    }
}

/// 按渠道方式准备系统提示词（空提示词不注入）。
fn prepare_system_prompt(profile: &AcpProfile, system_prompt: &str) -> Result<PromptSetup, String> {
    if system_prompt.trim().is_empty() {
        return Ok(PromptSetup::None);
    }
    match profile.system_prompt_mode {
        SystemPromptMode::EnvInstructions => {
            let path = std::env::temp_dir().join(format!(
                "mainline-acp-instructions-{}.md",
                uuid::Uuid::new_v4()
            ));
            std::fs::write(&path, system_prompt)
                .map_err(|err| format!("写入 {} 系统提示词文件失败：{err}", profile.name))?;
            Ok(PromptSetup::Instructions(TempFile(path)))
        }
        SystemPromptMode::AgentFile => {
            let path = std::env::temp_dir().join(format!(
                "mainline-kimi-agent-{}.md",
                uuid::Uuid::new_v4()
            ));
            let body = format!(
                "---\ndescription: mainline workspace instructions\n---\n${{base_prompt}}\n\n{system_prompt}\n"
            );
            std::fs::write(&path, body)
                .map_err(|err| format!("写入 {} 系统提示词文件失败：{err}", profile.name))?;
            Ok(PromptSetup::AgentFile(TempFile(path)))
        }
        SystemPromptMode::SessionAppend => Ok(PromptSetup::Inline(system_prompt.to_string())),
    }
}

/// 把临时 instructions 文件合并进子进程的配置环境变量（OpenCode 的
/// `OPENCODE_CONFIG_CONTENT`、MiMo 的 `MIMOCODE_CONFIG_CONTENT`）：
/// 保留用户已有的环境配置与 instructions 条目，只追加本次的系统提示词文件。
fn apply_instructions_env(cmd: &mut Command, profile: &AcpProfile, path: Option<&Path>) {
    let Some(path) = path else { return };
    if profile.config_env.is_empty() {
        return;
    }
    let mut root: Value = std::env::var(profile.config_env)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    let Some(obj) = root.as_object_mut() else { return };
    let path = Value::String(path.to_string_lossy().into_owned());
    match obj.get_mut("instructions") {
        Some(Value::Array(items)) => items.push(path),
        _ => {
            obj.insert("instructions".to_string(), Value::Array(vec![path]));
        }
    }
    cmd.env(profile.config_env, root.to_string());
}

/// 应用渠道要求的额外环境变量（如 MiMo 关闭 models.dev 刷新）。
fn apply_profile_env(cmd: &mut Command, profile: &AcpProfile) {
    for (key, value) in profile.extra_env {
        cmd.env(key, value);
    }
}

/// 组装 ACP 进程参数。
fn build_args(profile: &AcpProfile, cwd: &Path, agent_file: Option<&Path>) -> Vec<String> {
    match profile.args {
        AcpArgs::CwdFlag => vec![
            "acp".to_string(),
            "--cwd".to_string(),
            cwd.display().to_string(),
        ],
        AcpArgs::TraeServe => vec![
            "acp".to_string(),
            "serve".to_string(),
            "--yolo".to_string(),
        ],
        AcpArgs::KimiAcp => {
            let mut args = Vec::new();
            if let Some(file) = agent_file {
                args.push("--agent-file".to_string());
                args.push(file.display().to_string());
            }
            args.push("acp".to_string());
            args
        }
    }
}

/// ACP 模型探测结果：模型 `(id, label)` 列表与可用的推理强度 ID 列表。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct AcpModelProbe {
    pub models: Vec<(String, String)>,
    pub efforts: Vec<String>,
}

fn probe_args(profile: &AcpProfile, cwd: &Path) -> Vec<String> {
    match profile.args {
        AcpArgs::CwdFlag => vec![
            "acp".to_string(),
            "--cwd".to_string(),
            cwd.display().to_string(),
        ],
        AcpArgs::TraeServe => vec!["acp".to_string(), "serve".to_string()],
        AcpArgs::KimiAcp => vec!["acp".to_string()],
    }
}

async fn write_json_line(stdin: &mut tokio::process::ChildStdin, value: &Value) -> bool {
    let Ok(mut line) = serde_json::to_string(value) else {
        return false;
    };
    line.push('\n');
    stdin.write_all(line.as_bytes()).await.is_ok()
        && stdin.flush().await.is_ok()
}

fn model_option_values(option: &Value) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let Some(items) = option.get("options").and_then(Value::as_array) else {
        return out;
    };
    for item in items {
        let (id, name) = match item {
            Value::String(text) => (text.trim().to_string(), String::new()),
            Value::Object(obj) => {
                let id = obj
                    .get("value")
                    .and_then(Value::as_str)
                    .or_else(|| obj.get("id").and_then(Value::as_str))
                    .map(str::trim)
                    .unwrap_or("")
                    .to_string();
                let name = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .or_else(|| obj.get("label").and_then(Value::as_str))
                    .map(str::trim)
                    .unwrap_or("")
                    .to_string();
                (id, name)
            }
            _ => continue,
        };
        if id.is_empty() || out.iter().any(|(existing, _)| *existing == id) {
            continue;
        }
        let label = if name.is_empty() || name == id {
            id.clone()
        } else {
            format!("{name} ({id})")
        };
        out.push((id, label));
    }
    out
}

fn find_effort_config_option<'a>(options: &'a [Value], profile: &AcpProfile) -> Option<&'a Value> {
    options.iter().find(|option| {
        if let Some(ty) = option.get("type").and_then(Value::as_str) {
            if !ty.is_empty() && ty != "select" {
                return false;
            }
        }
        let id = option.get("id").and_then(Value::as_str).unwrap_or("").trim();
        let category = option
            .get("category")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        id == profile.effort_config_id
            || category == "thought_level"
            || category == "reasoning_effort"
    })
}

fn find_model_config_option<'a>(options: &'a [Value]) -> Option<&'a Value> {
    options.iter().find(|option| {
        if let Some(ty) = option.get("type").and_then(Value::as_str) {
            if !ty.is_empty() && ty != "select" {
                return false;
            }
        }
        let id = option.get("id").and_then(Value::as_str).unwrap_or("").trim();
        let category = option
            .get("category")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        id == "model" || category == "model"
    })
}

fn parse_probe_result(result: &Value, profile: &AcpProfile) -> Option<AcpModelProbe> {
    let options = result
        .get("configOptions")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut models: Vec<(String, String)> = Vec::new();
    if let Some(model_option) = find_model_config_option(options) {
        models = model_option_values(model_option);
    }
    if models.is_empty() {
        if let Some(available) = result
            .pointer("/models/availableModels")
            .and_then(Value::as_array)
        {
            for item in available {
                let id = item
                    .get("modelId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if id.is_empty() || models.iter().any(|(existing, _)| existing == id) {
                    continue;
                }
                let name = item.get("name").and_then(Value::as_str).map(str::trim).unwrap_or("");
                let label = if name.is_empty() || name == id {
                    id.to_string()
                } else {
                    format!("{name} ({id})")
                };
                models.push((id.to_string(), label));
            }
        }
    }
    if models.is_empty() {
        return None;
    }
    let efforts = find_effort_config_option(options, profile)
        .map(|option| model_option_values(option).into_iter().map(|(id, _)| id).collect())
        .unwrap_or_default();
    Some(AcpModelProbe { models, efforts })
}

/// 通过 ACP 握手探测模型：启动 CLI → `initialize` → `session/new`，读取
/// `configOptions` 里的 model / effort 选项，然后终止探测进程。
pub async fn probe_models(profile: &AcpProfile) -> Option<AcpModelProbe> {
    let cwd = std::env::current_dir().ok()?;
    let bin = profile.bin();
    let args = probe_args(profile, &cwd);
    tokio::time::timeout(Duration::from_secs(15), async move {
        let mut cmd = Command::new(&bin);
        executables::apply_child_env(&mut cmd, &bin);
        apply_profile_env(&mut cmd, profile);
        cmd.args(args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = cmd.spawn().ok()?;
        let pid = child.id();
        let mut stdin = child.stdin.take()?;
        let stdout = child.stdout.take()?;
        let mut lines = BufReader::new(stdout).lines();

        let initialize = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false,
                },
            },
        });
        if !write_json_line(&mut stdin, &initialize).await {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
            return None;
        }
        let mut step = 0u8;
        let mut outcome: Option<Value> = None;
        loop {
            let line = match lines.next_line().await {
                Ok(Some(line)) => line,
                _ => break,
            };
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Ok(frame) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if frame.get("error").is_some() {
                break;
            }
            let id = frame.get("id").and_then(Value::as_u64);
            let result = frame.get("result").cloned();
            if step == 0 && id == Some(1) && result.is_some() {
                let session_new = json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "session/new",
                    "params": { "cwd": cwd.display().to_string(), "mcpServers": [] },
                });
                if !write_json_line(&mut stdin, &session_new).await {
                    break;
                }
                step = 1;
            } else if step == 1 && id == Some(2) {
                outcome = result;
                break;
            }
        }
        drop(stdin);
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        let result = outcome?;
        parse_probe_result(&result, profile)
    })
    .await
    .ok()
    .flatten()
}

/// 流式跑一轮 ACP 对话：事件实时回调，结束时返回完整文本与产物路径；
/// `cancel` 被取消时发送 `session/cancel` 并终止整个进程组，返回已生成的部分内容（`cancelled = true`）。
#[allow(clippy::too_many_arguments)]
pub async fn run_stream<F>(
    profile: &AcpProfile,
    message: &str,
    cwd: &Path,
    session: &SessionPlan,
    extra_args: &[String],
    system_prompt: &str,
    emit: &F,
    cancel: &CancellationToken,
) -> Result<RunResult, String>
where
    F: Fn(AgentEvent) + Send + Sync,
{
    let bin = profile.bin();
    run_stream_with_bin(
        profile,
        &bin,
        message,
        cwd,
        session,
        extra_args,
        system_prompt,
        emit,
        cancel,
    )
    .await
}

/// 与 `run_stream` 相同，但显式指定可执行文件（测试用假 CLI）。
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_stream_with_bin<F>(
    profile: &AcpProfile,
    bin: &str,
    message: &str,
    cwd: &Path,
    session: &SessionPlan,
    extra_args: &[String],
    system_prompt: &str,
    emit: &F,
    cancel: &CancellationToken,
) -> Result<RunResult, String>
where
    F: Fn(AgentEvent) + Send + Sync,
{
    let before = snapshot(cwd);
    let setup = prepare_system_prompt(profile, system_prompt)?;

    let mut cmd = Command::new(bin);
    // 与 claude/codebuddy/codex 共用同一套子进程 PATH 修复（GUI 启动时 PATH 缺失）
    executables::apply_child_env(&mut cmd, bin);
    super::browser_sessions::apply_env(&mut cmd, cwd);
    apply_instructions_env(&mut cmd, profile, setup.instructions_path());
    apply_profile_env(&mut cmd, profile);
    cmd.args(build_args(profile, cwd, setup.agent_file_path()))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（{}）。请确认已安装并登录 {}，或设置环境变量 {} 指向可执行文件绝对路径",
            profile.search_dirs_hint, profile.name, profile.env_var
        )
    })?;
    let pid = child.id();

    emit(AgentEvent::Status {
        label: "running".to_string(),
    });

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法获取 CLI 的 stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法获取 CLI 的 stdout".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "无法获取 CLI 的 stderr".to_string())?;

    // stderr 后台读掉（既防止管道写满死锁，也留下最后几行用于报错）
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut tail: Vec<String> = Vec::new();
        while let Ok(Some(line)) = lines.next_line().await {
            crate::runtime_logs::warn("agent", line.clone());
            tail.push(line);
            if tail.len() > 20 {
                tail.remove(0);
            }
        }
        tail
    });

    let config = parse_extra_args(extra_args);
    let mut protocol = Protocol {
        profile,
        stdin,
        lines: BufReader::new(stdout).lines(),
        next_id: 1,
        state: ProtocolState {
            session_id: None,
            text: String::new(),
            last_text_message: None,
            last_thought_message: None,
            saw_thought: false,
            tools: HashMap::new(),
            stop_reason: None,
            started_at: Instant::now(),
        },
        emit,
    };

    let outcome = run_protocol(
        &mut protocol,
        profile,
        cwd,
        session,
        &config,
        message,
        setup.inline(),
        cancel,
    )
    .await;
    // 协议结束后关闭 stdin，让 ACP 服务端自然退出；临时提示词文件待进程结束后再清理
    let Protocol { stdin, state, .. } = protocol;
    drop(stdin);

    match outcome {
        Err(err) => {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
            let stderr_tail = stderr_task.await.unwrap_or_default();
            let tail_suffix = if stderr_tail.is_empty() {
                String::new()
            } else {
                format!("：{}", stderr_tail.join("\n"))
            };
            drop(setup);
            Err(format!("{err}{tail_suffix}"))
        }
        Ok(Outcome::Cancelled) => {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
            drop(stderr_task);
            drop(setup);
            let after = snapshot(cwd);
            Ok(RunResult {
                content: state.text,
                artifact_paths: diff_artifacts(&before, &after),
                code: None,
                session_id: state.session_id,
                cancelled: true,
            })
        }
        Ok(Outcome::Completed) => {
            // 正常结束后等待进程退出（关闭 stdin 后 ACP 会快速退出）
            let status = match tokio::time::timeout(Duration::from_secs(5), child.wait()).await {
                Ok(Ok(status)) => status,
                Ok(Err(err)) => return Err(format!("等待 CLI 退出失败：{err}")),
                Err(_) => {
                    kill_process_group(pid);
                    let _ = child.start_kill();
                    match child.wait().await {
                        Ok(status) => status,
                        Err(err) => return Err(format!("等待 CLI 退出失败：{err}")),
                    }
                }
            };
            let stderr_tail = stderr_task.await.unwrap_or_default();
            let tail_suffix = if stderr_tail.is_empty() {
                String::new()
            } else {
                format!("：{}", stderr_tail.join("\n"))
            };
            drop(setup);
            let cancelled = state.stop_reason.as_deref() == Some("cancelled");
            if !cancelled && !status.success() {
                let code = status
                    .code()
                    .map(|code| code.to_string())
                    .unwrap_or_else(|| "unknown".to_string());
                return Err(format!("CLI 执行失败（退出码 {code}）{tail_suffix}"));
            }
            let after = snapshot(cwd);
            if !cancelled && state.text.trim().is_empty() {
                return Err(format!("CLI 没有返回文本内容{tail_suffix}"));
            }
            Ok(RunResult {
                content: state.text,
                artifact_paths: diff_artifacts(&before, &after),
                code: status.code(),
                session_id: state.session_id,
                cancelled,
            })
        }
    }
}

/// 协议层结束状态。
enum Outcome {
    Completed,
    Cancelled,
}

/// 单次请求的结果：响应内容或用户取消。
enum RequestResult {
    Response(Value),
    Cancelled,
}

#[derive(Default)]
struct ToolState {
    raw_name: String,
    display_name: String,
    input: Value,
    emitted: bool,
    result_emitted: bool,
}

struct ProtocolState {
    session_id: Option<String>,
    text: String,
    last_text_message: Option<String>,
    last_thought_message: Option<String>,
    saw_thought: bool,
    tools: HashMap<String, ToolState>,
    stop_reason: Option<String>,
    started_at: Instant,
}

struct Protocol<'a, F> {
    profile: &'a AcpProfile,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next_id: u64,
    state: ProtocolState,
    emit: &'a F,
}

impl<F> Protocol<'_, F>
where
    F: Fn(AgentEvent) + Send + Sync,
{
    async fn write_message(&mut self, message: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(message)
            .map_err(|err| format!("序列化 ACP 消息失败：{err}"))?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|err| format!("写入 ACP stdin 失败：{err}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|err| format!("刷新 ACP stdin 失败：{err}"))?;
        Ok(())
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.write_message(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
        .await
    }

    /// 发一个 JSON-RPC 请求并等待响应；期间收到的通知 / 权限请求一并处理。
    async fn request(
        &mut self,
        method: &str,
        params: Value,
        cancel: &CancellationToken,
    ) -> Result<RequestResult, String> {
        let id = self.next_id;
        self.next_id += 1;
        self.write_message(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))
        .await?;

        loop {
            let next_line = tokio::select! {
                biased;
                _ = cancel.cancelled() => None,
                line = self.lines.next_line() => Some(line),
            };
            let Some(next_line) = next_line else {
                self.cancel_active_request(method).await;
                return Ok(RequestResult::Cancelled);
            };
            let line = next_line.map_err(|err| format!("读取 ACP 输出失败：{err}"))?;
            let Some(line) = line else {
                return Err(format!(
                    "{} ACP 提前退出（未收到 {method} 响应）",
                    self.profile.name
                ));
            };
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Ok(frame) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if frame.get("method").is_none() {
                if frame.get("id").and_then(Value::as_u64) == Some(id) {
                    if let Some(error) = jsonrpc_error(&frame, self.profile) {
                        return Err(error);
                    }
                    return Ok(RequestResult::Response(
                        frame.get("result").cloned().unwrap_or(Value::Null),
                    ));
                }
                continue;
            }
            self.handle_incoming(&frame).await?;
        }
    }

    /// 处理服务端主动发来的通知 / 请求（会话更新、权限请求、未实现的客户端方法）。
    async fn handle_incoming(&mut self, frame: &Value) -> Result<(), String> {
        let Some(method) = frame.get("method").and_then(Value::as_str) else {
            return Ok(());
        };
        let params = frame.get("params").cloned().unwrap_or(Value::Null);
        match method {
            "session/update" => {
                self.handle_update(&params);
                Ok(())
            }
            "session/request_permission" => {
                let request_id = frame.get("id").cloned().unwrap_or(Value::Null);
                let result = match permission_option(&params) {
                    Some(option_id) => json!({
                        "outcome": { "outcome": "selected", "optionId": option_id }
                    }),
                    None => json!({ "outcome": { "outcome": "cancelled" } }),
                };
                self.write_message(&json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": result,
                }))
                .await
            }
            other => {
                // 未实现的客户端方法（fs/terminal 等）明确返回错误，避免 agent 一直等待
                if let Some(request_id) = frame.get("id").cloned() {
                    let _ = self
                        .write_message(&json!({
                            "jsonrpc": "2.0",
                            "id": request_id,
                            "error": { "code": -32601, "message": format!("method not supported: {other}") },
                        }))
                        .await;
                }
                Ok(())
            }
        }
    }

    /// 用户停止时：先发 `session/cancel` 让服务端结束当前轮，短暂等待后由调用方终止进程组。
    async fn cancel_active_request(&mut self, method: &str) {
        if method != "session/prompt" {
            return;
        }
        let Some(session_id) = self.state.session_id.clone() else {
            return;
        };
        let _ = self
            .notify("session/cancel", json!({ "sessionId": session_id }))
            .await;
        let deadline = tokio::time::Instant::now() + Duration::from_millis(1_500);
        loop {
            let next_line = tokio::select! {
                _ = tokio::time::sleep_until(deadline) => None,
                line = self.lines.next_line() => Some(line),
            };
            let Some(next_line) = next_line else { break };
            let Ok(Some(line)) = next_line else { break };
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Ok(frame) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if frame.get("method").is_none() {
                // 收到 session/prompt 的响应（或任意响应）即可收尾
                if frame.get("id").is_some() {
                    break;
                }
                continue;
            }
            let _ = self.handle_incoming(&frame).await;
        }
    }

    fn handle_update(&mut self, params: &Value) {
        let Some(update) = params.get("update") else {
            return;
        };
        match update.get("sessionUpdate").and_then(Value::as_str) {
            Some("agent_message_chunk") => self.handle_text_chunk(update),
            Some("agent_thought_chunk") => self.handle_thought_chunk(update),
            Some("tool_call") => self.handle_tool_call(update),
            Some("tool_call_update") => self.handle_tool_call_update(update),
            // available_commands_update / usage_update / config_option_update / current_mode_update 等忽略
            _ => {}
        }
    }

    fn handle_text_chunk(&mut self, update: &Value) {
        let Some(chunk) = text_content(update.get("content")) else {
            return;
        };
        if chunk.is_empty() {
            return;
        }
        let message_id = update.get("messageId").and_then(Value::as_str).unwrap_or("");
        let is_new_message = match (&self.state.last_text_message, message_id.is_empty()) {
            (Some(previous), false) => previous != message_id,
            _ => false,
        };
        let mut delta = chunk.to_string();
        if is_new_message
            && !self.state.text.is_empty()
            && !self.state.text.ends_with('\n')
            && !chunk.starts_with('\n')
        {
            delta.insert(0, '\n');
        }
        if !message_id.is_empty() {
            self.state.last_text_message = Some(message_id.to_string());
        }
        self.state.text.push_str(&delta);
        (self.emit)(AgentEvent::TextDelta { delta });
    }

    fn handle_thought_chunk(&mut self, update: &Value) {
        let Some(chunk) = text_content(update.get("content")) else {
            return;
        };
        if chunk.is_empty() {
            return;
        }
        let message_id = update.get("messageId").and_then(Value::as_str).unwrap_or("");
        let is_new_message = match (&self.state.last_thought_message, message_id.is_empty()) {
            (Some(previous), false) => previous != message_id,
            _ => false,
        };
        let mut delta = chunk.to_string();
        if is_new_message && self.state.saw_thought && !chunk.starts_with('\n') {
            delta.insert_str(0, "\n\n");
        }
        if !message_id.is_empty() {
            self.state.last_thought_message = Some(message_id.to_string());
        }
        self.state.saw_thought = true;
        (self.emit)(AgentEvent::ThinkingDelta { delta });
    }

    fn handle_tool_call(&mut self, update: &Value) {
        let Some(id) = tool_call_id(update) else {
            return;
        };
        let title = update.get("title").and_then(Value::as_str).unwrap_or("");
        let kind = update.get("kind").and_then(Value::as_str).unwrap_or("");
        let raw_name = raw_tool_name(title, kind);
        let input = usable_input(update.get("rawInput")).unwrap_or(Value::Null);
        self.state.tools.insert(
            id.to_string(),
            ToolState {
                display_name: tool_display_name(&raw_name, kind),
                raw_name,
                input,
                emitted: false,
                result_emitted: false,
            },
        );
    }

    fn handle_tool_call_update(&mut self, update: &Value) {
        let Some(id) = tool_call_id(update) else {
            return;
        };
        let status = update.get("status").and_then(Value::as_str).unwrap_or("");
        let mut events: Vec<AgentEvent> = Vec::new();
        {
            let state = &mut self.state;
            let title = update.get("title").and_then(Value::as_str).unwrap_or("");
            let kind = update.get("kind").and_then(Value::as_str).unwrap_or("");
            let entry = state.tools.entry(id.to_string()).or_insert_with(|| {
                let raw_name = raw_tool_name(title, kind);
                ToolState {
                    display_name: tool_display_name(&raw_name, kind),
                    raw_name,
                    input: Value::Null,
                    emitted: false,
                    result_emitted: false,
                }
            });
            if let Some(input) = usable_input(update.get("rawInput")) {
                entry.input = input;
            }
            let active = matches!(status, "in_progress" | "pending");
            let terminal = matches!(
                status,
                "completed" | "failed" | "canceled" | "cancelled" | "error"
            );
            let has_input = !entry.input.is_null();
            if !entry.emitted && (active || terminal || has_input) {
                entry.emitted = true;
                let normalized = normalize_tool_input(&entry.raw_name, entry.input.clone());
                entry.input = normalized.clone();
                events.push(AgentEvent::ToolUse {
                    id: id.to_string(),
                    name: entry.display_name.clone(),
                    input: normalized,
                });
            }
            if terminal && !entry.result_emitted {
                entry.result_emitted = true;
                let is_error = matches!(status, "failed" | "canceled" | "cancelled" | "error");
                events.push(AgentEvent::ToolResult {
                    tool_use_id: id.to_string(),
                    is_error,
                    content: tool_result_text(update),
                });
            }
        }
        for event in events {
            (self.emit)(event);
        }
    }
}

/// 驱动一次完整的 ACP 轮次：握手、打开/续传会话、应用配置、发送提示词并等待结果。
#[allow(clippy::too_many_arguments)]
async fn run_protocol<F>(
    protocol: &mut Protocol<'_, F>,
    profile: &AcpProfile,
    cwd: &Path,
    session: &SessionPlan,
    config: &SessionConfig,
    message: &str,
    inline_system_prompt: Option<&str>,
    cancel: &CancellationToken,
) -> Result<Outcome, String>
where
    F: Fn(AgentEvent) + Send + Sync,
{
    let initialize = protocol
        .request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false,
                },
            }),
            cancel,
        )
        .await?;
    if matches!(initialize, RequestResult::Cancelled) {
        return Ok(Outcome::Cancelled);
    }

    let cwd_text = cwd.display().to_string();
    let mut session_system_prompt = None;
    if profile.system_prompt_mode == SystemPromptMode::SessionAppend {
        if let Some(prompt) = inline_system_prompt.filter(|prompt| !prompt.trim().is_empty()) {
            session_system_prompt = Some(json!({
                "mode": "append",
                "content": [{ "type": "text", "text": prompt }],
            }));
        }
    }
    let (method, params, planned_session_id) = match session {
        SessionPlan::New(_) => {
            let mut params = json!({ "cwd": cwd_text, "mcpServers": [] });
            if let Some(system_prompt) = session_system_prompt.clone() {
                params["systemPrompt"] = system_prompt;
            }
            ("session/new", params, None)
        }
        SessionPlan::Resume(id) => {
            let mut params = json!({
                "sessionId": id,
                "cwd": cwd_text,
                "mcpServers": [],
            });
            if let Some(system_prompt) = session_system_prompt.clone() {
                params["systemPrompt"] = system_prompt;
            }
            ("session/resume", params, Some(id.clone()))
        }
    };
    let opened = match protocol.request(method, params, cancel).await? {
        RequestResult::Cancelled => return Ok(Outcome::Cancelled),
        RequestResult::Response(result) => result,
    };
    let session_id = opened
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .or(planned_session_id)
        .ok_or_else(|| format!("{} ACP 没有返回会话 ID", profile.name))?;
    protocol.state.session_id = Some(session_id.clone());

    // 配置项顺序：模型 → 推理强度 → 模式（OpenCode 需要切到 build 才能执行工具）。
    let config_options = opened
        .get("configOptions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut steps: Vec<(&'static str, String)> = Vec::new();
    if let Some(model) = &config.model {
        steps.push(("model", model.clone()));
    }
    if let Some(effort) = &config.effort {
        steps.push((profile.effort_config_id, effort.clone()));
    }
    if profile.force_build_mode && needs_build_mode(&config_options) {
        steps.push(("mode", "build".to_string()));
    }
    for (config_id, value) in steps {
        let response = protocol
            .request(
                "session/set_config_option",
                json!({ "sessionId": session_id, "configId": config_id, "value": value }),
                cancel,
            )
            .await;
        match response {
            Ok(RequestResult::Cancelled) => return Ok(Outcome::Cancelled),
            Ok(RequestResult::Response(_)) => {}
            Err(err) => return Err(format_args_error(profile, config_id, &err)),
        }
    }

    let prompt = protocol
        .request(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": message }],
            }),
            cancel,
        )
        .await;
    let result = match prompt {
        Ok(RequestResult::Cancelled) => return Ok(Outcome::Cancelled),
        Ok(RequestResult::Response(result)) => result,
        Err(err) => return Err(err),
    };

    let stop_reason = result
        .get("stopReason")
        .and_then(Value::as_str)
        .unwrap_or("end_turn")
        .to_string();
    protocol.state.stop_reason = Some(stop_reason.clone());
    let is_error = !matches!(stop_reason.as_str(), "end_turn" | "cancelled");
    (protocol.emit)(AgentEvent::Result {
        subtype: stop_reason,
        is_error,
        duration_ms: Some(protocol.state.started_at.elapsed().as_millis() as u64),
    });

    Ok(Outcome::Completed)
}

/// 把 `set_config_option` 的错误包上对应渠道与配置项名称。
fn format_args_error(profile: &AcpProfile, config_id: &str, err: &str) -> String {
    let label = if config_id == "model" {
        "模型"
    } else if config_id == profile.effort_config_id {
        "推理强度"
    } else if config_id == "mode" {
        "模式"
    } else {
        config_id
    };
    format!("设置 {} {}失败：{err}", profile.name, label)
}

/// `configOptions` 里存在 mode 选项且当前不是 build 时，需要切到 build。
fn needs_build_mode(options: &[Value]) -> bool {
    let Some(mode) = options
        .iter()
        .find(|option| option.get("id").and_then(Value::as_str) == Some("mode"))
    else {
        return false;
    };
    if mode.get("currentValue").and_then(Value::as_str) == Some("build") {
        return false;
    }
    mode.get("options")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .any(|item| item.get("value").and_then(Value::as_str) == Some("build"))
        })
        .unwrap_or(false)
}

fn jsonrpc_error(frame: &Value, profile: &AcpProfile) -> Option<String> {
    let error = frame.get("error")?;
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("unknown error");
    let mut text = message.to_string();
    if let Some(data) = error.get("data") {
        let detail = match data {
            Value::String(detail) => Some(detail.clone()),
            Value::Object(obj) => obj
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| obj.get("code").and_then(Value::as_str).map(str::to_string)),
            _ => None,
        };
        if let Some(detail) = detail.filter(|detail| !detail.trim().is_empty() && *detail != text) {
            text.push_str(&format!("（{detail}）"));
        }
    }
    let lower = text.to_lowercase();
    if lower.contains("authentication required")
        || lower.contains("not logged in")
        || lower.contains("unauthorized")
    {
        if let Some(hint) = profile.auth_hint {
            text.push_str(&format!("。{hint}"));
        }
    }
    Some(text)
}

fn text_content(content: Option<&Value>) -> Option<&str> {
    let content = content?;
    if content.get("type").and_then(Value::as_str) != Some("text") {
        return None;
    }
    content.get("text").and_then(Value::as_str)
}

fn tool_call_id(update: &Value) -> Option<&str> {
    update
        .get("toolCallId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

/// 优先从权限请求的 options 里选 allow_once（其次 allow_always）。
fn permission_option(params: &Value) -> Option<String> {
    let options = params.get("options")?.as_array()?;
    for kind in ["allow_once", "allow_always"] {
        if let Some(option) = options
            .iter()
            .find(|option| option.get("kind").and_then(Value::as_str) == Some(kind))
        {
            if let Some(id) = option.get("optionId").and_then(Value::as_str) {
                return Some(id.to_string());
            }
        }
    }
    options.iter().find_map(|option| {
        let kind = option.get("kind").and_then(Value::as_str).unwrap_or("");
        if kind.starts_with("allow") {
            option.get("optionId").and_then(Value::as_str).map(str::to_string)
        } else {
            None
        }
    })
}

const KNOWN_TOOLS: &[&str] = &[
    "bash",
    "read",
    "write",
    "edit",
    "apply_patch",
    "glob",
    "grep",
    "webfetch",
    "fetchurl",
    "websearch",
    "list",
    "ls",
    "todowrite",
    "todoread",
    "todolist",
    "task",
    "agent",
    "skill",
    "question",
    "askuserquestion",
    "think",
];

/// 初始 `tool_call` 的 title 是工具原始 ID（如 `bash` / `read`）；
/// 后续 `tool_call_update` 的 title 会变成命令或文件路径，此时只能靠 kind 兜底。
fn raw_tool_name(title: &str, kind: &str) -> String {
    let lower = title.trim().to_ascii_lowercase();
    if KNOWN_TOOLS.contains(&lower.as_str()) {
        return lower;
    }
    let kind = kind.trim().to_ascii_lowercase();
    if !kind.is_empty() {
        return kind;
    }
    lower
}

fn tool_display_name(raw_name: &str, kind: &str) -> String {
    let mapped = match raw_name {
        "bash" | "shell" | "terminal" | "execute" => "Bash",
        "read" => "Read",
        "write" => "Write",
        "edit" | "apply_patch" | "patch" | "multiedit" => "Edit",
        "glob" => "Glob",
        "grep" => "Grep",
        "webfetch" | "web_fetch" | "fetch" | "fetchurl" | "fetch_url" => "WebFetch",
        "websearch" | "web_search" => "WebSearch",
        "list" | "ls" => "LS",
        "todowrite" | "todo_write" => "TodoWrite",
        "todoread" | "todo_read" => "TodoRead",
        "todolist" | "todo_list" => "TodoList",
        "task" => "Task",
        "agent" => "Agent",
        "skill" => "Skill",
        "question" | "askuserquestion" | "ask_user_question" => "AskUserQuestion",
        "think" => "Think",
        _ => match kind {
            "execute" => "Bash",
            "read" => "Read",
            "edit" => "Edit",
            "delete" => "Delete",
            "search" => "Search",
            "move" => "Move",
            _ => raw_name,
        },
    };
    if mapped.trim().is_empty() {
        "Tool".to_string()
    } else {
        mapped.to_string()
    }
}

/// `rawInput` 是否已经包含真实参数（跳过第一次 `tool_call` 只有 `cwd` 或空对象的帧）。
fn usable_input(input: Option<&Value>) -> Option<Value> {
    let input = input?;
    let Some(obj) = input.as_object() else {
        return Some(input.clone());
    };
    if obj.is_empty() {
        return None;
    }
    if obj.len() == 1 && obj.contains_key("cwd") {
        return None;
    }
    Some(input.clone())
}

/// 把不同 ACP agent 的工具入参补齐成前端约定字段（`file_path` / `old_string` / `new_string`）。
/// OpenCode 使用 camelCase（`filePath` / `oldString`），Kimi 等直接使用 snake_case（`path` / `old_string`）。
fn normalize_tool_input(raw_name: &str, raw: Value) -> Value {
    let Value::Object(mut obj) = raw else {
        return Value::Null;
    };
    let alias = |obj: &mut Map<String, Value>, from: &str, to: &str| {
        if !obj.contains_key(to) {
            if let Some(value) = obj.get(from).cloned() {
                obj.insert(to.to_string(), value);
            }
        }
    };
    match raw_name {
        "read" | "write" => {
            alias(&mut obj, "filePath", "file_path");
            alias(&mut obj, "path", "file_path");
        }
        "edit" | "apply_patch" => {
            alias(&mut obj, "filePath", "file_path");
            alias(&mut obj, "path", "file_path");
            alias(&mut obj, "oldString", "old_string");
            alias(&mut obj, "newString", "new_string");
        }
        "list" | "ls" => {
            alias(&mut obj, "filePath", "path");
        }
        _ => {}
    }
    Value::Object(obj)
}

/// 提取工具结果文本：优先取 `content` 里的文本块，其次回落到 `rawOutput.output` / `error`。
fn tool_result_text(update: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(items) = update.get("content").and_then(Value::as_array) {
        for item in items {
            let text = match item.get("type").and_then(Value::as_str) {
                Some("content") => item
                    .pointer("/content/text")
                    .and_then(Value::as_str)
                    .or_else(|| item.get("text").and_then(Value::as_str)),
                Some("text") => item.get("text").and_then(Value::as_str),
                _ => None,
            };
            if let Some(text) = text {
                if !text.is_empty() {
                    parts.push(text.to_string());
                }
            }
        }
    }
    if parts.is_empty() {
        if let Some(output) = update.get("rawOutput") {
            for key in ["output", "error"] {
                if let Some(text) = output.get(key).and_then(Value::as_str) {
                    if !text.is_empty() {
                        parts.push(text.to_string());
                        break;
                    }
                }
            }
        }
    }
    truncate_chars(&parts.join("\n"), MAX_TOOL_OUTPUT_CHARS)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Mutex;

    #[test]
    fn parses_acp_model_and_effort_config_options() {
        let result = json!({
            "sessionId": "s1",
            "configOptions": [
                {
                    "id": "model",
                    "type": "select",
                    "category": "model",
                    "options": [
                        { "value": "kimi-code/k3", "name": "K3" },
                        { "value": "kimi-code/kimi-for-coding", "name": "Kimi for Coding" },
                        { "value": "kimi-code/k3", "name": "K3" }
                    ]
                },
                {
                    "id": "thinking",
                    "type": "select",
                    "category": "thought_level",
                    "options": [
                        { "value": "low", "name": "Low" },
                        { "value": "high", "name": "High" }
                    ]
                }
            ]
        });
        let probe = parse_probe_result(&result, &KIMI).unwrap();
        assert_eq!(
            probe.models,
            vec![
                ("kimi-code/k3".to_string(), "K3 (kimi-code/k3)".to_string()),
                (
                    "kimi-code/kimi-for-coding".to_string(),
                    "Kimi for Coding (kimi-code/kimi-for-coding)".to_string()
                ),
            ]
        );
        assert_eq!(probe.efforts, vec!["low", "high"]);

        // Trae 读取 reasoning_effort；无 configOptions 时回退 models.availableModels
        let trae = json!({
            "sessionId": "s2",
            "models": {
                "currentModelId": "trae-x",
                "availableModels": [
                    { "modelId": "trae-x", "name": "Trae X" },
                    { "modelId": "trae-y", "name": "" }
                ]
            }
        });
        let probe = parse_probe_result(&trae, &TRAE_CLI).unwrap();
        assert_eq!(
            probe.models,
            vec![
                ("trae-x".to_string(), "Trae X (trae-x)".to_string()),
                ("trae-y".to_string(), "trae-y".to_string()),
            ]
        );
        assert!(probe.efforts.is_empty());
    }

    #[test]
    fn formats_rpc_auth_hints_per_profile() {
        let frame = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "error": { "code": -32000, "message": "Authentication required" }
        });
        let trae = jsonrpc_error(&frame, &TRAE_CLI).unwrap();
        assert!(trae.contains("traecli login"), "{trae}");
        let kimi = jsonrpc_error(&frame, &KIMI).unwrap();
        assert!(kimi.contains("kimi login"), "{kimi}");

        let with_data = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "error": { "code": -32000, "message": "failed", "data": { "message": "no provider configured" } }
        });
        let text = jsonrpc_error(&with_data, &KIMI).unwrap();
        assert!(text.contains("no provider configured"), "{text}");
    }

    #[tokio::test]
    async fn trae_cli_sends_system_prompt_and_reasoning_effort() {
        let dir = std::env::temp_dir().join(format!("mainline-trae-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-trae.sh");
        let args_file = dir.join("args.txt");
        let session_file = dir.join("session.json");
        let model_file = dir.join("model.json");
        let effort_file = dir.join("effort.json");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
      ;;
    *'"method":"session/new"'*)
      printf '%s' "$line" > "__SESSION_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"trae-ses-1","configOptions":[]}}'
      ;;
    *'"configId":"model"'*)
      printf '%s' "$line" > "__MODEL_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{}}'
      ;;
    *'"configId":"reasoning_effort"'*)
      printf '%s' "$line" > "__EFFORT_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}'
      ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"trae-ses-1","update":{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":"你好"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"trae-ses-1","update":{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":"，世界"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__SESSION_FILE__", &session_file.display().to_string())
        .replace("__MODEL_FILE__", &model_file.display().to_string())
        .replace("__EFFORT_FILE__", &effort_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());
        let result = run_stream_with_bin(
            &TRAE_CLI,
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &SessionPlan::New("ignored".into()),
            &[
                "--model".into(),
                "trae-pro".into(),
                "--effort".into(),
                "high".into(),
            ],
            "系统提示",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.session_id.as_deref(), Some("trae-ses-1"));
        assert_eq!(
            std::fs::read_to_string(&args_file).unwrap().trim(),
            "acp\nserve\n--yolo"
        );
        let session: Value =
            serde_json::from_str(&std::fs::read_to_string(&session_file).unwrap()).unwrap();
        assert_eq!(session["params"]["cwd"], dir.display().to_string());
        assert_eq!(session["params"]["systemPrompt"]["mode"], "append");
        assert_eq!(
            session["params"]["systemPrompt"]["content"][0]["text"],
            "系统提示"
        );
        let model: Value =
            serde_json::from_str(&std::fs::read_to_string(&model_file).unwrap()).unwrap();
        assert_eq!(model["params"]["configId"], "model");
        assert_eq!(model["params"]["value"], "trae-pro");
        let effort: Value =
            serde_json::from_str(&std::fs::read_to_string(&effort_file).unwrap()).unwrap();
        assert_eq!(effort["params"]["configId"], "reasoning_effort");
        assert_eq!(effort["params"]["value"], "high");
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|ev| matches!(ev, AgentEvent::Result { subtype, is_error: false, .. } if subtype == "end_turn")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn trae_cli_auth_error_points_to_login() {
        let dir = std::env::temp_dir().join(format!("mainline-trae-auth-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("auth-trae.sh");
        let body = r#"#!/usr/bin/env bash
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
      ;;
    *'"method":"session/new"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}'
      ;;
  esac
done
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let err = run_stream_with_bin(
            &TRAE_CLI,
            script.to_str().unwrap(),
            "hi",
            &dir,
            &SessionPlan::New("ignored".into()),
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("Authentication required"), "{err}");
        assert!(err.contains("traecli login"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn kimi_uses_agent_file_thinking_and_normalizes_tool_input() {
        let dir = std::env::temp_dir().join(format!("mainline-kimi-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-kimi.sh");
        let args_file = dir.join("args.txt");
        let rules_file = dir.join("rules.txt");
        let session_file = dir.join("session.json");
        let effort_file = dir.join("effort.json");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
prev=""
for arg in "$@"; do
  if [ "$prev" = "--agent-file" ] && [ -f "$arg" ]; then cat "$arg" > "__RULES_FILE__"; fi
  prev="$arg"
done
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
      ;;
    *'"method":"session/new"'*)
      printf '%s' "$line" > "__SESSION_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"session_kimi_1","configOptions":[]}}'
      ;;
    *'"configId":"model"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{}}'
      ;;
    *'"configId":"thinking"'*)
      printf '%s' "$line" > "__EFFORT_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}'
      ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session_kimi_1","update":{"sessionUpdate":"agent_thought_chunk","messageId":"t1","content":{"type":"text","text":"先想"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session_kimi_1","update":{"sessionUpdate":"tool_call","toolCallId":"call_1","title":"Edit","kind":"edit","status":"pending","rawInput":{}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session_kimi_1","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"in_progress","title":"index.html","kind":"edit","rawInput":{"path":"__DIR__/index.html","old_string":"a","new_string":"b"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session_kimi_1","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"completed","content":[{"type":"text","text":"done"}]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session_kimi_1","update":{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":"完成"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__RULES_FILE__", &rules_file.display().to_string())
        .replace("__SESSION_FILE__", &session_file.display().to_string())
        .replace("__EFFORT_FILE__", &effort_file.display().to_string())
        .replace("__DIR__", &dir.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());
        let result = run_stream_with_bin(
            &KIMI,
            script.to_str().unwrap(),
            "改一下",
            &dir,
            &SessionPlan::New("ignored".into()),
            &[
                "--model".into(),
                "kimi-code/k3".into(),
                "--effort".into(),
                "high".into(),
            ],
            "系统提示",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "完成");
        assert_eq!(result.session_id.as_deref(), Some("session_kimi_1"));
        let args = std::fs::read_to_string(&args_file).unwrap();
        let lines: Vec<&str> = args.lines().collect();
        assert_eq!(lines.len(), 3, "args: {args}");
        assert_eq!(lines[0], "--agent-file");
        assert_eq!(lines[2], "acp");
        let agent_file = lines[1];
        let agent_body = std::fs::read_to_string(&rules_file).unwrap();
        assert!(agent_body.contains("${base_prompt}"), "{agent_body}");
        assert!(agent_body.contains("系统提示"), "{agent_body}");
        assert!(!Path::new(agent_file).exists(), "Kimi agent 文件未清理：{agent_file}");

        let session: Value =
            serde_json::from_str(&std::fs::read_to_string(&session_file).unwrap()).unwrap();
        assert!(session["params"].get("systemPrompt").is_none());
        let effort: Value =
            serde_json::from_str(&std::fs::read_to_string(&effort_file).unwrap()).unwrap();
        assert_eq!(effort["params"]["configId"], "thinking");
        assert_eq!(effort["params"]["value"], "high");

        let events = events.into_inner().unwrap();
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ThinkingDelta { delta } if delta == "先想")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, input, .. } if name == "Edit" && input["file_path"].as_str().unwrap().ends_with("index.html") && input["old_string"] == "a" && input["new_string"] == "b")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { is_error: false, content, .. } if content == "done")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}


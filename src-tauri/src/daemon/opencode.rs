//! OpenCode CLI（`opencode`）适配：通过 `opencode acp` 的 ACP（Agent Client Protocol）
//! stdio JSON-RPC 2.0 跑一轮对话。
//!
//! 为什么不用 `opencode run --format json`：
//! - `run --format json` 只在消息 part 完成时输出整段 `text`，没有 token 级增量；
//! - ACP 模式会推送 `agent_message_chunk` / `agent_thought_chunk` / `tool_call` /
//!   `tool_call_update`，可以实时流式呈现，并支持会话续传（`session/resume`）。
//!
//! 一轮的生命周期：
//! `initialize` → `session/new`（或 `session/resume`）→ `session/set_config_option`
//! （model / effort / mode，按需）→ `session/prompt` → 若干 `session/update` 通知 →
//! `session/prompt` 响应（`stopReason`）→ 关闭 stdin 让服务退出。
//!
//! 与 Claude Code 的差异：
//! - 会话 ID 由 OpenCode 生成（`session/new` 返回），续传用 `session/resume`。
//! - 模型与推理强度通过 ACP 的 `session/set_config_option` 设置（`model` / `effort`），
//!   不走 CLI 参数；这里把通用的 `--model` / `--variant` 翻译过去。
//! - 没有追加系统提示词的参数：把稳定的系统提示词写入临时 instructions 文件，通过
//!   `OPENCODE_CONFIG_CONTENT` 合并进 OpenCode 配置的 `instructions` 列表。
//! - `session/prompt` 是长驻请求：期间收到的 `session/request_permission` 自动选允许项。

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

/// 解析 OpenCode 可执行文件：`OPENCODE_BIN` 环境变量 → 合并搜索路径上的 `opencode`。
pub fn opencode_bin() -> String {
    executables::resolve_agent_bin("OPENCODE_BIN", &["opencode"])
}

/// 从通用 extra_args 中解析出 ACP 需要的模型与推理强度。
#[derive(Debug, Default, PartialEq)]
struct SessionConfig {
    model: Option<String>,
    effort: Option<String>,
}

/// 把 `catalog::cli_args` / `linked_dirs` 生成的参数翻译成 ACP 配置项。
/// `--model <id>` → model；`--variant <level>` → effort；`--add-dir <dir>` 忽略（提示词里已经带上关联目录说明）。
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
            "--variant" | "--effort" => {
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

/// 临时 instructions 文件：进程结束（包括取消/报错）时由 Drop 清理。
struct InstructionsFile(PathBuf);

impl Drop for InstructionsFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// 把系统提示词写入临时文件，返回带自动清理的句柄；空提示词返回 None。
fn write_instructions(system_prompt: &str) -> Result<Option<InstructionsFile>, String> {
    if system_prompt.trim().is_empty() {
        return Ok(None);
    }
    let path = std::env::temp_dir().join(format!(
        "mainline-opencode-instructions-{}.md",
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&path, system_prompt)
        .map_err(|err| format!("写入 OpenCode 系统提示词文件失败：{err}"))?;
    Ok(Some(InstructionsFile(path)))
}

/// 把临时 instructions 文件合并进子进程的 `OPENCODE_CONFIG_CONTENT`：
/// 保留用户已有的环境配置与 instructions 条目，只追加本次的系统提示词文件。
fn apply_instructions_env(cmd: &mut Command, file: Option<&InstructionsFile>) {
    let Some(file) = file else { return };
    let mut root: Value = std::env::var("OPENCODE_CONFIG_CONTENT")
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    let Some(obj) = root.as_object_mut() else { return };
    let path = Value::String(file.0.to_string_lossy().into_owned());
    match obj.get_mut("instructions") {
        Some(Value::Array(items)) => items.push(path),
        _ => {
            obj.insert("instructions".to_string(), Value::Array(vec![path]));
        }
    }
    cmd.env("OPENCODE_CONFIG_CONTENT", root.to_string());
}

/// 组装 ACP 进程参数：固定 `acp --cwd <工作目录>`。
fn build_args(cwd: &Path) -> Vec<String> {
    vec![
        "acp".to_string(),
        "--cwd".to_string(),
        cwd.display().to_string(),
    ]
}

/// 流式跑一轮 OpenCode 对话：事件实时回调，结束时返回完整文本与产物路径；
/// `cancel` 被取消时发送 `session/cancel` 并终止整个进程组，返回已生成的部分内容（`cancelled = true`）。
#[allow(clippy::too_many_arguments)]
pub async fn run_stream<F>(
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
    let bin = opencode_bin();
    run_stream_with_bin(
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
async fn run_stream_with_bin<F>(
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
    let instructions = write_instructions(system_prompt)?;

    let mut cmd = Command::new(bin);
    // 与 claude/codebuddy/codex 共用同一套子进程 PATH 修复（GUI 启动时 PATH 缺失）
    executables::apply_child_env(&mut cmd, bin);
    apply_instructions_env(&mut cmd, instructions.as_ref());
    cmd.args(build_args(cwd))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、~/.opencode/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等）。请确认已安装并登录 OpenCode（`opencode auth login`），或设置环境变量 OPENCODE_BIN 指向可执行文件绝对路径"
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

    let outcome = run_protocol(&mut protocol, cwd, session, &config, message, cancel).await;
    // 协议结束后关闭 stdin，让 ACP 服务端自然退出；instructions 文件待进程结束后再清理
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
            drop(instructions);
            Err(format!("{err}{tail_suffix}"))
        }
        Ok(Outcome::Cancelled) => {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
            drop(stderr_task);
            drop(instructions);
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
            drop(instructions);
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
                return Err(format!("OpenCode ACP 提前退出（未收到 {method} 响应）"));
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
                    if let Some(error) = jsonrpc_error(&frame) {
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
async fn run_protocol<F>(
    protocol: &mut Protocol<'_, F>,
    cwd: &Path,
    session: &SessionPlan,
    config: &SessionConfig,
    message: &str,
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
    let (method, params, planned_session_id) = match session {
        SessionPlan::New(_) => (
            "session/new",
            json!({ "cwd": cwd_text, "mcpServers": [] }),
            None,
        ),
        SessionPlan::Resume(id) => (
            "session/resume",
            json!({ "sessionId": id, "cwd": cwd_text, "mcpServers": [] }),
            Some(id.clone()),
        ),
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
        .ok_or_else(|| "OpenCode ACP 没有返回会话 ID".to_string())?;
    protocol.state.session_id = Some(session_id.clone());

    // 配置项顺序：模型 → 推理强度 → 模式（保证 build 模式可以执行工具）。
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
        steps.push(("effort", effort.clone()));
    }
    if needs_build_mode(&config_options) {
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
            Err(err) => return Err(format_args_error(config_id, &err)),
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
    (protocol.emit)(AgentEvent::Result {
        subtype: stop_reason,
        is_error: false,
        duration_ms: Some(protocol.state.started_at.elapsed().as_millis() as u64),
    });

    Ok(Outcome::Completed)
}

/// 把 `set_config_option` 的错误包上对应配置项名称。
fn format_args_error(config_id: &str, err: &str) -> String {
    match config_id {
        "model" => format!("设置 OpenCode 模型失败：{err}"),
        "effort" => format!("设置 OpenCode 推理强度失败：{err}"),
        "mode" => format!("设置 OpenCode 模式失败：{err}"),
        _ => err.to_string(),
    }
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

fn jsonrpc_error(frame: &Value) -> Option<String> {
    let error = frame.get("error")?;
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("unknown error");
    Some(message.to_string())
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
    "websearch",
    "list",
    "ls",
    "todowrite",
    "todoread",
    "task",
    "skill",
    "question",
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
        "webfetch" | "web_fetch" | "fetch" => "WebFetch",
        "websearch" | "web_search" => "WebSearch",
        "list" | "ls" => "LS",
        "todowrite" | "todo_write" => "TodoWrite",
        "todoread" | "todo_read" => "TodoRead",
        "task" => "Task",
        "skill" => "Skill",
        "question" => "Question",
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

/// 把 OpenCode 的 camelCase 工具入参补齐成前端约定字段（`file_path` / `old_string` / `new_string`）。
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
        "read" | "write" => alias(&mut obj, "filePath", "file_path"),
        "edit" | "apply_patch" => {
            alias(&mut obj, "filePath", "file_path");
            alias(&mut obj, "oldString", "old_string");
            alias(&mut obj, "newString", "new_string");
        }
        "list" | "ls" => alias(&mut obj, "filePath", "path"),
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

    fn fake_opencode_script(
        dir: &Path,
        args_file: &Path,
        env_file: &Path,
        perm_file: &Path,
        rules_file: &Path,
    ) -> PathBuf {
        let script = dir.join("fake-opencode.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
printf '%s' "${OPENCODE_CONFIG_CONTENT:-}" > "__ENV_FILE__"
RULES_PATH=$(printf '%s' "${OPENCODE_CONFIG_CONTENT:-}" | sed -n 's/.*"instructions":\["\([^"]*\)"\].*/\1/p')
if [ -n "$RULES_PATH" ] && [ -f "$RULES_PATH" ]; then
  cat "$RULES_PATH" > "__RULES_FILE__"
fi
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
      ;;
    *'"method":"session/new"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"ses_test_123","configOptions":[{"id":"mode","currentValue":"build","options":[{"value":"build"}]}]}}'
      ;;
    *'"configId":"model"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"configOptions":[]}}'
      ;;
    *'"configId":"effort"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"configOptions":[]}}'
      ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_thought_chunk","messageId":"msg_t1","content":{"type":"text","text":"先想"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_thought_chunk","messageId":"msg_t1","content":{"type":"text","text":"一下"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call","toolCallId":"call_1","title":"bash","kind":"execute","status":"pending","rawInput":{"cwd":"__DIR__"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":"perm-1","method":"session/request_permission","params":{"sessionId":"ses_test_123","options":[{"optionId":"allow-once","name":"Allow once","kind":"allow_once"},{"optionId":"reject-once","name":"Reject","kind":"reject_once"}]}}'
      IFS= read -r perm_response || true
      printf '%s\n' "$perm_response" > "__PERM_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"in_progress","kind":"execute","rawInput":{"command":"echo hi","cwd":"__DIR__"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"hi\n"}}],"rawOutput":{"output":"hi\n","metadata":{"exit":0}}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call","toolCallId":"call_2","title":"edit","kind":"edit","status":"pending","rawInput":{}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_2","status":"in_progress","kind":"edit","rawInput":{"filePath":"__DIR__/index.html","oldString":"world","newString":"there"}}}}'
      printf '%s\n' '<h1>hi</h1>' > "__DIR__/index.html"
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_2","status":"completed","content":[{"type":"content","content":{"type":"text","text":"Edit applied successfully."}}]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_message_chunk","messageId":"msg_1","content":{"type":"text","text":"你好"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_message_chunk","messageId":"msg_1","content":{"type":"text","text":"，世界"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__ENV_FILE__", &env_file.display().to_string())
        .replace("__PERM_FILE__", &perm_file.display().to_string())
        .replace("__RULES_FILE__", &rules_file.display().to_string())
        .replace("__DIR__", &dir.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_opencode_acp_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-opencode-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = std::process::id();
        let args_file = std::env::temp_dir().join(format!("mainline-opencode-args-{suffix}.txt"));
        let env_file = std::env::temp_dir().join(format!("mainline-opencode-env-{suffix}.txt"));
        let perm_file = std::env::temp_dir().join(format!("mainline-opencode-perm-{suffix}.txt"));
        let rules_file = std::env::temp_dir().join(format!("mainline-opencode-rules-{suffix}.txt"));
        let script = fake_opencode_script(&dir, &args_file, &env_file, &perm_file, &rules_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &plan,
            &[
                "--model".to_string(),
                "opencode/deepseek-v4.1-flash-free".to_string(),
                "--variant".to_string(),
                "high".to_string(),
            ],
            "test-system-prompt",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        assert_eq!(result.session_id.as_deref(), Some("ses_test_123"));
        assert!(!result.cancelled);
        // 参数里带 acp --cwd
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.starts_with("acp\n--cwd\n"), "args: {args}");
        // 系统提示词通过临时 instructions 文件注入 OPENCODE_CONFIG_CONTENT
        let env = std::fs::read_to_string(&env_file).unwrap();
        let env_json: Value = serde_json::from_str(&env).unwrap();
        let instructions = env_json
            .get("instructions")
            .and_then(Value::as_array)
            .unwrap();
        assert_eq!(instructions.len(), 1);
        let instructions_path = instructions[0].as_str().unwrap();
        assert_eq!(std::fs::read_to_string(&rules_file).unwrap(), "test-system-prompt");
        // 运行结束后临时 instructions 文件被清理
        assert!(!Path::new(instructions_path).exists());
        // 权限请求自动选择 allow_once
        let perm = std::fs::read_to_string(&perm_file).unwrap();
        assert!(perm.contains("allow-once"), "perm response: {perm}");

        let events = events.into_inner().unwrap();
        let thinking: Vec<&str> = events
            .iter()
            .filter_map(|ev| match ev {
                AgentEvent::ThinkingDelta { delta } => Some(delta.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(thinking, vec!["先想", "一下"]);
        let text: Vec<&str> = events
            .iter()
            .filter_map(|ev| match ev {
                AgentEvent::TextDelta { delta } => Some(delta.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, vec!["你好", "，世界"]);
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, input, .. } if name == "Bash" && input["command"] == "echo hi")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { is_error: false, content, .. } if content == "hi\n")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, input, .. } if name == "Edit" && input["file_path"].as_str().unwrap().ends_with("index.html") && input["old_string"] == "world" && input["new_string"] == "there")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { is_error: false, content, .. } if content == "Edit applied successfully.")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::Result { is_error: false, subtype, .. } if subtype == "end_turn")));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&env_file);
        let _ = std::fs::remove_file(&perm_file);
        let _ = std::fs::remove_file(&rules_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_model_and_effort_from_extra_args() {
        let config = parse_extra_args(&[
            "--model".to_string(),
            "opencode/big-pickle".to_string(),
            "--variant".to_string(),
            "high".to_string(),
            "--add-dir".to_string(),
            "/tmp/x".to_string(),
        ]);
        assert_eq!(
            config,
            SessionConfig {
                model: Some("opencode/big-pickle".to_string()),
                effort: Some("high".to_string()),
            }
        );
    }

    #[test]
    fn picks_allow_once_permission() {
        let params = json!({
            "options": [
                {"optionId": "reject", "kind": "reject_once"},
                {"optionId": "always", "kind": "allow_always"},
                {"optionId": "once", "kind": "allow_once"},
            ]
        });
        assert_eq!(permission_option(&params).as_deref(), Some("once"));
        assert_eq!(permission_option(&json!({"options": []})), None);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let plan = SessionPlan::New("x".into());
        let err = run_stream_with_bin(
            "/nonexistent/opencode-for-mainline-test",
            "hi",
            &dir,
            &plan,
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("启动"), "unexpected error: {err}");
    }
}

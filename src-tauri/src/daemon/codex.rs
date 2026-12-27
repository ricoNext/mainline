//! Codex CLI 适配：通过 `codex app-server` 的 stdio JSON-RPC 2.0 协议跑一轮对话。
//!
//! 为什么不用 `codex exec --json`：
//! - `exec --json` 自 rust-v0.8.0 起不再输出 token 级增量（`AgentMessageDelta` /
//!   `AgentReasoningDelta` 被抑制），回答只能等 `item.completed` 整段出现；
//! - `app-server` 会推送 `item/agentMessage/delta`、`item/reasoning/summaryTextDelta`、
//!   `item/reasoning/textDelta`、`item/commandExecution/outputDelta` 等流式通知。
//!
//! 一轮的生命周期：
//! `initialize` → `initialized` → `thread/start`（或 `thread/resume`）→ `turn/start`
//! → 若干通知（delta / item 生命周期）→ `turn/completed` → 关闭 stdin 让服务退出。
//!
//! 与 Claude Code 的差异：
//! - Codex 自己生成会话 ID（`thread/start` 返回的 `thread.id`），不能预指定；
//!   新建用 `thread/start`，续传用 `thread/resume`（`threadId`）。
//! - 提示词随 `turn/start` 的 `input` 发送，不走 stdin。
//! - 没有 `--append-system-prompt`，系统提示词通过 `-c developer_instructions=<toml 字符串>` 传入。
//! - 没有 `--effort`，推理强度通过 `-c model_reasoning_effort="<level>"` 传入（同时作为
//!   `turn/start` 的 `effort` 参数）。
//! - `app-server` 不接受 `--model` / `--add-dir`，这里把它们翻译成 `-c` 配置覆盖。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio_util::sync::CancellationToken;

use super::claude::{MAX_TOOL_OUTPUT_CHARS, diff_artifacts, kill_process_group, snapshot, truncate_chars};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 解析 Codex 可执行文件：`CODEX_BIN` 环境变量 → 合并搜索路径上的 `codex`。
pub fn codex_bin() -> String {
    executables::resolve_agent_bin("CODEX_BIN", &["codex"])
}

/// 把字符串编码成 TOML 基本字符串（JSON 字符串字面量与 TOML 基本字符串的转义规则兼容）。
fn toml_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

/// 解析后的启动参数：CLI 参数 + 需要作为 `thread/start` / `turn/start` 字段传递的值。
struct CodexArgs {
    cli_args: Vec<String>,
    model: Option<String>,
    effort: Option<String>,
}

/// 把通用 `extra_args`（来自模型目录与关联目录）翻译成 `codex app-server` 可接受的参数。
///
/// - `--model <m>` → `-c model="<m>"`，同时记下 `model` 供 `thread/start` 使用；
/// - `-c <key=value>` → 原样透传，若为 `model_reasoning_effort=…` 则记下 `effort`；
/// - `--add-dir <dir>` → `-c sandbox_workspace_write.writable_roots=[…]`（app-server 没有 `--add-dir`）。
fn build_args(extra_args: &[String], system_prompt: &str) -> CodexArgs {
    let mut cli_args: Vec<String> = vec!["app-server".to_string()];
    cli_args.push("-c".to_string());
    cli_args.push("sandbox_mode=\"workspace-write\"".to_string());
    cli_args.push("-c".to_string());
    cli_args.push("sandbox_workspace_write.network_access=true".to_string());
    if !system_prompt.trim().is_empty() {
        cli_args.push("-c".to_string());
        cli_args.push(format!("developer_instructions={}", toml_string(system_prompt)));
    }

    let mut model: Option<String> = None;
    let mut effort: Option<String> = None;
    let mut add_dirs: Vec<String> = Vec::new();
    let mut index = 0;
    while index < extra_args.len() {
        let arg = &extra_args[index];
        match arg.as_str() {
            "--model" => {
                if let Some(value) = extra_args.get(index + 1) {
                    model = Some(value.clone());
                    cli_args.push("-c".to_string());
                    cli_args.push(format!("model={}", toml_string(value)));
                    index += 2;
                } else {
                    index += 1;
                }
            }
            "-c" => {
                if let Some(value) = extra_args.get(index + 1) {
                    if let Some(level) = value.strip_prefix("model_reasoning_effort=") {
                        let level = level.trim().trim_matches('"');
                        if !level.is_empty() {
                            effort = Some(level.to_string());
                        }
                    }
                    cli_args.push("-c".to_string());
                    cli_args.push(value.clone());
                    index += 2;
                } else {
                    index += 1;
                }
            }
            "--add-dir" => {
                if let Some(dir) = extra_args.get(index + 1) {
                    add_dirs.push(dir.clone());
                    index += 2;
                } else {
                    index += 1;
                }
            }
            other => {
                cli_args.push(other.to_string());
                index += 1;
            }
        }
    }
    if !add_dirs.is_empty() {
        let roots: Vec<String> = add_dirs.iter().map(|dir| toml_string(dir)).collect();
        cli_args.push("-c".to_string());
        cli_args.push(format!("sandbox_workspace_write.writable_roots=[{}]", roots.join(",")));
    }
    CodexArgs {
        cli_args,
        model,
        effort,
    }
}

/// 流式跑一轮 Codex 对话：事件实时回调，结束时返回完整文本与产物路径；
/// `cancel` 被取消时先发 `turn/interrupt`，再终止整个进程组，返回已生成的部分内容（`cancelled = true`）。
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
    let bin = codex_bin();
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
    let args = build_args(extra_args, system_prompt);

    let mut cmd = Command::new(bin);
    // 与 claude/codebuddy 共用同一套子进程 PATH 修复（GUI 启动时 PATH 缺失）
    executables::apply_child_env(&mut cmd, bin);
    super::browser_sessions::apply_env(&mut cmd, cwd);
    cmd.args(&args.cli_args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等）。请确认已安装并登录 Codex CLI，或设置环境变量 CODEX_BIN 指向可执行文件绝对路径"
        )
    })?;
    let pid = child.id();

    emit(AgentEvent::Status {
        label: "running".to_string(),
    });

    let mut stdin = child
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

    let mut state = State {
        next_id: 1,
        pending: HashMap::new(),
        thread_id: None,
        turn_id: None,
        session_id: None,
        text: String::new(),
        last_message_ended_with_newline: false,
        message_emitted: HashMap::new(),
        reasoning_parts: HashMap::new(),
        reasoning_emitted: HashMap::new(),
        reasoning_emitted_any: false,
        tool_uses: HashSet::new(),
        result_error: None,
        fatal_error: None,
        saw_result: false,
        terminal: false,
        model: args.model,
        effort: args.effort,
    };

    // 握手：initialize → 收到响应后发送 initialized 与 thread/start|resume
    if let Err(err) = send_request(
        &mut stdin,
        &mut state,
        "initialize",
        json!({
            "clientInfo": {
                "name": "mainline",
                "title": "Mainline",
                "version": env!("CARGO_PKG_VERSION"),
            },
            "capabilities": { "experimentalApi": false, "requestAttestation": false },
        }),
    )
    .await
    {
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        return Err(err);
    }

    let mut lines = BufReader::new(stdout).lines();
    let mut cancelled = false;

    loop {
        let next_line = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                cancelled = true;
                break;
            }
            line = lines.next_line() => match line {
                Ok(line) => line,
                Err(err) => {
                    state.fatal_error = Some(format!("读取 CLI 输出失败：{err}"));
                    break;
                }
            },
        };
        let Some(line) = next_line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(frame) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if let Err(err) = handle_frame(&frame, &mut state, &mut stdin, message, cwd, session, emit).await {
            state.fatal_error = Some(err);
            break;
        }
        if state.terminal {
            break;
        }
    }

    if cancelled {
        // 用户停止：先发 turn/interrupt 让 Codex 把本轮标记为 interrupted（之后仍可续传），
        // 最多等 1.5 秒收尾，再终止整个进程组（含 Codex 启动的子进程）。
        if let Some(thread_id) = state.thread_id.clone() {
            let mut params = json!({ "threadId": thread_id });
            if let Some(turn_id) = &state.turn_id {
                params["turnId"] = json!(turn_id);
            }
            let _ = send_request(&mut stdin, &mut state, "turn/interrupt", params).await;
            let deadline = tokio::time::Instant::now() + Duration::from_millis(1_500);
            loop {
                let next_line = tokio::select! {
                    _ = tokio::time::sleep_until(deadline) => None,
                    line = lines.next_line() => line.ok().flatten(),
                };
                let Some(line) = next_line else { break };
                if let Ok(frame) = serde_json::from_str::<Value>(line.trim()) {
                    if frame.get("method").and_then(Value::as_str) == Some("turn/completed") {
                        break;
                    }
                }
            }
        }
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        drop(stdin);
        drop(stderr_task);
        let after = snapshot(cwd);
        return Ok(RunResult {
            content: state.text,
            artifact_paths: diff_artifacts(&before, &after),
            code: None,
            session_id: state.session_id,
            cancelled: true,
        });
    }

    // `app-server` 是常驻服务：turn/completed 后关闭 stdin 才会退出。
    drop(stdin);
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

    if let Some(err) = state.fatal_error {
        return Err(format!("Codex 返回错误：{err}"));
    }
    if let Some(err) = state.result_error {
        return Err(format!("Codex 返回错误：{err}"));
    }
    if !status.success() {
        let code = status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "unknown".to_string());
        return Err(format!("CLI 执行失败（退出码 {code}）{tail_suffix}"));
    }
    if !state.saw_result {
        return Err(format!("CLI 没有返回 turn.completed 帧{tail_suffix}"));
    }
    if state.text.trim().is_empty() {
        return Err(format!("CLI 没有返回文本内容{tail_suffix}"));
    }

    let after = snapshot(cwd);
    let artifact_paths = diff_artifacts(&before, &after);
    Ok(RunResult {
        content: state.text,
        artifact_paths,
        code: status.code(),
        session_id: state.session_id,
        cancelled: false,
    })
}

/// 一轮对话的解析状态
struct State {
    next_id: u64,
    /// 已发出、等待响应的 JSON-RPC 请求：id → method
    pending: HashMap<u64, String>,
    thread_id: Option<String>,
    turn_id: Option<String>,
    session_id: Option<String>,
    /// 已发出的回答文本（与 `TextDelta` 的拼接一致）
    text: String,
    last_message_ended_with_newline: bool,
    /// 每个 agentMessage item 已经发出的字符数（delta 与 completed 可能重叠）
    message_emitted: HashMap<String, usize>,
    /// reasoning 文本分段：summary 用 itemId 作 key，content 用 `itemId:content`
    reasoning_parts: HashMap<String, Vec<String>>,
    reasoning_emitted: HashMap<String, usize>,
    reasoning_emitted_any: bool,
    /// 已发出的工具调用 id（started / completed 任一先到都只发一次）
    tool_uses: HashSet<String>,
    result_error: Option<String>,
    fatal_error: Option<String>,
    saw_result: bool,
    terminal: bool,
    model: Option<String>,
    effort: Option<String>,
}

async fn write_frame(stdin: &mut ChildStdin, frame: &Value) -> Result<(), String> {
    let mut line = serde_json::to_string(frame).map_err(|err| format!("序列化请求失败：{err}"))?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|err| format!("写入 CLI stdin 失败：{err}"))?;
    stdin
        .flush()
        .await
        .map_err(|err| format!("刷新 CLI stdin 失败：{err}"))?;
    Ok(())
}

async fn send_request(
    stdin: &mut ChildStdin,
    state: &mut State,
    method: &str,
    params: Value,
) -> Result<(), String> {
    let id = state.next_id;
    state.next_id += 1;
    state.pending.insert(id, method.to_string());
    write_frame(
        stdin,
        &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
    )
    .await
}

async fn send_notification(stdin: &mut ChildStdin, method: &str, params: Value) -> Result<(), String> {
    write_frame(stdin, &json!({ "jsonrpc": "2.0", "method": method, "params": params })).await
}

/// 打开或续接 thread，并在成功后启动 turn。
async fn open_thread(
    stdin: &mut ChildStdin,
    state: &mut State,
    cwd: &Path,
    session: &SessionPlan,
) -> Result<(), String> {
    let mut params = json!({
        "cwd": cwd.to_string_lossy(),
        "sandbox": "workspace-write",
        "approvalPolicy": "never",
    });
    if let Some(model) = &state.model {
        params["model"] = json!(model);
    }
    match session {
        SessionPlan::Resume(id) => {
            params["threadId"] = json!(id);
            send_request(stdin, state, "thread/resume", params).await
        }
        SessionPlan::New(_) => send_request(stdin, state, "thread/start", params).await,
    }
}

/// 发送本轮用户消息（`turn/start`），提示词随 `input` 传递。
async fn start_turn(
    stdin: &mut ChildStdin,
    state: &mut State,
    message: &str,
    thread_id: &str,
) -> Result<(), String> {
    let mut params = json!({
        "threadId": thread_id,
        "input": [{ "type": "text", "text": message, "text_elements": [] }],
        "summary": "detailed",
    });
    if let Some(effort) = &state.effort {
        params["effort"] = json!(effort);
    }
    send_request(stdin, state, "turn/start", params).await
}

/// 处理一帧 JSON-RPC 消息：响应、服务端请求或通知。
async fn handle_frame<F>(
    frame: &Value,
    state: &mut State,
    stdin: &mut ChildStdin,
    message: &str,
    cwd: &Path,
    session: &SessionPlan,
    emit: &F,
) -> Result<(), String>
where
    F: Fn(AgentEvent) + Send + Sync,
{
    let raw_id = frame.get("id");
    let method = frame.get("method").and_then(Value::as_str);

    // 服务端发来的请求（审批 / 工具确认等）：本轮已关闭审批，按协议明确拒绝，避免对方永久等待
    if let (Some(id), Some(method)) = (raw_id, method) {
        let _ = write_frame(
            stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("unsupported request: {method}") },
            }),
        )
        .await;
        return Ok(());
    }

    // 我方请求的响应
    if let (Some(id), None) = (raw_id.and_then(Value::as_u64), method) {
        let Some(pending_method) = state.pending.remove(&id) else {
            return Ok(());
        };
        if let Some(error) = frame.get("error") {
            let detail = error.get("message").and_then(Value::as_str).unwrap_or("unknown error");
            let code = error
                .get("code")
                .and_then(Value::as_i64)
                .map(|code| format!(" ({code})"))
                .unwrap_or_default();
            state.fatal_error = Some(format!("codex app-server {pending_method}{code}: {detail}"));
            state.terminal = true;
            return Ok(());
        }
        let result = frame.get("result").cloned().unwrap_or(Value::Null);
        match pending_method.as_str() {
            "initialize" => {
                send_notification(stdin, "initialized", json!({})).await?;
                open_thread(stdin, state, cwd, session).await?;
            }
            "thread/start" | "thread/resume" => {
                let thread_id = result
                    .pointer("/thread/id")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .map(str::to_string);
                match thread_id {
                    Some(thread_id) => {
                        state.thread_id = Some(thread_id.clone());
                        if state.session_id.is_none() {
                            state.session_id = Some(thread_id.clone());
                        }
                        start_turn(stdin, state, message, &thread_id).await?;
                    }
                    None => {
                        state.fatal_error = Some("codex app-server 没有返回 thread id".to_string());
                        state.terminal = true;
                    }
                }
            }
            _ => {}
        }
        return Ok(());
    }

    let Some(method) = method else {
        return Ok(());
    };
    let params = frame.get("params").cloned().unwrap_or(Value::Null);

    match method {
        "thread/started" => {
            if let Some(thread_id) = params.pointer("/thread/id").and_then(Value::as_str) {
                if !thread_id.is_empty() {
                    if state.thread_id.is_none() {
                        state.thread_id = Some(thread_id.to_string());
                    }
                    if state.session_id.is_none() {
                        state.session_id = Some(thread_id.to_string());
                    }
                }
            }
        }
        "turn/started" => {
            state.turn_id = params
                .pointer("/turn/id")
                .and_then(Value::as_str)
                .map(str::to_string);
            emit(AgentEvent::Status {
                label: "running".to_string(),
            });
        }
        "item/started" => {
            if let Some(item) = params.get("item") {
                emit_item_tool_use(item, cwd, &mut state.tool_uses, emit);
            }
        }
        "item/completed" => {
            if let Some(item) = params.get("item") {
                match item.get("type").and_then(Value::as_str) {
                    Some("agentMessage") => {
                        handle_agent_message_completed(item, state, emit);
                    }
                    Some("reasoning") => {
                        handle_reasoning_completed(item, state, emit);
                    }
                    _ => emit_item_tool_completed(item, cwd, &mut state.tool_uses, emit),
                }
            }
        }
        "item/agentMessage/delta" => {
            let item_id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
            let delta = params.get("delta").and_then(Value::as_str).unwrap_or("");
            if !item_id.is_empty() && !delta.is_empty() {
                push_agent_text(item_id, delta, state, emit);
            }
        }
        "item/reasoning/summaryTextDelta" => {
            let item_id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
            let delta = params.get("delta").and_then(Value::as_str).unwrap_or("");
            let index = params.get("summaryIndex").and_then(Value::as_u64).unwrap_or(0) as usize;
            if !item_id.is_empty() && !delta.is_empty() {
                push_reasoning_delta(item_id, index, delta, state, emit);
            }
        }
        "item/reasoning/summaryPartAdded" => {
            let item_id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
            let index = params.get("summaryIndex").and_then(Value::as_u64).unwrap_or(0) as usize;
            if !item_id.is_empty() {
                ensure_part(item_id, index, state);
            }
        }
        "item/reasoning/textDelta" => {
            let item_id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
            let delta = params.get("delta").and_then(Value::as_str).unwrap_or("");
            let index = params.get("contentIndex").and_then(Value::as_u64).unwrap_or(0) as usize;
            if !item_id.is_empty() && !delta.is_empty() {
                let key = format!("{item_id}:content");
                push_reasoning_delta(&key, index, delta, state, emit);
            }
        }
        "error" => {
            let message = params
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("Codex 返回错误")
                .to_string();
            // `willRetry` 表示服务端会自动重试，本轮仍然活着：只更新状态，不判失败
            if params.get("willRetry").and_then(Value::as_bool) == Some(true) {
                emit(AgentEvent::Status { label: message });
            } else {
                state.result_error = Some(message);
            }
        }
        "warning" => {
            if let Some(message) = params.get("message").and_then(Value::as_str) {
                crate::runtime_logs::warn("agent", format!("codex warning: {message}"));
            }
        }
        "turn/completed" => {
            state.saw_result = true;
            state.terminal = true;
            let status = params
                .pointer("/turn/status")
                .and_then(Value::as_str)
                .unwrap_or("completed");
            match status {
                "failed" => {
                    let message = params
                        .pointer("/turn/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("Codex 本轮失败")
                        .to_string();
                    state.result_error = Some(message);
                    emit(AgentEvent::Result {
                        subtype: "failed".to_string(),
                        is_error: true,
                        duration_ms: None,
                    });
                }
                "interrupted" => {
                    state.result_error = Some("Codex 本轮被中断".to_string());
                    emit(AgentEvent::Result {
                        subtype: "failed".to_string(),
                        is_error: true,
                        duration_ms: None,
                    });
                }
                _ => {
                    emit(AgentEvent::Result {
                        subtype: "success".to_string(),
                        is_error: false,
                        duration_ms: None,
                    });
                }
            }
        }
        _ => {}
    }
    Ok(())
}

/// 把一段回答文本增量并入完整文本并发出 `TextDelta`。
/// 不同 agentMessage item 之间若前一段没有以换行结束，补一个换行，避免粘成一句。
fn push_agent_text<F>(item_id: &str, chunk: &str, state: &mut State, emit: &F)
where
    F: Fn(AgentEvent),
{
    if chunk.is_empty() {
        return;
    }
    let already = state.message_emitted.get(item_id).copied().unwrap_or(0);
    let mut delta = chunk.to_string();
    if already == 0
        && !state.text.is_empty()
        && !state.last_message_ended_with_newline
        && !chunk.starts_with('\n')
    {
        delta.insert(0, '\n');
    }
    state
        .message_emitted
        .insert(item_id.to_string(), already + chunk.chars().count());
    state.last_message_ended_with_newline = chunk.ends_with('\n');
    state.text.push_str(&delta);
    emit(AgentEvent::TextDelta { delta });
}

/// `item/completed` 的 agentMessage：若 delta 已经覆盖全文则只补边界状态，否则补发缺失后缀。
fn handle_agent_message_completed<F>(item: &Value, state: &mut State, emit: &F)
where
    F: Fn(AgentEvent),
{
    let Some(item_id) = item.get("id").and_then(Value::as_str) else {
        return;
    };
    let full = item.get("text").and_then(Value::as_str).unwrap_or("");
    let already = state.message_emitted.get(item_id).copied().unwrap_or(0);
    let total = full.chars().count();
    if total > already {
        let suffix: String = full.chars().skip(already).collect();
        push_agent_text(item_id, &suffix, state, emit);
        return;
    }
    if total > 0 {
        state.last_message_ended_with_newline = full.ends_with('\n');
    }
}

fn ensure_part(key: &str, index: usize, state: &mut State) {
    let parts = state.reasoning_parts.entry(key.to_string()).or_default();
    while parts.len() <= index {
        parts.push(String::new());
    }
}

fn push_reasoning_delta<F>(key: &str, index: usize, delta: &str, state: &mut State, emit: &F)
where
    F: Fn(AgentEvent),
{
    {
        let parts = state.reasoning_parts.entry(key.to_string()).or_default();
        while parts.len() <= index {
            parts.push(String::new());
        }
        parts[index].push_str(delta);
    }
    flush_reasoning(key, state, emit);
}

/// 把某个 reasoning 分段（summary / content）的当前全文与已发字符数做差，只发新增后缀。
/// 不同 reasoning item 之间空一行。
fn flush_reasoning<F>(key: &str, state: &mut State, emit: &F)
where
    F: Fn(AgentEvent),
{
    let Some(parts) = state.reasoning_parts.get(key) else {
        return;
    };
    let full = parts.join("\n");
    let emitted = state.reasoning_emitted.get(key).copied().unwrap_or(0);
    let total = full.chars().count();
    if total <= emitted {
        return;
    }
    let suffix: String = full.chars().skip(emitted).collect();
    let delta = if emitted == 0 && state.reasoning_emitted_any {
        format!("\n\n{suffix}")
    } else {
        suffix
    };
    emit(AgentEvent::ThinkingDelta { delta });
    state.reasoning_emitted.insert(key.to_string(), total);
    state.reasoning_emitted_any = true;
}

/// `item/completed` 的 reasoning：以完成时的数组为准（只有更长时才替换，避免回退已发内容）。
fn handle_reasoning_completed<F>(item: &Value, state: &mut State, emit: &F)
where
    F: Fn(AgentEvent),
{
    let Some(item_id) = item.get("id").and_then(Value::as_str) else {
        return;
    };
    if let Some(summary) = string_array(item.get("summary")) {
        let existing = state
            .reasoning_parts
            .get(item_id)
            .map(|parts| parts.join("\n"))
            .unwrap_or_default();
        if summary.join("\n").chars().count() >= existing.chars().count() {
            state.reasoning_parts.insert(item_id.to_string(), summary);
        }
        flush_reasoning(item_id, state, emit);
    }
    let content_key = format!("{item_id}:content");
    if let Some(content) = string_array(item.get("content")) {
        let existing = state
            .reasoning_parts
            .get(&content_key)
            .map(|parts| parts.join("\n"))
            .unwrap_or_default();
        if content.join("\n").chars().count() >= existing.chars().count() {
            state.reasoning_parts.insert(content_key.clone(), content);
        }
        flush_reasoning(&content_key, state, emit);
    }
}

fn string_array(value: Option<&Value>) -> Option<Vec<String>> {
    let array = value?.as_array()?;
    Some(
        array
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
    )
}

/// `item/started` 时发出工具调用（命令 / 文件变更 / MCP / 网页搜索）。
/// 每个 id 只发一次，后面的 `item/completed` 负责补工具结果。
fn emit_item_tool_use<F>(item: &Value, cwd: &Path, tool_uses: &mut HashSet<String>, emit: &F)
where
    F: Fn(AgentEvent),
{
    let Some(item_type) = item.get("type").and_then(Value::as_str) else {
        return;
    };
    let item_id = item.get("id").and_then(Value::as_str).unwrap_or("");
    if item_id.is_empty() {
        return;
    }
    match item_type {
        "commandExecution" => {
            if tool_uses.insert(item_id.to_string()) {
                emit(AgentEvent::ToolUse {
                    id: item_id.to_string(),
                    name: "Bash".to_string(),
                    input: json!({
                        "command": item.get("command").and_then(Value::as_str).unwrap_or(""),
                    }),
                });
            }
        }
        "fileChange" => {
            for change in file_changes(item, cwd) {
                let id = format!("{item_id}#{}", change.path);
                if tool_uses.insert(id.clone()) {
                    emit(AgentEvent::ToolUse {
                        id,
                        name: change.name,
                        input: json!({ "file_path": change.path }),
                    });
                }
            }
        }
        "mcpToolCall" => {
            if let Some(name) = mcp_tool_name(item) {
                if tool_uses.insert(item_id.to_string()) {
                    emit(AgentEvent::ToolUse {
                        id: item_id.to_string(),
                        name,
                        input: item.get("arguments").cloned().unwrap_or(Value::Null),
                    });
                }
            }
        }
        "webSearch" => {
            if let Some(query) = web_search_query(item) {
                if tool_uses.insert(item_id.to_string()) {
                    emit(AgentEvent::ToolUse {
                        id: item_id.to_string(),
                        name: "web_search".to_string(),
                        input: json!({ "query": query }),
                    });
                }
            }
        }
        _ => {}
    }
}

/// `item/completed` 时补发工具结果（若 started 没到过，也先把工具调用补出来）。
fn emit_item_tool_completed<F>(item: &Value, cwd: &Path, tool_uses: &mut HashSet<String>, emit: &F)
where
    F: Fn(AgentEvent),
{
    let Some(item_type) = item.get("type").and_then(Value::as_str) else {
        return;
    };
    let item_id = item.get("id").and_then(Value::as_str).unwrap_or("");
    match item_type {
        "commandExecution" => {
            if item_id.is_empty() {
                return;
            }
            if tool_uses.insert(item_id.to_string()) {
                emit(AgentEvent::ToolUse {
                    id: item_id.to_string(),
                    name: "Bash".to_string(),
                    input: json!({
                        "command": item.get("command").and_then(Value::as_str).unwrap_or(""),
                    }),
                });
            }
            let output = item
                .get("aggregatedOutput")
                .and_then(Value::as_str)
                .unwrap_or("");
            let exit_code = item.get("exitCode").and_then(Value::as_i64);
            let is_error = exit_code.map(|code| code != 0).unwrap_or(false)
                || item.get("status").and_then(Value::as_str) == Some("failed");
            emit(AgentEvent::ToolResult {
                tool_use_id: item_id.to_string(),
                is_error,
                content: truncate_chars(output, MAX_TOOL_OUTPUT_CHARS),
            });
        }
        "fileChange" => {
            if item_id.is_empty() {
                return;
            }
            let is_error = item.get("status").and_then(Value::as_str) == Some("failed");
            for change in file_changes(item, cwd) {
                let id = format!("{item_id}#{}", change.path);
                if tool_uses.insert(id.clone()) {
                    emit(AgentEvent::ToolUse {
                        id: id.clone(),
                        name: change.name,
                        input: json!({ "file_path": change.path }),
                    });
                }
                emit(AgentEvent::ToolResult {
                    tool_use_id: id,
                    is_error,
                    content: String::new(),
                });
            }
        }
        "mcpToolCall" => {
            if item_id.is_empty() {
                return;
            }
            let Some(name) = mcp_tool_name(item) else {
                return;
            };
            if tool_uses.insert(item_id.to_string()) {
                emit(AgentEvent::ToolUse {
                    id: item_id.to_string(),
                    name,
                    input: item.get("arguments").cloned().unwrap_or(Value::Null),
                });
            }
            let error_message = item
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("");
            let is_error = item.get("status").and_then(Value::as_str) == Some("failed")
                || item.get("error").map(|e| !e.is_null()).unwrap_or(false);
            let content = if !error_message.is_empty() {
                error_message.to_string()
            } else {
                stringify_value(item.get("result").unwrap_or(&Value::Null))
            };
            emit(AgentEvent::ToolResult {
                tool_use_id: item_id.to_string(),
                is_error,
                content: truncate_chars(&content, MAX_TOOL_OUTPUT_CHARS),
            });
        }
        "webSearch" => {
            if item_id.is_empty() {
                return;
            }
            let Some(query) = web_search_query(item) else {
                return;
            };
            if tool_uses.insert(item_id.to_string()) {
                emit(AgentEvent::ToolUse {
                    id: item_id.to_string(),
                    name: "web_search".to_string(),
                    input: json!({ "query": query }),
                });
            }
            emit(AgentEvent::ToolResult {
                tool_use_id: item_id.to_string(),
                is_error: false,
                content: String::new(),
            });
        }
        _ => {}
    }
}

fn web_search_query(item: &Value) -> Option<String> {
    let query = item.get("query").and_then(Value::as_str).unwrap_or("");
    let is_search = item
        .pointer("/action/type")
        .and_then(Value::as_str)
        .map(|kind| kind == "search")
        .unwrap_or(true);
    if !is_search || query.is_empty() {
        return None;
    }
    Some(query.to_string())
}

struct FileChange {
    name: String,
    path: String,
}

/// 解析 `fileChange` item 的 `changes`：`add` → Write，`update` → Edit；未知类型跳过。
/// app-server 的 `kind` 是对象（`{"type":"add"}`），也兼容字符串形式；相对路径解析到工作目录。
fn file_changes(item: &Value, cwd: &Path) -> Vec<FileChange> {
    let Some(changes) = item.get("changes").and_then(Value::as_array) else {
        return Vec::new();
    };
    changes
        .iter()
        .filter_map(|change| {
            let path = change.get("path").and_then(Value::as_str)?;
            let kind = change
                .get("kind")
                .and_then(|kind| {
                    kind.as_str()
                        .or_else(|| kind.get("type").and_then(Value::as_str))
                })?;
            let name = match kind {
                "add" => "Write",
                "update" => "Edit",
                _ => return None,
            };
            let resolved = if Path::new(path).is_absolute() {
                path.to_string()
            } else {
                cwd.join(path).to_string_lossy().into_owned()
            };
            Some(FileChange {
                name: name.to_string(),
                path: resolved,
            })
        })
        .collect()
}

fn mcp_tool_name(item: &Value) -> Option<String> {
    let server = item.get("server").and_then(Value::as_str)?;
    let tool = item.get("tool").and_then(Value::as_str)?;
    if server.is_empty() || tool.is_empty() {
        return None;
    }
    Some(format!("mcp__{server}__{tool}"))
}

fn stringify_value(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::Mutex;

    /// 假 `codex app-server`：按握手顺序应答 initialize → thread/start|resume → turn/start，
    /// 然后推送流式 delta 与工具事件。请求原文写入 `requests_file` 供断言。
    fn fake_codex_script(dir: &Path, args_file: &Path, requests_file: &Path) -> PathBuf {
        let script = dir.join("fake-codex.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
emit() { printf '%s\n' "$1" >> "__REQUESTS_FILE__"; }
read -r l1; emit "$l1"
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"userAgent":"fake/0.155.1"}}'
read -r l2; emit "$l2"
read -r l3; emit "$l3"
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"thread-123"}}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"thread/started","params":{"thread":{"id":"thread-123"}}}'
read -r l4; emit "$l4"
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"turn":{"id":"turn-1","status":"inProgress","items":[]}}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"turn/started","params":{"threadId":"thread-123","turn":{"id":"turn-1","status":"inProgress","items":[]}}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/reasoning/summaryTextDelta","params":{"threadId":"thread-123","turnId":"turn-1","itemId":"r1","summaryIndex":0,"delta":"先想"}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/reasoning/summaryTextDelta","params":{"threadId":"thread-123","turnId":"turn-1","itemId":"r1","summaryIndex":0,"delta":"一下"}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-123","turnId":"turn-1","item":{"id":"r1","type":"reasoning","summary":["先想一下"],"content":[]}}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thread-123","turnId":"turn-1","item":{"id":"c1","type":"commandExecution","command":"echo hi","cwd":"__DIR__","status":"inProgress","commandActions":[]}}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-123","turnId":"turn-1","item":{"id":"c1","type":"commandExecution","command":"echo hi","cwd":"__DIR__","aggregatedOutput":"hi\n","exitCode":0,"status":"completed","commandActions":[]}}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-123","turnId":"turn-1","item":{"id":"f1","type":"fileChange","changes":[{"path":"index.html","kind":{"type":"add"},"diff":""}],"status":"completed"}}}'
printf '%s' '<h1>hi</h1>' > index.html
printf '%s\n' '{"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"threadId":"thread-123","turnId":"turn-1","itemId":"m1","delta":"你好"}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"threadId":"thread-123","turnId":"turn-1","itemId":"m1","delta":"，世界"}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-123","turnId":"turn-1","item":{"id":"m1","type":"agentMessage","text":"你好，世界"}}}'
printf '%s\n' '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-123","turn":{"id":"turn-1","status":"completed","items":[]}}}'
while IFS= read -r line; do
  case "$line" in
    *turn/interrupt*)
      emit "$line"
      printf '%s\n' '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-123","turn":{"id":"turn-1","status":"interrupted","items":[]}}}'
      ;;
  esac
done
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__REQUESTS_FILE__", &requests_file.display().to_string())
        .replace("__DIR__", &dir.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_codex_app_server_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-codex-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let args_file = std::env::temp_dir().join(format!("mainline-codex-args-{}.txt", std::process::id()));
        let requests_file =
            std::env::temp_dir().join(format!("mainline-codex-requests-{}.txt", std::process::id()));
        let script = fake_codex_script(&dir, &args_file, &requests_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &plan,
            &[],
            "test-system-prompt",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        // 会话 ID 来自 thread/start 返回的 thread.id
        assert_eq!(result.session_id.as_deref(), Some("thread-123"));

        // 参数：走 app-server，带沙箱与系统提示词
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.starts_with("app-server\n"), "args: {args}");
        assert!(args.contains("sandbox_mode=\"workspace-write\""), "args: {args}");
        assert!(args.contains("sandbox_workspace_write.network_access=true"), "args: {args}");
        assert!(args.contains("developer_instructions=\"test-system-prompt\""), "args: {args}");

        // 请求：initialize → initialized → thread/start → turn/start（提示词随 input 发送）
        let requests = std::fs::read_to_string(&requests_file).unwrap();
        let lines: Vec<Value> = requests
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect();
        assert_eq!(lines[0].get("method").and_then(Value::as_str), Some("initialize"));
        assert_eq!(lines[1].get("method").and_then(Value::as_str), Some("initialized"));
        assert_eq!(lines[2].get("method").and_then(Value::as_str), Some("thread/start"));
        assert_eq!(lines[2].pointer("/params/sandbox").and_then(Value::as_str), Some("workspace-write"));
        assert_eq!(lines[2].pointer("/params/approvalPolicy").and_then(Value::as_str), Some("never"));
        assert_eq!(lines[3].get("method").and_then(Value::as_str), Some("turn/start"));
        assert_eq!(
            lines[3].pointer("/params/input/0/text").and_then(Value::as_str),
            Some("打个招呼")
        );
        assert_eq!(lines[3].pointer("/params/summary").and_then(Value::as_str), Some("detailed"));

        let events = events.into_inner().unwrap();
        // 流式：思考与回答都按增量到达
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
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, .. } if name == "Bash")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { is_error: false, content, .. } if content == "hi\n")));
        assert!(events
            .iter()
            .any(|ev| matches!(ev, AgentEvent::ToolUse { name, input, .. } if name == "Write" && input["file_path"].as_str().unwrap().ends_with("index.html"))));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::Result { is_error: false, .. })));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&requests_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resumes_existing_thread() {
        let dir = std::env::temp_dir().join(format!("mainline-codex-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let args_file = std::env::temp_dir().join(format!("mainline-codex-rargs-{}.txt", std::process::id()));
        let requests_file =
            std::env::temp_dir().join(format!("mainline-codex-rrequests-{}.txt", std::process::id()));
        let script = fake_codex_script(&dir, &args_file, &requests_file);
        let plan = SessionPlan::Resume("thread-abc".into());
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "继续",
            &dir,
            &plan,
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(result.session_id.as_deref(), Some("thread-123"));
        let requests = std::fs::read_to_string(&requests_file).unwrap();
        let lines: Vec<Value> = requests
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect();
        assert_eq!(lines[2].get("method").and_then(Value::as_str), Some("thread/resume"));
        assert_eq!(lines[2].pointer("/params/threadId").and_then(Value::as_str), Some("thread-abc"));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&requests_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_args_translates_model_effort_and_add_dir() {
        let extra = vec![
            "--model".to_string(),
            "gpt-5.5".to_string(),
            "-c".to_string(),
            "model_reasoning_effort=\"high\"".to_string(),
            "--add-dir".to_string(),
            "/linked".to_string(),
        ];
        let parsed = build_args(&extra, "sys");
        assert_eq!(parsed.cli_args[0], "app-server");
        assert!(parsed.cli_args.contains(&"model=\"gpt-5.5\"".to_string()));
        assert!(parsed.cli_args.contains(&"model_reasoning_effort=\"high\"".to_string()));
        assert!(parsed.cli_args.contains(&"sandbox_workspace_write.writable_roots=[\"/linked\"]".to_string()));
        assert!(!parsed.cli_args.contains(&"--model".to_string()));
        assert!(!parsed.cli_args.contains(&"--add-dir".to_string()));
        assert_eq!(parsed.model.as_deref(), Some("gpt-5.5"));
        assert_eq!(parsed.effort.as_deref(), Some("high"));
    }

    #[test]
    fn build_args_escapes_multiline_system_prompt() {
        let parsed = build_args(&[], "第一行\n第二行 \"引号\" \\ 反斜杠");
        let value = parsed
            .cli_args
            .iter()
            .find(|arg| arg.starts_with("developer_instructions="))
            .expect("developer_instructions arg");
        // 结果应是合法 JSON/TOML 字符串字面量
        let encoded = value.trim_start_matches("developer_instructions=");
        let decoded: String = serde_json::from_str(encoded).unwrap();
        assert_eq!(decoded, "第一行\n第二行 \"引号\" \\ 反斜杠");
        assert!(!value.contains('\n'));
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let plan = SessionPlan::New("x".into());
        let err = run_stream_with_bin(
            "/nonexistent/codex-for-mainline-test",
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

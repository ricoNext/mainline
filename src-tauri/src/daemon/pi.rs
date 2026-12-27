//! Pi CLI（`pi`）适配：通过 `pi --mode rpc` 的 stdio JSONL RPC 协议跑一轮对话。
//!
//! 协议要点（Pi 1.x 实测）：
//! - 命令以一行 JSON 写入 stdin：`{id, type, ...params}`；响应为
//!   `{type:"response", id, success, data, error}`；
//! - 新会话用 `--session-id <fresh-uuid>` 启动，续传用 `--session <sessionFile|sessionId>`
//!   由 Pi 在进入 RPC 前校验会话（找不到会直接退出，便于上层回退新会话）；
//! - 启动后先查询 `get_state` 拿原生 `sessionFile`（绝对 `.jsonl` 路径），作为下一轮的续传句柄；
//! - 流式事件：`message_update` 里的 `text_delta` / `thinking_delta`，以及
//!   `tool_execution_start` / `tool_execution_end`；`agent_settled` 才是最终终态
//!   （`agent_end` 之后仍可能有自动重试/压缩/排队消息）；
//! - 系统提示词通过 `--append-system-prompt <临时文件>` 注入，不拼进用户消息；
//! - 工具结果 `result.content` 可以是字符串或 text 块数组；
//! - `extension_ui_request` 需要客户端回复 `extension_ui_response`，否则 Pi 会等待交互；
//! - Pi 在 `agent_settled` 之后进程仍保持运行：本轮结束后关闭 stdin，让它自然退出。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio_util::sync::CancellationToken;

use super::claude::{MAX_TOOL_OUTPUT_CHARS, diff_artifacts, kill_process_group, snapshot, truncate_chars};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 解析 Pi 可执行文件：`PI_BIN` 环境变量 → 合并搜索路径上的 `pi`。
pub fn pi_bin() -> String {
    executables::resolve_agent_bin("PI_BIN", &["pi"])
}

#[derive(Debug, Default, PartialEq, Eq)]
struct PiOptions {
    model: Option<String>,
    thinking: Option<String>,
}

/// 从通用 extra_args 解析模型与推理强度：Pi 使用 `--model` / `--thinking`，
/// 过滤掉 Pi 不支持的 `--add-dir`（链接目录说明已通过提示词提示带进用户消息）。
fn parse_extra_args(extra_args: &[String]) -> PiOptions {
    let mut options = PiOptions::default();
    let mut index = 0;
    while index < extra_args.len() {
        match extra_args[index].as_str() {
            "--model" | "-m" => {
                if let Some(value) = extra_args.get(index + 1) {
                    options.model = Some(value.clone());
                    index += 2;
                    continue;
                }
            }
            "--effort" | "--variant" | "--thinking" => {
                if let Some(value) = extra_args.get(index + 1) {
                    options.thinking = Some(value.clone());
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
    options
}

/// 组装 `pi --mode rpc` 启动参数：
/// 新建带 `--session-id`，续传带 `--session`，另加模型、思考档位与系统提示词文件。
fn build_args(
    session: &SessionPlan,
    extra_args: &[String],
    system_prompt_file: Option<&Path>,
) -> Vec<String> {
    let mut args = vec!["--mode".to_string(), "rpc".to_string()];
    match session {
        SessionPlan::New(id) => {
            args.push("--session-id".to_string());
            args.push(id.clone());
        }
        SessionPlan::Resume(id) => {
            args.push("--session".to_string());
            args.push(id.clone());
        }
    }
    let options = parse_extra_args(extra_args);
    if let Some(model) = options.model {
        args.push("--model".to_string());
        args.push(model);
    }
    if let Some(thinking) = options.thinking {
        args.push("--thinking".to_string());
        args.push(thinking);
    }
    if let Some(file) = system_prompt_file {
        args.push("--append-system-prompt".to_string());
        args.push(file.display().to_string());
    }
    args
}

/// 临时系统提示词文件：进程结束（包括取消/报错）时由 Drop 清理。
struct PromptFile(PathBuf);

impl Drop for PromptFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write_prompt_file(system_prompt: &str) -> Result<Option<PromptFile>, String> {
    if system_prompt.trim().is_empty() {
        return Ok(None);
    }
    let path = std::env::temp_dir().join(format!(
        "mainline-pi-system-{}.md",
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&path, system_prompt)
        .map_err(|err| format!("写入 Pi 系统提示词文件失败：{err}"))?;
    Ok(Some(PromptFile(path)))
}

fn rpc_error_text(raw: &Value) -> String {
    match raw.get("error") {
        Some(Value::String(text)) if !text.trim().is_empty() => text.clone(),
        Some(Value::Object(obj)) => obj
            .get("message")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Value::Object(obj.clone()).to_string()),
        Some(Value::Null) | None => "未知错误".to_string(),
        Some(other) => other.to_string(),
    }
}

async fn write_line(stdin: &mut Option<ChildStdin>, value: &Value) -> Result<(), String> {
    let Some(stdin) = stdin.as_mut() else {
        return Err("Pi stdin 已关闭".to_string());
    };
    let mut line = serde_json::to_string(value).map_err(|err| format!("序列化 RPC 消息失败：{err}"))?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|err| format!("写入 Pi stdin 失败：{err}"))?;
    stdin
        .flush()
        .await
        .map_err(|err| format!("刷新 Pi stdin 失败：{err}"))?;
    Ok(())
}

async fn send_command(
    stdin: &mut Option<ChildStdin>,
    next_id: &mut u64,
    command_type: &str,
    params: Value,
) -> Result<u64, String> {
    let id = *next_id;
    *next_id += 1;
    let mut object = Map::new();
    object.insert("id".to_string(), json!(id));
    object.insert("type".to_string(), json!(command_type));
    if let Value::Object(params) = params {
        for (key, value) in params {
            object.insert(key, value);
        }
    }
    write_line(stdin, &Value::Object(object)).await?;
    Ok(id)
}

/// 回复 Pi 的扩展 UI 请求，避免交互弹窗阻塞本轮。
async fn reply_extension_ui(stdin: &mut Option<ChildStdin>, raw: &Value) {
    let Some(id) = raw.get("id").cloned() else {
        return;
    };
    let method = raw.get("method").and_then(Value::as_str).unwrap_or("");
    if matches!(
        method,
        "setStatus" | "setWidget" | "notify" | "setTitle" | "set_editor_text"
    ) {
        return;
    }
    let mut response = Map::new();
    response.insert("type".to_string(), json!("extension_ui_response"));
    response.insert("id".to_string(), id);
    if method == "confirm" {
        response.insert("confirmed".to_string(), json!(true));
    } else if method == "select" {
        let options = raw
            .get("params")
            .and_then(|params| params.get("options"))
            .or_else(|| raw.get("options"))
            .and_then(Value::as_array);
        let first = options.and_then(|items| items.first());
        match first {
            Some(Value::String(text)) => {
                response.insert("value".to_string(), json!(text));
            }
            Some(Value::Object(item)) => {
                let value = item
                    .get("label")
                    .or_else(|| item.get("value"))
                    .cloned()
                    .unwrap_or_else(|| json!(""));
                response.insert("value".to_string(), value);
            }
            _ => {
                response.insert("cancelled".to_string(), json!(true));
            }
        }
    } else {
        response.insert("cancelled".to_string(), json!(true));
    }
    let _ = write_line(stdin, &Value::Object(response)).await;
}

/// 提取 Pi 工具结果文本（`result.content` 可以是字符串或 text 块数组）。
fn pi_tool_result_text(result: &Value) -> String {
    let content = result.get("content");
    let text = match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match item {
                Value::String(text) => text.clone(),
                Value::Object(obj) if obj.get("type").and_then(Value::as_str) == Some("text") => {
                    obj.get("text").and_then(Value::as_str).unwrap_or("").to_string()
                }
                other => other.to_string(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    truncate_chars(&text, MAX_TOOL_OUTPUT_CHARS)
}

fn pi_tool_name(raw: &str) -> String {
    let mapped = match raw {
        "bash" | "shell" | "terminal" | "exec" => "Bash",
        "read" | "read_file" => "Read",
        "write" | "write_file" => "Write",
        "edit" | "apply_patch" | "str_replace" => "Edit",
        "glob" | "find_files" => "Glob",
        "grep" | "search" => "Grep",
        "ls" | "list" => "LS",
        "web_fetch" | "webfetch" | "fetch" => "WebFetch",
        "web_search" | "websearch" => "WebSearch",
        other => other,
    };
    if mapped.trim().is_empty() {
        "Tool".to_string()
    } else {
        mapped.to_string()
    }
}

/// 从 `get_state` 响应里取会话句柄：优先 `sessionFile`（绝对路径），其次 `sessionId`。
fn state_session_id(frame: &Value) -> Option<String> {
    let data = frame.get("data")?;
    let pick = |key: &str| {
        data.get(key)
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .map(str::to_string)
    };
    pick("sessionFile").or_else(|| pick("sessionId"))
}

/// 流式跑一轮 Pi 对话：事件实时回调，结束时返回完整文本与产物路径；
/// `cancel` 被取消时发送 abort 并终止进程组，返回已生成的部分内容（`cancelled = true`）。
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
    let bin = pi_bin();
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
    let prompt_file = write_prompt_file(system_prompt)?;

    let mut cmd = Command::new(bin);
    executables::apply_child_env(&mut cmd, bin);
    super::browser_sessions::apply_env(&mut cmd, cwd);
    cmd.args(build_args(session, extra_args, prompt_file.as_ref().map(|file| file.0.as_path())))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等）。请确认已安装并登录 Pi（`pi`），或设置环境变量 PI_BIN 指向可执行文件绝对路径"
        )
    })?;
    let pid = child.id();

    emit(AgentEvent::Status {
        label: "running".to_string(),
    });

    let mut stdin = Some(
        child
            .stdin
            .take()
            .ok_or_else(|| "无法获取 CLI 的 stdin".to_string())?,
    );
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

    let started_at = Instant::now();
    let mut next_id = 1u64;
    let mut state_id: Option<u64> = None;
    let mut prompt_id: Option<u64> = None;
    let mut prompt_sent = false;
    let mut prompt_accepted = false;
    let mut ended = false;
    let mut fallback_deadline: Option<tokio::time::Instant> = None;
    let mut session_id: Option<String> = None;
    let mut text = String::new();
    let mut cancelled = false;
    let mut fatal: Option<String> = None;

    // 启动后先查询 get_state 拿到会话句柄，再发送提示词。
    match send_command(&mut stdin, &mut next_id, "get_state", json!({})).await {
        Ok(id) => state_id = Some(id),
        Err(err) => fatal = Some(err),
    }

    let mut lines = BufReader::new(stdout).lines();

    while fatal.is_none() {
        let next_line = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                cancelled = true;
                break;
            }
            _ = async {
                match fallback_deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            } => {
                // 老版本 Pi 可能没有 agent_settled：agent_end 后宽限一段时间视为结束
                ended = true;
                break;
            }
            line = lines.next_line() => match line {
                Ok(line) => line,
                Err(err) => {
                    fatal = Some(format!("读取 CLI 输出失败：{err}"));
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
        match frame.get("type").and_then(Value::as_str) {
            Some("extension_ui_request") => {
                reply_extension_ui(&mut stdin, &frame).await;
            }
            Some("response") => {
                let id = frame.get("id").and_then(Value::as_u64);
                let success = frame.get("success").and_then(Value::as_bool).unwrap_or(false);
                if state_id.is_some() && id == state_id {
                    state_id = None;
                    if success {
                        if let Some(found) = state_session_id(&frame) {
                            session_id = Some(found);
                        }
                    }
                    if !prompt_sent {
                        prompt_sent = true;
                        match send_command(
                            &mut stdin,
                            &mut next_id,
                            "prompt",
                            json!({ "message": message }),
                        )
                        .await
                        {
                            Ok(id) => prompt_id = Some(id),
                            Err(err) => {
                                fatal = Some(err);
                                break;
                            }
                        }
                    }
                } else if prompt_id.is_some() && id == prompt_id {
                    prompt_id = None;
                    if !success {
                        fatal = Some(format!("Pi 拒绝提示词：{}", rpc_error_text(&frame)));
                        break;
                    }
                    prompt_accepted = true;
                }
            }
            Some("agent_start") => {}
            Some("turn_start") => {}
            Some("turn_end") => {
                let stop_reason = frame
                    .pointer("/message/stopReason")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if stop_reason == "error" {
                    let detail = frame
                        .pointer("/message/errorMessage")
                        .and_then(Value::as_str)
                        .filter(|text| !text.trim().is_empty())
                        .unwrap_or("Pi 执行失败");
                    fatal = Some(detail.to_string());
                    break;
                }
            }
            Some("message_update") => {
                let Some(event) = frame.get("assistantMessageEvent") else {
                    continue;
                };
                let delta = event.get("delta").and_then(Value::as_str);
                match event.get("type").and_then(Value::as_str) {
                    Some("text_delta") => {
                        if let Some(delta) = delta.filter(|delta| !delta.is_empty()) {
                            text.push_str(delta);
                            emit(AgentEvent::TextDelta {
                                delta: delta.to_string(),
                            });
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(delta) = delta.filter(|delta| !delta.is_empty()) {
                            emit(AgentEvent::ThinkingDelta {
                                delta: delta.to_string(),
                            });
                        }
                    }
                    Some("error") => {
                        let detail = event
                            .get("reason")
                            .and_then(Value::as_str)
                            .filter(|value| !value.trim().is_empty())
                            .or_else(|| delta.filter(|value| !value.trim().is_empty()))
                            .unwrap_or("Pi 返回错误");
                        fatal = Some(detail.to_string());
                        break;
                    }
                    _ => {}
                }
            }
            Some("message_end") => {}
            Some("tool_execution_start") => {
                let raw_name = frame.get("toolName").and_then(Value::as_str).unwrap_or("");
                emit(AgentEvent::ToolUse {
                    id: frame
                        .get("toolCallId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    name: pi_tool_name(raw_name),
                    input: frame.get("args").cloned().unwrap_or(Value::Null),
                });
            }
            Some("tool_execution_end") => {
                let result = frame.get("result").cloned().unwrap_or(Value::Null);
                emit(AgentEvent::ToolResult {
                    tool_use_id: frame
                        .get("toolCallId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    is_error: frame.get("isError").and_then(Value::as_bool).unwrap_or(false),
                    content: pi_tool_result_text(&result),
                });
            }
            Some("tool_execution_update") | Some("message_start") => {}
            Some("extension_error") => {
                let detail = frame
                    .get("error")
                    .and_then(Value::as_str)
                    .filter(|text| !text.trim().is_empty())
                    .unwrap_or("Pi 扩展错误");
                fatal = Some(detail.to_string());
                break;
            }
            Some("auto_retry_start") => {
                fallback_deadline = None;
            }
            Some("auto_retry_end") => {
                if frame.get("success").and_then(Value::as_bool) == Some(false) {
                    let detail = frame
                        .get("finalError")
                        .and_then(Value::as_str)
                        .filter(|text| !text.trim().is_empty())
                        .unwrap_or("Pi 自动重试已用尽");
                    fatal = Some(detail.to_string());
                    break;
                }
            }
            Some("compaction_start") => {}
            Some("agent_end") => {
                // agent_end 不是终态：之后仍可能有自动重试/压缩/排队消息，等待 agent_settled。
                let will_retry = frame.get("willRetry").and_then(Value::as_bool).unwrap_or(false);
                if !will_retry {
                    fallback_deadline = Some(tokio::time::Instant::now() + Duration::from_secs(2));
                } else {
                    fallback_deadline = None;
                }
            }
            Some("agent_settled") => {
                ended = true;
                if prompt_accepted && prompt_id.is_none() && state_id.is_none() {
                    break;
                }
            }
            _ => {}
        }
    }

    if cancelled {
        // 发送 abort，短暂继续读取 stdout 等 agent_settled，让 session 文件落盘。
        if prompt_sent {
            let _ = send_command(&mut stdin, &mut next_id, "abort", json!({})).await;
        }
        let deadline = tokio::time::Instant::now() + Duration::from_millis(1_000);
        loop {
            let next_line = tokio::select! {
                _ = tokio::time::sleep_until(deadline) => None,
                line = lines.next_line() => Some(line),
            };
            let Some(next_line) = next_line else { break };
            let Ok(Some(line)) = next_line else { break };
            let Ok(frame) = serde_json::from_str::<Value>(line.trim()) else {
                continue;
            };
            if frame.get("type").and_then(Value::as_str) == Some("agent_settled") {
                break;
            }
        }
        drop(stdin.take());
        if tokio::time::timeout(Duration::from_millis(1_500), child.wait())
            .await
            .is_err()
        {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        drop(stderr_task);
        drop(prompt_file);
        let after = snapshot(cwd);
        return Ok(RunResult {
            content: text,
            artifact_paths: diff_artifacts(&before, &after),
            code: None,
            session_id,
            cancelled: true,
        });
    }

    if let Some(err) = fatal {
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        let stderr_tail = stderr_task.await.unwrap_or_default();
        drop(prompt_file);
        let tail_suffix = if stderr_tail.is_empty() {
            String::new()
        } else {
            format!("：{}", stderr_tail.join("\n"))
        };
        return Err(format!("{err}{tail_suffix}"));
    }

    if !ended {
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        let stderr_tail = stderr_task.await.unwrap_or_default();
        drop(prompt_file);
        let tail_suffix = if stderr_tail.is_empty() {
            String::new()
        } else {
            format!("：{}", stderr_tail.join("\n"))
        };
        return Err(format!("Pi 在完成前退出{tail_suffix}"));
    }

    // agent_settled 后 Pi 仍保持运行：关闭 stdin 让它自然退出；超时再终止进程组。
    drop(stdin.take());
    let status = match tokio::time::timeout(Duration::from_secs(5), child.wait()).await {
        Ok(Ok(status)) => Some(status),
        Ok(Err(_)) => None,
        Err(_) => {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
            None
        }
    };
    let stderr_tail = stderr_task.await.unwrap_or_default();
    drop(prompt_file);
    let tail_suffix = if stderr_tail.is_empty() {
        String::new()
    } else {
        format!("：{}", stderr_tail.join("\n"))
    };

    (emit)(AgentEvent::Result {
        subtype: "completed".to_string(),
        is_error: false,
        duration_ms: Some(started_at.elapsed().as_millis() as u64),
    });

    if text.trim().is_empty() {
        return Err(format!("CLI 没有返回文本内容{tail_suffix}"));
    }

    let after = snapshot(cwd);
    Ok(RunResult {
        content: text,
        artifact_paths: diff_artifacts(&before, &after),
        code: status.and_then(|status| status.code()),
        session_id,
        cancelled: false,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Mutex;

    fn fake_pi_script(
        dir: &Path,
        args_file: &Path,
        stdin_file: &Path,
        rules_file: &Path,
    ) -> std::path::PathBuf {
        let script = dir.join("fake-pi.sh");
        let ui_file = format!("{}.ui", args_file.display());
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
prev=""
for arg in "$@"; do
  if [ "$prev" = "--append-system-prompt" ]; then
    if [ -f "$arg" ]; then cat "$arg" > "__RULES_FILE__"; fi
  fi
  prev="$arg"
done
IFS= read -r state_line || true
STATE_ID=$(printf '%s' "$state_line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
printf '%s\n' "{\"type\":\"response\",\"id\":$STATE_ID,\"success\":true,\"data\":{\"sessionFile\":\"__SESSION_FILE__\"}}"
IFS= read -r line || true
printf '%s' "$line" > "__STDIN_FILE__"
PROMPT_ID=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
printf '%s\n' "{\"type\":\"response\",\"id\":$PROMPT_ID,\"success\":true,\"data\":{\"disposition\":\"started\"}}"
printf '%s\n' '{"type":"agent_start"}'
printf '%s\n' '{"type":"turn_start"}'
printf '%s\n' '{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"先想"}}'
printf '%s\n' '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"你好"}}'
printf '%s\n' '{"type":"extension_ui_request","id":"ui-1","method":"confirm","title":"继续？"}'
IFS= read -r ui_response || true
printf '%s\n' "$ui_response" > "__UI_FILE__"
printf '%s\n' '{"type":"tool_execution_start","toolCallId":"call_1","toolName":"bash","args":{"command":"echo hi"}}'
printf '%s\n' '{"type":"tool_execution_end","toolCallId":"call_1","toolName":"bash","result":{"content":[{"type":"text","text":"hi\n"}]},"isError":false}'
printf '%s\n' '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"，世界"}}'
printf '%s\n' '<h1>hi</h1>' > index.html
printf '%s\n' '{"type":"tool_execution_start","toolCallId":"call_2","toolName":"write","args":{"path":"index.html"}}'
printf '%s\n' '{"type":"tool_execution_end","toolCallId":"call_2","toolName":"write","result":{"content":"written"},"isError":false}'
printf '%s\n' '{"type":"turn_end","message":{"stopReason":"stop"}}'
printf '%s\n' '{"type":"agent_end"}'
printf '%s\n' '{"type":"agent_settled"}'
"#;
        let body = body
            .replace("__ARGS_FILE__", &args_file.display().to_string())
            .replace("__STDIN_FILE__", &stdin_file.display().to_string())
            .replace("__RULES_FILE__", &rules_file.display().to_string())
            .replace("__UI_FILE__", &ui_file)
            .replace(
                "__SESSION_FILE__",
                &dir.join("session.jsonl").display().to_string(),
            );
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_pi_rpc_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-pi-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = uuid::Uuid::new_v4();
        let args_file = std::env::temp_dir().join(format!("mainline-pi-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-pi-stdin-{suffix}.txt"));
        let rules_file = std::env::temp_dir().join(format!("mainline-pi-rules-{suffix}.txt"));
        let script = fake_pi_script(&dir, &args_file, &stdin_file, &rules_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &plan,
            &[
                "--model".to_string(),
                "anthropic/claude-sonnet-4-5".to_string(),
                "--effort".to_string(),
                "high".to_string(),
                "--add-dir".to_string(),
                "/tmp/other".to_string(),
            ],
            "系统提示",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        assert_eq!(
            result.session_id.as_deref(),
            Some(dir.join("session.jsonl").to_str().unwrap())
        );
        assert!(!result.cancelled);

        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.starts_with("--mode\nrpc\n--session-id\n11111111-2222-3333-4444-555555555555\n"), "args: {args}");
        assert!(args.contains("--model\nanthropic/claude-sonnet-4-5"), "args: {args}");
        assert!(args.contains("--thinking\nhigh"), "args: {args}");
        assert!(args.contains("--append-system-prompt\n"), "args: {args}");
        assert!(!args.contains("--add-dir"), "args: {args}");
        assert!(!args.contains("--effort"), "args: {args}");
        // 系统提示词通过 --append-system-prompt 临时文件传给 Pi，并在结束后清理
        assert_eq!(std::fs::read_to_string(&rules_file).unwrap(), "系统提示");
        let prompt_arg = args
            .lines()
            .position(|line| line == "--append-system-prompt")
            .and_then(|index| args.lines().nth(index + 1))
            .unwrap();
        assert!(!Path::new(prompt_arg).exists(), "Pi 系统提示词文件未清理：{prompt_arg}");

        let prompt_line: Value =
            serde_json::from_str(&std::fs::read_to_string(&stdin_file).unwrap()).unwrap();
        assert_eq!(prompt_line["type"], "prompt");
        assert_eq!(prompt_line["message"], "打个招呼");

        let ui_file = format!("{}.ui", args_file.display());
        let ui_response = std::fs::read_to_string(&ui_file).unwrap();
        assert!(ui_response.contains("extension_ui_response"));
        assert!(ui_response.contains("confirmed"));

        let events = events.into_inner().unwrap();
        assert!(events.contains(&AgentEvent::ThinkingDelta { delta: "先想".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "你好".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "，世界".into() }));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { id, name, input } if id == "call_1" && name == "Bash" && input["command"] == "echo hi")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { tool_use_id, is_error: false, content } if tool_use_id == "call_1" && content == "hi\n")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { id, name, .. } if id == "call_2" && name == "Write")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::Result { subtype, is_error: false, .. } if subtype == "completed")));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_file(&rules_file);
        let _ = std::fs::remove_file(&ui_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resumes_pi_session_with_session_flag() {
        let dir = std::env::temp_dir().join(format!("mainline-pi-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = uuid::Uuid::new_v4();
        let args_file = std::env::temp_dir().join(format!("mainline-pi-resume-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-pi-resume-stdin-{suffix}.txt"));
        let rules_file = std::env::temp_dir().join(format!("mainline-pi-resume-rules-{suffix}.txt"));
        let script = fake_pi_script(&dir, &args_file, &stdin_file, &rules_file);
        let stored = "/tmp/mainline-pi-existing-session.jsonl".to_string();

        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "继续",
            &dir,
            &SessionPlan::Resume(stored.clone()),
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(result.content, "你好，世界");
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--session\n"), "args: {args}");
        assert!(args.contains(&stored), "args: {args}");
        assert!(!args.contains("--session-id"), "args: {args}");
        let prompt_line: Value =
            serde_json::from_str(&std::fs::read_to_string(&stdin_file).unwrap()).unwrap();
        assert_eq!(prompt_line["type"], "prompt");
        assert_eq!(prompt_line["message"], "继续");

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_file(&rules_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_prompt_rejection() {
        let dir = std::env::temp_dir().join(format!("mainline-pi-reject-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("reject-pi.sh");
        let body = r#"#!/usr/bin/env bash
IFS= read -r state_line || true
STATE_ID=$(printf '%s' "$state_line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
printf '%s\n' "{\"type\":\"response\",\"id\":$STATE_ID,\"success\":true,\"data\":{\"sessionFile\":\"pi-reject-session\"}}"
IFS= read -r line || true
PROMPT_ID=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
printf '%s\n' "{\"type\":\"response\",\"id\":$PROMPT_ID,\"success\":false,\"error\":\"not logged in\"}"
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let err = run_stream_with_bin(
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
        assert!(err.contains("Pi 拒绝提示词"), "unexpected error: {err}");
        assert!(err.contains("not logged in"), "unexpected error: {err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_keeps_partial_text_and_exits_promptly() {
        let dir = std::env::temp_dir().join(format!("mainline-pi-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("slow-pi.sh");
        let body = r#"#!/usr/bin/env bash
IFS= read -r state_line || true
STATE_ID=$(printf '%s' "$state_line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
printf '%s\n' "{\"type\":\"response\",\"id\":$STATE_ID,\"success\":true,\"data\":{\"sessionFile\":\"pi-cancel-session\"}}"
IFS= read -r line || true
PROMPT_ID=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
printf '%s\n' "{\"type\":\"response\",\"id\":$PROMPT_ID,\"success\":true}"
printf '%s\n' '{"type":"agent_start"}'
printf '%s\n' '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"停止前"}}'
sleep 30
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let token = CancellationToken::new();
        let started = Instant::now();
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "hi",
            &dir,
            &SessionPlan::New("ignored".into()),
            &[],
            "",
            &|ev| {
                if matches!(ev, AgentEvent::TextDelta { .. }) {
                    token.cancel();
                }
            },
            &token,
        )
        .await
        .unwrap();
        assert!(result.cancelled);
        assert_eq!(result.content, "停止前");
        assert_eq!(result.session_id.as_deref(), Some("pi-cancel-session"));
        assert_eq!(result.code, None);
        assert!(started.elapsed() < Duration::from_secs(10));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let err = run_stream_with_bin(
            "/nonexistent/pi-for-mainline-test",
            "hi",
            &dir,
            &SessionPlan::New("x".into()),
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("启动"), "unexpected error: {err}");
        assert!(err.contains("PI_BIN"), "unexpected error: {err}");
    }

    #[test]
    fn build_args_maps_model_thinking_session_and_skips_add_dir() {
        let args = build_args(
            &SessionPlan::New("session-uuid".into()),
            &[
                "--model".into(),
                "openai/gpt-5".into(),
                "--effort".into(),
                "medium".into(),
                "--add-dir".into(),
                "/tmp/x".into(),
            ],
            None,
        );
        assert_eq!(
            args,
            vec![
                "--mode",
                "rpc",
                "--session-id",
                "session-uuid",
                "--model",
                "openai/gpt-5",
                "--thinking",
                "medium"
            ]
        );
        let resume = build_args(&SessionPlan::Resume("/tmp/s.jsonl".into()), &[], None);
        assert_eq!(
            resume,
            vec!["--mode", "rpc", "--session", "/tmp/s.jsonl"]
        );
    }
}

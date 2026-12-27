//! DeepSeek Harness（`dsh --profile open-design --stdio`）适配：
//! 通过 profile 的 stdio JSONL 协议（generation 1）跑一轮对话。
//!
//! 协议要点：
//! - 进程启动后先输出一条 `ready` 帧，随后 host 发送 `execute` 命令；
//! - 运行中出现 `session`（返回/确认会话 ID 与是否续传）、`thinking`、`text`、
//!   `tool_call`、`tool_result`、`usage` 帧，最后以 `result`（completed / cancelled / failed）收尾；
//! - 续传携带 `resume_session_id`；被拒绝时 `result.resume_rejected` 为 true，由上层换新会话重试；
//! - 模型用 `{ provider, id }`（来自 `provider/model`），推理强度走 `reasoning_effort`；
//! - 没有独立的系统提示词字段：把稳定的系统提示词拼在本轮 prompt 之前；
//! - 用户停止时发送 `cancel` 命令，短暂等待后仍未退出再终止进程组。

use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::claude::{MAX_TOOL_OUTPUT_CHARS, diff_artifacts, kill_process_group, snapshot, truncate_chars};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 解析 DeepSeek Harness 可执行文件：`DSH_BIN` 环境变量 → 合并搜索路径上的 `dsh`。
pub fn dsh_bin() -> String {
    executables::resolve_agent_bin("DSH_BIN", &["dsh"])
}

/// profile 名称（由官方 `dsh` 加载的 OpenDesign 协议 profile）。
pub const PROFILE_NAME: &str = "open-design";

/// 模型目录探测参数：`dsh --profile open-design --models`。
pub fn models_args() -> [&'static str; 3] {
    ["--profile", PROFILE_NAME, "--models"]
}

/// 组装 `dsh --profile open-design --stdio` 参数。
pub fn build_args() -> Vec<String> {
    ["--profile", PROFILE_NAME, "--stdio"]
        .iter()
        .map(|arg| arg.to_string())
        .collect()
}

/// 从 `catalog::cli_args` 生成的额外参数中解析模型与推理强度。
#[derive(Debug, Default, PartialEq, Eq)]
struct RunConfig {
    model: Option<(String, String)>,
    effort: Option<String>,
}

fn parse_extra_args(extra_args: &[String]) -> Result<RunConfig, String> {
    let mut config = RunConfig::default();
    let mut index = 0;
    while index < extra_args.len() {
        match extra_args[index].as_str() {
            "--model" | "-m" => {
                let Some(value) = extra_args.get(index + 1) else {
                    return Err("缺少 --model 的值".to_string());
                };
                let value = value.trim();
                let Some((provider, id)) = value.split_once('/') else {
                    return Err(format!(
                        "DeepSeek Harness 模型必须使用 provider/model 格式：{value}"
                    ));
                };
                if provider.is_empty() || id.is_empty() {
                    return Err(format!(
                        "DeepSeek Harness 模型必须使用 provider/model 格式：{value}"
                    ));
                }
                config.model = Some((provider.to_string(), id.to_string()));
                index += 2;
                continue;
            }
            "--effort" | "--reasoning-effort" | "--variant" => {
                let Some(value) = extra_args.get(index + 1) else {
                    return Err(format!("缺少 {} 的值", extra_args[index]));
                };
                config.effort = Some(value.trim().to_string());
                index += 2;
                continue;
            }
            "--add-dir" => {
                index += 2;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    Ok(config)
}

fn compose_prompt(system_prompt: &str, message: &str) -> String {
    if system_prompt.trim().is_empty() {
        message.to_string()
    } else {
        format!("{system_prompt}\n\n{message}")
    }
}

/// 流式跑一轮 DeepSeek Harness 对话：事件实时回调，结束时返回完整文本与产物路径；
/// `cancel` 被取消时发送 cancel 命令并终止进程组，返回已生成的部分内容（`cancelled = true`）。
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
    let bin = dsh_bin();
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

async fn write_command(
    stdin: &mut Option<tokio::process::ChildStdin>,
    command: &Value,
) -> Result<(), String> {
    let Some(stdin) = stdin.as_mut() else {
        return Err("CLI stdin 已关闭".to_string());
    };
    let mut line = serde_json::to_string(command)
        .map_err(|err| format!("序列化命令失败：{err}"))?;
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

fn tool_input(arguments: &str) -> Value {
    serde_json::from_str::<Value>(arguments)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({ "raw": arguments }))
}

fn error_detail(frame: &Value) -> Option<String> {
    let error = frame.get("error")?;
    let message = error.get("message").and_then(Value::as_str).unwrap_or("").trim();
    let code = error.get("code").and_then(Value::as_str).unwrap_or("").trim();
    match (code.is_empty(), message.is_empty()) {
        (false, false) => Some(format!("{message}（{code}）")),
        (false, true) => Some(code.to_string()),
        (true, false) => Some(message.to_string()),
        (true, true) => None,
    }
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
    let config = parse_extra_args(extra_args)?;
    let resume_session_id = match session {
        SessionPlan::Resume(id) => Some(id.clone()),
        SessionPlan::New(_) => None,
    };
    let prompt = compose_prompt(system_prompt, message);
    let request_id = format!("mainline-{}", uuid::Uuid::new_v4());

    let mut cmd = Command::new(bin);
    executables::apply_child_env(&mut cmd, bin);
    super::browser_sessions::apply_env(&mut cmd, cwd);
    cmd.args(build_args())
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等）。请确认已安装 DeepSeek Harness 并准备好 `{PROFILE_NAME}` profile，或设置环境变量 DSH_BIN 指向可执行文件绝对路径"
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
    let mut lines = BufReader::new(stdout).lines();
    let mut ready = false;
    let mut session_id: Option<String> = None;
    let mut text = String::new();
    let mut saw_text = false;
    let mut result_output: Option<String> = None;
    let mut result_status: Option<String> = None;
    let mut result_is_failed = false;
    let mut cancelled = false;
    let mut failed: Option<String> = None;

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
                    failed = Some(format!("读取 CLI 输出失败：{err}"));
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
            failed = Some("DeepSeek Harness profile 输出了非法 JSON 帧".to_string());
            break;
        };
        if frame.get("v").and_then(Value::as_u64) != Some(1) {
            failed = Some("DeepSeek Harness profile 协议版本不兼容（需要 v = 1）".to_string());
            break;
        }
        let frame_type = frame.get("type").and_then(Value::as_str).unwrap_or("");
        if !ready {
            if frame_type != "ready" {
                failed = Some(format!(
                    "DeepSeek Harness profile 首帧不是 ready（收到 {frame_type}）"
                ));
                break;
            }
            if frame.get("runtime").and_then(Value::as_str) != Some(PROFILE_NAME) {
                failed = Some("DeepSeek Harness profile 的 runtime 不是 open-design".to_string());
                break;
            }
            ready = true;
            let mut command = json!({
                "v": 1,
                "type": "execute",
                "request_id": request_id,
                "cwd": cwd.display().to_string(),
                "prompt": prompt,
                "mcp_servers": [],
            });
            if let Some(id) = &resume_session_id {
                command["resume_session_id"] = json!(id);
            }
            if let Some((provider, id)) = &config.model {
                command["model"] = json!({ "provider": provider, "id": id });
            }
            if let Some(effort) = &config.effort {
                command["reasoning_effort"] = json!(effort);
            }
            if let Err(err) = write_command(&mut stdin, &command).await {
                failed = Some(err);
                break;
            }
            continue;
        }

        if let Some(rid) = frame.get("request_id").and_then(Value::as_str) {
            if !rid.is_empty() && rid != request_id {
                continue;
            }
        }

        match frame_type {
            "session" => {
                if session_id.is_some() {
                    failed = Some("DeepSeek Harness profile 返回了多个 session 帧".to_string());
                    break;
                }
                let id = frame.get("session_id").and_then(Value::as_str).unwrap_or("");
                let resumed = frame.get("resumed").and_then(Value::as_bool).unwrap_or(false);
                if id.is_empty() {
                    failed = Some("DeepSeek Harness profile 的 session 帧缺少会话 ID".to_string());
                    break;
                }
                if let Some(expected) = &resume_session_id {
                    if !resumed || id != expected {
                        failed = Some(format!("DeepSeek Harness profile 续传到了错误的会话：{id}"));
                        break;
                    }
                } else if resumed {
                    failed = Some("DeepSeek Harness profile 意外续传了已有会话".to_string());
                    break;
                }
                session_id = Some(id.to_string());
            }
            "thinking" => {
                if let Some(content) = frame.get("content").and_then(Value::as_str) {
                    if !content.is_empty() {
                        emit(AgentEvent::ThinkingDelta {
                            delta: content.to_string(),
                        });
                    }
                }
            }
            "text" => {
                if let Some(content) = frame.get("content").and_then(Value::as_str) {
                    if !content.is_empty() {
                        text.push_str(content);
                        saw_text = true;
                        emit(AgentEvent::TextDelta {
                            delta: content.to_string(),
                        });
                    }
                }
            }
            "tool_call" => {
                let call_id = frame.get("call_id").and_then(Value::as_str).unwrap_or("");
                let raw_name = frame.get("name").and_then(Value::as_str).unwrap_or("");
                let arguments = frame.get("arguments").and_then(Value::as_str).unwrap_or("");
                emit(AgentEvent::ToolUse {
                    id: call_id.to_string(),
                    name: if raw_name.trim().is_empty() { "Tool".to_string() } else { raw_name.to_string() },
                    input: tool_input(arguments),
                });
            }
            "tool_result" => {
                let call_id = frame.get("call_id").and_then(Value::as_str).unwrap_or("");
                let output = frame.get("output").and_then(Value::as_str).unwrap_or("");
                emit(AgentEvent::ToolResult {
                    tool_use_id: call_id.to_string(),
                    is_error: frame.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                    content: truncate_chars(output, MAX_TOOL_OUTPUT_CHARS),
                });
            }
            "usage" => {}
            "protocol_error" => {
                let detail = frame.get("message").and_then(Value::as_str).unwrap_or("");
                let code = frame.get("code").and_then(Value::as_str).unwrap_or("");
                let detail = if !detail.is_empty() { detail } else { code };
                failed = Some(format!("DeepSeek Harness profile 协议错误：{detail}"));
                break;
            }
            "result" => {
                let status = frame.get("status").and_then(Value::as_str).unwrap_or("");
                let status_id = frame.get("session_id").and_then(Value::as_str).unwrap_or("");
                let resume_rejected = frame
                    .get("resume_rejected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let elapsed = started_at.elapsed().as_millis() as u64;
                emit(AgentEvent::Result {
                    subtype: status.to_string(),
                    is_error: status != "completed",
                    duration_ms: Some(elapsed),
                });
                result_status = Some(status.to_string());
                result_output = frame
                    .get("output")
                    .and_then(Value::as_str)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string);

                if resume_rejected {
                    if let Some(expected) = &resume_session_id {
                        if !status_id.is_empty() && status_id != expected {
                            failed = Some(format!(
                                "DeepSeek Harness profile 拒绝了错误的会话续传：{status_id}"
                            ));
                            break;
                        }
                    }
                    let detail = error_detail(&frame)
                        .unwrap_or_else(|| "profile 拒绝了续传请求".to_string());
                    failed = Some(format!("无法续传 DeepSeek Harness 会话：{detail}"));
                    break;
                }
                if session_id.is_none() && status == "failed" {
                    failed = Some(format!(
                        "DeepSeek Harness 执行失败：{}",
                        error_detail(&frame).unwrap_or_else(|| "无法建立会话".to_string())
                    ));
                    break;
                }
                let Some(id) = &session_id else {
                    failed = Some("DeepSeek Harness profile 未建立会话就返回了结果".to_string());
                    break;
                };
                if !status_id.is_empty() && status_id != id {
                    failed = Some(format!(
                        "DeepSeek Harness profile 的结果帧会话 ID 不一致：{status_id}"
                    ));
                    break;
                }
                if status == "failed" {
                    result_is_failed = true;
                    failed = Some(format!(
                        "DeepSeek Harness 执行失败：{}",
                        error_detail(&frame).unwrap_or_else(|| "未知错误".to_string())
                    ));
                    break;
                }
                if status == "cancelled" {
                    failed = Some("DeepSeek Harness 在未请求取消的情况下中止了本轮".to_string());
                    break;
                }
                if status != "completed" {
                    failed = Some(format!("DeepSeek Harness 返回未知状态：{status}"));
                    break;
                }
                break;
            }
            other => {
                failed = Some(format!("DeepSeek Harness profile 返回了未知帧类型：{other}"));
                break;
            }
        }
    }

    if cancelled {
        // 先发 cancel 命令，给 profile 短暂时间优雅收尾；仍未退出再终止整个进程组。
        if ready {
            let _ = write_command(
                &mut stdin,
                &json!({ "v": 1, "type": "cancel", "request_id": request_id }),
            )
            .await;
        }
        drop(stdin.take());
        if tokio::time::timeout(Duration::from_millis(800), child.wait())
            .await
            .is_err()
        {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        drop(stderr_task);
        let after = snapshot(cwd);
        return Ok(RunResult {
            content: if saw_text {
                text
            } else {
                result_output.unwrap_or(text)
            },
            artifact_paths: diff_artifacts(&before, &after),
            code: None,
            session_id,
            cancelled: true,
        });
    }

    if let Some(err) = failed {
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        let stderr_tail = stderr_task.await.unwrap_or_default();
        let tail_suffix = if stderr_tail.is_empty() {
            String::new()
        } else {
            format!("：{}", stderr_tail.join("\n"))
        };
        return Err(format!("{err}{tail_suffix}"));
    }

    if result_status.is_none() {
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        let stderr_tail = stderr_task.await.unwrap_or_default();
        let tail_suffix = if stderr_tail.is_empty() {
            String::new()
        } else {
            format!("：{}", stderr_tail.join("\n"))
        };
        return Err(format!("CLI 没有返回 result 帧{tail_suffix}"));
    }

    // 完成后关闭 stdin（EOF），等待进程自然退出；超时则终止进程组。
    drop(stdin.take());
    let status = match tokio::time::timeout(Duration::from_secs(5), child.wait()).await {
        Ok(Ok(status)) => status,
        Ok(Err(err)) => return Err(format!("等待 CLI 退出失败：{err}")),
        Err(_) => {
            kill_process_group(pid);
            let _ = child.start_kill();
            child
                .wait()
                .await
                .map_err(|err| format!("等待 CLI 退出失败：{err}"))?
        }
    };
    let stderr_tail = stderr_task.await.unwrap_or_default();
    let tail_suffix = if stderr_tail.is_empty() {
        String::new()
    } else {
        format!("：{}", stderr_tail.join("\n"))
    };
    let content = if saw_text {
        text
    } else {
        result_output.unwrap_or(text)
    };
    if !status.success() && !result_is_failed {
        let code = status
            .code()
            .map(|code| code.to_string())
            .unwrap_or_else(|| "unknown".to_string());
        return Err(format!("CLI 执行失败（退出码 {code}）{tail_suffix}"));
    }
    if content.trim().is_empty() {
        return Err(format!("CLI 没有返回文本内容{tail_suffix}"));
    }
    let after = snapshot(cwd);
    Ok(RunResult {
        content,
        artifact_paths: diff_artifacts(&before, &after),
        code: status.code(),
        session_id,
        cancelled: false,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Mutex;

    fn fake_dsh_script(dir: &Path, args_file: &Path, stdin_file: &Path) -> std::path::PathBuf {
        let script = dir.join("fake-dsh.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
printf '%s\n' '{"v":1,"type":"ready","runtime":"open-design","protocol_version":1,"plugin_version":"1.0.0","capabilities":{"session_resume":true,"session_cancel":true,"structured_events":true}}'
IFS= read -r line || true
printf '%s' "$line" > "__STDIN_FILE__"
REQUEST_ID=$(sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p' "__STDIN_FILE__")
printf '%s\n' "{\"v\":1,\"type\":\"session\",\"request_id\":\"$REQUEST_ID\",\"session_id\":\"dsh-session-1\",\"resumed\":false}"
printf '%s\n' "{\"v\":1,\"type\":\"thinking\",\"request_id\":\"$REQUEST_ID\",\"content\":\"先想\"}"
printf '%s\n' "{\"v\":1,\"type\":\"text\",\"request_id\":\"$REQUEST_ID\",\"content\":\"你好，\"}"
printf '%s\n' "{\"v\":1,\"type\":\"tool_call\",\"request_id\":\"$REQUEST_ID\",\"call_id\":\"call_1\",\"name\":\"write_file\",\"arguments\":\"{\\\"path\\\":\\\"index.html\\\"}\"}"
printf '%s\n' '<h1>hi</h1>' > index.html
printf '%s\n' "{\"v\":1,\"type\":\"tool_result\",\"request_id\":\"$REQUEST_ID\",\"call_id\":\"call_1\",\"name\":\"write_file\",\"output\":\"written\",\"is_error\":false}"
printf '%s\n' "{\"v\":1,\"type\":\"text\",\"request_id\":\"$REQUEST_ID\",\"content\":\"世界\"}"
printf '%s\n' "{\"v\":1,\"type\":\"result\",\"request_id\":\"$REQUEST_ID\",\"status\":\"completed\",\"session_id\":\"dsh-session-1\",\"output\":\"你好，世界\",\"resume_rejected\":false}"
"#;
        let body = body
            .replace("__ARGS_FILE__", &args_file.display().to_string())
            .replace("__STDIN_FILE__", &stdin_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_dsh_profile_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-dsh-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = uuid::Uuid::new_v4();
        let args_file = std::env::temp_dir().join(format!("mainline-dsh-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-dsh-stdin-{suffix}.txt"));
        let script = fake_dsh_script(&dir, &args_file, &stdin_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &SessionPlan::New("ignored-id".into()),
            &[
                "--model".to_string(),
                "deepseek/deepseek-v4".to_string(),
                "--effort".to_string(),
                "high".to_string(),
            ],
            "系统提示",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        assert_eq!(result.session_id.as_deref(), Some("dsh-session-1"));
        assert!(!result.cancelled);
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert_eq!(args.trim(), "--profile\nopen-design\n--stdio");
        let execute: Value = serde_json::from_str(&std::fs::read_to_string(&stdin_file).unwrap()).unwrap();
        assert_eq!(execute["type"], "execute");
        assert_eq!(execute["cwd"], dir.display().to_string());
        assert_eq!(execute["prompt"], "系统提示\n\n打个招呼");
        assert_eq!(execute["model"], json!({"provider": "deepseek", "id": "deepseek-v4"}));
        assert_eq!(execute["reasoning_effort"], "high");
        assert!(execute.get("resume_session_id").is_none());
        assert_eq!(execute["mcp_servers"], json!([]));

        let events = events.into_inner().unwrap();
        assert!(events.contains(&AgentEvent::ThinkingDelta { delta: "先想".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "你好，".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "世界".into() }));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { id, name, input } if id == "call_1" && name == "write_file" && input["path"] == "index.html")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { tool_use_id, is_error: false, content } if tool_use_id == "call_1" && content == "written")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::Result { subtype, is_error: false, .. } if subtype == "completed")));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resumes_with_versioned_session_id() {
        let dir = std::env::temp_dir().join(format!("mainline-dsh-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = uuid::Uuid::new_v4();
        let args_file = std::env::temp_dir().join(format!("mainline-dsh-resume-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-dsh-resume-stdin-{suffix}.txt"));
        let script = dir.join("fake-resume-dsh.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
printf '%s\n' '{"v":1,"type":"ready","runtime":"open-design","protocol_version":1,"plugin_version":"1.0.0","capabilities":{"session_resume":true,"session_cancel":true,"structured_events":true}}'
IFS= read -r line || true
printf '%s' "$line" > "__STDIN_FILE__"
REQUEST_ID=$(sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p' "__STDIN_FILE__")
printf '%s\n' "{\"v\":1,\"type\":\"session\",\"request_id\":\"$REQUEST_ID\",\"session_id\":\"dsh-old\",\"resumed\":true}"
printf '%s\n' "{\"v\":1,\"type\":\"text\",\"request_id\":\"$REQUEST_ID\",\"content\":\"继续完成\"}"
printf '%s\n' "{\"v\":1,\"type\":\"result\",\"request_id\":\"$REQUEST_ID\",\"status\":\"completed\",\"session_id\":\"dsh-old\",\"resume_rejected\":false}"
"#.replace("__ARGS_FILE__", &args_file.display().to_string())
            .replace("__STDIN_FILE__", &stdin_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "继续",
            &dir,
            &SessionPlan::Resume("dsh-old".into()),
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(result.content, "继续完成");
        assert_eq!(result.session_id.as_deref(), Some("dsh-old"));
        let execute: Value = serde_json::from_str(&std::fs::read_to_string(&stdin_file).unwrap()).unwrap();
        assert_eq!(execute["resume_session_id"], "dsh-old");
        assert_eq!(execute["prompt"], "继续");

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_rejected_resume() {
        let dir = std::env::temp_dir().join(format!("mainline-dsh-reject-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-reject-dsh.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' '{"v":1,"type":"ready","runtime":"open-design","protocol_version":1,"plugin_version":"1.0.0","capabilities":{"session_resume":true,"session_cancel":true,"structured_events":true}}'
IFS= read -r line || true
REQUEST_ID=$(printf '%s' "$line" | sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p')
printf '%s\n' "{\"v\":1,\"type\":\"result\",\"request_id\":\"$REQUEST_ID\",\"status\":\"failed\",\"session_id\":\"dsh-old\",\"resume_rejected\":true,\"error\":{\"code\":\"SESSION_GONE\",\"message\":\"会话不存在\"}}"
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let err = run_stream_with_bin(
            script.to_str().unwrap(),
            "继续",
            &dir,
            &SessionPlan::Resume("dsh-old".into()),
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("无法续传"), "unexpected error: {err}");
        assert!(err.contains("会话不存在"), "unexpected error: {err}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_keeps_partial_text_and_exits_promptly() {
        let dir = std::env::temp_dir().join(format!("mainline-dsh-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("slow-dsh.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' '{"v":1,"type":"ready","runtime":"open-design","protocol_version":1,"plugin_version":"1.0.0","capabilities":{"session_resume":true,"session_cancel":true,"structured_events":true}}'
IFS= read -r line || true
REQUEST_ID=$(printf '%s' "$line" | sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p')
printf '%s\n' "{\"v\":1,\"type\":\"session\",\"request_id\":\"$REQUEST_ID\",\"session_id\":\"dsh-cancel\",\"resumed\":false}"
printf '%s\n' "{\"v\":1,\"type\":\"text\",\"request_id\":\"$REQUEST_ID\",\"content\":\"停止前\"}"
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
        assert_eq!(result.session_id.as_deref(), Some("dsh-cancel"));
        assert_eq!(result.code, None);
        assert!(started.elapsed() < Duration::from_secs(10));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let err = run_stream_with_bin(
            "/nonexistent/dsh-for-mainline-test",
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
        assert!(err.contains("DSH_BIN"), "unexpected error: {err}");
    }

    #[test]
    fn parses_model_and_effort_args() {
        let config = parse_extra_args(&[
            "--model".into(),
            "deepseek/deepseek-v4".into(),
            "--effort".into(),
            "high".into(),
            "--add-dir".into(),
            "/tmp/x".into(),
        ])
        .unwrap();
        assert_eq!(
            config,
            RunConfig {
                model: Some(("deepseek".into(), "deepseek-v4".into())),
                effort: Some("high".into()),
            }
        );
        assert!(parse_extra_args(&["--model".into(), "no-slash".into()]).is_err());
        assert!(parse_extra_args(&["--model".into(), "/empty".into()]).is_err());
        assert_eq!(compose_prompt("", "hi"), "hi");
        assert_eq!(compose_prompt("  ", "hi"), "hi");
    }
}

//! Grok Build CLI（`grok`）适配：通过 headless 模式输出 Anthropic Messages 线格式
//! （`--output-format streaming-messages-json --include-partial-messages`），
//! 逐帧翻译成 `AgentEvent` 实时回调出去，结束后返回完整文本与产物路径。
//!
//! 与 Claude Code 的差异：
//! - 提示词通过 stdin 传入（`-p` 不带值，写完立即关闭 stdin 让 CLI 读到 EOF 后开始）；
//!   不支持运行中追加引导。
//! - 新建会话用 `-s <uuid>`（必须是 UUID），续传用 `-r <session_id>`。
//! - 系统提示词通过 `--rules <文本>` 追加到 CLI 默认系统提示词（包在 `<human_rules>` 块里）。
//! - 工具名是 Grok 自己的命名（`run_terminal_command` / `write` / `search_replace` 等），
//!   这里映射成与 Claude 一致的展示名（`Bash` / `Write` / `Edit` …）。
//! - 工具的 `tool_result.content` 常是一段 JSON（如 shell 结果含 `output_for_prompt`），
//!   这里优先取其中的可读文本。

use std::path::Path;
use std::process::Stdio;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::claude::{MAX_TOOL_OUTPUT_CHARS, diff_artifacts, kill_process_group, snapshot, truncate_chars};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 解析 Grok Build 可执行文件：`GROK_BIN` 环境变量 → 合并搜索路径上的 `grok`。
pub fn grok_bin() -> String {
    executables::resolve_agent_bin("GROK_BIN", &["grok"])
}

/// 组装 `grok -p` 的参数：固定参数 → 追加的系统提示词 → 会话参数（新建或续传）→ 额外参数（`--model` / `--effort` / `--add-dir`）。
pub fn build_args(session: &SessionPlan, extra_args: &[String], system_prompt: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "streaming-messages-json",
        "--include-partial-messages",
        "--no-plan",
        "--always-approve",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if !system_prompt.trim().is_empty() {
        args.push("--rules".to_string());
        args.push(system_prompt.to_string());
    }
    match session {
        SessionPlan::New(id) => {
            args.push("-s".to_string());
            args.push(id.clone());
        }
        SessionPlan::Resume(id) => {
            args.push("-r".to_string());
            args.push(id.clone());
        }
    }
    args.extend(extra_args.iter().cloned());
    args
}

/// 流式跑一轮 Grok Build 对话：事件实时回调，结束时返回完整文本与产物路径；
/// `cancel` 被取消时终止整个进程组，返回已生成的部分内容（`cancelled = true`）。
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
    let bin = grok_bin();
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

    let mut cmd = Command::new(bin);
    // 与 claude/codebuddy/codex 共用同一套子进程 PATH 修复（GUI 启动时 PATH 缺失）
    executables::apply_child_env(&mut cmd, bin);
    super::browser_sessions::apply_env(&mut cmd, cwd);
    cmd.args(build_args(session, extra_args, system_prompt))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、~/.grok/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等）。请确认已安装并登录 Grok Build（`grok login`），或设置环境变量 GROK_BIN 指向可执行文件绝对路径"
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

    // `-p` 不带值时从 stdin 读提示词：写入后立即关闭 stdin（EOF）CLI 才会开始本轮。
    // headless 模式不支持运行中追加消息，所以不登记 stdin 槽位（引导会回退到停止后重发）。
    if let Err(err) = stdin.write_all(message.as_bytes()).await {
        return Err(format!("写入 CLI stdin 失败：{err}"));
    }
    drop(stdin);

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

    let mut lines = BufReader::new(stdout).lines();
    let mut text = String::new();
    let mut saw_delta = false;
    let mut fallback_text = String::new();
    let mut result_error: Option<String> = None;
    let mut saw_result = false;
    let mut session_id: Option<String> = None;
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
                Err(err) => return Err(format!("读取 CLI 输出失败：{err}")),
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
            Some("stream_event") => {
                let ev = frame.get("event");
                let is_delta = ev.and_then(|e| e.get("type")).and_then(Value::as_str)
                    == Some("content_block_delta");
                if !is_delta {
                    continue;
                }
                let delta = ev.and_then(|e| e.get("delta"));
                match delta.and_then(|d| d.get("type")).and_then(Value::as_str) {
                    Some("text_delta") => {
                        if let Some(chunk) = delta.and_then(|d| d.get("text")).and_then(Value::as_str)
                        {
                            if !chunk.is_empty() {
                                text.push_str(chunk);
                                saw_delta = true;
                                emit(AgentEvent::TextDelta {
                                    delta: chunk.to_string(),
                                });
                            }
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(chunk) =
                            delta.and_then(|d| d.get("thinking")).and_then(Value::as_str)
                        {
                            if !chunk.is_empty() {
                                emit(AgentEvent::ThinkingDelta {
                                    delta: chunk.to_string(),
                                });
                            }
                        }
                    }
                    _ => {}
                }
            }
            // init 帧携带本次会话的 ID（新建时是 -s 指定的 UUID），续传依赖它
            Some("system") if frame.get("subtype").and_then(Value::as_str) == Some("init") => {
                if let Some(id) = frame.get("session_id").and_then(Value::as_str) {
                    if !id.is_empty() {
                        session_id = Some(id.to_string());
                    }
                }
            }
            Some("assistant") => {
                if let Some(blocks) = frame.pointer("/message/content").and_then(Value::as_array) {
                    for block in blocks {
                        match block.get("type").and_then(Value::as_str) {
                            Some("text") => {
                                if let Some(chunk) = block.get("text").and_then(Value::as_str) {
                                    fallback_text.push_str(chunk);
                                }
                            }
                            Some("tool_use") => {
                                let raw_name = block.get("name").and_then(Value::as_str).unwrap_or("");
                                emit(AgentEvent::ToolUse {
                                    id: block
                                        .get("id")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string(),
                                    name: tool_display_name(raw_name),
                                    input: block.get("input").cloned().unwrap_or(Value::Null),
                                });
                            }
                            _ => {}
                        }
                    }
                }
            }
            Some("user") => {
                if let Some(blocks) = frame.pointer("/message/content").and_then(Value::as_array) {
                    for block in blocks {
                        if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                            emit(AgentEvent::ToolResult {
                                tool_use_id: block
                                    .get("tool_use_id")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string(),
                                is_error: block
                                    .get("is_error")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(false),
                                content: grok_tool_result_text(block),
                            });
                        }
                    }
                }
            }
            Some("result") => {
                saw_result = true;
                let is_error = frame.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                emit(AgentEvent::Result {
                    subtype: frame
                        .get("subtype")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    is_error,
                    duration_ms: frame.get("duration_ms").and_then(Value::as_u64),
                });
                if is_error {
                    let detail = frame
                        .get("result")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string)
                        .or_else(|| {
                            frame.get("errors").and_then(Value::as_array).map(|errors| {
                                errors
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .collect::<Vec<_>>()
                                    .join("; ")
                            })
                        })
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| "CLI 返回错误".to_string());
                    result_error = Some(detail);
                }
            }
            _ => {}
        }
    }

    if cancelled {
        // 用户停止：终止整个进程组（含 CLI 启动的子进程），保留已生成的部分内容。
        kill_process_group(pid);
        let _ = child.start_kill();
        let _ = child.wait().await;
        drop(stderr_task);
        let after = snapshot(cwd);
        return Ok(RunResult {
            content: if saw_delta { text } else { fallback_text },
            artifact_paths: diff_artifacts(&before, &after),
            code: None,
            session_id,
            cancelled: true,
        });
    }

    let status = child
        .wait()
        .await
        .map_err(|err| format!("等待 CLI 退出失败：{err}"))?;
    let stderr_tail = stderr_task.await.unwrap_or_default();
    let tail_suffix = if stderr_tail.is_empty() {
        String::new()
    } else {
        format!("：{}", stderr_tail.join("\n"))
    };

    if !status.success() {
        let code = status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "unknown".to_string());
        return Err(format!("CLI 执行失败（退出码 {code}）{tail_suffix}"));
    }
    if !saw_result {
        return Err(format!("CLI 没有返回 result 帧{tail_suffix}"));
    }
    if let Some(err) = result_error {
        return Err(format!("CLI 返回错误：{err}"));
    }

    let content = if saw_delta { text } else { fallback_text };
    if content.trim().is_empty() {
        return Err(format!("CLI 没有返回文本内容{tail_suffix}"));
    }

    let after = snapshot(cwd);
    let artifact_paths = diff_artifacts(&before, &after);
    Ok(RunResult {
        content,
        artifact_paths,
        code: status.code(),
        session_id,
        cancelled: false,
    })
}

/// Grok 内置工具名 → 与 Claude 一致的展示名（未知工具原样保留）。
fn tool_display_name(name: &str) -> String {
    let mapped = match name {
        "run_terminal_command" => "Bash",
        "write" => "Write",
        "search_replace" => "Edit",
        "read_file" => "Read",
        "list_dir" => "LS",
        "grep" => "Grep",
        "glob" => "Glob",
        "todo_write" => "TodoWrite",
        "spawn_subagent" => "Task",
        other => other,
    };
    mapped.to_string()
}

/// 提取 `tool_result` 的文本。`content` 通常是 JSON 字符串（Grok 会把 shell/文件结果序列化），
/// 优先取其中的可读字段；也可能是 `[{type:"text", text}]` 数组。
fn grok_tool_result_text(block: &Value) -> String {
    let text = match block.get("content") {
        Some(Value::String(raw)) => extract_readable_output(raw),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    truncate_chars(&text, MAX_TOOL_OUTPUT_CHARS)
}

fn extract_readable_output(raw: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(raw) {
        for key in ["output_for_prompt", "tool_output_for_prompt", "output", "content"] {
            if let Some(text) = value.get(key).and_then(Value::as_str) {
                return text.to_string();
            }
        }
    }
    raw.to_string()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::Mutex;

    fn fake_grok_script(dir: &Path, args_file: &Path, stdin_file: &Path) -> PathBuf {
        let script = dir.join("fake-grok.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
cat > "__STDIN_FILE__"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"grok-session-1","model":"grok-4.7"}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先想"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"一下"}}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"call_1","name":"run_terminal_command","input":{"command":"echo hi"}}]}}'
printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","is_error":false,"content":"{\"type\":\"Bash\",\"output_for_prompt\":\"hi\\n\",\"exit_code\":0}"}]}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"call_2","name":"write","input":{"file_path":"index.html","content":"<h1>hi</h1>"}}]}}'
printf '%s' '<h1>hi</h1>' > index.html
printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_2","is_error":false,"content":"{\"tool_output_for_prompt\":\"The file has been created.\"}"}]}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"，世界"}}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"你好，世界"}]}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"duration_ms":42,"result":"你好，世界","session_id":"grok-session-1"}'
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__STDIN_FILE__", &stdin_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_grok_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-grok-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let args_file = std::env::temp_dir().join(format!("mainline-grok-args-{}.txt", std::process::id()));
        let stdin_file = std::env::temp_dir().join(format!("mainline-grok-stdin-{}.txt", std::process::id()));
        let script = fake_grok_script(&dir, &args_file, &stdin_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &plan,
            &["--model".to_string(), "grok-4.7".to_string()],
            "test-system-prompt",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        assert_eq!(result.session_id.as_deref(), Some("grok-session-1"));
        // 提示词通过 stdin 送达
        assert_eq!(std::fs::read_to_string(&stdin_file).unwrap(), "打个招呼");
        // 参数：headless 流式格式 + 追加系统提示词 + 新建会话 ID + 模型
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.starts_with("-p\n"), "args: {args}");
        assert!(args.contains("--output-format\nstreaming-messages-json"), "args: {args}");
        assert!(args.contains("--include-partial-messages"), "args: {args}");
        assert!(args.contains("--no-plan"), "args: {args}");
        assert!(args.contains("--always-approve"), "args: {args}");
        assert!(args.contains("--rules\ntest-system-prompt"), "args: {args}");
        assert!(args.contains("-s\n11111111-2222-3333-4444-555555555555"), "args: {args}");
        assert!(args.contains("--model\ngrok-4.7"), "args: {args}");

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
        // 工具名映射：run_terminal_command → Bash，write → Write
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, input, .. } if name == "Bash" && input["command"] == "echo hi")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { content, .. } if content == "hi\n")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, .. } if name == "Write")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { content, .. } if content == "The file has been created.")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::Result { is_error: false, .. })));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_args_uses_resume_and_passes_extra_args() {
        let plan = SessionPlan::Resume("grok-session-1".into());
        let extra = vec![
            "--model".to_string(),
            "grok-4.7".to_string(),
            "--effort".to_string(),
            "high".to_string(),
        ];
        let args = build_args(&plan, &extra, "");
        assert_eq!(&args[..1], &["-p"]);
        assert!(!args.contains(&"--rules".to_string()));
        assert!(args.windows(2).any(|w| w == ["-r", "grok-session-1"]));
        assert!(args.windows(2).any(|w| w == ["--model", "grok-4.7"]));
        assert!(args.windows(2).any(|w| w == ["--effort", "high"]));
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let plan = SessionPlan::New("x".into());
        let err = run_stream_with_bin(
            "/nonexistent/grok-for-mainline-test",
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

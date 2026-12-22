//! Claude Code 兼容 CLI 的流式调用：
//! 拉起本机 CLI（`claude` / `codebuddy` 等，stdio 走 Claude Code 的 stream-json 协议），
//! 逐帧翻译成 `AgentEvent` 实时回调出去，结束后返回完整文本与产物路径。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::events::{AgentEvent, RunResult};
use super::sessions::SessionPlan;

pub fn claude_bin() -> String {
    std::env::var("CLAUDE_BIN")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "claude".to_string())
}

/// 组装 `claude -p` 的参数：固定参数 → 稳定的系统提示词 → 会话参数（新建或续传）→ 目录校验后的额外参数（`--model` / `--effort`）。
pub fn build_args(session: &SessionPlan, extra_args: &[String], system_prompt: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--permission-mode",
        "bypassPermissions",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    // 稳定的系统提示词：每轮相同，利于缓存；每轮变化的 key 放在用户消息里
    args.push("--append-system-prompt".to_string());
    args.push(system_prompt.to_string());
    match session {
        SessionPlan::New(id) => {
            args.push("--session-id".to_string());
            args.push(id.clone());
        }
        SessionPlan::Resume(id) => {
            args.push("--resume".to_string());
            args.push(id.clone());
        }
    }
    args.extend(extra_args.iter().cloned());
    args
}

/// 流式跑一轮非交互对话：
/// - 每解析出一帧就通过 `emit` 回调（text_delta / thinking_delta / tool_use / tool_result / result）
/// - 同时把 text_delta 累加成完整文本，连同本轮产物路径一起返回
/// - `cancel` 被取消时立即杀掉 CLI 进程组，返回已生成的部分内容（`cancelled = true`）
pub async fn run_stream<F>(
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
            "启动 `{bin}` 失败：{err}。请确认已安装对应 agent CLI（Claude Code / CodeBuddy），或设置环境变量 CLAUDE_BIN / CODEBUDDY_BIN"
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

    // 用户消息：一行 JSON 写进 stdin；单轮写完即关，CLI 跑完会自行退出
    let user_line = serde_json::json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": [{ "type": "text", "text": message }],
        },
    });
    stdin
        .write_all(format!("{user_line}\n").as_bytes())
        .await
        .map_err(|err| format!("写入 CLI stdin 失败：{err}"))?;
    let _ = stdin.flush().await;
    drop(stdin);

    // stderr 后台读掉（既防止管道写满死锁，也留下最后几行用于报错）
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut tail: Vec<String> = Vec::new();
        while let Ok(Some(line)) = lines.next_line().await {
            eprintln!("[agent stderr] {line}");
            tail.push(line);
            if tail.len() > 20 {
                tail.remove(0);
            }
        }
        tail
    });

    // 逐行读 stdout：翻译成事件 + 累加文本；取消优先于读取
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
            line = lines.next_line() => line.map_err(|err| format!("读取 CLI 输出失败：{err}"))?,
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
                            text.push_str(chunk);
                            saw_delta = true;
                            emit(AgentEvent::TextDelta {
                                delta: chunk.to_string(),
                            });
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(chunk) =
                            delta.and_then(|d| d.get("thinking")).and_then(Value::as_str)
                        {
                            emit(AgentEvent::ThinkingDelta {
                                delta: chunk.to_string(),
                            });
                        }
                    }
                    _ => {}
                }
            }
            // init 帧携带本次会话的 ID，续传依赖它
            Some("system") if frame.get("subtype").and_then(Value::as_str) == Some("init") => {
                if let Some(id) = frame.get("session_id").and_then(Value::as_str) {
                    session_id = Some(id.to_string());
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
                                emit(AgentEvent::ToolUse {
                                    id: block
                                        .get("id")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string(),
                                    name: block
                                        .get("name")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string(),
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
                                content: tool_result_text(block),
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
                        .unwrap_or("CLI 返回错误")
                        .to_string();
                    result_error = Some(detail);
                }
            }
            _ => {}
        }
    }

    if cancelled {
        // 用户停止：终止整个进程组（含 CLI 启动的子进程），保留已生成的部分内容。
        // stderr 任务不等待，避免被遗留的子进程占住管道导致卡住。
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

/// 杀掉子进程所在的进程组。启动时已 `process_group(0)`，所以 pid 就是进程组 ID。
#[cfg(unix)]
fn kill_process_group(pid: Option<u32>) {
    if let Some(pid) = pid {
        // SAFETY: kill(2) 只发送信号；负数 pid 表示进程组，组 ID 来自本模块自己启动的子进程
        unsafe {
            libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
        }
    }
}

#[cfg(not(unix))]
fn kill_process_group(_pid: Option<u32>) {}

/// 单次工具输出最多保留的字符数，超出部分截断，避免大输出撑大事件流
const MAX_TOOL_OUTPUT_CHARS: usize = 20_000;

/// 提取 `tool_result` 块的文本内容。`content` 可能是字符串，也可能是 `[{type:"text", text}]` 数组。
fn tool_result_text(block: &Value) -> String {
    let text = match block.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    truncate_chars(&text, MAX_TOOL_OUTPUT_CHARS)
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let kept: String = text.chars().take(max).collect();
    format!("{kept}\n… (输出过长，已截断)")
}

type Snapshot = HashMap<String, (u128, u64)>;

fn snapshot(root: &Path) -> Snapshot {
    let mut out = HashMap::new();
    walk(root, root, 0, &mut out);
    out
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Snapshot) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        let path: PathBuf = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            walk(root, &path, depth + 1, out);
        } else if meta.is_file() {
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            out.insert(rel.to_string_lossy().replace('\\', "/"), (mtime, meta.len()));
        }
    }
}

fn diff_artifacts(before: &Snapshot, after: &Snapshot) -> Vec<String> {
    let mut paths: Vec<String> = after
        .iter()
        .filter(|(path, meta)| before.get(*path).map(|b| b != *meta).unwrap_or(true))
        .map(|(path, _)| path.clone())
        .collect();
    paths.sort();
    paths
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Mutex;

    /// 假 CLI：把收到的参数写到 `args_file`（放在工作目录之外，避免被产物检测收录）
    fn fake_cli_script(dir: &Path, args_file: &Path) -> PathBuf {
        let script = dir.join("fake-claude.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
IFS= read -r _msg || true
printf '%s\n' '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好，"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"世界"}}}'
printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_1","name":"Write","input":{"file_path":"index.html","content":"<h1>hi</h1>"}}]}}'
printf '%s' '<h1>hi</h1>' > index.html
printf '%s\n' '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_1","is_error":false}]}}'
printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"你好，世界"}]}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"duration_ms":12}'
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-claude-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let args_file = std::env::temp_dir().join(format!("mainline-claude-args-{}.txt", std::process::id()));
        let script = fake_cli_script(&dir, &args_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let result = run_stream(script.to_str().unwrap(), "打个招呼", &dir, &plan, &[], "test-system-prompt", &|ev| {
            events.lock().unwrap().push(ev);
        }, &CancellationToken::new())
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        // init 帧中的 session_id 被捕获
        assert_eq!(result.session_id.as_deref(), Some("s1"));
        // 新会话参数确实传给了 CLI
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--session-id\n11111111-2222-3333-4444-555555555555"), "args: {args}");
        assert!(args.contains("test-system-prompt"), "args: {args}");
        assert!(!args.contains("--resume"));
        let _ = std::fs::remove_file(&args_file);

        let events = events.into_inner().unwrap();
        assert!(events.contains(&AgentEvent::TextDelta { delta: "你好，".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "世界".into() }));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, .. } if name == "Write")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { is_error: false, .. })));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::Result { subtype, is_error: false, .. } if subtype == "success")));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_kills_cli_and_keeps_partial_text() {
        let dir = std::env::temp_dir().join(format!("mainline-claude-cancel-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 假 CLI：先输出一段文字，然后长时间挂起（模拟仍在生成），子进程 sleep 也应被一并终止
        let script = dir.join("slow-claude.sh");
        let body = r#"#!/usr/bin/env bash
IFS= read -r _msg || true
printf '%s\n' '{"type":"system","subtype":"init","session_id":"s-cancel"}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"停止前"}}}'
sleep 30
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        // 收到第一段文字后再停止，避免依赖固定时长（机器负载高时脚本启动可能较慢）
        let token = CancellationToken::new();
        let plan = SessionPlan::New("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee".into());
        let started = std::time::Instant::now();
        let result = run_stream(
            script.to_str().unwrap(),
            "hi",
            &dir,
            &plan,
            &[],
            crate::daemon::chat_protocol::SYSTEM_PROMPT,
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
        assert_eq!(result.session_id.as_deref(), Some("s-cancel"));
        assert_eq!(result.code, None);
        // 没有等满 30 秒：说明挂起的进程被及时终止
        assert!(started.elapsed() < std::time::Duration::from_secs(10));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let plan = SessionPlan::New("x".into());
        let err = run_stream(
            "/nonexistent/claude-for-mainline-test",
            "hi",
            &dir,
            &plan,
            &[],
            crate::daemon::chat_protocol::SYSTEM_PROMPT,
            &|_| {},
            &CancellationToken::new(),
        )
        .await
            .unwrap_err();
        assert!(err.contains("启动"), "unexpected error: {err}");
    }

    #[test]
    fn build_args_appends_model_and_effort_after_fixed_flags() {
        let plan = SessionPlan::New("abc".into());
        let fixed = build_args(&plan, &[], crate::daemon::chat_protocol::SYSTEM_PROMPT);
        assert_eq!(fixed.last().map(String::as_str), Some("abc"));
        assert!(!fixed.iter().any(|a| a == "--model"));

        let extra = vec!["--model".to_string(), "sonnet".to_string(), "--effort".to_string(), "high".to_string()];
        let args = build_args(&plan, &extra, crate::daemon::chat_protocol::SYSTEM_PROMPT);
        assert_eq!(&args[args.len() - 4..], &extra[..]);
        assert_eq!(args[0], "-p");
    }

    #[test]
    fn build_args_uses_session_id_for_new_and_resume_for_resume() {
        let new_args = build_args(&SessionPlan::New("abc".into()), &[], crate::daemon::chat_protocol::SYSTEM_PROMPT);
        let pos = new_args.iter().position(|a| a == "--session-id").expect("--session-id");
        assert_eq!(new_args[pos + 1], "abc");
        assert!(!new_args.iter().any(|a| a == "--resume"));

        let resume_args = build_args(&SessionPlan::Resume("abc".into()), &[], crate::daemon::chat_protocol::SYSTEM_PROMPT);
        let pos = resume_args.iter().position(|a| a == "--resume").expect("--resume");
        assert_eq!(resume_args[pos + 1], "abc");
        assert!(!resume_args.iter().any(|a| a == "--session-id"));
    }

    #[test]
    fn session_flags_come_before_extra_args() {
        let plan = SessionPlan::Resume("abc".into());
        let extra = vec!["--model".to_string(), "sonnet".to_string()];
        let args = build_args(&plan, &extra, crate::daemon::chat_protocol::SYSTEM_PROMPT);
        let resume = args.iter().position(|a| a == "--resume").unwrap();
        let model = args.iter().position(|a| a == "--model").unwrap();
        assert!(resume < model);
    }
}

#[cfg(test)]
mod tool_output_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extracts_string_and_text_array_content() {
        assert_eq!(
            tool_result_text(&json!({ "content": "hello" })),
            "hello"
        );
        assert_eq!(
            tool_result_text(&json!({
                "content": [
                    { "type": "text", "text": "line 1" },
                    { "type": "image", "source": {} },
                    { "type": "text", "text": "line 2" }
                ]
            })),
            "line 1\nline 2"
        );
        assert_eq!(tool_result_text(&json!({})), "");
    }

    #[test]
    fn truncates_long_output_by_chars() {
        let long = "字".repeat(MAX_TOOL_OUTPUT_CHARS + 5);
        let out = tool_result_text(&json!({ "content": long }));
        assert!(out.starts_with(&"字".repeat(MAX_TOOL_OUTPUT_CHARS)));
        assert!(out.ends_with("\n… (输出过长，已截断)"));
        assert_eq!(truncate_chars("short", 10), "short");
    }
}

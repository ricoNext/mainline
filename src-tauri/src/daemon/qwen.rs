//! Qwen Code（`qwen`）适配：通过 `--output-format stream-json --include-partial-messages`
//! 跑一轮流式对话。
//!
//! 为什么不用 plain 模式：
//! - plain 模式会把整段回复缓冲到结束才一次性输出，没有打字机效果；
//! - `--output-format json` 是末尾一次性 JSON 数组，也不适合流式；
//! - `stream-json` 与 Claude Code 同源，`stream_event` 的 `content_block_delta` 提供
//!   token 级 `text_delta` / `thinking_delta`，`assistant` / `user` / `result` 提供完整帧。
//!
//! 与 Claude / Qoder 的差异：
//! - 非交互自动放行参数是 `--yolo`，不需要 `--input-format stream-json` / `--permission-mode`；
//! - 用户提示词直接写入 stdin（不包 stream-json user 帧），写完关闭 stdin 让 CLI 开始；
//! - 系统提示词通过 `--append-system-prompt <text>` 追加（保留 Qwen 自身提示词）；
//!   提示词过大时（Windows 命令行长度限制）回退为拼进 stdin 用户消息；
//! - 没有单次运行的 `--effort` 参数，推理档位由 `~/.qwen/settings.json` 的
//!   `model.reasoningEffort` 决定，因此 catalog 只提供默认档位；
//! - 新建会话用 `--session-id <uuid_v4>`，续传用 `--resume <id>`。

use std::collections::HashSet;
use std::path::Path;
use std::process::Stdio;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::claude::{diff_artifacts, kill_process_group, snapshot, tool_result_text};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 系统提示词直接作为命令行参数时的安全上限（字节）。
/// Windows CreateProcess 总命令行约 32 KB；Unix 单个 argv 上限约 128 KB。
fn system_prompt_arg_limit() -> usize {
    if cfg!(windows) {
        24_000
    } else {
        100_000
    }
}

fn system_prompt_in_args(system_prompt: &str) -> bool {
    !system_prompt.trim().is_empty() && system_prompt.len() <= system_prompt_arg_limit()
}

/// 解析 Qwen Code 可执行文件：`QWEN_BIN` 环境变量 → 合并搜索路径上的 `qwen`。
pub fn qwen_bin() -> String {
    executables::resolve_agent_bin("QWEN_BIN", &["qwen"])
}

/// 组装 `qwen` 的参数：固定流式参数 → 系统提示词（可控大小时）→ 会话参数 → 额外参数
/// （`--model` / `--add-dir` 等）。
pub fn build_args(session: &SessionPlan, extra_args: &[String], system_prompt: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "--yolo",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if system_prompt_in_args(system_prompt) {
        args.push("--append-system-prompt".to_string());
        args.push(system_prompt.to_string());
    }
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

/// 通过 stdin 传给 Qwen 的提示词：系统提示词放得下时只发用户消息，
/// 放不下时把系统提示词拼在前面（避免 argv 过长导致启动失败）。
fn stdin_message(message: &str, system_prompt: &str) -> String {
    if system_prompt.trim().is_empty() || system_prompt_in_args(system_prompt) {
        message.to_string()
    } else {
        format!("{system_prompt}\n\n{message}")
    }
}

/// 流式跑一轮 Qwen Code 对话：事件实时回调，结束时返回完整文本与产物路径；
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
    let bin = qwen_bin();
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
    // 与 claude/codebuddy/codex/grok/opencode 共用同一套子进程 PATH 修复（GUI 启动时 PATH 缺失）
    executables::apply_child_env(&mut cmd, bin);
    super::browser_sessions::apply_env(&mut cmd, cwd);
    // 屏蔽 stderr 的 yolo 安全提示，避免日志噪音
    cmd.env("QWEN_CODE_SUPPRESS_YOLO_WARNING", "1");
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
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、npm/pnpm、Vite+、Homebrew、nvm/fnm/mise 等）。请确认已安装并登录 Qwen Code（运行 `qwen` 后执行 `/auth`），或设置环境变量 QWEN_BIN 指向可执行文件绝对路径"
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

    // Qwen 在没有 `-p` / 位置参数时读取管道 stdin；写完关闭 stdin（EOF）后开始运行。
    // 运行中不支持追加引导，因此不登记共享 stdin 槽位。
    {
        let prompt = stdin_message(message, system_prompt);
        if let Err(err) = stdin.write_all(prompt.as_bytes()).await {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(format!("写入 CLI stdin 失败：{err}"));
        }
        if let Err(err) = stdin.flush().await {
            kill_process_group(pid);
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(format!("刷新 CLI stdin 失败：{err}"));
        }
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

    // 逐行读 stdout：翻译成事件 + 累加文本；取消优先于读取
    let mut lines = BufReader::new(stdout).lines();
    let mut text = String::new();
    let mut saw_delta = false;
    let mut fallback_text = String::new();
    let mut result_error: Option<String> = None;
    let mut assistant_error: Option<String> = None;
    let mut saw_result = false;
    let mut session_id: Option<String> = None;
    let mut cancelled = false;
    // 同一轮里 assistant 帧可能重复携带已输出的工具调用，按 tool_use id 去重
    let mut seen_tools: HashSet<String> = HashSet::new();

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
            // init 帧携带本次会话的 ID，续传依赖它
            Some("system") if frame.get("subtype").and_then(Value::as_str) == Some("init") => {
                if let Some(id) = frame
                    .get("session_id")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                {
                    session_id = Some(id.to_string());
                }
            }
            Some("assistant") => {
                let mut saw_text = false;
                if let Some(blocks) = frame.pointer("/message/content").and_then(Value::as_array) {
                    for block in blocks {
                        match block.get("type").and_then(Value::as_str) {
                            Some("text") => {
                                if let Some(chunk) = block.get("text").and_then(Value::as_str) {
                                    if !chunk.is_empty() {
                                        saw_text = true;
                                        fallback_text.push_str(chunk);
                                    }
                                }
                            }
                            Some("tool_use") => {
                                let id = block
                                    .get("id")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string();
                                if !id.is_empty() && !seen_tools.insert(id.clone()) {
                                    continue;
                                }
                                emit(AgentEvent::ToolUse {
                                    id,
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
                // 没有正文的 assistant 错误帧先记下，结束前没有 result 细节时使用
                if !saw_text {
                    if let Some(message) = frame.get("error").and_then(error_message) {
                        assistant_error = Some(message);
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
                    result_error = Some(result_error_detail(&frame));
                }
                if session_id.is_none() {
                    if let Some(id) = frame
                        .get("session_id")
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty())
                    {
                        session_id = Some(id.to_string());
                    }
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
        return Err(format!("CLI 返回错误：{err}{}", auth_hint_suffix(&err)));
    }

    let content = if saw_delta { text } else { fallback_text };
    if content.trim().is_empty() {
        if let Some(err) = assistant_error {
            return Err(format!("CLI 返回错误：{err}{}", auth_hint_suffix(&err)));
        }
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

/// Qwen 的 `error` 字段可能是字符串，也可能是 `{ message }` / `{ data: { message } }` 对象。
fn error_message(value: &Value) -> Option<String> {
    let message = match value {
        Value::String(text) => text.trim(),
        Value::Object(_) => value
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| value.pointer("/data/message").and_then(Value::as_str))
            .map(str::trim)
            .unwrap_or(""),
        _ => "",
    };
    if message.is_empty() {
        None
    } else {
        Some(message.to_string())
    }
}

/// 从 `result` 错误帧中提取可读的错误详情。
fn result_error_detail(frame: &Value) -> String {
    if let Some(message) = frame.get("error").and_then(error_message) {
        return message;
    }
    if let Some(text) = frame
        .get("result")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return text.to_string();
    }
    if let Some(text) = frame
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return text.to_string();
    }
    if let Some(code) = frame
        .get("error_code")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|code| !code.is_empty())
    {
        return code.to_string();
    }
    if let Some(reason) = frame
        .get("stop_reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|reason| !reason.is_empty())
    {
        return format!("stop_reason={reason}");
    }
    "CLI 返回错误".to_string()
}

/// 未认证错误附带 Qwen 的登录提示。
fn auth_hint_suffix(detail: &str) -> &'static str {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("no auth type")
        || lower.contains("authentication")
        || lower.contains("not logged in")
        || lower.contains("unauthorized")
    {
        "。请运行 `qwen` 并在其中执行 `/auth` 完成登录，或在 ~/.qwen/settings.json 中配置认证与模型供应商"
    } else {
        ""
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::Mutex;

    /// 假 Qwen CLI：把参数写到 `args_file`，整段 stdin 写到 `stdin_file`，
    /// 然后按 stream-json 协议输出各帧并生成一个产物文件。
    fn fake_qwen_script(dir: &Path, args_file: &Path, stdin_file: &Path) -> PathBuf {
        let script = dir.join("fake-qwen.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
cat > "__STDIN_FILE__"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"qwen-session-1","model":"qwen3-coder-plus","qwen_code_version":"0.31.1"}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先想"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好，"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"世界"}}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"call_1","name":"write_file","input":{"file_path":"index.html","content":"<h1>hi</h1>"}}]}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"call_1","name":"write_file","input":{"file_path":"index.html","content":"<h1>hi</h1>"}}]}}'
printf '%s' '<h1>hi</h1>' > index.html
printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","is_error":false,"content":"File written"}]}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"你好，世界"}]}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"duration_ms":12,"session_id":"qwen-session-1"}'
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__STDIN_FILE__", &stdin_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_qwen_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-qwen-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-qwen-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-qwen-stdin-{suffix}.txt"));
        let script = fake_qwen_script(&dir, &args_file, &stdin_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let extra = vec![
            "--model".to_string(),
            "qwen3-coder-plus".to_string(),
            "--add-dir".to_string(),
            "/tmp/linked".to_string(),
        ];
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &plan,
            &extra,
            "test-system-prompt",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        assert_eq!(result.session_id.as_deref(), Some("qwen-session-1"));
        assert_eq!(result.code, Some(0));

        // 参数：Qwen 的流式参数、追加系统提示词、session-id、模型与关联目录
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--yolo"), "args: {args}");
        assert!(args.contains("--output-format\nstream-json"), "args: {args}");
        assert!(args.contains("--include-partial-messages"), "args: {args}");
        assert!(args.contains("--append-system-prompt\ntest-system-prompt"), "args: {args}");
        assert!(args.contains("--session-id\n11111111-2222-3333-4444-555555555555"), "args: {args}");
        assert!(args.contains("--model\nqwen3-coder-plus"), "args: {args}");
        assert!(args.contains("--add-dir\n/tmp/linked"), "args: {args}");
        assert!(!args.contains("--verbose"), "qwen 不接受 --verbose: {args}");
        assert!(!args.contains("--input-format"), "args: {args}");
        assert!(!args.contains("--resume"), "args: {args}");

        // stdin 直接是用户消息原文（不是 stream-json 帧）
        let stdin_text = std::fs::read_to_string(&stdin_file).unwrap();
        assert_eq!(stdin_text, "打个招呼");

        let events = events.into_inner().unwrap();
        assert!(events.contains(&AgentEvent::TextDelta { delta: "你好，".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "世界".into() }));
        assert!(events.contains(&AgentEvent::ThinkingDelta { delta: "先想".into() }));
        // 重复的 tool_use id 只发一次
        assert_eq!(
            events
                .iter()
                .filter(|ev| matches!(ev, AgentEvent::ToolUse { id, .. } if id == "call_1"))
                .count(),
            1
        );
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::ToolUse { name, input, .. }
                if name == "write_file" && input["file_path"] == "index.html"
        )));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::ToolResult { tool_use_id, is_error: false, content }
                if tool_use_id == "call_1" && content == "File written"
        )));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::Result { subtype, is_error: false, duration_ms: Some(12), .. }
                if subtype == "success"
        )));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn uses_resume_flag_for_resumed_session() {
        let dir = std::env::temp_dir().join(format!("mainline-qwen-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-qwen-resume-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-qwen-resume-stdin-{suffix}.txt"));
        let script = fake_qwen_script(&dir, &args_file, &stdin_file);

        let plan = SessionPlan::Resume("qwen-session-1".into());
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "继续",
            &dir,
            &plan,
            &[],
            "test-system-prompt",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(result.session_id.as_deref(), Some("qwen-session-1"));

        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--resume\nqwen-session-1"), "args: {args}");
        assert!(!args.contains("--session-id"), "args: {args}");

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_kills_cli_and_keeps_partial_text() {
        let dir = std::env::temp_dir().join(format!("mainline-qwen-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("slow-qwen.sh");
        let body = r#"#!/usr/bin/env bash
cat >/dev/null
printf '%s\n' '{"type":"system","subtype":"init","session_id":"qwen-cancel"}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"停止前"}}}'
sleep 30
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let token = CancellationToken::new();
        let plan = SessionPlan::New("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee".into());
        let started = std::time::Instant::now();
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "hi",
            &dir,
            &plan,
            &[],
            "test-system-prompt",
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
        assert_eq!(result.session_id.as_deref(), Some("qwen-cancel"));
        assert_eq!(result.code, None);
        assert!(started.elapsed() < std::time::Duration::from_secs(10));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn uses_fallback_text_without_stream_deltas() {
        let dir = std::env::temp_dir().join(format!("mainline-qwen-fallback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fallback-qwen.sh");
        let body = r#"#!/usr/bin/env bash
cat >/dev/null
printf '%s\n' '{"type":"system","subtype":"init","session_id":"qwen-fallback"}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"整段"}]}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"回复"}]}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"duration_ms":1}'
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "hi",
            &dir,
            &SessionPlan::New("bbbbbbbb-cccc-dddd-eeee-ffffffffffff".into()),
            &[],
            "test-system-prompt",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(result.content, "整段回复");
        assert_eq!(result.session_id.as_deref(), Some("qwen-fallback"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_result_error_and_auth_hint() {
        let dir = std::env::temp_dir().join(format!("mainline-qwen-error-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("error-qwen.sh");
        let body = r#"#!/usr/bin/env bash
cat >/dev/null
printf '%s\n' '{"type":"system","subtype":"init","session_id":"qwen-auth"}'
printf '%s\n' '{"type":"result","subtype":"error","is_error":true,"duration_ms":3,"error":{"message":"No auth type is selected"}}'
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let err = run_stream_with_bin(
            script.to_str().unwrap(),
            "hi",
            &dir,
            &SessionPlan::New("cccccccc-dddd-eeee-ffff-000000000000".into()),
            &[],
            "test-system-prompt",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("No auth type is selected"), "unexpected error: {err}");
        assert!(err.contains("/auth"), "unexpected error: {err}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let err = run_stream_with_bin(
            "/nonexistent/qwen-for-mainline-test",
            "hi",
            &dir,
            &SessionPlan::New("x".into()),
            &[],
            "test-system-prompt",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("启动"), "unexpected error: {err}");
        assert!(err.contains("QWEN_BIN"), "unexpected error: {err}");
    }

    #[test]
    fn build_args_uses_qwen_flags_and_session_before_extra_args() {
        let new_args = build_args(
            &SessionPlan::New("abc".into()),
            &["--model".to_string(), "qwen3-coder-plus".to_string()],
            "sys",
        );
        assert_eq!(new_args[0], "--yolo");
        assert!(new_args.contains(&"--include-partial-messages".to_string()));
        assert!(!new_args.iter().any(|arg| arg == "--input-format"));
        assert!(!new_args.iter().any(|arg| arg == "--verbose"));
        let sid = new_args.iter().position(|a| a == "--session-id").unwrap();
        assert_eq!(new_args[sid + 1], "abc");
        let model = new_args.iter().position(|a| a == "--model").unwrap();
        assert!(sid < model);
        assert!(!new_args.iter().any(|a| a == "--resume"));

        let resume_args = build_args(&SessionPlan::Resume("abc".into()), &[], "sys");
        let resume = resume_args.iter().position(|a| a == "--resume").unwrap();
        assert_eq!(resume_args[resume + 1], "abc");
        assert!(!resume_args.iter().any(|a| a == "--session-id"));
    }

    #[test]
    fn build_args_skips_blank_system_prompt() {
        let args = build_args(&SessionPlan::New("abc".into()), &[], "   ");
        assert!(!args.iter().any(|a| a == "--append-system-prompt"));
        assert_eq!(stdin_message("hi", "   "), "hi");
    }

    #[test]
    fn large_system_prompt_falls_back_to_stdin() {
        let long = "字".repeat(system_prompt_arg_limit() / 3 + 1);
        assert!(long.len() > system_prompt_arg_limit());
        let args = build_args(&SessionPlan::New("abc".into()), &[], &long);
        assert!(!args.iter().any(|a| a == "--append-system-prompt"));
        let prompt = stdin_message("用户消息", &long);
        assert!(prompt.starts_with(&long));
        assert!(prompt.ends_with("\n\n用户消息"));
    }

    #[test]
    fn parses_error_details_from_qwen_result_frames() {
        let from_error = serde_json::json!({"error": {"message": "认证失败"}, "result": "ignored"});
        assert_eq!(result_error_detail(&from_error), "认证失败");
        let from_data = serde_json::json!({"error": {"data": {"message": "鉴权失败"}}});
        assert_eq!(result_error_detail(&from_data), "鉴权失败");
        let from_string_error = serde_json::json!({"error": "认证失败"});
        assert_eq!(result_error_detail(&from_string_error), "认证失败");
        let from_result = serde_json::json!({"result": "额度不足"});
        assert_eq!(result_error_detail(&from_result), "额度不足");
        let from_reason = serde_json::json!({"stop_reason": "tool_use_failed"});
        assert_eq!(result_error_detail(&from_reason), "stop_reason=tool_use_failed");
        assert_eq!(result_error_detail(&serde_json::json!({})), "CLI 返回错误");
    }
}

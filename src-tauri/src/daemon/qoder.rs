//! Qoder CLI（`qodercli`）适配：通过 `-p` + stream-json 输入/输出跑一轮对话。
//!
//! 与 Claude Code 的 stream-json 协议同源，参数与输出结构高度兼容，但有几处差异：
//! - 没有 `--verbose`；`--include-partial-messages` 支持 `content_block_delta` 增量事件。
//! - 权限跳过参数是 `--permission-mode bypass_permissions`（也有 `--yolo` 别名）。
//! - 推理强度参数是 `--reasoning-effort <level>`，由 `catalog` 生成的 extra_args 追加。
//! - 用户消息同样以 stream-json `user` 行写入 stdin；保持 stdin 打开到本轮 `result` 帧后再关闭，
//!   让 CLI 读到 EOF 完成退出。
//! - Qoder 的 stream-json 输入按轮串行读取，不支持本轮中途追加引导（引导会回退到停止后重发）。
//! - 新建会话用 `--session-id <id>`，续传用 `--resume <id>`；init 帧的 `session_id` 用于持久化。

use std::collections::HashSet;
use std::path::Path;
use std::process::Stdio;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::claude::{diff_artifacts, encode_user_message, kill_process_group, snapshot, tool_result_text};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 解析 Qoder CLI 可执行文件：`QODER_BIN` 环境变量 → 合并搜索路径上的 `qodercli` / `qoder`。
pub fn qoder_bin() -> String {
    executables::resolve_agent_bin("QODER_BIN", &["qodercli", "qoder"])
}

/// 组装 `qodercli -p` 的参数：固定参数 → 追加的系统提示词 → 会话参数（新建或续传）→ 额外参数
/// （`--model` / `--reasoning-effort` / `--add-dir`）。
pub fn build_args(session: &SessionPlan, extra_args: &[String], system_prompt: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--permission-mode",
        "bypass_permissions",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    // 稳定的系统提示词：每轮相同，利于缓存；每轮变化的 key 放在用户消息里
    if !system_prompt.trim().is_empty() {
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

/// 流式跑一轮 Qoder 对话：事件实时回调，结束时返回完整文本与产物路径；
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
    let bin = qoder_bin();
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
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、~/.qoder/entry、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等）。请确认已安装并登录 Qoder CLI（`qodercli login`），或设置环境变量 QODER_BIN 指向可执行文件绝对路径"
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

    // 用户消息以一行 stream-json 写入 stdin；保持打开到 result 帧后再关闭（EOF），
    // 让 CLI 在完成这一轮后正常退出。运行中引导不登记共享 stdin 槽位。
    {
        let Some(pipe) = stdin.as_mut() else {
            return Err("无法获取 CLI 的 stdin".to_string());
        };
        let line = encode_user_message(message);
        if let Err(err) = pipe.write_all(line.as_bytes()).await {
            return Err(format!("写入 CLI stdin 失败：{err}"));
        }
        if let Err(err) = pipe.flush().await {
            return Err(format!("刷新 CLI stdin 失败：{err}"));
        }
    }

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
                // 没有正文的 assistant 错误帧（例如认证失败）先记下，结束前没有 result 细节时使用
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
                // 本轮结束：关闭 stdin（EOF）让 CLI 退出
                drop(stdin.take());
            }
            _ => {}
        }
    }

    if cancelled {
        // 用户停止：终止整个进程组（含 CLI 启动的子进程），保留已生成的部分内容。
        // 先杀掉进程再关 stdin，避免正好有人在写 stdin 时卡在锁上。
        kill_process_group(pid);
        let _ = child.start_kill();
        drop(stdin.take());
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

    // 没有收到 result（EOF）时也确保 stdin 关闭，避免子进程等待输入而卡住
    drop(stdin.take());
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
        if let Some(err) = assistant_error {
            return Err(format!("CLI 返回错误：{err}"));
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

/// Qoder 的 error 字段可能是字符串，也可能是 `{ message }` 对象；提取非空消息。
fn error_message(value: &Value) -> Option<String> {
    let message = match value {
        Value::String(text) => text.trim(),
        Value::Object(_) => value
            .get("message")
            .and_then(Value::as_str)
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tokio_util::sync::CancellationToken;

    /// 假 Qoder CLI：把收到的参数写到 `args_file`，首条 stdin 消息写到 `stdin_file`，
    /// 然后按 Qoder 的 stream-json 协议输出各帧并生成一个产物文件。
    fn fake_qoder_script(dir: &Path, args_file: &Path, stdin_file: &Path) -> PathBuf {
        let script = dir.join("fake-qoder.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
IFS= read -r _msg || true
printf '%s\n' "$_msg" > "__STDIN_FILE__"
printf '%s\n' '{"type":"system","subtype":"init","model":"auto","session_id":"q-session-1","qodercli_version":"1.2.5"}'
printf '%s\n' '{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先想"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好，"}}}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"世界"}}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Write","input":{"file_path":"index.html","content":"<h1>hi</h1>"}}]}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Write","input":{"file_path":"index.html","content":"<h1>hi</h1>"}}]}}'
printf '%s' '<h1>hi</h1>' > index.html
printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","is_error":false,"content":"The file has been created."}]}}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"你好，世界"}]}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"duration_ms":12,"session_id":"q-session-1"}'
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__STDIN_FILE__", &stdin_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_qoder_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-qoder-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-qoder-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-qoder-stdin-{suffix}.txt"));
        let script = fake_qoder_script(&dir, &args_file, &stdin_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let extra = vec![
            "--model".to_string(),
            "auto".to_string(),
            "--reasoning-effort".to_string(),
            "high".to_string(),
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
        assert_eq!(result.session_id.as_deref(), Some("q-session-1"));
        assert_eq!(result.code, Some(0));

        // 参数：固定 stream-json 参数、追加系统提示词、session-id、模型与推理强度
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--input-format\nstream-json"), "args: {args}");
        assert!(args.contains("--output-format\nstream-json"), "args: {args}");
        assert!(args.contains("--include-partial-messages"), "args: {args}");
        assert!(args.contains("--permission-mode\nbypass_permissions"), "args: {args}");
        assert!(args.contains("--append-system-prompt\ntest-system-prompt"), "args: {args}");
        assert!(args.contains("--session-id\n11111111-2222-3333-4444-555555555555"), "args: {args}");
        assert!(args.contains("--model\nauto"), "args: {args}");
        assert!(args.contains("--reasoning-effort\nhigh"), "args: {args}");
        assert!(!args.contains("--verbose"), "qodercli 不接受 --verbose: {args}");
        assert!(!args.contains("--resume"), "args: {args}");

        // 首条 stdin 是合法 stream-json user 帧，正文为发送的消息
        let stdin_line = std::fs::read_to_string(&stdin_file).unwrap();
        let frame: Value = serde_json::from_str(stdin_line.trim()).unwrap();
        assert_eq!(frame["type"], "user");
        assert_eq!(frame["message"]["role"], "user");
        assert_eq!(frame["message"]["content"][0]["type"], "text");
        assert_eq!(frame["message"]["content"][0]["text"], "打个招呼");

        let events = events.into_inner().unwrap();
        assert!(events.contains(&AgentEvent::TextDelta { delta: "你好，".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "世界".into() }));
        assert!(events.contains(&AgentEvent::ThinkingDelta { delta: "先想".into() }));
        // 重复的 tool_use id 只发一次
        assert_eq!(
            events
                .iter()
                .filter(|ev| matches!(ev, AgentEvent::ToolUse { id, .. } if id == "toolu_1"))
                .count(),
            1
        );
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::ToolResult { tool_use_id, is_error: false, content }
                if tool_use_id == "toolu_1" && content == "The file has been created."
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
        let dir = std::env::temp_dir().join(format!("mainline-qoder-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-qoder-resume-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-qoder-resume-stdin-{suffix}.txt"));
        let script = fake_qoder_script(&dir, &args_file, &stdin_file);

        let plan = SessionPlan::Resume("q-session-1".into());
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
        assert_eq!(result.session_id.as_deref(), Some("q-session-1"));

        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--resume\nq-session-1"), "args: {args}");
        assert!(!args.contains("--session-id"), "args: {args}");

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_kills_cli_and_keeps_partial_text() {
        let dir = std::env::temp_dir().join(format!("mainline-qoder-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("slow-qoder.sh");
        let body = r#"#!/usr/bin/env bash
IFS= read -r _msg || true
printf '%s\n' '{"type":"system","subtype":"init","session_id":"q-cancel"}'
printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"停止前"}}}'
sleep 30
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        // 收到第一段文字后再停止，避免依赖固定时长（机器负载高时脚本启动可能较慢）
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
        assert_eq!(result.session_id.as_deref(), Some("q-cancel"));
        assert_eq!(result.code, None);
        // 没有等满 30 秒：说明挂起的进程被及时终止
        assert!(started.elapsed() < std::time::Duration::from_secs(10));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn uses_fallback_text_without_stream_deltas() {
        let dir = std::env::temp_dir().join(format!("mainline-qoder-fallback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fallback-qoder.sh");
        let body = r#"#!/usr/bin/env bash
IFS= read -r _msg || true
printf '%s\n' '{"type":"system","subtype":"init","session_id":"q-fallback"}'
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
        assert_eq!(result.session_id.as_deref(), Some("q-fallback"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_result_error_and_assistant_error() {
        let dir = std::env::temp_dir().join(format!("mainline-qoder-error-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let error_script = dir.join("error-qoder.sh");
        let body = r#"#!/usr/bin/env bash
IFS= read -r _msg || true
printf '%s\n' '{"type":"system","subtype":"init","session_id":"q-err"}'
printf '%s\n' '{"type":"result","subtype":"error","is_error":true,"duration_ms":3,"error":{"message":"额度已用尽"},"result":"fallback result text"}'
"#;
        std::fs::write(&error_script, body).unwrap();
        std::fs::set_permissions(&error_script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let err = run_stream_with_bin(
            error_script.to_str().unwrap(),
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
        assert!(err.contains("额度已用尽"), "unexpected error: {err}");

        let assistant_error_script = dir.join("assistant-error-qoder.sh");
        let body = r#"#!/usr/bin/env bash
IFS= read -r _msg || true
printf '%s\n' '{"type":"system","subtype":"init","session_id":"q-auth"}'
printf '%s\n' '{"type":"assistant","message":{"role":"assistant","content":[]},"error":"authentication_failed"}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"duration_ms":1}'
"#;
        std::fs::write(&assistant_error_script, body).unwrap();
        std::fs::set_permissions(&assistant_error_script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let err = run_stream_with_bin(
            assistant_error_script.to_str().unwrap(),
            "hi",
            &dir,
            &SessionPlan::New("dddddddd-eeee-ffff-0000-111111111111".into()),
            &[],
            "test-system-prompt",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("authentication_failed"), "unexpected error: {err}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let err = run_stream_with_bin(
            "/nonexistent/qodercli-for-mainline-test",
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
        assert!(err.contains("QODER_BIN"), "unexpected error: {err}");
    }

    #[test]
    fn build_args_uses_qoder_flags_and_session_before_extra_args() {
        let new_args = build_args(
            &SessionPlan::New("abc".into()),
            &["--model".to_string(), "auto".to_string(), "--reasoning-effort".to_string(), "high".to_string()],
            "sys",
        );
        assert_eq!(new_args[0], "-p");
        assert!(!new_args.iter().any(|arg| arg == "--verbose"));
        assert!(new_args.contains(&"--include-partial-messages".to_string()));
        let perm = new_args.iter().position(|a| a == "--permission-mode").unwrap();
        assert_eq!(new_args[perm + 1], "bypass_permissions");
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
    }

    #[test]
    fn parses_error_details_from_qoder_result_frames() {
        let from_error = serde_json::json!({"error": {"message": "认证失败"}, "result": "ignored"});
        assert_eq!(result_error_detail(&from_error), "认证失败");
        let from_string_error = serde_json::json!({"error": "认证失败"});
        assert_eq!(result_error_detail(&from_string_error), "认证失败");
        let from_result = serde_json::json!({"result": "额度不足"});
        assert_eq!(result_error_detail(&from_result), "额度不足");
        let from_reason = serde_json::json!({"stop_reason": "tool_use_failed"});
        assert_eq!(result_error_detail(&from_reason), "stop_reason=tool_use_failed");
        assert_eq!(result_error_detail(&serde_json::json!({})), "CLI 返回错误");
    }
}

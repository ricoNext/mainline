//! DeepSeek TUI / Codewhale（`codewhale`，兼容旧 `deepseek`）适配：
//! 通过 `exec --auto --output-format stream-json` 跑一轮流式对话。
//!
//! 为什么不用 plain / `--json`：
//! - plain 文本模式只有正文增量，没有工具调用、usage 与会话 ID；
//! - `--json` 结束后才输出单个汇总对象，不能实时流式；
//! - `stream-json` 逐行输出 `content` / `tool_use` / `tool_result` /
//!   `session_capture` / `done` / `error`，可实时展示并保存可续传的会话 ID。
//!
//! 要点：
//! - 提示词通过 `--prompt-file -` 从 stdin 读取（长提示词不受 argv 限制）；
//! - 续传使用 `--resume <saved_session_id>`；`session_capture.saved_session_id` 才是
//!   真正可恢复的 ID，`metadata.session_id` 只是脱敏指纹；
//! - exec 流没有思考增量，也不支持单独的系统提示词消息：系统提示词拼在用户消息前；
//! - 推理强度使用 `--reasoning-effort <auto|off|low|medium|high|max>`；
//! - 取消没有协议命令，直接终止整个进程组并保留已生成的部分文本。

use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::claude::{
    MAX_TOOL_OUTPUT_CHARS, diff_artifacts, kill_process_group, snapshot, truncate_chars,
};
use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 解析 DeepSeek / Codewhale 可执行文件：
/// `CODEWHALE_BIN` / `DEEPSEEK_BIN` 环境变量 → 合并搜索路径上的
/// `codewhale` / `codew` / 旧 `deepseek` / `deepseek-tui`。
pub fn deepseek_bin() -> String {
    for key in ["CODEWHALE_BIN", "DEEPSEEK_BIN"] {
        if let Ok(value) = std::env::var(key) {
            let value = value.trim();
            if !value.is_empty() {
                return value.to_string();
            }
        }
    }
    executables::resolve_agent_bin("CODEWHALE_BIN", &["codewhale", "codew", "deepseek", "deepseek-tui"])
}

/// 从 catalog 额外参数解析模型与推理强度（忽略 `--add-dir`，关联目录说明在提示词里）。
#[derive(Debug, Default, PartialEq, Eq)]
struct RunConfig {
    model: Option<String>,
    effort: Option<String>,
}

fn parse_extra_args(extra_args: &[String]) -> RunConfig {
    let mut config = RunConfig::default();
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
            "--reasoning-effort" | "--effort" => {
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

/// 组装 `codewhale --workspace <cwd> exec ...` 参数。
pub fn build_args(cwd: &Path, session: &SessionPlan, extra_args: &[String]) -> Vec<String> {
    let config = parse_extra_args(extra_args);
    let mut args: Vec<String> = vec![
        "--workspace".to_string(),
        cwd.display().to_string(),
        "exec".to_string(),
        "--auto".to_string(),
        "--output-format".to_string(),
        "stream-json".to_string(),
    ];
    if let Some(model) = config.model {
        args.push("--model".to_string());
        args.push(model);
    }
    if let Some(effort) = config.effort {
        args.push("--reasoning-effort".to_string());
        args.push(effort);
    }
    if let SessionPlan::Resume(id) = session {
        args.push("--resume".to_string());
        args.push(id.clone());
    }
    args.push("--prompt-file".to_string());
    args.push("-".to_string());
    args
}

fn compose_prompt(system_prompt: &str, message: &str) -> String {
    if system_prompt.trim().is_empty() {
        message.to_string()
    } else {
        format!("{system_prompt}\n\n{message}")
    }
}

fn error_detail(frame: &Value) -> Option<String> {
    let value = frame.get("error")?;
    let text = match value {
        Value::String(text) => text.trim(),
        Value::Object(_) => value
            .get("message")
            .and_then(Value::as_str)
            .map(str::trim)
            .or_else(|| value.pointer("/data/message").and_then(Value::as_str).map(str::trim))
            .unwrap_or(""),
        _ => "",
    };
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

/// Codewhale 流式跑一轮对话：事件实时回调，结束时返回完整文本与产物路径；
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
    let bin = deepseek_bin();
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
    let started_at = Instant::now();
    let prompt = compose_prompt(system_prompt, message);

    let mut cmd = Command::new(bin);
    executables::apply_child_env(&mut cmd, bin);
    cmd.args(build_args(cwd, session, extra_args))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|err| {
        format!(
            "启动 `{bin}` 失败：{err}。已搜索当前 PATH 及常见用户工具链目录（~/.local/bin、~/.codewhale/bin、~/.bun/bin、Vite+、Homebrew、npm/pnpm、nvm/fnm/mise 等）。请确认已安装 DeepSeek CLI / Codewhale 并完成认证（配置 DEEPSEEK_API_KEY 或运行 `codewhale auth set --provider deepseek --api-key-stdin`），或设置环境变量 CODEWHALE_BIN / DEEPSEEK_BIN 指向可执行文件绝对路径"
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

    // `--prompt-file -` 从 stdin 读取整段提示词；写完关闭 stdin（EOF）后开始运行。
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

    // 续传时先以请求的会话 ID 兜底；新会话等待 `session_capture.saved_session_id`。
    let mut session_id = match session {
        SessionPlan::Resume(id) => Some(id.clone()),
        SessionPlan::New(_) => None,
    };
    let mut lines = BufReader::new(stdout).lines();
    let mut text = String::new();
    let mut stream_error: Option<String> = None;
    let mut saw_done = false;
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
                    stream_error.get_or_insert_with(|| format!("读取 CLI 输出失败：{err}"));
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
            Some("content") => {
                if let Some(chunk) = frame
                    .get("content")
                    .and_then(Value::as_str)
                    .filter(|chunk| !chunk.is_empty())
                {
                    text.push_str(chunk);
                    emit(AgentEvent::TextDelta {
                        delta: chunk.to_string(),
                    });
                }
            }
            Some("tool_use") => {
                let id = frame.get("id").and_then(Value::as_str).unwrap_or("");
                let name = frame.get("name").and_then(Value::as_str).unwrap_or("");
                emit(AgentEvent::ToolUse {
                    id: id.to_string(),
                    name: if name.trim().is_empty() { "Tool".to_string() } else { name.to_string() },
                    input: frame.get("input").cloned().unwrap_or(Value::Null),
                });
            }
            Some("tool_result") => {
                let id = frame.get("id").and_then(Value::as_str).unwrap_or("");
                let output = frame.get("output").and_then(Value::as_str).unwrap_or("");
                let status = frame.get("status").and_then(Value::as_str).unwrap_or("success");
                emit(AgentEvent::ToolResult {
                    tool_use_id: id.to_string(),
                    is_error: status != "success",
                    content: truncate_chars(output, MAX_TOOL_OUTPUT_CHARS),
                });
            }
            Some("session_capture") => {
                if let Some(id) = frame
                    .get("saved_session_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                {
                    session_id = Some(id.to_string());
                }
            }
            Some("error") => {
                if stream_error.is_none() {
                    stream_error = Some(error_detail(&frame).unwrap_or_else(|| "CLI 返回错误".to_string()));
                }
            }
            Some("done") => {
                saw_done = true;
                if stream_error.is_none() {
                    emit(AgentEvent::Result {
                        subtype: "completed".to_string(),
                        is_error: false,
                        duration_ms: Some(started_at.elapsed().as_millis() as u64),
                    });
                }
                break;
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
            content: text,
            artifact_paths: diff_artifacts(&before, &after),
            code: None,
            session_id,
            cancelled: true,
        });
    }

    // 等进程退出；超时则终止整个进程组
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
    let code = status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "unknown".to_string());

    if let Some(detail) = stream_error {
        let hint = auth_hint_suffix(&detail);
        if !status.success() {
            return Err(format!("CLI 执行失败（退出码 {code}）：{detail}{hint}{tail_suffix}"));
        }
        return Err(format!("CLI 返回错误：{detail}{hint}{tail_suffix}"));
    }
    if !status.success() {
        return Err(format!("CLI 执行失败（退出码 {code}）{tail_suffix}"));
    }
    if !saw_done {
        return Err(format!("CLI 没有返回 done 帧{tail_suffix}"));
    }
    let Some(session_id) = session_id else {
        return Err(format!("CLI 没有返回 session_capture 会话 ID{tail_suffix}"));
    };
    if text.trim().is_empty() {
        return Err(format!("CLI 没有返回文本内容{tail_suffix}"));
    }

    let after = snapshot(cwd);
    Ok(RunResult {
        content: text,
        artifact_paths: diff_artifacts(&before, &after),
        code: status.code(),
        session_id: Some(session_id),
        cancelled: false,
    })
}

/// 认证失败时附带 DeepSeek / Codewhale 的登录提示。
fn auth_hint_suffix(detail: &str) -> &'static str {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("api key")
        || lower.contains("authentication")
        || lower.contains("unauthorized")
        || lower.contains("missing_credential")
        || lower.contains("deepseek_api_key")
    {
        "。请设置 DEEPSEEK_API_KEY 环境变量，或运行 `codewhale auth set --provider deepseek --api-key-stdin` 完成认证"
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

    fn fake_deepseek_script(dir: &Path, args_file: &Path, stdin_file: &Path) -> PathBuf {
        let script = dir.join("fake-deepseek.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
cat > "__STDIN_FILE__"
printf '%s\n' '{"type":"turn_usage","turn":1,"input_tokens":12,"output_tokens":7,"duration_ms":3,"schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s\n' '{"type":"tool_use","name":"bash","id":"call_1","input":{"command":"echo hi"},"started_at":"2026-12-25T07:57:05Z","schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s' '<h1>hi</h1>' > index.html
printf '%s\n' '{"type":"tool_result","id":"call_1","name":"bash","output":"hi\n","status":"success","schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s\n' '{"type":"content","content":"你好","schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s\n' '{"type":"content","content":"，世界","schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s\n' '{"type":"session_capture","content":"<redacted:abc>","saved_session_id":"sess-deepseek-1","schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s\n' '{"type":"done","schema_version":1,"schema":"codewhale.exec-stream"}'
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__STDIN_FILE__", &stdin_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_deepseek_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-deepseek-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-deepseek-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-deepseek-stdin-{suffix}.txt"));
        let script = fake_deepseek_script(&dir, &args_file, &stdin_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let extra = vec![
            "--model".to_string(),
            "deepseek-flash".to_string(),
            "--reasoning-effort".to_string(),
            "high".to_string(),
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
        assert_eq!(result.session_id.as_deref(), Some("sess-deepseek-1"));
        assert_eq!(result.code, Some(0));
        assert!(!result.cancelled);

        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--workspace"), "args: {args}");
        assert!(args.contains("exec\n--auto"), "args: {args}");
        assert!(args.contains("--output-format\nstream-json"), "args: {args}");
        assert!(args.contains("--model\ndeepseek-flash"), "args: {args}");
        assert!(args.contains("--reasoning-effort\nhigh"), "args: {args}");
        assert!(args.contains("--prompt-file\n-"), "args: {args}");
        assert!(!args.contains("--add-dir"), "关联目录不应传给 CLI: {args}");
        assert!(!args.contains("--resume"), "args: {args}");

        // 系统提示词前置到 stdin 提示词里，用户消息在最后
        let stdin_text = std::fs::read_to_string(&stdin_file).unwrap();
        assert_eq!(stdin_text, "test-system-prompt\n\n打个招呼");

        let events = events.into_inner().unwrap();
        assert!(events.contains(&AgentEvent::TextDelta { delta: "你好".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "，世界".into() }));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::ToolUse { id, name, input }
                if id == "call_1" && name == "bash" && input["command"] == "echo hi"
        )));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::ToolResult { tool_use_id, is_error: false, content }
                if tool_use_id == "call_1" && content == "hi\n"
        )));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::Result { subtype, is_error: false, .. } if subtype == "completed"
        )));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn uses_resume_flag_and_keeps_planned_session_id() {
        let dir = std::env::temp_dir().join(format!("mainline-deepseek-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-deepseek-resume-args-{suffix}.txt"));
        let stdin_file = std::env::temp_dir().join(format!("mainline-deepseek-resume-stdin-{suffix}.txt"));
        let script = dir.join("resume-deepseek.sh");
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
cat > "__STDIN_FILE__"
printf '%s\n' '{"type":"content","content":"继续完成","schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s\n' '{"type":"done","schema_version":1,"schema":"codewhale.exec-stream"}'
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__STDIN_FILE__", &stdin_file.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let plan = SessionPlan::Resume("sess-old-123".into());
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
        assert_eq!(result.content, "继续完成");
        assert_eq!(result.session_id.as_deref(), Some("sess-old-123"));

        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.contains("--resume\nsess-old-123"), "args: {args}");

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&stdin_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_kills_cli_and_keeps_partial_text() {
        let dir = std::env::temp_dir().join(format!("mainline-deepseek-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("slow-deepseek.sh");
        let body = r#"#!/usr/bin/env bash
cat >/dev/null
printf '%s\n' '{"type":"session_capture","content":"<redacted:x>","saved_session_id":"sess-cancel","schema_version":1,"schema":"codewhale.exec-stream"}'
printf '%s\n' '{"type":"content","content":"停止前","schema_version":1,"schema":"codewhale.exec-stream"}'
sleep 30
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let token = CancellationToken::new();
        let plan = SessionPlan::New("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee".into());
        let started = Instant::now();
        let result = run_stream_with_bin(
            script.to_str().unwrap(),
            "hi",
            &dir,
            &plan,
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
        assert_eq!(result.session_id.as_deref(), Some("sess-cancel"));
        assert_eq!(result.code, None);
        assert!(started.elapsed() < Duration::from_secs(10));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_error_frame_even_when_exit_code_is_zero() {
        let dir = std::env::temp_dir().join(format!("mainline-deepseek-error-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("error-deepseek.sh");
        let body = r#"#!/usr/bin/env bash
cat >/dev/null
printf '%s\n' '{"type":"error","error":"authentication failed: missing API key","schema_version":1,"schema":"codewhale.exec-stream"}'
exit 0
"#;
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let err = run_stream_with_bin(
            script.to_str().unwrap(),
            "hi",
            &dir,
            &SessionPlan::New("cccccccc-dddd-eeee-ffff-000000000000".into()),
            &[],
            "",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("authentication failed"), "unexpected error: {err}");
        assert!(err.contains("DEEPSEEK_API_KEY"), "unexpected error: {err}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let err = run_stream_with_bin(
            "/nonexistent/codewhale-for-mainline-test",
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
        assert!(err.contains("CODEWHALE_BIN"), "unexpected error: {err}");
    }

    #[test]
    fn build_args_maps_model_effort_resume_and_ignores_add_dir() {
        let cwd = Path::new("/tmp/ws");
        let args = build_args(
            cwd,
            &SessionPlan::New("abc".into()),
            &[
                "--model".to_string(),
                "deepseek-flash".to_string(),
                "--reasoning-effort".to_string(),
                "max".to_string(),
                "--add-dir".to_string(),
                "/tmp/other".to_string(),
            ],
        );
        assert_eq!(args[0], "--workspace");
        assert_eq!(args[1], "/tmp/ws");
        let exec = args.iter().position(|a| a == "exec").unwrap();
        assert_eq!(args[exec + 1], "--auto");
        assert!(args.contains(&"stream-json".to_string()));
        assert!(args.contains(&"deepseek-flash".to_string()));
        assert!(args.contains(&"max".to_string()));
        assert_eq!(args[args.len() - 2], "--prompt-file");
        assert_eq!(args[args.len() - 1], "-");
        assert!(!args.iter().any(|a| a == "--add-dir"));
        assert!(!args.iter().any(|a| a == "--resume"));

        let resume_args = build_args(cwd, &SessionPlan::Resume("sess-1".into()), &[]);
        let resume = resume_args.iter().position(|a| a == "--resume").unwrap();
        assert_eq!(resume_args[resume + 1], "sess-1");
    }
}

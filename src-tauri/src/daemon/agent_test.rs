//! 本机 CLI 连接测试：在临时工作目录里发送一条极小的测试提示词，
//! 走与正式对话相同的 `run_stream` 链路，验证 CLI 可启动并能返回模型回复。

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio_util::sync::CancellationToken;

use super::events::{AgentEvent, RunResult};
use super::sessions::{self, SessionPlan};
use super::{catalog, claude, codebuddy, codex, deepseek, deepseek_harness, detection, grok, kimi, mimo, opencode, pi, qoder, qwen, trae_cli};

/// 与欢迎页「测试」按钮对应的最小提示词
const TEST_PROMPT: &str = "Reply with only: ok";
/// 连接测试整体超时（CLI 启动 + 模型回复）
const TEST_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTestResult {
    pub ok: bool,
    /// success / agent_not_installed / agent_spawn_failed / timeout / unknown
    pub kind: String,
    pub agent_name: String,
    pub latency_ms: u64,
    pub sample: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

fn failed(
    kind: &str,
    agent_name: &str,
    start: Instant,
    detail: Option<String>,
) -> AgentTestResult {
    AgentTestResult {
        ok: false,
        kind: kind.to_string(),
        agent_name: agent_name.to_string(),
        latency_ms: start.elapsed().as_millis().min(u64::MAX as u128) as u64,
        sample: String::new(),
        detail,
    }
}

fn sample_of(content: &str) -> String {
    let compact = content.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = compact.chars().take(80).collect();
    if compact.chars().count() > 80 {
        out.push('…');
    }
    out
}

fn classify_error(err: &str) -> &'static str {
    let lower = err.to_lowercase();
    if lower.contains("启动") || lower.contains("spawn") || lower.contains("no such file") || lower.contains("not found") || lower.contains("enoent") {
        "agent_spawn_failed"
    } else {
        "unknown"
    }
}

async fn dispatch(
    agent_id: &str,
    message: &str,
    workspace: &std::path::Path,
    plan: &SessionPlan,
    extra_args: &[String],
    system_prompt: &str,
    stdin_slot: &claude::SharedStdin,
    emit: &(impl Fn(AgentEvent) + Send + Sync),
    cancel: &CancellationToken,
) -> Result<RunResult, String> {
    match agent_id {
        "claude" => {
            claude::run_stream(
                &claude::claude_bin(),
                message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                stdin_slot,
                emit,
                cancel,
            )
            .await
        }
        "codebuddy" => {
            codebuddy::run_stream(message, workspace, plan, extra_args, system_prompt, stdin_slot, emit, cancel).await
        }
        "codex" => codex::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "grok-build" => grok::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "opencode" => opencode::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "qoder" => qoder::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "trae-cli" => trae_cli::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "kimi" => kimi::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "pi" => pi::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "qwen" => qwen::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "mimo" => mimo::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "deepseek" => deepseek::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await,
        "deepseek-harness" => {
            deepseek_harness::run_stream(message, workspace, plan, extra_args, system_prompt, emit, cancel).await
        }
        _ => unreachable!("resolve_agent_id 已校验渠道"),
    }
}

/// 发送极小的测试提示词以验证本机 CLI 连接；总是返回结构化结果，
/// 由前端按 `ok` / `kind` 渲染对应的成功或失败文案。
#[tauri::command]
pub async fn test_agent(
    agent: Option<String>,
    model: Option<String>,
    effort: Option<String>,
) -> Result<AgentTestResult, String> {
    let start = Instant::now();
    let agent_id = super::resolve_agent_id(agent)?;
    let detections = detection::detect_all(None).await;
    let detection = detections.iter().find(|d| d.id == agent_id);
    let agent_name = detection.map(|d| d.name.clone()).unwrap_or_else(|| agent_id.to_string());

    if let Some(d) = detection {
        if !d.available {
            let detail = d.message.clone().or_else(|| d.detail.clone());
            return Ok(failed("agent_not_installed", &agent_name, start, detail));
        }
    }

    let extra_args = match catalog::cli_args(agent_id, model.as_deref(), effort.as_deref()).await {
        Ok(args) => args,
        Err(err) => return Ok(failed("unknown", &agent_name, start, Some(err))),
    };

    let workspace: PathBuf = std::env::temp_dir().join(format!("mainline-agent-test-{}", sessions::fresh_session_id()));
    if let Err(err) = std::fs::create_dir_all(&workspace) {
        return Ok(failed("unknown", &agent_name, start, Some(format!("无法创建临时目录：{err}"))));
    }

    let plan = SessionPlan::New(sessions::fresh_session_id());
    let stdin_slot = claude::shared_stdin();
    let cancel = CancellationToken::new();
    let emit = |_event: AgentEvent| {};
    let run = dispatch(
        agent_id,
        TEST_PROMPT,
        &workspace,
        &plan,
        &extra_args,
        "",
        &stdin_slot,
        &emit,
        &cancel,
    );
    tokio::pin!(run);

    let outcome = tokio::select! {
        result = &mut run => Some(result),
        _ = tokio::time::sleep(TEST_TIMEOUT) => {
            cancel.cancel();
            None
        }
    };
    // 超时后给取消后的清理留一点时间，再清理临时工作目录
    if outcome.is_none() {
        let _ = tokio::time::timeout(Duration::from_secs(2), &mut run).await;
    }
    let _ = std::fs::remove_dir_all(&workspace);

    match outcome {
        None => Ok(AgentTestResult {
            ok: false,
            kind: "timeout".to_string(),
            agent_name,
            latency_ms: start.elapsed().as_millis().min(u64::MAX as u128) as u64,
            sample: String::new(),
            detail: Some(format!("{}ms", TEST_TIMEOUT.as_millis())),
        }),
        Some(Err(err)) => Ok(failed(classify_error(&err), &agent_name, start, Some(err))),
        Some(Ok(result)) => {
            let ok = !result.cancelled && result.code.map(|code| code == 0).unwrap_or(true);
            let sample = sample_of(&result.content);
            if ok {
                Ok(AgentTestResult {
                    ok: true,
                    kind: "success".to_string(),
                    agent_name,
                    latency_ms: start.elapsed().as_millis().min(u64::MAX as u128) as u64,
                    sample,
                    detail: None,
                })
            } else {
                let detail = if result.cancelled {
                    "测试已取消".to_string()
                } else {
                    format!(
                        "CLI 退出码 {} {}",
                        result.code.unwrap_or(-1),
                        result.content.trim()
                    )
                    .trim()
                    .to_string()
                };
                Ok(failed("unknown", &agent_name, start, Some(detail)))
            }
        }
    }
}

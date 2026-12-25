//! Kimi CLI（`kimi`，Kimi Code CLI 2.x）适配：通过 `kimi acp` 的 ACP stdio JSON-RPC 跑一轮对话。
//!
//! 与 OpenCode 的差异：
//! - 启动参数为 `acp`；有系统提示词时写成带 frontmatter 的临时 agent 文件，通过
//!   `--agent-file <绝对路径> acp` 启动（agent 在 `session/new` 时绑定）；
//! - 会话 ID 使用 Kimi 服务端返回的 `session_...`，续传走 `session/resume`（不重放历史）；
//! - 推理强度配置项为 `thinking`（模型为 `model`）；不强制切 mode；
//! - 未登录时 `session/new` 会返回 `-32000 Authentication required`，错误信息附带
//!   `kimi login` / `kimi acp --login` 指引；
//! - Kimi 的工具名与入参已经是 snake_case（`path` / `old_string` / `new_string`），
//!   权限请求按 `kind` 选择允许项。
//!
//! 通用 ACP 协议逻辑在 [`super::acp`]。

use std::path::Path;

use tokio_util::sync::CancellationToken;

use super::acp::{self, KIMI};
use super::events::{AgentEvent, RunResult};
use super::sessions::SessionPlan;

/// 解析 Kimi CLI 可执行文件：`KIMI_BIN` 环境变量 → 合并搜索路径上的 `kimi`。
pub fn kimi_bin() -> String {
    KIMI.bin()
}

/// 流式跑一轮 Kimi CLI 对话：事件实时回调，结束时返回完整文本与产物路径；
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
    let bin = kimi_bin();
    acp::run_stream_with_bin(
        &KIMI,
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

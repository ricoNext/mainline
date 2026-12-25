//! Trae CLI（`traecli`）适配：通过 `traecli acp serve --yolo` 的 ACP stdio JSON-RPC 跑一轮对话。
//!
//! 与 OpenCode 的差异：
//! - 启动参数为 `acp serve --yolo`（没有 `--cwd`，工作目录由子进程 cwd 与 ACP
//!   `session/new|resume` 的 `cwd` 提供）；
//! - 系统提示词通过 `session/new` / `session/resume` 的 `systemPrompt`（append）传入；
//! - 推理强度配置项为 `reasoning_effort`（模型为 `model`）；
//! - 未登录时 `session/new` 会返回 `-32000 Authentication required`，错误信息附带
//!   `traecli login` 指引。
//!
//! 通用 ACP 协议逻辑在 [`super::acp`]。

use std::path::Path;

use tokio_util::sync::CancellationToken;

use super::acp::{self, TRAE_CLI};
use super::events::{AgentEvent, RunResult};
use super::sessions::SessionPlan;

/// 解析 Trae CLI 可执行文件：`TRAE_CLI_BIN` 环境变量 → 合并搜索路径上的
/// `traecli` / `trae-cli` / `traex`。
pub fn trae_cli_bin() -> String {
    TRAE_CLI.bin()
}

/// 流式跑一轮 Trae CLI 对话：事件实时回调，结束时返回完整文本与产物路径；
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
    let bin = trae_cli_bin();
    acp::run_stream_with_bin(
        &TRAE_CLI,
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

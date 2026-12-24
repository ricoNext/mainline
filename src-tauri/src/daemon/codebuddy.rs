//! CodeBuddy Code 适配：与 Claude Code 兼容的 CLI（`codebuddy`，短别名 `cbc`）。
//!
//! 参数面与 stream-json 线协议与 Claude Code 一致，所以直接复用
//! `claude::run_sync` 的拉起与解析逻辑；这里只负责解析可执行文件。

use std::path::Path;

use tokio_util::sync::CancellationToken;

use super::events::{AgentEvent, RunResult};
use super::executables;
use super::sessions::SessionPlan;

/// 解析 CodeBuddy 可执行文件：
/// 1. `CODEBUDDY_BIN` 环境变量显式指定
/// 2. 合并搜索路径（PATH + 常见用户工具链目录）上的 `codebuddy`
/// 3. 合并搜索路径上的短别名 `cbc`
/// 4. 兜底返回 `codebuddy`（交给 spawn 报错）
pub fn codebuddy_bin() -> String {
    executables::resolve_agent_bin("CODEBUDDY_BIN", &["codebuddy", "cbc"])
}

/// 流式跑一轮 CodeBuddy 对话：事件实时回调，结束时返回完整文本与产物路径；
/// `cancel` 被取消时终止进程（见 `claude::run_stream`）。
pub async fn run_stream<F>(
    message: &str,
    cwd: &Path,
    session: &SessionPlan,
    extra_args: &[String],
    system_prompt: &str,
    stdin_slot: &super::claude::SharedStdin,
    emit: &F,
    cancel: &CancellationToken,
) -> Result<RunResult, String>
where
    F: Fn(AgentEvent) + Send + Sync,
{
    let bin = codebuddy_bin();
    super::claude::run_stream(
        &bin,
        message,
        cwd,
        session,
        extra_args,
        system_prompt,
        stdin_slot,
        emit,
        cancel,
    )
    .await
}

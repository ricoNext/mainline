//! CodeBuddy Code 适配：与 Claude Code 兼容的 CLI（`codebuddy`，短别名 `cbc`）。
//!
//! 参数面与 stream-json 线协议与 Claude Code 一致，所以直接复用
//! `claude::run_sync` 的拉起与解析逻辑；这里只负责解析可执行文件。

use std::path::{Path, PathBuf};

use tokio_util::sync::CancellationToken;

use super::events::{AgentEvent, RunResult};
use super::sessions::SessionPlan;

/// 解析 CodeBuddy 可执行文件：
/// 1. `CODEBUDDY_BIN` 环境变量显式指定
/// 2. PATH 上的 `codebuddy`
/// 3. PATH 上的短别名 `cbc`
/// 4. 兜底返回 `codebuddy`（交给 spawn 报错）
pub fn codebuddy_bin() -> String {
    if let Ok(value) = std::env::var("CODEBUDDY_BIN") {
        let value = value.trim().to_string();
        if !value.is_empty() {
            return value;
        }
    }
    find_on_path("codebuddy")
        .or_else(|| find_on_path("cbc"))
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|| "codebuddy".to_string())
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_env) {
        let candidate = dir.join(name);
        if !candidate.is_file() {
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&candidate) {
                if meta.permissions().mode() & 0o111 != 0 {
                    return Some(candidate);
                }
            }
        }
        #[cfg(not(unix))]
        return Some(candidate);
    }
    None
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

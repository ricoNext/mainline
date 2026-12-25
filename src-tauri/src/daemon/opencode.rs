//! OpenCode CLI（`opencode`）适配：通过 `opencode acp` 的 ACP（Agent Client Protocol）
//! stdio JSON-RPC 2.0 跑一轮对话。
//!
//! 为什么不用 `opencode run --format json`：
//! - `run --format json` 只在消息 part 完成时输出整段 `text`，没有 token 级增量；
//! - ACP 模式会推送 `agent_message_chunk` / `agent_thought_chunk` / `tool_call` /
//!   `tool_call_update`，可以实时流式呈现，并支持会话续传（`session/resume`）。
//!
//! 通用 ACP 协议实现在 [`super::acp`]；本模块只提供 OpenCode 的差异配置（可执行文件、
//! `OPENCODE_BIN`、`acp --cwd <cwd>`、`OPENCODE_CONFIG_CONTENT` 系统提示词、`effort` 配置项、
//! 以及 build 模式切换）。

use std::path::Path;

use tokio_util::sync::CancellationToken;

use super::acp::{self, OPENCODE};
use super::events::{AgentEvent, RunResult};
use super::sessions::SessionPlan;

/// 解析 OpenCode 可执行文件：`OPENCODE_BIN` 环境变量 → 合并搜索路径上的 `opencode`。
pub fn opencode_bin() -> String {
    OPENCODE.bin()
}

/// 流式跑一轮 OpenCode 对话：事件实时回调，结束时返回完整文本与产物路径；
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
    acp::run_stream(
        &OPENCODE,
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use serde_json::Value;

    fn fake_opencode_script(
        dir: &Path,
        args_file: &Path,
        env_file: &Path,
        perm_file: &Path,
        rules_file: &Path,
    ) -> PathBuf {
        let script = dir.join("fake-opencode.sh");
        let rules_live_file = format!("{}.rules-live", args_file.display());
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
printf '%s' "${OPENCODE_CONFIG_CONTENT:-}" > "__ENV_FILE__"
RULES_PATH=$(printf '%s' "${OPENCODE_CONFIG_CONTENT:-}" | sed -n 's/.*"instructions":\["\([^"]*\)"\].*/\1/p')
if [ -n "$RULES_PATH" ] && [ -f "$RULES_PATH" ]; then
  cat "$RULES_PATH" > "__RULES_FILE__"
fi
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
      ;;
    *'"method":"session/new"'*)
      # 系统提示词文件应在 session/new 时仍然存在
      RULES_LIVE=""
      if [ -n "$RULES_PATH" ] && [ -f "$RULES_PATH" ]; then RULES_LIVE=yes; fi
      printf '%s' "$RULES_LIVE" > "__RULES_LIVE_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"ses_test_123","configOptions":[{"id":"mode","currentValue":"build","options":[{"value":"build"}]}]}}'
      ;;
    *'"configId":"model"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"configOptions":[]}}'
      ;;
    *'"configId":"effort"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"configOptions":[]}}'
      ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_thought_chunk","messageId":"msg_t1","content":{"type":"text","text":"先想"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_thought_chunk","messageId":"msg_t1","content":{"type":"text","text":"一下"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call","toolCallId":"call_1","title":"bash","kind":"execute","status":"pending","rawInput":{"cwd":"__DIR__"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":"perm-1","method":"session/request_permission","params":{"sessionId":"ses_test_123","options":[{"optionId":"allow-once","name":"Allow once","kind":"allow_once"},{"optionId":"reject-once","name":"Reject","kind":"reject_once"}]}}'
      IFS= read -r perm_response || true
      printf '%s\n' "$perm_response" > "__PERM_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"in_progress","kind":"execute","rawInput":{"command":"echo hi","cwd":"__DIR__"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"hi\n"}}],"rawOutput":{"output":"hi\n","metadata":{"exit":0}}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call","toolCallId":"call_2","title":"edit","kind":"edit","status":"pending","rawInput":{}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_2","status":"in_progress","kind":"edit","rawInput":{"filePath":"__DIR__/index.html","oldString":"world","newString":"there"}}}}'
      printf '%s\n' '<h1>hi</h1>' > "__DIR__/index.html"
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_2","status":"completed","content":[{"type":"content","content":{"type":"text","text":"Edit applied successfully."}}]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_message_chunk","messageId":"msg_1","content":{"type":"text","text":"你好"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_test_123","update":{"sessionUpdate":"agent_message_chunk","messageId":"msg_1","content":{"type":"text","text":"，世界"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__ENV_FILE__", &env_file.display().to_string())
        .replace("__PERM_FILE__", &perm_file.display().to_string())
        .replace("__RULES_FILE__", &rules_file.display().to_string())
        .replace("__RULES_LIVE_FILE__", &rules_live_file)
        .replace("__DIR__", &dir.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_opencode_acp_events_and_reports_artifacts() {
        let dir = std::env::temp_dir().join(format!("mainline-opencode-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = std::process::id();
        let args_file = std::env::temp_dir().join(format!("mainline-opencode-args-{suffix}.txt"));
        let env_file = std::env::temp_dir().join(format!("mainline-opencode-env-{suffix}.txt"));
        let perm_file = std::env::temp_dir().join(format!("mainline-opencode-perm-{suffix}.txt"));
        let rules_file = std::env::temp_dir().join(format!("mainline-opencode-rules-{suffix}.txt"));
        let script = fake_opencode_script(&dir, &args_file, &env_file, &perm_file, &rules_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let result = acp::run_stream_with_bin(
            &OPENCODE,
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &plan,
            &[
                "--model".to_string(),
                "opencode/deepseek-v4.1-flash-free".to_string(),
                "--variant".to_string(),
                "high".to_string(),
            ],
            "test-system-prompt",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        assert_eq!(result.session_id.as_deref(), Some("ses_test_123"));
        assert!(!result.cancelled);
        // 参数里带 acp --cwd
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.starts_with("acp\n--cwd\n"), "args: {args}");
        // 系统提示词通过临时 instructions 文件注入 OPENCODE_CONFIG_CONTENT
        let env = std::fs::read_to_string(&env_file).unwrap();
        let env_json: Value = serde_json::from_str(&env).unwrap();
        let instructions = env_json
            .get("instructions")
            .and_then(Value::as_array)
            .unwrap();
        assert_eq!(instructions.len(), 1);
        let instructions_path = instructions[0].as_str().unwrap();
        assert_eq!(std::fs::read_to_string(&rules_file).unwrap(), "test-system-prompt");
        // 系统提示词文件在 session/new 阶段仍然存在
        let rules_live_file = format!("{}.rules-live", args_file.display());
        assert_eq!(std::fs::read_to_string(&rules_live_file).unwrap(), "yes");
        // 运行结束后临时 instructions 文件被清理
        assert!(!Path::new(instructions_path).exists());
        // 权限请求自动选择 allow_once
        let perm = std::fs::read_to_string(&perm_file).unwrap();
        assert!(perm.contains("allow-once"), "perm response: {perm}");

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
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, input, .. } if name == "Bash" && input["command"] == "echo hi")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { is_error: false, content, .. } if content == "hi\n")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolUse { name, input, .. } if name == "Edit" && input["file_path"].as_str().unwrap().ends_with("index.html") && input["old_string"] == "world" && input["new_string"] == "there")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::ToolResult { is_error: false, content, .. } if content == "Edit applied successfully.")));
        assert!(events.iter().any(|ev| matches!(ev, AgentEvent::Result { is_error: false, subtype, .. } if subtype == "end_turn")));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(&env_file);
        let _ = std::fs::remove_file(&perm_file);
        let _ = std::fs::remove_file(&rules_file);
        let _ = std::fs::remove_file(&rules_live_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn reports_missing_binary() {
        let dir = std::env::temp_dir();
        let plan = SessionPlan::New("x".into());
        let err = acp::run_stream_with_bin(
            &OPENCODE,
            "/nonexistent/opencode-for-mainline-test",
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

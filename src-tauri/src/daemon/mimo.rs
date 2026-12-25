//! MiMo Code CLI（`mimo`）适配：通过 `mimo acp --cwd <cwd>` 的 ACP（Agent Client Protocol）
//! stdio JSON-RPC 2.0 跑一轮对话。
//!
//! 为什么不用 `mimo run --format json`：
//! - JSON 模式只在消息 part 完成时输出整段 `text`，没有 token 级增量；
//! - 同一 `tool_use` 可能重复出现，需要额外按 `callID` 去重；
//! - ACP 会推送 `agent_message_chunk` / `agent_thought_chunk` / `tool_call` /
//!   `tool_call_update`，支持实时流式、工具中间态与会话续传（`session/resume`）。
//!
//! 通用 ACP 协议实现在 [`super::acp`]；本模块提供 MiMo 的差异配置（可执行文件、
//! `MIMO_BIN`、`acp --cwd <cwd>`、`MIMOCODE_CONFIG_CONTENT` 系统提示词、禁用 models.dev
//! 刷新与项目级配置的额外环境变量）。

use std::path::Path;

use tokio_util::sync::CancellationToken;

use super::acp::{self, MIMO};
use super::events::{AgentEvent, RunResult};
use super::sessions::SessionPlan;

/// 解析 MiMo Code 可执行文件：`MIMO_BIN` 环境变量 → 合并搜索路径上的 `mimo`。
pub fn mimo_bin() -> String {
    MIMO.bin()
}

/// 流式跑一轮 MiMo Code 对话：事件实时回调，结束时返回完整文本与产物路径；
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
    let bin = mimo_bin();
    acp::run_stream_with_bin(
        &MIMO,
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use serde_json::Value;

    /// 假 MiMo CLI：验证 `MIMOCODE_CONFIG_CONTENT` 的 instructions 文件、额外环境变量、
    /// ACP 握手、模型配置项与会话续传；输出思考 / 文本 / 工具事件并生成一个产物文件。
    fn fake_mimo_script(dir: &Path, args_file: &Path, env_file: &Path, rules_file: &Path) -> PathBuf {
        let script = dir.join("fake-mimo.sh");
        let request_file = format!("{}.requests", args_file.display());
        let rules_live_file = format!("{}.rules-live", args_file.display());
        let disable_fetch_file = format!("{}.disable-fetch", args_file.display());
        let disable_project_file = format!("{}.disable-project", args_file.display());
        let body = r#"#!/usr/bin/env bash
printf '%s\n' "$@" > "__ARGS_FILE__"
printf '%s' "${MIMOCODE_CONFIG_CONTENT:-}" > "__ENV_FILE__"
printf '%s' "${MIMOCODE_DISABLE_MODELS_FETCH:-}" > "__DISABLE_FETCH_FILE__"
printf '%s' "${MIMOCODE_DISABLE_PROJECT_CONFIG:-}" > "__DISABLE_PROJECT_FILE__"
RULES_PATH=$(printf '%s' "${MIMOCODE_CONFIG_CONTENT:-}" | sed -n 's/.*"instructions":\["\([^"]*\)"\].*/\1/p')
if [ -n "$RULES_PATH" ] && [ -f "$RULES_PATH" ]; then
  cat "$RULES_PATH" > "__RULES_FILE__"
fi
while IFS= read -r line; do
  printf '%s\n' "$line" >> "__REQUEST_FILE__"
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
      ;;
    *'"method":"session/new"'*|*'"method":"session/resume"'*)
      RULES_LIVE=""
      if [ -n "$RULES_PATH" ] && [ -f "$RULES_PATH" ]; then RULES_LIVE=yes; fi
      printf '%s' "$RULES_LIVE" > "__RULES_LIVE_FILE__"
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"ses_mimo_1","configOptions":[{"id":"mode","currentValue":"build","options":[{"value":"build"}]}]}}'
      ;;
    *'"configId":"model"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"configOptions":[]}}'
      ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_mimo_1","update":{"sessionUpdate":"agent_thought_chunk","messageId":"msg_t1","content":{"type":"text","text":"先想"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_mimo_1","update":{"sessionUpdate":"tool_call","toolCallId":"call_1","title":"write","kind":"edit","status":"pending","rawInput":{}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_mimo_1","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"in_progress","kind":"edit","rawInput":{"filePath":"__DIR__/index.html","content":"<h1>hi</h1>"}}}}'
      printf '%s' '<h1>hi</h1>' > "__DIR__/index.html"
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_mimo_1","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"Wrote index.html"}}]}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_mimo_1","update":{"sessionUpdate":"agent_message_chunk","messageId":"msg_1","content":{"type":"text","text":"你好"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_mimo_1","update":{"sessionUpdate":"agent_message_chunk","messageId":"msg_1","content":{"type":"text","text":"，世界"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'
      ;;
  esac
done
"#
        .replace("__ARGS_FILE__", &args_file.display().to_string())
        .replace("__ENV_FILE__", &env_file.display().to_string())
        .replace("__RULES_FILE__", &rules_file.display().to_string())
        .replace("__REQUEST_FILE__", &request_file)
        .replace("__RULES_LIVE_FILE__", &rules_live_file)
        .replace("__DISABLE_FETCH_FILE__", &disable_fetch_file)
        .replace("__DISABLE_PROJECT_FILE__", &disable_project_file)
        .replace("__DIR__", &dir.display().to_string());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn streams_mimo_acp_events_and_injects_instructions() {
        let dir = std::env::temp_dir().join(format!("mainline-mimo-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-mimo-args-{suffix}.txt"));
        let env_file = std::env::temp_dir().join(format!("mainline-mimo-env-{suffix}.txt"));
        let rules_file = std::env::temp_dir().join(format!("mainline-mimo-rules-{suffix}.txt"));
        let script = fake_mimo_script(&dir, &args_file, &env_file, &rules_file);
        let events: Mutex<Vec<AgentEvent>> = Mutex::new(Vec::new());

        let plan = SessionPlan::New("11111111-2222-3333-4444-555555555555".into());
        let result = acp::run_stream_with_bin(
            &MIMO,
            script.to_str().unwrap(),
            "打个招呼",
            &dir,
            &plan,
            &["--model".to_string(), "xiaomi/mimo-v2.6-pro".to_string()],
            "test-system-prompt",
            &|ev| events.lock().unwrap().push(ev),
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(result.content, "你好，世界");
        assert_eq!(result.artifact_paths, vec!["index.html".to_string()]);
        assert_eq!(result.session_id.as_deref(), Some("ses_mimo_1"));
        assert!(!result.cancelled);

        // 参数里带 acp --cwd
        let args = std::fs::read_to_string(&args_file).unwrap();
        assert!(args.starts_with("acp\n--cwd\n"), "args: {args}");
        // 系统提示词通过 MIMOCODE_CONFIG_CONTENT 的 instructions 临时文件注入
        let env_json: Value =
            serde_json::from_str(&std::fs::read_to_string(&env_file).unwrap()).unwrap();
        let instructions = env_json
            .get("instructions")
            .and_then(Value::as_array)
            .unwrap();
        assert_eq!(instructions.len(), 1);
        let instructions_path = instructions[0].as_str().unwrap();
        assert_eq!(std::fs::read_to_string(&rules_file).unwrap(), "test-system-prompt");
        assert_eq!(
            std::fs::read_to_string(format!("{}.rules-live", args_file.display())).unwrap(),
            "yes"
        );
        // 运行结束后临时 instructions 文件被清理
        assert!(!Path::new(instructions_path).exists());
        // 关闭 models.dev 刷新与项目级配置
        assert_eq!(
            std::fs::read_to_string(format!("{}.disable-fetch", args_file.display())).unwrap(),
            "true"
        );
        assert_eq!(
            std::fs::read_to_string(format!("{}.disable-project", args_file.display())).unwrap(),
            "true"
        );
        // 会话新建后设置了模型
        let requests = std::fs::read_to_string(format!("{}.requests", args_file.display())).unwrap();
        assert!(requests.contains("\"method\":\"session/new\""), "requests: {requests}");
        assert!(requests.contains("\"configId\":\"model\""), "requests: {requests}");
        assert!(
            requests.contains("\"value\":\"xiaomi/mimo-v2.6-pro\""),
            "requests: {requests}"
        );

        let events = events.into_inner().unwrap();
        assert!(events.contains(&AgentEvent::ThinkingDelta { delta: "先想".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "你好".into() }));
        assert!(events.contains(&AgentEvent::TextDelta { delta: "，世界".into() }));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::ToolUse { id, name, input }
                if id == "call_1"
                    && name == "Write"
                    && input["file_path"].as_str().unwrap_or("").ends_with("index.html")
        )));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::ToolResult { tool_use_id, is_error: false, content }
                if tool_use_id == "call_1" && content == "Wrote index.html"
        )));
        assert!(events.iter().any(|ev| matches!(
            ev,
            AgentEvent::Result { subtype, is_error: false, .. } if subtype == "end_turn"
        )));

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(format!("{}.requests", args_file.display()));
        let _ = std::fs::remove_file(format!("{}.rules-live", args_file.display()));
        let _ = std::fs::remove_file(format!("{}.disable-fetch", args_file.display()));
        let _ = std::fs::remove_file(format!("{}.disable-project", args_file.display()));
        let _ = std::fs::remove_file(&env_file);
        let _ = std::fs::remove_file(&rules_file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resumes_mimo_session() {
        let dir = std::env::temp_dir().join(format!("mainline-mimo-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let suffix = format!("{}-{}", std::process::id(), uuid::Uuid::new_v4());
        let args_file = std::env::temp_dir().join(format!("mainline-mimo-resume-args-{suffix}.txt"));
        let env_file = std::env::temp_dir().join(format!("mainline-mimo-resume-env-{suffix}.txt"));
        let rules_file = std::env::temp_dir().join(format!("mainline-mimo-resume-rules-{suffix}.txt"));
        let script = fake_mimo_script(&dir, &args_file, &env_file, &rules_file);

        let plan = SessionPlan::Resume("ses_mimo_old".into());
        let result = acp::run_stream_with_bin(
            &MIMO,
            script.to_str().unwrap(),
            "继续",
            &dir,
            &plan,
            &["--model".to_string(), "xiaomi/mimo-v2.6-pro".to_string()],
            "test-system-prompt",
            &|_| {},
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(result.session_id.as_deref(), Some("ses_mimo_1"));

        let requests = std::fs::read_to_string(format!("{}.requests", args_file.display())).unwrap();
        assert!(requests.contains("\"method\":\"session/resume\""), "requests: {requests}");
        assert!(requests.contains("\"sessionId\":\"ses_mimo_old\""), "requests: {requests}");
        assert!(!requests.contains("\"method\":\"session/new\""), "requests: {requests}");

        let _ = std::fs::remove_file(&args_file);
        let _ = std::fs::remove_file(format!("{}.requests", args_file.display()));
        let _ = std::fs::remove_file(format!("{}.rules-live", args_file.display()));
        let _ = std::fs::remove_file(format!("{}.disable-fetch", args_file.display()));
        let _ = std::fs::remove_file(format!("{}.disable-project", args_file.display()));
        let _ = std::fs::remove_file(&env_file);
        let _ = std::fs::remove_file(&rules_file);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

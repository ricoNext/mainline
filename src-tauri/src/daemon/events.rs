//! daemon ↔ 前端的事件契约（Tauri `Channel<DaemonEvent>` 逐条发送）。

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 归一化后的 agent 事件（不同 CLI 的流解析器都翻译成这一套）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum AgentEvent {
    Status { label: String },
    TextDelta { delta: String },
    ThinkingDelta { delta: String },
    ToolUse { id: String, name: String, input: Value },
    /// `content` 为工具输出的文本（可能已截断），缺失时为空字符串
    ToolResult { tool_use_id: String, is_error: bool, content: String },
    /// 完成标记出现：此前的文字是过程叙述，此后的文字是结论（见 `chat_protocol`）
    Done,
    Result { subtype: String, is_error: bool, duration_ms: Option<u64> },
}

/// 持久化到 `messages.events_json` 的事件：只保留还原界面所需的部分，并保持先后顺序
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum StoredEvent {
    Text { text: String },
    Thinking { text: String },
    ToolUse { id: String, name: String, input: Value },
    ToolResult { tool_use_id: String, is_error: bool, content: String },
    /// 过程与结论的分界（之前是过程叙述，之后是结论）
    Done,
}

/// 把一个实时事件折叠进已记录的列表：相邻的文字片段合并，工具调用与结果按到达顺序追加
pub fn record_event(list: &mut Vec<StoredEvent>, event: &AgentEvent) {
    match event {
        AgentEvent::TextDelta { delta } => match list.last_mut() {
            Some(StoredEvent::Text { text }) => text.push_str(delta),
            _ => list.push(StoredEvent::Text { text: delta.clone() }),
        },
        // 空的思考增量（claude 的保活帧）不记录
        AgentEvent::ThinkingDelta { delta } if !delta.is_empty() => match list.last_mut() {
            Some(StoredEvent::Thinking { text }) => text.push_str(delta),
            _ => list.push(StoredEvent::Thinking { text: delta.clone() }),
        },
        AgentEvent::ToolUse { id, name, input } => list.push(StoredEvent::ToolUse {
            id: id.clone(),
            name: name.clone(),
            input: input.clone(),
        }),
        AgentEvent::ToolResult { tool_use_id, is_error, content } => list.push(StoredEvent::ToolResult {
            tool_use_id: tool_use_id.clone(),
            is_error: *is_error,
            content: content.clone(),
        }),
        AgentEvent::Done => list.push(StoredEvent::Done),
        _ => {}
    }
}

/// 是否包含工具或思考等非文字事件；只有这种回复才需要保存事件列表，纯文字回复由 `content` 即可还原
pub fn has_structured_events(list: &[StoredEvent]) -> bool {
    list.iter().any(|event| !matches!(event, StoredEvent::Text { .. }))
}

/// 一轮对话的 SSE 式信封：start → agent* → (error) → end
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum DaemonEvent {
    Start { run_id: String, agent: String, cwd: String },
    Agent(AgentEvent),
    Error { message: String },
    End { status: String, code: Option<i32>, artifact_paths: Vec<String> },
}

/// 一轮 CLI 调用的结果（正常结束，或被用户停止时返回已生成的部分内容）
#[derive(Debug)]
pub struct RunResult {
    pub content: String,
    pub artifact_paths: Vec<String>,
    pub code: Option<i32>,
    /// CLI 在 `system/init` 帧中报告的会话 ID，用于续传
    pub session_id: Option<String>,
    /// 是否被用户停止
    pub cancelled: bool,
}

pub fn new_run_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("run-{nanos:x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serializes_envelopes_matching_frontend_types() {
        assert_eq!(
            serde_json::to_value(DaemonEvent::Agent(AgentEvent::TextDelta {
                delta: "hi".into()
            }))
            .unwrap(),
            json!({ "event": "agent", "data": { "type": "text_delta", "delta": "hi" } })
        );
        assert_eq!(
            serde_json::to_value(DaemonEvent::Agent(AgentEvent::ToolUse {
                id: "toolu_1".into(),
                name: "Write".into(),
                input: json!({ "file_path": "index.html" })
            }))
            .unwrap(),
            json!({
                "event": "agent",
                "data": {
                    "type": "tool_use",
                    "id": "toolu_1",
                    "name": "Write",
                    "input": { "file_path": "index.html" }
                }
            })
        );
        assert_eq!(
            serde_json::to_value(DaemonEvent::Agent(AgentEvent::ToolResult {
                tool_use_id: "toolu_1".into(),
                is_error: false,
                content: "ok".into()
            }))
            .unwrap(),
            json!({
                "event": "agent",
                "data": { "type": "tool_result", "toolUseId": "toolu_1", "isError": false, "content": "ok" }
            })
        );
        assert_eq!(
            serde_json::to_value(DaemonEvent::End {
                status: "succeeded".into(),
                code: Some(0),
                artifact_paths: vec!["index.html".into()]
            })
            .unwrap(),
            json!({
                "event": "end",
                "data": { "status": "succeeded", "code": 0, "artifactPaths": ["index.html"] }
            })
        );
        assert_eq!(
            serde_json::to_value(DaemonEvent::Error { message: "boom".into() }).unwrap(),
            json!({ "event": "error", "data": { "message": "boom" } })
        );
    }
}

#[cfg(test)]
mod record_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn merges_adjacent_text_and_keeps_tool_order() {
        let mut list = Vec::new();
        record_event(&mut list, &AgentEvent::TextDelta { delta: "先".into() });
        record_event(&mut list, &AgentEvent::TextDelta { delta: "看".into() });
        record_event(
            &mut list,
            &AgentEvent::ToolUse { id: "t1".into(), name: "Read".into(), input: json!({ "file_path": "a" }) },
        );
        record_event(
            &mut list,
            &AgentEvent::ToolResult { tool_use_id: "t1".into(), is_error: true, content: "boom".into() },
        );
        record_event(&mut list, &AgentEvent::TextDelta { delta: "完成".into() });
        // 思考片段与文字分开记录；空的思考增量与状态事件不进入历史
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: String::new() });
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: "想".into() });
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: "一想".into() });
        record_event(&mut list, &AgentEvent::Status { label: "running".into() });

        assert_eq!(
            list,
            vec![
                StoredEvent::Text { text: "先看".into() },
                StoredEvent::ToolUse { id: "t1".into(), name: "Read".into(), input: json!({ "file_path": "a" }) },
                StoredEvent::ToolResult { tool_use_id: "t1".into(), is_error: true, content: "boom".into() },
                StoredEvent::Text { text: "完成".into() },
                StoredEvent::Thinking { text: "想一想".into() },
            ]
        );
        assert!(has_structured_events(&list));
        assert!(!has_structured_events(&[StoredEvent::Text { text: "只有文字".into() }]));
    }
}

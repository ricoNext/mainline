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
    /// 原型两轮机制：规划轮结束、自动进入生产轮（目前只有 `production`）
    Phase { phase: String },
    Result { subtype: String, is_error: bool, duration_ms: Option<u64> },
}

/// 持久化到 `messages.events_json` 的事件：只保留还原界面所需的部分，并保持先后顺序。
/// 时间戳（毫秒）是可选的：旧数据没有，界面就不显示对应的秒数。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum StoredEvent {
    Text { text: String },
    /// `started_at`：第一段思考的时刻；`updated_at`：最后一次活动（含保活帧）的时刻
    Thinking {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        started_at: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        updated_at: Option<i64>,
    },
    /// `started_at`：工具调用开始的时刻
    ToolUse {
        id: String,
        name: String,
        input: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        started_at: Option<i64>,
    },
    /// `finished_at`：工具结果到达的时刻，即工具结束的时刻
    ToolResult {
        tool_use_id: String,
        is_error: bool,
        content: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        finished_at: Option<i64>,
    },
    /// 过程与结论的分界（之前是过程叙述，之后是结论）
    Done,
    /// 原型两轮机制：规划轮进入生产轮的分界（界面据此固定规划结论并另起执行壳）
    Phase { phase: String },
    /// 本轮失败的原因：失败记录的最后一条，界面据此显示错误卡片
    Error { message: String },
    /// 本轮被用户停止（仅在已有输出时记录）：界面据此在壳头显示「已停止」，重新打开后仍然保留
    Stopped,
}

/// 把一个实时事件折叠进已记录的列表：相邻的文字片段合并，工具调用与结果按到达顺序追加。
/// `now` 是事件被处理的时刻（毫秒），用于记录工具与思考的耗时。
pub fn record_event(list: &mut Vec<StoredEvent>, event: &AgentEvent, now: i64) {
    match event {
        AgentEvent::TextDelta { delta } => match list.last_mut() {
            Some(StoredEvent::Text { text }) => text.push_str(delta),
            _ => list.push(StoredEvent::Text { text: delta.clone() }),
        },
        AgentEvent::ThinkingDelta { delta } => {
            if delta.is_empty() {
                // 保活帧（claude / codebuddy 的空增量）不记文字，但代表仍在思考：
                // 只刷新紧挨着的那段思考的最后活动时刻，与界面的行为一致
                if let Some(StoredEvent::Thinking { updated_at, .. }) = list.last_mut() {
                    *updated_at = Some(now);
                }
            } else {
                match list.last_mut() {
                    Some(StoredEvent::Thinking { text, updated_at, .. }) => {
                        text.push_str(delta);
                        *updated_at = Some(now);
                    }
                    _ => list.push(StoredEvent::Thinking {
                        text: delta.clone(),
                        started_at: Some(now),
                        updated_at: Some(now),
                    }),
                }
            }
        }
        AgentEvent::ToolUse { id, name, input } => list.push(StoredEvent::ToolUse {
            id: id.clone(),
            name: name.clone(),
            input: input.clone(),
            started_at: Some(now),
        }),
        AgentEvent::ToolResult { tool_use_id, is_error, content } => list.push(StoredEvent::ToolResult {
            tool_use_id: tool_use_id.clone(),
            is_error: *is_error,
            content: content.clone(),
            finished_at: Some(now),
        }),
        AgentEvent::Done => list.push(StoredEvent::Done),
        AgentEvent::Phase { phase } => list.push(StoredEvent::Phase { phase: phase.clone() }),
        _ => {}
    }
}

/// 是否包含工具或思考等非文字事件；只有这种回复才需要保存事件列表，纯文字回复由 `content` 即可还原
pub fn has_structured_events(list: &[StoredEvent]) -> bool {
    list.iter().any(|event| !matches!(event, StoredEvent::Text { .. }))
}

/// 是否为失败记录（包含 `Error` 事件）
pub fn is_failure(list: &[StoredEvent]) -> bool {
    list.iter().any(|event| matches!(event, StoredEvent::Error { .. }))
}

/// 一轮对话的 SSE 式信封：start → agent* → (error) → end
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum DaemonEvent {
    Start { run_id: String, agent: String, cwd: String },
    Agent(AgentEvent),
    Error { message: String },
    End {
        status: String,
        code: Option<i32>,
        artifact_paths: Vec<String>,
        /// 本轮助手回复在对话里的序号（成功写入时给出，供完成行保存反馈）
        #[serde(skip_serializing_if = "Option::is_none")]
        reply_seq: Option<i64>,
    },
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
                artifact_paths: vec!["index.html".into()],
                reply_seq: Some(7),
            })
            .unwrap(),
            json!({
                "event": "end",
                "data": { "status": "succeeded", "code": 0, "artifactPaths": ["index.html"], "replySeq": 7 }
            })
        );
        assert_eq!(
            serde_json::to_value(DaemonEvent::Error { message: "boom".into() }).unwrap(),
            json!({ "event": "error", "data": { "message": "boom" } })
        );
        assert_eq!(
            serde_json::to_value(DaemonEvent::Agent(AgentEvent::Phase {
                phase: "production".into()
            }))
            .unwrap(),
            json!({ "event": "agent", "data": { "type": "phase", "phase": "production" } })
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
        record_event(&mut list, &AgentEvent::TextDelta { delta: "先".into() }, 1);
        record_event(&mut list, &AgentEvent::TextDelta { delta: "看".into() }, 2);
        record_event(
            &mut list,
            &AgentEvent::ToolUse { id: "t1".into(), name: "Read".into(), input: json!({ "file_path": "a" }) },
            10,
        );
        record_event(
            &mut list,
            &AgentEvent::ToolResult { tool_use_id: "t1".into(), is_error: true, content: "boom".into() },
            25,
        );
        record_event(&mut list, &AgentEvent::TextDelta { delta: "完成".into() }, 26);
        // 思考片段与文字分开记录；空的思考增量（没有前置思考块时）与状态事件不进入历史
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: String::new() }, 27);
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: "想".into() }, 30);
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: "一想".into() }, 40);
        record_event(&mut list, &AgentEvent::Status { label: "running".into() }, 41);

        assert_eq!(
            list,
            vec![
                StoredEvent::Text { text: "先看".into() },
                StoredEvent::ToolUse {
                    id: "t1".into(),
                    name: "Read".into(),
                    input: json!({ "file_path": "a" }),
                    started_at: Some(10),
                },
                StoredEvent::ToolResult {
                    tool_use_id: "t1".into(),
                    is_error: true,
                    content: "boom".into(),
                    finished_at: Some(25),
                },
                StoredEvent::Text { text: "完成".into() },
                StoredEvent::Thinking { text: "想一想".into(), started_at: Some(30), updated_at: Some(40) },
            ]
        );
        assert!(has_structured_events(&list));
        assert!(!has_structured_events(&[StoredEvent::Text { text: "只有文字".into() }]));
    }

    #[test]
    fn keepalive_frames_extend_only_the_thinking_block_they_follow() {
        let mut list = Vec::new();
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: "想".into() }, 100);
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: String::new() }, 900);
        assert_eq!(
            list,
            vec![StoredEvent::Thinking { text: "想".into(), started_at: Some(100), updated_at: Some(900) }]
        );

        // 工具之后的保活帧不改变已经结束的工具的耗时
        record_event(
            &mut list,
            &AgentEvent::ToolUse { id: "t1".into(), name: "Read".into(), input: json!({}) },
            1000,
        );
        record_event(
            &mut list,
            &AgentEvent::ToolResult { tool_use_id: "t1".into(), is_error: false, content: "ok".into() },
            1200,
        );
        record_event(&mut list, &AgentEvent::ThinkingDelta { delta: String::new() }, 1500);
        assert_eq!(
            list[2],
            StoredEvent::ToolResult { tool_use_id: "t1".into(), is_error: false, content: "ok".into(), finished_at: Some(1200) }
        );
        assert_eq!(list.len(), 3);
    }

    #[test]
    fn stopped_marker_serializes_as_plain_type_and_counts_as_structured() {
        let stopped = serde_json::to_value(StoredEvent::Stopped).unwrap();
        assert_eq!(stopped, json!({ "type": "stopped" }));
        let parsed: StoredEvent = serde_json::from_value(stopped).unwrap();
        assert_eq!(parsed, StoredEvent::Stopped);
        assert!(has_structured_events(&[StoredEvent::Stopped]));
    }

    #[test]
    fn events_without_timestamps_still_deserialize_and_omit_empty_fields() {
        let old = r#"[{"type":"tool_use","id":"t1","name":"Read","input":{}},{"type":"thinking","text":"想"}]"#;
        let parsed: Vec<StoredEvent> = serde_json::from_str(old).unwrap();
        assert_eq!(
            parsed,
            vec![
                StoredEvent::ToolUse { id: "t1".into(), name: "Read".into(), input: json!({}), started_at: None },
                StoredEvent::Thinking { text: "想".into(), started_at: None, updated_at: None },
            ]
        );
        let json = serde_json::to_string(&parsed).unwrap();
        assert!(!json.contains("null"), "没有时间的字段不应写出 null：{json}");
        assert!(!json.contains("startedAt"));
    }

    #[test]
    fn phase_event_round_trips_and_counts_as_structured() {
        let mut list = Vec::new();
        record_event(
            &mut list,
            &AgentEvent::Phase { phase: "production".into() },
            5,
        );
        assert_eq!(list, vec![StoredEvent::Phase { phase: "production".into() }]);
        assert!(has_structured_events(&list));
        let json = serde_json::to_value(&list).unwrap();
        assert_eq!(json, json!([{ "type": "phase", "phase": "production" }]));
        let parsed: Vec<StoredEvent> = serde_json::from_value(json).unwrap();
        assert_eq!(parsed, list);
    }
}

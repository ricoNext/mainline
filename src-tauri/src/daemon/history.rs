//! 对话消息记录与跨 agent 历史补全。
//!
//! - 每条消息在所属对话内有递增的 `seq`，存在 `messages` 表中。
//! - 每个 `(对话, agent)` 的游标 `last_seq` 存在 `agent_sessions` 中，表示该 agent 已经看到的最后一条消息。
//! - 发送时只补上游标之后的消息，因此切换 agent 不会丢失中间轮次，
//!   同一 agent 连续对话时补全的内容很少，原生续传照常生效。
//! - 只有本轮成功时才推进游标；失败时用户消息保留在库里，下一轮会补给这个 agent。

use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};

use super::attachments::Attachment;
use super::comments::CommentAttachment;
use super::events::{self, StoredEvent};
use super::sessions::{self, StoredSession};

/// 助手回复完成行的反馈（C-19）：赞 / 踩与可选原因，随消息入库。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageFeedback {
    /// positive（有帮助）/ negative（没帮助）
    pub rating: String,
    #[serde(default)]
    pub reason_codes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasons_submitted_at: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// 从数据库读出的一条消息（同时作为 `open_chat` 返回给前端的结构）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMessage {
    /// 对话内的序号：前端据此保存助手反馈、重试发送失败的用户消息
    pub seq: i64,
    pub role: String,
    pub agent: Option<String>,
    pub content: String,
    /// 助手消息中按顺序排列的事件；只有包含工具调用的回复才有
    pub events: Option<Vec<StoredEvent>>,
    /// 写入时刻（毫秒）：用户消息是发送时刻，助手消息是本轮结束时刻，用于还原每轮的耗时
    pub created_at: i64,
    /// 用户消息随附的附件；没有附件时为空
    pub attachments: Vec<Attachment>,
    /// 用户消息随附的原型评论上下文；没有时为空
    #[serde(default)]
    pub comment_attachments: Vec<CommentAttachment>,
    /// 用户消息在启动回合前发送失败（C-45）：界面保留气泡并常驻「重试」
    #[serde(default)]
    pub send_failed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_error: Option<String>,
    /// 助手回复的赞 / 踩反馈（C-19）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<MessageFeedback>,
}

/// 写入一条消息，返回它在对话内分配到的序号。
#[cfg(test)]
pub fn insert_message(
    conn: &Connection,
    conversation_id: &str,
    role: &str,
    agent: Option<&str>,
    content: &str,
    now: i64,
) -> rusqlite::Result<i64> {
    insert_row(conn, conversation_id, role, agent, content, None, None, None, now)
}

/// 写入用户消息及其附件（没有附件时不写入列）。
#[cfg(test)]
pub fn insert_user_message(
    conn: &Connection,
    conversation_id: &str,
    content: &str,
    attachments: &[Attachment],
    now: i64,
) -> rusqlite::Result<i64> {
    insert_user_message_with_comments(conn, conversation_id, content, attachments, &[], now)
}

/// 写入用户消息及其附件、评论上下文（空列表对应 NULL 列）。
pub fn insert_user_message_with_comments(
    conn: &Connection,
    conversation_id: &str,
    content: &str,
    attachments: &[Attachment],
    comment_attachments: &[CommentAttachment],
    now: i64,
) -> rusqlite::Result<i64> {
    let attachments_json = if attachments.is_empty() {
        None
    } else {
        serde_json::to_string(attachments).ok()
    };
    let comments_json = if comment_attachments.is_empty() {
        None
    } else {
        serde_json::to_string(comment_attachments).ok()
    };
    insert_row(
        conn,
        conversation_id,
        "user",
        None,
        content,
        None,
        attachments_json.as_deref(),
        comments_json.as_deref(),
        now,
    )
}

#[allow(clippy::too_many_arguments)]
fn insert_row(
    conn: &Connection,
    conversation_id: &str,
    role: &str,
    agent: Option<&str>,
    content: &str,
    events_json: Option<&str>,
    attachments_json: Option<&str>,
    comment_attachments_json: Option<&str>,
    now: i64,
) -> rusqlite::Result<i64> {
    conn.query_row(
        "INSERT INTO messages (id, conversation_id, seq, role, agent, content, events_json, attachments_json, comment_attachments_json, created_at)
         VALUES (?1, ?2,
                 (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE conversation_id = ?2),
                 ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         RETURNING seq",
        params![
            uuid::Uuid::new_v4().to_string(),
            conversation_id,
            role,
            agent,
            content,
            events_json,
            attachments_json,
            comment_attachments_json,
            now
        ],
        |row| row.get(0),
    )
}

/// 记录一条在启动回合前发送失败的用户消息（C-45）：保留正文与附件，供重试复用。
#[cfg(test)]
pub fn insert_failed_user_message(
    conn: &Connection,
    conversation_id: &str,
    content: &str,
    attachments: &[Attachment],
    error: &str,
    now: i64,
) -> rusqlite::Result<i64> {
    insert_failed_user_message_with_comments(conn, conversation_id, content, attachments, &[], error, now)
}

/// 记录发送失败的用户消息（含评论上下文）。
pub fn insert_failed_user_message_with_comments(
    conn: &Connection,
    conversation_id: &str,
    content: &str,
    attachments: &[Attachment],
    comment_attachments: &[CommentAttachment],
    error: &str,
    now: i64,
) -> rusqlite::Result<i64> {
    let attachments_json = if attachments.is_empty() {
        None
    } else {
        serde_json::to_string(attachments).ok()
    };
    let comments_json = if comment_attachments.is_empty() {
        None
    } else {
        serde_json::to_string(comment_attachments).ok()
    };
    conn.query_row(
        "INSERT INTO messages (id, conversation_id, seq, role, content, attachments_json, comment_attachments_json, created_at, send_failed, send_error)
         VALUES (?1, ?2,
                 (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE conversation_id = ?2),
                 'user', ?3, ?4, ?5, ?6, 1, ?7)
         RETURNING seq",
        params![
            uuid::Uuid::new_v4().to_string(),
            conversation_id,
            content,
            attachments_json,
            comments_json,
            now,
            error
        ],
        |row| row.get(0),
    )
}

/// 重试发送失败的用户消息：清掉失败标记并返回是否找到对应记录（沿用原序号，不重复写入）。
pub fn clear_failed_user_message(
    conn: &Connection,
    conversation_id: &str,
    seq: i64,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE messages SET send_failed = 0, send_error = NULL
         WHERE conversation_id = ?1 AND seq = ?2 AND role = 'user' AND send_failed = 1",
        params![conversation_id, seq],
    )?;
    Ok(changed > 0)
}

/// 重试再次失败时更新同一条失败消息的原因。
pub fn update_failed_send_error(
    conn: &Connection,
    conversation_id: &str,
    seq: i64,
    error: &str,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE messages SET send_error = ?1
         WHERE conversation_id = ?2 AND seq = ?3 AND role = 'user' AND send_failed = 1",
        params![error, conversation_id, seq],
    )?;
    Ok(changed > 0)
}

/// 保存或清除助手回复的反馈（C-19）。`seq` 不是助手消息时返回 `false`。
pub fn set_feedback(
    conn: &Connection,
    conversation_id: &str,
    seq: i64,
    feedback: Option<&MessageFeedback>,
) -> rusqlite::Result<bool> {
    let json = match feedback {
        Some(feedback) => Some(
            serde_json::to_string(feedback)
                .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?,
        ),
        None => None,
    };
    let changed = conn.execute(
        "UPDATE messages SET feedback_json = ?1
         WHERE conversation_id = ?2 AND seq = ?3 AND role = 'assistant'",
        params![json, conversation_id, seq],
    )?;
    Ok(changed > 0)
}

/// 工作目录里的文件是否仍被已发送（或已记录为发送失败）的用户消息引用。
/// 被引用的附件不能因为输入区移除而删掉，避免破坏历史消息与重试（C-46）。
pub fn attachment_referenced(
    conn: &Connection,
    conversation_id: &str,
    path: &str,
) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(
        "SELECT attachments_json FROM messages
         WHERE conversation_id = ?1 AND role = 'user' AND attachments_json IS NOT NULL",
    )?;
    let rows = stmt.query_map(params![conversation_id], |row| row.get::<_, String>(0))?;
    for row in rows {
        let json = row?;
        let list: Vec<Attachment> = match serde_json::from_str(&json) {
            Ok(list) => list,
            Err(_) => continue,
        };
        if list.iter().any(|item| item.path == path) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 读取某条用户消息的附件（重试时沿用原消息的附件，不重复上传）。
pub fn attachments_at(conn: &Connection, conversation_id: &str, seq: i64) -> rusqlite::Result<Vec<Attachment>> {
    let json: Option<String> = conn.query_row(
        "SELECT attachments_json FROM messages WHERE conversation_id = ?1 AND seq = ?2",
        params![conversation_id, seq],
        |row| row.get(0),
    )?;
    Ok(json.and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default())
}

/// 读取某条用户消息随附的评论上下文（重试时沿用）。
pub fn comment_attachments_at(
    conn: &Connection,
    conversation_id: &str,
    seq: i64,
) -> rusqlite::Result<Vec<CommentAttachment>> {
    let json: Option<String> = conn.query_row(
        "SELECT comment_attachments_json FROM messages WHERE conversation_id = ?1 AND seq = ?2",
        params![conversation_id, seq],
        |row| row.get(0),
    )?;
    Ok(json.and_then(|json| serde_json::from_str::<Vec<CommentAttachment>>(&json).ok()).unwrap_or_default())
}

/// 把一行查询结果转成 `HistoryMessage`。事件 / 附件 JSON 损坏时只记录日志，降级为没有它的消息。
fn from_row(row: &Row<'_>) -> rusqlite::Result<HistoryMessage> {
    let events_json: Option<String> = row.get(3)?;
    let events = events_json.and_then(|json| match serde_json::from_str::<Vec<StoredEvent>>(&json) {
        Ok(events) => Some(events),
        Err(err) => {
            crate::runtime_logs::warn("backend", format!("无法解析消息事件：{err}"));
            None
        }
    });
    let attachments_json: Option<String> = row.get(5)?;
    let attachments = attachments_json
        .and_then(|json| match serde_json::from_str::<Vec<Attachment>>(&json) {
            Ok(list) => Some(list),
            Err(err) => {
                crate::runtime_logs::warn("backend", format!("无法解析消息附件：{err}"));
                None
            }
        })
        .unwrap_or_default();
    let feedback_json: Option<String> = row.get(9)?;
    let feedback = feedback_json.and_then(|json| match serde_json::from_str::<MessageFeedback>(&json) {
        Ok(feedback) => Some(feedback),
        Err(err) => {
            crate::runtime_logs::warn("backend", format!("无法解析消息反馈：{err}"));
            None
        }
    });
    let comment_attachments_json: Option<String> = row.get(10)?;
    let comment_attachments = comment_attachments_json
        .and_then(|json| match serde_json::from_str::<Vec<CommentAttachment>>(&json) {
            Ok(list) => Some(list),
            Err(err) => {
                crate::runtime_logs::warn("backend", format!("无法解析消息评论上下文：{err}"));
                None
            }
        })
        .unwrap_or_default();
    Ok(HistoryMessage {
        seq: row.get(6)?,
        role: row.get(0)?,
        agent: row.get(1)?,
        content: row.get(2)?,
        events,
        created_at: row.get(4)?,
        attachments,
        comment_attachments,
        send_failed: row.get::<_, i64>(7)? != 0,
        send_error: row.get(8)?,
        feedback,
    })
}

/// 读取序号严格位于 `(after, before)` 之间的消息，按序号升序。
pub fn load_between(
    conn: &Connection,
    conversation_id: &str,
    after: i64,
    before: i64,
) -> rusqlite::Result<Vec<HistoryMessage>> {
    let mut stmt = conn.prepare(
        "SELECT role, agent, content, events_json, created_at, attachments_json,
                seq, send_failed, send_error, feedback_json, comment_attachments_json
         FROM messages
         WHERE conversation_id = ?1 AND seq > ?2 AND seq < ?3
         ORDER BY seq ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id, after, before], from_row)?;
    rows.collect()
}

/// 读取对话内的全部消息，按序号升序（用于启动或切换项目时恢复界面）。
pub fn load_all(conn: &Connection, conversation_id: &str) -> rusqlite::Result<Vec<HistoryMessage>> {
    let mut stmt = conn.prepare(
        "SELECT role, agent, content, events_json, created_at, attachments_json,
                seq, send_failed, send_error, feedback_json, comment_attachments_json
         FROM messages
         WHERE conversation_id = ?1
         ORDER BY seq ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id], from_row)?;
    rows.collect()
}

/// 把补全的历史与本轮用户消息拼成提示词。没有需要补全的历史时原样返回消息。
/// 失败记录（没有任何回复内容）不进入提示词：对应的用户消息仍在，agent 只需要看到那条消息。
pub fn build_prompt(history: &[HistoryMessage], message: &str) -> String {
    let history: Vec<&HistoryMessage> = history.iter().filter(|item| !is_failure_row(item)).collect();
    if history.is_empty() {
        return message.to_string();
    }
    let mut prompt = String::from(
        "以下是本对话中你尚未看到的历史消息（按时间顺序）。请把它们当作上下文，再回应最后的用户消息。\n\n",
    );
    for item in history {
        match (item.role.as_str(), item.agent.as_deref()) {
            ("assistant", Some(agent)) => prompt.push_str(&format!("## assistant（{agent}）\n")),
            (role, _) => prompt.push_str(&format!("## {role}\n")),
        }
        prompt.push_str(item.content.trim());
        if !item.attachments.is_empty() {
            let paths: Vec<String> = item.attachments.iter().map(|a| format!("`{}`", a.path)).collect();
            prompt.push_str(&format!("\n（附件：{}）", paths.join("、")));
        }
        prompt.push_str("\n\n");
    }
    prompt.push_str("## user（当前消息）\n");
    prompt.push_str(message);
    prompt
}

fn is_failure_row(item: &HistoryMessage) -> bool {
    // 失败记录与尚未成功发出的用户消息（C-45）都不进入补全提示词
    item.send_failed || item.events.as_deref().is_some_and(events::is_failure)
}

/// 记录一次失败的回合：一条没有文字内容的助手消息，事件里保留过程与失败原因。
/// 不推进 agent 的游标：失败的用户消息在下一轮仍会作为历史补给 agent。
pub fn record_failure(
    conn: &Connection,
    conversation_id: &str,
    agent: &str,
    events_json: &str,
    now: i64,
) -> rusqlite::Result<()> {
    insert_row(conn, conversation_id, "assistant", Some(agent), "", Some(events_json), None, None, now)?;
    Ok(())
}

/// 找出可以重试的用户消息的序号：最后若干条是失败记录，其前面紧挨着的用户消息与 `message` 相同。
/// 找不到（例如已经有成功的回复，或内容不符）时返回 `None`。
pub fn retry_target_seq(conn: &Connection, conversation_id: &str, message: &str) -> rusqlite::Result<Option<i64>> {
    let mut stmt = conn.prepare(
        "SELECT seq, role, content, events_json FROM messages
         WHERE conversation_id = ?1
         ORDER BY seq DESC",
    )?;
    let mut rows = stmt.query(params![conversation_id])?;
    let mut failures = 0;
    while let Some(row) = rows.next()? {
        let seq: i64 = row.get(0)?;
        let role: String = row.get(1)?;
        let content: String = row.get(2)?;
        let events_json: Option<String> = row.get(3)?;
        let failed = events_json
            .as_deref()
            .and_then(|json| serde_json::from_str::<Vec<StoredEvent>>(json).ok())
            .is_some_and(|events| events::is_failure(&events));
        if role == "assistant" && failed {
            failures += 1;
            continue;
        }
        return Ok((failures > 0 && role == "user" && content == message).then_some(seq));
    }
    Ok(None)
}

/// 成功一轮后原子地写入：assistant 回复（含可选的事件 JSON）+ 会话记录（同时推进游标到该回复的序号）。
pub fn record_reply(
    conn: &mut Connection,
    conversation_id: &str,
    agent: &str,
    content: &str,
    events_json: Option<&str>,
    mut session: StoredSession,
    now: i64,
) -> rusqlite::Result<i64> {
    let tx = conn.transaction()?;
    session.last_seq = insert_row(
        &tx,
        conversation_id,
        "assistant",
        Some(agent),
        content,
        events_json,
        None,
        None,
        now,
    )?;
    sessions::save_session(&tx, conversation_id, agent, &session, now)?;
    tx.commit()?;
    Ok(session.last_seq)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::sessions::load_session;
    use crate::storage::Database;

    fn session(id: &str) -> StoredSession {
        StoredSession {
            cli_session_id: id.into(),
            model: "default".into(),
            cwd: "/ws/p1".into(),
            last_seq: 0,
        }
    }

    #[test]
    fn seq_increments_within_a_conversation() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        crate::projects::seed_conversation_for_test(&conn, "p2");

        assert_eq!(insert_message(&conn, "p1", "user", None, "a", 1).unwrap(), 1);
        assert_eq!(insert_message(&conn, "p1", "assistant", Some("claude"), "b", 2).unwrap(), 2);
        // 另一个对话从 1 重新计数
        assert_eq!(insert_message(&conn, "p2", "user", None, "c", 3).unwrap(), 1);
    }

    #[test]
    fn load_between_is_exclusive_and_ordered() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        insert_message(&conn, "p1", "user", None, "u1", 1).unwrap();
        insert_message(&conn, "p1", "assistant", Some("claude"), "a1", 2).unwrap();
        insert_message(&conn, "p1", "user", None, "u2", 3).unwrap();
        insert_message(&conn, "p1", "assistant", Some("codebuddy"), "a2", 4).unwrap();
        insert_message(&conn, "p1", "user", None, "u3", 5).unwrap();

        // 游标 1（不含）到 5（不含）之间：a1、u2、a2
        let got = load_between(&conn, "p1", 1, 5).unwrap();
        let contents: Vec<&str> = got.iter().map(|m| m.content.as_str()).collect();
        assert_eq!(contents, vec!["a1", "u2", "a2"]);
        assert_eq!(got[0].agent.as_deref(), Some("claude"));
    }

    #[test]
    fn load_all_returns_whole_conversation_in_order() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        crate::projects::seed_conversation_for_test(&conn, "p2");
        insert_message(&conn, "p1", "user", None, "u1", 1).unwrap();
        insert_message(&conn, "p2", "user", None, "other", 1).unwrap();
        insert_message(&conn, "p1", "assistant", Some("codebuddy"), "a1", 2).unwrap();

        let all = load_all(&conn, "p1").unwrap();
        assert_eq!(
            all,
            vec![
                HistoryMessage { seq: 1, role: "user".into(), agent: None, content: "u1".into(), events: None, created_at: 1, attachments: Vec::new(), comment_attachments: Vec::new(), send_failed: false, send_error: None, feedback: None },
                HistoryMessage {
                    seq: 2,
                    role: "assistant".into(),
                    agent: Some("codebuddy".into()),
                    content: "a1".into(),
                    events: None,
                    created_at: 2,
                    attachments: Vec::new(),
                    comment_attachments: Vec::new(),
                    send_failed: false,
                    send_error: None,
                    feedback: None,
                },
            ]
        );
        assert!(load_all(&conn, "missing").unwrap().is_empty());
    }

    #[test]
    fn build_prompt_passes_message_through_without_history() {
        assert_eq!(build_prompt(&[], "你好"), "你好");
    }

    #[test]
    fn build_prompt_marks_history_roles_and_agents() {
        let history = vec![
            HistoryMessage { seq: 1, role: "user".into(), agent: None, content: "第一问".into(), events: None, created_at: 1, attachments: Vec::new(), comment_attachments: Vec::new(), send_failed: false, send_error: None, feedback: None },
            HistoryMessage {
                seq: 2,
                role: "assistant".into(),
                agent: Some("codebuddy".into()),
                content: "第一答\n".into(),
                events: None,
                created_at: 2,
                attachments: Vec::new(),
                comment_attachments: Vec::new(),
                send_failed: false,
                send_error: None,
                feedback: None,
            },
        ];
        let prompt = build_prompt(&history, "第二问");
        assert!(prompt.contains("## user\n第一问\n\n"));
        assert!(prompt.contains("## assistant（codebuddy）\n第一答\n\n"));
        assert!(prompt.ends_with("## user（当前消息）\n第二问"));
    }

    #[test]
    fn record_reply_advances_cursor_to_reply_seq() {
        let db = Database::open_in_memory();
        let mut conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        insert_message(&conn, "p1", "user", None, "hi", 1).unwrap();

        record_reply(&mut conn, "p1", "claude", "hello", None, session("s1"), 2).unwrap();

        let stored = load_session(&conn, "p1", "claude").unwrap().unwrap();
        assert_eq!(stored.last_seq, 2);
        assert_eq!(stored.cli_session_id, "s1");
        let all = load_between(&conn, "p1", 0, 3).unwrap();
        assert_eq!(all.last().unwrap().content, "hello");
    }

    #[test]
    fn reply_events_round_trip_in_order() {
        let db = Database::open_in_memory();
        let mut conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        insert_message(&conn, "p1", "user", None, "hi", 1).unwrap();

        let events = vec![
            StoredEvent::Text { text: "先看看".into() },
            StoredEvent::ToolUse {
                id: "t1".into(),
                name: "Bash".into(),
                input: serde_json::json!({ "command": "ls" }),
                started_at: Some(10),
            },
            StoredEvent::ToolResult {
                tool_use_id: "t1".into(),
                is_error: false,
                content: "a.txt".into(),
                finished_at: Some(1510),
            },
            StoredEvent::Text { text: "完成".into() },
        ];
        let json = serde_json::to_string(&events).unwrap();
        record_reply(&mut conn, "p1", "claude", "先看看完成", Some(&json), session("s1"), 2000).unwrap();

        let all = load_all(&conn, "p1").unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].events, None);
        // 用户消息的时刻是发送时刻，助手消息的时刻是本轮结束时刻：两者之差即整轮耗时
        assert_eq!(all[0].created_at, 1);
        assert_eq!(all[1].created_at, 2000);
        assert_eq!(all[1].content, "先看看完成");
        assert_eq!(all[1].events.as_ref(), Some(&events));
    }

    #[test]
    fn corrupt_events_json_degrades_to_plain_message() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        conn.execute(
            "INSERT INTO messages (id, conversation_id, seq, role, agent, content, events_json, created_at)
             VALUES ('m1', 'p1', 1, 'assistant', 'claude', 'x', '{not json', 1)",
            [],
        )
        .unwrap();

        let all = load_all(&conn, "p1").unwrap();
        assert_eq!(all[0].content, "x");
        assert_eq!(all[0].events, None);
    }

    fn failure_json(message: &str) -> String {
        serde_json::to_string(&vec![StoredEvent::Error { message: message.into() }]).unwrap()
    }

    #[test]
    fn retry_target_points_at_the_failed_user_message() {
        let db = Database::open_in_memory();
        let mut conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        insert_message(&conn, "p1", "user", None, "做一个页面", 1).unwrap();
        record_failure(&conn, "p1", "claude", &failure_json("boom"), 2).unwrap();

        assert_eq!(retry_target_seq(&conn, "p1", "做一个页面").unwrap(), Some(1));
        // 内容不一致时不能重试
        assert_eq!(retry_target_seq(&conn, "p1", "别的内容").unwrap(), None);

        // 重试还可以再失败：仍然指向同一条用户消息
        record_failure(&conn, "p1", "claude", &failure_json("again"), 3).unwrap();
        assert_eq!(retry_target_seq(&conn, "p1", "做一个页面").unwrap(), Some(1));

        // 重试成功之后，最后一条是回复，不能再重试
        record_reply(&mut conn, "p1", "claude", "好了", None, session("s1"), 4).unwrap();
        assert_eq!(retry_target_seq(&conn, "p1", "做一个页面").unwrap(), None);
    }

    #[test]
    fn failed_turns_are_not_replayed_to_the_agent() {
        let failed = HistoryMessage {
            seq: 2,
            role: "assistant".into(),
            agent: Some("claude".into()),
            content: String::new(),
            events: Some(vec![StoredEvent::Error { message: "boom".into() }]),
            created_at: 2,
            attachments: Vec::new(),
            comment_attachments: Vec::new(),
            send_failed: false,
            send_error: None,
            feedback: None,
        };
        let question = HistoryMessage { seq: 1, role: "user".into(), agent: None, content: "第一问".into(), events: None, created_at: 1, attachments: Vec::new(), comment_attachments: Vec::new(), send_failed: false, send_error: None, feedback: None };

        // 只有失败记录时，提示词就是当前消息本身
        assert_eq!(build_prompt(std::slice::from_ref(&failed), "第二问"), "第二问");

        // 有前文时，只补上用户消息，不补上空的失败记录
        let prompt = build_prompt(&[question, failed], "第二问");
        assert!(prompt.contains("## user\n第一问"));
        assert!(!prompt.contains("## assistant"));
    }

    fn attachment(path: &str) -> Attachment {
        Attachment {
            path: path.into(),
            name: path.into(),
            kind: crate::daemon::attachments::AttachmentKind::File,
            size: Some(4),
            order: None,
        }
    }

    #[test]
    fn user_attachments_round_trip_through_the_database() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        let seq = insert_user_message(&conn, "p1", "看看这个", &[attachment("brief.md")], 1).unwrap();
        insert_user_message(&conn, "p1", "没有附件", &[], 2).unwrap();

        let all = load_all(&conn, "p1").unwrap();
        assert_eq!(all[0].attachments, vec![attachment("brief.md")]);
        assert!(all[1].attachments.is_empty());
        assert_eq!(attachments_at(&conn, "p1", seq).unwrap(), vec![attachment("brief.md")]);
    }

    #[test]
    fn replayed_history_mentions_the_attachments_of_earlier_turns() {
        let history = vec![HistoryMessage {
            seq: 1,
            role: "user".into(),
            agent: None,
            content: "参考这个".into(),
            events: None,
            created_at: 1,
            attachments: vec![attachment("brief.md"), attachment("hero.png")],
            comment_attachments: Vec::new(),
            send_failed: false,
            send_error: None,
            feedback: None,
        }];
        let prompt = build_prompt(&history, "继续");
        assert!(prompt.contains("## user\n参考这个\n（附件：`brief.md`、`hero.png`）\n\n"));
    }
    #[test]
    fn failed_user_message_round_trips_and_clears_on_retry() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        let seq = insert_failed_user_message(
            &conn,
            "p1",
            "帮我看看",
            &[attachment("brief.md")],
            "请求 daemon 失败",
            1,
        )
        .unwrap();

        let all = load_all(&conn, "p1").unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].seq, 1);
        assert!(all[0].send_failed);
        assert_eq!(all[0].send_error.as_deref(), Some("请求 daemon 失败"));
        assert_eq!(all[0].attachments, vec![attachment("brief.md")]);
        assert!(attachment_referenced(&conn, "p1", "brief.md").unwrap());
        assert!(!attachment_referenced(&conn, "p1", "other.md").unwrap());
        // 尚未成功发出的用户消息不进入历史补全
        assert_eq!(build_prompt(&all, "新消息"), "新消息");

        // 重试再次失败：更新同一条记录的原因
        assert!(update_failed_send_error(&conn, "p1", seq, "还是失败").unwrap());
        let all = load_all(&conn, "p1").unwrap();
        assert_eq!(all[0].send_error.as_deref(), Some("还是失败"));

        // 重试发送时清掉失败标记（沿用同一条用户消息）
        assert!(clear_failed_user_message(&conn, "p1", seq).unwrap());
        let all = load_all(&conn, "p1").unwrap();
        assert!(!all[0].send_failed);
        assert!(all[0].send_error.is_none());
        assert!(!clear_failed_user_message(&conn, "p1", seq).unwrap());
        // 清掉失败标记后它是正常的历史用户消息
        let all = load_all(&conn, "p1").unwrap();
        assert!(build_prompt(&all, "新消息").contains("## user\n帮我看看"));
        // 已发送（曾经记录过）的附件仍然算被引用
        assert!(attachment_referenced(&conn, "p1", "brief.md").unwrap());
    }

    #[test]
    fn feedback_round_trips_on_assistant_messages_only() {
        let db = Database::open_in_memory();
        let mut conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        let user_seq = insert_user_message(&conn, "p1", "你好", &[], 1).unwrap();
        let reply_seq = record_reply(&mut conn, "p1", "claude", "回答", None, session("s1"), 2).unwrap();
        assert_eq!(reply_seq, 2);

        let feedback = MessageFeedback {
            rating: "positive".into(),
            reason_codes: vec!["matched_request".into(), "other".into()],
            custom_reason: Some("很好".into()),
            reasons_submitted_at: Some(30),
            created_at: 20,
            updated_at: 30,
        };
        // 只能挂在助手回复上
        assert!(!set_feedback(&conn, "p1", user_seq, Some(&feedback)).unwrap());
        assert!(set_feedback(&conn, "p1", reply_seq, Some(&feedback)).unwrap());

        let all = load_all(&conn, "p1").unwrap();
        assert_eq!(all[1].seq, 2);
        assert_eq!(all[1].feedback.as_ref(), Some(&feedback));
        let json = serde_json::to_value(&all[1]).unwrap();
        assert_eq!(json["feedback"]["rating"], "positive");
        assert_eq!(json["feedback"]["reasonCodes"][0], "matched_request");
        assert_eq!(json["feedback"]["customReason"], "很好");

        // 再次点击同一项取消反馈
        assert!(set_feedback(&conn, "p1", reply_seq, None).unwrap());
        let all = load_all(&conn, "p1").unwrap();
        assert!(all[1].feedback.is_none());
    }

}

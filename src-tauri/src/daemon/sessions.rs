//! 单 agent 会话续传。
//!
//! - 会话记录按 `(conversation_id, agent)` 存在 SQLite 的 `agent_sessions` 表中，与 OpenDesign 一致。
//! - 续传判断 `plan_session` 是纯函数，不做任何 IO。
//! - 同一 `(conversation, agent)` 同一时间只允许一个进程运行，占用状态只在内存中。

use std::collections::HashMap;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, params};
use tokio_util::sync::CancellationToken;

use super::claude::SharedStdin;

/// 一条已保存的会话记录
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredSession {
    pub cli_session_id: String,
    pub model: String,
    pub cwd: String,
    /// 该 agent 已同步到的消息序号（游标）：此序号及之前的消息已经在它的上下文里
    pub last_seq: i64,
}

/// 本轮的会话启动方式
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionPlan {
    /// 续接已有会话：`--resume <id>`
    Resume(String),
    /// 新开会话：`--session-id <id>`，ID 由应用预先生成
    New(String),
}

impl SessionPlan {
    pub fn id(&self) -> &str {
        match self {
            SessionPlan::Resume(id) | SessionPlan::New(id) => id,
        }
    }
}

/// 续传判断：存在记录且模型、工作目录都未变化时续传，否则开新会话。
///
/// `fresh_id` 由调用方生成，保证本函数是确定性的。
pub fn plan_session(
    stored: Option<&StoredSession>,
    model: &str,
    cwd: &str,
    fresh_id: String,
) -> SessionPlan {
    match stored {
        Some(s) if s.model == model && s.cwd == cwd => SessionPlan::Resume(s.cli_session_id.clone()),
        _ => SessionPlan::New(fresh_id),
    }
}

/// 生成新的会话 UUID（Claude Code / CodeBuddy 的 `--session-id` 要求 UUID 格式）
pub fn fresh_session_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// 当前对话 ID 允许的字符：字母、数字、`-`、`_`。
/// 项目 ID 会参与工作目录路径拼接，必须做此校验，防止路径穿越。
pub fn validate_id(id: &str) -> Result<&str, String> {
    let ok = !id.is_empty()
        && id.len() <= 128
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(id)
    } else {
        Err(format!("非法的项目 ID：{id}"))
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 确保对话记录存在。当前每个项目只有一条对话，因此 `conversation_id` 临时等于 `project_id`。
pub fn ensure_conversation(
    conn: &Connection,
    conversation_id: &str,
    project_id: &str,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO conversations (id, project_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)",
        params![conversation_id, project_id, now],
    )?;
    Ok(())
}

pub fn load_session(
    conn: &Connection,
    conversation_id: &str,
    agent: &str,
) -> rusqlite::Result<Option<StoredSession>> {
    conn.query_row(
        "SELECT cli_session_id, model, cwd, last_seq FROM agent_sessions
         WHERE conversation_id = ?1 AND agent = ?2",
        params![conversation_id, agent],
        |row| {
            Ok(StoredSession {
                cli_session_id: row.get(0)?,
                model: row.get(1)?,
                cwd: row.get(2)?,
                last_seq: row.get(3)?,
            })
        },
    )
    .optional()
}

/// 写入或更新会话记录（upsert）
pub fn save_session(
    conn: &Connection,
    conversation_id: &str,
    agent: &str,
    session: &StoredSession,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO agent_sessions (conversation_id, agent, model, cwd, cli_session_id, last_seq, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (conversation_id, agent) DO UPDATE SET
           model = excluded.model,
           cwd = excluded.cwd,
           cli_session_id = excluded.cli_session_id,
           last_seq = excluded.last_seq,
           updated_at = excluded.updated_at",
        params![
            conversation_id,
            agent,
            session.model,
            session.cwd,
            session.cli_session_id,
            session.last_seq,
            now
        ],
    )?;
    Ok(())
}

pub fn clear_session(conn: &Connection, conversation_id: &str, agent: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM agent_sessions WHERE conversation_id = ?1 AND agent = ?2",
        params![conversation_id, agent],
    )?;
    Ok(())
}

/// 一次进行中的占用：取消令牌，以及正在运行的 CLI 的 stdin 槽位（C-13 引导用）。
struct ActiveRun {
    token: CancellationToken,
    stdin: Option<SharedStdin>,
}

/// 同一 `(conversation, agent)` 的运行占用表（仅内存），每个占用都带一个取消令牌。
/// 应用异常退出后内存状态自然清空，不会留下永久占用。
#[derive(Default)]
pub struct RunningSessions {
    active: Mutex<HashMap<(String, String), ActiveRun>>,
}

impl RunningSessions {
    /// 尝试占用；已被占用时返回 `None`。返回的 lease 被 drop 时自动释放。
    pub fn try_acquire(&self, conversation_id: &str, agent: &str) -> Option<RunLease<'_>> {
        let key = (conversation_id.to_string(), agent.to_string());
        let mut active = self.active.lock().unwrap_or_else(|p| p.into_inner());
        if active.contains_key(&key) {
            return None;
        }
        let token = CancellationToken::new();
        active.insert(
            key.clone(),
            ActiveRun { token: token.clone(), stdin: None },
        );
        Some(RunLease { owner: self, key, token })
    }

    /// 取消某个对话下所有正在运行的 agent，返回被取消的数量。
    pub fn cancel_conversation(&self, conversation_id: &str) -> usize {
        let active = self.active.lock().unwrap_or_else(|p| p.into_inner());
        let mut count = 0;
        for ((conv, _), run) in active.iter() {
            if conv == conversation_id {
                run.token.cancel();
                count += 1;
            }
        }
        count
    }

    /// 取某个对话正在运行的 CLI 的 stdin 槽位（用于运行中追加引导消息，C-13）。
    pub fn stdin_for(&self, conversation_id: &str) -> Option<SharedStdin> {
        let active = self.active.lock().unwrap_or_else(|p| p.into_inner());
        active
            .iter()
            .find_map(|((conv, _), run)| (conv == conversation_id).then(|| run.stdin.clone()).flatten())
    }
}

pub struct RunLease<'a> {
    owner: &'a RunningSessions,
    key: (String, String),
    token: CancellationToken,
}

impl RunLease<'_> {
    /// 本次运行的取消令牌：被取消后，CLI 进程会被终止
    pub fn token(&self) -> CancellationToken {
        self.token.clone()
    }

    /// 登记本轮 CLI 的 stdin 槽位，供 `steer_chat` 写入引导消息（C-13）。
    pub fn set_stdin(&self, stdin: SharedStdin) {
        let mut active = self.owner.active.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(run) = active.get_mut(&self.key) {
            run.stdin = Some(stdin);
        }
    }
}

impl Drop for RunLease<'_> {
    fn drop(&mut self) {
        let mut active = self.owner.active.lock().unwrap_or_else(|p| p.into_inner());
        active.remove(&self.key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Database;

    fn stored(id: &str, model: &str, cwd: &str) -> StoredSession {
        StoredSession {
            cli_session_id: id.into(),
            model: model.into(),
            cwd: cwd.into(),
            last_seq: 0,
        }
    }

    #[test]
    fn plan_starts_new_session_without_record() {
        assert_eq!(
            plan_session(None, "default", "/ws/p1", "fresh".into()),
            SessionPlan::New("fresh".into())
        );
    }

    #[test]
    fn plan_resumes_when_model_and_cwd_unchanged() {
        let s = stored("abc", "default", "/ws/p1");
        assert_eq!(
            plan_session(Some(&s), "default", "/ws/p1", "fresh".into()),
            SessionPlan::Resume("abc".into())
        );
    }

    #[test]
    fn plan_starts_new_session_when_model_changed() {
        let s = stored("abc", "sonnet", "/ws/p1");
        assert_eq!(
            plan_session(Some(&s), "opus", "/ws/p1", "fresh".into()),
            SessionPlan::New("fresh".into())
        );
    }

    #[test]
    fn plan_starts_new_session_when_cwd_changed() {
        let s = stored("abc", "default", "/ws/p1");
        assert_eq!(
            plan_session(Some(&s), "default", "/ws/p2", "fresh".into()),
            SessionPlan::New("fresh".into())
        );
    }

    #[test]
    fn validate_id_rejects_path_traversal() {
        assert!(validate_id("p1").is_ok());
        assert!(validate_id("proj_2-x").is_ok());
        assert!(validate_id("").is_err());
        assert!(validate_id("../etc").is_err());
        assert!(validate_id("a/b").is_err());
        assert!(validate_id(&"a".repeat(129)).is_err());
    }

    #[test]
    fn save_load_and_upsert_roundtrip() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");

        assert_eq!(load_session(&conn, "p1", "claude").unwrap(), None);

        save_session(&conn, "p1", "claude", &stored("s1", "default", "/ws/p1"), 10).unwrap();
        assert_eq!(
            load_session(&conn, "p1", "claude").unwrap(),
            Some(stored("s1", "default", "/ws/p1"))
        );

        // 同一主键再次写入应覆盖，而不是报错
        save_session(&conn, "p1", "claude", &stored("s2", "sonnet", "/ws/p1"), 20).unwrap();
        assert_eq!(
            load_session(&conn, "p1", "claude").unwrap(),
            Some(stored("s2", "sonnet", "/ws/p1"))
        );

        // 不同 agent 互不影响
        assert_eq!(load_session(&conn, "p1", "codebuddy").unwrap(), None);

        clear_session(&conn, "p1", "claude").unwrap();
        assert_eq!(load_session(&conn, "p1", "claude").unwrap(), None);
    }

    #[test]
    fn deleting_conversation_cascades_to_sessions() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        crate::projects::seed_conversation_for_test(&conn, "p1");
        save_session(&conn, "p1", "claude", &stored("s1", "default", "/ws/p1"), 10).unwrap();

        conn.execute("DELETE FROM conversations WHERE id = 'p1'", []).unwrap();
        assert_eq!(load_session(&conn, "p1", "claude").unwrap(), None);
    }

    #[test]
    fn running_guard_blocks_second_acquire_until_dropped() {
        let running = RunningSessions::default();
        let lease = running.try_acquire("p1", "claude").expect("first acquire");
        assert!(running.try_acquire("p1", "claude").is_none());
        // 不同 agent 或不同对话不受影响
        assert!(running.try_acquire("p1", "codebuddy").is_some());
        assert!(running.try_acquire("p2", "claude").is_some());
        drop(lease);
        assert!(running.try_acquire("p1", "claude").is_some());
    }

    #[test]
    fn cancel_conversation_only_touches_matching_runs() {
        let running = RunningSessions::default();
        let a = running.try_acquire("p1", "claude").unwrap();
        let b = running.try_acquire("p1", "codebuddy").unwrap();
        let other = running.try_acquire("p2", "claude").unwrap();

        assert_eq!(running.cancel_conversation("p1"), 2);
        assert!(a.token().is_cancelled());
        assert!(b.token().is_cancelled());
        assert!(!other.token().is_cancelled());
        assert_eq!(running.cancel_conversation("missing"), 0);
    }

    #[test]
    fn stdin_slot_is_registered_per_lease_for_steering() {
        let running = RunningSessions::default();
        assert!(running.stdin_for("p1").is_none());
        let lease = running.try_acquire("p1", "claude").unwrap();
        assert!(running.stdin_for("p1").is_none());
        let slot = crate::daemon::claude::shared_stdin();
        lease.set_stdin(slot.clone());
        let found = running.stdin_for("p1").expect("stdin slot");
        assert!(std::sync::Arc::ptr_eq(&found, &slot));
        assert!(running.stdin_for("p2").is_none());
        drop(lease);
        assert!(running.stdin_for("p1").is_none());
    }
}

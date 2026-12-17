//! 项目的本地持久化（SQLite `projects` 表）。
//!
//! 前端的项目列表以这里为准：启动时 `list_projects` 读取；新建、改名、改设备、草稿转已生成
//! 都通过命令写回。项目 ID 由后端生成（UUID），它同时是工作目录名，也是对话的外键。

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::storage::Database;

/// 新建项目时的默认类型与设备（与前端草稿项目的默认值一致）
const DEFAULT_KIND: Kind = Kind::Landing;
const DEFAULT_DEVICE: Device = Device::Desktop;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Landing,
    Mobile,
    Slide,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Landing => "landing",
            Kind::Mobile => "mobile",
            Kind::Slide => "slide",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Draft,
    Generated,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Status::Draft => "draft",
            Status::Generated => "generated",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    Desktop,
    Tablet,
    Mobile,
}

impl Device {
    fn as_str(self) -> &'static str {
        match self {
            Device::Desktop => "desktop",
            Device::Tablet => "tablet",
            Device::Mobile => "mobile",
        }
    }
}

/// 一条项目记录（返回给前端）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub device: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 局部更新：未提供的字段保持不变
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPatch {
    pub name: Option<String>,
    pub kind: Option<Kind>,
    pub status: Option<Status>,
    pub device: Option<Device>,
}

const COLUMNS: &str = "id, name, kind, status, device, created_at, updated_at";

fn row_to_record(row: &rusqlite::Row) -> rusqlite::Result<ProjectRecord> {
    Ok(ProjectRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        status: row.get(3)?,
        device: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<ProjectRecord>> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM projects WHERE id = ?1"),
        params![id],
        row_to_record,
    )
    .optional()
}

fn list(conn: &Connection) -> rusqlite::Result<Vec<ProjectRecord>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM projects ORDER BY created_at DESC, id ASC"
    ))?;
    let rows = stmt.query_map([], row_to_record)?;
    rows.collect()
}

fn create(conn: &Connection, name: &str, now: i64) -> rusqlite::Result<ProjectRecord> {
    let record = ProjectRecord {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.to_string(),
        kind: DEFAULT_KIND.as_str().to_string(),
        status: Status::Draft.as_str().to_string(),
        device: DEFAULT_DEVICE.as_str().to_string(),
        created_at: now,
        updated_at: now,
    };
    conn.execute(
        "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![record.id, record.name, record.kind, record.status, record.device, now],
    )?;
    Ok(record)
}

/// 更新项目；项目不存在时返回 `None`。`updated_at` 每次都会刷新。
fn update(
    conn: &Connection,
    id: &str,
    patch: &ProjectPatch,
    now: i64,
) -> rusqlite::Result<Option<ProjectRecord>> {
    let changed = conn.execute(
        "UPDATE projects SET
           name = COALESCE(?2, name),
           kind = COALESCE(?3, kind),
           status = COALESCE(?4, status),
           device = COALESCE(?5, device),
           updated_at = ?6
         WHERE id = ?1",
        params![
            id,
            patch.name.as_deref(),
            patch.kind.map(Kind::as_str),
            patch.status.map(Status::as_str),
            patch.device.map(Device::as_str),
            now,
        ],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    get(conn, id)
}

/// 项目名称去掉首尾空白，不允许为空
fn normalize_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("项目名称不能为空".to_string());
    }
    Ok(trimmed.to_string())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn list_projects(db: State<'_, Database>) -> Result<Vec<ProjectRecord>, String> {
    let conn = db.connection();
    list(&conn).map_err(|err| format!("读取项目失败：{err}"))
}

#[tauri::command]
pub fn create_project(db: State<'_, Database>, name: String) -> Result<ProjectRecord, String> {
    let name = normalize_name(&name)?;
    let conn = db.connection();
    create(&conn, &name, now_ms()).map_err(|err| format!("创建项目失败：{err}"))
}

#[tauri::command]
pub fn update_project(
    db: State<'_, Database>,
    id: String,
    mut patch: ProjectPatch,
) -> Result<ProjectRecord, String> {
    if let Some(name) = patch.name.take() {
        patch.name = Some(normalize_name(&name)?);
    }
    let conn = db.connection();
    update(&conn, &id, &patch, now_ms())
        .map_err(|err| format!("更新项目失败：{err}"))?
        .ok_or_else(|| format!("项目不存在：{id}"))
}

/// 测试用：插入一个项目和一条同 ID 的对话，满足外键约束
#[cfg(test)]
pub fn seed_conversation_for_test(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
         VALUES (?1, 'test', 'landing', 'draft', 'desktop', 1, 1)",
        params![id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO conversations (id, project_id, created_at, updated_at) VALUES (?1, ?1, 1, 1)",
        params![id],
    )
    .unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Database;

    #[test]
    fn create_then_list_then_update() {
        let db = Database::open_in_memory();
        let conn = db.connection();

        let created = create(&conn, "未命名项目 1", 100).unwrap();
        assert_eq!(created.status, "draft");
        assert_eq!(created.kind, "landing");
        assert_eq!(created.device, "desktop");
        assert_eq!(list(&conn).unwrap(), vec![created.clone()]);

        let patch = ProjectPatch {
            name: Some("极简落地页".into()),
            kind: Some(Kind::Mobile),
            status: Some(Status::Generated),
            device: Some(Device::Mobile),
        };
        let updated = update(&conn, &created.id, &patch, 200).unwrap().unwrap();
        assert_eq!(updated.name, "极简落地页");
        assert_eq!(updated.kind, "mobile");
        assert_eq!(updated.status, "generated");
        assert_eq!(updated.device, "mobile");
        assert_eq!(updated.created_at, 100);
        assert_eq!(updated.updated_at, 200);
    }

    #[test]
    fn partial_update_keeps_other_fields() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created = create(&conn, "a", 1).unwrap();

        let updated = update(&conn, &created.id, &ProjectPatch::default(), 5).unwrap().unwrap();
        assert_eq!(updated.name, "a");
        assert_eq!(updated.status, "draft");
        assert_eq!(updated.updated_at, 5);
    }

    #[test]
    fn update_unknown_project_returns_none() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        assert_eq!(update(&conn, "missing", &ProjectPatch::default(), 1).unwrap(), None);
    }

    #[test]
    fn list_orders_newest_first() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let first = create(&conn, "first", 1).unwrap();
        let second = create(&conn, "second", 2).unwrap();
        let ids: Vec<String> = list(&conn).unwrap().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, vec![second.id, first.id]);
    }

    #[test]
    fn rejects_empty_name() {
        assert!(normalize_name("   ").is_err());
        assert_eq!(normalize_name("  落地页  ").unwrap(), "落地页");
    }

    #[test]
    fn deleting_project_cascades_to_conversations() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        seed_conversation_for_test(&conn, "p1");
        conn.execute("DELETE FROM projects WHERE id = 'p1'", []).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }
}

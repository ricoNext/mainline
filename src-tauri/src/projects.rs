//! 项目的本地持久化（SQLite `projects` 表）。
//!
//! 前端的项目列表以这里为准：启动时 `list_projects` 读取；新建、改名、改设备、草稿转已生成
//! 都通过命令写回。项目 ID 由后端生成（UUID），它同时是工作目录名，也是对话的外键。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::daemon::project_workspace_path;
use crate::linked_dirs::{self, RECENT_MAX};
use crate::storage::Database;

/// 项目名称的最大长度（字符数），与 OpenDesign 的复制名一致
const NAME_MAX_CHARS: usize = 160;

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
    /// 本地工作目录（经过校验的真实路径），agent 经 `--add-dir` 读取
    pub linked_dirs: Vec<String>,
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
    /// 整组替换工作目录；提供时在写入前校验
    pub linked_dirs: Option<Vec<String>>,
}

const COLUMNS: &str = "id, name, kind, status, device, created_at, updated_at, linked_dirs_json";

/// 解析 `linked_dirs_json`：空值或损坏的 JSON 都视为没有工作目录
fn parse_linked_dirs(raw: Option<String>) -> Vec<String> {
    raw.and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok())
        .unwrap_or_default()
}

fn row_to_record(row: &rusqlite::Row) -> rusqlite::Result<ProjectRecord> {
    Ok(ProjectRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        status: row.get(3)?,
        device: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        linked_dirs: parse_linked_dirs(row.get(7)?),
    })
}

/// 读取项目的工作目录，并重新校验（目录可能已被删除或移动）。
/// 与 OpenDesign 一致：任一目录无效时整组忽略，并记录日志；对话照常进行。
pub fn load_linked_dirs(conn: &Connection, id: &str) -> Vec<String> {
    // 项目不存在或读取失败都视为没有工作目录
    let raw: Option<String> = conn
        .query_row(
            "SELECT linked_dirs_json FROM projects WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .unwrap_or(None);
    let dirs = parse_linked_dirs(raw);
    if dirs.is_empty() {
        return dirs;
    }
    match linked_dirs::validate(&dirs) {
        Ok(valid) => valid,
        Err(err) => {
            eprintln!("[mainline-daemon] linked dirs ignored: {err}");
            Vec::new()
        }
    }
}

/// 记录最近使用的工作目录：同一路径刷新时间，只保留最近 `RECENT_MAX` 条
fn remember_recent(conn: &Connection, dir: &str, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO recent_linked_dirs (path, used_at) VALUES (?1, ?2)
         ON CONFLICT(path) DO UPDATE SET used_at = excluded.used_at",
        params![dir, now],
    )?;
    conn.execute(
        "DELETE FROM recent_linked_dirs WHERE path NOT IN (
           SELECT path FROM recent_linked_dirs ORDER BY used_at DESC LIMIT ?1
         )",
        params![RECENT_MAX as i64],
    )?;
    Ok(())
}

/// 最近使用的工作目录，最近的在前
fn list_recent(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT path FROM recent_linked_dirs ORDER BY used_at DESC LIMIT ?1")?;
    let rows = stmt.query_map(params![RECENT_MAX as i64], |row| row.get::<_, String>(0))?;
    rows.collect()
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
        linked_dirs: Vec::new(),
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
/// `patch.linked_dirs` 必须已经通过 `linked_dirs::validate`。
fn update(
    conn: &Connection,
    id: &str,
    patch: &ProjectPatch,
    now: i64,
) -> rusqlite::Result<Option<ProjectRecord>> {
    // 新增的目录才刷新“最近使用”，删除目录不改变最近使用的顺序
    let previous = match patch.linked_dirs {
        Some(_) => get(conn, id)?.map(|record| record.linked_dirs).unwrap_or_default(),
        None => Vec::new(),
    };
    let linked_json = patch
        .linked_dirs
        .as_ref()
        .map(|dirs| serde_json::to_string(dirs).unwrap_or_else(|_| "[]".to_string()));
    let changed = conn.execute(
        "UPDATE projects SET
           name = COALESCE(?2, name),
           kind = COALESCE(?3, kind),
           status = COALESCE(?4, status),
           device = COALESCE(?5, device),
           linked_dirs_json = COALESCE(?6, linked_dirs_json),
           updated_at = ?7
         WHERE id = ?1",
        params![
            id,
            patch.name.as_deref(),
            patch.kind.map(Kind::as_str),
            patch.status.map(Status::as_str),
            patch.device.map(Device::as_str),
            linked_json.as_deref(),
            now,
        ],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    if let Some(dirs) = &patch.linked_dirs {
        for dir in dirs.iter().filter(|dir| !previous.contains(dir)) {
            remember_recent(conn, dir, now)?;
        }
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
    if let Some(dirs) = patch.linked_dirs.take() {
        patch.linked_dirs = Some(linked_dirs::validate(&dirs)?);
    }
    let conn = db.connection();
    update(&conn, &id, &patch, now_ms())
        .map_err(|err| format!("更新项目失败：{err}"))?
        .ok_or_else(|| format!("项目不存在：{id}"))
}

/// 最近使用过的工作目录（跨项目共享，最多 `RECENT_MAX` 条，最近的在前）
#[tauri::command]
pub fn list_recent_linked_dirs(db: State<'_, Database>) -> Result<Vec<String>, String> {
    let conn = db.connection();
    list_recent(&conn).map_err(|err| format!("读取最近使用的目录失败：{err}"))
}

/// 未指定名称时的复制名：「原名 Copy」，超长时截断
fn default_copy_name(source_name: &str) -> String {
    format!("{source_name} Copy").chars().take(NAME_MAX_CHARS).collect()
}

/// 写入一条复制出来的项目：类型、状态、设备与工作目录沿用源项目，但没有对话记录
fn insert_copy(
    conn: &Connection,
    source: &ProjectRecord,
    new_id: &str,
    name: &str,
    now: i64,
) -> rusqlite::Result<ProjectRecord> {
    let record = ProjectRecord {
        id: new_id.to_string(),
        name: name.to_string(),
        kind: source.kind.clone(),
        status: source.status.clone(),
        device: source.device.clone(),
        linked_dirs: source.linked_dirs.clone(),
        created_at: now,
        updated_at: now,
    };
    let linked_json = serde_json::to_string(&record.linked_dirs).unwrap_or_else(|_| "[]".to_string());
    conn.execute(
        "INSERT INTO projects (id, name, kind, status, device, linked_dirs_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![record.id, record.name, record.kind, record.status, record.device, linked_json, now],
    )?;
    Ok(record)
}

/// 递归复制目录（工作目录里只有普通文件与子目录；符号链接不跟随、不复制）
fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let target = dst.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            copy_dir_all(&entry.path(), &target)?;
        } else if file_type.is_file() {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// 复制项目：工作目录文件整体复制到新 ID 下，数据库写入新记录。
/// 写库失败时删除已复制的目录，不留下孤立文件。
#[tauri::command]
pub fn duplicate_project(
    app: AppHandle,
    db: State<'_, Database>,
    id: String,
    name: Option<String>,
) -> Result<ProjectRecord, String> {
    let conn = db.connection();
    let source = get(&conn, &id)
        .map_err(|err| format!("读取项目失败：{err}"))?
        .ok_or_else(|| format!("项目不存在：{id}"))?;
    let name = match name.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) {
        Some(explicit) => normalize_name(&explicit)?.chars().take(NAME_MAX_CHARS).collect(),
        None => default_copy_name(&source.name),
    };
    let new_id = uuid::Uuid::new_v4().to_string();
    let src_dir = project_workspace_path(&app, &id)?;
    let dst_dir = project_workspace_path(&app, &new_id)?;

    let copied = if src_dir.is_dir() {
        if let Err(err) = copy_dir_all(&src_dir, &dst_dir) {
            let _ = std::fs::remove_dir_all(&dst_dir);
            return Err(format!("复制工作目录失败：{err}"));
        }
        true
    } else {
        false
    };
    match insert_copy(&conn, &source, &new_id, &name, now_ms()) {
        Ok(record) => Ok(record),
        Err(err) => {
            if copied {
                let _ = std::fs::remove_dir_all(&dst_dir);
            }
            Err(format!("复制项目失败：{err}"))
        }
    }
}

/// 删除项目：数据库记录先删除，对话与消息随外键级联删除；工作目录随后清理。
/// 目录清理失败只记录日志，不影响删除结果（数据库中已不再有这个项目）。
#[tauri::command]
pub fn delete_project(app: AppHandle, db: State<'_, Database>, id: String) -> Result<(), String> {
    let removed = {
        let conn = db.connection();
        conn.execute("DELETE FROM projects WHERE id = ?1", params![id])
            .map_err(|err| format!("删除项目失败：{err}"))?
    };
    if removed == 0 {
        return Err(format!("项目不存在：{id}"));
    }
    let dir = project_workspace_path(&app, &id)?;
    if dir.exists() {
        if let Err(err) = std::fs::remove_dir_all(&dir) {
            eprintln!("[mainline] 清理项目工作目录失败（{}）：{err}", dir.display());
        }
    }
    Ok(())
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
            linked_dirs: None,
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
    fn linked_dirs_replace_as_a_group_and_survive_reload() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created = create(&conn, "p", 1).unwrap();
        assert!(created.linked_dirs.is_empty());

        let patch = ProjectPatch {
            linked_dirs: Some(vec!["/a".into(), "/b".into()]),
            ..Default::default()
        };
        let updated = update(&conn, &created.id, &patch, 2).unwrap().unwrap();
        assert_eq!(updated.linked_dirs, vec!["/a", "/b"]);
        // 不提供 linked_dirs 时保持原值
        let kept = update(&conn, &created.id, &ProjectPatch::default(), 3).unwrap().unwrap();
        assert_eq!(kept.linked_dirs, vec!["/a", "/b"]);
        // 提供空数组表示清空
        let cleared = update(
            &conn,
            &created.id,
            &ProjectPatch { linked_dirs: Some(Vec::new()), ..Default::default() },
            4,
        )
        .unwrap()
        .unwrap();
        assert!(cleared.linked_dirs.is_empty());
    }

    #[test]
    fn recent_dirs_keep_newest_first_and_are_capped() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created = create(&conn, "p", 1).unwrap();
        for (i, dir) in ["/d1", "/d2", "/d3", "/d4", "/d5", "/d6"].iter().enumerate() {
            let patch = ProjectPatch {
                linked_dirs: Some(vec![dir.to_string()]),
                ..Default::default()
            };
            update(&conn, &created.id, &patch, 10 + i as i64).unwrap();
        }
        // 最多保留 RECENT_MAX 条，最新的在前，最早的 /d1 被挤出
        assert_eq!(list_recent(&conn).unwrap(), vec!["/d6", "/d5", "/d4", "/d3", "/d2"]);
    }

    #[test]
    fn load_linked_dirs_ignores_missing_directories_as_a_group() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created = create(&conn, "p", 1).unwrap();
        let dir = std::env::temp_dir().join(format!("mainline-proj-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let valid = dir.display().to_string();
        let patch = ProjectPatch {
            linked_dirs: Some(linked_dirs::validate(std::slice::from_ref(&valid)).unwrap()),
            ..Default::default()
        };
        update(&conn, &created.id, &patch, 2).unwrap();
        assert_eq!(load_linked_dirs(&conn, &created.id).len(), 1);

        // 目录被删除后整组忽略（与 OpenDesign 一致）
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(load_linked_dirs(&conn, &created.id).is_empty());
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

    #[test]
    fn default_copy_name_appends_copy_and_caps_length() {
        assert_eq!(default_copy_name("落地页"), "落地页 Copy");
        let long = "长".repeat(200);
        assert_eq!(default_copy_name(&long).chars().count(), NAME_MAX_CHARS);
    }

    #[test]
    fn copy_keeps_kind_status_device_and_dirs_but_not_conversations() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        seed_conversation_for_test(&conn, "src");
        update(
            &conn,
            "src",
            &ProjectPatch {
                kind: Some(Kind::Mobile),
                status: Some(Status::Generated),
                device: Some(Device::Mobile),
                ..Default::default()
            },
            2,
        )
        .unwrap();
        let source = get(&conn, "src").unwrap().unwrap();
        assert_eq!(source.id, "src");
        assert_eq!(source.created_at, 1);

        let copy = insert_copy(&conn, &source, "copy", "原项目 Copy", 3).unwrap();
        assert_eq!(copy.id, "copy");
        assert_eq!(copy.name, "原项目 Copy");
        assert_eq!(copy.kind, "mobile");
        assert_eq!(copy.status, "generated");
        assert_eq!(copy.device, "mobile");
        assert_eq!(copy.created_at, 3);

        // 源项目保持不变，且复制品没有对话记录
        assert_eq!(list(&conn).unwrap().len(), 2);
        let copy_conversations: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM conversations WHERE project_id = 'copy'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(copy_conversations, 0);
    }
}

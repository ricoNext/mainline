//! 项目的本地持久化（SQLite `projects` 表）。
//!
//! 前端的项目列表以这里为准：启动时 `list_projects` 读取；新建、改名、改设备、草稿转已生成
//! 都通过命令写回。项目 ID 由后端生成（UUID），它同时是工作目录名，也是对话的外键。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::daemon::{
    LiveRuns, RunningSessions, allow_asset_scope, project_workspace_path,
    project_workspace_path_with_metadata,
};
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

/// 项目类型：普通对话，或原型项目。与单轮发送模式（`daemon::chat_mode::ChatMode`）不同，
/// 它记录项目本身是哪种，首轮发送时按当时的发送模式确定，之后不随发送模式改变。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Chat,
    Prototype,
}

impl Mode {
    fn as_str(self) -> &'static str {
        match self {
            Mode::Chat => "chat",
            Mode::Prototype => "prototype",
        }
    }
}

/// 新建项目的默认类型：普通对话
const DEFAULT_MODE: Mode = Mode::Chat;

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

/// 原型项目元数据（对齐 OpenDesign 的 ProjectMetadata 常用字段）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMetadata {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub platform_targets: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub include_landing_page: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub include_os_widgets: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fidelity: Option<String>,
    /// 项目主目录（外部目录）；为空时使用应用托管的 workspaces/<projectId>
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_dir: Option<String>,
    /// 绑定的设计系统包 ID（按固定顺序注入该系统的 DESIGN.md / tokens.css 等）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub design_system_id: Option<String>,
    /// 项目意图：目前支持 `web-clone`（网站复刻），空表示普通原型
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent: Option<String>,
}

/// 校验并规范化项目主目录（对齐 OpenDesign metadata.baseDir），
/// 并规范化 designSystemId 等元数据字段。
fn validate_metadata(mut metadata: ProjectMetadata) -> Result<ProjectMetadata, String> {
    if let Some(raw) = metadata.base_dir.take() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            metadata.base_dir = None;
        } else {
            let mut dirs = linked_dirs::validate(&[trimmed.to_string()])
                .map_err(|err| err.replace("工作目录", "项目目录"))?;
            metadata.base_dir = dirs.pop();
        }
    }
    if let Some(raw) = metadata.fidelity.take() {
        let value = raw.trim().to_ascii_lowercase();
        metadata.fidelity = match value.as_str() {
            "" => None,
            "wireframe" | "high-fidelity" => Some(value),
            other => return Err(format!("不支持的项目 fidelity：{other}（可选：wireframe、high-fidelity）")),
        };
    }
    if let Some(raw) = metadata.design_system_id.take() {
        let trimmed = raw.trim();
        metadata.design_system_id = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(raw) = metadata.intent.take() {
        let value = raw.trim().to_ascii_lowercase();
        metadata.intent = match value.as_str() {
            "" => None,
            "web-clone" => Some(value),
            other => return Err(format!("不支持的项目 intent：{other}（可选：web-clone）")),
        };
    }
    Ok(metadata)
}

fn parse_metadata(raw: Option<String>) -> ProjectMetadata {
    raw.and_then(|json| serde_json::from_str::<ProjectMetadata>(&json).ok())
        .unwrap_or_default()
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
    /// 项目类型：`chat` 普通对话，`prototype` 原型
    pub mode: String,
    /// 所属工作空间；旧项目默认归入本机个人空间
    pub workspace_id: String,
    /// 项目可见性：`personal` 仅自己可见（默认），`team` 共享到当前团队空间
    pub workspace_visibility: String,
    /// 本地工作目录（经过校验的真实路径），agent 经 `--add-dir` 读取
    pub linked_dirs: Vec<String>,
    /// 与 `linked_dirs` 一一对应的来源上下文（project / local-code + label）
    pub linked_dir_contexts: Vec<linked_dirs::LinkedDirContext>,
    /// 是否有进行中的回合（由 `list_projects` 按 `LiveRuns` 填充，侧栏据此显示「生成中」）
    pub running: bool,
    /// 原型项目元数据
    pub metadata: ProjectMetadata,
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
    /// 整组替换关联目录上下文（含 project / local-code 与 label）；
    /// 提供时以它为准并同步生成 `linked_dirs`
    pub linked_dir_contexts: Option<Vec<linked_dirs::LinkedDirContext>>,
    /// 项目类型（普通对话 / 原型）。只在首轮发送时写入一次，之后不再修改
    pub mode: Option<Mode>,
    /// 原型项目元数据（整组替换）
    pub metadata: Option<ProjectMetadata>,
}

const COLUMNS: &str = "id, name, kind, status, device, created_at, updated_at, linked_dirs_json, mode, metadata_json, linked_dir_contexts_json, workspace_id, workspace_visibility";

/// 解析 `linked_dirs_json`：空值或损坏的 JSON 都视为没有工作目录
fn parse_linked_dirs(raw: Option<String>) -> Vec<String> {
    raw.and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok())
        .unwrap_or_default()
}

/// 解析 `linked_dir_contexts_json`；缺失时按旧数据的 `local-code` 兜底，
/// 并确保上下文顺序与 `linked_dirs` 对齐（路径列表是权威集合）。
fn parse_linked_contexts(raw: Option<String>, dirs: &[String]) -> Vec<linked_dirs::LinkedDirContext> {
    if dirs.is_empty() {
        return Vec::new();
    }
    let parsed = raw
        .and_then(|json| serde_json::from_str::<Vec<linked_dirs::LinkedDirContext>>(&json).ok())
        .unwrap_or_default();
    dirs.iter()
        .map(|dir| {
            parsed
                .iter()
                .find(|ctx| &ctx.dir == dir)
                .cloned()
                .unwrap_or_else(|| linked_dirs::LinkedDirContext {
                    dir: dir.clone(),
                    kind: linked_dirs::KIND_LOCAL_CODE.to_string(),
                    label: Some(linked_dirs::folder_name(dir)),
                    source_project_id: None,
                })
        })
        .collect()
}

fn row_to_record(row: &rusqlite::Row) -> rusqlite::Result<ProjectRecord> {
    let linked_dirs = parse_linked_dirs(row.get(7)?);
    let contexts_raw: Option<String> = row.get(10)?;
    Ok(ProjectRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        status: row.get(3)?,
        device: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        linked_dir_contexts: parse_linked_contexts(contexts_raw, &linked_dirs),
        linked_dirs,
        mode: row.get(8)?,
        metadata: parse_metadata(row.get(9)?),
        workspace_id: row.get(11)?,
        workspace_visibility: row.get(12)?,
        running: false,
    })
}

/// 读取项目的工作目录，并重新校验（目录可能已被删除或移动）。
/// 与 OpenDesign 一致：任一目录无效时整组忽略，并记录日志；对话照常进行。
#[cfg(test)]
pub fn load_linked_dirs(conn: &Connection, id: &str) -> Vec<String> {
    load_linked_state(conn, id).0
}

/// 每轮运行时读取并校验工作目录与来源上下文；无效时整组忽略。
/// 路径经 canonical 规范化后与上下文对齐，旧数据缺少上下文时按 local-code 兜底。
pub fn load_linked_state(
    conn: &Connection,
    id: &str,
) -> (Vec<String>, Vec<linked_dirs::LinkedDirContext>) {
    // 项目不存在或读取失败都视为没有工作目录
    let raw: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT linked_dirs_json, linked_dir_contexts_json FROM projects WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok();
    let Some((raw_dirs, raw_contexts)) = raw else {
        return (Vec::new(), Vec::new());
    };
    let dirs = parse_linked_dirs(raw_dirs);
    if dirs.is_empty() {
        return (Vec::new(), Vec::new());
    }
    match linked_dirs::validate(&dirs) {
        Ok(valid) => {
            let contexts = parse_linked_contexts(raw_contexts, &valid);
            // 上下文里的路径已随 canonical 路径对齐；正常保存的数据不会失效，
            // 仍以校验后的 valid 列表为准，避免上下文与挂载目录不一致。
            let aligned: Vec<linked_dirs::LinkedDirContext> = valid
                .iter()
                .map(|dir| {
                    contexts
                        .iter()
                        .find(|ctx| &ctx.dir == dir)
                        .cloned()
                        .unwrap_or_else(|| linked_dirs::LinkedDirContext {
                            dir: dir.clone(),
                            kind: linked_dirs::KIND_LOCAL_CODE.to_string(),
                            label: Some(linked_dirs::folder_name(dir)),
                            source_project_id: None,
                        })
                })
                .collect();
            (valid, aligned)
        }
        Err(err) => {
            crate::runtime_logs::warn("backend", format!("linked dirs ignored: {err}"));
            (Vec::new(), Vec::new())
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

#[cfg(test)]
fn list(conn: &Connection) -> rusqlite::Result<Vec<ProjectRecord>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM projects ORDER BY created_at DESC, id ASC"
    ))?;
    let rows = stmt.query_map([], row_to_record)?;
    rows.collect()
}

/// 按工作空间过滤项目（列表 / 引用项目等所有项目读取入口都必须走这里）
fn list_in_workspace(conn: &Connection, workspace_id: &str) -> rusqlite::Result<Vec<ProjectRecord>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM projects WHERE workspace_id = ?1 ORDER BY created_at DESC, id ASC"
    ))?;
    let rows = stmt.query_map(params![workspace_id], row_to_record)?;
    rows.collect()
}

#[cfg(test)]
fn create(conn: &Connection, name: &str, mode: Mode, now: i64) -> rusqlite::Result<ProjectRecord> {
    create_with_linked_dirs(conn, name, mode, &[], now)
}

#[cfg(test)]
fn create_with_linked_dirs(
    conn: &Connection,
    name: &str,
    mode: Mode,
    linked_dirs: &[String],
    now: i64,
) -> rusqlite::Result<ProjectRecord> {
    create_with_options(conn, name, mode, linked_dirs, &ProjectMetadata::default(), now)
}

#[cfg(test)]
fn create_with_options(
    conn: &Connection,
    name: &str,
    mode: Mode,
    linked_dirs: &[String],
    metadata: &ProjectMetadata,
    now: i64,
) -> rusqlite::Result<ProjectRecord> {
    let contexts = linked_dirs::contexts_from_dirs(linked_dirs);
    create_with_contexts(conn, name, mode, linked_dirs, &contexts, metadata, now)
}

#[cfg(test)]
fn create_with_contexts(
    conn: &Connection,
    name: &str,
    mode: Mode,
    linked_dirs: &[String],
    linked_dir_contexts: &[linked_dirs::LinkedDirContext],
    metadata: &ProjectMetadata,
    now: i64,
) -> rusqlite::Result<ProjectRecord> {
    create_with_contexts_in_workspace(
        conn,
        crate::workspace::LOCAL_WORKSPACE_ID,
        name,
        mode,
        linked_dirs,
        linked_dir_contexts,
        metadata,
        now,
    )
}

#[allow(clippy::too_many_arguments)]
fn create_with_contexts_in_workspace(
    conn: &Connection,
    workspace_id: &str,
    name: &str,
    mode: Mode,
    linked_dirs: &[String],
    linked_dir_contexts: &[linked_dirs::LinkedDirContext],
    metadata: &ProjectMetadata,
    now: i64,
) -> rusqlite::Result<ProjectRecord> {
    let record = ProjectRecord {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.to_string(),
        kind: DEFAULT_KIND.as_str().to_string(),
        status: Status::Draft.as_str().to_string(),
        device: DEFAULT_DEVICE.as_str().to_string(),
        mode: mode.as_str().to_string(),
        workspace_id: workspace_id.to_string(),
        workspace_visibility: VISIBILITY_PERSONAL.to_string(),
        linked_dirs: linked_dirs.to_vec(),
        linked_dir_contexts: linked_dir_contexts.to_vec(),
        running: false,
        metadata: metadata.clone(),
        created_at: now,
        updated_at: now,
    };
    let linked_json = serde_json::to_string(&record.linked_dirs).unwrap_or_else(|_| "[]".to_string());
    let metadata_json = serde_json::to_string(&record.metadata).unwrap_or_else(|_| "{}".to_string());
    let contexts_json =
        serde_json::to_string(&record.linked_dir_contexts).unwrap_or_else(|_| "[]".to_string());
    conn.execute(
        "INSERT INTO projects (id, name, kind, status, device, mode, workspace_id, workspace_visibility, linked_dirs_json, metadata_json, linked_dir_contexts_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
        params![
            record.id,
            record.name,
            record.kind,
            record.status,
            record.device,
            record.mode,
            record.workspace_id,
            record.workspace_visibility,
            linked_json,
            metadata_json,
            contexts_json,
            now
        ],
    )?;
    // 新建时选好的工作目录也进入“最近使用”，与后续更新行为一致
    for dir in linked_dirs {
        remember_recent(conn, dir, now)?;
    }
    Ok(record)
}

/// 更新项目；项目不存在时返回 `None`。`updated_at` 每次都会刷新。
/// `patch.linked_dirs` 必须已经通过 `linked_dirs::validate`；
/// `patch.linked_dir_contexts` 必须已经通过 `linked_dirs::normalize_contexts`。
fn update(
    conn: &Connection,
    id: &str,
    patch: &ProjectPatch,
    now: i64,
) -> rusqlite::Result<Option<ProjectRecord>> {
    let previous = match patch.linked_dirs.is_some() || patch.linked_dir_contexts.is_some() {
        true => get(conn, id)?,
        false => None,
    };
    // 上下文优先：提供时目录列表由上下文派生；只给路径时保留仍存在的旧上下文
    let (linked_dirs, contexts) = if let Some(contexts) = &patch.linked_dir_contexts {
        let dirs = linked_dirs::dirs_from_contexts(contexts);
        (Some(dirs), Some(contexts.clone()))
    } else if let Some(dirs) = &patch.linked_dirs {
        let previous_contexts = previous
            .as_ref()
            .map(|record| record.linked_dir_contexts.clone())
            .unwrap_or_default();
        let contexts: Vec<linked_dirs::LinkedDirContext> = dirs
            .iter()
            .map(|dir| {
                previous_contexts
                    .iter()
                    .find(|ctx| &ctx.dir == dir)
                    .cloned()
                    .unwrap_or_else(|| linked_dirs::LinkedDirContext {
                        dir: dir.clone(),
                        kind: linked_dirs::KIND_LOCAL_CODE.to_string(),
                        label: Some(linked_dirs::folder_name(dir)),
                        source_project_id: None,
                    })
            })
            .collect();
        (Some(dirs.clone()), Some(contexts))
    } else {
        (None, None)
    };
    let linked_json = linked_dirs
        .as_ref()
        .map(|dirs| serde_json::to_string(dirs).unwrap_or_else(|_| "[]".to_string()));
    let contexts_json = contexts
        .as_ref()
        .map(|contexts| serde_json::to_string(contexts).unwrap_or_else(|_| "[]".to_string()));
    let metadata_json = patch
        .metadata
        .as_ref()
        .map(|metadata| serde_json::to_string(metadata).unwrap_or_else(|_| "{}".to_string()));
    let changed = conn.execute(
        "UPDATE projects SET
           name = COALESCE(?2, name),
           kind = COALESCE(?3, kind),
           status = COALESCE(?4, status),
           device = COALESCE(?5, device),
           linked_dirs_json = COALESCE(?6, linked_dirs_json),
           mode = COALESCE(?7, mode),
           metadata_json = COALESCE(?8, metadata_json),
           linked_dir_contexts_json = COALESCE(?9, linked_dir_contexts_json),
           updated_at = ?10
         WHERE id = ?1",
        params![
            id,
            patch.name.as_deref(),
            patch.kind.map(Kind::as_str),
            patch.status.map(Status::as_str),
            patch.device.map(Device::as_str),
            linked_json.as_deref(),
            patch.mode.map(Mode::as_str),
            metadata_json.as_deref(),
            contexts_json.as_deref(),
            now,
        ],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    if let Some(dirs) = &linked_dirs {
        let previous_dirs = previous.map(|record| record.linked_dirs).unwrap_or_default();
        for dir in dirs.iter().filter(|dir| !previous_dirs.contains(dir)) {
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

/// 项目可见性：仅自己可见（默认）
const VISIBILITY_PERSONAL: &str = "personal";
/// 项目可见性：共享到当前团队空间
const VISIBILITY_TEAM: &str = "team";

fn normalize_visibility(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "personal" => Ok(VISIBILITY_PERSONAL),
        "team" => Ok(VISIBILITY_TEAM),
        other => Err(format!("不支持的可见性：{other}（可选：personal、team）")),
    }
}

/// 写入项目可见性；项目不存在时返回 `None`
fn set_visibility(
    conn: &Connection,
    id: &str,
    visibility: &str,
    now: i64,
) -> rusqlite::Result<Option<ProjectRecord>> {
    let changed = conn.execute(
        "UPDATE projects SET workspace_visibility = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, visibility, now],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    get(conn, id)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn list_projects(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    live: State<'_, LiveRuns>,
    workspace_id: String,
) -> Result<Vec<ProjectRecord>, String> {
    let conn = db.connection();
    let workspace_id = workspace_id.trim().to_string();
    crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
    let mut records =
        list_in_workspace(&conn, &workspace_id).map_err(|err| format!("读取项目失败：{err}"))?;
    // 启动/刷新列表时把已有 baseDir 加入 asset 作用域，外部目录里的原型才能直接预览
    for record in &records {
        if let Some(base_dir) = record.metadata.base_dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            if let Ok(real) = std::fs::canonicalize(base_dir) {
                allow_asset_scope(&app, &real);
            }
        }
    }
    // 进行中的回合在后端内存中：项目只要有一条对话在运行就标记为「生成中」
    let running = live.running_ids();
    if !running.is_empty() {
        let mut stmt = conn
            .prepare("SELECT id FROM conversations WHERE project_id = ?1")
            .map_err(|err| format!("读取项目对话失败：{err}"))?;
        for record in &mut records {
            let ids: Vec<String> = stmt
                .query_map(params![record.id], |row| row.get(0))
                .map_err(|err| format!("读取项目对话失败：{err}"))?
                .collect::<rusqlite::Result<_>>()
                .map_err(|err| format!("读取项目对话失败：{err}"))?;
            record.running = ids.iter().any(|id| running.contains(id));
        }
    }
    Ok(records)
}

#[tauri::command]
pub fn create_project(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    name: String,
    workspace_id: String,
    mode: Option<Mode>,
    linked_dirs: Option<Vec<String>>,
    linked_dir_contexts: Option<Vec<linked_dirs::LinkedDirContext>>,
    metadata: Option<ProjectMetadata>,
) -> Result<ProjectRecord, String> {
    let name = normalize_name(&name)?;
    let mode = mode.unwrap_or(DEFAULT_MODE);
    // 新建项目时若已在欢迎区选好工作目录，和项目记录一起落库（先校验，失败则不创建）；
    // 带来源上下文的请求以上下文为准并派生路径列表
    let (dirs, contexts) = match linked_dir_contexts {
        Some(contexts) => {
            let contexts = linked_dirs::normalize_contexts(&contexts)?;
            let dirs = linked_dirs::dirs_from_contexts(&contexts);
            (dirs, contexts)
        }
        None => {
            let dirs = match linked_dirs {
                Some(dirs) => linked_dirs::validate(&dirs)?,
                None => Vec::new(),
            };
            let contexts = linked_dirs::contexts_from_dirs(&dirs);
            (dirs, contexts)
        }
    };
    let metadata = validate_metadata(metadata.unwrap_or_default())?;
    if let Some(base_dir) = metadata.base_dir.as_deref() {
        allow_asset_scope(&app, Path::new(base_dir));
    }
    let conn = db.connection();
    let workspace_id = workspace_id.trim().to_string();
    crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
    validate_design_system_binding(&conn, &metadata)?;
    create_with_contexts_in_workspace(
        &conn,
        &workspace_id,
        &name,
        mode,
        &dirs,
        &contexts,
        &metadata,
        now_ms(),
    )
    .map_err(|err| format!("创建项目失败：{err}"))
}

/// 设置项目可见性（个人项目 / 团队项目）。仅允许当前工作空间内的项目。
#[tauri::command]
pub fn set_project_visibility(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    id: String,
    workspace_id: String,
    visibility: String,
) -> Result<ProjectRecord, String> {
    let conn = db.connection();
    let workspace_id = workspace_id.trim().to_string();
    crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
    let visibility = normalize_visibility(&visibility)?;
    if visibility == VISIBILITY_TEAM && workspace_id == crate::workspace::LOCAL_WORKSPACE_ID {
        return Err("本机个人空间不支持团队项目，请先切换到团队工作空间".to_string());
    }
    get(&conn, &id)
        .map_err(|err| format!("读取项目失败：{err}"))?
        .filter(|record| record.workspace_id == workspace_id)
        .ok_or_else(|| format!("项目不存在：{id}"))?;
    set_visibility(&conn, &id, visibility, now_ms())
        .map_err(|err| format!("更新项目可见性失败：{err}"))?
        .ok_or_else(|| format!("项目不存在：{id}"))
}

/// 读取项目元数据（对话构建系统提示词时使用）
pub fn load_metadata(conn: &Connection, id: &str) -> ProjectMetadata {
    conn.query_row(
        "SELECT metadata_json FROM projects WHERE id = ?1",
        params![id],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .ok()
    .flatten()
    .map(parse_metadata)
    .unwrap_or_default()
}

/// 校验并规范化工作目录（供尚无项目的欢迎区在新建前即时校验）
#[tauri::command]
pub fn validate_linked_dirs(dirs: Vec<String>) -> Result<Vec<String>, String> {
    linked_dirs::validate(&dirs)
}

/// 校验并规范化带来源的关联目录上下文（引用项目 / 关联本地代码）
#[tauri::command]
pub fn validate_linked_contexts(
    contexts: Vec<linked_dirs::LinkedDirContext>,
) -> Result<Vec<linked_dirs::LinkedDirContext>, String> {
    linked_dirs::normalize_contexts(&contexts)
}

/// 项目绑定的设计系统必须存在；解除绑定（None）不校验
fn validate_design_system_binding(conn: &Connection, metadata: &ProjectMetadata) -> Result<(), String> {
    let Some(id) = metadata.design_system_id.as_deref() else {
        return Ok(());
    };
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM design_systems WHERE id = ?1",
            params![id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|err| format!("读取设计系统失败：{err}"))?
        .is_some();
    if !exists {
        return Err(format!("设计系统不存在：{id}"));
    }
    Ok(())
}

#[tauri::command]
pub fn update_project(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    id: String,
    workspace_id: String,
    mut patch: ProjectPatch,
) -> Result<ProjectRecord, String> {
    if let Some(name) = patch.name.take() {
        patch.name = Some(normalize_name(&name)?);
    }
    if let Some(contexts) = patch.linked_dir_contexts.take() {
        let contexts = linked_dirs::normalize_contexts(&contexts)?;
        patch.linked_dirs = Some(linked_dirs::dirs_from_contexts(&contexts));
        patch.linked_dir_contexts = Some(contexts);
    } else if let Some(dirs) = patch.linked_dirs.take() {
        patch.linked_dirs = Some(linked_dirs::validate(&dirs)?);
    }
    if let Some(metadata) = patch.metadata.take() {
        let metadata = validate_metadata(metadata)?;
        if let Some(base_dir) = metadata.base_dir.as_deref() {
            allow_asset_scope(&app, Path::new(base_dir));
        }
        patch.metadata = Some(metadata);
    }
    let conn = db.connection();
    let workspace_id = workspace_id.trim().to_string();
    crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
    let _existing = get(&conn, &id)
        .map_err(|err| format!("读取项目失败：{err}"))?
        .filter(|record| record.workspace_id == workspace_id)
        .ok_or_else(|| format!("项目不存在：{id}"))?;
    if let Some(metadata) = patch.metadata.as_ref() {
        validate_design_system_binding(&conn, metadata)?;
    }
    update(&conn, &id, &patch, now_ms())
        .map_err(|err| format!("更新项目失败：{err}"))?
        .ok_or_else(|| format!("项目不存在：{id}"))
}

/// 最近使用过的工作目录（跨项目共享，最多 `RECENT_MAX` 条，最近的在前）；
/// 已被删除或失效的目录直接隐藏。
#[tauri::command]
pub fn list_recent_linked_dirs(db: State<'_, Database>) -> Result<Vec<String>, String> {
    let conn = db.connection();
    let dirs = list_recent(&conn).map_err(|err| format!("读取最近使用的目录失败：{err}"))?;
    Ok(dirs
        .into_iter()
        .filter(|dir| Path::new(dir).is_dir())
        .take(RECENT_MAX)
        .collect())
}

/// 可被引用的其它项目及其真实工作目录。
/// 托管项目在需要时物化目录；外部 baseDir 失效的项目隐藏；排除当前项目与同目录项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceProject {
    pub id: String,
    pub name: String,
    pub dir: String,
    pub kind: String,
    pub updated_at: i64,
}

#[tauri::command]
pub fn list_reference_projects(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    workspace_id: String,
    current_project_id: Option<String>,
) -> Result<Vec<ReferenceProject>, String> {
    let conn = db.connection();
    let workspace_id = workspace_id.trim().to_string();
    crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
    let records =
        list_in_workspace(&conn, &workspace_id).map_err(|err| format!("读取项目失败：{err}"))?;
    let current_id = current_project_id.unwrap_or_default();
    let current_dir = records
        .iter()
        .find(|record| record.id == current_id)
        .and_then(|record| resolve_reference_dir(&app, record).ok());
    let mut out: Vec<ReferenceProject> = Vec::new();
    let mut seen_dirs: Vec<String> = Vec::new();
    for record in records {
        if record.id == current_id {
            continue;
        }
        let Ok(dir) = resolve_reference_dir(&app, &record) else {
            continue;
        };
        if current_dir.as_deref() == Some(dir.as_str()) || seen_dirs.contains(&dir) {
            continue;
        }
        seen_dirs.push(dir.clone());
        out.push(ReferenceProject {
            id: record.id,
            name: record.name,
            dir,
            kind: record.kind,
            updated_at: record.updated_at,
        });
    }
    Ok(out)
}

/// 解析其它项目的真实工作目录：外部目录失效则失败；托管目录不存在时按需创建。
fn resolve_reference_dir(app: &tauri::AppHandle, record: &ProjectRecord) -> Result<String, String> {
    if let Some(base_dir) = record
        .metadata
        .base_dir
        .as_deref()
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
    {
        let real = std::fs::canonicalize(base_dir)
            .map_err(|err| format!("项目目录不存在或无法访问（{base_dir}）：{err}"))?;
        if !real.is_dir() {
            return Err(format!("项目目录不是文件夹：{base_dir}"));
        }
        return Ok(real.to_string_lossy().to_string());
    }
    let dir = project_workspace_path(app, &record.id)?;
    std::fs::create_dir_all(&dir).map_err(|err| format!("创建工作区失败：{err}"))?;
    let real = std::fs::canonicalize(&dir).map_err(|err| format!("解析工作区失败：{err}"))?;
    Ok(real.to_string_lossy().to_string())
}

/// 未指定名称时的复制名：「原名 Copy」，超长时截断
fn default_copy_name(source_name: &str) -> String {
    format!("{source_name} Copy").chars().take(NAME_MAX_CHARS).collect()
}

/// 写入一条复制出来的项目：类型、状态、设备与工作目录沿用源项目，但没有对话记录。
/// 副本文件会复制进自己的托管工作目录，因此不再沿用源项目的外部 baseDir。
fn insert_copy(
    conn: &Connection,
    source: &ProjectRecord,
    new_id: &str,
    name: &str,
    now: i64,
) -> rusqlite::Result<ProjectRecord> {
    let mut metadata = source.metadata.clone();
    metadata.base_dir = None;
    let record = ProjectRecord {
        id: new_id.to_string(),
        name: name.to_string(),
        kind: source.kind.clone(),
        status: source.status.clone(),
        device: source.device.clone(),
        mode: source.mode.clone(),
        workspace_id: source.workspace_id.clone(),
        workspace_visibility: source.workspace_visibility.clone(),
        linked_dirs: source.linked_dirs.clone(),
        linked_dir_contexts: source.linked_dir_contexts.clone(),
        running: false,
        metadata,
        created_at: now,
        updated_at: now,
    };
    let linked_json = serde_json::to_string(&record.linked_dirs).unwrap_or_else(|_| "[]".to_string());
    let metadata_json = serde_json::to_string(&record.metadata).unwrap_or_else(|_| "{}".to_string());
    let contexts_json =
        serde_json::to_string(&record.linked_dir_contexts).unwrap_or_else(|_| "[]".to_string());
    conn.execute(
        "INSERT INTO projects (id, name, kind, status, device, mode, workspace_id, workspace_visibility, linked_dirs_json, metadata_json, linked_dir_contexts_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
        params![
            record.id,
            record.name,
            record.kind,
            record.status,
            record.device,
            record.mode,
            record.workspace_id,
            record.workspace_visibility,
            linked_json,
            metadata_json,
            contexts_json,
            now
        ],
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
    workspace_id: String,
    name: Option<String>,
) -> Result<ProjectRecord, String> {
    let conn = db.connection();
    let workspace_id = workspace_id.trim().to_string();
    crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
    let source = get(&conn, &id)
        .map_err(|err| format!("读取项目失败：{err}"))?
        .filter(|record| record.workspace_id == workspace_id)
        .ok_or_else(|| format!("项目不存在：{id}"))?;
    let name = match name.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) {
        Some(explicit) => normalize_name(&explicit)?.chars().take(NAME_MAX_CHARS).collect(),
        None => default_copy_name(&source.name),
    };
    let new_id = uuid::Uuid::new_v4().to_string();
    let src_dir = project_workspace_path_with_metadata(&app, &id, &source.metadata)?;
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

/// 删除项目：先取消该项目下正在运行的对话（对标 OpenDesign 删除项目时取消其运行），
/// 数据库记录随后删除，对话与消息随外键级联删除；工作目录最后清理。
/// 目录清理失败只记录日志，不影响删除结果（数据库中已不再有这个项目）。
#[tauri::command]
pub fn delete_project(
    app: AppHandle,
    db: State<'_, Database>,
    running: State<'_, RunningSessions>,
    id: String,
    workspace_id: String,
) -> Result<(), String> {
    let (removed, external_base) = {
        let conn = db.connection();
        let workspace_id = workspace_id.trim().to_string();
        crate::workspace::validate_workspace_scope(&app, &conn, &workspace_id)?;
        let record = get(&conn, &id)
            .map_err(|err| format!("读取项目失败：{err}"))?
            .filter(|record| record.workspace_id == workspace_id)
            .ok_or_else(|| format!("项目不存在：{id}"))?;
        let base_dir = record.metadata.base_dir;
        // 正在生成的对话先停止：避免项目删除后 CLI 继续写入已删除的目录/记录
        let ids: Vec<String> = conn
            .prepare("SELECT id FROM conversations WHERE project_id = ?1")
            .and_then(|mut stmt| {
                stmt.query_map(params![id], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()
            })
            .unwrap_or_default();
        for conversation_id in &ids {
            running.cancel_conversation(conversation_id);
        }
        let removed = conn
            .execute("DELETE FROM projects WHERE id = ?1", params![id])
            .map_err(|err| format!("删除项目失败：{err}"))?;
        (removed, base_dir)
    };
    if removed == 0 {
        return Err(format!("项目不存在：{id}"));
    }
    // baseDir 是用户的外部目录，删除项目时不能删除用户文件；只清理应用托管目录
    if external_base.is_none() {
        let dir = project_workspace_path(&app, &id)?;
        if dir.exists() {
            if let Err(err) = std::fs::remove_dir_all(&dir) {
                crate::runtime_logs::warn("backend", format!("清理项目工作目录失败（{}）：{err}", dir.display()));
            }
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

        let created = create(&conn, "未命名项目 1", Mode::Chat, 100).unwrap();
        assert_eq!(created.status, "draft");
        assert_eq!(created.kind, "landing");
        assert_eq!(created.device, "desktop");
        assert_eq!(created.mode, "chat");
        assert_eq!(list(&conn).unwrap(), vec![created.clone()]);

        let patch = ProjectPatch {
            name: Some("极简落地页".into()),
            kind: Some(Kind::Mobile),
            status: Some(Status::Generated),
            device: Some(Device::Mobile),
            mode: Some(Mode::Prototype),
            linked_dirs: None,
            linked_dir_contexts: None,
            metadata: None,
        };
        let updated = update(&conn, &created.id, &patch, 200).unwrap().unwrap();
        assert_eq!(updated.name, "极简落地页");
        assert_eq!(updated.kind, "mobile");
        assert_eq!(updated.status, "generated");
        assert_eq!(updated.device, "mobile");
        assert_eq!(updated.mode, "prototype");
        assert_eq!(updated.created_at, 100);
        assert_eq!(updated.updated_at, 200);
    }

    #[test]
    fn partial_update_keeps_other_fields() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created = create(&conn, "a", Mode::Chat, 1).unwrap();

        let updated = update(&conn, &created.id, &ProjectPatch::default(), 5).unwrap().unwrap();
        assert_eq!(updated.name, "a");
        assert_eq!(updated.status, "draft");
        assert_eq!(updated.mode, "chat");
        assert_eq!(updated.updated_at, 5);
    }

    #[test]
    fn creating_with_prototype_mode_marks_the_project() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created = create(&conn, "原型", Mode::Prototype, 1).unwrap();
        assert_eq!(created.mode, "prototype");
        assert_eq!(get(&conn, &created.id).unwrap().unwrap().mode, "prototype");
    }

    #[test]
    fn creating_with_linked_dirs_saves_and_remembers_them() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created =
            create_with_linked_dirs(&conn, "带目录", Mode::Prototype, &["/w1".to_string()], 1).unwrap();
        assert_eq!(created.linked_dirs, vec!["/w1"]);
        assert_eq!(get(&conn, &created.id).unwrap().unwrap().linked_dirs, vec!["/w1"]);
        assert_eq!(list_recent(&conn).unwrap(), vec!["/w1"]);
    }

    #[test]
    fn linked_dirs_replace_as_a_group_and_survive_reload() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let created = create(&conn, "p", Mode::Chat, 1).unwrap();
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
        let created = create(&conn, "p", Mode::Chat, 1).unwrap();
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
        let created = create(&conn, "p", Mode::Chat, 1).unwrap();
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
        let first = create(&conn, "first", Mode::Chat, 1).unwrap();
        let second = create(&conn, "second", Mode::Chat, 2).unwrap();
        let ids: Vec<String> = list(&conn).unwrap().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, vec![second.id, first.id]);
    }

    #[test]
    fn projects_are_scoped_by_workspace_and_copies_keep_workspace() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        let local = create(&conn, "本机项目", Mode::Chat, 1).unwrap();
        assert_eq!(local.workspace_id, crate::workspace::LOCAL_WORKSPACE_ID);
        let team = create_with_contexts_in_workspace(
            &conn,
            "ws_team",
            "团队项目",
            Mode::Prototype,
            &[],
            &[],
            &ProjectMetadata::default(),
            2,
        )
        .unwrap();
        assert_eq!(team.workspace_id, "ws_team");

        // 各自只返回所属工作空间的项目，不会互相泄漏
        let local_list = list_in_workspace(&conn, crate::workspace::LOCAL_WORKSPACE_ID).unwrap();
        assert_eq!(local_list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec![local.id.as_str()]);
        let team_list = list_in_workspace(&conn, "ws_team").unwrap();
        assert_eq!(team_list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec![team.id.as_str()]);
        assert!(list_in_workspace(&conn, "ws_unknown").unwrap().is_empty());

        // 新建项目默认是个人项目
        assert_eq!(local.workspace_visibility, VISIBILITY_PERSONAL);
        assert_eq!(team.workspace_visibility, VISIBILITY_PERSONAL);

        // 复制品沿用源项目的工作空间与可见性
        let shared = set_visibility(&conn, &team.id, VISIBILITY_TEAM, 3).unwrap().unwrap();
        assert_eq!(shared.workspace_visibility, VISIBILITY_TEAM);
        let copy = insert_copy(&conn, &shared, "copy_team", "团队项目 Copy", 4).unwrap();
        assert_eq!(copy.workspace_id, "ws_team");
        assert_eq!(copy.workspace_visibility, VISIBILITY_TEAM);
        assert_eq!(list_in_workspace(&conn, "ws_team").unwrap().len(), 2);
        assert_eq!(list_in_workspace(&conn, crate::workspace::LOCAL_WORKSPACE_ID).unwrap().len(), 1);

        // 可以再移回个人项目；未知可见性被拒绝
        let personal = set_visibility(&conn, &team.id, VISIBILITY_PERSONAL, 5).unwrap().unwrap();
        assert_eq!(personal.workspace_visibility, VISIBILITY_PERSONAL);
        assert_eq!(set_visibility(&conn, "missing", VISIBILITY_TEAM, 6).unwrap(), None);
        assert!(normalize_visibility("team").is_ok());
        assert!(normalize_visibility("public").is_err());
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
                mode: Some(Mode::Prototype),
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
        assert_eq!(copy.mode, "prototype");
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

    #[test]
    fn metadata_intent_accepts_only_web_clone() {
        let mut metadata = ProjectMetadata::default();
        metadata.intent = Some(" Web-Clone ".to_string());
        let normalized = validate_metadata(metadata).unwrap();
        assert_eq!(normalized.intent.as_deref(), Some("web-clone"));

        let mut blank = ProjectMetadata::default();
        blank.intent = Some("   ".to_string());
        assert_eq!(validate_metadata(blank).unwrap().intent, None);

        let mut unknown = ProjectMetadata::default();
        unknown.intent = Some("unknown-intent".to_string());
        assert!(validate_metadata(unknown).is_err());
    }
}

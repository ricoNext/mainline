//! 工作空间（Workspace Team）地基：目录、上下文与激活状态。
//!
//! 契约字段与 OpenDesign `packages/contracts/src/api/collab.ts` 对齐：
//! - 目录项：workspaceId / workspaceName / workspaceType / workspaceMemberId / role /
//!   memberStatus / lifecycleState / memberCount / isDefault
//! - 上下文：workspaceId / workspaceType / workspaceMemberId / memberCount / role /
//!   memberStatus / lifecycleState / billingState / planId / providerMode / seatSummary /
//!   permissions / teamId / teamName / workspaceName / displayName / avatarUrl
//!
//! 服务端是权威：权限位由服务端折叠后下发；显式 workspace 作用域解析失败时 fail closed。
//! 本地额外维护一个 `local-personal` 本机空间：未登录时的项目、以及升级前的旧项目都归它，
//! 登录后与云端工作空间并列展示。目录 / 上下文按账号缓存到本地 SQLite，离线可读。

use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};

use reqwest::StatusCode;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, State};

use crate::auth::{self, ApiUser};
use crate::storage::Database;

/// 本机个人空间 ID（旧项目迁移的默认归属）
pub const LOCAL_WORKSPACE_ID: &str = "local-personal";
/// 未登录时的账号缓存键
const LOCAL_ACCOUNT_KEY: &str = "local";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDirectoryResponse {
    pub items: Vec<Value>,
    pub active_workspace_id: String,
    /// 本次目录来自本地缓存（网络不可用 / 服务异常）时为 true
    pub offline: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContextResponse {
    pub context: Value,
    /// 本次上下文来自本地缓存时为 true
    pub offline: bool,
}

enum RemoteError {
    Unauthorized,
    Forbidden,
    NotFound,
    Unavailable(String),
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn account_key(user: Option<&ApiUser>) -> String {
    user.map(|u| u.id.clone()).unwrap_or_else(|| LOCAL_ACCOUNT_KEY.to_string())
}

fn is_local_workspace(id: &str) -> bool {
    id == LOCAL_WORKSPACE_ID
}

/// 本机空间目录项（与云端 personal 工作空间同形）：
/// 始终可用，不参与云端权限校验；云端个人空间才是 isDefault=true。
fn local_item() -> Value {
    json!({
        "workspaceId": LOCAL_WORKSPACE_ID,
        "workspaceName": "本机空间",
        "workspaceType": "personal",
        "workspaceMemberId": "local-owner",
        "role": "owner",
        "memberStatus": "active",
        "lifecycleState": "active",
        "memberCount": 1,
        "isDefault": false
    })
}

/// 本机空间上下文：权限位全开（本地无服务端限制），字段与 OpenDesign 保持一致。
fn local_context(user: Option<&ApiUser>) -> Value {
    let mut context = json!({
        "workspaceId": LOCAL_WORKSPACE_ID,
        "workspaceType": "personal",
        "workspaceMemberId": "local-owner",
        "memberCount": 1,
        "role": "owner",
        "memberStatus": "active",
        "lifecycleState": "active",
        "billingState": "free",
        "planId": null,
        "providerMode": "personal_byok",
        "seatSummary": {
            "seatLimit": 0,
            "usedSeats": 1,
            "availableSeats": 0,
            "isSeatFull": false
        },
        "permissions": {
            "canManageMembers": true,
            "canManageBilling": true,
            "canInviteMembers": true,
            "canManageAutoRecharge": true,
            "canShareProjects": true,
            "canWriteSyncedFiles": true,
            "canViewWorkspaceSettings": true,
            "canManageSharedResources": true
        },
        "workspaceName": "本机空间",
        "avatarUrl": null
    });
    if let Some(user) = user {
        if !user.name.trim().is_empty() {
            context["displayName"] = json!(user.name);
        }
    }
    context
}

fn workspace_id_of(item: &Value) -> Option<&str> {
    item.get("workspaceId").and_then(Value::as_str).filter(|id| !id.trim().is_empty())
}

/// 目录项是否为仍然有效的成员关系（对齐 OpenDesign 的 live-membership 判定）
fn is_live_item(item: &Value) -> bool {
    let active = item.get("memberStatus").and_then(Value::as_str) == Some("active");
    let not_deleted = item
        .get("lifecycleState")
        .and_then(Value::as_str)
        .map(|state| state != "deleted")
        .unwrap_or(true);
    active && not_deleted
}

/// 把尚未归属云端空间的旧项目（本机空间）收养进当前用户的个人空间。
/// 对齐 OpenDesign `bindUnboundProjectsToPersonalWorkspace`：只在成功拿到
/// 目录权威且确认个人空间（personal + owner）后执行，避免把旧草稿暴露给团队空间。
fn adopt_local_projects(conn: &Connection, personal_workspace_id: &str) -> rusqlite::Result<usize> {
    if personal_workspace_id == LOCAL_WORKSPACE_ID {
        return Ok(0);
    }
    conn.execute(
        "UPDATE projects SET workspace_id = ?1 WHERE workspace_id = ?2",
        params![personal_workspace_id, LOCAL_WORKSPACE_ID],
    )
}

/// 选择激活工作空间：保存过的仍存在则沿用；否则登录态优先云端个人空间（isDefault），
/// 再退到首个云端空间；未登录或没有云端空间时回到本机空间。
fn pick_active(items: &[Value], saved: Option<&str>, signed_in: bool) -> String {
    if !signed_in {
        return LOCAL_WORKSPACE_ID.to_string();
    }
    if let Some(saved) = saved {
        if items.iter().any(|item| workspace_id_of(item) == Some(saved)) {
            return saved.to_string();
        }
    }
    if let Some(id) = items
        .iter()
        .filter(|item| workspace_id_of(item) != Some(LOCAL_WORKSPACE_ID))
        .find(|item| item.get("isDefault").and_then(Value::as_bool) == Some(true))
        .and_then(workspace_id_of)
    {
        return id.to_string();
    }
    if let Some(id) = items
        .iter()
        .filter(|item| workspace_id_of(item) != Some(LOCAL_WORKSPACE_ID))
        .find_map(workspace_id_of)
    {
        return id.to_string();
    }
    LOCAL_WORKSPACE_ID.to_string()
}

fn parse_directory_items(body: &str) -> Result<Vec<Value>, String> {
    let value: Value =
        serde_json::from_str(body).map_err(|error| format!("解析工作空间目录失败：{error}"))?;
    let items = value
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| "工作空间目录响应缺少 items".to_string())?;
    Ok(items
        .iter()
        .filter(|item| workspace_id_of(item).is_some())
        .filter(|item| workspace_id_of(item) != Some(LOCAL_WORKSPACE_ID))
        .cloned()
        .collect())
}

fn parse_context(body: &str) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(body).map_err(|error| format!("解析工作空间上下文失败：{error}"))?;
    let context = value
        .get("context")
        .filter(|value| value.is_object())
        .ok_or_else(|| "工作空间上下文响应缺少 context".to_string())?;
    let context = context.clone();
    if workspace_id_of(&context).is_none() {
        return Err("工作空间上下文缺少 workspaceId".to_string());
    }
    Ok(context)
}

async fn fetch_remote_directory(token: &str) -> Result<Vec<Value>, RemoteError> {
    let base = auth::api_base_url();
    let client =
        auth::api_client(REQUEST_TIMEOUT).map_err(RemoteError::Unavailable)?;
    let response = client
        .get(format!("{base}/v1/workspaces"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| RemoteError::Unavailable(format!("无法连接工作空间服务：{error}")))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| RemoteError::Unavailable(format!("读取工作空间目录失败：{error}")))?;
    if status.is_success() {
        return parse_directory_items(&text).map_err(RemoteError::Unavailable);
    }
    match status {
        StatusCode::UNAUTHORIZED => return Err(RemoteError::Unauthorized),
        StatusCode::FORBIDDEN => return Err(RemoteError::Forbidden),
        StatusCode::NOT_FOUND => return Err(RemoteError::NotFound),
        _ => {}
    }
    if status.is_server_error() {
        return Err(RemoteError::Unavailable(format!(
            "工作空间服务暂时不可用（HTTP {}），请稍后重试",
            status.as_u16()
        )));
    }
    Err(RemoteError::Unavailable(format!(
        "工作空间服务返回异常状态（HTTP {}）",
        status.as_u16()
    )))
}

async fn fetch_remote_context(token: &str, workspace_id: &str) -> Result<Value, RemoteError> {
    let base = auth::api_base_url();
    let client =
        auth::api_client(REQUEST_TIMEOUT).map_err(RemoteError::Unavailable)?;
    let response = client
        .get(format!("{base}/v1/workspaces/{workspace_id}/context"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| RemoteError::Unavailable(format!("无法连接工作空间服务：{error}")))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| RemoteError::Unavailable(format!("读取工作空间上下文失败：{error}")))?;
    if status.is_success() {
        return parse_context(&text).map_err(RemoteError::Unavailable);
    }
    match status {
        StatusCode::UNAUTHORIZED => Err(RemoteError::Unauthorized),
        StatusCode::FORBIDDEN => Err(RemoteError::Forbidden),
        StatusCode::NOT_FOUND => Err(RemoteError::NotFound),
        other if other.is_server_error() => Err(RemoteError::Unavailable(format!(
            "工作空间服务暂时不可用（HTTP {}），请稍后重试",
            other.as_u16()
        ))),
        other => Err(RemoteError::Unavailable(format!(
            "工作空间服务返回异常状态（HTTP {}）",
            other.as_u16()
        ))),
    }
}

// ───────────────────────── 本地缓存（SQLite） ─────────────────────────

fn read_directory_cache(conn: &Connection, account: &str) -> rusqlite::Result<Option<Vec<Value>>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT directory_json FROM workspace_directory_cache WHERE account_key = ?1",
            params![account],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw.and_then(|json| serde_json::from_str::<Vec<Value>>(&json).ok()))
}

fn write_directory_cache(
    conn: &Connection,
    account: &str,
    items: &[Value],
) -> rusqlite::Result<()> {
    let json = serde_json::to_string(items).unwrap_or_else(|_| "[]".to_string());
    conn.execute(
        "INSERT INTO workspace_directory_cache (account_key, directory_json, synced_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(account_key) DO UPDATE SET
           directory_json = excluded.directory_json,
           synced_at = excluded.synced_at",
        params![account, json, now_ms()],
    )?;
    Ok(())
}

fn read_context_cache(
    conn: &Connection,
    account: &str,
    workspace_id: &str,
) -> rusqlite::Result<Option<Value>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT context_json FROM workspace_context_cache
              WHERE account_key = ?1 AND workspace_id = ?2",
            params![account, workspace_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw.and_then(|json| serde_json::from_str::<Value>(&json).ok()))
}

fn write_context_cache(
    conn: &Connection,
    account: &str,
    workspace_id: &str,
    context: &Value,
) -> rusqlite::Result<()> {
    let json = serde_json::to_string(context).unwrap_or_else(|_| "{}".to_string());
    conn.execute(
        "INSERT INTO workspace_context_cache (account_key, workspace_id, context_json, synced_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(account_key, workspace_id) DO UPDATE SET
           context_json = excluded.context_json,
           synced_at = excluded.synced_at",
        params![account, workspace_id, json, now_ms()],
    )?;
    Ok(())
}

fn clear_context_cache(conn: &Connection, account: &str, workspace_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM workspace_context_cache WHERE account_key = ?1 AND workspace_id = ?2",
        params![account, workspace_id],
    )?;
    Ok(())
}

fn read_active_state(conn: &Connection, account: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT workspace_id FROM workspace_active_state WHERE account_key = ?1",
        params![account],
        |row| row.get(0),
    )
    .optional()
}

fn write_active_state(conn: &Connection, account: &str, workspace_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO workspace_active_state (account_key, workspace_id, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(account_key) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           updated_at = excluded.updated_at",
        params![account, workspace_id, now_ms()],
    )?;
    Ok(())
}

// ───────────────────────── 作用域校验 ─────────────────────────

/// 校验显式 workspace 作用域是否可用：本机空间始终可解析；云端空间要求已登录，
/// 且必须在当前账号已同步的目录缓存里。解析失败直接返回错误（fail closed）。
pub fn validate_workspace_scope(
    app: &AppHandle,
    conn: &Connection,
    workspace_id: &str,
) -> Result<(), String> {
    let id = workspace_id.trim();
    if id.is_empty() {
        return Err("缺少工作空间 ID".to_string());
    }
    if is_local_workspace(id) {
        return Ok(());
    }
    let user = auth::read_session_user(app)?
        .ok_or_else(|| "请先登录后再使用该工作空间".to_string())?;
    let cached = read_directory_cache(conn, &user.id)
        .map_err(|error| format!("读取工作空间目录缓存失败：{error}"))?
        .ok_or_else(|| "工作空间目录尚未同步".to_string())?;
    if cached
        .iter()
        .any(|item| workspace_id_of(item) == Some(id) && is_live_item(item))
    {
        Ok(())
    } else {
        Err("工作空间不存在或无权访问".to_string())
    }
}

// ───────────────────────── Tauri 命令 ─────────────────────────

#[tauri::command]
pub async fn workspace_directory(
    app: AppHandle,
    db: State<'_, Database>,
) -> Result<WorkspaceDirectoryResponse, String> {
    let user = auth::read_session_user(&app)?;
    let account = account_key(user.as_ref());

    // 先同步读取缓存与激活状态，不跨 await 持有数据库锁
    let (cached, saved) = {
        let conn = db.connection();
        (
            read_directory_cache(&conn, &account)
                .map_err(|error| format!("读取工作空间目录缓存失败：{error}"))?,
            read_active_state(&conn, &account)
                .map_err(|error| format!("读取工作空间状态失败：{error}"))?,
        )
    };

    let token = if user.is_some() {
        auth::read_access_token(&app)?
    } else {
        None
    };

    if let (Some(_), Some(token)) = (user.as_ref(), token) {
        return match fetch_remote_directory(&token).await {
            Ok(raw_remote) => {
                let remote: Vec<Value> =
                    raw_remote.into_iter().filter(is_live_item).collect();
                // 登录后只展示云端空间（对齐 OpenDesign：退出登录后隐藏云端项目）
                let items = remote.clone();
                let active = pick_active(&items, saved.as_deref(), true);
                let personal = remote
                    .iter()
                    .find(|item| {
                        item.get("workspaceType").and_then(Value::as_str) == Some("personal")
                            && item.get("role").and_then(Value::as_str) == Some("owner")
                    })
                    .and_then(workspace_id_of)
                    .map(str::to_string);
                let conn = db.connection();
                write_directory_cache(&conn, &account, &remote)
                    .map_err(|error| format!("保存工作空间目录缓存失败：{error}"))?;
                if let Some(personal_id) = personal {
                    adopt_local_projects(&conn, &personal_id)
                        .map_err(|error| format!("迁移本机项目到个人空间失败：{error}"))?;
                }
                if saved.as_deref() != Some(active.as_str()) {
                    write_active_state(&conn, &account, &active)
                        .map_err(|error| format!("保存工作空间状态失败：{error}"))?;
                }
                Ok(WorkspaceDirectoryResponse {
                    items,
                    active_workspace_id: active,
                    offline: false,
                    error: None,
                })
            }
            Err(RemoteError::Unauthorized) => {
                // 云端会话失效：不暴露云端目录，仅保留本机空间；由登录态刷新触发重新登录
                Ok(WorkspaceDirectoryResponse {
                    items: vec![local_item()],
                    active_workspace_id: LOCAL_WORKSPACE_ID.to_string(),
                    offline: false,
                    error: Some("登录状态已失效，请重新登录".to_string()),
                })
            }
            Err(RemoteError::Forbidden | RemoteError::NotFound) => Ok(WorkspaceDirectoryResponse {
                items: vec![local_item()],
                active_workspace_id: LOCAL_WORKSPACE_ID.to_string(),
                offline: false,
                error: Some("工作空间目录不可用".to_string()),
            }),
            Err(RemoteError::Unavailable(message)) => {
                if let Some(cached) = cached {
                    let items: Vec<Value> =
                        cached.into_iter().filter(is_live_item).collect();
                    let active = pick_active(&items, saved.as_deref(), true);
                    let conn = db.connection();
                    if saved.as_deref() != Some(active.as_str()) {
                        let _ = write_active_state(&conn, &account, &active);
                    }
                    Ok(WorkspaceDirectoryResponse {
                        items,
                        active_workspace_id: active,
                        offline: true,
                        error: Some(message),
                    })
                } else {
                    Ok(WorkspaceDirectoryResponse {
                        items: vec![local_item()],
                        active_workspace_id: LOCAL_WORKSPACE_ID.to_string(),
                        offline: true,
                        error: Some(message),
                    })
                }
            }
        };
    }

    // 未登录（或没有 token）：仅本机空间
    Ok(WorkspaceDirectoryResponse {
        items: vec![local_item()],
        active_workspace_id: LOCAL_WORKSPACE_ID.to_string(),
        offline: false,
        error: None,
    })
}

#[tauri::command]
pub async fn workspace_context(
    app: AppHandle,
    db: State<'_, Database>,
    workspace_id: String,
) -> Result<WorkspaceContextResponse, String> {
    let user = auth::read_session_user(&app)?;
    let id = workspace_id.trim().to_string();
    if id.is_empty() {
        return Err("缺少工作空间 ID".to_string());
    }
    if is_local_workspace(&id) {
        return Ok(WorkspaceContextResponse {
            context: local_context(user.as_ref()),
            offline: false,
        });
    }
    let Some(user) = user else {
        return Err("请先登录后再访问该工作空间".to_string());
    };
    let Some(token) = auth::read_access_token(&app)? else {
        return Err("请先登录后再访问该工作空间".to_string());
    };
    match fetch_remote_context(&token, &id).await {
        Ok(context) => {
            let conn = db.connection();
            write_context_cache(&conn, &user.id, &id, &context)
                .map_err(|error| format!("保存工作空间上下文缓存失败：{error}"))?;
            Ok(WorkspaceContextResponse { context, offline: false })
        }
        Err(RemoteError::Unauthorized) => Err("登录状态已失效，请重新登录".to_string()),
        Err(RemoteError::Forbidden) => {
            // 明确无权限：清除该空间的缓存并失败关闭
            let conn = db.connection();
            let _ = clear_context_cache(&conn, &user.id, &id);
            Err("无权访问该工作空间".to_string())
        }
        Err(RemoteError::NotFound) => {
            let conn = db.connection();
            let _ = clear_context_cache(&conn, &user.id, &id);
            Err("工作空间不存在".to_string())
        }
        Err(RemoteError::Unavailable(message)) => {
            let cached = {
                let conn = db.connection();
                read_context_cache(&conn, &user.id, &id)
                    .map_err(|error| format!("读取工作空间上下文缓存失败：{error}"))?
            };
            match cached {
                Some(context) => Ok(WorkspaceContextResponse { context, offline: true }),
                None => Err(message),
            }
        }
    }
}

#[tauri::command]
pub fn workspace_set_active(
    app: AppHandle,
    db: State<'_, Database>,
    workspace_id: String,
) -> Result<String, String> {
    let user = auth::read_session_user(&app)?;
    let account = account_key(user.as_ref());
    let id = workspace_id.trim().to_string();
    if id.is_empty() {
        return Err("缺少工作空间 ID".to_string());
    }
    if is_local_workspace(&id) {
        let conn = db.connection();
        write_active_state(&conn, &account, &id)
            .map_err(|error| format!("保存工作空间状态失败：{error}"))?;
        return Ok(id);
    }
    if user.is_none() {
        return Err("请先登录后再使用该工作空间".to_string());
    }
    let conn = db.connection();
    let cached = read_directory_cache(&conn, &account)
        .map_err(|error| format!("读取工作空间目录缓存失败：{error}"))?
        .ok_or_else(|| "工作空间目录尚未同步".to_string())?;
    if !cached
        .iter()
        .any(|item| workspace_id_of(item) == Some(id.as_str()) && is_live_item(item))
    {
        return Err("工作空间不存在或无权访问".to_string());
    }
    write_active_state(&conn, &account, &id)
        .map_err(|error| format!("保存工作空间状态失败：{error}"))?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_active_prefers_saved_then_remote_default_then_local() {
        let remote = vec![
            json!({"workspaceId": "ws_personal", "workspaceType": "personal", "isDefault": true}),
            json!({"workspaceId": "ws_team", "workspaceType": "team"}),
            local_item(),
        ];
        assert_eq!(pick_active(&remote, Some("ws_team"), true), "ws_team");
        assert_eq!(pick_active(&remote, Some("missing"), true), "ws_personal");
        assert_eq!(
            pick_active(&[local_item()], Some("ws_team"), true),
            LOCAL_WORKSPACE_ID
        );
        assert_eq!(
            pick_active(&remote, Some("ws_team"), false),
            LOCAL_WORKSPACE_ID
        );
    }

    #[test]
    fn local_context_exposes_aligned_fields_and_all_permissions() {
        let context = local_context(None);
        assert_eq!(context["workspaceId"], LOCAL_WORKSPACE_ID);
        assert_eq!(context["workspaceType"], "personal");
        assert_eq!(context["role"], "owner");
        assert_eq!(context["memberStatus"], "active");
        assert_eq!(context["lifecycleState"], "active");
        assert_eq!(context["billingState"], "free");
        assert_eq!(context["providerMode"], "personal_byok");
        assert_eq!(context["seatSummary"]["seatLimit"], 0);
        assert_eq!(context["permissions"]["canInviteMembers"], true);
        assert_eq!(context["permissions"]["canManageBilling"], true);
    }

    #[test]
    fn adopt_local_projects_moves_only_local_workspace_projects() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        conn.execute(
            "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
             VALUES ('local_p', '旧项目', 'landing', 'draft', 'desktop', 1, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO projects (id, name, kind, status, device, workspace_id, created_at, updated_at)
             VALUES ('team_p', '团队项目', 'landing', 'draft', 'desktop', 'ws_team', 1, 1)",
            [],
        )
        .unwrap();

        let changed = adopt_local_projects(&conn, "ws_personal").unwrap();
        assert_eq!(changed, 1);
        let workspace_of = |id: &str| -> String {
            conn.query_row("SELECT workspace_id FROM projects WHERE id = ?1", params![id], |row| {
                row.get(0)
            })
            .unwrap()
        };
        assert_eq!(workspace_of("local_p"), "ws_personal");
        assert_eq!(workspace_of("team_p"), "ws_team");
        // 幂等：再次收养不会改动已归属的项目
        assert_eq!(adopt_local_projects(&conn, "ws_personal").unwrap(), 0);
    }

    #[test]
    fn directory_and_context_caches_are_isolated_per_account() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        write_directory_cache(&conn, "usr_a", &[json!({"workspaceId": "ws_a", "memberStatus": "active", "lifecycleState": "active"})]).unwrap();
        write_directory_cache(&conn, "usr_b", &[json!({"workspaceId": "ws_b", "memberStatus": "active", "lifecycleState": "active"})]).unwrap();
        assert_eq!(read_directory_cache(&conn, "usr_a").unwrap().unwrap()[0]["workspaceId"], "ws_a");
        assert_eq!(read_directory_cache(&conn, "usr_b").unwrap().unwrap()[0]["workspaceId"], "ws_b");

        write_context_cache(&conn, "usr_a", "ws_a", &json!({"workspaceId": "ws_a"})).unwrap();
        assert!(read_context_cache(&conn, "usr_a", "ws_a").unwrap().is_some());
        assert!(read_context_cache(&conn, "usr_b", "ws_a").unwrap().is_none());

        // 被移除 / 已删除的成员关系不再视为 live
        assert!(is_live_item(&json!({"memberStatus": "active", "lifecycleState": "active"})));
        assert!(!is_live_item(&json!({"memberStatus": "removed", "lifecycleState": "active"})));
        assert!(!is_live_item(&json!({"memberStatus": "active", "lifecycleState": "deleted"})));
    }

    #[test]
    fn parse_directory_filters_malformed_and_local_collisions() {
        let parsed = parse_directory_items(
            r#"{"items":[{"workspaceId":"ws_1","workspaceType":"team"},{"workspaceId":""},{"workspaceId":"local-personal"}]}"#,
        )
        .unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0]["workspaceId"], "ws_1");
        assert!(parse_directory_items(r#"{"nope":[]}"#).is_err());
    }
}

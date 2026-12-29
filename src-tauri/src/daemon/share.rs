//! 公开分享链接：本地持久化记录、Tauri 命令与 mainline-server 的 HTTP 交互。
//!
//! 服务端是公开分享状态的权威来源；本地 `public_shares` 表缓存 slug、URL、版本
//! 与最近一次成功发布的内容指纹，用于离线展示与本地 freshness 比较（不发请求）。

use std::path::PathBuf;
use std::time::Duration;

use base64::Engine;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::AppHandle;

use crate::auth;
use crate::storage::Database;
use super::prototype;
use super::sessions;
use super::share_plan::{self, SharePlanError};

const PUBLISH_TIMEOUT: Duration = Duration::from_secs(120);
const STATE_TIMEOUT: Duration = Duration::from_secs(15);

/// 串行化发布 / 停止 / 恢复，避免并发操作同一链接。
#[derive(Default)]
pub struct ShareState {
    mutation: tokio::sync::Mutex<()>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareCommandError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    pub retryable: bool,
}

impl ShareCommandError {
    fn new(code: &str, message: &str, retryable: bool) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
            data: None,
            retryable,
        }
    }

    fn with_data(mut self, data: Value) -> Self {
        self.data = Some(data);
        self
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareStateView {
    /// none | active | stopped
    pub status: String,
    pub slug: Option<String>,
    pub url: Option<String>,
    pub version: i64,
    pub published_at: Option<i64>,
    pub entry_path: Option<String>,
    /// current | outdated | unknown（纯本地比较）
    pub freshness: String,
    /// 服务端不可达时沿用的本地记录
    pub stale: bool,
}

#[derive(Debug, Clone)]
struct LocalShare {
    user_id: String,
    slug: String,
    url: Option<String>,
    entry_path: String,
    status: String,
    fingerprint: String,
    version: i64,
    published_at: i64,
    revision: String,
}

#[derive(Debug, Deserialize)]
struct ApiErrorBody {
    code: Option<String>,
    message: Option<String>,
    data: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct ApiErrorEnvelope {
    error: Option<ApiErrorBody>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareStateResponse {
    status: String,
    slug: Option<String>,
    url: Option<String>,
    version: Option<i64>,
    published_at: Option<i64>,
    entry_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareMutationResponse {
    status: String,
    slug: String,
    url: String,
    version: Option<i64>,
    published_at: Option<i64>,
    entry_path: Option<String>,
}

// ---------------------------------------------------------------------------
// 本地记录
// ---------------------------------------------------------------------------

fn load_local(conn: &Connection, project_id: &str, file_path: &str) -> Result<Option<LocalShare>, String> {
    conn.query_row(
        "SELECT user_id, slug, url, entry_path, status, fingerprint, version, published_at, revision
         FROM public_shares WHERE project_id = ?1 AND file_path = ?2",
        rusqlite::params![project_id, file_path],
        |row| {
            Ok(LocalShare {
                user_id: row.get(0)?,
                slug: row.get(1)?,
                url: row.get(2)?,
                entry_path: row.get(3)?,
                status: row.get(4)?,
                fingerprint: row.get(5)?,
                version: row.get(6)?,
                published_at: row.get(7)?,
                revision: row.get(8)?,
            })
        },
    )
    .optional()
    .map_err(|error| format!("读取本地分享记录失败：{error}"))
}

fn save_local(
    conn: &Connection,
    project_id: &str,
    file_path: &str,
    record: &LocalShare,
) -> Result<(), String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0);
    conn.execute(
        "INSERT INTO public_shares
           (project_id, file_path, user_id, slug, url, entry_path, status, revision, fingerprint, version, published_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(project_id, file_path) DO UPDATE SET
           user_id = excluded.user_id,
           slug = excluded.slug,
           url = excluded.url,
           entry_path = excluded.entry_path,
           status = excluded.status,
           revision = excluded.revision,
           fingerprint = excluded.fingerprint,
           version = excluded.version,
           published_at = excluded.published_at,
           updated_at = excluded.updated_at",
        rusqlite::params![
            project_id,
            file_path,
            record.user_id,
            record.slug,
            record.url,
            record.entry_path,
            record.status,
            record.revision,
            record.fingerprint,
            record.version,
            record.published_at,
            now,
        ],
    )
    .map_err(|error| format!("保存本地分享记录失败：{error}"))?;
    Ok(())
}

fn delete_local(conn: &Connection, project_id: &str, file_path: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM public_shares WHERE project_id = ?1 AND file_path = ?2",
        rusqlite::params![project_id, file_path],
    )
    .map_err(|error| format!("清理本地分享记录失败：{error}"))?;
    Ok(())
}

fn revision_for(slug: &str, version: i64, published_at: i64) -> String {
    format!("{slug}:{version}:{published_at}")
}

// ---------------------------------------------------------------------------
// 本地 freshness
// ---------------------------------------------------------------------------

fn compute_plan_fingerprint(workspace: &PathBuf, file_path: &str) -> Option<String> {
    share_plan::build_share_plan(workspace, file_path)
        .ok()
        .map(|plan| plan.fingerprint)
}

fn freshness_for(local: Option<&LocalShare>, plan_fingerprint: Option<&str>) -> String {
    let Some(local) = local else {
        return "unknown".to_string();
    };
    if local.fingerprint.is_empty() {
        return "unknown".to_string();
    }
    match plan_fingerprint {
        Some(current) if current == local.fingerprint => "current".to_string(),
        Some(_) => "outdated".to_string(),
        None => "unknown".to_string(),
    }
}

fn state_view_from_local(local: &LocalShare, freshness: String, stale: bool) -> ShareStateView {
    ShareStateView {
        status: local.status.clone(),
        slug: Some(local.slug.clone()),
        url: local.url.clone(),
        version: local.version,
        published_at: Some(local.published_at),
        entry_path: Some(local.entry_path.clone()),
        freshness,
        stale,
    }
}

fn none_view() -> ShareStateView {
    ShareStateView {
        status: "none".to_string(),
        slug: None,
        url: None,
        version: 0,
        published_at: None,
        entry_path: None,
        freshness: "unknown".to_string(),
        stale: false,
    }
}

// ---------------------------------------------------------------------------
// 错误映射
// ---------------------------------------------------------------------------

fn parse_api_error(text: &str) -> (Option<String>, Option<String>, Option<Value>) {
    match serde_json::from_str::<ApiErrorEnvelope>(text) {
        Ok(envelope) => match envelope.error {
            Some(error) => (error.code, error.message, error.data),
            None => (None, None, None),
        },
        Err(_) => (None, None, None),
    }
}

fn map_publish_http_error(status: u16, text: &str) -> ShareCommandError {
    let (code, _message, data) = parse_api_error(text);
    match status {
        401 => ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false),
        403 => ShareCommandError::new("PUBLISH_FILE_ACCESS_DENIED", "没有执行此分享操作的权限。", false),
        413 => {
            let mut error = ShareCommandError::new(
                "PUBLISH_FILE_TOO_LARGE",
                "内容超过服务端分享容量上限，请减少文件大小后重试。",
                false,
            );
            if let Some(data) = data {
                error = error.with_data(data);
            }
            error
        }
        409 => {
            let code = code.unwrap_or_default();
            if code == "SHARE_STOPPED_RESUME_REQUIRED" {
                ShareCommandError::new(
                    "SHARE_STOPPED_RESUME_REQUIRED",
                    "该链接已停止分享，请先重新开启链接。",
                    false,
                )
            } else {
                ShareCommandError::new(
                    "PUBLISH_FILE_CONFLICT",
                    "分享版本或上传状态已变化，请刷新分享面板后重试。",
                    true,
                )
            }
        }
        500..=599 => ShareCommandError::new(
            "PUBLISH_FILE_SERVICE_REJECTED",
            "分享服务拒绝了请求，请检查账号及分享状态。",
            true,
        ),
        _ => ShareCommandError::new(
            "PUBLISH_FILE_SERVICE_REJECTED",
            "分享服务拒绝了请求，请检查账号及分享状态。",
            true,
        ),
    }
}

fn map_stop_http_error(status: u16, text: &str) -> ShareCommandError {
    let (code, _message, _data) = parse_api_error(text);
    match status {
        401 => ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false),
        403 => ShareCommandError::new("PUBLISH_FILE_ACCESS_DENIED", "没有执行此分享操作的权限。", false),
        404 => {
            if code.as_deref() == Some("PUBLIC_SHARE_NOT_FOUND") {
                ShareCommandError::new("PUBLIC_SHARE_NOT_FOUND", "没有找到要停止的分享链接。", false)
            } else {
                ShareCommandError::new("UNPUBLISH_FILE_FAILED", "停止分享失败，请稍后重试。", true)
            }
        }
        _ => ShareCommandError::new("UNPUBLISH_FILE_FAILED", "停止分享失败，请稍后重试。", true),
    }
}

fn map_state_http_error(status: u16) -> ShareCommandError {
    match status {
        401 => ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false),
        403 => ShareCommandError::new("PUBLISH_FILE_ACCESS_DENIED", "没有执行此分享操作的权限。", false),
        _ => ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true),
    }
}

fn map_request_error(error: &reqwest::Error, action: &str) -> ShareCommandError {
    let connection_failed_code = if action == "stop" {
        "UNPUBLISH_FILE_FAILED"
    } else {
        "PUBLISH_FILE_CONNECTION_FAILED"
    };
    let unconfirmed_code = if action == "stop" {
        "UNPUBLISH_FILE_UNCONFIRMED"
    } else {
        "PUBLISH_FILE_UNCONFIRMED"
    };
    if error.is_connect() && !error.is_timeout() {
        ShareCommandError::new(
            connection_failed_code,
            "连接失败或超时。请检查网络及分享状态后再重试。",
            true,
        )
    } else {
        ShareCommandError::new(
            unconfirmed_code,
            "无法确认分享结果，请先检查分享状态，避免重复发布。",
            false,
        )
    }
}

fn map_plan_error(error: SharePlanError) -> ShareCommandError {
    match error {
        SharePlanError::InvalidEntry(path) => ShareCommandError::new(
            "PUBLISH_FILE_FAILED",
            "分享入口必须是有效的 HTML 文件。",
            false,
        )
        .with_data(json!({ "path": path })),
        SharePlanError::EntryMissing(path) => ShareCommandError::new(
            "PUBLISH_FILE_FAILED",
            "分享入口文件不存在，请确认文件是否被移动或删除。",
            false,
        )
        .with_data(json!({ "path": path })),
        SharePlanError::EntryIndexConflict(conflict) => {
            let data = serde_json::to_value(&conflict).unwrap_or(Value::Null);
            ShareCommandError::new(
                "PUBLISH_FILE_ENTRY_INDEX_CONFLICT",
                "入口页面引用了项目根目录的 index.html，与分享页面发布位置冲突。",
                false,
            )
            .with_data(data)
        }
        SharePlanError::TooLarge {
            total_bytes,
            limit_bytes,
        } => ShareCommandError::new(
            "PUBLISH_FILE_TOO_LARGE",
            "内容超过服务端分享容量上限，请减少文件大小后重试。",
            false,
        )
        .with_data(json!({ "totalBytes": total_bytes, "limitBytes": limit_bytes })),
        SharePlanError::Io(message) => {
            ShareCommandError::new("PUBLISH_FILE_LOCAL_SESSION_FAILED", "本地分享准备失败，请检查客户端配置。", true)
                .with_data(json!({ "detail": message }))
        }
    }
}

fn prepare_identity(project_id: &str, file_path: &str) -> Result<(String, String), ShareCommandError> {
    let project_id = sessions::validate_id(project_id.trim()).map_err(|_| {
        ShareCommandError::new("PUBLISH_FILE_FAILED", "项目标识无效。", false)
    })?;
    let file_path = prototype::normalize_relative_path(file_path).map_err(|_| {
        ShareCommandError::new("PUBLISH_FILE_FAILED", "文件路径无效。", false)
    })?;
    Ok((project_id.to_string(), file_path))
}

// ---------------------------------------------------------------------------
// 服务端调用
// ---------------------------------------------------------------------------

fn auth_header(token: &str) -> String {
    format!("Bearer {token}")
}

async fn fetch_remote_state(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    project_id: &str,
    file_path: &str,
) -> Result<ShareStateResponse, ShareCommandError> {
    let url = format!(
        "{base}/v1/public-shares/file?projectId={}&filePath={}",
        encode_query(project_id),
        encode_query(file_path)
    );
    let response = client
        .get(url)
        .header(reqwest::header::AUTHORIZATION, auth_header(token))
        .send()
        .await
        .map_err(|_| ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true))?;
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(map_state_http_error(status));
    }
    serde_json::from_str::<ShareStateResponse>(&text).map_err(|_| {
        ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true)
    })
}

fn encode_query(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

async fn post_resume(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    project_id: &str,
    file_path: &str,
) -> Result<ShareMutationResponse, ShareCommandError> {
    let response = client
        .post(format!("{base}/v1/public-shares/file/resume"))
        .header(reqwest::header::AUTHORIZATION, auth_header(token))
        .json(&json!({ "projectId": project_id.to_string(), "filePath": file_path.to_string() }))
        .send()
        .await
        .map_err(|error| map_request_error(&error, "publish"))?;
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(map_publish_http_error(status, &text));
    }
    serde_json::from_str::<ShareMutationResponse>(&text).map_err(|_| {
        ShareCommandError::new(
            "PUBLISH_FILE_UNCONFIRMED",
            "无法确认分享结果，请先检查分享状态，避免重复发布。",
            false,
        )
    })
}

async fn post_stop(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    project_id: &str,
    file_path: &str,
    slug: &str,
) -> Result<(), ShareCommandError> {
    let response = client
        .post(format!("{base}/v1/public-shares/file/stop"))
        .header(reqwest::header::AUTHORIZATION, auth_header(token))
        .json(&json!({ "projectId": project_id.to_string(), "filePath": file_path.to_string(), "slug": slug.to_string() }))
        .send()
        .await
        .map_err(|error| map_request_error(&error, "stop"))?;
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(map_stop_http_error(status, &text));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

/// 读取公开分享状态：已登录时以服务端为准并同步本地缓存；未登录或服务不可达时
/// 回退到本地记录。同时计算本地内容 freshness（不额外访问网络）。
#[tauri::command]
pub async fn public_share_state(
    app: AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    file_path: String,
) -> Result<ShareStateView, ShareCommandError> {
    let (project_id, file_path) = prepare_identity(&project_id, &file_path)?;
    let workspace = {
        let conn = db.connection();
        super::project_workspace_path_for(&app, &conn, &project_id)
            .map_err(|_| ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true))?
    };
    let plan_fingerprint = {
        let ws = workspace.clone();
        let fp = file_path.clone();
        tokio::task::spawn_blocking(move || compute_plan_fingerprint(&ws, &fp))
            .await
            .ok()
            .flatten()
    };
    let local = {
        let conn = db.connection();
        load_local(&conn, &project_id, &file_path)
            .map_err(|_| ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true))?
    };
    let token = auth::read_access_token(&app)
        .map_err(|_| ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false))?;
    let Some(token) = token else {
        return Ok(match local {
            Some(record) => {
                let freshness = freshness_for(Some(&record), plan_fingerprint.as_deref());
                state_view_from_local(&record, freshness, false)
            }
            None => none_view(),
        });
    };
    let base = auth::api_base_url();
    let client = auth::api_client(STATE_TIMEOUT)
        .map_err(|_| ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true))?;
    let remote = match fetch_remote_state(&client, &base, &token, &project_id, &file_path).await {
        Ok(remote) => remote,
        Err(error) => {
            if let Some(record) = local {
                let freshness = freshness_for(Some(&record), plan_fingerprint.as_deref());
                return Ok(state_view_from_local(&record, freshness, true));
            }
            return Err(error);
        }
    };
    if remote.status == "none" {
        let conn = db.connection();
        let _ = delete_local(&conn, &project_id, &file_path);
        return Ok(none_view());
    }
    let user_id = auth::read_session_user(&app)
        .ok()
        .flatten()
        .map(|user| user.id)
        .unwrap_or_default();
    let slug = remote.slug.clone().unwrap_or_default();
    let version = remote.version.unwrap_or(0);
    let published_at = remote.published_at.unwrap_or(0);
    let revision = revision_for(&slug, version, published_at);
    let entry_path = remote
        .entry_path
        .clone()
        .unwrap_or_else(|| share_plan::PUBLISHED_ENTRY_PATH.to_string());
    // slug 或用户变化时旧指纹不再可信。
    let preserved_fingerprint = local
        .as_ref()
        .filter(|record| record.slug == slug && record.user_id == user_id)
        .map(|record| record.fingerprint.clone())
        .unwrap_or_default();
    let record = LocalShare {
        user_id,
        slug,
        url: remote.url.clone(),
        entry_path,
        status: remote.status.clone(),
        fingerprint: preserved_fingerprint,
        version,
        published_at,
        revision,
    };
    {
        let conn = db.connection();
        let _ = save_local(&conn, &project_id, &file_path, &record);
    }
    let freshness = freshness_for(Some(&record), plan_fingerprint.as_deref());
    Ok(state_view_from_local(&record, freshness, false))
}

/// 纯本地计算当前文件内容与上次成功发布内容是否一致，不访问网络。
#[tauri::command]
pub async fn public_share_freshness(
    app: AppHandle,
    db: tauri::State<'_, Database>,
    project_id: String,
    file_path: String,
) -> Result<Value, ShareCommandError> {
    let (project_id, file_path) = prepare_identity(&project_id, &file_path)?;
    let workspace = {
        let conn = db.connection();
        super::project_workspace_path_for(&app, &conn, &project_id)
            .map_err(|_| ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true))?
    };
    let local = {
        let conn = db.connection();
        load_local(&conn, &project_id, &file_path)
            .map_err(|_| ShareCommandError::new("SHARE_STATE_UNAVAILABLE", "无法完成分享检查，请重试。", true))?
    };
    let plan_fingerprint = {
        let ws = workspace.clone();
        let fp = file_path.clone();
        tokio::task::spawn_blocking(move || compute_plan_fingerprint(&ws, &fp))
            .await
            .ok()
            .flatten()
    };
    let freshness = freshness_for(local.as_ref(), plan_fingerprint.as_deref());
    Ok(json!({ "freshness": freshness }))
}

/// 发布或更新公开分享；`mode = "resume"` 时只恢复已停止的链接（不重传内容）。
#[tauri::command]
pub async fn public_share_publish(
    app: AppHandle,
    db: tauri::State<'_, Database>,
    state: tauri::State<'_, ShareState>,
    project_id: String,
    file_path: String,
    mode: Option<String>,
) -> Result<ShareStateView, ShareCommandError> {
    let (project_id, file_path) = prepare_identity(&project_id, &file_path)?;
    let workspace = {
        let conn = db.connection();
        super::project_workspace_path_for(&app, &conn, &project_id)
            .map_err(|_| ShareCommandError::new("PUBLISH_FILE_LOCAL_SESSION_FAILED", "本地分享准备失败，请检查客户端配置。", true))?
    };
    let token = auth::read_access_token(&app)
        .map_err(|_| ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false))?
        .ok_or_else(|| ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false))?;
    let user_id = auth::read_session_user(&app)
        .ok()
        .flatten()
        .map(|user| user.id)
        .unwrap_or_default();
    let base = auth::api_base_url();
    let client = auth::api_client(PUBLISH_TIMEOUT)
        .map_err(|_| ShareCommandError::new("PUBLISH_FILE_LOCAL_SESSION_FAILED", "本地分享准备失败，请检查客户端配置。", true))?;
    let _guard = state.mutation.lock().await;

    if mode.as_deref() == Some("resume") {
        let response = post_resume(&client, &base, &token, &project_id, &file_path).await?;
        let local = {
            let conn = db.connection();
            load_local(&conn, &project_id, &file_path).ok().flatten()
        };
        let slug = response.slug.clone();
        let version = response.version.unwrap_or(0);
        let published_at = response.published_at.unwrap_or(0);
        let entry_path = response
            .entry_path
            .unwrap_or_else(|| share_plan::PUBLISHED_ENTRY_PATH.to_string());
        let preserved_fingerprint = local
            .as_ref()
            .filter(|record| record.slug == slug && record.user_id == user_id)
            .map(|record| record.fingerprint.clone())
            .unwrap_or_default();
        let record = LocalShare {
            user_id,
            slug: slug.clone(),
            url: Some(response.url),
            entry_path,
            status: response.status,
            fingerprint: preserved_fingerprint,
            version,
            published_at,
            revision: revision_for(&slug, version, published_at),
        };
        {
            let conn = db.connection();
            save_local(&conn, &project_id, &file_path, &record)
                .map_err(|_| ShareCommandError::new("PUBLISH_FILE_LOCAL_SESSION_FAILED", "本地分享准备失败，请检查客户端配置。", true))?;
        }
        let freshness = freshness_for(Some(&record), Some(&record.fingerprint));
        return Ok(state_view_from_local(&record, freshness, false));
    }

    let plan = {
        let ws = workspace.clone();
        let fp = file_path.clone();
        tokio::task::spawn_blocking(move || share_plan::build_share_plan(&ws, &fp))
            .await
            .map_err(|_| ShareCommandError::new("PUBLISH_FILE_LOCAL_SESSION_FAILED", "本地分享准备失败，请检查客户端配置。", true))?
            .map_err(map_plan_error)?
    };
    let encoder = base64::engine::general_purpose::STANDARD;
    let files: Vec<Value> = plan
        .files
        .iter()
        .map(|file| {
            json!({
                "path": file.path,
                "contentBase64": encoder.encode(&file.bytes),
            })
        })
        .collect();
    let body = json!({
        "projectId": project_id.clone(),
        "filePath": file_path.clone(),
        "entryPath": share_plan::PUBLISHED_ENTRY_PATH,
        "name": file_path.clone(),
        "files": files,
    });
    let response = client
        .post(format!("{base}/v1/public-shares/file/publish"))
        .header(reqwest::header::AUTHORIZATION, auth_header(&token))
        .json(&body)
        .send()
        .await
        .map_err(|error| map_request_error(&error, "publish"))?;
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(map_publish_http_error(status, &text));
    }
    let parsed: ShareMutationResponse = serde_json::from_str(&text).map_err(|_| {
        ShareCommandError::new(
            "PUBLISH_FILE_UNCONFIRMED",
            "无法确认分享结果，请先检查分享状态，避免重复发布。",
            false,
        )
    })?;
    let version = parsed.version.unwrap_or(1);
    let published_at = parsed
        .published_at
        .unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_millis() as i64)
                .unwrap_or(0)
        });
    let entry_path = parsed
        .entry_path
        .unwrap_or_else(|| share_plan::PUBLISHED_ENTRY_PATH.to_string());
    let record = LocalShare {
        user_id,
        slug: parsed.slug.clone(),
        url: Some(parsed.url),
        entry_path,
        status: parsed.status,
        fingerprint: plan.fingerprint.clone(),
        version,
        published_at,
        revision: revision_for(&parsed.slug, version, published_at),
    };
    {
        let conn = db.connection();
        save_local(&conn, &project_id, &file_path, &record)
            .map_err(|_| ShareCommandError::new("PUBLISH_FILE_LOCAL_SESSION_FAILED", "本地分享准备失败，请检查客户端配置。", true))?;
    }
    Ok(state_view_from_local(&record, "current".to_string(), false))
}

/// 停止公开分享：保留服务端版本与本地指纹，之后可通过 `resume` 恢复。
#[tauri::command]
pub async fn public_share_stop(
    app: AppHandle,
    db: tauri::State<'_, Database>,
    state: tauri::State<'_, ShareState>,
    project_id: String,
    file_path: String,
    slug: String,
) -> Result<ShareStateView, ShareCommandError> {
    let (project_id, file_path) = prepare_identity(&project_id, &file_path)?;
    let workspace = {
        let conn = db.connection();
        super::project_workspace_path_for(&app, &conn, &project_id)
            .map_err(|_| ShareCommandError::new("UNPUBLISH_FILE_FAILED", "停止分享失败，请稍后重试。", true))?
    };
    let token = auth::read_access_token(&app)
        .map_err(|_| ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false))?
        .ok_or_else(|| ShareCommandError::new("PUBLISH_FILE_SIGN_IN_REQUIRED", "无法验证登录状态，请重新登录。", false))?;
    let base = auth::api_base_url();
    let client = auth::api_client(PUBLISH_TIMEOUT)
        .map_err(|_| ShareCommandError::new("UNPUBLISH_FILE_FAILED", "停止分享失败，请稍后重试。", true))?;
    let _guard = state.mutation.lock().await;
    post_stop(&client, &base, &token, &project_id, &file_path, &slug).await?;
    let local = {
        let conn = db.connection();
        load_local(&conn, &project_id, &file_path).ok().flatten()
    };
    let mut record = local.unwrap_or(LocalShare {
        user_id: String::new(),
        slug: slug.clone(),
        url: None,
        entry_path: share_plan::PUBLISHED_ENTRY_PATH.to_string(),
        status: "stopped".to_string(),
        fingerprint: String::new(),
        version: 0,
        published_at: 0,
        revision: String::new(),
    });
    record.status = "stopped".to_string();
    if record.slug.is_empty() {
        record.slug = slug;
    }
    {
        let conn = db.connection();
        let _ = save_local(&conn, &project_id, &file_path, &record);
    }
    let plan_fingerprint = {
        let ws = workspace.clone();
        let fp = file_path.clone();
        tokio::task::spawn_blocking(move || compute_plan_fingerprint(&ws, &fp))
            .await
            .ok()
            .flatten()
    };
    let freshness = freshness_for(Some(&record), plan_fingerprint.as_deref());
    Ok(state_view_from_local(&record, freshness, false))
}

/// 清理当前项目的本地分享缓存（退出登录或切换账号时使用）。
#[allow(dead_code)]
pub(crate) fn clear_project_local_shares(conn: &Connection, project_id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM public_shares WHERE project_id = ?1",
        rusqlite::params![project_id],
    )
    .map_err(|error| format!("清理本地分享记录失败：{error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revision_changes_with_version_and_timestamp() {
        assert_eq!(revision_for("slug", 1, 100), "slug:1:100");
        assert_ne!(revision_for("slug", 1, 100), revision_for("slug", 2, 100));
    }

    #[test]
    fn freshness_compares_fingerprint() {
        let record = LocalShare {
            user_id: "u1".to_string(),
            slug: "slug".to_string(),
            url: None,
            entry_path: "index.html".to_string(),
            status: "active".to_string(),
            fingerprint: "share-payload-v1:abc".to_string(),
            version: 1,
            published_at: 1,
            revision: "slug:1:1".to_string(),
        };
        assert_eq!(freshness_for(Some(&record), Some("share-payload-v1:abc")), "current");
        assert_eq!(freshness_for(Some(&record), Some("share-payload-v1:def")), "outdated");
        assert_eq!(freshness_for(Some(&record), None), "unknown");
        assert_eq!(freshness_for(None, Some("x")), "unknown");
    }

    #[test]
    fn query_encoding_escapes_slashes() {
        assert_eq!(encode_query("pages/about.html"), "pages%2Fabout.html");
    }
}

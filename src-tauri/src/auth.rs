//! 云端账号登录（RFC 8628 设备授权）。
//!
//! 前端只负责展示状态与打开浏览器；与 mainline-server 的 HTTP 交互、token 的
//! 本地持久化都在 Rust 侧完成，避免 token 暴露在 WebView 的 localStorage 中。
//!
//! 服务地址优先由 `MAINLINE_API_URL` 指定（运行时环境变量优先，其次编译期环境变量）；
//! 未配置时按构建类型选择默认值：本地开发（debug）对接 `http://127.0.0.1:3100`，
//! 打包上线（release）对接线上服务 `https://mainline.riconext.cn`。

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const CLIENT_ID: &str = "mainline-desktop";
const PRODUCTION_API_URL: &str = "https://mainline.riconext.cn";
const DEVELOPMENT_API_URL: &str = "http://127.0.0.1:3100";

/// 未显式配置 `MAINLINE_API_URL` 时的默认服务地址：
/// debug 构建（`tauri dev`）走本地服务，release 构建走线上服务。
fn default_api_url() -> &'static str {
    if cfg!(debug_assertions) {
        DEVELOPMENT_API_URL
    } else {
        PRODUCTION_API_URL
    }
}
const AUTH_FILE_NAME: &str = "auth.json";
const DEVICE_GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

fn server_url() -> String {
    let raw = std::env::var("MAINLINE_API_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| option_env!("MAINLINE_API_URL").map(str::to_string));
    raw.unwrap_or_else(|| default_api_url().to_string())
        .trim()
        .trim_end_matches('/')
        .to_string()
}

/// 确认 rustls 的进程级加密实现已安装（与 updater 共用同一份 rustls）。
#[allow(deprecated)]
fn ensure_crypto_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

/// 本机回环地址（开发模式默认 `http://127.0.0.1:3100` 或自建本地服务）。
/// 这类请求必须直连，不能交给系统代理，否则代理转发本地端口失败时会返回 502。
fn is_loopback_url(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]"))
}

fn client_builder(timeout: Duration) -> reqwest::ClientBuilder {
    ensure_crypto_provider();
    let builder = Client::builder()
        .timeout(timeout)
        .user_agent(concat!("Mainline/", env!("CARGO_PKG_VERSION")));
    if is_loopback_url(&server_url()) {
        builder.no_proxy()
    } else {
        builder
    }
}

fn http_client() -> Result<Client, String> {
    client_builder(REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("初始化登录客户端失败：{error}"))
}

/// 供其他云端模块复用的服务地址。
pub(crate) fn api_base_url() -> String {
    server_url()
}

/// 供其他云端模块复用的 HTTP 客户端（可自定义超时）。
pub(crate) fn api_client(timeout: Duration) -> Result<Client, String> {
    client_builder(timeout)
        .build()
        .map_err(|error| format!("初始化云端客户端失败：{error}"))
}

/// 当前已登录用户的 access token；未登录返回 None。
pub(crate) fn read_access_token(app: &AppHandle) -> Result<Option<String>, String> {
    Ok(read_stored(app)?.map(|session| session.access_token))
}

/// 当前已登录用户信息；未登录返回 None。
pub(crate) fn read_session_user(app: &AppHandle) -> Result<Option<ApiUser>, String> {
    Ok(read_stored(app)?.map(|session| session.user))
}

fn network_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "连接登录服务超时，请检查网络后重试".to_string()
    } else if error.is_connect() {
        format!("无法连接登录服务（{}）", server_url())
    } else {
        format!("登录服务请求失败：{error}")
    }
}

fn oauth_error_message(body: &str, fallback: &str) -> String {
    serde_json::from_str::<OAuthError>(body)
        .ok()
        .and_then(|value| value.error_description.or(value.error))
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ApiUser {
    pub id: String,
    pub email: String,
    pub name: String,
    #[serde(default)]
    pub avatar_color: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StoredSession {
    access_token: String,
    expires_at: String,
    user: ApiUser,
}

fn auth_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("读取应用数据目录失败：{error}"))?;
    Ok(dir.join(AUTH_FILE_NAME))
}

fn read_stored(app: &AppHandle) -> Result<Option<StoredSession>, String> {
    let path = auth_file_path(app)?;
    match fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<StoredSession>(&text) {
            Ok(session) if !session.access_token.trim().is_empty() => Ok(Some(session)),
            _ => {
                // 损坏的登录态直接丢弃，恢复为未登录。
                let _ = fs::remove_file(&path);
                Ok(None)
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("读取本地登录态失败：{error}")),
    }
}

fn write_stored(app: &AppHandle, session: &StoredSession) -> Result<(), String> {
    let path = auth_file_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建登录态目录失败：{error}"))?;
    }
    let text = serde_json::to_string_pretty(session)
        .map_err(|error| format!("序列化登录态失败：{error}"))?;
    fs::write(&path, text).map_err(|error| format!("保存登录态失败：{error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn clear_stored(app: &AppHandle) -> Result<(), String> {
    let path = auth_file_path(app)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("清理本地登录态失败：{error}")),
    }
}

fn signed_out_view(server_url: String) -> AuthStatusView {
    AuthStatusView {
        authenticated: false,
        user: None,
        expires_at: None,
        server_url,
        offline: false,
        error: None,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatusView {
    pub authenticated: bool,
    pub user: Option<ApiUser>,
    pub expires_at: Option<String>,
    pub server_url: String,
    /// 本地有登录态但本次未能向服务端确认（离线 / 服务不可达），沿用缓存展示。
    pub offline: bool,
    pub error: Option<String>,
}

#[derive(Deserialize)]
struct MeResponse {
    user: Option<ApiUser>,
    expires_at: Option<String>,
}

/// 读取本地登录态并向服务端校验当前会话。
#[tauri::command]
pub async fn auth_status(app: AppHandle) -> Result<AuthStatusView, String> {
    let base = server_url();
    let Some(session) = read_stored(&app)? else {
        return Ok(signed_out_view(base));
    };
    let client = match http_client() {
        Ok(client) => client,
        Err(message) => {
            return Ok(AuthStatusView {
                authenticated: true,
                user: Some(session.user),
                expires_at: Some(session.expires_at),
                server_url: base,
                offline: true,
                error: Some(message),
            });
        }
    };
    match client
        .get(format!("{base}/v1/me"))
        .bearer_auth(&session.access_token)
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => {
            let body: MeResponse = response
                .json()
                .await
                .map_err(|error| format!("解析登录状态响应失败：{error}"))?;
            let user = body.user.unwrap_or(session.user);
            let expires_at = body.expires_at.unwrap_or(session.expires_at);
            let refreshed = StoredSession {
                access_token: session.access_token,
                expires_at: expires_at.clone(),
                user: user.clone(),
            };
            let _ = write_stored(&app, &refreshed);
            Ok(AuthStatusView {
                authenticated: true,
                user: Some(user),
                expires_at: Some(expires_at),
                server_url: base,
                offline: false,
                error: None,
            })
        }
        Ok(response)
            if response.status() == StatusCode::UNAUTHORIZED
                || response.status() == StatusCode::FORBIDDEN =>
        {
            clear_stored(&app)?;
            Ok(signed_out_view(base))
        }
        Ok(response) => Ok(AuthStatusView {
            authenticated: true,
            user: Some(session.user),
            expires_at: Some(session.expires_at),
            server_url: base,
            offline: true,
            error: Some(format!(
                "登录服务返回异常状态（HTTP {}）",
                response.status().as_u16()
            )),
        }),
        Err(error) => Ok(AuthStatusView {
            authenticated: true,
            user: Some(session.user),
            expires_at: Some(session.expires_at),
            server_url: base,
            offline: true,
            error: Some(network_error(&error)),
        }),
    }
}

#[derive(Deserialize)]
struct DeviceCodeResponse {
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Deserialize)]
struct OAuthError {
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLoginStart {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: String,
    pub expires_in: u64,
    pub interval: u64,
    pub server_url: String,
}

/// 申请设备码与用户码；前端随后打开 `verificationUriComplete`。
#[tauri::command]
pub async fn auth_start_login() -> Result<DeviceLoginStart, String> {
    let base = server_url();
    let client = http_client()?;
    let response = client
        .post(format!("{base}/v1/oauth/device/code"))
        .json(&serde_json::json!({ "client_id": CLIENT_ID }))
        .send()
        .await
        .map_err(|error| network_error(&error))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| format!("读取登录服务响应失败：{error}"))?;
    if !status.is_success() {
        return Err(format!(
            "申请登录码失败（HTTP {}）：{}",
            status.as_u16(),
            oauth_error_message(&text, "未知错误")
        ));
    }
    let code: DeviceCodeResponse =
        serde_json::from_str(&text).map_err(|error| format!("解析登录码响应失败：{error}"))?;
    Ok(DeviceLoginStart {
        device_code: code.device_code,
        user_code: code.user_code,
        verification_uri: code.verification_uri,
        verification_uri_complete: code.verification_uri_complete,
        expires_in: code.expires_in,
        interval: code.interval,
        server_url: base,
    })
}

#[derive(Deserialize)]
struct DeviceErrorResponse {
    error: Option<String>,
    error_description: Option<String>,
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_at: String,
    user: ApiUser,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum PollLoginResult {
    Pending,
    SlowDown {
        interval: u64,
    },
    Approved {
        user: ApiUser,
        #[serde(rename = "expiresAt")]
        expires_at: String,
    },
    Denied,
    Expired,
    Invalid,
    Error {
        message: String,
    },
}

/// 轮询一次设备授权结果；授权成功时把 token 写入本地并返回用户信息。
#[tauri::command]
pub async fn auth_poll_login(
    app: AppHandle,
    device_code: String,
) -> Result<PollLoginResult, String> {
    let base = server_url();
    let client = http_client()?;
    let response = match client
        .post(format!("{base}/v1/oauth/device/token"))
        .json(&serde_json::json!({
            "grant_type": DEVICE_GRANT_TYPE,
            "client_id": CLIENT_ID,
            "device_code": device_code,
        }))
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => {
            return Ok(PollLoginResult::Error {
                message: network_error(&error),
            });
        }
    };
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| format!("读取登录响应失败：{error}"))?;
    if status.is_success() {
        let token: TokenResponse =
            serde_json::from_str(&text).map_err(|error| format!("解析登录响应失败：{error}"))?;
        let session = StoredSession {
            access_token: token.access_token,
            expires_at: token.expires_at.clone(),
            user: token.user.clone(),
        };
        write_stored(&app, &session)?;
        return Ok(PollLoginResult::Approved {
            user: token.user,
            expires_at: token.expires_at,
        });
    }
    let parsed = serde_json::from_str::<DeviceErrorResponse>(&text).ok();
    let code = parsed
        .as_ref()
        .and_then(|value| value.error.as_deref())
        .unwrap_or("");
    let message = parsed
        .as_ref()
        .and_then(|value| value.error_description.clone())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("登录服务返回异常状态（HTTP {}）", status.as_u16()));
    Ok(match code {
        "authorization_pending" => PollLoginResult::Pending,
        "slow_down" => PollLoginResult::SlowDown {
            interval: parsed
                .as_ref()
                .and_then(|value| value.interval)
                .unwrap_or(10),
        },
        "access_denied" => PollLoginResult::Denied,
        "expired_token" => PollLoginResult::Expired,
        "invalid_grant" => PollLoginResult::Invalid,
        _ => PollLoginResult::Error { message },
    })
}

/// 退出登录：尽力通知服务端吊销会话，无论成功与否都清理本地凭据。
#[tauri::command]
pub async fn auth_logout(app: AppHandle) -> Result<(), String> {
    let base = server_url();
    if let Ok(Some(session)) = read_stored(&app) {
        if let Ok(client) = http_client() {
            let _ = client
                .post(format!("{base}/v1/auth/logout"))
                .bearer_auth(&session.access_token)
                .send()
                .await;
        }
    }
    clear_stored(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_url_default_depends_on_build_profile() {
        if cfg!(debug_assertions) {
            assert_eq!(default_api_url(), "http://127.0.0.1:3100");
            assert_eq!(DEVELOPMENT_API_URL, "http://127.0.0.1:3100");
        } else {
            assert_eq!(default_api_url(), "https://mainline.riconext.cn");
            assert_eq!(PRODUCTION_API_URL, "https://mainline.riconext.cn");
        }
    }

    #[test]
    fn loopback_urls_bypass_system_proxy() {
        assert!(is_loopback_url("http://127.0.0.1:3100"));
        assert!(is_loopback_url("http://localhost:3100/api"));
        assert!(is_loopback_url("http://[::1]:3100"));
        assert!(!is_loopback_url("https://mainline.riconext.cn"));
        assert!(!is_loopback_url("http://127.0.0.1.example.com"));
        assert!(!is_loopback_url("not-a-url"));
    }

    #[test]
    fn oauth_error_message_prefers_description() {
        let body = r#"{"error":"invalid_client","error_description":"客户端无效"}"#;
        assert_eq!(oauth_error_message(body, "fallback"), "客户端无效");
        assert_eq!(oauth_error_message("not-json", "fallback"), "fallback");
    }
}

//! 本地浏览器会话代理：为网站复刻技能提供临时 Chrome DevTools Protocol 会话。
//!
//! 对齐 OpenDesign 的浏览器会话机制：
//! - 在应用启动时绑定一个仅监听 `127.0.0.1` 的本地 HTTP 代理；
//! - 通过 `OD_BROWSER_EXECUTABLE_PATH` 或系统里已安装的 Chrome / Edge / Chromium 启动
//!   headless 浏览器（使用临时用户目录），从启动输出解析 `DevTools listening on ws://...`；
//! - 暴露 `POST /api/projects/:projectId/browser-sessions`（创建会话）与
//!   `DELETE /api/projects/:projectId/browser-sessions/:sessionId`（关闭并清理）；
//! - 通过 `apply_env` 给 agent CLI 注入 `OD_DAEMON_URL` 与 `OD_PROJECT_ID`，脚本据此
//!   自动创建/关闭 CDP 会话，而不是自己启动浏览器进程。
//!
//! 不下载浏览器，不修改网络配置；没有兼容的系统浏览器时返回明确的错误。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use regex::Regex;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, Command};
use tokio::sync::oneshot;

/// 启动浏览器并等待 DevTools 输出 ws 地址的超时（与 OpenDesign 一致）。
const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
/// 关闭会话时等待进程退出的宽限时间。
const SHUTDOWN_GRACE: Duration = Duration::from_millis(2_000);
/// 启动输出只保留最近 16KB 用于解析与报错。
const OUTPUT_TAIL_LIMIT: usize = 16 * 1024;
/// 临时用户目录前缀。
const PROFILE_DIR_PREFIX: &str = "mainline-browser-session-";

/// 应用启动后由 `init` 写入的本地代理地址；没有启动时保持为空。
static DAEMON_URL: OnceLock<String> = OnceLock::new();
/// 项目工作区 → 项目 ID，用于在子进程环境中给出当前项目的 `OD_PROJECT_ID`。
static WORKSPACE_PROJECTS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn workspace_projects() -> &'static Mutex<HashMap<String, String>> {
    WORKSPACE_PROJECTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn workspace_key(workspace: &Path) -> String {
    std::fs::canonicalize(workspace)
        .unwrap_or_else(|_| workspace.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

/// 登记工作区对应的项目 ID；浏览器会话代理在启动 CLI 时据此注入 `OD_PROJECT_ID`。
pub fn register_workspace(workspace: &Path, project_id: &str) {
    let mut map = workspace_projects().lock().unwrap_or_else(|err| err.into_inner());
    map.insert(workspace_key(workspace), project_id.to_string());
}

/// 给 agent CLI 子进程注入浏览器会话代理的环境变量。
/// 未启动代理或工作区没有登记项目时不设置，脚本会回退到直接启动系统浏览器。
pub fn apply_env(cmd: &mut Command, workspace: &Path) {
    let Some(base_url) = DAEMON_URL.get() else {
        return;
    };
    let project_id = {
        let map = workspace_projects().lock().unwrap_or_else(|err| err.into_inner());
        map.get(&workspace_key(workspace)).cloned()
    };
    if let Some(project_id) = project_id {
        cmd.env("OD_DAEMON_URL", base_url);
        cmd.env("OD_PROJECT_ID", project_id);
    }
}

/// 浏览器会话创建成功后返回给脚本的描述。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSessionView {
    pub id: String,
    pub websocket_url: String,
}

/// 一个正在运行的浏览器会话。
struct ActiveSession {
    profile_dir: PathBuf,
    pid: Option<u32>,
    stop: Option<oneshot::Sender<()>>,
    done: Option<oneshot::Receiver<()>>,
}

struct BrowserSessionInner {
    sessions: Mutex<HashMap<String, ActiveSession>>,
    startup_timeout: Duration,
}

/// 浏览器会话服务（可克隆的共享句柄）。
#[derive(Clone)]
pub struct BrowserSessionService {
    inner: Arc<BrowserSessionInner>,
}

impl BrowserSessionService {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(BrowserSessionInner {
                sessions: Mutex::new(HashMap::new()),
                startup_timeout: STARTUP_TIMEOUT,
            }),
        }
    }

    /// 启动一个新的 headless 浏览器会话并返回 CDP 地址。
    pub async fn create(&self) -> Result<BrowserSessionView, String> {
        let executable = find_system_chromium()?;
        self.create_with_executable(&executable).await
    }

    async fn create_with_executable(&self, executable: &Path) -> Result<BrowserSessionView, String> {
        let profile_dir = std::env::temp_dir().join(format!(
            "{PROFILE_DIR_PREFIX}{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&profile_dir).map_err(|err| {
            format!("failed to create browser profile directory {}: {err}", profile_dir.display())
        })?;

        let mut cmd = Command::new(executable);
        cmd.args(launch_args(&profile_dir))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(false);
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                let _ = std::fs::remove_dir_all(&profile_dir);
                return Err(format!(
                    "Browser launch failed ({}): {err}",
                    executable.display()
                ));
            }
        };
        let pid = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let tail: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
        let slot: Arc<Mutex<Option<oneshot::Sender<String>>>> = Arc::new(Mutex::new(None));
        let (ws_tx, ws_rx) = oneshot::channel::<String>();
        *slot.lock().unwrap_or_else(|err| err.into_inner()) = Some(ws_tx);
        if let Some(stdout) = stdout {
            tokio::spawn(read_output(stdout, tail.clone(), slot.clone()));
        }
        if let Some(stderr) = stderr {
            tokio::spawn(read_output(stderr, tail.clone(), slot.clone()));
        }

        let timeout = self.inner.startup_timeout;
        let deadline = tokio::time::Instant::now() + timeout;
        let mut ws_rx = ws_rx;
        let websocket_url = loop {
            tokio::select! {
                result = &mut ws_rx => match result {
                    Ok(url) => break url,
                    Err(_) => {
                        stop_child_now(&mut child, pid).await;
                        let _ = std::fs::remove_dir_all(&profile_dir);
                        return Err(format!(
                            "Browser exited before reporting a DevTools endpoint. Output: {}",
                            tail_text(&tail)
                        ));
                    }
                },
                _ = tokio::time::sleep(Duration::from_millis(50)) => {
                    if matches!(child.try_wait(), Ok(Some(_))) {
                        // 给读取任务一点时间收完已写出的启动输出
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        stop_child_now(&mut child, pid).await;
                        let _ = std::fs::remove_dir_all(&profile_dir);
                        return Err(format!(
                            "Browser exited before reporting a DevTools endpoint. Output: {}",
                            tail_text(&tail)
                        ));
                    }
                    if tokio::time::Instant::now() >= deadline {
                        stop_child_now(&mut child, pid).await;
                        let _ = std::fs::remove_dir_all(&profile_dir);
                        return Err(format!(
                            "Timed out after {}s waiting for the browser DevTools endpoint. Output: {}",
                            timeout.as_secs(),
                            tail_text(&tail)
                        ));
                    }
                }
            }
        };

        let id = uuid::Uuid::new_v4().to_string();
        let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
        let (done_tx, done_rx) = oneshot::channel::<()>();
        let sessions = self.inner.clone();
        let session_id = id.clone();
        let session_profile = profile_dir.clone();
        {
            let mut map = sessions.sessions.lock().unwrap_or_else(|err| err.into_inner());
            map.insert(
                id.clone(),
                ActiveSession {
                    profile_dir: profile_dir.clone(),
                    pid,
                    stop: Some(stop_tx),
                    done: Some(done_rx),
                },
            );
        }

        // 监视浏览器进程：自然退出或收到停止信号后清理会话记录与临时用户目录。
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(200));
            loop {
                tokio::select! {
                    _ = &mut stop_rx => {
                        terminate_child(&mut child, pid).await;
                        break;
                    }
                    _ = ticker.tick() => {
                        if matches!(child.try_wait(), Ok(Some(_))) {
                            break;
                        }
                    }
                }
            }
            {
                let mut map = sessions.sessions.lock().unwrap_or_else(|err| err.into_inner());
                if map
                    .get(&session_id)
                    .is_some_and(|active| active.profile_dir == session_profile)
                {
                    map.remove(&session_id);
                }
            }
            let _ = std::fs::remove_dir_all(&session_profile);
            let _ = done_tx.send(());
        });

        Ok(BrowserSessionView { id, websocket_url })
    }

    /// 关闭指定会话并清理其临时目录；不存在时返回 `false`。
    pub async fn close(&self, id: &str) -> bool {
        let session = {
            let mut map = self.inner.sessions.lock().unwrap_or_else(|err| err.into_inner());
            map.remove(id)
        };
        let Some(mut session) = session else {
            return false;
        };
        if let Some(stop) = session.stop.take() {
            let _ = stop.send(());
        }
        if let Some(done) = session.done.take() {
            let _ = tokio::time::timeout(SHUTDOWN_GRACE + Duration::from_millis(500), done).await;
        } else if let Some(pid) = session.pid {
            // 极端情况下没有监视任务，直接尽力终止进程。
            send_sigterm(pid);
        }
        let _ = std::fs::remove_dir_all(&session.profile_dir);
        true
    }

    /// 应用退出时关闭全部会话（同步发信号，不阻塞退出流程）。
    pub fn shutdown_active(&self) {
        let sessions = {
            let mut map = self.inner.sessions.lock().unwrap_or_else(|err| err.into_inner());
            std::mem::take(&mut *map)
        };
        for (_, mut session) in sessions {
            // 同步发一次终止信号，避免运行时随后退出导致监视任务来不及响应
            if let Some(pid) = session.pid {
                send_sigterm(pid);
            }
            if let Some(stop) = session.stop.take() {
                let _ = stop.send(());
            }
        }
    }

    #[cfg(test)]
    fn session_count(&self) -> usize {
        self.inner
            .sessions
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .len()
    }
}

impl Default for BrowserSessionService {
    fn default() -> Self {
        Self::new()
    }
}

/// headless 浏览器启动参数（对齐 OpenDesign 的 `buildSystemBrowserLaunchArgs`）。
fn launch_args(profile_dir: &Path) -> Vec<String> {
    vec![
        "--headless=new".to_string(),
        "--remote-debugging-port=0".to_string(),
        "--remote-allow-origins=*".to_string(),
        format!("--user-data-dir={}", profile_dir.display()),
        "--use-mock-keychain".to_string(),
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--disable-background-networking".to_string(),
        "--disable-component-update".to_string(),
        "--disable-default-apps".to_string(),
        "--disable-sync".to_string(),
        "--metrics-recording-only".to_string(),
        "about:blank".to_string(),
    ]
}

/// 从启动输出里持续读取，匹配 `DevTools listening on ws://...` 后通过槽位报告一次。
async fn read_output<R: AsyncRead + Unpin>(
    mut reader: R,
    tail: Arc<Mutex<Vec<u8>>>,
    slot: Arc<Mutex<Option<oneshot::Sender<String>>>>,
) {
    let mut buf = [0u8; 4096];
    loop {
        let n = match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let text = {
            let mut tail = tail.lock().unwrap_or_else(|err| err.into_inner());
            tail.extend_from_slice(&buf[..n]);
            if tail.len() > OUTPUT_TAIL_LIMIT {
                let excess = tail.len() - OUTPUT_TAIL_LIMIT;
                tail.drain(..excess);
            }
            String::from_utf8_lossy(&tail).into_owned()
        };
        if let Some(url) = extract_devtools_url(&text) {
            let mut slot = slot.lock().unwrap_or_else(|err| err.into_inner());
            if let Some(tx) = slot.take() {
                let _ = tx.send(url);
            }
        }
    }
}

fn devtools_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"DevTools listening on (ws://[^\s]+)").expect("valid regex"))
}

fn extract_devtools_url(output: &str) -> Option<String> {
    devtools_regex()
        .captures(output)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str().to_string())
}

fn tail_text(tail: &Arc<Mutex<Vec<u8>>>) -> String {
    let bytes = tail.lock().unwrap_or_else(|err| err.into_inner());
    String::from_utf8_lossy(&bytes).trim().to_string()
}

fn send_sigterm(pid: u32) {
    #[cfg(unix)]
    {
        // SAFETY: kill 只是向指定 pid 发送终止信号，不涉及内存安全。
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGTERM);
        }
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
    }
}

/// 启动失败时立即终止并回收子进程。
async fn stop_child_now(child: &mut Child, pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        send_sigterm(pid);
        if tokio::time::timeout(Duration::from_millis(500), child.wait())
            .await
            .is_ok()
        {
            return;
        }
    }
    #[cfg(not(unix))]
    let _ = pid;
    let _ = child.start_kill();
    let _ = child.wait().await;
}

/// 关闭会话时先发 SIGTERM，等待宽限期后仍未退出则强制终止。
async fn terminate_child(child: &mut Child, pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        send_sigterm(pid);
        if tokio::time::timeout(SHUTDOWN_GRACE, child.wait()).await.is_ok() {
            return;
        }
        let _ = child.start_kill();
        let _ = child.wait().await;
        return;
    }
    let _ = pid;
    let _ = child.start_kill();
    let _ = child.wait().await;
}

fn expand_tilde(raw: &str) -> PathBuf {
    if raw == "~" {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(home);
        }
    }
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(raw)
}

/// 查找可用的系统浏览器：`OD_BROWSER_EXECUTABLE_PATH` 优先，其次按平台查找。
pub fn find_system_chromium() -> Result<PathBuf, String> {
    if let Ok(configured) = std::env::var("OD_BROWSER_EXECUTABLE_PATH") {
        let trimmed = configured.trim();
        if !trimmed.is_empty() {
            let path = expand_tilde(trimmed);
            if path.is_file() {
                return Ok(path);
            }
            return Err(format!("OD_BROWSER_EXECUTABLE_PATH does not exist: {trimmed}"));
        }
    }

    #[cfg(target_os = "macos")]
    {
        let mut roots: Vec<PathBuf> = vec![PathBuf::from("/Applications")];
        if let Some(home) = std::env::var_os("HOME") {
            roots.push(PathBuf::from(home).join("Applications"));
        }
        let candidates = [
            "Google Chrome.app/Contents/MacOS/Google Chrome",
            "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "Chromium.app/Contents/MacOS/Chromium",
            "Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
        ];
        for root in &roots {
            for candidate in candidates {
                let path = root.join(candidate);
                if path.is_file() {
                    return Ok(path);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let mut roots: Vec<PathBuf> = Vec::new();
        for key in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
            if let Some(value) = std::env::var_os(key) {
                roots.push(PathBuf::from(value));
            }
        }
        let candidates = [
            "Google\\Chrome\\Application\\chrome.exe",
            "Microsoft\\Edge\\Application\\msedge.exe",
            "Chromium\\Application\\chrome.exe",
        ];
        for root in &roots {
            for candidate in candidates {
                let path = root.join(candidate);
                if path.is_file() {
                    return Ok(path);
                }
            }
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let search = super::executables::search_dirs();
        for name in [
            "google-chrome-stable",
            "google-chrome",
            "microsoft-edge-stable",
            "microsoft-edge",
            "chromium",
            "chromium-browser",
        ] {
            if let Some(path) = super::executables::find_executable_in_dirs(name, &search) {
                return Ok(path);
            }
        }
    }

    Err(
        "No compatible Chrome, Edge, or Chromium executable is available. \
         Mainline does not download a browser during web-clone tasks. \
         Install a system browser or set OD_BROWSER_EXECUTABLE_PATH to its executable."
            .to_string(),
    )
}

// ---------------------------------------------------------------------------
// 本地 HTTP 代理（仅 loopback）
// ---------------------------------------------------------------------------

/// 应用启动时调用：启动浏览器会话服务与本地 HTTP 代理，并登记为 Tauri managed state。
pub fn init(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Manager;

    let data_dir = app.path().app_data_dir()?;
    let db_path = data_dir.join(crate::storage::DB_FILE_NAME);
    let service = BrowserSessionService::new();

    let std_listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    let addr = std_listener.local_addr()?;
    std_listener.set_nonblocking(true)?;
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    match DAEMON_URL.set(base_url) {
        Ok(()) => {}
        Err(_) => {
            // 已在运行（例如测试中重复初始化）：复用第一个代理地址即可。
        }
    }

    let broker_service = service.clone();
    tauri::async_runtime::spawn(async move {
        match TcpListener::from_std(std_listener) {
            Ok(listener) => serve_broker(listener, broker_service, db_path).await,
            Err(err) => {
                crate::runtime_logs::error(
                    "backend",
                    format!("browser session broker failed to start: {err}"),
                );
            }
        }
    });

    app.manage(service);
    Ok(())
}

async fn serve_broker(listener: TcpListener, service: BrowserSessionService, db_path: PathBuf) {
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let service = service.clone();
                let db_path = db_path.clone();
                tokio::spawn(async move {
                    handle_connection(stream, service, db_path).await;
                });
            }
            Err(err) => {
                crate::runtime_logs::warn(
                    "backend",
                    format!("browser session broker accept failed: {err}"),
                );
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    service: BrowserSessionService,
    db_path: PathBuf,
) {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 1024];
    loop {
        match stream.read(&mut tmp).await {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
                if buf.len() > 64 * 1024 {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    let head = String::from_utf8_lossy(&buf);
    let request_line = head.lines().next().unwrap_or("").trim();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    let path = target.split('?').next().unwrap_or(target);

    let (status, body) = dispatch_request(method, path, &service, &db_path).await;
    let body = serde_json::to_vec(&body).unwrap_or_else(|_| b"{}".to_vec());
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(&body).await;
    let _ = stream.shutdown().await;
}

async fn dispatch_request(
    method: &str,
    path: &str,
    service: &BrowserSessionService,
    db_path: &Path,
) -> (u16, Value) {
    let segments: Vec<String> = path
        .trim_matches('/')
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(str::to_string)
        .collect();
    // /api/projects/:projectId/browser-sessions[/:sessionId]
    if segments.len() < 4
        || segments[0] != "api"
        || segments[1] != "projects"
        || segments[3] != "browser-sessions"
    {
        return (
            404,
            json!({ "code": "NOT_FOUND", "message": "route not found" }),
        );
    }
    let Some(project_id) = percent_decode(&segments[2]) else {
        return (
            400,
            json!({ "code": "BAD_REQUEST", "message": "invalid project id" }),
        );
    };

    if !project_exists(db_path, &project_id) {
        return (
            404,
            json!({ "code": "PROJECT_NOT_FOUND", "message": "project not found" }),
        );
    }

    match (method, segments.len()) {
        ("POST", 4) => match service.create().await {
            Ok(session) => (200, json!({ "browserSession": session })),
            Err(message) => (
                503,
                json!({ "code": "BROWSER_SESSION_START_FAILED", "message": message }),
            ),
        },
        ("DELETE", 5) => {
            let Some(session_id) = percent_decode(&segments[4]) else {
                return (
                    400,
                    json!({ "code": "BAD_REQUEST", "message": "invalid session id" }),
                );
            };
            let closed = service.close(&session_id).await;
            (200, json!({ "closed": closed }))
        }
        _ => (
            404,
            json!({ "code": "NOT_FOUND", "message": "route not found" }),
        ),
    }
}

fn project_exists(db_path: &Path, project_id: &str) -> bool {
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return false;
    };
    let _ = conn.busy_timeout(Duration::from_millis(500));
    conn.query_row(
        "SELECT 1 FROM projects WHERE id = ?1",
        [project_id],
        |_| Ok(()),
    )
    .is_ok()
}

fn percent_decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let high = hex_value(bytes[index + 1])?;
            let low = hex_value(bytes[index + 2])?;
            out.push((high << 4) | low);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mainline-browser-test-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fake_browser(dir: &Path, body: &str) -> PathBuf {
        let path = dir.join("fake-browser");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    #[test]
    fn extracts_devtools_websocket_url_from_output() {
        let line = "DevTools listening on ws://127.0.0.1:9222/devtools/browser/abc-123\n";
        assert_eq!(
            extract_devtools_url(line).as_deref(),
            Some("ws://127.0.0.1:9222/devtools/browser/abc-123")
        );
        assert_eq!(extract_devtools_url("no endpoint yet"), None);
    }

    #[test]
    fn launch_args_match_expected_headless_flags() {
        let args = launch_args(Path::new("/tmp/profile"));
        assert!(args.contains(&"--headless=new".to_string()));
        assert!(args.contains(&"--remote-debugging-port=0".to_string()));
        assert!(args.contains(&"--remote-allow-origins=*".to_string()));
        assert!(args.contains(&"--user-data-dir=/tmp/profile".to_string()));
        assert_eq!(args.last().map(String::as_str), Some("about:blank"));
    }

    #[test]
    fn percent_decode_handles_escapes() {
        assert_eq!(percent_decode("proj%2F1").as_deref(), Some("proj/1"));
        assert_eq!(percent_decode("plain").as_deref(), Some("plain"));
        assert_eq!(percent_decode("bad%2"), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn creates_and_closes_a_browser_session_and_cleans_profile() {
        let dir = temp_dir("session");
        let script = fake_browser(
            &dir,
            "echo 'DevTools listening on ws://127.0.0.1:9333/devtools/browser/fake' >&2\nexec sleep 30",
        );
        let service = BrowserSessionService::new();
        let session = service.create_with_executable(&script).await.unwrap();
        assert!(session.websocket_url.starts_with("ws://127.0.0.1:9333/"));
        assert_eq!(service.session_count(), 1);
        let profile = {
            let map = service.inner.sessions.lock().unwrap();
            map.get(&session.id).unwrap().profile_dir.clone()
        };
        assert!(profile.is_dir());
        assert!(service.close(&session.id).await);
        assert!(!service.close(&session.id).await);
        assert_eq!(service.session_count(), 0);
        // 监视任务负责删除临时目录，允许极短延迟
        let mut removed = false;
        for _ in 0..20 {
            if !profile.exists() {
                removed = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(removed, "profile directory was not cleaned up");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reports_startup_failure_when_browser_exits_early() {
        let dir = temp_dir("failure");
        let script = fake_browser(&dir, "echo 'boom' >&2\nexit 1");
        let service = BrowserSessionService::new();
        let err = service.create_with_executable(&script).await.unwrap_err();
        assert!(err.contains("exited before reporting"), "unexpected error: {err}");
        assert_eq!(service.session_count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broker_routes_validate_project_and_session() {
        let dir = temp_dir("broker");
        let db_path = dir.join("app.sqlite");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
             INSERT INTO projects (id, name) VALUES ('p1', 'Demo');",
        )
        .unwrap();
        drop(conn);

        let service = BrowserSessionService::new();
        let (status, body) =
            dispatch_request("POST", "/api/projects/missing/browser-sessions", &service, &db_path)
                .await;
        assert_eq!(status, 404);
        assert_eq!(body["code"], "PROJECT_NOT_FOUND");

        let (status, body) =
            dispatch_request("DELETE", "/api/projects/p1/browser-sessions/nope", &service, &db_path)
                .await;
        assert_eq!(status, 200);
        assert_eq!(body["closed"], false);

        let (status, body) = dispatch_request("GET", "/api/other", &service, &db_path).await;
        assert_eq!(status, 404);
        assert_eq!(body["code"], "NOT_FOUND");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broker_serves_http_delete_request() {
        let dir = temp_dir("http");
        let db_path = dir.join("app.sqlite");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
             INSERT INTO projects (id, name) VALUES ('p1', 'Demo');",
        )
        .unwrap();
        drop(conn);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let task = tokio::spawn(serve_broker(
            listener,
            BrowserSessionService::new(),
            db_path,
        ));
        let mut stream = TcpStream::connect(addr).await.unwrap();
        stream
            .write_all(
                b"DELETE /api/projects/p1/browser-sessions/missing HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .await
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        assert!(response.starts_with("HTTP/1.1 200 OK"), "response: {response}");
        assert!(response.contains("\"closed\":false"), "response: {response}");
        task.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }
}

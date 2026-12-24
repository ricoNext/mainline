//! 运行日志：收集应用运行时的前后端报错与警告，供设置里的「运行日志」查看。
//!
//! - 后端通过 `error` / `warn` 记录，同时保留终端 stderr 输出；
//! - 前端通过 Tauri 命令 `log_frontend` 上报 console 报错与未捕获异常；
//! - 最近 `MAX_ENTRIES` 条常驻内存，并追加写入 `app_data/logs/runtime.log`；
//!   文件超过 `MAX_FILE_BYTES` 时轮转为 `runtime.log.1`，重启时加载当前文件。

use std::collections::VecDeque;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{App, Manager};

/// 内存与文件中保留的最大条数
const MAX_ENTRIES: usize = 500;
/// 日志文件轮转阈值（1 MiB）
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// 单条消息最大字符数，避免超长堆栈撑爆存储与界面
const MAX_MESSAGE_CHARS: usize = 8000;

/// 一条运行日志（前端 `RuntimeLogEntry` 的镜像）
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeLogEntry {
    pub id: u64,
    /// 记录时刻（Unix 毫秒）
    pub timestamp: u64,
    /// error / warn / info
    pub level: String,
    /// backend / frontend / agent / panic
    pub source: String,
    pub message: String,
}

#[derive(Default)]
struct LogStore {
    entries: VecDeque<RuntimeLogEntry>,
    next_id: u64,
    file: Option<PathBuf>,
}

static STORE: OnceLock<Mutex<LogStore>> = OnceLock::new();

fn store() -> &'static Mutex<LogStore> {
    STORE.get_or_init(|| Mutex::new(LogStore::default()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn truncate(message: &str) -> String {
    if message.chars().count() <= MAX_MESSAGE_CHARS {
        return message.to_string();
    }
    let mut text: String = message.chars().take(MAX_MESSAGE_CHARS).collect();
    text.push('…');
    text
}

impl LogStore {
    /// 读取上次运行留下的日志，按时间顺序追加到内存缓冲（损坏行直接跳过）
    fn load_from_file(&mut self, path: &Path) {
        let Ok(text) = fs::read_to_string(path) else {
            return;
        };
        for line in text.lines() {
            let Ok(entry) = serde_json::from_str::<RuntimeLogEntry>(line) else {
                continue;
            };
            self.next_id = self.next_id.max(entry.id + 1);
            self.entries.push_back(entry);
        }
        while self.entries.len() > MAX_ENTRIES {
            self.entries.pop_front();
        }
    }

    /// 追加写入日志文件；文件过大时先轮转。失败不影响内存中的日志。
    fn append_file(&self, entry: &RuntimeLogEntry) {
        let Some(path) = &self.file else {
            return;
        };
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if fs::metadata(path).map(|meta| meta.len() > MAX_FILE_BYTES).unwrap_or(false) {
            let rotated = path.with_extension("log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(path, rotated);
        }
        let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) else {
            return;
        };
        if let Ok(line) = serde_json::to_string(entry) {
            let _ = writeln!(file, "{line}");
        }
    }

    fn push(&mut self, level: &str, source: &str, message: String) -> RuntimeLogEntry {
        let entry = RuntimeLogEntry {
            id: self.next_id,
            timestamp: now_ms(),
            level: level.to_string(),
            source: source.to_string(),
            message: truncate(&message),
        };
        self.next_id += 1;
        self.append_file(&entry);
        self.entries.push_back(entry.clone());
        while self.entries.len() > MAX_ENTRIES {
            self.entries.pop_front();
        }
        entry
    }
}

fn push_log(level: &str, source: &str, message: String) {
    let mut store = store()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    store.push(level, source, message);
}

/// 记录后端错误：写入日志存储并输出到 stderr
pub fn error(source: &str, message: impl Into<String>) {
    let message = message.into();
    eprintln!("[mainline:{source}] {message}");
    push_log("error", source, message);
}

/// 记录后端警告：写入日志存储并输出到 stderr
pub fn warn(source: &str, message: impl Into<String>) {
    let message = message.into();
    eprintln!("[mainline:{source}] {message}");
    push_log("warn", source, message);
}

/// 启动时调用：绑定日志文件、加载已有日志，并接管 panic
pub fn init(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let path = app.path().app_data_dir()?.join("logs").join("runtime.log");
    {
        let mut store = store()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        store.file = Some(path.clone());
        store.load_from_file(&path);
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info.payload();
        let message = payload
            .downcast_ref::<&str>()
            .map(|text| (*text).to_string())
            .or_else(|| payload.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "未知 panic".to_string());
        let location = info
            .location()
            .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
            .unwrap_or_default();
        let text = if location.is_empty() {
            format!("panic: {message}")
        } else {
            format!("panic: {message} ({location})")
        };
        // panic 可能发生在持锁期间，这里只用 try_lock，避免在钩子里再次死锁
        if let Some(mutex) = STORE.get() {
            if let Ok(mut store) = mutex.try_lock() {
                store.push("error", "panic", text);
            }
        }
        previous(info);
    }));
    Ok(())
}

/// 前端上报日志（console.error / console.warn / 未捕获异常）
#[tauri::command]
pub fn log_frontend(level: String, message: String) {
    let level = match level.as_str() {
        "error" => "error",
        "warn" => "warn",
        _ => "info",
    };
    push_log(level, "frontend", message);
}

/// 列出当前保留的运行日志（按记录顺序，从旧到新）
#[tauri::command]
pub fn list_runtime_logs() -> Vec<RuntimeLogEntry> {
    let store = store()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    store.entries.iter().cloned().collect()
}

/// 清空内存与文件中的运行日志
#[tauri::command]
pub fn clear_runtime_logs() {
    let mut store = store()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    store.entries.clear();
    if let Some(path) = &store.file {
        let _ = fs::write(path, "");
    }
}

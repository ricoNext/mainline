//! 本地 SQLite 存储接入。
//!
//! 数据库文件位于应用数据目录（`app_data_dir/app.sqlite`），跟着应用走，不依赖服务端，
//! 与 OpenDesign 的 `app.sqlite` 做法一致。
//!
//! 本模块只负责：打开连接、设置 pragma、按版本号执行迁移。
//! 表结构见 `MIGRATIONS`。

use std::error::Error;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use rusqlite::Connection;
use tauri::{App, Manager};

/// 数据库文件名
pub const DB_FILE_NAME: &str = "app.sqlite";

/// 迁移脚本，按数组顺序依次执行；执行完第 `i` 个后 `user_version` 为 `i + 1`。
/// 禁止修改已发布的脚本，只能在末尾追加新的。
const MIGRATIONS: &[&str] = &[
    // 001：对话与 agent 会话（续传用）
    r#"
    CREATE TABLE conversations (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL,
        title       TEXT,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    CREATE INDEX idx_conversations_project
        ON conversations (project_id, updated_at DESC);

    CREATE TABLE agent_sessions (
        conversation_id  TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        agent            TEXT NOT NULL,
        model            TEXT NOT NULL,
        cwd              TEXT NOT NULL,
        cli_session_id   TEXT NOT NULL,
        updated_at       INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, agent)
    );
    "#,
    // 002：对话消息记录，以及每个 agent 已同步到的消息序号（游标）
    r#"
    CREATE TABLE messages (
        id               TEXT PRIMARY KEY,
        conversation_id  TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        seq              INTEGER NOT NULL,
        role             TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        agent            TEXT,
        content          TEXT NOT NULL,
        created_at       INTEGER NOT NULL,
        UNIQUE (conversation_id, seq)
    );

    ALTER TABLE agent_sessions ADD COLUMN last_seq INTEGER NOT NULL DEFAULT 0;
    "#,
    // 003：项目表；对话增加指向项目的外键（SQLite 不支持给已有列加外键，只能重建表）
    r#"
    CREATE TABLE projects (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        kind        TEXT NOT NULL CHECK (kind IN ('landing', 'mobile', 'slide')),
        status      TEXT NOT NULL CHECK (status IN ('draft', 'generated')),
        device      TEXT NOT NULL CHECK (device IN ('desktop', 'tablet', 'mobile')),
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    CREATE INDEX idx_projects_created ON projects (created_at DESC);

    -- 升级前的对话可能属于不存在的项目（开发期的示例项目）：为它们补建占位项目，避免丢失历史消息
    INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
    SELECT project_id, '历史项目', 'landing', 'generated', 'desktop', MIN(created_at), MAX(updated_at)
    FROM conversations
    WHERE project_id NOT IN (SELECT id FROM projects)
    GROUP BY project_id;

    CREATE TABLE conversations_new (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        title       TEXT,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    INSERT INTO conversations_new (id, project_id, title, created_at, updated_at)
    SELECT id, project_id, title, created_at, updated_at FROM conversations;
    DROP TABLE conversations;
    ALTER TABLE conversations_new RENAME TO conversations;
    CREATE INDEX idx_conversations_project ON conversations (project_id, updated_at DESC);
    "#,
    // 004：助手消息的有序事件（文字片段、工具调用与结果），用于重启后还原工具行；纯文字消息为 NULL
    r#"
    ALTER TABLE messages ADD COLUMN events_json TEXT;
    "#,
    // 005：项目的本地工作目录（JSON 数组，NULL 表示没有）；最近使用过的目录（跨项目，按使用时间排序）
    r#"
    ALTER TABLE projects ADD COLUMN linked_dirs_json TEXT;
    CREATE TABLE recent_linked_dirs (
        path     TEXT PRIMARY KEY,
        used_at  INTEGER NOT NULL
    );
    "#,
    // 006：用户消息随附的附件（JSON 数组，相对工作目录的路径；没有附件为 NULL）
    r#"
    ALTER TABLE messages ADD COLUMN attachments_json TEXT;
    "#,
    // 007：项目类型：普通对话（chat）或原型（prototype）；旧项目按是否已生成回填为原型
    r#"
    ALTER TABLE projects ADD COLUMN mode TEXT NOT NULL DEFAULT 'chat'
        CHECK (mode IN ('chat', 'prototype'));
    UPDATE projects SET mode = 'prototype' WHERE status = 'generated';
    "#,
    // 008：用户消息的发送失败状态（C-45）与助手回复的赞/踩反馈（C-19）
    r#"
    ALTER TABLE messages ADD COLUMN send_failed INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE messages ADD COLUMN send_error TEXT;
    ALTER TABLE messages ADD COLUMN feedback_json TEXT;
    "#,
    // 009：关联目录的来源上下文（项目引用 / 本地代码），以及设计系统包
    r#"
    ALTER TABLE projects ADD COLUMN linked_dir_contexts_json TEXT;
    CREATE TABLE design_systems (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        name             TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
        import_mode      TEXT NOT NULL DEFAULT 'normalized'
                         CHECK (import_mode IN ('normalized', 'hybrid', 'verbatim')),
        company          TEXT,
        notes            TEXT,
        source_urls_json TEXT,
        figma_urls_json  TEXT,
        code_folders_json TEXT,
        asset_files_json TEXT,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL
    );
    CREATE INDEX idx_design_systems_project ON design_systems (project_id);
    "#,
    // 010：设计系统创建页的 GitHub 来源链接
    r#"
    ALTER TABLE design_systems ADD COLUMN github_urls_json TEXT;
    "#,
    // 011：原型预览注释与用户消息随附的评论上下文
    r#"
    CREATE TABLE preview_comments (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        file_path    TEXT NOT NULL,
        element_id   TEXT NOT NULL,
        selector     TEXT NOT NULL,
        label        TEXT NOT NULL,
        text         TEXT NOT NULL DEFAULT '',
        note         TEXT NOT NULL DEFAULT '',
        position_json TEXT NOT NULL,
        html_hint    TEXT NOT NULL DEFAULT '',
        style_json   TEXT NOT NULL DEFAULT '{}',
        status       TEXT NOT NULL DEFAULT 'open',
        pin_seq      INTEGER NOT NULL,
        sort_key     INTEGER NOT NULL,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        UNIQUE (project_id, file_path, pin_seq)
    );
    CREATE INDEX idx_preview_comments_project_file
        ON preview_comments (project_id, file_path, sort_key DESC);

    ALTER TABLE messages ADD COLUMN comment_attachments_json TEXT;
    "#,
    // 012：评论作者快照（本地用户档案；字段对齐 OpenDesign 的 authorMemberId / authorKind）
    r#"
    ALTER TABLE preview_comments ADD COLUMN author_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE preview_comments ADD COLUMN author_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE preview_comments ADD COLUMN author_color TEXT NOT NULL DEFAULT '#1677ff';
    ALTER TABLE preview_comments ADD COLUMN author_kind TEXT NOT NULL DEFAULT 'member';
    "#,
    // 013：评论图片附件（项目工作目录内的相对路径与展示名）
    r#"
    ALTER TABLE preview_comments ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]';
    "#,
    // 014：公开分享链接的本地记录（服务端为权威，本地缓存 slug / 版本 / 内容指纹）
    // 使用 IF NOT EXISTS 保持幂等：旧版本启动时会把 user_version 回写为更小的值，
    // 但不会删除已存在的表，升级后重跑本迁移不能因「表已存在」而失败。
    r#"
    CREATE TABLE IF NOT EXISTS public_shares (
        project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        file_path    TEXT NOT NULL,
        user_id      TEXT NOT NULL DEFAULT '',
        slug         TEXT NOT NULL DEFAULT '',
        url          TEXT,
        entry_path   TEXT NOT NULL DEFAULT 'index.html',
        status       TEXT NOT NULL CHECK (status IN ('active', 'stopped')),
        revision     TEXT NOT NULL DEFAULT '',
        fingerprint  TEXT NOT NULL DEFAULT '',
        version      INTEGER NOT NULL DEFAULT 0,
        published_at INTEGER NOT NULL DEFAULT 0,
        updated_at   INTEGER NOT NULL,
        PRIMARY KEY (project_id, file_path)
    );
    "#,
    // 015：工作空间归属。项目按 workspace_id 隔离；旧项目归入本机个人空间 local-personal。
    // 服务端目录 / 上下文按账号缓存，离线可读；激活状态按账号保存。
    r#"
    ALTER TABLE projects ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'local-personal';
    CREATE INDEX IF NOT EXISTS idx_projects_workspace
        ON projects (workspace_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS workspace_directory_cache (
        account_key    TEXT PRIMARY KEY,
        directory_json TEXT NOT NULL,
        synced_at      INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_context_cache (
        account_key  TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        context_json TEXT NOT NULL,
        synced_at    INTEGER NOT NULL,
        PRIMARY KEY (account_key, workspace_id)
    );

    CREATE TABLE IF NOT EXISTS workspace_active_state (
        account_key  TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        updated_at   INTEGER NOT NULL
    );
    "#,
    // 016：项目可见性。personal（仅自己可见，默认）/ team（共享到当前团队空间）。
    // 旧项目默认归入个人项目。
    r#"
    ALTER TABLE projects ADD COLUMN workspace_visibility TEXT NOT NULL DEFAULT 'personal';
    "#,
];

/// 应用当前应有的数据库版本号：等于 SQL 迁移条数。末尾的 schema 修复是幂等的，
/// 不再额外抬高版本号，否则下一次追加迁移时会被 `skip(current)` 跳过。
const LATEST_VERSION: usize = MIGRATIONS.len();

/// 009：兼容修复。部分已有的本地数据库 `user_version` 已经是 7，但 `projects` 表里并没有
/// `mode` 列（早期版本使用过不同的表结构），导致 007 被跳过、新建项目时 INSERT 失败。
/// 这里按实际列补齐，已存在时不做任何改动。
fn ensure_project_mode(conn: &Connection) -> Result<(), Box<dyn Error>> {
    let mut stmt = conn.prepare("PRAGMA table_info(projects)")?;
    let has_mode = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .iter()
        .any(|name| name == "mode");
    drop(stmt);
    if !has_mode {
        conn.execute_batch(
            "ALTER TABLE projects ADD COLUMN mode TEXT NOT NULL DEFAULT 'chat'
                 CHECK (mode IN ('chat', 'prototype'));
             UPDATE projects SET mode = 'prototype' WHERE status = 'generated';",
        )?;
    }
    Ok(())
}

/// 应用级数据库句柄，以 Tauri managed state 的形式注入。
///
/// `Connection` 不是 `Sync`，因此用 `Mutex` 串行访问。
pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    /// 打开（不存在则创建）`dir/app.sqlite`，设置 pragma 并执行迁移。
    pub fn open(dir: &Path) -> Result<Self, Box<dyn Error>> {
        std::fs::create_dir_all(dir)?;
        let mut conn = Connection::open(dir.join(DB_FILE_NAME))?;
        configure(&conn)?;
        migrate(&mut conn)?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    /// 获取连接的独占访问权。锁被毒化时仍返回内部连接，避免因一次 panic 永久不可用。
    ///
    /// 注意：持有返回的 guard 期间不要跨 `.await`，也不要执行长时间运行的操作。
    pub fn connection(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 测试用：内存数据库，同样经过 pragma 设置与迁移。
    #[cfg(test)]
    pub fn open_in_memory() -> Self {
        let mut conn = Connection::open_in_memory().expect("open in-memory sqlite");
        configure(&conn).expect("configure");
        migrate(&mut conn).expect("migrate");
        Self { conn: Mutex::new(conn) }
    }
}

/// 启动时调用：在 `setup` 中打开数据库，并注册为 managed state。
pub fn init(app: &App) -> Result<(), Box<dyn Error>> {
    let dir = app.path().app_data_dir()?;
    let db = Database::open(&dir)?;
    app.manage(db);
    Ok(())
}

/// 连接级 pragma：WAL 提升并发读写，外键约束默认关闭需要显式打开。
fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    Ok(())
}

/// 依据 `user_version` 执行尚未应用的迁移，每个迁移在独立事务中完成。
///
/// 迁移可能重建被其他表外键引用的表。SQLite 要求此时先关闭外键检查，否则 `DROP TABLE`
/// 会级联删除子表数据。`PRAGMA foreign_keys` 在事务内无效，所以在事务外设置。
fn migrate(conn: &mut Connection) -> Result<(), Box<dyn Error>> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    // `user_version` 只记录已执行的 SQL 迁移条数。旧版本曾把末尾的 schema 修复也算进
    // 版本号（多 +1），导致升级后最新的迁移被 skip；这里把版本截断到迁移总数上限，
    // 缺失的 schema 由后面的幂等修复步骤逐项补齐。
    let applied = (current.max(0) as usize).min(LATEST_VERSION);
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(applied) {
        conn.pragma_update(None, "foreign_keys", "OFF")?;
        let result = apply_migration(conn, index, sql);
        conn.pragma_update(None, "foreign_keys", "ON")?;
        result?;
    }
    // 每次打开都做一次幂等 schema 修复：兼容历史上因版本号错位被跳过的迁移。
    conn.pragma_update(None, "foreign_keys", "OFF")?;
    let result = apply_repair(conn, LATEST_VERSION);
    conn.pragma_update(None, "foreign_keys", "ON")?;
    result?;
    Ok(())
}

/// 补齐原型项目元数据列（与 `ensure_project_mode` 同属 schema 修复）
fn ensure_project_metadata(conn: &Connection) -> Result<(), Box<dyn Error>> {
    let mut stmt = conn.prepare("PRAGMA table_info(projects)")?;
    let has_column = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .iter()
        .any(|name| name == "metadata_json");
    drop(stmt);
    if !has_column {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN metadata_json TEXT;")?;
    }
    Ok(())
}

/// 补齐 009 的列与表。部分已有数据库的 `user_version` 已等于本次迁移前的修复版本
/// （009 之前为 9），会跳过迁移数组末尾的新脚本；这里按实际 schema 幂等补齐。
fn ensure_linked_context_schema(conn: &Connection) -> Result<(), Box<dyn Error>> {
    let columns: Vec<String> = {
        let mut stmt = conn.prepare("PRAGMA table_info(projects)")?;
        stmt.query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    if !columns.iter().any(|name| name == "linked_dir_contexts_json") {
        conn.execute_batch("ALTER TABLE projects ADD COLUMN linked_dir_contexts_json TEXT;")?;
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS design_systems (
            id               TEXT PRIMARY KEY,
            project_id       TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
            name             TEXT NOT NULL,
            status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
            import_mode      TEXT NOT NULL DEFAULT 'normalized'
                             CHECK (import_mode IN ('normalized', 'hybrid', 'verbatim')),
            company          TEXT,
            notes            TEXT,
            source_urls_json TEXT,
            github_urls_json TEXT,
            figma_urls_json  TEXT,
            code_folders_json TEXT,
            asset_files_json TEXT,
            created_at       INTEGER NOT NULL,
            updated_at       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_design_systems_project ON design_systems (project_id);",
    )?;
    let design_system_columns: Vec<String> = {
        let mut stmt = conn.prepare("PRAGMA table_info(design_systems)")?;
        stmt.query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    if !design_system_columns.iter().any(|name| name == "github_urls_json") {
        conn.execute_batch("ALTER TABLE design_systems ADD COLUMN github_urls_json TEXT;")?;
    }
    Ok(())
}

fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, Box<dyn Error>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(columns)
}

/// 列不存在时补上；表名 / 列名 / 定义都是代码里的字面量。
fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), Box<dyn Error>> {
    if !table_columns(conn, table)?.iter().any(|name| name == column) {
        conn.execute_batch(&format!(
            "ALTER TABLE {table} ADD COLUMN {column} {definition};"
        ))?;
    }
    Ok(())
}

/// 补齐 008 / 011 中 `messages` 表的列；旧版本升级时可能因 `user_version` 错位跳过迁移。
fn ensure_messages_schema(conn: &Connection) -> Result<(), Box<dyn Error>> {
    ensure_column(conn, "messages", "events_json", "TEXT")?;
    ensure_column(conn, "messages", "attachments_json", "TEXT")?;
    ensure_column(conn, "messages", "send_failed", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "messages", "send_error", "TEXT")?;
    ensure_column(conn, "messages", "feedback_json", "TEXT")?;
    ensure_column(conn, "messages", "comment_attachments_json", "TEXT")?;
    Ok(())
}

/// 补齐 011：原型预览注释表。
fn ensure_preview_comments_schema(conn: &Connection) -> Result<(), Box<dyn Error>> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS preview_comments (
            id           TEXT PRIMARY KEY,
            project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
            file_path    TEXT NOT NULL,
            element_id   TEXT NOT NULL,
            selector     TEXT NOT NULL,
            label        TEXT NOT NULL,
            text         TEXT NOT NULL DEFAULT '',
            note         TEXT NOT NULL DEFAULT '',
            position_json TEXT NOT NULL,
            html_hint    TEXT NOT NULL DEFAULT '',
            style_json   TEXT NOT NULL DEFAULT '{}',
            status       TEXT NOT NULL DEFAULT 'open',
            pin_seq      INTEGER NOT NULL,
            sort_key     INTEGER NOT NULL,
            created_at   INTEGER NOT NULL,
            updated_at   INTEGER NOT NULL,
            author_id    TEXT NOT NULL DEFAULT '',
            author_name  TEXT NOT NULL DEFAULT '',
            author_color TEXT NOT NULL DEFAULT '#1677ff',
            author_kind  TEXT NOT NULL DEFAULT 'member',
            attachments_json TEXT NOT NULL DEFAULT '[]',
            UNIQUE (project_id, file_path, pin_seq)
        );
        CREATE INDEX IF NOT EXISTS idx_preview_comments_project_file
            ON preview_comments (project_id, file_path, sort_key DESC);",
    )?;
    // 旧库里的 preview_comments 可能建表早于 012，补上作者列（幂等）
    ensure_column(conn, "preview_comments", "author_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "preview_comments", "author_name", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "preview_comments", "author_color", "TEXT NOT NULL DEFAULT '#1677ff'")?;
    ensure_column(conn, "preview_comments", "author_kind", "TEXT NOT NULL DEFAULT 'member'")?;
    ensure_column(conn, "preview_comments", "attachments_json", "TEXT NOT NULL DEFAULT '[]'")?;
    Ok(())
}

/// 补齐公开分享表：兼容旧版本回写 user_version 导致最新迁移被跳过、
/// 或迁移 DDL 已执行但版本号未落盘的情况。
fn ensure_public_shares_schema(conn: &Connection) -> Result<(), Box<dyn Error>> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS public_shares (
            project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
            file_path    TEXT NOT NULL,
            user_id      TEXT NOT NULL DEFAULT '',
            slug         TEXT NOT NULL DEFAULT '',
            url          TEXT,
            entry_path   TEXT NOT NULL DEFAULT 'index.html',
            status       TEXT NOT NULL CHECK (status IN ('active', 'stopped')),
            revision     TEXT NOT NULL DEFAULT '',
            fingerprint  TEXT NOT NULL DEFAULT '',
            version      INTEGER NOT NULL DEFAULT 0,
            published_at INTEGER NOT NULL DEFAULT 0,
            updated_at   INTEGER NOT NULL,
            PRIMARY KEY (project_id, file_path)
        );
        "#,
    )?;
    Ok(())
}

/// 补齐 015：项目 workspace_id 列、工作空间缓存表。
/// 兼容旧版本回写 user_version 导致 015 被跳过的情况；所有操作幂等。
fn ensure_workspace_schema(conn: &Connection) -> Result<(), Box<dyn Error>> {
    ensure_column(
        conn,
        "projects",
        "workspace_id",
        "TEXT NOT NULL DEFAULT 'local-personal'",
    )?;
    ensure_column(
        conn,
        "projects",
        "workspace_visibility",
        "TEXT NOT NULL DEFAULT 'personal'",
    )?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_projects_workspace
            ON projects (workspace_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS workspace_directory_cache (
            account_key    TEXT PRIMARY KEY,
            directory_json TEXT NOT NULL,
            synced_at      INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS workspace_context_cache (
            account_key  TEXT NOT NULL,
            workspace_id TEXT NOT NULL,
            context_json TEXT NOT NULL,
            synced_at    INTEGER NOT NULL,
            PRIMARY KEY (account_key, workspace_id)
        );
        CREATE TABLE IF NOT EXISTS workspace_active_state (
            account_key  TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            updated_at   INTEGER NOT NULL
        );",
    )?;
    Ok(())
}

fn apply_repair(conn: &mut Connection, version: usize) -> Result<(), Box<dyn Error>> {
    let tx = conn.transaction()?;
    ensure_project_mode(&tx)?;
    ensure_project_metadata(&tx)?;
    ensure_linked_context_schema(&tx)?;
    ensure_messages_schema(&tx)?;
    ensure_preview_comments_schema(&tx)?;
    ensure_public_shares_schema(&tx)?;
    ensure_workspace_schema(&tx)?;
    let has_violation = {
        let mut stmt = tx.prepare("PRAGMA foreign_key_check")?;
        stmt.exists([])?
    };
    if has_violation {
        return Err("schema 修复之后存在外键违规，已回滚".into());
    }
    tx.pragma_update(None, "user_version", version as i64)?;
    tx.commit()?;
    Ok(())
}

fn apply_migration(conn: &mut Connection, index: usize, sql: &str) -> Result<(), Box<dyn Error>> {
    let tx = conn.transaction()?;
    tx.execute_batch(sql)?;
    let has_violation = {
        let mut stmt = tx.prepare("PRAGMA foreign_key_check")?;
        stmt.exists([])?
    };
    if has_violation {
        return Err(format!("迁移 {:03} 之后存在外键违规，已回滚", index + 1).into());
    }
    tx.pragma_update(None, "user_version", (index + 1) as i64)?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!("mainline-storage-{tag}-{}-{nanos}", std::process::id()))
    }

    #[test]
    fn opens_database_with_wal_and_foreign_keys() {
        let dir = temp_dir("pragmas");
        let db = Database::open(&dir).unwrap();
        {
            let conn = db.connection();
            let journal: String =
                conn.pragma_query_value(None, "journal_mode", |row| row.get(0)).unwrap();
            let fk: i64 = conn.pragma_query_value(None, "foreign_keys", |row| row.get(0)).unwrap();
            assert_eq!(journal.to_lowercase(), "wal");
            assert_eq!(fk, 1);
        }
        assert!(dir.join(DB_FILE_NAME).exists());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrating_legacy_conversations_keeps_messages_and_sessions() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        // 模拟升级前的数据库：只执行到 002，且里面已有对话、消息和会话记录
        for sql in &MIGRATIONS[..2] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 2).unwrap();
        conn.execute_batch(
            "INSERT INTO conversations (id, project_id, created_at, updated_at) VALUES ('p1', 'p1', 1, 2);
             INSERT INTO messages (id, conversation_id, seq, role, agent, content, created_at)
                VALUES ('m1', 'p1', 1, 'user', NULL, 'hi', 1);
             INSERT INTO agent_sessions (conversation_id, agent, model, cwd, cli_session_id, updated_at)
                VALUES ('p1', 'claude', 'default', '/ws', 's1', 1);",
        )
        .unwrap();

        migrate(&mut conn).unwrap();

        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |row| row.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM messages"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM agent_sessions"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM conversations"), 1);
        // 对话引用的旧项目被补建为占位项目
        assert_eq!(count("SELECT COUNT(*) FROM projects WHERE id = 'p1' AND name = '历史项目'"), 1);
        assert_eq!(count("SELECT user_version FROM pragma_user_version"), LATEST_VERSION as i64);
        assert_eq!(count("SELECT foreign_keys FROM pragma_foreign_keys"), 1);
        assert!(!conn.prepare("PRAGMA foreign_key_check").unwrap().exists([]).unwrap());
    }

    #[test]
    fn migrating_legacy_projects_defaults_mode_by_generated_status() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        // 模拟 006 之前的数据库：还没有 mode 列，且里有一条已生成项目和一条草稿项目
        for sql in &MIGRATIONS[..6] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 6).unwrap();
        conn.execute_batch(
            "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
                VALUES ('p1', '已生成', 'landing', 'generated', 'desktop', 1, 2);
             INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
                VALUES ('p2', '草稿', 'landing', 'draft', 'desktop', 3, 4);",
        )
        .unwrap();

        migrate(&mut conn).unwrap();

        let mode = |id: &str| -> String {
            conn.query_row("SELECT mode FROM projects WHERE id = ?1", [id], |row| row.get(0)).unwrap()
        };
        assert_eq!(mode("p1"), "prototype");
        assert_eq!(mode("p2"), "chat");
    }

    #[test]
    fn reopening_is_idempotent() {
        let dir = temp_dir("reopen");
        drop(Database::open(&dir).unwrap());
        let db = Database::open(&dir).unwrap();
        let version: i64 = db
            .connection()
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version as usize, LATEST_VERSION);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_adds_missing_project_mode_when_version_is_already_seven() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        // 模拟历史上被其他表结构写入过 user_version = 7、但 projects 缺少 mode 列的数据库
        conn.execute_batch(
            r#"
            CREATE TABLE projects (
                id               TEXT PRIMARY KEY,
                name             TEXT NOT NULL,
                kind             TEXT NOT NULL CHECK (kind IN ('landing', 'mobile', 'slide', 'prototype')),
                status           TEXT NOT NULL CHECK (status IN ('draft', 'generated')),
                device           TEXT NOT NULL CHECK (device IN ('desktop', 'tablet', 'mobile')),
                created_at       INTEGER NOT NULL,
                updated_at       INTEGER NOT NULL,
                linked_dirs_json TEXT,
                metadata_json    TEXT
            );
            CREATE TABLE messages (
                id               TEXT PRIMARY KEY,
                conversation_id  TEXT NOT NULL,
                seq              INTEGER NOT NULL,
                role             TEXT NOT NULL,
                agent            TEXT,
                content          TEXT NOT NULL,
                created_at       INTEGER NOT NULL,
                events_json      TEXT,
                attachments_json TEXT
            );
            INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
                VALUES ('p1', '已生成', 'landing', 'generated', 'desktop', 1, 2);
            INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
                VALUES ('p2', '草稿', 'landing', 'draft', 'desktop', 3, 4);
            "#,
        )
        .unwrap();
        conn.pragma_update(None, "user_version", 7).unwrap();

        migrate(&mut conn).unwrap();

        let mode = |id: &str| -> String {
            conn.query_row("SELECT mode FROM projects WHERE id = ?1", [id], |row| row.get(0)).unwrap()
        };
        assert_eq!(mode("p1"), "prototype");
        assert_eq!(mode("p2"), "chat");
        assert_eq!(
            conn.query_row("SELECT user_version FROM pragma_user_version", [], |row| row.get::<_, i64>(0)).unwrap(),
            LATEST_VERSION as i64
        );
    }

    #[test]
    fn repair_creates_comment_schema_when_legacy_version_was_inflated() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        // 模拟旧版本（001..010 已执行，修复步骤把 user_version 多加了 1），
        // 升级后 011 评论迁移曾被 skip：没有 preview_comments 表与评论列。
        for sql in &MIGRATIONS[..MIGRATIONS.len() - 1] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", (MIGRATIONS.len() + 1) as i64).unwrap();

        migrate(&mut conn).unwrap();

        let comment_tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'preview_comments'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(comment_tables, 1);
        assert!(table_columns(&conn, "messages")
            .unwrap()
            .iter()
            .any(|name| name == "comment_attachments_json"));
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version as usize, LATEST_VERSION);
        assert_eq!(LATEST_VERSION, MIGRATIONS.len());
    }

    #[test]
    fn pending_last_migration_is_not_skipped() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        for sql in &MIGRATIONS[..MIGRATIONS.len() - 1] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", (MIGRATIONS.len() - 1) as i64).unwrap();

        migrate(&mut conn).unwrap();

        let comment_tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'preview_comments'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(comment_tables, 1);
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version as usize, LATEST_VERSION);
        // 015 / 016 也要真正落库：workspace_id 列、缓存表与 workspace_visibility 列
        let columns = table_columns(&conn, "projects").unwrap();
        assert!(columns.iter().any(|name| name == "workspace_id"));
        assert!(columns.iter().any(|name| name == "workspace_visibility"));
    }

    #[test]
    fn already_created_share_table_survives_legacy_version_downgrade() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        // 模拟：014 已执行建表，但旧版本应用启动后把 user_version 回写成了 13
        for sql in &MIGRATIONS[..MIGRATIONS.len() - 2] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", (MIGRATIONS.len() - 3) as i64).unwrap();

        migrate(&mut conn).unwrap();

        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version as usize, LATEST_VERSION);
        let shares: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'public_shares'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(shares, 1);
    }

    #[test]
    fn repair_creates_share_table_when_version_is_ahead() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        // 模拟：版本号已是最新（曾被修复步骤抬高），但 014 的表、015 与 016 的列都不存在
        for sql in &MIGRATIONS[..MIGRATIONS.len() - 3] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", LATEST_VERSION as i64).unwrap();

        migrate(&mut conn).unwrap();

        let shares: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'public_shares'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(shares, 1);
        assert!(table_columns(&conn, "projects")
            .unwrap()
            .iter()
            .any(|name| name == "workspace_id"));
        assert!(table_columns(&conn, "projects")
            .unwrap()
            .iter()
            .any(|name| name == "workspace_visibility"));
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version as usize, LATEST_VERSION);
    }
}

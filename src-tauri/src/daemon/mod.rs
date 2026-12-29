//! Mainline daemon —— 运行在 Tauri 进程内的 Rust 后端。
//!
//! 与前端通过 Tauri 命令（`invoke`）+ `Channel` 通信，不单独起 HTTP 服务、不占端口。
//!
//! 当前命令：
//! - `health` —— 健康检查
//! - `detect_agents(channel)` —— 并行探测本机所有内置代码代理 CLI，每个渠道完成即经
//!   `Channel<AgentDetection>` 推送（可用性 / 路径 / 版本 / 诊断信息）
//! - `chat(project_id, message, agent?, model?, effort?, channel)` —— 拉起本机 coding agent CLI；
//!   同一项目、同一 agent 的会话会被续传（见 `sessions` 模块）；
//!   切换 agent 时补全它缺失的历史消息（见 `history` 模块）。
//!   事件通过 `Channel<DaemonEvent>` 实时推送：start → agent* → (error) → end
//!   `agent`：`claude`（默认，Claude Code）| `codebuddy`（CodeBuddy Code）| `codex`（Codex CLI）| `grok-build`（Grok Build）| `opencode`（OpenCode）| `qoder`（Qoder CLI）| `trae-cli`（Trae CLI）| `pi`（Pi）| `qwen`（Qwen Code）| `kimi`（Kimi CLI）| `deepseek`（DeepSeek）| `deepseek-harness`（DeepSeek Harness）| `mimo`（MiMo Code）

pub(crate) mod attachments;
pub mod agent_test;
pub mod browser_sessions;
pub(crate) mod comments;
mod catalog;
pub(crate) mod file_versions;
mod acp;
mod chat_mode;
mod chat_protocol;
mod claude;
mod codebuddy;
mod codex;
mod deepseek;
mod deepseek_harness;
mod detection;
mod executables;
mod events;
mod grok;
mod kimi;
mod mimo;
mod opencode;
mod pi;
mod qoder;
mod trae_cli;
mod history;
mod live;
pub(crate) mod prototype;
pub(crate) mod export;
pub(crate) mod share;
pub(crate) mod share_plan;
mod lint_artifact;
mod prompts;
mod qwen;
mod sessions;

pub use live::LiveRuns;
pub use sessions::RunningSessions;

use std::path::PathBuf;

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::Manager;
use tauri::ipc::Channel;
use tokio_util::sync::CancellationToken;

use crate::{linked_dirs, projects, storage};
use chat_mode::ChatMode;
use lint_artifact::LintSeverity;
use events::{AgentEvent, DaemonEvent, RunResult, StoredEvent, new_run_id};
use live::Run;
use sessions::{SessionPlan, StoredSession};
use std::sync::Mutex;

pub fn health_payload() -> Value {
    json!({
        "ok": true,
        "service": "mainline-daemon",
        "version": env!("CARGO_PKG_VERSION"),
    })
}

#[tauri::command]
pub fn health() -> Value {
    health_payload()
}

/// 项目工作目录的路径（`app_data/workspaces/<项目 ID>`），不创建目录。
/// ID 会拼进路径，因此拒绝空值、路径分隔符与 `.` / `..`。
pub(crate) fn project_workspace_path(app: &tauri::AppHandle, project_id: &str) -> Result<PathBuf, String> {
    if project_id.is_empty()
        || project_id.contains(['/', '\\'])
        || project_id == "."
        || project_id == ".."
    {
        return Err(format!("非法的项目 ID：{project_id}"));
    }
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("无法定位应用数据目录：{err}"))?;
    Ok(data_dir.join("workspaces").join(project_id))
}

/// 允许 asset 协议读取某个项目目录（外部 baseDir 不在默认 $APPDATA/workspaces 作用域内）
pub(crate) fn allow_asset_scope(app: &tauri::AppHandle, path: &Path) {
    if let Err(err) = app.asset_protocol_scope().allow_directory(path, true) {
        crate::runtime_logs::error("backend", format!("allow asset scope failed ({}): {err}", path.display()));
    }
}

/// 按项目元数据解析实际工作目录：配置了 `metadata.baseDir` 时使用外部根目录，
/// 否则使用 `app_data/workspaces/<项目 ID>` 托管目录。
pub(crate) fn project_workspace_path_with_metadata(
    app: &tauri::AppHandle,
    project_id: &str,
    metadata: &projects::ProjectMetadata,
) -> Result<PathBuf, String> {
    if let Some(base_dir) = metadata.base_dir.as_deref().map(str::trim).filter(|dir| !dir.is_empty()) {
        let path = PathBuf::from(base_dir);
        let real = std::fs::canonicalize(&path)
            .map_err(|err| format!("项目目录不存在或无法访问（{base_dir}）：{err}"))?;
        if !real.is_dir() {
            return Err(format!("项目目录不是文件夹：{base_dir}"));
        }
        allow_asset_scope(app, &real);
        Ok(real)
    } else {
        project_workspace_path(app, project_id)
    }
}

/// 从数据库读取项目元数据后解析其工作目录。
pub(crate) fn project_workspace_path_for(
    app: &tauri::AppHandle,
    conn: &Connection,
    project_id: &str,
) -> Result<PathBuf, String> {
    let metadata = projects::load_metadata(conn, project_id);
    project_workspace_path_with_metadata(app, project_id, &metadata)
}

/// 项目的工作目录（按 baseDir 解析），不存在时创建。agent 的工作目录与附件都在这里。
pub(crate) fn workspace_dir_for(
    app: &tauri::AppHandle,
    conn: &Connection,
    project_id: &str,
) -> Result<PathBuf, String> {
    let workspace = project_workspace_path_for(app, conn, project_id)?;
    std::fs::create_dir_all(&workspace)
        .map_err(|err| format!("创建工作区失败（{}）：{err}", workspace.display()))?;
    Ok(workspace)
}

/// 渠道归一化：claude（默认）| codebuddy（含短别名 cbc）| codex | grok-build（含别名 grok）| opencode | qoder（含别名 qodercli）
fn resolve_agent_id(agent: Option<String>) -> Result<&'static str, String> {
    let agent_name = agent.unwrap_or_default().trim().to_ascii_lowercase();
    match agent_name.as_str() {
        "" | "claude" => Ok("claude"),
        "codebuddy" | "cbc" => Ok("codebuddy"),
        "codex" => Ok("codex"),
        "grok-build" | "grokbuild" | "grok" => Ok("grok-build"),
        "opencode" | "open-code" => Ok("opencode"),
        "qoder" | "qoder-cli" | "qodercli" => Ok("qoder"),
        "trae-cli" | "trae" | "traecli" => Ok("trae-cli"),
        "pi" => Ok("pi"),
        "qwen" | "qwen-code" | "qwencode" => Ok("qwen"),
        "kimi" | "kimi-cli" | "kimicli" => Ok("kimi"),
        "deepseek" | "deepseek-cli" | "deepseekcli" => Ok("deepseek"),
        "deepseek-harness" | "deepseekharness" | "dsh" => Ok("deepseek-harness"),
        "mimo" | "mimo-code" | "mimocode" => Ok("mimo"),
        other => Err(format!("不支持的 agent 渠道：{other}（可选：claude、codebuddy、codex、grok-build、opencode、qoder、trae-cli、pi、qwen、kimi、deepseek、deepseek-harness、mimo）")),
    }
}

/// 某个渠道可选的模型与推理强度（前端选择器的数据源）
#[tauri::command]
pub async fn agent_catalog(agent: Option<String>) -> Result<catalog::AgentCatalog, String> {
    let agent_id = resolve_agent_id(agent)?;
    Ok(catalog::load(agent_id).await)
}

/// 本机 agent CLI 探测：并行扫描所有内置渠道，每个渠道完成时经 `channel` 推送结果，
/// 返回值按内置渠道顺序排列（供非流式调用方使用）。
#[tauri::command]
pub async fn detect_agents(
    channel: Channel<detection::AgentDetection>,
) -> Result<Vec<detection::AgentDetection>, String> {
    Ok(detection::detect_all(Some(channel)).await)
}

/// 停止某个项目正在运行的 agent：取消令牌后，CLI 进程被终止，`chat` 以 `cancelled` 状态结束。
/// 返回是否确实有正在运行的任务（没有时为 `false`，前端可忽略）。
#[tauri::command]
pub fn stop_chat(running: tauri::State<'_, RunningSessions>, project_id: String) -> Result<bool, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    Ok(running.cancel_conversation(project_id) > 0)
}

/// 运行中追加指令（C-13）：把一条用户消息写进正在运行的 CLI 的 stdin，不中断当前回合。
/// 成功返回 `true`（消息已送达 CLI 并记入对话历史）；没有可写入的运行中 stdin 时返回
/// `false`，由前端回退到「停止当前回合后优先发送」。`attachments` 已保存在项目工作目录时
/// 随引导消息附上路径说明并入库。
#[tauri::command]
pub async fn steer_chat(
    app: tauri::AppHandle,
    db: tauri::State<'_, storage::Database>,
    running: tauri::State<'_, RunningSessions>,
    project_id: String,
    message: String,
    attachments: Option<Vec<attachments::Attachment>>,
    comment_attachments: Option<Vec<comments::CommentAttachment>>,
) -> Result<bool, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let message = message.trim().to_string();
    let requested = attachments.unwrap_or_default();
    let requested_comments = comments::normalize_comment_attachments(&comment_attachments.unwrap_or_default());
    if message.is_empty() && requested.is_empty() && requested_comments.is_empty() {
        return Err("message is required".to_string());
    }
    let Some(stdin_slot) = running.stdin_for(&project_id) else {
        return Ok(false);
    };
    let workspace = {
        let conn = db.connection();
        workspace_dir_for(&app, &conn, &project_id)?
    };
    let attached = attachments::existing(&workspace, &requested);
    if message.is_empty() && attached.is_empty() && requested_comments.is_empty() {
        return Err("message is required".to_string());
    }
    let outbound = format!(
        "{message}{}{}",
        attachments::prompt_hint(&attached),
        comments::prompt_hint(&requested_comments)
    );
    if !claude::steer_stdin(&stdin_slot, &outbound).await {
        return Ok(false);
    }
    // 送达后再入库（与 OpenDesign 的 /api/runs/:id/steer 一致）：记录失败不影响本轮继续运行
    let now = sessions::now_ms();
    if with_db(&db, |conn| {
        history::insert_user_message_with_comments(
            conn,
            &project_id,
            &message,
            &attached,
            &requested_comments,
            now,
        )
    })
    .is_none()
    {
        crate::runtime_logs::error("backend", "引导消息已送达但写入历史失败");
    }
    Ok(true)
}

/// 打开某个项目的对话：返回全部消息（按时间顺序），并接管正在进行的回合（C-09 断线重连）。
///
/// `liveEvents` 是进行中回合已经发出的事件，前端先按顺序回放它们；之后的事件经由 `channel` 实时推送。
/// 当前每个项目只有一条对话，对话 ID 与项目 ID 相同（与 `chat` 命令保持一致）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedChat {
    messages: Vec<history::HistoryMessage>,
    live_events: Vec<DaemonEvent>,
    live: bool,
}

#[tauri::command]
pub fn open_chat(
    db: tauri::State<'_, storage::Database>,
    live: tauri::State<'_, LiveRuns>,
    project_id: String,
    channel: Channel<DaemonEvent>,
) -> Result<OpenedChat, String> {
    let project_id = sessions::validate_id(project_id.trim())?;
    let attached = live.attach(project_id, channel, || {
        let conn = db.connection();
        history::load_all(&conn, project_id).map_err(|err| format!("读取消息失败：{err}"))
    });
    Ok(OpenedChat {
        messages: attached.value?,
        live_events: attached.events,
        live: attached.live,
    })
}

// Tauri 命令的参数由前端 invoke 决定，参数较多是协议本身的要求
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn chat(
    app: tauri::AppHandle,
    db: tauri::State<'_, storage::Database>,
    running: tauri::State<'_, RunningSessions>,
    live: tauri::State<'_, LiveRuns>,
    project_id: String,
    message: String,
    agent: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    channel: Channel<DaemonEvent>,
    retry: Option<bool>,
    retry_failed_seq: Option<i64>,
    attachments: Option<Vec<attachments::Attachment>>,
    comment_attachments: Option<Vec<comments::CommentAttachment>>,
    mode: Option<String>,
    instructions: Option<String>,
) -> Result<Value, String> {
    let message = message.trim();
    let retry = retry.unwrap_or(false);
    // 重试发送失败的用户消息（C-45）：沿用库里已有的那一条，不清除不重复写入
    let retry_failed_seq = retry_failed_seq.filter(|seq| *seq > 0);
    let requested = attachments.unwrap_or_default();
    let requested_comments = comments::normalize_comment_attachments(&comment_attachments.unwrap_or_default());
    // 发送模式：未知值在启动 CLI 前拒绝
    let mode = chat_mode::parse(mode.as_deref())?;
    // 允许只发附件 / 评论不写文字；重试时消息内容沿用库里的记录
    if message.is_empty() && requested.is_empty() && requested_comments.is_empty() && !retry && retry_failed_seq.is_none() {
        return Err("message is required".to_string());
    }
    // 项目 ID 会参与工作目录路径拼接，先做校验
    let project_id = sessions::validate_id(project_id.trim())?.to_string();

    let agent_id = resolve_agent_id(agent)?;
    // 模型 / 推理强度必须在该渠道的目录内，否则在启动 CLI 前拒绝
    let mut extra_args = catalog::cli_args(agent_id, model.as_deref(), effort.as_deref()).await?;
    // 会话身份里的模型：未指定时记为 "default"，与前端约定一致
    let model_key = model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or("default")
        .to_string();

    // 当前每个项目只有一条对话，对话 ID 临时等于项目 ID
    let conversation_id = project_id.as_str();

    // 按项目隔离的工作目录：同一项目的会话才能续传；项目设置 baseDir 时以外部目录为准
    let (workspace, metadata) = {
        let conn = db.connection();
        let workspace = workspace_dir_for(&app, &conn, &project_id)?;
        let metadata = projects::load_metadata(&conn, &project_id);
        (workspace, metadata)
    };
    let web_clone = prompts::is_web_clone(&metadata);
    // 网站复刻：物化 web-clone 技能到 `.mainline/skills/web-clone/`；
    // 其它原型模式：把两套只读模板物化到 `.mainline/templates/`（隐藏目录，不进入产物 diff）
    if web_clone {
        prompts::stage_web_clone_skill(&workspace)?;
    } else if mode == ChatMode::Prototype {
        prompts::stage_templates(&workspace)?;
    }
    // 浏览器会话代理：登记工作区对应的项目，供 CLI 子进程注入 OD_DAEMON_URL / OD_PROJECT_ID
    browser_sessions::register_workspace(&workspace, &project_id);
    // 下一轮原型对话前检查上一条产物：存在 P0 问题时把 `<artifact-lint>` 提醒附给本轮 agent；
    // 网站复刻以真实站点保真为准，不套用通用原型 lint
    let lint_hint = if mode == ChatMode::Prototype && !web_clone {
        lint_feedback_hint(&workspace)
    } else {
        String::new()
    };
    let cwd_key = workspace.display().to_string();
    eprintln!("[mainline-daemon] chat workspace: {cwd_key} (agent={agent_id})");

    // 同一 (对话, agent) 同时只允许一个进程运行，lease 在函数结束时释放
    let lease = running
        .try_acquire(conversation_id, agent_id)
        .ok_or_else(|| "该项目的 agent 正在运行，请稍后再试".to_string())?;
    // 用户点击停止时会取消这个令牌，CLI 进程随之终止
    let cancel = lease.token();
    // 运行中引导（C-13）：把本轮 CLI 的 stdin 槽位登记到占用表，供 steer_chat 写入
    let stdin_slot = claude::shared_stdin();
    lease.set_stdin(stdin_slot.clone());

    // 读取会话记录。数据库失败不影响对话本身，降级为新会话并记录日志。
    let now = sessions::now_ms();
    let (stored, linked, linked_contexts) = {
        let conn = db.connection();
        if let Err(err) = sessions::ensure_conversation(&conn, conversation_id, &project_id, now) {
            crate::runtime_logs::error("backend", format!("ensure_conversation failed: {err}"));
        }
        let stored = match sessions::load_session(&conn, conversation_id, agent_id) {
            Ok(stored) => stored,
            Err(err) => {
                crate::runtime_logs::error("backend", format!("load_session failed: {err}"));
                None
            }
        };
        // 项目的本地工作目录：每轮重新校验，经 `--add-dir` 挂载，并把上下文放进本轮指令
        let (dirs, contexts) = projects::load_linked_state(&conn, &project_id);
        (stored, dirs, contexts)
    };
    // 挂载参数放在 CLI 固定参数之后、模型参数之后；续传与新会话都会带上
    extra_args.extend(linked_dirs::add_dir_args(&linked));
    let linked_hint = linked_dirs::workspace_context_hint(&linked_contexts, &linked);
    // 附件：发送前重新校验（仍在工作目录内且文件存在）；重试时由下方从库里读取原消息的附件
    let reuse_user_row = retry || retry_failed_seq.is_some();
    let attached = if reuse_user_row { Vec::new() } else { attachments::existing(&workspace, &requested) };
    if !reuse_user_row && message.is_empty() && attached.is_empty() && requested_comments.is_empty() {
        return Err("message is required".to_string());
    }
    let mut plan = sessions::plan_session(
        stored.as_ref(),
        &model_key,
        &cwd_key,
        sessions::fresh_session_id(),
    );
    eprintln!(
        "[mainline-daemon] session plan: {} ({})",
        match &plan {
            SessionPlan::Resume(_) => "resume",
            SessionPlan::New(_) => "new",
        },
        plan.id()
    );

    // 先记录用户消息，再计算本 agent 需要补看的历史（不含本条消息）。
    // 续传时从游标之后开始；新会话没有上下文，从头补全。
    // 重试：用户消息已经在库里（上一轮失败时写入），这里不再写一遍，只复用它的序号。
    // 写入用户消息与登记进行中的回合在同一把锁里完成：页面随时打开都能看到一致的状态。
    let (user_seq, run) = live.start(conversation_id, channel, || {
        if let Some(seq) = retry_failed_seq {
            let cleared = with_db(&db, |conn| {
                history::clear_failed_user_message(conn, conversation_id, seq)
            });
            if cleared != Some(true) {
                return Err("没有可以重试的失败发送".to_string());
            }
            Ok(Some(seq))
        } else if retry {
            let seq = with_db(&db, |conn| history::retry_target_seq(conn, conversation_id, message)).flatten();
            if seq.is_none() {
                return Err("没有可以重试的失败回合".to_string());
            }
            Ok(seq)
        } else {
            Ok(with_db(&db, |conn| {
                history::insert_user_message_with_comments(
                    conn,
                    conversation_id,
                    message,
                    &attached,
                    &requested_comments,
                    sessions::now_ms(),
                )
            }))
        }
    })?;
    // 本轮附件与评论：新消息用刚校验过的列表；重试沿用库里该条用户消息的附件与评论
    let attached = match (reuse_user_row, user_seq) {
        (true, Some(seq)) => with_db(&db, |conn| history::attachments_at(conn, conversation_id, seq)).unwrap_or_default(),
        _ => attached,
    };
    let comment_attachments = match (reuse_user_row, user_seq) {
        (true, Some(seq)) => with_db(&db, |conn| history::comment_attachments_at(conn, conversation_id, seq))
            .map(|items| comments::normalize_comment_attachments(&items))
            .unwrap_or_default(),
        _ => requested_comments,
    };
    let attachment_hint = format!(
        "{}{}",
        attachments::prompt_hint(&attached),
        comments::prompt_hint(&comment_attachments)
    );
    let mut base = history_base(&plan, stored.as_ref());
    let mut prompt = build_prompt_for(&db, conversation_id, base, user_seq, message);

    let run_id = new_run_id();
    run.send(DaemonEvent::Start {
        run_id,
        agent: agent_id.to_string(),
        cwd: cwd_key.clone(),
    });

    let saw_text = AtomicBool::new(false);
    let recorded = Mutex::new(Vec::<StoredEvent>::new());
    // 稳定的系统提示词：普通对话只用 UI 协议；原型模式追加裁剪资产、模板指引与 Craft 规则；
    // 网站复刻跳过设计系统与 Craft，注入 web-clone 任务档案、技能与版权护栏；
    // 用户设置的全局规则（来自设置弹窗）位于设计系统与技能/Craft 之前
    let active_design_system = {
        let conn = db.connection();
        if mode == ChatMode::Prototype && !web_clone {
            crate::design_systems::load_active_design_system(&app, &conn, &metadata)
        } else {
            None
        }
    };
    let system_prompt = prompts::system_prompt_with_project_design_system(
        mode,
        instructions.as_deref(),
        &metadata,
        active_design_system.as_ref(),
    );
    // 本轮的完成标记 key：每轮不同，用来区分正文里真正的标记
    let turn_key = chat_protocol::new_turn_key();
    // 原型规划轮的生产就绪标记 key（普通对话不需要）
    let ready_key = (mode == ChatMode::Prototype).then(chat_protocol::new_turn_key);
    let mut result = run_agent(
        agent_id,
        &prompt,
        &workspace,
        &plan,
        &extra_args,
        &system_prompt,
        &stdin_slot,
        &run,
        &saw_text,
        &recorded,
        &cancel,
        &turn_key,
        ready_key.as_deref(),
        &linked_hint,
        &attachment_hint,
        &lint_hint,
    )
    .await;

    // 续传失败且没有任何文字输出：清除记录，用新会话重试一次（只重试一次）
    if matches!(plan, SessionPlan::Resume(_)) && result.is_err() && !saw_text.load(Ordering::Relaxed) {
        crate::runtime_logs::warn("backend", "resume failed, retrying with a new session");
        with_db(&db, |conn| sessions::clear_session(conn, conversation_id, agent_id));
        plan = SessionPlan::New(sessions::fresh_session_id());
        // 新会话必须从头补全上下文，否则它只会看到游标之后的内容
        base = 0;
        prompt = build_prompt_for(&db, conversation_id, base, user_seq, message);
        // 失败那次的事件已经在界面上显示过，这里只保留重试产生的事件
        if let Ok(mut list) = recorded.lock() {
            list.clear();
        }
        result = run_agent(
            agent_id,
            &prompt,
            &workspace,
            &plan,
            &extra_args,
            &system_prompt,
            &stdin_slot,
            &run,
            &saw_text,
            &recorded,
            &cancel,
            &turn_key,
            ready_key.as_deref(),
            &linked_hint,
            &attachment_hint,
            &lint_hint,
        )
        .await;
    }

    // 原型两轮机制：规划轮成功且发出了生产就绪标记时，自动续跑生产轮
    let result = match result {
        Ok((mut out, production_ready)) => {
            if mode == ChatMode::Prototype && production_ready && !out.cancelled {
                if cancel.is_cancelled() {
                    // 用户在规划轮刚结束时点了停止：不启动生产轮，按已停止处理
                    out.cancelled = true;
                    Ok(out)
                } else {
                    emit_recorded(
                        &run,
                        &recorded,
                        AgentEvent::Phase { phase: "production".to_string() },
                    );
                    let planning_session = out
                        .session_id
                        .clone()
                        .unwrap_or_else(|| plan.id().to_string());
                    let production_plan = SessionPlan::Resume(planning_session);
                    let production_turn_key = chat_protocol::new_turn_key();
                    let production_instruction = if web_clone {
                        prompts::WEB_CLONE_PRODUCTION_TURN_INSTRUCTION
                    } else {
                        prompts::PRODUCTION_TURN_INSTRUCTION
                    };
                    let second = run_agent(
                        agent_id,
                        production_instruction,
                        &workspace,
                        &production_plan,
                        &extra_args,
                        &system_prompt,
                        &stdin_slot,
                        &run,
                        &saw_text,
                        &recorded,
                        &cancel,
                        &production_turn_key,
                        None,
                        &linked_hint,
                        &attachment_hint,
                        &lint_hint,
                    )
                    .await;
                    match second {
                        Ok((production_out, _)) => Ok(combine_rounds(out, production_out)),
                        Err(err) => Err(err),
                    }
                }
            } else {
                Ok(out)
            }
        }
        Err(err) => Err(err),
    };
    let mut collected = recorded.into_inner().unwrap_or_default();

    match result {
        Ok(out) => {
            // 原型轮次成功结束：给本轮写出的 index.html 拍一份版本快照（内容未变时自动跳过）。
            // 快照失败不影响本轮结果，只记录日志。
            if mode == ChatMode::Prototype && !out.cancelled {
                let prompt = (!message.is_empty()).then_some(message);
                if let Err(err) = file_versions::snapshot_ai(&workspace, prompt) {
                    crate::runtime_logs::warn("backend", format!("snapshot prototype version failed: {err}"));
                }
            }
            let status = if out.cancelled { "cancelled" } else { "succeeded" };
            // 被停止且已有输出：记录停止标记，重新打开后壳头仍显示「已停止」。
            // 没有任何输出时不记录（与未记录的回合一致，用户消息留给下一轮补全）。
            if out.cancelled && (!out.content.trim().is_empty() || events::has_structured_events(&collected)) {
                collected.push(StoredEvent::Stopped);
            }
            // 有内容（被停止时为已生成的部分内容）或有工具调用才写入历史并推进游标；
            // 两者都没有时不推进，用户消息留在库里，下一轮会补给该 agent
            // 写入回复与结束事件在同一把锁里完成（见 `live` 模块）
            run.finish(
                || {
                    if !out.content.trim().is_empty() || events::has_structured_events(&collected) {
                        // 含工具调用的回复保存有序事件，重启后才能还原工具行
                        let events_json = if events::has_structured_events(&collected) {
                            serde_json::to_string(&collected).ok()
                        } else {
                            None
                        };
                        // 优先使用 CLI 报告的会话 ID：它才是真正落盘的会话；缺失时回落到本轮计划中的 ID
                        let cli_session_id = out
                            .session_id
                            .clone()
                            .unwrap_or_else(|| plan.id().to_string());
                        let record = StoredSession {
                            cli_session_id,
                            model: model_key,
                            cwd: cwd_key,
                            // 游标在 record_reply 中推进到本条回复的序号
                            last_seq: 0,
                        };
                        with_db(&db, |conn| {
                            history::record_reply(
                                conn,
                                conversation_id,
                                agent_id,
                                &out.content,
                                events_json.as_deref(),
                                record,
                                sessions::now_ms(),
                            )
                        })
                    } else {
                        None
                    }
                },
                |reply_seq| {
                    vec![DaemonEvent::End {
                        status: status.to_string(),
                        code: out.code,
                        artifact_paths: out.artifact_paths.clone(),
                        reply_seq,
                    }]
                },
            );
            Ok(json!({
                "content": out.content,
                "agent": agent_id,
                "status": status,
                "artifactPaths": out.artifact_paths,
            }))
        }
        Err(message) => {
            // 失败也留下记录：已收到的过程与失败原因一起保存，重启后仍能看到错误卡片并重试。
            // 不推进游标，因此下一轮补全历史时仍会带上这条用户消息。
            let mut failure = collected;
            failure.push(StoredEvent::Error { message: message.clone() });
            // 运行期失败：error + end 走事件流作为唯一事实来源；invoke 本身正常 resolve，
            // 避免“事件还没到、invoke 先 reject”造成前端重复写错误气泡。
            run.finish(
                || {
                    if let Ok(json) = serde_json::to_string(&failure) {
                        with_db(&db, |conn| {
                            history::record_failure(conn, conversation_id, agent_id, &json, sessions::now_ms())
                        });
                    }
                    None
                },
                |_| {
                    vec![
                        DaemonEvent::Error { message },
                        DaemonEvent::End {
                            status: "failed".to_string(),
                            code: None,
                            artifact_paths: Vec::new(),
                            reply_seq: None,
                        },
                    ]
                },
            );
            Ok(json!({
                "content": "",
                "agent": agent_id,
                "status": "failed",
                "artifactPaths": [],
            }))
        }
    }
}

/// 记录一条在启动回合前发送失败的用户消息（C-45）。
/// 返回消息在对话里的序号；重试发送失败时传入 `seq` 更新同一条记录的原因。
#[tauri::command]
pub fn record_failed_send(
    db: tauri::State<'_, storage::Database>,
    project_id: String,
    message: String,
    error: String,
    attachments: Option<Vec<attachments::Attachment>>,
    comment_attachments: Option<Vec<comments::CommentAttachment>>,
    seq: Option<i64>,
) -> Result<i64, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let message = message.trim().to_string();
    let error = error.trim().to_string();
    let attached = attachments.unwrap_or_default();
    let comment_attachments = comments::normalize_comment_attachments(&comment_attachments.unwrap_or_default());
    if message.is_empty() && attached.is_empty() && comment_attachments.is_empty() {
        return Err("message is required".to_string());
    }
    let now = sessions::now_ms();
    let conn = db.connection();
    if let Some(seq) = seq.filter(|seq| *seq > 0) {
        let updated = history::update_failed_send_error(&conn, &project_id, seq, &error)
            .map_err(|err| format!("记录发送失败消息失败：{err}"))?;
        if updated {
            return Ok(seq);
        }
    }
    sessions::ensure_conversation(&conn, &project_id, &project_id, now)
        .map_err(|err| format!("记录发送失败消息失败：{err}"))?;
    history::insert_failed_user_message_with_comments(
        &conn,
        &project_id,
        &message,
        &attached,
        &comment_attachments,
        &error,
        now,
    )
    .map_err(|err| format!("记录发送失败消息失败：{err}"))
}

/// 保存或清除助手回复完成行的赞 / 踩反馈（C-19）。
#[tauri::command]
pub fn set_message_feedback(
    db: tauri::State<'_, storage::Database>,
    project_id: String,
    seq: i64,
    feedback: Option<history::MessageFeedback>,
) -> Result<(), String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    if seq <= 0 {
        return Err("消息序号不合法".to_string());
    }
    if let Some(feedback) = &feedback {
        if feedback.rating != "positive" && feedback.rating != "negative" {
            return Err("反馈类型不合法".to_string());
        }
        if feedback.reason_codes.len() > 16 {
            return Err("反馈原因过多".to_string());
        }
        if feedback.custom_reason.as_ref().is_some_and(|text| text.chars().count() > 2000) {
            return Err("反馈补充说明过长".to_string());
        }
    }
    let conn = db.connection();
    let changed = history::set_feedback(&conn, &project_id, seq, feedback.as_ref())
        .map_err(|err| format!("保存反馈失败：{err}"))?;
    if !changed {
        return Err("未找到对应的助手回复".to_string());
    }
    Ok(())
}

/// 生成下一轮的原型 lint 提醒：只有在工作区已有 HTML 且存在 P0 问题时
/// 才返回 `<artifact-lint>` 块，避免把 P1/P2 建议反复塞进提示词。
fn lint_feedback_hint(workspace: &Path) -> String {
    let report = match lint_artifact::lint_workspace(workspace) {
        Ok(Some(report)) => report,
        _ => return String::new(),
    };
    if !report.findings.iter().any(|f| f.severity == LintSeverity::P0) {
        return String::new();
    }
    format!("\n\n{}", report.agent_message)
}

/// 启动一次 CLI 调用，并把事件实时推给前端；同时记录是否已经输出过文字。
/// 返回本轮结果，以及（原型规划轮）是否看到了生产就绪标记。
// 参数较多是为了把一次运行所需的上下文直接传入，与 `chat` 的理由相同
#[allow(clippy::too_many_arguments)]
async fn run_agent(
    agent_id: &str,
    message: &str,
    workspace: &Path,
    plan: &SessionPlan,
    extra_args: &[String],
    system_prompt: &str,
    stdin_slot: &claude::SharedStdin,
    run: &Run<'_>,
    saw_text: &AtomicBool,
    recorded: &Mutex<Vec<StoredEvent>>,
    cancel: &CancellationToken,
    turn_key: &str,
    production_key: Option<&str>,
    linked_hint: &str,
    attachment_hint: &str,
    lint_hint: &str,
) -> Result<(RunResult, bool), String> {
    // 每轮的指令段：工作目录说明在前（与 OpenDesign 一致，位于用户请求之前），
    // 然后是用户消息，附件列表紧随其后（与 OpenDesign 的 `projectAttachmentReferences` 位置一致），
    // 最后是本轮的完成标记指令与（原型规划轮的）生产就绪指令。
    // 稳定的系统提示词已经通过 `--append-system-prompt` 传入。
    let mut protocol = chat_protocol::turn_instruction(turn_key);
    if let Some(key) = production_key {
        protocol.push_str("\n\n");
        protocol.push_str(&chat_protocol::production_instruction(key));
    }
    let message = format!("{linked_hint}{message}{attachment_hint}{lint_hint}\n\n{protocol}");
    // 扫描器：剥掉正文里的完成标记与生产就绪标记，并在第一次看到完成标记时发出 Done 分界
    let scanner = Mutex::new(chat_protocol::DoneScanner::with_ready(turn_key, production_key));

    // 解析出的每个 AgentEvent 先过扫描器，再推送；记录与推送都走 `deliver`
    let deliver = |event: AgentEvent| {
        if matches!(event, AgentEvent::TextDelta { .. }) {
            saw_text.store(true, Ordering::Relaxed);
        }
        emit_recorded(run, recorded, event);
    };
    let emit = |event: AgentEvent| match event {
        AgentEvent::TextDelta { delta } => {
            let out = scanner.lock().map(|mut s| s.feed(&delta)).unwrap_or_default();
            for ev in out {
                deliver(ev);
            }
        }
        other => deliver(other),
    };

    let mut result = match agent_id {
        "codebuddy" => {
            codebuddy::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                stdin_slot,
                &emit,
                cancel,
            )
            .await
        }
        "codex" => {
            codex::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "grok-build" => {
            grok::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "opencode" => {
            opencode::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "qoder" => {
            qoder::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "trae-cli" => {
            trae_cli::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "kimi" => {
            kimi::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "pi" => {
            pi::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "qwen" => {
            qwen::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "mimo" => {
            mimo::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "deepseek" => {
            deepseek::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        "deepseek-harness" => {
            deepseek_harness::run_stream(
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                &emit,
                cancel,
            )
            .await
        }
        _ => {
            claude::run_stream(
                &claude::claude_bin(),
                &message,
                workspace,
                plan,
                extra_args,
                system_prompt,
                stdin_slot,
                &emit,
                cancel,
            )
            .await
        }
    };

    // 流结束：把扫描器里还没发出的文字补发出去
    let rest = scanner.lock().map(|mut s| s.finish()).unwrap_or_default();
    for ev in rest {
        deliver(ev);
    }
    let mut production_ready = scanner.lock().map(|s| s.production_ready()).unwrap_or(false);
    // 返回值与存库内容里不保留标记；若 CLI 没有流式增量（只有整段文本），也从原始结果里补判生产标记
    if let Ok(out) = result.as_mut() {
        if let Some(key) = production_key {
            if out.content.contains(&chat_protocol::production_marker(key)) {
                production_ready = true;
            }
        }
        out.content = chat_protocol::strip_protocol_markers(&out.content, turn_key, production_key);
    }
    result.map(|out| (out, production_ready))
}

/// 记录并推送一个事件（不经过文本扫描器，例如两轮之间的 Phase 分界）。
fn emit_recorded(run: &Run<'_>, recorded: &Mutex<Vec<StoredEvent>>, event: AgentEvent) {
    if let Ok(mut list) = recorded.lock() {
        events::record_event(&mut list, &event, sessions::now_ms());
    }
    run.send(DaemonEvent::Agent(event));
}

/// 合并规划轮与生产轮的结果：内容按顺序拼接（规划计划在前、最终交付说明在后），
/// 产物路径去重合并，会话 ID 优先取生产轮。
fn combine_rounds(planning: RunResult, production: RunResult) -> RunResult {
    let mut content = String::new();
    if !planning.content.trim().is_empty() {
        content.push_str(planning.content.trim_end());
    }
    if !production.content.trim().is_empty() {
        if !content.is_empty() {
            content.push_str("\n\n");
        }
        content.push_str(&production.content);
    }
    let mut artifact_paths = planning.artifact_paths;
    artifact_paths.extend(production.artifact_paths);
    artifact_paths.sort();
    artifact_paths.dedup();
    RunResult {
        content,
        artifact_paths,
        code: production.code,
        session_id: production.session_id.or(planning.session_id),
        cancelled: planning.cancelled || production.cancelled,
    }
}

/// 本轮补全历史的起点：续传从 agent 的游标开始，新会话从头补全。
fn history_base(plan: &SessionPlan, stored: Option<&StoredSession>) -> i64 {
    match (plan, stored) {
        (SessionPlan::Resume(_), Some(s)) => s.last_seq,
        _ => 0,
    }
}

/// 拼装本轮提示词：补全 `(base, user_seq)` 之间的历史，再接上当前消息。
/// 用户消息写入失败时没有序号，此时退化为只发送当前消息。
fn build_prompt_for(
    db: &storage::Database,
    conversation_id: &str,
    base: i64,
    user_seq: Option<i64>,
    message: &str,
) -> String {
    let Some(upto) = user_seq else {
        return message.to_string();
    };
    let past = with_db(db, |conn| history::load_between(conn, conversation_id, base, upto)).unwrap_or_default();
    history::build_prompt(&past, message)
}

/// 在数据库连接上执行一次操作；失败只记录日志，返回 `None`。
/// 调用方应保证不在持有 guard 期间跨 `.await`。
fn with_db<T>(
    db: &storage::Database,
    f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>,
) -> Option<T> {
    let mut conn = db.connection();
    match f(&mut conn) {
        Ok(value) => Some(value),
        Err(err) => {
            crate::runtime_logs::error("backend", format!("sqlite: {err}"));
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(content: &str, artifacts: &[&str], session: Option<&str>, cancelled: bool) -> RunResult {
        RunResult {
            content: content.to_string(),
            artifact_paths: artifacts.iter().map(|p| p.to_string()).collect(),
            code: Some(0),
            session_id: session.map(str::to_string),
            cancelled,
        }
    }

    #[test]
    fn combine_rounds_keeps_plan_before_delivery_and_merges_artifacts() {
        let combined = combine_rounds(
            result("规划计划\n", &["a.html"], Some("s-plan"), false),
            result("已完成。", &["index.html", "a.html"], Some("s-prod"), false),
        );
        assert_eq!(combined.content, "规划计划\n\n已完成。");
        assert_eq!(combined.artifact_paths, vec!["a.html".to_string(), "index.html".to_string()]);
        assert_eq!(combined.session_id.as_deref(), Some("s-prod"));
        assert!(!combined.cancelled);
    }

    #[test]
    fn lint_feedback_hint_only_fires_for_p0_findings() {
        let dir = std::env::temp_dir().join(format!("mainline-lint-hint-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        // 还没有 index.html：不追加任何提醒
        assert!(lint_feedback_hint(&dir).is_empty());

        // 干净产物：不提醒
        std::fs::write(dir.join("index.html"), "<section data-od-id=\"a\"><h1>Hi</h1></section>").unwrap();
        assert!(lint_feedback_hint(&dir).is_empty());

        // 只有 P1/P2：不自动回灌，留给 UI 展示
        std::fs::write(
            dir.join("index.html"),
            r#"<section><img src="https://placehold.co/10x10" alt=""></section>"#,
        )
        .unwrap();
        assert!(lint_feedback_hint(&dir).is_empty());

        // 含 P0：附上 <artifact-lint> 块供下一轮自纠
        std::fs::write(
            dir.join("index.html"),
            r#"<div style="background: linear-gradient(90deg, #8b5cf6, #ec4899)">Hi</div>"#,
        )
        .unwrap();
        let hint = lint_feedback_hint(&dir);
        assert!(hint.contains("<artifact-lint>"));
        assert!(hint.contains("purple-gradient"));
        assert!(hint.contains("P0 (must fix)"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn combine_rounds_handles_missing_content_and_cancellation() {
        let combined = combine_rounds(
            result("计划", &[], Some("s-plan"), false),
            result("  ", &["index.html"], None, true),
        );
        assert_eq!(combined.content, "计划");
        assert_eq!(combined.artifact_paths, vec!["index.html".to_string()]);
        // 生产轮没报告会话 ID 时回落到规划轮的
        assert_eq!(combined.session_id.as_deref(), Some("s-plan"));
        assert!(combined.cancelled);
    }
}

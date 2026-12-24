//! 原型预览注释（Comment）：持久化、保存 / 删除命令，以及随消息发送的评论上下文。
//!
//! 对齐 OpenDesign 的 `preview_comments`：评论按项目 + 文件保存，带永久图钉编号
//! `pin_seq` 与排序键 `sort_key`；编辑保留编号与排序键并回到 `open` 状态。
//! 发送给 agent 时，评论会渲染成 `<attached-preview-comments>` 硬范围约束。

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::sessions;
use crate::storage::Database;

const COMMENT_STATUSES: &[&str] = &["open", "attached", "applying", "needs_review", "resolved", "failed"];
const STYLE_KEYS: &[&str] = &[
    "color",
    "backgroundColor",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "textAlign",
    "fontFamily",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderRadius",
];
const MAX_COMMENT_ITEMS: usize = 32;
const MAX_COMMENT_ATTACHMENTS: usize = 8;
const MAX_TEXT_CHARS: usize = 2000;
const MAX_SELECTOR_CHARS: usize = 2000;

/// 评论图片附件：文件已保存在项目工作目录内，这里只记相对路径与展示名。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCommentAttachment {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommentPosition {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl CommentPosition {
    fn sanitized(self) -> Self {
        fn value(raw: f64) -> f64 {
            if raw.is_finite() {
                raw.clamp(-100_000.0, 100_000.0)
            } else {
                0.0
            }
        }
        Self {
            x: value(self.x),
            y: value(self.y),
            width: value(self.width).max(0.0),
            height: value(self.height).max(0.0),
        }
    }
}

/// 一条持久化在本地库里的原型注释。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewComment {
    pub id: String,
    pub file_path: String,
    pub element_id: String,
    pub selector: String,
    pub label: String,
    /// 目标元素当时的文本摘要
    #[serde(default)]
    pub text: String,
    /// 用户写的评论正文
    #[serde(default)]
    pub note: String,
    pub position: CommentPosition,
    #[serde(default)]
    pub html_hint: String,
    #[serde(default)]
    pub style: BTreeMap<String, String>,
    pub status: String,
    pub pin_seq: i64,
    pub sort_key: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// 作者快照（本地用户档案）；旧评论可能为空
    pub author_id: String,
    pub author_name: String,
    pub author_color: String,
    /// 作者类型，对齐 OpenDesign 的 `authorKind`：`member`（本地 / 团队成员）或 `user`（分享页外部作者）
    pub author_kind: String,
    /// 评论附带图片（项目工作目录内相对路径）
    #[serde(default)]
    pub attachments: Vec<PreviewCommentAttachment>,
}

/// 本地用户档案：保存评论时由后端写入作者快照，不信任客户端提交的已有作者。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalCommentAuthor {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub kind: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCommentInput {
    #[serde(default)]
    pub id: Option<String>,
    pub file_path: String,
    pub element_id: String,
    pub selector: String,
    pub label: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub note: String,
    pub position: CommentPosition,
    #[serde(default)]
    pub html_hint: String,
    #[serde(default)]
    pub style: BTreeMap<String, String>,
    #[serde(default)]
    pub status: Option<String>,
    /// 编辑时省略表示保留原附件；新建时即图片列表。注意：新建为空数组与省略等价。
    #[serde(default)]
    pub attachments: Option<Vec<PreviewCommentAttachment>>,
}

/// 随用户消息发送的评论上下文（只包含定位与评论，不依赖数据库）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommentAttachment {
    pub id: String,
    #[serde(default)]
    pub order: Option<u32>,
    pub file_path: String,
    pub element_id: String,
    pub selector: String,
    pub label: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub current_text: String,
    #[serde(default)]
    pub page_position: Option<CommentPosition>,
    #[serde(default)]
    pub html_hint: String,
    #[serde(default)]
    pub style: BTreeMap<String, String>,
    #[serde(default)]
    pub source: Option<String>,
    /// 随评论一起发送的图片附件（对话侧会转成普通 ChatAttachment）
    #[serde(default)]
    pub image_attachments: Vec<PreviewCommentAttachment>,
    /// 标记（Draw / Mark）视觉注释：`visual` 表示截图 / 画面区域标记，默认 `element`
    #[serde(default)]
    pub selection_kind: Option<String>,
    /// 合成截图在项目工作目录内的相对路径（仅 visual）
    #[serde(default)]
    pub screenshot_path: Option<String>,
    /// 标记类型：`click` / `stroke` / `click+stroke`（仅 visual）
    #[serde(default)]
    pub mark_kind: Option<String>,
    /// 视觉标记的修改范围说明（仅 visual）
    #[serde(default)]
    pub intent: Option<String>,
    /// `query` 表示评论正文已作为任务正文发送，不再重复输出 comment
    #[serde(default)]
    pub comment_context: Option<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn sanitize_style(style: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    style
        .iter()
        .filter(|(key, _)| STYLE_KEYS.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.chars().take(160).collect()))
        .collect()
}

fn clip(value: &str, max_chars: usize) -> String {
    value.trim().chars().take(max_chars).collect()
}

fn compact_string(value: &str, max_chars: usize) -> String {
    let collapsed = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > max_chars {
        let mut out: String = collapsed.chars().take(max_chars.saturating_sub(3)).collect();
        out.push_str("...");
        out
    } else {
        collapsed
    }
}

fn normalize_visual_mark_kind(value: Option<&str>) -> &'static str {
    match value.map(str::trim) {
        Some("click") => "click",
        Some("click+stroke") => "click+stroke",
        _ => "stroke",
    }
}

fn visual_annotation_intent(mark_kind: &str) -> &'static str {
    if mark_kind == "click" {
        "The screenshot has a blue focus box around the picked element; modify that picked part first."
    } else if mark_kind == "click+stroke" {
        "The screenshot has a blue focus box and red strokes; together they identify the part the user wants changed."
    } else {
        "The screenshot has red strokes that identify the visual region the user wants changed."
    }
}

fn visual_annotation_intent_without_screenshot() -> &'static str {
    "The user marked a region of the live preview; no screenshot was captured, so locate the region using file, position, and currentText."
}

fn image_only_comment_fallback(count: usize) -> String {
    if count == 0 {
        String::new()
    } else if count > 1 {
        format!("Use the {count} attached images as the comment reference.")
    } else {
        "Use the attached image as the comment reference.".to_string()
    }
}

fn valid_status(status: &str) -> bool {
    COMMENT_STATUSES.contains(&status)
}

const DEFAULT_AUTHOR_NAME: &str = "本地用户";
const DEFAULT_AUTHOR_COLOR: &str = "#1677ff";
const AUTHOR_KINDS: &[&str] = &["member", "user"];

fn sanitize_author(author: Option<&LocalCommentAuthor>) -> (String, String, String, String) {
    let Some(author) = author else {
        return (
            String::new(),
            DEFAULT_AUTHOR_NAME.to_string(),
            DEFAULT_AUTHOR_COLOR.to_string(),
            "member".to_string(),
        );
    };
    let id = clip(&author.id, 128);
    let name = {
        let name = clip(&author.name, 64);
        if name.is_empty() {
            DEFAULT_AUTHOR_NAME.to_string()
        } else {
            name
        }
    };
    let color = {
        let color = clip(&author.color, 32);
        if color.is_empty() {
            DEFAULT_AUTHOR_COLOR.to_string()
        } else {
            color
        }
    };
    let kind = author
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|value| AUTHOR_KINDS.contains(value))
        .unwrap_or("member")
        .to_string();
    (id, name, color, kind)
}

fn sanitize_attachments(items: &[PreviewCommentAttachment]) -> Vec<PreviewCommentAttachment> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let path = match super::prototype::normalize_relative_path(&item.path) {
            Ok(path) => path,
            Err(_) => continue,
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        let name = clip(&item.name, 160);
        let name = if name.is_empty() {
            path.rsplit('/').next().unwrap_or(&path).to_string()
        } else {
            name
        };
        out.push(PreviewCommentAttachment { path, name });
        if out.len() >= MAX_COMMENT_ATTACHMENTS {
            break;
        }
    }
    out
}

fn row_to_comment(row: &Row<'_>) -> rusqlite::Result<PreviewComment> {
    let position_json: String = row.get(7)?;
    let style_json: String = row.get(9)?;
    let attachments_json: String = row.get(19)?;
    let position = serde_json::from_str::<CommentPosition>(&position_json)
        .map_err(|err| rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(err)))?;
    let style = serde_json::from_str::<BTreeMap<String, String>>(&style_json).unwrap_or_default();
    let attachments = serde_json::from_str::<Vec<PreviewCommentAttachment>>(&attachments_json).unwrap_or_default();
    Ok(PreviewComment {
        id: row.get(0)?,
        file_path: row.get(1)?,
        element_id: row.get(2)?,
        selector: row.get(3)?,
        label: row.get(4)?,
        text: row.get(5)?,
        note: row.get(6)?,
        position: position.sanitized(),
        html_hint: row.get(8)?,
        style: sanitize_style(&style),
        status: row.get(10)?,
        pin_seq: row.get(11)?,
        sort_key: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
        author_id: row.get(15)?,
        author_name: row.get(16)?,
        author_color: row.get(17)?,
        author_kind: row.get(18)?,
        attachments: sanitize_attachments(&attachments),
    })
}

const SELECT_COLUMNS: &str = "id, file_path, element_id, selector, label, text, note, position_json, html_hint, style_json, status, pin_seq, sort_key, created_at, updated_at, author_id, author_name, author_color, author_kind, attachments_json";

/// 列出某个项目（可限定文件）的全部注释，按排序键从新到旧。
pub fn list(conn: &Connection, project_id: &str, file_path: Option<&str>) -> rusqlite::Result<Vec<PreviewComment>> {
    match file_path {
        Some(file) => {
            let mut stmt = conn.prepare(&format!(
                "SELECT {SELECT_COLUMNS} FROM preview_comments
                 WHERE project_id = ?1 AND file_path = ?2
                 ORDER BY sort_key DESC, created_at DESC"
            ))?;
            let rows = stmt.query_map(params![project_id, file], row_to_comment)?;
            rows.collect()
        }
        None => {
            let mut stmt = conn.prepare(&format!(
                "SELECT {SELECT_COLUMNS} FROM preview_comments
                 WHERE project_id = ?1
                 ORDER BY sort_key DESC, created_at DESC"
            ))?;
            let rows = stmt.query_map(params![project_id], row_to_comment)?;
            rows.collect()
        }
    }
}

pub fn find(conn: &Connection, project_id: &str, id: &str) -> rusqlite::Result<Option<PreviewComment>> {
    conn.query_row(
        &format!("SELECT {SELECT_COLUMNS} FROM preview_comments WHERE project_id = ?1 AND id = ?2"),
        params![project_id, id],
        row_to_comment,
    )
    .optional()
}

/// 新建或编辑一条注释。新建分配永久 `pin_seq` 与递增 `sort_key`；
/// 编辑保留二者，把状态重置为 `open`。
pub fn save(
    conn: &Connection,
    project_id: &str,
    input: PreviewCommentInput,
    author: Option<&LocalCommentAuthor>,
) -> Result<PreviewComment, String> {
    let file_path = super::prototype::normalize_relative_path(&input.file_path)?;
    let element_id = clip(&input.element_id, 512);
    let selector = clip(&input.selector, MAX_SELECTOR_CHARS);
    let label = clip(&input.label, 160);
    let note = clip(&input.note, MAX_TEXT_CHARS);
    let attachments = sanitize_attachments(input.attachments.as_deref().unwrap_or(&[]));
    if element_id.is_empty() || selector.is_empty() || label.is_empty() {
        return Err("评论目标信息不完整".to_string());
    }

    let position = input.position.sanitized();
    let text = clip(&input.text, MAX_TEXT_CHARS);
    let html_hint = clip(&input.html_hint, 1000);
    let style = sanitize_style(&input.style);
    let style_json = serde_json::to_string(&style).map_err(|err| format!("保存评论样式失败：{err}"))?;
    let position_json = serde_json::to_string(&position).map_err(|err| format!("保存评论位置失败：{err}"))?;
    let now = now_ms();

    if let Some(id) = input.id.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
        let existing = find(conn, project_id, id)
            .map_err(|err| format!("读取评论失败：{err}"))?
            .ok_or_else(|| "评论不存在".to_string())?;
        // 编辑时未提交 attachments 字段则保留原有图片
        let merged_attachments = match input.attachments.as_deref() {
            Some(items) => sanitize_attachments(items),
            None => existing.attachments.clone(),
        };
        if note.is_empty() && merged_attachments.is_empty() {
            return Err("请填写评论内容".to_string());
        }
        let attachments_json = serde_json::to_string(&merged_attachments)
            .map_err(|err| format!("保存评论附件失败：{err}"))?;
        conn.execute(
            "UPDATE preview_comments
             SET file_path = ?1, element_id = ?2, selector = ?3, label = ?4,
                 text = ?5, note = ?6, position_json = ?7, html_hint = ?8,
                 style_json = ?9, status = 'open', updated_at = ?10,
                 attachments_json = ?13
             WHERE project_id = ?11 AND id = ?12",
            params![
                file_path,
                element_id,
                selector,
                label,
                text,
                note,
                position_json,
                html_hint,
                style_json,
                now,
                project_id,
                id,
                attachments_json
            ],
        )
        .map_err(|err| format!("保存评论失败：{err}"))?;
        return find(conn, project_id, id)
            .map_err(|err| format!("读取评论失败：{err}"))?
            .ok_or_else(|| "评论不存在".to_string());
    }

    // 对齐 OpenDesign：文字与图片附件至少有一个
    if note.is_empty() && attachments.is_empty() {
        return Err("请填写评论内容".to_string());
    }
    let attachments_json = serde_json::to_string(&attachments)
        .map_err(|err| format!("保存评论附件失败：{err}"))?;
    let (pin_seq, sort_key): (i64, i64) = conn
        .query_row(
            "SELECT COALESCE(MAX(pin_seq), 0) + 1, COALESCE(MAX(sort_key), 0) + 1
             FROM preview_comments WHERE project_id = ?1 AND file_path = ?2",
            params![project_id, file_path],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|err| format!("分配评论编号失败：{err}"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let (author_id, author_name, author_color, author_kind) = sanitize_author(author);
    let status = input
        .status
        .as_deref()
        .map(str::trim)
        .filter(|value| valid_status(value))
        .unwrap_or("open");
    conn.execute(
        "INSERT INTO preview_comments
            (id, project_id, file_path, element_id, selector, label, text, note,
             position_json, html_hint, style_json, status, pin_seq, sort_key, created_at, updated_at,
             author_id, author_name, author_color, author_kind, attachments_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15,
                 ?16, ?17, ?18, ?19, ?20)",
        params![
            id,
            project_id,
            file_path,
            element_id,
            selector,
            label,
            text,
            note,
            position_json,
            html_hint,
            style_json,
            status,
            pin_seq,
            sort_key,
            now,
            author_id,
            author_name,
            author_color,
            author_kind,
            attachments_json
        ],
    )
    .map_err(|err| format!("保存评论失败：{err}"))?;
    find(conn, project_id, &id)
        .map_err(|err| format!("读取评论失败：{err}"))?
        .ok_or_else(|| "保存评论后读取失败".to_string())
}

pub fn delete(conn: &Connection, project_id: &str, id: &str) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "DELETE FROM preview_comments WHERE project_id = ?1 AND id = ?2",
        params![project_id, id],
    )?;
    Ok(changed > 0)
}

pub fn set_status(conn: &Connection, project_id: &str, id: &str, status: &str) -> Result<bool, String> {
    if !valid_status(status) {
        return Err("评论状态不合法".to_string());
    }
    let changed = conn
        .execute(
            "UPDATE preview_comments SET status = ?1, updated_at = ?2
             WHERE project_id = ?3 AND id = ?4",
            params![status, now_ms(), project_id, id],
        )
        .map_err(|err| format!("更新评论状态失败：{err}"))?;
    Ok(changed > 0)
}

/// 本地用户修改昵称 / 头像后，同步更新其历史评论的作者快照。
/// 只更新 `member` 类型的本地评论（含没有 `author_id` 的旧评论），不改外部作者评论。
pub fn sync_author(conn: &Connection, author: &LocalCommentAuthor) -> rusqlite::Result<usize> {
    let (id, name, color, _) = sanitize_author(Some(author));
    if id.is_empty() {
        return Ok(0);
    }
    conn.execute(
        "UPDATE preview_comments
         SET author_id = ?1, author_name = ?2, author_color = ?3
         WHERE author_kind = 'member' AND (author_id = ?1 OR author_id = '')",
        params![id, name, color],
    )
}

#[tauri::command]
pub fn sync_preview_comment_author(
    db: tauri::State<'_, Database>,
    author: LocalCommentAuthor,
) -> Result<usize, String> {
    let conn = db.connection();
    sync_author(&conn, &author).map_err(|err| format!("同步评论作者失败：{err}"))
}

#[tauri::command]
pub fn list_preview_comments(
    db: tauri::State<'_, Database>,
    project_id: String,
    file_path: Option<String>,
) -> Result<Vec<PreviewComment>, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let file = match file_path.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        Some(path) => Some(super::prototype::normalize_relative_path(path)?),
        None => None,
    };
    let conn = db.connection();
    list(&conn, &project_id, file.as_deref()).map_err(|err| format!("读取评论失败：{err}"))
}

#[tauri::command]
pub fn save_preview_comment(
    db: tauri::State<'_, Database>,
    project_id: String,
    comment: PreviewCommentInput,
    author: Option<LocalCommentAuthor>,
) -> Result<PreviewComment, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let conn = db.connection();
    save(&conn, &project_id, comment, author.as_ref())
}

#[tauri::command]
pub fn delete_preview_comment(
    db: tauri::State<'_, Database>,
    project_id: String,
    id: String,
) -> Result<bool, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let id = id.trim();
    if id.is_empty() {
        return Err("评论 ID 不能为空".to_string());
    }
    let conn = db.connection();
    delete(&conn, &project_id, id).map_err(|err| format!("删除评论失败：{err}"))
}

#[tauri::command]
pub fn set_preview_comment_status(
    db: tauri::State<'_, Database>,
    project_id: String,
    id: String,
    status: String,
) -> Result<bool, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let id = id.trim();
    if id.is_empty() {
        return Err("评论 ID 不能为空".to_string());
    }
    let conn = db.connection();
    set_status(&conn, &project_id, id, status.trim())
}

/// 过滤并清洗来自前端的评论附件；丢弃缺少定位关键字段的项，最多保留 32 条。
/// 与 OpenDesign 的 `normalizeCommentAttachments` 对齐：visual 标记允许没有 selector，
/// 无截图时要求有正面积的位置或 selector；query 上下文清空 comment；视觉标记补齐 intent / markKind。
pub fn normalize_comment_attachments(items: &[CommentAttachment]) -> Vec<CommentAttachment> {
    let mut out = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let file_path = clip(&item.file_path, 512);
        let element_id = clip(&item.element_id, 512);
        if file_path.is_empty() || element_id.is_empty() {
            continue;
        }
        let selection_kind = match item.selection_kind.as_deref().map(str::trim) {
            Some("visual") => "visual",
            Some("pod") => "pod",
            _ => "element",
        };
        let selector = clip(&item.selector, MAX_SELECTOR_CHARS);
        if selection_kind != "visual" && selector.is_empty() {
            continue;
        }
        let page_position = item.page_position.clone().map(CommentPosition::sanitized);
        let screenshot_path = clip(item.screenshot_path.as_deref().unwrap_or(""), 512);
        if selection_kind == "visual" && screenshot_path.is_empty() {
            // 无截图的视觉标记必须带可用锚点：正面积位置或 DOM selector
            let has_usable_position = page_position
                .as_ref()
                .map(|position| position.width > 0.0 && position.height > 0.0)
                .unwrap_or(false);
            if !has_usable_position && selector.is_empty() {
                continue;
            }
        }
        let mark_kind = normalize_visual_mark_kind(item.mark_kind.as_deref());
        let intent = compact_string(item.intent.as_deref().unwrap_or(""), 220);
        let comment_context = if item.comment_context.as_deref().map(str::trim) == Some("query") {
            "query"
        } else {
            "context"
        };
        let image_attachments = sanitize_attachments(&item.image_attachments);
        let raw_comment = clip(&item.comment, MAX_TEXT_CHARS);
        let comment = if comment_context == "query" {
            String::new()
        } else if !raw_comment.is_empty() {
            raw_comment
        } else if !intent.is_empty() {
            intent.clone()
        } else {
            image_only_comment_fallback(image_attachments.len())
        };
        let id = clip(&item.id, 128);
        let id = if id.is_empty() {
            format!("comment-{}", index + 1)
        } else {
            id
        };
        let visual_intent = if selection_kind == "visual" {
            if !intent.is_empty() {
                intent
            } else if !screenshot_path.is_empty() {
                visual_annotation_intent(mark_kind).to_string()
            } else {
                visual_annotation_intent_without_screenshot().to_string()
            }
        } else {
            String::new()
        };
        out.push(CommentAttachment {
            id,
            order: Some(out.len() as u32),
            file_path,
            element_id,
            selector,
            label: clip(&item.label, 160),
            comment,
            current_text: compact_string(&item.current_text, 160),
            page_position,
            html_hint: compact_string(&item.html_hint, 180),
            style: sanitize_style(&item.style),
            source: Some(
                if item.source.as_deref() == Some("board-batch") {
                    "board-batch"
                } else {
                    "saved-comment"
                }
                .to_string(),
            ),
            image_attachments,
            selection_kind: Some(selection_kind.to_string()),
            screenshot_path: if selection_kind == "visual" && !screenshot_path.is_empty() {
                Some(screenshot_path)
            } else {
                None
            },
            mark_kind: if selection_kind == "visual" {
                Some(mark_kind.to_string())
            } else {
                None
            },
            intent: if selection_kind == "visual" {
                Some(visual_intent)
            } else {
                None
            },
            comment_context: Some(comment_context.to_string()),
        });
        if out.len() >= MAX_COMMENT_ITEMS {
            break;
        }
    }
    out
}

fn indent_multiline(value: &str, prefix: &str) -> String {
    value
        .lines()
        .map(|line| format!("{prefix}{line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// 渲染发送给 agent 的评论上下文块；没有评论时为空串。
pub fn prompt_hint(items: &[CommentAttachment]) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut lines = vec![
        String::new(),
        String::new(),
        "<attached-preview-comments>".to_string(),
        "Hard scope: change ONLY the elements identified below by selector / position / pod members. Do NOT modify sibling sub-pages, parent layout, global CSS, design tokens, or unrelated rules even if you notice issues there — surface those as a follow-up note in your reply instead of editing them. If the user's request cannot be satisfied without touching outside this scope, ask the user before proceeding. For visual marks, inspect the screenshot when one is provided (otherwise locate the region from the structured fields) and modify the marked region first.".to_string(),
    ];
    for (index, item) in items.iter().enumerate() {
        lines.push(format!("{}. elementId: `{}`", index + 1, item.element_id));
        let target_kind = match item.selection_kind.as_deref() {
            Some("visual") => "visual",
            Some("pod") => "pod",
            _ => "element",
        };
        lines.push(format!("   targetKind: {target_kind}"));
        lines.push(format!("   file: `{}`", item.file_path));
        let label = if item.label.trim().is_empty() { "(unlabeled)" } else { item.label.trim() };
        lines.push(format!("   label: {label}"));
        if let Some(position) = &item.page_position {
            lines.push(format!(
                "   position: x={:.0}, y={:.0}, width={:.0}, height={:.0}",
                position.x, position.y, position.width, position.height
            ));
        }
        if !item.current_text.trim().is_empty() {
            lines.push(format!(
                "   currentText: {}",
                item.current_text.trim().split_whitespace().collect::<Vec<_>>().join(" ")
            ));
        }
        if !item.html_hint.trim().is_empty() {
            lines.push(format!("   htmlHint: {}", item.html_hint.trim().replace('\n', " ")));
        }
        if !item.style.is_empty() {
            let style = item
                .style
                .iter()
                .map(|(key, value)| format!("{key}={value}"))
                .collect::<Vec<_>>()
                .join("; ");
            lines.push(format!("   computedStyle: {style}"));
        }
        let is_query = item.comment_context.as_deref() == Some("query");
        if !is_query && !item.comment.trim().is_empty() {
            lines.push("   comment:".to_string());
            lines.push(indent_multiline(item.comment.trim(), "     "));
        }
        if target_kind == "visual" {
            let mark_kind = normalize_visual_mark_kind(item.mark_kind.as_deref());
            let screenshot = item.screenshot_path.as_deref().map(str::trim).unwrap_or("");
            if !screenshot.is_empty() {
                lines.push(format!("   screenshot: `{screenshot}`"));
                lines.push(format!("   markKind: {mark_kind}"));
                lines.push(format!(
                    "   intent: {}",
                    item.intent
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .unwrap_or_else(|| visual_annotation_intent(mark_kind))
                ));
            } else {
                lines.push(format!("   markKind: {mark_kind}"));
                lines.push(format!(
                    "   intent: {}",
                    item.intent
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .unwrap_or_else(|| visual_annotation_intent_without_screenshot())
                ));
            }
            if !item.selector.trim().is_empty() {
                lines.push(format!("   selector: `{}`", item.selector));
            }
        } else {
            lines.push(format!("   selector: `{}`", item.selector));
        }
        let image_attachments = sanitize_attachments(&item.image_attachments);
        if !image_attachments.is_empty() {
            lines.push(format!("   imageAttachments: {}", image_attachments.len()));
            for (image_index, attachment) in image_attachments.iter().enumerate() {
                lines.push(format!(
                    "   image.{}: {} | {}",
                    image_index + 1,
                    attachment.path,
                    attachment.name
                ));
            }
        }
    }
    lines.push("</attached-preview-comments>".to_string());
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attachment() -> CommentAttachment {
        CommentAttachment {
            id: "c1".to_string(),
            order: None,
            file_path: "index.html".to_string(),
            element_id: "hero".to_string(),
            selector: "#hero".to_string(),
            label: "section.hero".to_string(),
            comment: "把标题改短".to_string(),
            current_text: "欢迎使用".to_string(),
            page_position: Some(CommentPosition { x: 10.0, y: 20.0, width: 300.0, height: 80.0 }),
            html_hint: "<section id=\"hero\">".to_string(),
            style: BTreeMap::from([("color".to_string(), "rgb(0, 0, 0)".to_string())]),
            source: Some("saved-comment".to_string()),
            image_attachments: Vec::new(),
            selection_kind: None,
            screenshot_path: None,
            mark_kind: None,
            intent: None,
            comment_context: None,
        }
    }

    #[test]
    fn prompt_hint_has_hard_scope_and_target_fields() {
        let hint = prompt_hint(&[attachment()]);
        assert!(hint.contains("<attached-preview-comments>"));
        assert!(hint.contains("Hard scope: change ONLY"));
        assert!(hint.contains("elementId: `hero`"));
        assert!(hint.contains("selector: `#hero`"));
        assert!(hint.contains("comment:\n     把标题改短"));
        assert!(prompt_hint(&[]).is_empty());
    }

    #[test]
    fn normalize_drops_invalid_items_and_sanitizes_style() {
        let mut item = attachment();
        item.style.insert("position".to_string(), "fixed".to_string());
        let mut broken = attachment();
        broken.selector = String::new();
        let items = normalize_comment_attachments(&[broken, item]);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].order, Some(0));
        assert!(!items[0].style.contains_key("position"));
        assert_eq!(items[0].style.get("color").map(String::as_str), Some("rgb(0, 0, 0)"));
    }

    #[test]
    fn save_keeps_pin_and_sort_key_on_edit() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        // 迁移已创建项目表；插入占位项目以满足外键
        conn.execute(
            "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
             VALUES ('p1', 'demo', 'landing', 'draft', 'desktop', 1, 1)",
            [],
        )
        .unwrap();
        let first = save(
            &conn,
            "p1",
            PreviewCommentInput {
                id: None,
                file_path: "index.html".to_string(),
                element_id: "hero".to_string(),
                selector: "#hero".to_string(),
                label: "section.hero".to_string(),
                text: "原标题".to_string(),
                note: "第一条".to_string(),
                position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
                html_hint: String::new(),
                style: BTreeMap::new(),
                status: None,
                attachments: None,
            },
            None,
        )
        .unwrap();
        assert_eq!(first.pin_seq, 1);
        let edited = save(
            &conn,
            "p1",
            PreviewCommentInput {
                id: Some(first.id.clone()),
                file_path: "index.html".to_string(),
                element_id: "hero".to_string(),
                selector: "#hero".to_string(),
                label: "section.hero".to_string(),
                text: "原标题".to_string(),
                note: "改过的评论".to_string(),
                position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
                html_hint: String::new(),
                style: BTreeMap::new(),
                status: Some("resolved".to_string()),
                attachments: None,
            },
            None,
        )
        .unwrap();
        assert_eq!(edited.id, first.id);
        assert_eq!(edited.pin_seq, first.pin_seq);
        assert_eq!(edited.sort_key, first.sort_key);
        assert_eq!(edited.status, "open");
        assert_eq!(edited.note, "改过的评论");
        assert!(delete(&conn, "p1", &first.id).unwrap());
        assert!(list(&conn, "p1", None).unwrap().is_empty());
    }

    #[test]
    fn save_snapshots_author_and_keeps_it_on_edit() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        conn.execute(
            "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
             VALUES ('p1', 'demo', 'landing', 'draft', 'desktop', 1, 1)",
            [],
        )
        .unwrap();
        let author = LocalCommentAuthor {
            id: "local-user".to_string(),
            name: "小明".to_string(),
            color: "#0f9d8a".to_string(),
            kind: Some("member".to_string()),
        };
        let created = save(
            &conn,
            "p1",
            PreviewCommentInput {
                id: None,
                file_path: "index.html".to_string(),
                element_id: "hero".to_string(),
                selector: "#hero".to_string(),
                label: "section.hero".to_string(),
                text: String::new(),
                note: "第一条".to_string(),
                position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
                html_hint: String::new(),
                style: BTreeMap::new(),
                status: None,
                attachments: None,
            },
            Some(&author),
        )
        .unwrap();
        assert_eq!(created.author_id, "local-user");
        assert_eq!(created.author_name, "小明");
        assert_eq!(created.author_color, "#0f9d8a");
        assert_eq!(created.author_kind, "member");

        // 换一个本地用户编辑：编辑保留原作者，不改写作者快照
        let other = LocalCommentAuthor {
            id: "another".to_string(),
            name: "小红".to_string(),
            color: "#7c3aed".to_string(),
            kind: Some("user".to_string()),
        };
        let edited = save(
            &conn,
            "p1",
            PreviewCommentInput {
                id: Some(created.id.clone()),
                file_path: "index.html".to_string(),
                element_id: "hero".to_string(),
                selector: "#hero".to_string(),
                label: "section.hero".to_string(),
                text: String::new(),
                note: "改过的评论".to_string(),
                position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
                html_hint: String::new(),
                style: BTreeMap::new(),
                status: None,
                attachments: None,
            },
            Some(&other),
        )
        .unwrap();
        assert_eq!(edited.author_id, "local-user");
        assert_eq!(edited.author_name, "小明");
        assert_eq!(edited.author_kind, "member");
        assert_eq!(edited.note, "改过的评论");
    }

    #[test]
    fn sync_author_updates_local_comments_only() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        conn.execute(
            "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
             VALUES ('p1', 'demo', 'landing', 'draft', 'desktop', 1, 1)",
            [],
        )
        .unwrap();
        let input = |note: &str| PreviewCommentInput {
            id: None,
            file_path: "index.html".to_string(),
            element_id: "hero".to_string(),
            selector: "#hero".to_string(),
            label: "section.hero".to_string(),
            text: String::new(),
            note: note.to_string(),
            position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
            html_hint: String::new(),
            style: BTreeMap::new(),
            status: None,
            attachments: None,
        };
        let old_author = LocalCommentAuthor {
            id: "local-user".to_string(),
            name: "旧昵称".to_string(),
            color: "#1677ff".to_string(),
            kind: None,
        };
        let local = save(&conn, "p1", input("本地评论"), Some(&old_author)).unwrap();
        let external = save(
            &conn,
            "p1",
            input("外部评论"),
            Some(&LocalCommentAuthor {
                id: "external".to_string(),
                name: "访客".to_string(),
                color: "#2b8a3e".to_string(),
                kind: Some("user".to_string()),
            }),
        )
        .unwrap();
        // 旧评论：没有 author_id 的 member 评论也应被认领
        conn.execute(
            "UPDATE preview_comments SET author_id = '' WHERE id = ?1",
            params![local.id],
        )
        .unwrap();

        let updated = sync_author(
            &conn,
            &LocalCommentAuthor {
                id: "local-user".to_string(),
                name: "新昵称".to_string(),
                color: "#0f9d8a".to_string(),
                kind: None,
            },
        )
        .unwrap();
        assert_eq!(updated, 1);
        let refreshed = find(&conn, "p1", &local.id).unwrap().unwrap();
        assert_eq!(refreshed.author_id, "local-user");
        assert_eq!(refreshed.author_name, "新昵称");
        assert_eq!(refreshed.author_color, "#0f9d8a");
        let untouched = find(&conn, "p1", &external.id).unwrap().unwrap();
        assert_eq!(untouched.author_name, "访客");
    }

    #[test]
    fn save_accepts_image_only_comment_and_preserves_attachments_on_edit() {
        let db = Database::open_in_memory();
        let conn = db.connection();
        conn.execute(
            "INSERT INTO projects (id, name, kind, status, device, created_at, updated_at)
             VALUES ('p1', 'demo', 'landing', 'draft', 'desktop', 1, 1)",
            [],
        )
        .unwrap();
        let created = save(
            &conn,
            "p1",
            PreviewCommentInput {
                id: None,
                file_path: "index.html".to_string(),
                element_id: "hero".to_string(),
                selector: "#hero".to_string(),
                label: "section.hero".to_string(),
                text: String::new(),
                note: String::new(),
                position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
                html_hint: String::new(),
                style: BTreeMap::new(),
                status: None,
                attachments: Some(vec![PreviewCommentAttachment {
                    path: "shot.png".to_string(),
                    name: "shot.png".to_string(),
                }]),
            },
            None,
        )
        .unwrap();
        assert_eq!(created.note, "");
        assert_eq!(created.attachments.len(), 1);
        assert_eq!(created.attachments[0].path, "shot.png");

        // 编辑省略 attachments 时保留原图；传 Some 时按新列表保存并过滤非法路径
        let kept = save(
            &conn,
            "p1",
            PreviewCommentInput {
                id: Some(created.id.clone()),
                file_path: "index.html".to_string(),
                element_id: "hero".to_string(),
                selector: "#hero".to_string(),
                label: "section.hero".to_string(),
                text: String::new(),
                note: "补充说明".to_string(),
                position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
                html_hint: String::new(),
                style: BTreeMap::new(),
                status: None,
                attachments: None,
            },
            None,
        )
        .unwrap();
        assert_eq!(kept.attachments.len(), 1);
        let replaced = save(
            &conn,
            "p1",
            PreviewCommentInput {
                id: Some(created.id.clone()),
                file_path: "index.html".to_string(),
                element_id: "hero".to_string(),
                selector: "#hero".to_string(),
                label: "section.hero".to_string(),
                text: String::new(),
                note: "补充说明".to_string(),
                position: CommentPosition { x: 1.0, y: 2.0, width: 100.0, height: 50.0 },
                html_hint: String::new(),
                style: BTreeMap::new(),
                status: None,
                attachments: Some(vec![
                    PreviewCommentAttachment { path: "../escape.png".to_string(), name: "x".to_string() },
                    PreviewCommentAttachment { path: "a.png".to_string(), name: "a.png".to_string() },
                    PreviewCommentAttachment { path: "a.png".to_string(), name: "dup".to_string() },
                ]),
            },
            None,
        )
        .unwrap();
        assert_eq!(replaced.attachments.len(), 1);
        assert_eq!(replaced.attachments[0].path, "a.png");
        assert_eq!(replaced.attachments[0].name, "a.png");
    }

    #[test]
    fn normalize_visual_mark_allows_empty_selector_and_fills_intent() {
        let mut visual = attachment();
        visual.id = "hero-visual-a".to_string();
        visual.element_id = "visual-mark-a".to_string();
        visual.selector = String::new();
        visual.selection_kind = Some("visual".to_string());
        visual.screenshot_path = Some("drawing-1.png".to_string());
        visual.mark_kind = Some("click+stroke".to_string());
        visual.comment = String::new();
        visual.intent = None;
        visual.source = Some("board-batch".to_string());
        let items = normalize_comment_attachments(&[visual]);
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.selection_kind.as_deref(), Some("visual"));
        assert_eq!(item.screenshot_path.as_deref(), Some("drawing-1.png"));
        assert_eq!(item.mark_kind.as_deref(), Some("click+stroke"));
        assert!(item.intent.as_deref().unwrap_or("").contains("blue focus box and red strokes"));
        let hint = prompt_hint(&items);
        assert!(hint.contains("targetKind: visual"));
        assert!(hint.contains("screenshot: `drawing-1.png`"));
        assert!(hint.contains("markKind: click+stroke"));
        assert!(hint.contains("intent: The screenshot has a blue focus box and red strokes"));
        assert!(!hint.contains("selector:"));
    }

    #[test]
    fn normalize_visual_mark_without_screenshot_requires_anchor() {
        let mut visual = attachment();
        visual.id = "visual-no-shot".to_string();
        visual.selector = String::new();
        visual.selection_kind = Some("visual".to_string());
        visual.mark_kind = Some("stroke".to_string());
        visual.page_position = Some(CommentPosition { x: 0.0, y: 0.0, width: 0.0, height: 0.0 });
        assert!(normalize_comment_attachments(&[visual.clone()]).is_empty());
        visual.page_position = Some(CommentPosition { x: 10.0, y: 20.0, width: 120.0, height: 60.0 });
        let items = normalize_comment_attachments(&[visual]);
        assert_eq!(items.len(), 1);
        assert!(items[0].intent.as_deref().unwrap_or("").contains("no screenshot was captured"));
        let hint = prompt_hint(&items);
        assert!(!hint.contains("screenshot:"));
        assert!(hint.contains("intent: The user marked a region of the live preview"));
    }

    #[test]
    fn normalize_query_comment_skips_comment_and_renders_image_attachments() {
        let mut item = attachment();
        item.comment = "这份评论已作为任务正文".to_string();
        item.comment_context = Some("query".to_string());
        item.image_attachments = vec![PreviewCommentAttachment {
            path: "shot.png".to_string(),
            name: "shot.png".to_string(),
        }];
        let items = normalize_comment_attachments(&[item]);
        assert_eq!(items[0].comment, "");
        let hint = prompt_hint(&items);
        assert!(!hint.contains("这份评论已作为任务正文"));
        assert!(hint.contains("imageAttachments: 1"));
        assert!(hint.contains("image.1: shot.png | shot.png"));
    }
}

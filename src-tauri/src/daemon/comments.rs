//! 原型预览注释（Comment）：持久化、保存 / 删除命令，以及随消息发送的评论上下文。
//!
//! 对齐 OpenDesign 的 `preview_comments`：评论按项目 + 文件保存，带永久图钉编号
//! `pin_seq` 与排序键 `sort_key`；编辑保留编号与排序键并回到 `open` 状态。
//! 发送给 agent 时，评论会渲染成 `<attached-preview-comments>` 硬范围约束。

use std::collections::BTreeMap;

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
const MAX_TEXT_CHARS: usize = 2000;
const MAX_SELECTOR_CHARS: usize = 2000;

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

fn valid_status(status: &str) -> bool {
    COMMENT_STATUSES.contains(&status)
}

fn row_to_comment(row: &Row<'_>) -> rusqlite::Result<PreviewComment> {
    let position_json: String = row.get(7)?;
    let style_json: String = row.get(9)?;
    let position = serde_json::from_str::<CommentPosition>(&position_json)
        .map_err(|err| rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(err)))?;
    let style = serde_json::from_str::<BTreeMap<String, String>>(&style_json).unwrap_or_default();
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
    })
}

const SELECT_COLUMNS: &str = "id, file_path, element_id, selector, label, text, note, position_json, html_hint, style_json, status, pin_seq, sort_key, created_at, updated_at";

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
pub fn save(conn: &Connection, project_id: &str, input: PreviewCommentInput) -> Result<PreviewComment, String> {
    let file_path = super::prototype::normalize_relative_path(&input.file_path)?;
    let element_id = clip(&input.element_id, 512);
    let selector = clip(&input.selector, MAX_SELECTOR_CHARS);
    let label = clip(&input.label, 160);
    let note = clip(&input.note, MAX_TEXT_CHARS);
    if element_id.is_empty() || selector.is_empty() || label.is_empty() {
        return Err("评论目标信息不完整".to_string());
    }
    if note.is_empty() {
        return Err("请填写评论内容".to_string());
    }
    let position = input.position.sanitized();
    let text = clip(&input.text, MAX_TEXT_CHARS);
    let html_hint = clip(&input.html_hint, 1000);
    let style = sanitize_style(&input.style);
    let style_json = serde_json::to_string(&style).map_err(|err| format!("保存评论样式失败：{err}"))?;
    let position_json = serde_json::to_string(&position).map_err(|err| format!("保存评论位置失败：{err}"))?;
    let now = now_ms();

    if let Some(id) = input.id.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
        if find(conn, project_id, id).map_err(|err| format!("读取评论失败：{err}"))?.is_none() {
            return Err("评论不存在".to_string());
        }
        conn.execute(
            "UPDATE preview_comments
             SET file_path = ?1, element_id = ?2, selector = ?3, label = ?4,
                 text = ?5, note = ?6, position_json = ?7, html_hint = ?8,
                 style_json = ?9, status = 'open', updated_at = ?10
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
                id
            ],
        )
        .map_err(|err| format!("保存评论失败：{err}"))?;
        return find(conn, project_id, id)
            .map_err(|err| format!("读取评论失败：{err}"))?
            .ok_or_else(|| "评论不存在".to_string());
    }

    let (pin_seq, sort_key): (i64, i64) = conn
        .query_row(
            "SELECT COALESCE(MAX(pin_seq), 0) + 1, COALESCE(MAX(sort_key), 0) + 1
             FROM preview_comments WHERE project_id = ?1 AND file_path = ?2",
            params![project_id, file_path],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|err| format!("分配评论编号失败：{err}"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let status = input
        .status
        .as_deref()
        .map(str::trim)
        .filter(|value| valid_status(value))
        .unwrap_or("open");
    conn.execute(
        "INSERT INTO preview_comments
            (id, project_id, file_path, element_id, selector, label, text, note,
             position_json, html_hint, style_json, status, pin_seq, sort_key, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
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
            now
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
) -> Result<PreviewComment, String> {
    let project_id = sessions::validate_id(project_id.trim())?.to_string();
    let conn = db.connection();
    save(&conn, &project_id, comment)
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
pub fn normalize_comment_attachments(items: &[CommentAttachment]) -> Vec<CommentAttachment> {
    items
        .iter()
        .filter(|item| {
            !item.id.trim().is_empty()
                && !item.file_path.trim().is_empty()
                && !item.element_id.trim().is_empty()
                && !item.selector.trim().is_empty()
                && !item.label.trim().is_empty()
        })
        .take(MAX_COMMENT_ITEMS)
        .enumerate()
        .map(|(index, item)| CommentAttachment {
            id: clip(&item.id, 128),
            order: Some(index as u32),
            file_path: clip(&item.file_path, 512),
            element_id: clip(&item.element_id, 512),
            selector: clip(&item.selector, MAX_SELECTOR_CHARS),
            label: clip(&item.label, 160),
            comment: clip(&item.comment, MAX_TEXT_CHARS),
            current_text: clip(&item.current_text, 400),
            page_position: item.page_position.clone().map(CommentPosition::sanitized),
            html_hint: clip(&item.html_hint, 400),
            style: sanitize_style(&item.style),
            source: item.source.as_deref().map(|value| clip(value, 32)),
        })
        .collect()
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
        "Hard scope: change ONLY the preview targets listed below. Do not modify unrelated parts of the file or redesign the page.".to_string(),
    ];
    for (index, item) in items.iter().enumerate() {
        lines.push(format!("{}. elementId: `{}`", index + 1, item.element_id));
        let target_kind = if item.element_id.starts_with("pin:") { "pin" } else { "element" };
        lines.push(format!("   targetKind: {target_kind}"));
        lines.push(format!("   file: `{}`", item.file_path));
        lines.push(format!("   label: {}", item.label));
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
        lines.push(format!("   selector: `{}`", item.selector));
        if !item.comment.trim().is_empty() {
            lines.push("   comment:".to_string());
            lines.push(indent_multiline(item.comment.trim(), "     "));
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
        broken.id = "".to_string();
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
            },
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
            },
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
}

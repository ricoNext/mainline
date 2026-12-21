//! 发送模式：普通对话，或按原型生成。
//!
//! 模式只影响本轮发给 agent 的指令段（位于附件列表之后、完成标记之前），
//! 不改变稳定的系统提示词，因此 claude 与 codebuddy 的启动参数保持一致。
//! 用户消息的原文照常写入历史，模式指令只出现在发给 agent 的提示词里。

/// 发送模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatMode {
    /// 普通对话：不追加任何模式指令。
    Chat,
    /// 原型生成：要求把产物写成项目根目录下的 `index.html`。
    Prototype,
}

/// 解析前端传来的模式字符串；缺省与空值视为普通对话，未知值直接拒绝。
pub fn parse(raw: Option<&str>) -> Result<ChatMode, String> {
    match raw.map(str::trim).filter(|value| !value.is_empty()) {
        None | Some("chat") => Ok(ChatMode::Chat),
        Some("prototype") => Ok(ChatMode::Prototype),
        Some(other) => Err(format!("unknown chat mode: {other}")),
    }
}

/// 本轮的模式指令段（已包含前导空行）；普通对话为空。
pub fn turn_hint(mode: ChatMode) -> &'static str {
    match mode {
        ChatMode::Chat => "",
        ChatMode::Prototype => PROTOTYPE_TURN_HINT,
    }
}

/// 原型模式的临时指令。完整的原型生成规则（设计基线、设备壳、图片取源等）
/// 在后续步骤中替换这里的内容。
const PROTOTYPE_TURN_HINT: &str = "\n\n[Prototype mode] Build this request as an interactive HTML prototype. \
Write the deliverable to `index.html` in the current working directory, creating it or updating the existing file. \
Make the core flow work from that file: buttons, links, and forms must do what they show. \
Write the file once and stop. Do not open, preview, screenshot, or run checks on it. \
When finished, reply briefly with the file name and any assumptions you made.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_blank_mode_is_chat() {
        assert_eq!(parse(None), Ok(ChatMode::Chat));
        assert_eq!(parse(Some("")), Ok(ChatMode::Chat));
        assert_eq!(parse(Some("  ")), Ok(ChatMode::Chat));
        assert_eq!(parse(Some("chat")), Ok(ChatMode::Chat));
    }

    #[test]
    fn prototype_mode_is_recognised_and_trimmed() {
        assert_eq!(parse(Some("prototype")), Ok(ChatMode::Prototype));
        assert_eq!(parse(Some(" prototype ")), Ok(ChatMode::Prototype));
    }

    #[test]
    fn unknown_mode_is_rejected() {
        assert!(parse(Some("deck")).is_err());
    }

    #[test]
    fn chat_turn_adds_no_hint() {
        assert_eq!(turn_hint(ChatMode::Chat), "");
    }

    #[test]
    fn prototype_turn_asks_for_index_html() {
        let hint = turn_hint(ChatMode::Prototype);
        assert!(hint.starts_with("\n\n[Prototype mode]"));
        assert!(hint.contains("index.html"));
    }
}

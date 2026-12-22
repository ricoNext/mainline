//! 发送模式：普通对话，或按原型生成。
//!
//! 模式决定本轮的系统提示词（普通对话只用 UI 协议；原型模式追加裁剪资产、模板指引与
//! Craft 规则，见 `prompts`），以及是否启用「规划轮 → 生产轮」的两轮机制。
//! 用户消息的原文照常写入历史，模式不作为消息内容存库。

/// 发送模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatMode {
    /// 普通对话：不追加任何模式指令。
    Chat,
    /// 原型生成：按原型任务档案与两套模板产出 `index.html`。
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
}

//! 对话 UI 协议：让 agent 在正文里标出「过程」与「结论」的分界。
//!
//! 对齐 OpenDesign 的 `<od-done key="…"/>` 约定：
//! - 稳定部分（不含随机 key）放在 `--append-system-prompt` 里，每轮相同，利于缓存；
//! - 每轮的 key 在用户消息末尾给出，每个 run 都不同，防止正文里的旧标记被误认；
//! - 标记出现在结论之前：标记前的文字是过程叙述（收进执行壳），标记后的是结论。
//!
//! 标记不会原样出现在界面上：`DoneScanner` 在流式阶段剥掉它，并把分界作为 `Done` 事件发出。

use super::events::AgentEvent;

/// 稳定的系统提示词：每轮都一样，不含任何随机内容。
pub const SYSTEM_PROMPT: &str = "\
You are working inside a chat UI that splits each turn into two parts.

1. Working narration: progress notes, reasoning, and tool use. It is shown in a collapsed execution log.
2. The answer: the part the user actually reads (the answer, summary, or delivery note).

When the work is finished and you are about to write the answer, emit the turn completion marker exactly once, immediately before the answer. Each user message carries that turn's marker key; use only that key.

Rules:
- Everything before the marker is working narration; everything after it is shown to the user.
- If the turn has no working phase, still emit the marker before your answer.
- Emit the marker at most once per turn, and only when the work is done.
- Do not mention, explain, or quote the marker. Do not wrap it in a code fence.
- Never reuse a marker key from an earlier turn.";

/// 每轮生成一个新的 key（16 位十六进制，与 OpenDesign 的长度一致）。
pub fn new_turn_key() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..16].to_string()
}

/// 本轮的完成标记，例如 `<od-done key="a7f3c91ed2b40561"/>`。
pub fn done_marker(key: &str) -> String {
    format!(r#"<od-done key="{key}"/>"#)
}

/// 附在本轮用户消息末尾的指令：只包含本轮的 key。
pub fn turn_instruction(key: &str) -> String {
    format!(
        "[turn protocol] This turn's completion marker is {marker}. \
         Emit it exactly once, immediately before your answer, and only when the work is done. \
         Copy it verbatim and do not mention it.",
        marker = done_marker(key)
    )
}

/// 从完整文本中去掉本轮的标记（用于存库与返回值）。
pub fn strip_done_marker(text: &str, key: &str) -> String {
    text.replace(&done_marker(key), "")
}

/// 流式扫描器：边收增量边剥掉标记，并在第一次看到标记时发出 `Done` 事件。
///
/// 标记可能被切在两个增量之间（例如 `<od-do` 与 `ne key=…`），所以末尾可能是
/// 标记前缀的部分会先留在缓冲区，等下一个增量再判断。
pub struct DoneScanner {
    marker: String,
    pending: String,
    seen: bool,
}

impl DoneScanner {
    pub fn new(key: &str) -> Self {
        Self { marker: done_marker(key), pending: String::new(), seen: false }
    }

    /// 喂入一段增量文字，返回现在可以发给前端的事件（文字与 `Done`，按顺序）。
    pub fn feed(&mut self, delta: &str) -> Vec<AgentEvent> {
        self.pending.push_str(delta);
        let mut out = Vec::new();
        loop {
            if let Some(pos) = self.pending.find(&self.marker) {
                let before = self.pending[..pos].to_string();
                push_text(&mut out, before);
                if !self.seen {
                    self.seen = true;
                    out.push(AgentEvent::Done);
                }
                let rest = self.pending[pos + self.marker.len()..].to_string();
                self.pending = rest;
                continue;
            }
            let keep = self.partial_suffix_len();
            let cut = self.pending.len() - keep;
            let safe = self.pending[..cut].to_string();
            push_text(&mut out, safe);
            self.pending = self.pending[cut..].to_string();
            break;
        }
        out
    }

    /// 流结束时调用：把缓冲区里剩下的文字（一定不含完整标记）全部发出。
    pub fn finish(&mut self) -> Vec<AgentEvent> {
        let rest = std::mem::take(&mut self.pending);
        let mut out = Vec::new();
        push_text(&mut out, rest);
        out
    }

    /// 缓冲区末尾与标记前缀相同的最长长度（只在字符边界上计算）。
    fn partial_suffix_len(&self) -> usize {
        let max = (self.marker.len() - 1).min(self.pending.len());
        (1..=max)
            .rev()
            .find(|&k| {
                let start = self.pending.len() - k;
                self.pending.is_char_boundary(start) && self.marker.starts_with(&self.pending[start..])
            })
            .unwrap_or(0)
    }
}

fn push_text(out: &mut Vec<AgentEvent>, text: String) {
    if !text.is_empty() {
        out.push(AgentEvent::TextDelta { delta: text });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "a7f3c91ed2b40561";

    /// 把事件折成「文字 + Done 的位置」，便于断言
    fn render(events: &[AgentEvent]) -> String {
        events
            .iter()
            .map(|ev| match ev {
                AgentEvent::TextDelta { delta } => delta.clone(),
                AgentEvent::Done => "|DONE|".to_string(),
                _ => String::new(),
            })
            .collect()
    }

    fn run(chunks: &[&str]) -> String {
        let mut scanner = DoneScanner::new(KEY);
        let mut events = Vec::new();
        for chunk in chunks {
            events.extend(scanner.feed(chunk));
        }
        events.extend(scanner.finish());
        render(&events)
    }

    #[test]
    fn marker_in_one_chunk_splits_narration_and_answer() {
        let text = format!("正在看文件。{}已完成。", done_marker(KEY));
        assert_eq!(run(&[&text]), "正在看文件。|DONE|已完成。");
    }

    #[test]
    fn marker_split_across_chunks_is_still_removed() {
        let chunks = ["先看看。<od-d", "one key=\"a7f3", "c91ed2b40561\"/>结论"];
        assert_eq!(run(&chunks), "先看看。|DONE|结论");
    }

    #[test]
    fn partial_prefix_that_is_not_a_marker_is_released() {
        assert_eq!(run(&["a < b", " and <od-x>"]), "a < b and <od-x>");
    }

    #[test]
    fn marker_is_emitted_once_even_if_repeated() {
        let text = format!("{m}x{m}y", m = done_marker(KEY));
        assert_eq!(run(&[&text]), "|DONE|xy");
    }

    #[test]
    fn other_keys_are_not_treated_as_markers() {
        assert_eq!(run(&["<od-done key=\"ffffffffffffffff\"/>"]), "<od-done key=\"ffffffffffffffff\"/>");
    }

    #[test]
    fn multibyte_text_before_marker_is_kept_intact() {
        let text = format!("中文过程：一二三{}答案", done_marker(KEY));
        assert_eq!(run(&[&text]), "中文过程：一二三|DONE|答案");
    }

    #[test]
    fn strip_removes_every_marker_for_the_key() {
        let text = format!("a{m}b{m}c", m = done_marker(KEY));
        assert_eq!(strip_done_marker(&text, KEY), "abc");
    }

    #[test]
    fn turn_keys_are_unique_hex_of_expected_length() {
        let a = new_turn_key();
        let b = new_turn_key();
        assert_eq!(a.len(), 16);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}

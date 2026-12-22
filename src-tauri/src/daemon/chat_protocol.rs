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

/// 规划轮的生产就绪标记（对齐 OpenDesign）：该轮授权生产且计划可执行时独占最后一行。
pub fn production_marker(key: &str) -> String {
    format!(r#"<od-production-ready key="{key}" />"#)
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

/// 原型规划轮附在用户消息末尾的生产协议指令（只包含本轮的生产标记 key）。
pub fn production_instruction(key: &str) -> String {
    format!(
        "[production protocol] If this request authorizes building the prototype and your plan is ready to execute, \
         end this reply with the production marker {marker} on its own final line, after the plan. \
         Mainline will start the production turn automatically. \
         Omit it for plan-only requests, questions, or direct edits already completed in this turn. \
         Copy it verbatim and do not mention it.",
        marker = production_marker(key)
    )
}

/// 从完整文本中去掉本轮的标记（用于存库与返回值）。
#[allow(dead_code)]
pub fn strip_done_marker(text: &str, key: &str) -> String {
    text.replace(&done_marker(key), "")
}

/// 去掉本轮实际下发的完成标记与（可选的）生产就绪标记。
pub fn strip_protocol_markers(text: &str, done_key: &str, ready_key: Option<&str>) -> String {
    let mut out = text.replace(&done_marker(done_key), "");
    if let Some(key) = ready_key {
        out = out.replace(&production_marker(key), "");
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MarkerKind {
    Done,
    ProductionReady,
}

struct Marker {
    kind: MarkerKind,
    text: String,
}

/// 流式扫描器：边收增量边剥掉控制标记（完成标记与可选的生产就绪标记），
/// 并在第一次看到完成标记时发出 `Done` 事件。生产就绪标记只记录，供调用方决定是否续跑。
///
/// 标记可能被切在两个增量之间（例如 `<od-do` 与 `ne key=…`），所以末尾可能是
/// 任一标记前缀的部分会先留在缓冲区，等下一个增量再判断。
pub struct DoneScanner {
    markers: Vec<Marker>,
    pending: String,
    /// 完成标记是否已出现（`Done` 只发一次）
    seen: bool,
    /// 是否看见了生产就绪标记
    ready_seen: bool,
}

impl DoneScanner {
    #[allow(dead_code)]
    pub fn new(key: &str) -> Self {
        Self::with_ready(key, None)
    }

    /// `ready_key` 为 `Some` 时同时剥离该轮的生产就绪标记并记录是否出现。
    pub fn with_ready(done_key: &str, ready_key: Option<&str>) -> Self {
        let mut markers = vec![Marker { kind: MarkerKind::Done, text: done_marker(done_key) }];
        if let Some(key) = ready_key {
            markers.push(Marker { kind: MarkerKind::ProductionReady, text: production_marker(key) });
        }
        Self { markers, pending: String::new(), seen: false, ready_seen: false }
    }

    /// 本轮是否出现了生产就绪标记。
    pub fn production_ready(&self) -> bool {
        self.ready_seen
    }

    /// 喂入一段增量文字，返回现在可以发给前端的事件（文字与 `Done`，按顺序）。
    pub fn feed(&mut self, delta: &str) -> Vec<AgentEvent> {
        self.pending.push_str(delta);
        let mut out = Vec::new();
        loop {
            // 找到最早出现的标记；同位置时按登记顺序（完成标记在前）
            let mut found: Option<(usize, usize)> = None;
            for (index, marker) in self.markers.iter().enumerate() {
                if let Some(pos) = self.pending.find(&marker.text) {
                    if found.map_or(true, |(best, _)| pos < best) {
                        found = Some((pos, index));
                    }
                }
            }
            if let Some((pos, index)) = found {
                let before = self.pending[..pos].to_string();
                push_text(&mut out, before);
                match self.markers[index].kind {
                    MarkerKind::Done => {
                        if !self.seen {
                            self.seen = true;
                            out.push(AgentEvent::Done);
                        }
                    }
                    MarkerKind::ProductionReady => {
                        self.ready_seen = true;
                    }
                }
                let rest = self.pending[pos + self.markers[index].text.len()..].to_string();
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

    /// 缓冲区末尾与任一标记前缀相同的最长长度（只在字符边界上计算）。
    fn partial_suffix_len(&self) -> usize {
        let mut longest = 0;
        for marker in &self.markers {
            let max = (marker.text.len() - 1).min(self.pending.len());
            for k in (1..=max).rev() {
                let start = self.pending.len() - k;
                if self.pending.is_char_boundary(start)
                    && marker.text.starts_with(&self.pending[start..])
                {
                    longest = longest.max(k);
                    break;
                }
            }
        }
        longest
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

    fn render_with_ready(chunks: &[&str], ready_key: Option<&str>) -> (String, bool) {
        let mut scanner = DoneScanner::with_ready(KEY, ready_key);
        let mut events = Vec::new();
        for chunk in chunks {
            events.extend(scanner.feed(chunk));
        }
        events.extend(scanner.finish());
        (render(&events), scanner.production_ready())
    }

    #[test]
    fn production_ready_marker_is_stripped_and_flagged_after_done() {
        let ready = "0123456789abcdef";
        let text = format!(
            "过程{}计划正文\n{}",
            done_marker(KEY),
            production_marker(ready)
        );
        let (out, ready_seen) = render_with_ready(&[&text], Some(ready));
        assert_eq!(out, "过程|DONE|计划正文\n");
        assert!(ready_seen);

        // 标记被拆到多个增量里也能剥离
        let chunks = [
            "过程<od-done key=\"a7f3c91ed2b40561\"/>计划\n<od-pro",
            "duction-ready key=\"0123456789abcdef\" />",
        ];
        let (out, ready_seen) = render_with_ready(&chunks, Some(ready));
        assert_eq!(out, "过程|DONE|计划\n");
        assert!(ready_seen);
    }

    #[test]
    fn planning_without_production_marker_is_not_ready() {
        let text = format!("过程{}只有计划", done_marker(KEY));
        let (out, ready_seen) = render_with_ready(&[&text], Some("0123456789abcdef"));
        assert_eq!(out, "过程|DONE|只有计划");
        assert!(!ready_seen);
    }

    #[test]
    fn production_marker_with_another_key_is_not_treated_as_this_turn() {
        let text = format!("结论\n{}", production_marker("ffffffffffffffff"));
        let (out, ready_seen) = render_with_ready(&[&text], Some("0123456789abcdef"));
        assert_eq!(out, text);
        assert!(!ready_seen);
    }

    #[test]
    fn strip_protocol_markers_removes_both_markers() {
        let ready = "0123456789abcdef";
        let text = format!(
            "过程{}计划\n{}",
            done_marker(KEY),
            production_marker(ready)
        );
        assert_eq!(
            strip_protocol_markers(&text, KEY, Some(ready)),
            "过程计划\n"
        );
        assert_eq!(strip_protocol_markers("纯文本", KEY, None), "纯文本");
    }
}

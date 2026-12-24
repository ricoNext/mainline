//! 供应商目录：每个对话渠道（Claude Code / CodeBuddy Code）可选的模型与推理强度。
//!
//! - 模型：CodeBuddy 的 `--help` 会列出 `Currently supported: (...)`，直接解析（随 CLI 版本更新）；
//!   Claude Code 没有列表命令，使用别名兜底。
//! - 推理强度：从 `--help` 的 `--effort` 段落解析；解析失败时使用内置列表。
//! - 校验：`chat` 收到的 model / effort 必须在目录内，否则拒绝，避免任意值被当作 CLI 参数注入。
//!
//! 目录每次按需读取（约 1 秒），由前端按供应商缓存。

use std::time::Duration;

use serde::Serialize;
use tokio::process::Command;

use super::{claude, codebuddy, executables};

/// 与前端 `default` 哨兵一致：表示不传对应的 CLI 参数，交给 CLI 自己决定。
pub const DEFAULT_ID: &str = "default";

/// Claude Code 的模型别名（CLI 会解析为当前最新版本）
const CLAUDE_MODELS: &[(&str, &str)] = &[("sonnet", "Sonnet"), ("opus", "Opus"), ("haiku", "Haiku")];
const CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];
const CODEBUDDY_EFFORTS: &[&str] = &["minimal", "low", "medium", "high", "xhigh", "max"];
const HELP_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CatalogOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalog {
    pub models: Vec<CatalogOption>,
    pub efforts: Vec<CatalogOption>,
    /// 是否从本机 CLI 实时读取到了列表（false 表示使用的是内置兜底）
    pub live: bool,
}

fn option(id: &str, label: &str) -> CatalogOption {
    CatalogOption { id: id.to_string(), label: label.to_string() }
}

fn default_option(label: &str) -> CatalogOption {
    option(DEFAULT_ID, label)
}

/// 解析 `--help` 中 `anchor` 之后、第一对括号内的逗号分隔列表（如 `(low, medium, high)`）。
/// 只在 anchor 之后的一小段窗口内查找，避免误读后面的其它选项。
fn parse_paren_list_after(help: &str, anchor: &str) -> Option<Vec<String>> {
    let start = help.find(anchor)? + anchor.len();
    let rest = &help[start..];
    // 按字符截取窗口，避免在多字节字符中间切断
    let end = rest.char_indices().nth(400).map(|(i, _)| i).unwrap_or(rest.len());
    let window = &rest[..end];
    let open = window.find('(')?;
    let close = window[open..].find(')')? + open;
    let items: Vec<String> = window[open + 1..close]
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if items.is_empty() { None } else { Some(items) }
}

/// 解析 CodeBuddy `--help` 中的模型 ID 列表。
/// 对应 OpenDesign 的做法：定位 `--model <model>` 之后的 `Currently supported: (...)`。
pub fn parse_codebuddy_models(help: &str) -> Option<Vec<String>> {
    let idx = help.find("--model <model>")?;
    let rest = &help[idx..];
    let marker = "Currently supported:";
    let after = &rest[rest.find(marker)? + marker.len()..];
    let open = after.find('(')?;
    let close = after[open..].find(')')? + open;
    let mut ids: Vec<String> = Vec::new();
    for raw in after[open + 1..close].split(',') {
        let id = raw.trim();
        if !id.is_empty() && id != DEFAULT_ID && !ids.iter().any(|x| x == id) {
            ids.push(id.to_string());
        }
    }
    if ids.is_empty() { None } else { Some(ids) }
}

/// 解析 `--effort` 的可选值（两个 CLI 的 help 格式相同：`--effort <level>` 之后的括号列表）。
pub fn parse_effort_levels(help: &str) -> Option<Vec<String>> {
    parse_paren_list_after(help, "--effort <level>")
}

fn with_default(ids: Vec<String>, default_label: &str, label_of: fn(&str) -> &str) -> Vec<CatalogOption> {
    let mut out = vec![default_option(default_label)];
    out.extend(ids.iter().map(|id| option(id, label_of(id))));
    out
}

fn effort_label(id: &str) -> &str {
    match id {
        "minimal" => "最低",
        "low" => "低",
        "medium" => "中",
        "high" => "高",
        "xhigh" => "超高",
        "max" => "最高",
        _ => id,
    }
}

fn model_label(id: &str) -> &str {
    id
}

/// 读取某个 CLI 的 `--help`，超时或失败返回 None。
async fn read_help(bin: &str) -> Option<String> {
    let mut cmd = Command::new(bin);
    executables::apply_child_env(&mut cmd, bin);
    cmd.arg("--help").kill_on_drop(true);
    let output = tokio::time::timeout(HELP_TIMEOUT, cmd.output()).await.ok()?.ok()?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    if text.trim().is_empty() { None } else { Some(text) }
}

fn builtin_claude() -> AgentCatalog {
    let mut models = vec![default_option("默认（CLI 配置）")];
    models.extend(CLAUDE_MODELS.iter().map(|(id, label)| option(id, label)));
    let efforts = with_default(
        CLAUDE_EFFORTS.iter().map(|s| s.to_string()).collect(),
        "默认",
        effort_label,
    );
    AgentCatalog { models, efforts, live: false }
}

fn builtin_codebuddy() -> AgentCatalog {
    let efforts = with_default(
        CODEBUDDY_EFFORTS.iter().map(|s| s.to_string()).collect(),
        "默认",
        effort_label,
    );
    AgentCatalog { models: vec![default_option("默认（CLI 配置）")], efforts, live: false }
}

/// 加载某个渠道的目录：优先读取本机 CLI，失败则回退到内置列表。
pub async fn load(agent_id: &str) -> AgentCatalog {
    match agent_id {
        "codebuddy" => {
            let bin = codebuddy::codebuddy_bin();
            let Some(help) = read_help(&bin).await else { return builtin_codebuddy() };
            let efforts = parse_effort_levels(&help)
                .unwrap_or_else(|| CODEBUDDY_EFFORTS.iter().map(|s| s.to_string()).collect());
            match parse_codebuddy_models(&help) {
                Some(ids) => AgentCatalog {
                    models: with_default(ids, "默认（CLI 配置）", model_label),
                    efforts: with_default(efforts, "默认", effort_label),
                    live: true,
                },
                None => {
                    let mut fallback = builtin_codebuddy();
                    fallback.efforts = with_default(efforts, "默认", effort_label);
                    fallback
                }
            }
        }
        _ => {
            let bin = claude::claude_bin();
            let Some(help) = read_help(&bin).await else { return builtin_claude() };
            let mut catalog = builtin_claude();
            if let Some(levels) = parse_effort_levels(&help) {
                catalog.efforts = with_default(levels, "默认", effort_label);
                catalog.live = true;
            }
            catalog
        }
    }
}

/// 把用户选择转换为 CLI 额外参数。`default` / 空值不产生参数；不在目录内的值返回错误。
pub async fn cli_args(
    agent_id: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<Vec<String>, String> {
    let model = normalize(model);
    let effort = normalize(effort);
    if model.is_none() && effort.is_none() {
        return Ok(Vec::new());
    }
    let catalog = load(agent_id).await;
    let mut args = Vec::new();
    if let Some(model) = model {
        if !catalog.models.iter().any(|o| o.id == model) {
            return Err(format!("当前渠道不支持模型：{model}"));
        }
        args.push("--model".to_string());
        args.push(model.to_string());
    }
    if let Some(effort) = effort {
        if !catalog.efforts.iter().any(|o| o.id == effort) {
            return Err(format!("当前渠道不支持推理强度：{effort}"));
        }
        args.push("--effort".to_string());
        args.push(effort.to_string());
    }
    Ok(args)
}

fn normalize(value: Option<&str>) -> Option<&str> {
    let v = value?.trim();
    if v.is_empty() || v == DEFAULT_ID { None } else { Some(v) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 本机 `codebuddy --help` 的节选（与实测输出一致）
    const CODEBUDDY_HELP: &str = "\
Usage: codebuddy [options]
  --model <model>                                  Model for the current session. Please provide the model ID. Currently supported: (hy4std, hy4flash-free, hy4flash, minimax-m4, deepseek-v4-pro, mimo-v2.6-pro)
  --text-to-image-model <model>                    Model for text-to-image generation
  --image-to-image-model <model>                   Model for image-to-image editing
  --effort <level>                                 Reasoning effort level (minimal, low, medium, high, xhigh, max)
  --context-window <auto|default|max|tokens>       Context window budget
";

    /// 本机 `claude --help` 的节选：effort 列表在下一行
    const CLAUDE_HELP: &str = "\
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --environment <environment_id>        Create a new cloud session
";

    #[test]
    fn parses_codebuddy_models_from_help() {
        let ids = parse_codebuddy_models(CODEBUDDY_HELP).unwrap();
        assert_eq!(ids, vec!["hy4std", "hy4flash-free", "hy4flash", "minimax-m4", "deepseek-v4-pro", "mimo-v2.6-pro"]);
    }

    #[test]
    fn ignores_image_model_flags_when_parsing_models() {
        // --text-to-image-model 不应被当成 --model 的锚点
        let help = "  --text-to-image-model <model>  Model for text\n  --model <model> x Currently supported: (a, b)\n";
        assert_eq!(parse_codebuddy_models(help).unwrap(), vec!["a", "b"]);
    }

    #[test]
    fn returns_none_when_catalog_missing() {
        assert!(parse_codebuddy_models("Usage: codebuddy\n").is_none());
    }

    #[test]
    fn parses_effort_on_same_line_and_next_line() {
        assert_eq!(
            parse_effort_levels(CODEBUDDY_HELP).unwrap(),
            vec!["minimal", "low", "medium", "high", "xhigh", "max"]
        );
        assert_eq!(parse_effort_levels(CLAUDE_HELP).unwrap(), vec!["low", "medium", "high", "xhigh", "max"]);
    }

    #[test]
    fn normalize_treats_default_and_blank_as_unset() {
        assert_eq!(normalize(Some("default")), None);
        assert_eq!(normalize(Some("  ")), None);
        assert_eq!(normalize(None), None);
        assert_eq!(normalize(Some(" sonnet ")), Some("sonnet"));
    }

    #[tokio::test]
    async fn default_choice_produces_no_args() {
        let args = cli_args("claude", Some("default"), Some("default")).await.unwrap();
        assert!(args.is_empty());
    }

    #[tokio::test]
    async fn rejects_values_outside_catalog() {
        let err = cli_args("claude", Some("--dangerously-skip"), None).await.unwrap_err();
        assert!(err.contains("不支持的") || err.contains("不支持"), "{err}");
        let err = cli_args("claude", None, Some("ultra")).await.unwrap_err();
        assert!(err.contains("推理强度"), "{err}");
    }

    #[test]
    fn builtin_catalogs_start_with_default() {
        for c in [builtin_claude(), builtin_codebuddy()] {
            assert_eq!(c.models[0].id, DEFAULT_ID);
            assert_eq!(c.efforts[0].id, DEFAULT_ID);
            assert!(!c.live);
        }
    }
}

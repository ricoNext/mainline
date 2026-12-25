//! 供应商目录：每个对话渠道（Claude Code / CodeBuddy Code / Codex CLI / Grok Build）可选的模型与推理强度。
//!
//! - 模型：CodeBuddy 的 `--help` 会列出 `Currently supported: (...)`，直接解析（随 CLI 版本更新）；
//!   Codex 的 `debug models` 输出 JSON 目录（含每个模型的推理档位），直接解析；
//!   Claude Code 没有列表命令，使用别名兜底。
//! - 推理强度：Claude / CodeBuddy 从 `--help` 的 `--effort` 段落解析；Codex 从模型目录的
//!   `supported_reasoning_levels` 汇总；解析失败时使用内置列表。
//! - 校验：`chat` 收到的 model / effort 必须在目录内，否则拒绝，避免任意值被当作 CLI 参数注入。
//!
//! 目录每次按需读取（约 1 秒），由前端按供应商缓存。

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tokio::process::Command;

use super::{claude, codebuddy, codex, executables, grok, opencode};

/// 与前端 `default` 哨兵一致：表示不传对应的 CLI 参数，交给 CLI 自己决定。
pub const DEFAULT_ID: &str = "default";

/// Claude Code 的模型别名（CLI 会解析为当前最新版本）
const CLAUDE_MODELS: &[(&str, &str)] = &[("sonnet", "Sonnet"), ("opus", "Opus"), ("haiku", "Haiku")];
const CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];
const CODEBUDDY_EFFORTS: &[&str] = &["minimal", "low", "medium", "high", "xhigh", "max"];
const CODEX_EFFORTS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];
/// `codex debug models` 不可用（旧版 CLI）时的兜底模型列表
const CODEX_FALLBACK_MODELS: &[&str] = &[
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5.3-codex",
    "gpt-5.1",
    "gpt-5-codex",
    "gpt-5",
    "o3",
    "o4-mini",
];
/// Codex 推理档位的展示顺序（目录里出现的其它值按原顺序排在后面）
const CODEX_EFFORT_ORDER: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
const GROK_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];
/// OpenCode 推理档位的展示顺序（目录里出现的其它值按原顺序排在后面）
const OPENCODE_EFFORT_ORDER: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];
/// `opencode models` 不可用（未安装或读取失败）时的兜底模型列表
const OPENCODE_FALLBACK_MODELS: &[&str] = &[
    "opencode/big-pickle",
    "opencode/deepseek-v4.1-flash-free",
    "opencode/flint-v1.1-free",
    "opencode/hy4-flash-free",
    "opencode/iceman-free",
];
/// `grok models` 不可用（旧版 CLI）时的兜底模型列表
const GROK_FALLBACK_MODELS: &[&str] = &[
    "grok-build",
    "grok-4.3",
    "grok-4.20-reasoning",
    "grok-4.20-non-reasoning",
    "grok-4.20-multi-agent",
];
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

/// 解析 Codex `debug models` 输出的 JSON 目录：返回 (模型列表, 推理档位列表)。
/// 跳过 `visibility: hidden` 的条目；模型 ID 取 `slug`（兼容 `id`），展示名取 `display_name`（兼容 `name`）。
/// 推理档位汇总自每个模型的 `supported_reasoning_levels`（元素可以是字符串或 `{ effort }`），
/// 并按 `CODEX_EFFORT_ORDER` 排序。解析不到任何模型时返回 None。
pub fn parse_codex_catalog(json: &str) -> Option<(Vec<CatalogOption>, Vec<String>)> {
    let value: Value = serde_json::from_str(json).ok()?;
    let entries = value
        .get("models")
        .and_then(Value::as_array)
        .or_else(|| value.as_array())?;
    let mut models: Vec<CatalogOption> = Vec::new();
    let mut efforts: Vec<String> = Vec::new();
    for entry in entries {
        if entry.get("visibility").and_then(Value::as_str) == Some("hidden") {
            continue;
        }
        let id = entry
            .get("slug")
            .and_then(Value::as_str)
            .or_else(|| entry.get("id").and_then(Value::as_str))
            .map(str::trim)
            .unwrap_or("");
        if id.is_empty() || models.iter().any(|m| m.id == id) {
            continue;
        }
        let label = entry
            .get("display_name")
            .and_then(Value::as_str)
            .or_else(|| entry.get("name").and_then(Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        models.push(option(id, label));
        if let Some(levels) = entry.get("supported_reasoning_levels").and_then(Value::as_array) {
            for level in levels {
                let effort = level
                    .as_str()
                    .or_else(|| level.get("effort").and_then(Value::as_str))
                    .map(str::trim)
                    .unwrap_or("");
                if !effort.is_empty() && !efforts.iter().any(|e| e == effort) {
                    efforts.push(effort.to_string());
                }
            }
        }
    }
    if models.is_empty() {
        return None;
    }
    efforts.sort_by_key(|effort| {
        CODEX_EFFORT_ORDER
            .iter()
            .position(|known| known == effort)
            .unwrap_or(CODEX_EFFORT_ORDER.len())
    });
    Some((models, efforts))
}

/// 解析 `grok models` 输出中的模型列表：`Available models:` 段内以 `-` / `*` 开头的行，
/// 去掉 `(default)` 后缀后取第一个空白分隔的 token（可能是 `grok-4.6` 或 `magpie/grok/grok-4.7`）。
/// 没有该段标题时扫描全部 bullet 行；解析不到任何模型时返回 None。
pub fn parse_grok_models(stdout: &str) -> Option<Vec<String>> {
    let has_section = stdout
        .lines()
        .any(|line| line.trim().starts_with("Available models:"));
    let mut in_section = !has_section;
    let mut ids: Vec<String> = Vec::new();
    for raw in stdout.lines() {
        let line = raw.trim();
        if line.starts_with("Available models:") {
            in_section = true;
            continue;
        }
        if !in_section {
            continue;
        }
        let Some(item) = line.strip_prefix("* ").or_else(|| line.strip_prefix("- ")) else {
            continue;
        };
        let item = item.trim();
        let item = item.strip_suffix("(default)").map(str::trim).unwrap_or(item);
        let id = item.split_whitespace().next().unwrap_or("");
        if id.is_empty() || id == DEFAULT_ID {
            continue;
        }
        if !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/' | '@'))
        {
            continue;
        }
        if !ids.iter().any(|existing| existing == id) {
            ids.push(id.to_string());
        }
    }
    if ids.is_empty() { None } else { Some(ids) }
}

/// 从一段混杂文本中扫描并解析所有顶层 JSON 对象（`opencode models --verbose` 的输出是
/// 每行模型 ID + 一个多行 JSON 对象的拼接）。括号计数时跳过字符串内的内容。
fn json_objects(text: &str) -> Vec<Value> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escaped = false;
    let mut start: Option<usize> = None;
    for (index, ch) in text.char_indices() {
        match start {
            None => {
                if ch == '{' {
                    start = Some(index);
                    depth = 1;
                    in_string = false;
                    escaped = false;
                }
            }
            Some(_) => {
                if in_string {
                    if escaped {
                        escaped = false;
                    } else if ch == '\\' {
                        escaped = true;
                    } else if ch == '"' {
                        in_string = false;
                    }
                } else if ch == '"' {
                    in_string = true;
                } else if ch == '{' {
                    depth += 1;
                } else if ch == '}' {
                    depth -= 1;
                    if depth == 0 {
                        let begin = start.take().unwrap_or(index);
                        let end = index + ch.len_utf8();
                        if let Ok(value) = serde_json::from_str::<Value>(&text[begin..end]) {
                            out.push(value);
                        }
                    }
                }
            }
        }
    }
    out
}

/// 解析 `opencode models --verbose` 输出：每个模型对象含 `providerID` / `id` / `name` /
/// `variants`。模型 ID 使用 `provider/model`（ACP 的 `set_config_option` 需要该格式）；
/// 展示名取 `name`；推理档次汇总所有模型的 `variants` 键并按固定顺序排序。
pub fn parse_opencode_catalog(stdout: &str) -> Option<(Vec<CatalogOption>, Vec<String>)> {
    let mut models: Vec<CatalogOption> = Vec::new();
    let mut variants: Vec<String> = Vec::new();
    for value in json_objects(stdout) {
        let Some(id) = value
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(provider) = value
            .get("providerID")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let full_id = format!("{provider}/{id}");
        if models.iter().any(|m| m.id == full_id) {
            continue;
        }
        let label = value
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&full_id);
        models.push(option(&full_id, label));
        if let Some(map) = value.get("variants").and_then(Value::as_object) {
            for key in map.keys() {
                if !variants.iter().any(|existing| existing == key) {
                    variants.push(key.clone());
                }
            }
        }
    }
    if models.is_empty() {
        return None;
    }
    variants.sort_by_key(|variant| {
        OPENCODE_EFFORT_ORDER
            .iter()
            .position(|known| known == variant)
            .unwrap_or(OPENCODE_EFFORT_ORDER.len())
    });
    Some((models, variants))
}

/// 解析 `opencode models` 的纯文本输出（每行一个 `provider/model`）：`--verbose` 失败时的降级路径。
pub fn parse_opencode_models(stdout: &str) -> Vec<CatalogOption> {
    let mut out: Vec<CatalogOption> = Vec::new();
    for raw in stdout.lines() {
        let id = raw.trim();
        if id.is_empty()
            || !id.contains('/')
            || id.chars().any(char::is_whitespace)
            || !id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | '@' | ':'))
        {
            continue;
        }
        if out.iter().any(|o| o.id == id) {
            continue;
        }
        out.push(option(id, id));
    }
    out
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

/// 读取某个 CLI 的命令输出（如 `--help` / `debug models`），超时或失败返回 None。
async fn read_output(bin: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(bin);
    executables::apply_child_env(&mut cmd, bin);
    cmd.args(args).kill_on_drop(true);
    let output = tokio::time::timeout(HELP_TIMEOUT, cmd.output()).await.ok()?.ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    if text.trim().is_empty() { None } else { Some(text) }
}

/// 读取某个 CLI 的 `--help`，超时或失败返回 None。
async fn read_help(bin: &str) -> Option<String> {
    read_output(bin, &["--help"]).await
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

fn builtin_grok() -> AgentCatalog {
    let mut models = vec![default_option("默认（CLI 配置）")];
    models.extend(GROK_FALLBACK_MODELS.iter().map(|id| option(id, model_label(id))));
    let efforts = with_default(
        GROK_EFFORTS.iter().map(|s| s.to_string()).collect(),
        "默认",
        effort_label,
    );
    AgentCatalog { models, efforts, live: false }
}

fn builtin_opencode() -> AgentCatalog {
    let mut models = vec![default_option("默认（CLI 配置）")];
    models.extend(OPENCODE_FALLBACK_MODELS.iter().map(|id| option(id, model_label(id))));
    let efforts = with_default(
        OPENCODE_EFFORT_ORDER.iter().map(|s| s.to_string()).collect(),
        "默认",
        effort_label,
    );
    AgentCatalog { models, efforts, live: false }
}

fn builtin_codex() -> AgentCatalog {
    let mut models = vec![default_option("默认（CLI 配置）")];
    models.extend(CODEX_FALLBACK_MODELS.iter().map(|id| option(id, model_label(id))));
    let efforts = with_default(
        CODEX_EFFORTS.iter().map(|s| s.to_string()).collect(),
        "默认",
        effort_label,
    );
    AgentCatalog { models, efforts, live: false }
}

/// 加载某个渠道的目录：优先读取本机 CLI，失败则回退到内置列表。
pub async fn load(agent_id: &str) -> AgentCatalog {
    match agent_id {
        "codex" => {
            let bin = codex::codex_bin();
            let Some(json) = read_output(&bin, &["debug", "models"]).await else {
                return builtin_codex();
            };
            match parse_codex_catalog(&json) {
                Some((models, efforts)) => {
                    let mut out_models = vec![default_option("默认（CLI 配置）")];
                    out_models.extend(models);
                    let effort_ids = if efforts.is_empty() {
                        CODEX_EFFORTS.iter().map(|s| s.to_string()).collect()
                    } else {
                        efforts
                    };
                    AgentCatalog {
                        models: out_models,
                        efforts: with_default(effort_ids, "默认", effort_label),
                        live: true,
                    }
                }
                None => builtin_codex(),
            }
        }
        "grok-build" => {
            let bin = grok::grok_bin();
            let Some(stdout) = read_output(&bin, &["models"]).await else {
                return builtin_grok();
            };
            match parse_grok_models(&stdout) {
                Some(ids) => AgentCatalog {
                    models: with_default(ids, "默认（CLI 配置）", model_label),
                    efforts: with_default(
                        GROK_EFFORTS.iter().map(|s| s.to_string()).collect(),
                        "默认",
                        effort_label,
                    ),
                    live: true,
                },
                None => builtin_grok(),
            }
        }
        "opencode" => {
            let bin = opencode::opencode_bin();
            if let Some((models, variants)) = read_output(&bin, &["models", "--verbose"])
                .await
                .as_deref()
                .and_then(parse_opencode_catalog)
            {
                let mut out_models = vec![default_option("默认（CLI 配置）")];
                out_models.extend(models);
                let effort_ids = if variants.is_empty() {
                    OPENCODE_EFFORT_ORDER.iter().map(|s| s.to_string()).collect()
                } else {
                    variants
                };
                AgentCatalog {
                    models: out_models,
                    efforts: with_default(effort_ids, "默认", effort_label),
                    live: true,
                }
            } else if let Some(plain) = read_output(&bin, &["models"]).await {
                let models = parse_opencode_models(&plain);
                if models.is_empty() {
                    builtin_opencode()
                } else {
                    let mut out_models = vec![default_option("默认（CLI 配置）")];
                    out_models.extend(models);
                    AgentCatalog {
                        models: out_models,
                        efforts: with_default(
                            OPENCODE_EFFORT_ORDER.iter().map(|s| s.to_string()).collect(),
                            "默认",
                            effort_label,
                        ),
                        live: true,
                    }
                }
            } else {
                builtin_opencode()
            }
        }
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
        if agent_id == "codex" {
            // Codex 没有 --effort 参数，推理强度是配置项
            args.push("-c".to_string());
            args.push(format!("model_reasoning_effort=\"{effort}\""));
        } else if agent_id == "opencode" {
            // OpenCode 把推理强度称为 variant（ACP 中对应 effort 配置项）
            args.push("--variant".to_string());
            args.push(effort.to_string());
        } else {
            args.push("--effort".to_string());
            args.push(effort.to_string());
        }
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
    fn parses_codex_catalog_and_efforts() {
        let json = r#"{"models":[
            {"slug":"gpt-5.5","display_name":"GPT-5.5","visibility":"list","supported_reasoning_levels":[{"effort":"low"},{"effort":"high"},{"effort":"max"}]},
            {"slug":"hidden-one","display_name":"Hidden","visibility":"hidden","supported_reasoning_levels":[{"effort":"minimal"}]},
            {"slug":"gpt-5.4","name":"GPT-5.4","visibility":"list","supported_reasoning_levels":["medium","low"]}
        ]}"#;
        let (models, efforts) = parse_codex_catalog(json).unwrap();
        assert_eq!(
            models.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect::<Vec<_>>(),
            vec![("gpt-5.5", "GPT-5.5"), ("gpt-5.4", "GPT-5.4")]
        );
        // 汇总并去重、按固定顺序排序
        assert_eq!(efforts, vec!["low", "medium", "high", "max"]);
    }

    #[test]
    fn rejects_empty_codex_catalog() {
        assert!(parse_codex_catalog("not json").is_none());
        assert!(parse_codex_catalog("{\"models\":[]}").is_none());
    }

    #[tokio::test]
    async fn codex_effort_uses_config_override() {
        let args = cli_args("codex", Some("default"), Some("high")).await.unwrap();
        assert_eq!(args, vec!["-c".to_string(), "model_reasoning_effort=\"high\"".to_string()]);
    }

    #[test]
    fn parses_grok_models_from_cli_output() {
        let stdout = "Model 'grok-4.6' is using its own API key.\n\nDefault model: magpie/grok/grok-4.7\n\nAvailable models:\n  - grok-4.6\n  - magpie/auto/glm-5.4\n  * magpie/grok/grok-4.7 (default)\n  - grok-4.6\n";
        assert_eq!(
            parse_grok_models(stdout).unwrap(),
            vec!["grok-4.6", "magpie/auto/glm-5.4", "magpie/grok/grok-4.7"]
        );
        assert!(parse_grok_models("no models here").is_none());
    }

    #[test]
    fn parses_opencode_verbose_catalog_and_variants() {
        let stdout = r#"opencode/deepseek-v4.1-flash-free
{
  "id": "deepseek-v4.1-flash-free",
  "providerID": "opencode",
  "name": "DeepSeek V4.1 Flash 1214 Free",
  "variants": { "low": {}, "high": {}, "max": {} }
}
cursorapi/grok-4.5
{
  "id": "grok-4.5",
  "providerID": "cursorapi",
  "name": "Grok 4.5",
  "variants": { "medium": {}, "high": {} }
}
"#;
        let (models, variants) = parse_opencode_catalog(stdout).unwrap();
        assert_eq!(
            models.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect::<Vec<_>>(),
            vec![
                ("opencode/deepseek-v4.1-flash-free", "DeepSeek V4.1 Flash 1214 Free"),
                ("cursorapi/grok-4.5", "Grok 4.5"),
            ]
        );
        assert_eq!(variants, vec!["low", "medium", "high", "max"]);
        assert!(parse_opencode_catalog("no json").is_none());
    }

    #[test]
    fn parses_opencode_plain_model_ids() {
        let models = parse_opencode_models("opencode/big-pickle\ncursorapi/grok-4.5\n\nbad line\nopencode/big-pickle\nno-slash\n");
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["opencode/big-pickle", "cursorapi/grok-4.5"]
        );
    }

    #[test]
    fn builtin_catalogs_start_with_default() {
        for c in [builtin_claude(), builtin_codebuddy(), builtin_codex(), builtin_grok(), builtin_opencode()] {
            assert_eq!(c.models[0].id, DEFAULT_ID);
            assert_eq!(c.efforts[0].id, DEFAULT_ID);
            assert!(!c.live);
        }
    }
}

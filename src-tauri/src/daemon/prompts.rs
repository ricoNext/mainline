//! 原型模式的提示词资产与模板 staging。
//!
//! 普通对话只使用 `chat_protocol::SYSTEM_PROMPT`；原型模式在其后追加裁剪自
//! OpenDesign OD Next 的核心策略、通用编排、原型任务档案（含多文件/语义命名规则）、
//! 6 个 Craft 规则文件，并在项目工作区 `.mainline/templates/` 下物化两套只读原型模板。
//! 所有资产通过 `include_str!` 编入二进制，不依赖运行时外部路径。

use std::path::Path;

use super::chat_mode::ChatMode;
use super::chat_protocol;

const CORE_SYSTEM_PROMPT: &str = include_str!("../../prompts/core-system-prompt.md");
const GENERAL_ORCHESTRATION: &str = include_str!("../../prompts/general-orchestration.md");
const QUESTION_FORM_PROTOCOL: &str = include_str!("../../prompts/prototype/question-form.md");
const PROTOTYPE_PROFILE: &str = include_str!("../../prompts/prototype/task-profile.md");

const CRAFT_TYPOGRAPHY: &str = include_str!("../../prompts/craft/typography.md");
const CRAFT_COLOR: &str = include_str!("../../prompts/craft/color.md");
const CRAFT_ANTI_AI_SLOP: &str = include_str!("../../prompts/craft/anti-ai-slop.md");
const CRAFT_STATE_COVERAGE: &str = include_str!("../../prompts/craft/state-coverage.md");
const CRAFT_ACCESSIBILITY: &str = include_str!("../../prompts/craft/accessibility-baseline.md");
const CRAFT_ANIMATION: &str = include_str!("../../prompts/craft/animation-discipline.md");

/// 项目工作区下物化模板的目录（隐藏目录，不会进入产物 diff）。
pub const TEMPLATES_DIR: &str = ".mainline/templates";

/// 两轮机制里，规划轮和生产轮各自的协议说明（与 `chat_protocol` 配套）。
const PROTOTYPE_TURN_PROTOCOL: &str = "\
## Mainline prototype turn protocol

Prototype mode runs as up to two turns started by Mainline:

- Planning turn: your reply is the plan. If the request authorizes building the
  prototype and the plan can be executed now, end that reply with the
  production-ready marker supplied in that turn's user message, on its own
  final line. Mainline detects the marker, hides it from the user, and starts
  the production turn automatically in the same conversation session.
- Production turn: Mainline sends a short instruction to execute the approved
  plan. Build and write the complete prototype deliverable (single-screen
  `index.html` or the multi-file structure approved in the plan) now. Do not
  emit the production-ready marker again.
- If the request is plan-only, a question, an ordinary answer, or a direct edit
  you already completed, omit the production-ready marker.
- A clarification reply uses the question-form protocol below. When a turn
  contains a question-form, emit the `<od-done>` marker immediately before the
  visible guidance and form, stop after the form, and omit the production-ready
  marker.

Never mention, explain, or quote either control marker. The production-ready
marker is distinct from the `<od-done key=\"...\"/>` completion marker described
above: in a planning reply, `<od-done>` appears immediately before the plan
(the readable answer), and the production-ready marker is the last non-empty
line after the plan. The production-ready marker is removed from the visible
transcript by Mainline just like `<od-done>`.";

/// 生产轮由 Mainline 注入的简短指令；不重复用户原文，依赖同一 CLI 会话的上下文。
pub const PRODUCTION_TURN_INSTRUCTION: &str = "\
Execute the plan from your previous reply now. The plan is accepted; build the prototype deliverable in the project workspace (single-screen `index.html`, or the multi-file semantic screen structure from the plan). Follow the selected template, read its reference files if you have not already, and write all required files (including shared css/js/assets and the `.artifact.json` manifest for multi-file deliverables). Do not emit the production-ready marker again.";

struct TemplateFile {
    /// 模板包内的相对路径
    path: &'static str,
    content: &'static str,
}

struct Template {
    id: &'static str,
    files: &'static [TemplateFile],
}

const WEB_PROTOTYPE_FILES: &[TemplateFile] = &[
    TemplateFile {
        path: "SKILL.md",
        content: include_str!("../../prompts/templates/web-prototype/SKILL.md"),
    },
    TemplateFile {
        path: "assets/template.html",
        content: include_str!("../../prompts/templates/web-prototype/assets/template.html"),
    },
    TemplateFile {
        path: "references/layouts.md",
        content: include_str!("../../prompts/templates/web-prototype/references/layouts.md"),
    },
    TemplateFile {
        path: "references/checklist.md",
        content: include_str!("../../prompts/templates/web-prototype/references/checklist.md"),
    },
];

const MOBILE_APP_FILES: &[TemplateFile] = &[
    TemplateFile {
        path: "SKILL.md",
        content: include_str!("../../prompts/templates/mobile-app/SKILL.md"),
    },
    TemplateFile {
        path: "assets/template.html",
        content: include_str!("../../prompts/templates/mobile-app/assets/template.html"),
    },
    TemplateFile {
        path: "references/layouts.md",
        content: include_str!("../../prompts/templates/mobile-app/references/layouts.md"),
    },
    TemplateFile {
        path: "references/checklist.md",
        content: include_str!("../../prompts/templates/mobile-app/references/checklist.md"),
    },
];

const TEMPLATES: &[Template] = &[
    Template { id: "web-prototype", files: WEB_PROTOTYPE_FILES },
    Template { id: "mobile-app", files: MOBILE_APP_FILES },
];

/// 按发送模式组装稳定的系统提示词（每轮相同，不含随机 key，利于缓存）。
pub fn system_prompt(mode: ChatMode) -> String {
    match mode {
        ChatMode::Chat => chat_protocol::SYSTEM_PROMPT.to_string(),
        ChatMode::Prototype => {
            let mut prompt = String::new();
            prompt.push_str(chat_protocol::SYSTEM_PROMPT);
            prompt.push_str("\n\n---\n\n");
            prompt.push_str(PROTOTYPE_TURN_PROTOCOL);
            prompt.push_str("\n\n---\n\n");
            prompt.push_str(QUESTION_FORM_PROTOCOL);
            prompt.push_str("\n\n---\n\n");
            prompt.push_str(CORE_SYSTEM_PROMPT);
            prompt.push_str("\n\n---\n\n");
            prompt.push_str(GENERAL_ORCHESTRATION);
            prompt.push_str("\n\n---\n\n");
            prompt.push_str(PROTOTYPE_PROFILE);
            prompt.push_str("\n\n---\n\n# Craft Rules\n\n");
            for (name, body) in [
                ("typography", CRAFT_TYPOGRAPHY),
                ("color", CRAFT_COLOR),
                ("anti-ai-slop", CRAFT_ANTI_AI_SLOP),
                ("state-coverage", CRAFT_STATE_COVERAGE),
                ("accessibility-baseline", CRAFT_ACCESSIBILITY),
                ("animation-discipline", CRAFT_ANIMATION),
            ] {
                prompt.push_str(&format!("## Craft: {name}\n\n"));
                prompt.push_str(body.trim());
                prompt.push_str("\n\n");
            }
            prompt.trim_end().to_string()
        }
    }
}

/// 全局规则的最大字符数（与前端 `CUSTOM_INSTRUCTIONS_MAX` 一致）。
pub const CUSTOM_INSTRUCTIONS_MAX_CHARS: usize = 5000;

/// 在按模式组装好的系统提示词后追加用户设置的全局规则。
/// 规则为空或只有空白时不追加；超长内容按字符截断，避免异常输入撑大提示词。
pub fn system_prompt_with_instructions(mode: ChatMode, instructions: Option<&str>) -> String {
    let mut prompt = system_prompt(mode);
    let text: String = instructions
        .unwrap_or("")
        .trim()
        .chars()
        .take(CUSTOM_INSTRUCTIONS_MAX_CHARS)
        .collect();
    if !text.is_empty() {
        prompt.push_str("\n\n---\n\n# User Instructions\n\n");
        prompt.push_str(
            "The user configured the following global rules in Mainline settings.\
             Follow them unless they conflict with the turn protocol and response rules above.\n\n",
        );
        prompt.push_str(&text);
    }
    prompt
}

/// 原型项目元数据提示：把创建时选择的平台/交付参数放进系统提示词，
/// 驱动跨平台拆分、落地页与 OS 小组件等 OpenDesign 规则。
pub fn project_metadata_hint(metadata: &crate::projects::ProjectMetadata) -> String {
    let mut lines = Vec::new();
    if let Some(platform) = metadata.platform.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        lines.push(format!("- platform: {platform}"));
    }
    if !metadata.platform_targets.is_empty() {
        lines.push(format!("- platformTargets: {}", metadata.platform_targets.join(", ")));
    }
    if metadata.include_landing_page {
        lines.push("- includeLandingPage: true (include `landing.html` as the entry overview)".to_string());
    }
    if metadata.include_os_widgets {
        lines.push("- includeOsWidgets: true (include requested OS widget/home-screen treatments)".to_string());
    }
    if let Some(entry) = metadata.entry_file.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        lines.push(format!("- entryFile: {entry} (preserve this entry unless the user asks to change it)"));
    }
    if let Some(intent) = metadata.intent.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        lines.push(format!("- intent: {intent}"));
    }
    if let Some(fidelity) = metadata.fidelity.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        lines.push(format!("- fidelity: {fidelity}"));
    }
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "\n\n---\n\n# Project Metadata\n\nApply these project-level prototype parameters together with the Multi-file prototype rules:\n\n{}\n",
        lines.join("\n")
    )
}

/// 原型模式下把项目元数据追加到系统提示词末尾；普通对话忽略。
pub fn system_prompt_with_project(
    mode: ChatMode,
    instructions: Option<&str>,
    metadata: &crate::projects::ProjectMetadata,
) -> String {
    let mut prompt = system_prompt_with_instructions(mode, instructions);
    if mode == ChatMode::Prototype {
        prompt.push_str(&project_metadata_hint(metadata));
    }
    prompt
}

/// 把两套模板包写到项目工作区的 `.mainline/templates/<id>/...`。
/// 每轮原型开始时覆盖写入，保证内容与当前应用版本一致；隐藏目录不会进入产物 diff。
pub fn stage_templates(workspace: &Path) -> Result<(), String> {
    let root = workspace.join(TEMPLATES_DIR);
    for template in TEMPLATES {
        for file in template.files {
            let dest = root.join(template.id).join(file.path);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|err| format!("创建模板目录失败（{}）：{err}", parent.display()))?;
            }
            std::fs::write(&dest, file.content)
                .map_err(|err| format!("写入模板文件失败（{}）：{err}", dest.display()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_mode_keeps_the_plain_chat_protocol() {
        assert_eq!(system_prompt(ChatMode::Chat), chat_protocol::SYSTEM_PROMPT);
    }

    #[test]
    fn custom_instructions_are_appended_to_both_modes() {
        let plain = system_prompt_with_instructions(ChatMode::Chat, Some("  始终用中文回答  "));
        assert!(plain.contains("# User Instructions"));
        assert!(plain.contains("始终用中文回答"));
        assert!(plain.starts_with(chat_protocol::SYSTEM_PROMPT));

        let prototype = system_prompt_with_instructions(ChatMode::Prototype, Some("不要使用紫色渐变"));
        assert!(prototype.contains("Mainline Prototype Core Strategy"));
        assert!(prototype.contains("不要使用紫色渐变"));
    }

    #[test]
    fn blank_or_long_custom_instructions_are_handled() {
        let blank = system_prompt_with_instructions(ChatMode::Chat, Some("   \n  "));
        assert_eq!(blank, chat_protocol::SYSTEM_PROMPT);

        let long = "中".repeat(CUSTOM_INSTRUCTIONS_MAX_CHARS + 10);
        let prompt = system_prompt_with_instructions(ChatMode::Chat, Some(&long));
        let block = prompt.split("# User Instructions").nth(1).unwrap();
        assert_eq!(block.matches('中').count(), CUSTOM_INSTRUCTIONS_MAX_CHARS);
    }

    #[test]
    fn prototype_prompt_contains_the_trimmed_assets_and_craft_rules() {
        let prompt = system_prompt(ChatMode::Prototype);
        assert!(prompt.contains("Mainline Prototype Core Strategy"));
        assert!(prompt.contains("Mainline General Orchestration"));
        assert!(prompt.contains("Mainline Prototype Task Profile"));
        for name in [
            "typography",
            "color",
            "anti-ai-slop",
            "state-coverage",
            "accessibility-baseline",
            "animation-discipline",
        ] {
            assert!(prompt.contains(&format!("## Craft: {name}")), "missing craft {name}");
        }
        assert!(prompt.contains("web-prototype"));
        assert!(prompt.contains("mobile-app"));
        assert!(prompt.contains("production-ready marker"));
        assert!(prompt.contains("Multi-file prototype rules"));
        assert!(prompt.contains("Semantic output file names"));
        assert!(prompt.contains("Screen-file-first"));
        assert!(prompt.contains("platformTargets"));
        assert!(prompt.contains("Mainline question-form protocol"));
        assert!(prompt.contains("<question-form id=\"discovery\""));
        // 适配后的资产不应再引用 OpenDesign 的专有文件或宿主
        assert!(!prompt.contains("OpenDesign"));
        assert!(!prompt.contains("DESIGN.md"));
        assert!(!prompt.contains("<artifact>"));
    }

    #[test]
    fn stages_both_templates_into_the_workspace_hidden_dir() {
        let dir = std::env::temp_dir().join(format!("mainline-prompts-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        stage_templates(&dir).unwrap();

        for (template, files) in [
            (
                "web-prototype",
                ["SKILL.md", "assets/template.html", "references/layouts.md", "references/checklist.md"],
            ),
            (
                "mobile-app",
                ["SKILL.md", "assets/template.html", "references/layouts.md", "references/checklist.md"],
            ),
        ] {
            for file in files {
                let path = dir.join(TEMPLATES_DIR).join(template).join(file);
                assert!(path.is_file(), "missing staged file {}", path.display());
                assert!(!std::fs::read_to_string(&path).unwrap().is_empty());
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

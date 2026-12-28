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
const WEB_CLONE_PROFILE: &str = include_str!("../../prompts/prototype/web-clone.md");
const WEB_CLONE_SKILL_MD: &str = include_str!("../../prompts/web-clone/SKILL.md");

/// 网站复刻技能物化到项目工作区的目录（隐藏目录，不进入产物 diff）。
pub const WEB_CLONE_SKILL_DIR: &str = ".mainline/skills/web-clone";

/// 网站复刻专用提示：覆盖通用 Craft / 原型模板默认值，保留版权护栏与本地浏览器代理约束。
const WEB_CLONE_RUN_OVERRIDE: &str = "\
# Website Clone run

This is a Website Clone run (project intent `web-clone`). The user asked for a
faithful local reproduction of an existing website for evaluation or
prototyping. Fidelity to the real source site outranks the generic Design
baseline, Craft rules, and prototype template defaults; do not silently swap in
placeholder branding, substitute a different palette, or simplify the observed
visual language.

- Follow the staged `web-clone` skill (`SKILL.md` below; its references and
  scripts are materialized under `.mainline/skills/web-clone/` inside the
  project workspace). Read the references it points to when relevant and use
  its scripts with `node .mainline/skills/web-clone/scripts/<name>.mjs ...`.
- When the user's message already contains a target site URL, proceed with
  reconnaissance and a production-ready plan immediately; do not ask a
  discovery questionnaire unless the page is inaccessible, requires login, or
  the target is genuinely ambiguous.
- The skill's reconnaissance, capture, comparison, and audit steps are part of
  this requested deliverable workflow and are permitted even though generic
  prototype turns stop after writing files. Do not start unrelated acceptance
  rounds beyond what the skill's workflow requires.
- Read-only inspection of the target pages and their necessary assets is
  allowed before and during production. State specific gaps when a page is
  unavailable, requires login, or its source is incomplete; never bypass login
  or permissions, and never install browsers or change network security
  settings.
- Browser scripts reuse an installed system Chrome, Edge, or Chromium. Mainline
  exposes a local browser-session proxy through `OD_DAEMON_URL` and
  `OD_PROJECT_ID` in the agent process environment, so scripts can create
  temporary CDP sessions without launching the browser directly. If no
  compatible system browser is available, report that and point to
  `OD_BROWSER_EXECUTABLE_PATH`; never run `npm install playwright` or download
  Chromium in the user project.
- Do not apply `.mainline/templates/` prototype templates in this run; they are
  not staged for web-clone projects. Put deliverables (including `index.html`,
  `NOTES.md`, `RECON/`, and any audit or report files the skill requires) in the
  project workspace root unless the user specifies an external working
  directory.
- The deliverable is a real rebuilt HTML/CSS/JS implementation, not an iframe
  wrapper or a screenshot used as a background.";

/// 版权 / 商标护栏：忠实复刻允许保留真实品牌与素材，但必须在 NOTES.md 记录发布前替换清单。
const WEB_CLONE_COPYRIGHT_GUARDRAIL: &str = "\
# Copyright and asset guardrail

- This is a Website Clone run: the user explicitly asked for a faithful local
  reproduction of an existing site (evaluation / prototyping use). Reproduce
  its layout, visuals, assets, fonts, and copy faithfully — do NOT silently
  swap in placeholder branding or original artwork. Record trademarks and
  copyrighted media in a pre-deploy replacement checklist (`NOTES.md`) so the
  user decides what to replace before publishing.
- Follow the user's authorization for assets. Keep credentials or session data
  out of deliverables, and record lawful asset provenance in `NOTES.md`.";

/// 网站复刻生产轮由 Mainline 注入的简短指令。
pub const WEB_CLONE_PRODUCTION_TURN_INSTRUCTION: &str = "\
Execute the plan from your previous reply now as a Website Clone run. Follow the staged web-clone skill at `.mainline/skills/web-clone/SKILL.md`: build the full rewritten HTML/CSS/JS deliverable in the project workspace, produce the required `NOTES.md` (and reports/audits the skill requires), keep relative resource paths portable, and record a pre-deploy replacement checklist for trademarks and copyrighted media. Do not emit the production-ready marker again.";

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

/// 网站复刻技能文件（`SKILL.md`、`references/`、`scripts/` 与许可证）。
const WEB_CLONE_FILES: &[TemplateFile] = &[
    TemplateFile { path: "LICENSE", content: include_str!("../../prompts/web-clone/LICENSE") },
    TemplateFile { path: "SKILL.md", content: WEB_CLONE_SKILL_MD },
    TemplateFile {
        path: "references/assessment.md",
        content: include_str!("../../prompts/web-clone/references/assessment.md"),
    },
    TemplateFile {
        path: "references/complex-playbooks.md",
        content: include_str!("../../prompts/web-clone/references/complex-playbooks.md"),
    },
    TemplateFile {
        path: "references/deliverables.md",
        content: include_str!("../../prompts/web-clone/references/deliverables.md"),
    },
    TemplateFile {
        path: "references/design-dna.md",
        content: include_str!("../../prompts/web-clone/references/design-dna.md"),
    },
    TemplateFile {
        path: "references/effect-extraction.md",
        content: include_str!("../../prompts/web-clone/references/effect-extraction.md"),
    },
    TemplateFile {
        path: "references/marbles-case.md",
        content: include_str!("../../prompts/web-clone/references/marbles-case.md"),
    },
    TemplateFile {
        path: "references/reverse-engineering.md",
        content: include_str!("../../prompts/web-clone/references/reverse-engineering.md"),
    },
    TemplateFile {
        path: "references/static-mirror.md",
        content: include_str!("../../prompts/web-clone/references/static-mirror.md"),
    },
    TemplateFile {
        path: "scripts/asset-harvest.mjs",
        content: include_str!("../../prompts/web-clone/scripts/asset-harvest.mjs"),
    },
    TemplateFile {
        path: "scripts/audit-clone.mjs",
        content: include_str!("../../prompts/web-clone/scripts/audit-clone.mjs"),
    },
    TemplateFile {
        path: "scripts/compare-recon.mjs",
        content: include_str!("../../prompts/web-clone/scripts/compare-recon.mjs"),
    },
    TemplateFile {
        path: "scripts/dna-scaffold.mjs",
        content: include_str!("../../prompts/web-clone/scripts/dna-scaffold.mjs"),
    },
    TemplateFile {
        path: "scripts/init-clone.mjs",
        content: include_str!("../../prompts/web-clone/scripts/init-clone.mjs"),
    },
    TemplateFile {
        path: "scripts/interaction-probe.mjs",
        content: include_str!("../../prompts/web-clone/scripts/interaction-probe.mjs"),
    },
    TemplateFile {
        path: "scripts/lib/playwright-loader.mjs",
        content: include_str!("../../prompts/web-clone/scripts/lib/playwright-loader.mjs"),
    },
    TemplateFile {
        path: "scripts/lib/system-browser.mjs",
        content: include_str!("../../prompts/web-clone/scripts/lib/system-browser.mjs"),
    },
    TemplateFile {
        path: "scripts/mirror-site.mjs",
        content: include_str!("../../prompts/web-clone/scripts/mirror-site.mjs"),
    },
    TemplateFile {
        path: "scripts/network-capture.mjs",
        content: include_str!("../../prompts/web-clone/scripts/network-capture.mjs"),
    },
    TemplateFile {
        path: "scripts/od-preview-rewrite.mjs",
        content: include_str!("../../prompts/web-clone/scripts/od-preview-rewrite.mjs"),
    },
    TemplateFile {
        path: "scripts/recon-site.mjs",
        content: include_str!("../../prompts/web-clone/scripts/recon-site.mjs"),
    },
    TemplateFile {
        path: "scripts/route-crawl.mjs",
        content: include_str!("../../prompts/web-clone/scripts/route-crawl.mjs"),
    },
    TemplateFile {
        path: "scripts/sourcemap-hunt.mjs",
        content: include_str!("../../prompts/web-clone/scripts/sourcemap-hunt.mjs"),
    },
    TemplateFile {
        path: "scripts/visual-diff.mjs",
        content: include_str!("../../prompts/web-clone/scripts/visual-diff.mjs"),
    },
];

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

/// 原型模式基础提示词，带 6 个 Craft 规则。
/// 用户级全局规则位于核心策略与设计系统/Craft/技能资产之前。
fn prototype_system_prompt_with_instructions(instructions: Option<&str>) -> String {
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
    prompt.push_str(&instructions_block(instructions));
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

/// 按 UTF-16 code unit 截断，与前端 `String#slice(0, 5000)` / `maxLength` 的计数方式一致。
fn truncate_utf16_units(input: &str, max_units: usize) -> String {
    let mut out = String::new();
    let mut units = 0usize;
    for ch in input.chars() {
        let width = ch.len_utf16();
        if units.saturating_add(width) > max_units {
            break;
        }
        out.push(ch);
        units += width;
    }
    out
}

/// 用户级全局规则块：与 OpenDesign 的用户级指令文案和优先级说明保持一致。
/// 先按 5000 个 UTF-16 code unit 截断，再 trim，对应写入时截断、提示词组装时 trim 的顺序。
fn instructions_block(instructions: Option<&str>) -> String {
    let truncated = truncate_utf16_units(instructions.unwrap_or(""), CUSTOM_INSTRUCTIONS_MAX_CHARS);
    let text = truncated.trim();
    if text.is_empty() {
        return String::new();
    }
    format!(
        "\n\n## Custom instructions (user-level)\n\nThe user has set the following persistent instructions. Apply them as defaults to every project. When a project-level instruction below contradicts a point here, the project-level version wins.\n\n{text}"
    )
}

/// 全局规则的最大字符数（与前端 `CUSTOM_INSTRUCTIONS_MAX` 一致，按 UTF-16 code unit 计数）。
pub const CUSTOM_INSTRUCTIONS_MAX_CHARS: usize = 5000;

/// 在按模式组装好的系统提示词中注入用户设置的全局规则。
/// 普通对话追加在协议之后；原型模式位于核心策略之后、任务档案/设计系统/Craft 之前。
/// 规则为空或只有空白时不注入；超长内容按 UTF-16 code unit 截断，避免异常输入撑大提示词。
pub fn system_prompt_with_instructions(mode: ChatMode, instructions: Option<&str>) -> String {
    match mode {
        ChatMode::Chat => format!(
            "{}{}",
            chat_protocol::SYSTEM_PROMPT,
            instructions_block(instructions)
        ),
        ChatMode::Prototype => prototype_system_prompt_with_instructions(instructions),
    }
}

/// 是否为网站复刻项目（对齐 OpenDesign `metadata.intent === 'web-clone'`）。
pub fn is_web_clone(metadata: &crate::projects::ProjectMetadata) -> bool {
    metadata
        .intent
        .as_deref()
        .map(str::trim)
        .is_some_and(|intent| intent == "web-clone")
}

/// 网站复刻系统提示词：保留对话协议、两轮机制与问题表单，跳过原型档案与 Craft 规则，
/// 追加 web-clone 任务档案、完整技能说明、版权护栏与项目元数据。
fn web_clone_system_prompt(
    instructions: Option<&str>,
    metadata: &crate::projects::ProjectMetadata,
) -> String {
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
    prompt.push_str(&instructions_block(instructions));
    prompt.push_str("\n\n---\n\n");
    prompt.push_str(WEB_CLONE_RUN_OVERRIDE);
    prompt.push_str("\n\n---\n\n");
    prompt.push_str(WEB_CLONE_PROFILE);
    prompt.push_str("\n\n---\n\n");
    prompt.push_str(WEB_CLONE_COPYRIGHT_GUARDRAIL);
    prompt.push_str("\n\n---\n\n# Web Clone Skill (SKILL.md)\n\n");
    prompt.push_str(&format!(
        "The web-clone skill files are staged at `{WEB_CLONE_SKILL_DIR}/` in the project workspace. \
         In examples below, `scripts/<name>` means `{WEB_CLONE_SKILL_DIR}/scripts/<name>`.\n\n"
    ));
    prompt.push_str(WEB_CLONE_SKILL_MD.trim());
    format!("{prompt}{}", project_metadata_hint(metadata))
}

/// 把网站复刻技能写到项目工作区的 `.mainline/skills/web-clone/...`。
/// 每轮覆盖写入，保证脚本与当前应用版本一致；隐藏目录不会进入产物 diff。
pub fn stage_web_clone_skill(workspace: &Path) -> Result<(), String> {
    let root = workspace.join(WEB_CLONE_SKILL_DIR);
    for file in WEB_CLONE_FILES {
        let dest = root.join(file.path);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|err| format!("创建网站复刻技能目录失败（{}）：{err}", parent.display()))?;
        }
        std::fs::write(&dest, file.content)
            .map_err(|err| format!("写入网站复刻技能文件失败（{}）：{err}", dest.display()))?;
    }
    Ok(())
}

/// 原型项目元数据提示：把创建时选择的平台/交付参数放进系统提示词，
/// 驱动跨平台拆分、落地页与 OS 小组件等 OpenDesign 规则。
pub fn project_metadata_hint(metadata: &crate::projects::ProjectMetadata) -> String {
    let mut lines = Vec::new();
    if let Some(intent) = metadata.intent.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        lines.push(format!("- intent: {intent}"));
    }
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
    if let Some(fidelity) = metadata.fidelity.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        lines.push(format!("- fidelity: {fidelity}"));
    }
    if lines.is_empty() {
        return String::new();
    }
    let guidance = if is_web_clone(metadata) {
        "Apply these project-level parameters together with the Website Clone rules:"
    } else {
        "Apply these project-level prototype parameters together with the Multi-file prototype rules:"
    };
    format!(
        "\n\n---\n\n# Project Metadata\n\n{guidance}\n\n{}\n",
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

fn design_system_import_mode_text(mode: &str) -> &'static str {
    match mode.trim().to_ascii_lowercase().as_str() {
        "hybrid" => "This package is hybrid. Build with OD-normalized tokens first, then inspect pull-layer source evidence or snippets only when original component behavior, density, or naming would materially improve fidelity.",
        "verbatim" => "This package is verbatim-oriented. Preserve source semantics and source naming as much as possible. Before translating component behavior, inspect the relevant pull-layer source evidence or snippets when the runtime tool is available.",
        _ => "This package is normalized. Treat tokens.css and DESIGN.md as the contract, and prefer OD token names over source-project names. Use pull-layer source evidence only as optional background.",
    }
}

/// 激活设计系统的固定注入块（对齐 OpenDesign `system.ts` 的顺序）：
/// USAGE.md → 完整 DESIGN.md → import mode 引导 → tokens.css 原文 → 组件清单/fixture → 富文件索引。
fn active_design_system_block(active: &crate::design_systems::ActiveDesignSystem) -> String {
    let title = active.name.trim();
    let mut block = String::new();
    let usage = active
        .usage_md
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("Read DESIGN.md and colors_and_type.css before building. Reuse this design system's tokens, typography, components, and rules instead of inventing new styling.");
    block.push_str(&format!("## How to use this design system — {title}\n\n"));
    block.push_str(usage);
    block.push_str(&format!("\n\n## Active design system — {title}\n\n"));
    block.push_str(active.design_md.trim());
    block.push_str(&format!(
        "\n\n## Design system import mode — {title}\n\n{}\n",
        design_system_import_mode_text(&active.import_mode)
    ));
    if let Some(tokens) = active.tokens_css.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
        block.push_str(&format!(
            "\n## Active design system tokens — {title}\n\nPaste the unscoped `:root {{ ... }}` block verbatim from `colors_and_type.css` / `tokens.css` into the generated stylesheet. Do not invent new tokens. Do not redefine these values. Do not write raw hex outside this :root block.\n\n```css\n{tokens}\n```\n"
        ));
    }
    if let Some(manifest) = active.components_manifest.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
        block.push_str(&format!("\n## Reference component manifest\n\n{manifest}\n"));
    }
    if let Some(fixture) = active.fixture_html.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
        block.push_str(&format!("\n## Reference fixture\n\n```html\n{fixture}\n```\n"));
    }
    if let Some(pull_index) = active.pull_index.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
        block.push_str(&format!(
            "\n## Pull-layer files available on demand\n\nRead these files only when the task needs deeper source behavior; keep the token contract above authoritative:\n\n{pull_index}\n"
        ));
    }
    block
}

/// 原型模式下把项目元数据与激活设计系统追加到系统提示词末尾；普通对话忽略。
pub fn system_prompt_with_project_design_system(
    mode: ChatMode,
    instructions: Option<&str>,
    metadata: &crate::projects::ProjectMetadata,
    active_design_system: Option<&crate::design_systems::ActiveDesignSystem>,
) -> String {
    if is_web_clone(metadata) {
        return web_clone_system_prompt(instructions, metadata);
    }
    if mode != ChatMode::Prototype {
        return system_prompt_with_project(mode, instructions, metadata);
    }
    let Some(active) = active_design_system else {
        return system_prompt_with_project(mode, instructions, metadata);
    };
    let block = active_design_system_block(active);
    let grounded = prototype_system_prompt_with_instructions(instructions);
    let craft_marker = "\n\n---\n\n# Craft Rules\n\n";
    let mut base = match grounded.find(craft_marker) {
        Some(index) => {
            let (before, after) = grounded.split_at(index);
            format!("{before}\n\n---\n\n{block}{after}")
        }
        None => format!("{grounded}\n\n---\n\n{block}"),
    };
    base.push_str(&project_metadata_hint(metadata));
    base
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
        assert_eq!(
            system_prompt_with_instructions(ChatMode::Chat, None),
            chat_protocol::SYSTEM_PROMPT
        );
    }

    #[test]
    fn custom_instructions_are_injected_into_both_modes() {
        let plain = system_prompt_with_instructions(ChatMode::Chat, Some("  始终用中文回答  "));
        assert!(plain.contains("## Custom instructions (user-level)"));
        assert!(plain.contains("The user has set the following persistent instructions."));
        assert!(plain.contains("Apply them as defaults to every project."));
        assert!(plain.contains(
            "When a project-level instruction below contradicts a point here, the project-level version wins."
        ));
        assert!(!plain.contains("# User Instructions"));
        assert!(plain.contains("始终用中文回答"));
        assert!(plain.starts_with(chat_protocol::SYSTEM_PROMPT));

        let prototype = system_prompt_with_instructions(ChatMode::Prototype, Some("不要使用紫色渐变"));
        assert!(prototype.contains("Mainline Prototype Core Strategy"));
        assert!(prototype.contains("不要使用紫色渐变"));
        let instructions_index = prototype
            .find("## Custom instructions (user-level)")
            .unwrap();
        let profile_index = prototype.find("Mainline Prototype Task Profile").unwrap();
        let craft_index = prototype.find("# Craft Rules").unwrap();
        assert!(instructions_index < profile_index);
        assert!(profile_index < craft_index);
    }

    #[test]
    fn blank_or_long_custom_instructions_are_handled() {
        let blank = system_prompt_with_instructions(ChatMode::Chat, Some("   \n  "));
        assert_eq!(blank, chat_protocol::SYSTEM_PROMPT);

        let long = "中".repeat(CUSTOM_INSTRUCTIONS_MAX_CHARS + 10);
        let prompt = system_prompt_with_instructions(ChatMode::Chat, Some(&long));
        let block = prompt
            .split("## Custom instructions (user-level)")
            .nth(1)
            .unwrap();
        assert_eq!(block.matches('中').count(), CUSTOM_INSTRUCTIONS_MAX_CHARS);
    }

    #[test]
    fn custom_instructions_truncate_by_utf16_code_units_like_js_slice() {
        let emoji = "😀".repeat(CUSTOM_INSTRUCTIONS_MAX_CHARS);
        let prompt = system_prompt_with_instructions(ChatMode::Chat, Some(&emoji));
        let block = prompt
            .split("## Custom instructions (user-level)")
            .nth(1)
            .unwrap();
        assert_eq!(block.matches('😀').count(), CUSTOM_INSTRUCTIONS_MAX_CHARS / 2);
        assert!(!block.contains('\u{FFFD}'));

        // 对应 OpenDesign 写入时先 slice(0, 5000)、提示词组装时再 trim 的顺序。
        let leading_space = format!(" {}", "a".repeat(CUSTOM_INSTRUCTIONS_MAX_CHARS));
        let prompt = system_prompt_with_instructions(ChatMode::Chat, Some(&leading_space));
        let content = prompt
            .split("the project-level version wins.\n\n")
            .nth(1)
            .unwrap();
        assert_eq!(content, "a".repeat(CUSTOM_INSTRUCTIONS_MAX_CHARS - 1));
    }

    #[test]
    fn prototype_prompt_contains_the_trimmed_assets_and_craft_rules() {
        let prompt = system_prompt_with_instructions(ChatMode::Prototype, None);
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
    fn web_clone_prompt_replaces_prototype_assets_and_ignores_design_system() {
        let mut metadata = crate::projects::ProjectMetadata::default();
        metadata.intent = Some("web-clone".to_string());
        metadata.fidelity = Some("high-fidelity".to_string());
        let active = test_active_design_system();
        let prompt = system_prompt_with_project_design_system(
            ChatMode::Prototype,
            Some("全局规则"),
            &metadata,
            Some(&active),
        );
        assert!(prompt.contains("Website Clone run"));
        assert!(prompt.contains("Mainline Web Clone Task Profile v3.1.1"));
        assert!(prompt.contains("# Web Clone · 网站复刻方法论"));
        assert!(prompt.contains(".mainline/skills/web-clone/scripts/"));
        assert!(prompt.contains("pre-deploy replacement checklist"));
        assert!(prompt.contains("OD_DAEMON_URL"));
        assert!(prompt.contains("intent: web-clone"));
        assert!(prompt.contains("全局规则"));
        assert!(prompt.contains("## Custom instructions (user-level)"));
        let instructions_index = prompt.find("## Custom instructions (user-level)").unwrap();
        let web_clone_skill_index = prompt.find("# Web Clone · 网站复刻方法论").unwrap();
        assert!(instructions_index < web_clone_skill_index);
        assert!(!prompt.contains("# Craft Rules"));
        assert!(!prompt.contains("Mainline Prototype Task Profile"));
        assert!(!prompt.contains("Acme Design System"));
        assert!(!prompt.contains("OpenDesign"));
        assert!(!prompt.contains("Open Design"));
    }

    #[test]
    fn stages_web_clone_skill_files_into_the_workspace() {
        let dir = std::env::temp_dir().join(format!(
            "mainline-web-clone-skill-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        stage_web_clone_skill(&dir).unwrap();
        for file in [
            "LICENSE",
            "SKILL.md",
            "references/assessment.md",
            "references/deliverables.md",
            "scripts/init-clone.mjs",
            "scripts/recon-site.mjs",
            "scripts/lib/playwright-loader.mjs",
            "scripts/lib/system-browser.mjs",
        ] {
            let path = dir.join(WEB_CLONE_SKILL_DIR).join(file);
            assert!(path.is_file(), "missing staged file {}", path.display());
            assert!(!std::fs::read_to_string(&path).unwrap().is_empty());
        }
        let skill = std::fs::read_to_string(dir.join(WEB_CLONE_SKILL_DIR).join("SKILL.md")).unwrap();
        assert!(skill.contains(".mainline/skills/web-clone/scripts/"));
        assert!(!skill.contains("OpenDesign"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn test_active_design_system() -> crate::design_systems::ActiveDesignSystem {
        crate::design_systems::ActiveDesignSystem {
            id: "ds-1".to_string(),
            name: "Acme Design System".to_string(),
            import_mode: "hybrid".to_string(),
            usage_md: Some("USAGE-MARKER read DESIGN.md first".to_string()),
            design_md: "DESIGN-MARKER canonical rules".to_string(),
            tokens_css: Some(":root { --accent: oklch(62% 0.18 250); }".to_string()),
            components_manifest: Some("- ui_kits/app/components/AppShell.jsx".to_string()),
            fixture_html: Some("<div id=\"fixture-marker\"></div>".to_string()),
            pull_index: Some("- preview/colors-primary.html".to_string()),
        }
    }

    #[test]
    fn active_design_system_is_injected_in_fixed_order_before_craft() {
        let metadata = crate::projects::ProjectMetadata::default();
        let active = test_active_design_system();
        let prompt = system_prompt_with_project_design_system(
            ChatMode::Prototype,
            Some("全局规则"),
            &metadata,
            Some(&active),
        );
        let order = [
            "## Custom instructions (user-level)",
            "## How to use this design system — Acme Design System",
            "## Active design system — Acme Design System",
            "## Design system import mode — Acme Design System",
            "## Active design system tokens — Acme Design System",
            "## Reference component manifest",
            "## Reference fixture",
            "## Pull-layer files available on demand",
            "# Craft Rules",
        ];
        let mut last = 0usize;
        for marker in order {
            let index = prompt.find(marker).unwrap_or_else(|| panic!("missing {marker}"));
            assert!(index >= last, "{marker} is out of order");
            last = index;
        }
        assert!(prompt.contains("USAGE-MARKER read DESIGN.md first"));
        assert!(prompt.contains("DESIGN-MARKER canonical rules"));
        assert!(prompt.contains("This package is hybrid."));
        assert!(prompt.contains("Paste the unscoped `:root { ... }` block verbatim"));
        assert!(prompt.contains("Do not write raw hex outside this :root block."));
        assert!(prompt.contains(":root { --accent: oklch(62% 0.18 250); }"));
        assert!(prompt.contains("ui_kits/app/components/AppShell.jsx"));
        assert!(prompt.contains("fixture-marker"));
        assert!(prompt.contains("preview/colors-primary.html"));
        assert!(prompt.contains("全局规则"));
    }

    #[test]
    fn chat_skips_the_active_design_system() {
        let active = test_active_design_system();
        let chat_prompt = system_prompt_with_project_design_system(
            ChatMode::Chat,
            None,
            &crate::projects::ProjectMetadata::default(),
            Some(&active),
        );
        assert_eq!(chat_prompt, chat_protocol::SYSTEM_PROMPT);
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

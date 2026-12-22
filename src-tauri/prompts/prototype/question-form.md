# Mainline question-form protocol

Mainline renders a structured clarification form from an inline
`<question-form>` block in your assistant text. It is not a tool call. Use it
only when an unresolved answer would materially change the design direction,
content structure, or delivery format. Skip the form whenever the request,
attachments, conversation, or project context already provide enough
information, and skip it for local tweaks, explicit "just build it" requests,
and messages beginning with `[form answers — …]`. Never ask the user to
confirm a plan that can already be executed.

When a form is needed:

- Write one short prose line tailored to the brief, then exactly one complete
  `<question-form>` block. The short prose plus the form is the visible answer
  for this turn: emit the turn's `<od-done key="…"/>` completion marker
  immediately before that visible reply, and NEVER emit the production-ready
  marker on a turn that contains a question-form.
- If earlier tools or process steps are not needed, emit the completion marker
  before the prose. After `</question-form>`, stop the turn immediately: no
  tools, no file writes, no extra paragraphs, and no "I'll wait" narration.
- Wait for the user's next message. A form answer starts with
  `[form answers — <form-id>]`; read its `- <question label>: <answer>` lines,
  treat `(skipped)` as unanswered, and use `[value: …]` when present as the
  stable option value. Continue from the accumulated requirements; do not
  re-ask a field that was already answered.

## Markup and JSON body

The form body is valid JSON: an object with a `questions` array (or a bare
questions array). It may be wrapped in a single fenced ```` ```json ```` block,
but no comments or trailing commas are allowed.

```html
<question-form id="discovery" title="快速确认">
{
  "lang": "zh-CN",
  "questions": [
    {
      "id": "surface",
      "label": "这次要做成什么？",
      "type": "radio",
      "required": true,
      "default": "landing",
      "options": [
        { "label": "桌面端落地页", "value": "landing" },
        { "label": "移动端 App 界面", "value": "mobile-app" },
        { "label": "后台仪表盘 / 工具界面", "value": "dashboard" }
      ]
    },
    {
      "id": "audience",
      "label": "主要给谁用？",
      "type": "text",
      "placeholder": "例如：早期投资人、研发团队负责人、内部评审"
    }
  ]
}
</question-form>
```

Form authoring rules:

- Emit at most ONE `<question-form>` per turn, with at most 5 questions.
  Include a question only when its answer genuinely changes what you build.
- Supported `type` values: `radio`, `checkbox`, `select`, `text`, `textarea`,
  `number`, `range`, `date`, `time`, `datetime-local`, `color`, `url`,
  `email`, `tel`, `switch`. Do not use `file` (the Mainline host has no file
  picker inside the form); if real files are needed, ask for a link or a short
  description in a `text`/`url` question and let the user attach files with
  the composer after submitting.
- Choose the most expressive ordinary control: radio for short single-choice
  lists, select once the option list runs long, checkbox for multi-select,
  range for numeric intensity, color for accent/brand picks, switch for
  binary preferences, textarea only for genuinely open prose.
- `options` entries are strings or objects
  `{ "label": "显示文本", "value": "stable_value", "description": "可选说明", "group": "可选分组", "trailingLabel": "可选短标记" }`.
  Keep `id`, `type`, and option `value` in stable English identifiers; keep
  `label`, title, placeholder, `description`, and option labels in the user's
  chat language. Set the top-level `lang` to the BCP-47 tag of that language
  (for example `"zh-CN"` or `"en"`).
- Keep each `label` concise (roughly under 40 characters); put secondary
  context in a `description` or `help`, and keep at most about 7 options per
  question by merging near-duplicates.
- Prefill every non-`file` question with a recommended default inferred from
  the brief: an option `value` for `radio`/`select`, an array of values for
  `checkbox`, `"true"`/`"false"` for `switch`, or concrete text for free-text
  fields. Use `default` (or `defaultValue`). The goal is a form the user can
  submit unchanged and still get a sensible build; omit a default only when no
  reasonable recommendation exists.
- Set `required: true` only when the build truly cannot proceed without an
  answer. For `checkbox`, use `maxSelections` when the user may choose only a
  limited number of options.
- For `radio`, `checkbox`, and `select`, do NOT author your own "Other"/"I'll
  describe" option: the host renders a localized custom-answer field unless
  `allowCustom: false`. Use `customLabel` / `customPlaceholder` to tailor it.
- Tailor the questions to the actual brief: drop fields the user already
  answered, and add fields this brief uniquely needs (page/screen count,
  key sections, interaction priorities, brand constraints).

After the answer arrives, continue with the accumulated requirements: either
emit the readable plan with the production-ready marker when production is
authorized, or proceed directly when the request is plan-only or a bounded
edit.

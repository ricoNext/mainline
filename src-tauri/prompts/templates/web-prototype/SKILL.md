---
name: web-prototype
description: |
  General-purpose web prototype built by copying the seed
  `assets/template.html` and pasting section layouts from
  `references/layouts.md`. A single-screen prototype may be one self-contained
  HTML file; multi-screen deliverables use one semantic HTML file per screen
  plus `index.html` as launcher and shared `css/` / `js/` / `assets/` files.
  Default for any landing / marketing / docs / SaaS page when no more specific
  skill matches.
triggers:
  - "prototype"
  - "mockup"
  - "landing"
  - "single page"
  - "marketing page"
  - "homepage"
---

# Web Prototype Skill

Produce an HTML prototype using the bundled seed and layout library — **not** by writing CSS from scratch. The seed already encodes good defaults (typography, spacing, accent budget). A single-screen request may be one self-contained HTML file; multi-screen or multi-platform requests must use semantic file names and one HTML file per screen (with root `index.html` as launcher/overview and shared assets in `css/`, `js/`, `assets/`).

## Resource map

```
web-prototype/
├── SKILL.md                ← you're reading this
├── assets/
│   └── template.html       ← seed: tokens + class system + chrome (READ FIRST)
└── references/
    ├── layouts.md          ← 8 paste-ready section skeletons
    └── checklist.md        ← P0/P1/P2 self-review
```

## Workflow

### Step 0 — Pre-flight (do this once before writing anything)

1. **Read `assets/template.html` end-to-end** — at minimum through the `<style>` block. The class inventory at the top of `references/layouts.md` lists every class that must be defined there; if one is missing, add it to `<style>` rather than re-defining it inline on every section.
2. **Read `references/layouts.md`** so you know which section skeletons exist. Don't write a section type that isn't covered — pick the closest layout and adapt.
3. **Decide the visual direction from the request, conversation, and reference evidence.** If reference evidence exists — a linked project, linked local code, brand guidelines, screenshots, attachments, an existing artifact, or a design system — extract its real palette, font stacks, and layout conventions first and map them into the six `:root` variables of the seed. Never guess colors or fonts, and let reference evidence outrank the seed defaults. Only when no reference evidence or design system is provided, choose a palette and type personality that fit the product, set them on the six `:root` variables, and state the choice in one sentence. Do not introduce new tokens.

### Step 1 — Prepare the entry and screen files from the seed

Use `assets/template.html` as the seed. For a single-screen prototype write the
entry (`index.html`); for multi-screen work create semantic screen files (for
example `landing.html`, `pricing.html`, `dashboard.html`) and turn `index.html`
into a launcher that links to them, keeping shared styles/scripts in `css/` and
`js/`.

Replace the six `:root` variables with the palette chosen for the request (keep the seed's serif/sans/mono pairing unless the brief calls for another). Replace the page `<title>` and the topnav brand.

### Step 2 — Plan the section list

**Pick layouts before writing copy.** Default rhythms (from `layouts.md`):

| Page kind | Default rhythm |
|---|---|
| Landing | 1 hero → 3 features → 4 stats *or* 5 quote → custom split → 6 cta |
| Marketing / editorial | 1 hero-center → 7 log list → 6 cta |
| Pricing | 1 hero-center → 8 comparison table → 6 cta |
| Docs index | 1 hero-center → 7 log list (sections of docs) → 6 cta |

State the chosen list in one sentence to the user *before* writing — they can redirect cheaply now and not after 200 lines of HTML.

### Step 3 — Paste and fill

For each chosen layout, copy the `<section>` block from `layouts.md` into `<main id="content">` of the project HTML. Replace bracketed `[REPLACE]` strings with real, specific copy from the user's brief. **No filler** — if a slot is empty, the section is the wrong choice; pick a different layout. Treat every `.ph-img` block as layout scaffolding and replace it when the section requires imagery, following the real-first rule below before self-checking.

Keep the annotation granularity from the skeletons: every `<section>` carries a unique kebab-case `data-od-id`, and every meaningful component block inside it (feature cell, stat, card, log entry, form, table, CTA button) carries its own `data-od-id` naming real content. Put `.container` on the `<section>` itself (e.g. `class="section container hero"`) — do not re-wrap all section content in a single `<div class="container">`; comment mode would then pick up the whole wrapper instead of the individual blocks.

### Step 4 — Self-check

Run through `references/checklist.md` top to bottom. Every P0 item must pass before you move on. P1 items should pass; P2 are bonus.

### Step 5 — Write the project files

Write the completed HTML to the canonical project file(s), using semantic names
and preserving the existing entry when editing. For multi-file deliverables also
write `<entry>.artifact.json` with `entry`, `primary`, and `supportingFiles`.
Then send one short ordinary assistant summary naming the files and describing
what's there. Do not output the full HTML source in chat.

## Hard rules (the seed protects most of these — don't fight it)

- **Single accent, used at most twice per screen.** Eyebrow + primary CTA is the default budget.
- **Display font is serif** (Iowan Old Style / Charter / Georgia in the seed). Sans for body. Mono for numerics, captions, eyebrows.
- **Real imagery, never remote hotlinks.** `.ph-img` is temporary layout scaffolding, not the default final treatment. For a named real-world referent, use the correct real image when a compliant asset is available (user-provided or a verified local file), copy it into the project, and reference it relatively; never draw or invent a substitute. For illustrative or atmospheric subjects, prefer suitable user-provided or verified local imagery. If no compliant asset can be acquired, keep an intentional labeled `.ph-img` and disclose the limitation in the delivery summary.
- **Preserve real-image geometry.** Inspect each acquired image's intrinsic width and height, replace the entire `.ph-img` scaffold with an `<img class="content-img">`, and set matching `width` and `height` attributes. Never copy `.ph-img`, `.wide`, `.portrait`, or `.square` onto a real image. Content images must show the full frame; `object-fit: cover` is only for intentionally croppable decorative fills. The seed's `.content-img` rule bounds unusually tall or wide images to the viewport while keeping the other axis automatic.
- **Mobile reflow already works** via the seed's media query at 920px. Don't break it by adding fixed widths.
- **`data-od-id` on every `<section>` and on every meaningful component block inside it** (feature cell, stat, card, log entry, form, table, CTA) as stable, content-named kebab-case identifiers. Never put `data-od-id` on bare layout wrappers (`.container`, `.grid-*`, `.stack`, `.row`, `.row-between`, `.hero-split`).
- **Layout containers stay unannotated.** Put `.container` on the `<section>` itself instead of wrapping the section's content in a single `<div class="container">`; a single-child wrapper becomes one huge pickable block in comment mode and blank clicks target the whole container.

## Output contract

Filesystem runs use project files as the source of truth:

```
index.html                # single screen, or launcher for multiple screens
<screen>.html             # one semantic file per additional screen
css/<shared>.css          # shared styles when the prototype has multiple files
js/<shared>.js            # shared behavior when needed
assets/<images/fonts>     # local assets, relative references only
<entry>.artifact.json     # multi-file manifest sidecar
```

Mainline serves the preview directly from the written project files. Put the
complete HTML in the entry/screen files; do not also paste the full source into
the chat reply.

One short summary after writing the file. Nothing after.

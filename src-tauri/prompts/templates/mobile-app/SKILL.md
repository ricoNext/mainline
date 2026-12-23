---
name: mobile-app
description: |
  A mobile-app screen rendered inside a pixel-accurate iPhone 15 Pro frame
  on the page. Built by copying the seed `assets/template.html` and pasting
  one screen archetype from `references/layouts.md`. Use when the brief asks
  for "mobile app", "iOS app", "Android app", "phone screen", or "app UI".
triggers:
  - "mobile app"
  - "ios app"
  - "android app"
  - "phone screen"
  - "app ui"
  - "app mockup"
  - "移动端"
  - "手机 app"
---

# Mobile App Skill

Produce a mobile-app prototype, framed inside a real-feeling iPhone 15 Pro device. A single-screen request may be one `index.html`; multi-screen or multi-platform requests use one semantic HTML file per screen (for example `feed.html`, `detail.html`, `checkout.html`) with `index.html` as a launcher/overview and shared assets in `css/` / `js/` / `assets/`.

## Resource map

```
mobile-app/
├── SKILL.md                ← you're reading this
├── assets/
│   └── template.html       ← seed: device frame + screen primitives (READ FIRST)
└── references/
    ├── layouts.md          ← 6 screen archetypes (Feed / Detail / Onboarding / Profile / Checkout / Focus)
    └── checklist.md        ← P0/P1/P2 self-review (anti-fake-device)
```

## Workflow

### Step 0 — Pre-flight

1. **Read `assets/template.html`** end-to-end through the `<style>` block. The Dynamic Island, status bar SVG icons, home indicator, side rails, and tab bar are all already drawn in HTML/SVG — do not re-implement them inline on each screen.
2. **Read `references/layouts.md`** so you know which 6 archetypes exist.
3. **Decide the visual direction from the request, conversation, and reference evidence.** If reference evidence exists — a linked project, linked local code, brand guidelines, screenshots, attachments, an existing artifact, or a design system — extract its real palette, font stacks, and layout posture first and map them into the six `:root` variables of the seed. Never guess colors or fonts, and let reference evidence outrank the seed defaults. Only when no reference evidence or design system is provided, choose a palette and type personality that fit the app, set them on the six `:root` variables, and state the choice in one sentence. Do not introduce new tokens.

### Step 1 — Copy the seed

Copy `assets/template.html` to the project root as the entry/screen file
(`index.html` for a single-screen prototype; semantic screen names with an
`index.html` launcher for multi-screen work). Replace the six `:root` variables with the palette chosen for the request (keep the seed's serif/sans/mono pairing unless the brief calls for another). Replace the page `<title>` and the caption above the device.

### Step 2 — Pick exactly one archetype

| Brief language | Use |
|---|---|
| feed, inbox, timeline, list, messages, notifications | A — Feed |
| article, post, item, recipe, song, product, song detail | B — Detail |
| sign-up, welcome, intro, walkthrough, tour | C — Onboarding |
| profile, account, user page, someone's bio | D — Profile |
| checkout, payment, order, form, settings step | E — Checkout |
| timer, map, dashboard widget, single big number | F — Focus / hero card |

A mobile screen does **one job**. If the brief seems to combine two, ship one screen and offer the other as a follow-up.

### Step 3 — Paste and fill

Copy the archetype block from `layouts.md` into `<main class="content">`, replacing the placeholder card. Fill bracketed text with real, specific copy from the brief. **Drop the `<nav class="tabbar">` block entirely** for archetypes that don't show one (B, C, E).

### Step 4 — Self-check

Run through `references/checklist.md`. Pay extra attention to:
- Frame still has the Dynamic Island, status bar SVGs, and home indicator
- Tap targets ≥ 44px
- One accent, used ≤ 2× on the screen
- Display headings still use `var(--font-display)` (serif)

### Step 5 — Write the project files

Write the completed HTML to the canonical project file(s), using semantic file
names for additional screens and preserving any existing entry. For multi-file
deliverables write `<entry>.artifact.json` with `entry`, `primary`, and
`supportingFiles`. Then send one short ordinary assistant summary naming the file and describing what's there. Do not output the full HTML source in chat.

## Hard rules

- **The phone is real.** Dynamic Island gap, SVG status icons, home indicator. The seed protects all three — don't rewrite the frame.
- **Single screen, single job per file.** When the request needs several screens,
  give each its own semantic HTML file and link them from an `index.html`
  launcher; each individual screen still does one job.
- **Accent budget = 2.** One active tab + one primary action is the default.
- **Numerics in mono** via `.num` class.
- **Display in serif** via `var(--font-display)`.
- **No external images** — use `.ph-img` placeholders.
- **Keep the seed's narrow-viewport fallback.** Below 430px the handset chrome collapses and the screen fills the viewport (used by Mainline's mobile preview frame). Don't remove that media query; it is what makes the screen usable inside the phone-sized canvas.

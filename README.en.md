# Mainline

[![GitHub release](https://img.shields.io/github/v/release/ricoNext/mainline?color=2563eb)](https://github.com/ricoNext/mainline/releases)
[![License: GPL v3](https://img.shields.io/badge/license-GPL--3.0-16a34a.svg)](./LICENSE)
[![Platform: macOS](https://img.shields.io/badge/platform-macOS-111827.svg)](#quick-start)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB.svg)](https://tauri.app)
[![React 19](https://img.shields.io/badge/React-19-61DAFB.svg)](https://react.dev)
[![GitHub stars](https://img.shields.io/github/stars/ricoNext/mainline?style=social)](https://github.com/ricoNext/mainline)

**One sentence in. A deliverable HTML prototype out.**

> **Mainline** is an open-source, **local-first AI prototyping and design workbench** for macOS. Describe a product, landing page, or mobile app in natural language, and Mainline drives your locally installed AI coding agent (**Claude Code**, **CodeBuddy Code**, **Codex CLI**, **Grok Build**, **OpenCode**, **Qoder CLI**, **Trae CLI**, **Pi**, **Qwen Code**, **Kimi CLI**, **DeepSeek CLI (Codewhale)**, **DeepSeek Harness**, or **MiMo Code**) to build high-fidelity, editable **HTML prototypes**, landing pages, and app mockups that you can preview live, iterate on in chat, and export.
>
> No coding, no cloud, no lock-in, no extra fees — just your existing AI CLI and a conversation.

[中文 README](./README.md) · [Download](https://github.com/ricoNext/mainline/releases) · [Issues](https://github.com/ricoNext/mainline/issues)

---

## Why Mainline?

### Chat is the design tool

Type your idea in the chat box — "A minimal SaaS landing page in blue and white", "a coffee shop ordering screen for mobile" — and Mainline understands the intent, picks the right template and design rules, and writes the page into the project folder. Everything streams live, including the agent's reasoning and tool calls.

### Live, WYSIWYG canvas

Generated prototypes appear immediately in the canvas as they are written. Switch between **desktop (1280), tablet (768), and mobile (390)** views with one click, or enter full-screen presentation mode and walk through the prototype like a slide deck.

### Designed to avoid "AI-looking" output

Purple gradients, generic indigo, rounded card soup, made-up metrics, Lorem ipsum — Mainline fights them by default:

- **Built-in design quality baseline**: contrast, type scale, spacing rhythm, motion duration, accessible focus states — measurable standards, not vibes.
- **Anti-AI-slop checker**: scans generated HTML for purple gradients, default indigo, emoji icons, fabricated stats, and placeholder copy, then feeds issues back to the agent to fix.
- **Templates and design systems**: web prototype and mobile app starters with tokens, layout skeletons, and self-review checklists.

### Iterate by talking, with version history

Not happy with v1? Just keep talking: "make the primary button teal", "add a pricing comparison section". AI edits the existing project and preserves what you already approved. Every generation round is saved as a **version** — browse, preview, and roll back in one click.

### Works with your local files

Bind a local working directory to each project so the agent can read your existing code and assets, and write output directly into your folder. Add **attachments** by file picker, paste, or drag-and-drop (screenshots, docs, design files) so the AI has full context.

### Local-first and private

- Projects, chats, and messages are stored in a local **SQLite** database — no cloud service required.
- Reuses your installed **Claude Code / CodeBuddy Code / Codex CLI / Grok Build / OpenCode / Qoder CLI / Trae CLI / Pi / Qwen Code / Kimi CLI / DeepSeek CLI (Codewhale) / DeepSeek Harness / MiMo Code** CLI, account, and subscription — no middleman fees.
- Generated prototypes are plain static HTML — export to **HTML / PNG / PDF** and share with anyone.

### Model and reasoning control

- Switch between **Claude Code**, **CodeBuddy Code**, **Codex CLI**, **Grok Build**, **OpenCode**, **Qoder CLI**, **Trae CLI**, **Pi**, **Qwen Code**, **Kimi CLI**, **DeepSeek CLI (Codewhale)**, **DeepSeek Harness**, and **MiMo Code** channels.
- Models and reasoning effort (low → max) are read from your local CLI; choose "default" to inherit CLI config.
- Set **global custom instructions** so every generation follows your brand or writing guidelines.

---

## Core features

| Feature | Description |
| --- | --- |
| Chat / Prototype mode | Toggle between everyday Q&A and the prototype generation flow |
| Prototype flow | Clarify (skippable) → plan → generate → deliver, in one conversation |
| Clarification form | AI asks structured questions when key details are missing, then continues |
| Execution trace | Reasoning, tool calls, and per-step timing grouped in one collapsible shell |
| Three-pane workspace | Projects / chat / canvas with draggable, responsive panes |
| Project management | Create, rename, duplicate, delete; switch projects while generating in background |
| Multi-device preview | Desktop 1280 / tablet 768 / mobile 390 |
| Presentation mode | Borderless or full-screen preview, Esc to exit |
| Version history | Automatic versions with search, preview, and one-click rollback |
| Attachments | Pick, paste, or drag files into the composer |
| Recoverable failures | Error cards with retry; resumes in-flight turns after reload |
| Export | HTML, HD PNG, PDF |
| Themes | Four color schemes: blue, teal, ink, sky |
| In-app updates | Silent update check with manual check and install in settings |

---

## Who is it for?

- **Product managers**: turn PRDs and rough ideas into clickable prototypes for review.
- **Designers**: generate first drafts and multiple directions fast; save energy for real design work.
- **Indie hackers / founders**: build credible landing pages and product sites without front-end skills.
- **Developers**: prototype UI ideas in natural language and iterate on the generated HTML directly.
- **Teams**: put brand rules into global custom instructions so everyone generates consistent UI.

---

## Quick start

### Requirements

- macOS (primary supported platform)
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code), CodeBuddy Code, Codex CLI, Grok Build, OpenCode, Qoder CLI, Trae CLI, Pi, Qwen Code, Kimi CLI, DeepSeek CLI (Codewhale), DeepSeek Harness, or MiMo Code installed and logged in (`claude` / `codebuddy` or alias `cbc` / `codex` / `grok` / `opencode` / `qodercli` / `traecli` / `pi` / `qwen` / `kimi` / `codewhale` (or `deepseek`) / `dsh` / `mimo` available in `PATH`)

### Install

Download the latest macOS `.dmg` from [GitHub Releases](https://github.com/ricoNext/mainline/releases), open it, and drag Mainline into Applications.

> You can override CLI paths with the `CLAUDE_BIN` / `CODEBUDDY_BIN` / `CODEX_BIN` / `GROK_BIN` / `OPENCODE_BIN` / `QODER_BIN` / `TRAE_CLI_BIN` / `PI_BIN` / `QWEN_BIN` / `KIMI_BIN` / `CODEWHALE_BIN` (or `DEEPSEEK_BIN`) / `DSH_BIN` / `MIMO_BIN` environment variables.

> Sign in to each CLI first: `opencode auth login`, `traecli login`, `kimi login`, `/auth` inside `qwen`, `mimo auth login`; for DeepSeek / Codewhale set `DEEPSEEK_API_KEY` or run `codewhale auth set --provider deepseek --api-key-stdin`. DeepSeek Harness requires the `open-design` profile installed in `dsh` (`dsh plugin --profile open-design add @open-design/dsh-runtime`). Pi, Claude Code, CodeBuddy, Codex, and Grok keep their existing login flows.

### Run from source

```bash
pnpm install
pnpm tauri dev     # development (Vite HMR + desktop window)
pnpm tauri build   # build installer
```

### Three steps

1. **Pick a channel**: choose Claude Code, CodeBuddy Code, Codex CLI, Grok Build, OpenCode, Qoder CLI, Trae CLI, Pi, Qwen Code, Kimi CLI, DeepSeek CLI (Codewhale), DeepSeek Harness, or MiMo Code in Settings, and a default model / reasoning effort.
2. **Describe your idea**: type what you want, turn on the Prototype toggle, press Enter.
3. **Preview and iterate**: watch the live canvas, export when happy, or keep chatting to refine.

---

## FAQ

### What is Mainline?

Mainline is an **AI prototyping tool and design workbench** for macOS that turns natural-language prompts into deliverable **HTML prototypes**, landing pages, and mobile app mockups using your local Claude Code, CodeBuddy Code, Codex CLI, Grok Build, OpenCode, Qoder CLI, Trae CLI, Pi, Qwen Code, Kimi CLI, DeepSeek CLI (Codewhale), DeepSeek Harness, or MiMo Code.

### How is it different from using Claude Code in a terminal?

Mainline wraps the generation flow in a visual desktop workspace: live preview canvas, device previews, presentation mode, version history with rollback, design-quality and anti-AI-slop checks, attachments, and HTML/PNG/PDF export — while still reusing your local CLI account and models.

### Is it free? Do I need an account or cloud service?

Mainline is licensed under GPL-3.0 and has no account system, cloud dependency, or extra fees. Data lives in local SQLite. You only need a working Claude Code, CodeBuddy Code, Codex CLI, Grok Build, OpenCode, Qoder CLI, Trae CLI, Pi, Qwen Code, Kimi CLI, DeepSeek CLI (Codewhale), DeepSeek Harness, or MiMo Code and its account. If you redistribute Mainline or a modified version, you must provide the corresponding source under GPL-3.0.

### What can it generate?

Landing pages, product sites, SaaS pages, mobile app screens, dashboards, and interactive HTML prototypes — all as plain static HTML you can edit, preview, and export.

### Does it upload my data?

No. Mainline is a local-first desktop app. Projects, chats, and generated prototypes stay on your machine.

---

## Tech stack

- **Desktop**: Tauri 2 (Rust)
- **Frontend**: React 19 + TypeScript + Vite + Tailwind CSS 4
- **Content rendering**: react-markdown + remark-gfm + Shiki
- **Local storage**: SQLite (rusqlite, bundled)
- **AI engine**: invokes local Claude Code / CodeBuddy Code / Codex CLI / Grok Build / OpenCode / Qoder CLI / Trae CLI / Pi / Qwen Code / Kimi CLI / DeepSeek CLI (Codewhale) / DeepSeek Harness / MiMo Code with streaming events

## Project structure

```
src/                       Frontend (React + TypeScript)
├── pages/workspace/       Workspace: project sidebar, chat, canvas, settings
├── hooks/                 State: chat, projects, preferences, attachments, updater
├── daemon/                Tauri API bindings
└── components/            Shared components
src-tauri/                 Backend (Rust / Tauri)
├── src/daemon/            Chat engine, event stream, prototypes, versions, checks
├── src/projects.rs        Projects and linked working directories
├── src/storage.rs         SQLite storage and migrations
└── prompts/               System prompts, design rules, prototype templates
docs/                      Capability trackers and gap analysis
design/                    Interaction design drafts
scripts/                   Release scripts
```

## Keywords

AI prototyping tool, AI prototype generator, AI design workbench, AI design tool, prompt to HTML, text to UI, AI landing page generator, AI UI generator, natural language UI builder, local-first AI design tool, Claude Code GUI, Claude Code desktop app, CodeBuddy Code, Codex CLI, Grok Build, OpenCode, Qoder CLI, Trae CLI, Pi, Qwen Code, Kimi CLI, DeepSeek, Codewhale, DeepSeek Harness, MiMo Code, interactive prototype, high-fidelity mockup, vibe coding, Tauri 2, React 19, macOS desktop app.

## Changelog

See [changelog.md](./changelog.md).

## License

Copyright (c) 2026 Rico

Starting with this change, Mainline is released under the [GNU General Public License v3.0](./LICENSE). You may run, study, modify, and redistribute it. If you redistribute the original or a modified version, you must provide the corresponding source and keep it under GPL v3.

Versions already published under MIT remain under the MIT license they were released with. Third-party dependencies, and MIT-licensed material in this repository that names its source, stay under their own licenses.

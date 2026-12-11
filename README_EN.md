<div align="center">

<img src="assets/logo-app-icon.png" width="72" height="72" alt="EasyTodo" />

# EasyTodo

**Lightweight Windows desktop todo companion built for AI workflows**

Zero built-in models · Zero API keys · Transparent taskbar strip · Native MCP & Skill

[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0A8155?style=flat-square&logo=windows&logoColor=white)](https://github.com/drydraft/easytodo/releases)
[![Release](https://img.shields.io/badge/Version-v1.0.1-10B276?style=flat-square)](https://github.com/drydraft/easytodo/releases)
[![Stack](https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-181B22?style=flat-square)](docs/ARCHITECTURE.md)
[![MCP](https://img.shields.io/badge/MCP-29%20Clients-10B276?style=flat-square)](docs/AI_INTEGRATION.md)
[![License](https://img.shields.io/badge/License-MIT-4D5856?style=flat-square)](LICENSE)

[简体中文](README.md) · **English**

[Quick Start](#quick-start) · [UI & Interaction](#ui--interaction) · [Developer Guide](#developer-guide) · [Build](#build)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/showcase-light.png" />
  <img src="assets/showcase-light.png" alt="EasyTodo UI Overview" width="100%" />
</picture>

---

## Workflow

1. **Always visible**: Frameless transparent strip embedded left of the Windows tray; press `Alt+Shift+T` or click the strip to toggle the popover.
2. **Manual or AI capture**: Quick-add with `#` project autocomplete, or tell any AI client to add tasks / paste chat screenshots for deduplicated batch creation.
3. **Accountable auto-complete**: When your AI completes a task, it checks it off with a one-line reason—flashing green on the taskbar and popping a non-activating toast with one-click swipe-dismiss or Undo.

---

## Quick Start

### 1. Install

Download and run `EasyTodo_*_x64-setup.exe` from [GitHub Releases](https://github.com/drydraft/easytodo/releases) (no admin required, installs to `%LocalAppData%\EasyTodo\`, built-in auto-update preserves registered MCP paths).

### 2. Connect AI Clients

First launch opens **AI Integrations** (reopen anytime from the tray menu or popover gear icon):

- **One-click setup**: Auto-detects 29 AI clients; toggle any switch (or **Enable All**) to back up existing configs to `%AppData%\EasyTodo\backups\`, register MCP, and install `SKILL.md`. Restart the client or open a new session.
- **T3 Code**: Copy `easytodo-mcp.exe` path from **Manual Guide → T3 Code** → T3 Code **Settings → Tools → Add MCP Server** (`easytodo`, `stdio`, paste Command, leave Args empty); or import directly from **Found in your agents** if Claude Code / Codex / Antigravity is already connected.

<details>
<summary>29 Supported AI Clients</summary>

| Category | One-Click Toggle | In-App Guide |
| :--- | :--- | :--- |
| **Terminal Agents** | Claude Code, Codex CLI, Pi Agent, Antigravity, Gemini CLI, OpenCode, Qwen Code CLI, Kimi Code CLI, iFlow CLI, GitHub Copilot CLI, Factory Droid CLI, Amp | — |
| **AI IDEs** | Cursor, Trae / Trae CN, Qoder, CodeBuddy, Windsurf, Kiro, VS Code, Cline, Roo Code, Kilo Code, Zed, Baidu Comate | Tongyi Lingma |
| **Desktop / Orchestrators** | Claude Desktop | T3 Code, WorkBuddy, Cherry Studio |

</details>

### 3. Daily Usage

- **Capture mid-task**: *"Add a todo to validate CSV export columns"* (auto-tagged with current project).
- **Screenshot to tasks**: Paste a Slack / Feishu / WeChat screenshot → *"Extract action items into EasyTodo"*.
- **Auto-complete**: After fixing a bug or passing tests, your AI calls `complete_todo` with a concise reason.

---

## UI & Interaction

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/interaction-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/interaction-light.png" />
  <img src="assets/interaction-light.png" alt="EasyTodo Core Interactions" width="100%" />
</picture>

| Surface | Key Interactions |
| :--- | :--- |
| **Taskbar Strip** | Wheel / arrows to cycle · Hover marquee for long titles · Drag left edge to resize (`112–420px`, double-click resets `188px`) · Click checkbox to complete in place · Click title for smart focus/toggle · Right-click native menu (auto-hides on fullscreen or vertical taskbar) |
| **Tray Popover** | Compact upward-stacked deck by default, hover expands smoothly (session height lock + overlay Undo/History prevent layout jump) · 6-dot handle drag-to-reorder (persists `sort_order`, auto-syncs pin boundary) · Tri-tone `6px` halftone waves: Complete (emerald L→R), Undo (amber R→L), Delete (crimson R→L) · Unified elastic scroll & floating arrowless scrollbar |
| **Background Toast** | Non-activating bottom-right card (pauses timer on hover) · Click body to focus item · Click `✓✓` for L→R emerald `6px` halftone dismiss & unread clear · Click **Undo** for R→L amber wipe & reopen · Right-click to dismiss |
| **Settings Hub** | Lazy-loaded, releases memory on close · **AI Integrations** (search, filter, switches, path inspector) · **Preferences** (hotkey recorder, theme, mute, autostart) · **Data** (migrate folder, Markdown / JSON export) |

<details>
<summary>Popover Keyboard Shortcuts</summary>

| Shortcut | Action |
| :--- | :--- |
| `Alt + Shift + T` | Global toggle popover |
| `/` or `N` | Focus quick-add (`#` for projects) |
| `↓` / `↑` or `J` / `K` | Move selection |
| `Space` or `X` | Complete selected (or grab handle & reorder with `↑/↓`) |
| `Enter` | Open / save inline editor (`Ctrl+Enter` in notes) |
| `P` | Toggle pin |
| `Delete` / `Backspace` | Delete selected (4s Undo) |
| `Ctrl + Z` | Undo last completion or deletion |
| `Esc` | Layered escape (cancel drag/edit → clear selection → reset filter → hide) |

</details>

---

## Developer Guide

### Architecture & Key Mechanics

Cargo Workspace + Tauri v2; desktop app and standalone `easytodo-mcp.exe` share `easytodo-core`:

```text
AI Client (stdio JSON-RPC) ─▶ easytodo-mcp.exe ─┬─▶ SQLite WAL (%AppData%\EasyTodo\easytodo.db)
                                                └─▶ Windows Named Pipe (150ms non-blocking) ─▶ EasyTodo.exe live refresh
```

- **Decoupled & offline-ready**: `easytodo-mcp.exe` accesses SQLite WAL directly (works even when the tray app is closed); live UI updates run over Named Pipe with zero open TCP ports.
- **Protocol guardrails**: `complete_todo` enforces non-empty `reason`; `add_todo` deduplicates per project; `batch_add_todos` coalesces notifications.
- **Win32 & rendering**: Strip and toast use `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST` (zero focus theft); `6px` halftone waves render on an unclipped on-demand 2D Canvas fading cleanly to `0px`; external config writes create timestamped backups, preserve TOML comments via `toml_edit`, and commit via atomic rename.

### MCP Tools (`easytodo-mcp.exe`)

| Tool | Description |
| :--- | :--- |
| `list_todos` | Query by `status` (`open`/`done`/`all`), `project`, `query`, `limit` |
| `list_projects` | List existing project tags and open counts |
| `add_todo` | Create a todo (same-project similarity deduplication) |
| `batch_add_todos` | Batch-create todos with a single coalesced notification |
| `complete_todo` | Mark done (**requires `reason`**), triggers taskbar & toast feedback |
| `reopen_todo` | Reopen a completed todo and refresh UI |
| `update_todo` | Partially update title, project, note, or pinned state |
| `delete_todo` | Delete a todo |

---

## Build

Requires Windows 10/11, Rust 1.80+ (`x86_64-pc-windows-msvc`), Node.js 20+, and `pnpm`.

```powershell
cargo test -p easytodo-core -p easytodo-mcp   # Rust core & MCP tests
pnpm --dir apps/desktop install               # Install frontend deps
pnpm --dir apps/desktop build                 # Typecheck & build UI
.\scripts\build-windows.ps1                   # Build release & NSIS installer
```

Artifacts: `target/release/` (`easytodo-desktop.exe`, `easytodo-mcp.exe`) and `target/release/bundle/nsis/EasyTodo_*_x64-setup.exe`.

```text
easytodo/
├── crates/easytodo-core/   # Models, SQLite WAL, Named Pipe, 29-client integrator, WinINet updater
├── crates/easytodo-mcp/    # Standalone single-binary stdio MCP server
├── apps/desktop/           # Tauri v2 desktop app (4 surfaces)
├── skills/easytodo/        # Official companion Skill (SKILL.md)
└── docs/                   # Design & architecture docs (Chinese)
```

Docs: [PRD](docs/PRD.md) · [Decisions](docs/DECISIONS.md) · [UI/UX Spec](docs/UI_DESIGN.md) · [AI Integration](docs/AI_INTEGRATION.md) · [Architecture](docs/ARCHITECTURE.md)

---

## License

[MIT](LICENSE)

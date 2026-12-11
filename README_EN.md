<div align="center">

<img src="assets/logo-app-icon.png" width="76" height="76" alt="EasyTodo" />

# EasyTodo

**A lightweight Windows desktop todo companion built for daily AI workflows**

Zero built-in models · Zero API keys · Transparent taskbar strip · Native MCP & Skill

[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0A8155?style=flat-square&logo=windows&logoColor=white)](https://github.com/drydraft/easytodo/releases)
[![Release](https://img.shields.io/badge/Version-v1.0.1-10B276?style=flat-square)](https://github.com/drydraft/easytodo/releases)
[![Stack](https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-181B22?style=flat-square)](docs/ARCHITECTURE.md)
[![MCP](https://img.shields.io/badge/MCP-29%20Clients-10B276?style=flat-square)](docs/AI_INTEGRATION.md)
[![License](https://img.shields.io/badge/License-MIT-4D5856?style=flat-square)](LICENSE)

[简体中文](README.md) · **English**

[Quick Start](#quick-start) · [UI & Interaction](#ui--interaction) · [Daily AI Workflows](#daily-ai-workflows) · [Developer Guide](#developer-guide) · [Build](#build)

</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/showcase-light.png" />
  <img src="assets/showcase-light.png" alt="EasyTodo UI Showcase: AI Integrations Hub, Tray Popover, Auto-Complete Toast, and Transparent Taskbar Strip" width="100%" />
</picture>

---

## Core Loop

1. **Always visible, zero clutter**: Embeds a frameless transparent todo strip left of the Windows tray; press `Alt+Shift+T` or click the strip to toggle the popover, click outside to dismiss.
2. **Capture manually or via AI**: Quick-add with `#` project autocomplete, or tell any AI client to add tasks / drop chat screenshots for batch extraction.
3. **Accountable auto-complete**: When your AI finishes a task, it checks it off with a one-line reason—flashing a green check on the taskbar for 3 seconds and showing a non-activating toast with one-click swipe-dismiss or Undo.

---

## Quick Start

### 1. Install

Download and run `EasyTodo_*_x64-setup.exe` from [GitHub Releases](https://github.com/drydraft/easytodo/releases):

- Installs per-user under `%LocalAppData%\EasyTodo\` with **no administrator prompt**;
- In-place upgrades keep registered MCP paths **intact**;
- Built-in silent update check supports one-click download and restart.

### 2. Connect AI Clients in One Click

First launch opens **AI Integrations** (reopen anytime from the tray menu or popover gear icon):

- **Auto-detects 29 popular AI clients**: Filter by category or press `/` to search;
- **Toggle to connect**: Backs up existing configs to `%AppData%\EasyTodo\backups\`, merges MCP cleanly, and installs `SKILL.md` (supports **Enable All** and clean one-click removal);
- **Restart the client or start a new session** to activate.

<details>
<summary>29 Supported AI Clients</summary>

| Category | One-Click Toggle (MCP + Skill / MCP) | Guided In-App Setup |
| :--- | :--- | :--- |
| **Terminal Agents** | Claude Code, Codex CLI, Pi Agent, Antigravity (Standalone), Gemini CLI, OpenCode, Qwen Code CLI, Kimi Code CLI, iFlow CLI, GitHub Copilot CLI, Factory Droid CLI, Amp | — |
| **AI IDEs** | Cursor, Trae / Trae CN, Qoder, CodeBuddy, Windsurf, Kiro, VS Code, Cline, Roo Code, Kilo Code, Zed, Baidu Comate | Tongyi Lingma |
| **Desktop / Orchestrators** | Claude Desktop | T3 Code, WorkBuddy, Cherry Studio |

</details>

### 3. Connect T3 Code

1. Copy the `easytodo-mcp.exe` path from **AI Integrations → Manual Guide → T3 Code**;
2. In T3 Code, open **Settings → Tools → Add MCP Server**: Name `easytodo`, Type `stdio`, paste the path into **Command**, leave **Args** empty (or import directly from **Found in your agents** if Claude Code / Codex / Antigravity is already enabled);
3. Start a new thread and ask *"Check my open todos in EasyTodo"* to verify; export or copy `SKILL.md` from the same guide tab if needed.

---

## UI & Interaction

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/interaction-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/interaction-light.png" />
  <img src="assets/interaction-light.png" alt="EasyTodo Core Interaction Flow: Upward Stacked Default, Hover Expansion & Drag Reorder, Tri-Tone 6px Halftone Waves" width="100%" />
</picture>

### 1. Transparent Taskbar Strip

Anchored left of the Windows system tray, adapting to light/dark taskbars and auto-hiding on fullscreen apps or auto-hidden/vertical taskbars.

| Action | Behavior |
| :--- | :--- |
| **Wheel / hover arrows** | Cycle open todos in place (`1/4` indicator) |
| **Hover truncated title** | Smooth marquee reveal; resets on leave |
| **Drag left edge** | Resize width (`112–420px`, persisted); **double-click** resets to `188px` |
| **Click left checkbox** | Complete the active item directly without opening the popover |
| **Click title text** | Opens & focuses item when closed; closes on second click of the same item; shifts focus smoothly after scrolling to another item |
| **Right-click** | Native menu (toggle strip, reset width, mute toasts, settings, check updates, quit) |

### 2. Tray Popover

Summon via `Alt+Shift+T`, clicking the taskbar strip, or clicking the tray icon; anchored above the taskbar and auto-hides on blur:

- **Upward stacked deck & hover expansion**: Opens as a compact upward-stacked deck (header keeps only `×` with an anti-misclick dead-zone); hovering the list (`95ms` intent delay) smoothly expands all cards and reveals mute/settings icons.
- **Session height lock**: Locks viewport height once expanded—completing, undoing, filtering, showing the 4s floating Undo bar, or opening the History sheet all animate in place with zero target drift.
- **Drag-to-reorder & pinning**: Left 6-dot grip handle supports pointer drag (edge auto-scroll, emerald drop indicator, `Esc` cancel, FLIP settle) and keyboard reorder (`Space` + `↑/↓`), persisted to SQLite `sort_order` and synced to the taskbar; dragging across the pin boundary updates pin state automatically.
- **Quick-add & inline edit**: Hit Enter to add, type `#` for project autocomplete (inherits active filter); click a card to edit title, notes, and project tags inline with CJK IME guards.
- **Tri-tone `6px` halftone waves**: **Complete** (emerald L→R wipe + self-drawing check), **Undo** (amber R→L reverse materialize), **Delete** (crimson R→L dissolve + 4s floating Undo bar).
- **Unified elastic scroll**: Nonlinear wheel damping paired with an arrowless floating `LinearScrollbar`; both wheel and thumb drag share the same `tanh` rubber-band curve and critically-damped return spring.

<details>
<summary>Full Popover Keyboard Shortcuts</summary>

| Shortcut | Action |
| :--- | :--- |
| `Alt + Shift + T` | Global toggle popover (customizable in Preferences) |
| `/` or `N` | Focus quick-add input |
| `↓` / `↑` or `J` / `K` | Move selection (`↓` from empty input enters list) |
| `Space` or `X` | Complete selected (or press `Space` on drag handle & reorder with `↑/↓`) |
| `Enter` | Open / save inline editor (`Ctrl+Enter` saves notes) |
| `P` | Toggle pin (smooth FLIP glide to top) |
| `Delete` / `Backspace` | Delete selected (4s Undo) |
| `Ctrl + Z` | Undo last completion or deletion |
| `Esc` | Layered escape: cancel drag/edit → clear selection → reset filter → hide |

</details>

### 3. Non-Activating Background Toast

Pops up in the bottom-right corner on AI completions, additions, or updates **without stealing keyboard focus**; auto-dismisses after ~3.4s (pauses on hover/focus):

- **Click body**: Opens the popover focused on the item (or Settings for updates);
- **Click `✓✓` icon**: Micro-rebound followed by a `900ms` **emerald `6px` halftone wave** wiping left-to-right and clearing the tray unread badge;
- **Click `Undo` / `View` / `Update`**: **Undo** fires a `680ms` reverse **amber `6px` halftone wave** right-to-left and reopens the todo;
- **Right-click**: Quiet instant dismiss (keeps in-place `6px` halftone wipe under Windows Reduced Motion).

### 4. Settings & Integrations Hub

Lazy-created on demand and destroyed on close for zero idle memory:

- **AI Integrations**: Search, category filter, instant switches, **Enable All**, inline config/Skill path inspector, and manual guides (T3 Code, Generic MCP JSON, Skill);
- **Preferences**: Custom hotkey recorder, Light / Dark / System theme, taskbar strip toggle, toast mute, start at login, auto update check;
- **Data & Backup**: Open SQLite/backup folders, migrate data directory (e.g., cloud-synced folder), export Markdown / JSON.

---

## Daily AI Workflows

- **Capture mid-task**: *"Add a todo to validate CSV export columns"* — auto-tagged with the current project without switching windows.
- **Screenshot to todos**: Drop a Slack / Feishu / WeChat screenshot and say *"Extract action items into EasyTodo"* — filters chatter, deduplicates, and creates everything via `batch_add_todos` with 1 coalesced toast.
- **Auto-complete with context**: After fixing a bug or passing tests, your AI calls `complete_todo` with a concise reason (e.g., *"Fixed WebSocket heartbeat timeout reset in ws_client.rs"*), updating your desktop instantly with one-click undo.

---

## Developer Guide

### Architecture & Key Decisions

Cargo Workspace + Tauri v2; the desktop app and standalone `easytodo-mcp.exe` share `easytodo-core`:

```text
AI Client (stdio JSON-RPC) ─▶ easytodo-mcp.exe ─┬─▶ SQLite WAL (%AppData%\EasyTodo\easytodo.db)
                                                └─▶ Windows Named Pipe (150ms non-blocking) ─▶ EasyTodo.exe live refresh
```

- **Offline-ready & zero-port IPC**: `easytodo-mcp.exe` accesses SQLite WAL directly (concurrent-safe even when the tray app is closed); live UI refreshes run over Windows Named Pipe with zero open TCP ports.
- **Zero built-in AI & protocol guardrails**: Standard `stdio` MCP handles CRUD while `SKILL.md` keeps tool usage disciplined; `complete_todo` enforces non-empty `reason` and `add_todo` deduplicates per project.
- **Non-activating Win32 & unclipped motion**: Strip and toast use `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST`; tri-tone `6px` halftone waves render on an on-demand 2D Canvas fading cleanly to `0px` with no hard-edge clipping.
- **Safe config mutation**: Every external config edit creates a timestamped backup under `%AppData%\EasyTodo\backups\`, merges JSON structurally, preserves TOML comments via `toml_edit`, and commits via atomic rename.

### MCP Tools (`easytodo-mcp.exe`)

| Tool | Purpose | Notes |
| :--- | :--- | :--- |
| `list_todos` | Query todos | Supports `status` (`open`/`done`/`all`), `project`, `query`, `limit` |
| `list_projects` | List projects | Returns existing project names and open counts |
| `add_todo` | Create todo | Same-project similarity duplicate check by default |
| `batch_add_todos` | Batch create | Built for screenshot extraction; coalesces into 1 notification |
| `complete_todo` | Complete todo | **Requires `reason`**; triggers taskbar flash & toast with Undo |
| `reopen_todo` | Reopen todo | Restores to `open` and refreshes UI |
| `update_todo` | Patch todo | Partially updates title, project, note, or pinned state |
| `delete_todo` | Delete todo | Invoked only when explicitly requested |

---

## Build

Requires Windows 10 / 11 (WebView2 included), Rust 1.80+ (`x86_64-pc-windows-msvc`), Visual Studio Build Tools, Node.js 20+, and `pnpm`.

```powershell
# Rust core & MCP tests
cargo test -p easytodo-core -p easytodo-mcp

# Install deps & build desktop UI
pnpm --dir apps/desktop install
pnpm --dir apps/desktop build

# Build release binaries & per-user NSIS installer
.\scripts\build-windows.ps1
```

Outputs: `target/release/` (`easytodo-desktop.exe`, `easytodo-mcp.exe`) and `target/release/bundle/nsis/EasyTodo_*_x64-setup.exe`.

```text
easytodo/
├── crates/
│   ├── easytodo-core/   # Models, SQLite WAL, Named Pipe IPC, 29-client integrator, WinINet updater
│   └── easytodo-mcp/    # Standalone single-binary stdio MCP server
├── apps/desktop/        # Tauri v2 desktop app (Popover / Taskbar Strip / Toast / Settings Hub)
├── skills/easytodo/     # Official companion Skill (SKILL.md)
├── scripts/             # Windows build & NSIS packaging scripts
└── docs/                # Design & architecture docs (Chinese)
```

Docs: [PRD](docs/PRD.md) · [Design Decisions](docs/DECISIONS.md) · [UI / UX Spec](docs/UI_DESIGN.md) · [AI Integration](docs/AI_INTEGRATION.md) · [Architecture](docs/ARCHITECTURE.md)

---

## License

[MIT](LICENSE)

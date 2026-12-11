<div align="center">

<img src="assets/logo-app-icon.png" width="76" height="76" alt="EasyTodo Logo" />

# EasyTodo

**A lightweight Windows desktop todo companion built for daily AI-assisted workflows**

Zero built-in models · Zero API keys · Transparent taskbar todo strip · Native MCP & Skill integration

[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0A8155?style=flat-square&logo=windows&logoColor=white)](https://github.com/drydraft/easytodo/releases)
[![Release](https://img.shields.io/badge/Version-v1.0.1-10B276?style=flat-square)](https://github.com/drydraft/easytodo/releases)
[![Stack](https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-181B22?style=flat-square)](docs/ARCHITECTURE.md)
[![Protocol](https://img.shields.io/badge/MCP-29%20AI%20Clients-10B276?style=flat-square)](docs/AI_INTEGRATION.md)
[![License](https://img.shields.io/badge/License-MIT-4D5856?style=flat-square)](LICENSE)

[简体中文](README.md) · **English**

[Quick Start](#quick-start) · [UI & Interaction Guide](#ui--interaction-guide) · [AI Workflows](#daily-ai-workflows) · [Design & Developer Notes](#design--developer-notes) · [Build from Source](#build-from-source)

</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/showcase-light.png" />
  <img src="assets/showcase-light.png" alt="EasyTodo product UI showcase: AI Integrations & Settings Hub, Tray Popover, Auto-Complete Toast with Checkmark Swipe-Dismiss, and Transparent Windows Taskbar Strip" width="100%" />
</picture>

<p align="center">
  <sub>EasyTodo panoramic overview (adapts automatically to GitHub Light / Dark theme): AI Integrations Hub · Tray Popover · AI Auto-Complete Toast · Transparent Taskbar Strip</sub>
</p>

---

## How It Works

Traditional todo apps force constant window switching and manual bookkeeping. **EasyTodo** stays invisible until needed and closes the loop with your existing AI coding and chat tools in three effortless steps:

1. **Always within reach, never in the way**: Lives quietly in the Windows system tray with a **frameless transparent todo strip** embedded directly to the left of the tray icons. Press `Alt+Shift+T` or click the strip to summon the popover; click outside and it vanishes.
2. **Capture manually, or toss messages to your AI**: Type in the quick-add bar (`#` autocompletes existing projects), mention a quick todo mid-coding inside your AI agent, or drop a chat screenshot (Feishu / WeChat / Slack / QQ) into your AI client to extract and batch-create actionable tasks.
3. **Clear, reversible auto-completion**: When your AI finishes a fix or task in a session, it checks off the matching todo with a concise one-line reason—flashing an emerald checkmark right on the taskbar strip for 3 seconds, showing a non-activating toast (click the breathable `✓✓` icon to wipe it away left-to-right with a `6px` emerald halftone wave, or **Undo** for a right-to-left amber wave), and logging the reason under **Completed Today**.

---

## Quick Start

### 1. Install (No Admin Required)

Download and run the latest `EasyTodo_*_x64-setup.exe` from [GitHub Releases](https://github.com/drydraft/easytodo/releases).

- Installs per-user under `%LocalAppData%\EasyTodo\` with **no administrator prompt**;
- Upgrades overwrite in place so MCP paths registered in your AI tools **never break**;
- Built-in silent update check notifies you in the tray menu, toast, and settings sidebar for one-click download and restart.

### 2. Connect Your AI Tools in One Click

On first launch, EasyTodo opens the **AI Integrations** hub (also accessible anytime from the tray menu or the popover gear icon):

- **Auto-detects 29 popular AI harnesses**: Covers terminal agents, AI IDEs, and desktop apps, with instant search (`/`) and category filters;
- **Toggle to connect**: Automatically backs up each existing config to `%AppData%\EasyTodo\backups\`, merges the `easytodo` MCP entry without touching other servers, and installs the companion `SKILL.md` where supported—or click **Enable All** to connect every detected tool at once;
- **Restart or open a new session**: Toggle off anytime for clean unregistration.

<details>
<summary>View all 29 supported AI clients</summary>

| Category | One-Click Toggle (MCP + Skill / MCP) | Guided In-App Setup |
| :--- | :--- | :--- |
| **Terminal Agents** | Claude Code, Codex CLI, Pi Agent, Antigravity (Standalone), Gemini CLI, OpenCode, Qwen Code CLI, Kimi Code CLI, iFlow CLI, GitHub Copilot CLI, Factory Droid CLI, Amp (Sourcegraph) | — |
| **AI IDEs** | Cursor, Trae / Trae CN, Qoder, CodeBuddy, Windsurf, Kiro (AWS), VS Code, Cline, Roo Code, Kilo Code, Zed, Baidu Comate | Tongyi Lingma |
| **Desktop / Orchestrators** | Claude Desktop | T3 Code, WorkBuddy, Cherry Studio |

</details>

### 3. Connect T3 Code (3 Steps)

T3 Code manages MCP tools per environment and exposes them to the active session harness (Codex, Claude Code, or Antigravity):

1. Open **AI Integrations → Manual Guide → T3 Code** in EasyTodo and copy the `easytodo-mcp.exe` path.
2. In T3 Code, go to **Settings → Tools → Add MCP Server**: set Name to `easytodo`, transport to `stdio`, paste the path into **Command**, and leave **Args** empty.
   > If you already enabled EasyTodo for standalone Claude Code, Codex, or Antigravity, you can also import it directly from **Found in your agents** in T3 Code.
3. Start a new thread and ask *"Check my open todos in EasyTodo"* to verify. Export or copy `SKILL.md` from the same guide tab if you want screenshot extraction and disciplined auto-completion rules.

---

## UI & Interaction Guide

EasyTodo is built around low-noise visual hierarchy and keyboard-first desktop ergonomics across four purpose-built surfaces:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/interaction-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/interaction-light.png" />
  <img src="assets/interaction-light.png" alt="EasyTodo core interaction triptych: Upward stacked compact deck, hover-expanded drag-to-reorder list, and tri-tone 6px halftone matrix waves" width="100%" />
</picture>

<p align="center">
  <sub>Core interaction flow: Upward Stacked Default · Hover-Intent Expansion & Drag Reorder · Tri-Tone 6px Halftone Matrix Waves</sub>
</p>

### 1. Transparent Taskbar Todo Strip

Anchored flush to the left of the Windows system tray icons, adapting automatically to light and dark taskbars. Automatically hides itself whenever a fullscreen app is active or the taskbar is auto-hidden/vertical.

| Action | Behavior |
| :--- | :--- |
| **Mouse wheel / hover arrows** | Silently cycle through open todos (`1/4` indicator) |
| **Hover truncated title** | Smooth marquee scroll reveals the full title; resets on leave |
| **Drag left edge handle** | Continuously resize width (`112–420px`, persisted); **double-click handle** or use tray menu to reset to `188px` |
| **Click left checkbox** | Complete the active item directly from the taskbar without opening the popover |
| **Right-click** | Open native menu (toggle strip, reset width, mute toasts, open settings, check updates, quit) |
| **Click item text (smart focus toggle)** | Deterministic single-click state machine with zero blur-reopen flicker:<br>• Popover closed → opens popover and elevates that open item straight to the front card in focus (or jumps to Completed Today for done items);<br>• Popover open & already focused on that item → closes popover;<br>• Scroll to another item and click → keeps popover open and shifts focus to the new item;<br>• Scroll away without clicking, scroll back, and click → closes popover cleanly. |

### 2. Tray Popover (`380 × adaptive..540` · Upward Stacked Deck & Hover Expansion)

Summon via `Alt+Shift+T`, clicking the taskbar strip, or clicking the tray icon. Anchored above the taskbar in a transparent shadow host, auto-hiding cleanly on blur.

- **Upward Stacked Focus & Hover-Intent Expansion**: Opens in a compact upward-stacked deck (front card at bottom, up to two rear cards peeking upward with stepped scale and zero wasted whitespace). Entering the compact shell gives an instant `+3px` anticipation lift, then after `95ms` hover-intent smoothly expands upward into full cards while utility icons stagger in once settled. Moving away folds it back after a calm `420ms` grace window; the top-right `×` close button forms a dead-zone in compact state so closing never accidentally triggers expansion.
- **Session Height Lock (Zero Target Drift)**: Once expanded, the viewport height locks for the session—completing, undoing, switching project filters, or toggling the History sheet never jumps the window height. Both the 4-second Undo bar and the History sheet slide in as in-place overlays so the footer trigger never shifts a single pixel under your cursor.
- **Drag-to-Reorder & Pinning**: Each expanded card offers a left 6-dot grip handle supporting pointer-captured dragging (edge auto-scroll, emerald drop indicator, `Esc` cancel, FLIP settle) and accessible keyboard reordering (`Space` to grab, `↑/↓` to move). Custom order persists in SQLite (`sort_order`) and syncs live to the taskbar strip; dragging across the pinned boundary updates pin state automatically.
- **Quick-Add & Inline Editing**: Type `#` to autocomplete existing projects (`↑/↓`, `Tab`/`Enter`) and inherit active filter tags automatically. Click a card to expand inline editing (title, notes, one-click project chips with CJK IME guards); click the title row again to save and collapse.
- **Tri-Tone `6px` Halftone Matrix Choreography**:
  - **Complete (Emerald · L→R)**: Translucent light veil → self-drawing glowing emerald checkmark → unclipped `6px` emerald halftone wave sweeps the card away;
  - **Undo (Warm Amber · R→L)**: Exact symmetric reverse—`6px` amber halftone wave materializes the card right-to-left → checkmark retracts → veil clears;
  - **Delete (Crimson · R→L)**: Subtle crimson veil & shrink pulse → `6px` crimson halftone wave sweeps leftward as the floating 4-second Undo bar catches it.
- **Unified Elastic Scrolling (`LinearScrollbar`)**: Crisp nonlinear wheel physics ("fast takeoff, silky landing") paired with an arrowless floating overlay scrollbar. Overscrolling past top/bottom—via wheel or thumb drag—drives the exact same `tanh` rubber-band curve and critically-damped return spring with a post-rebound dead-zone.

<details>
<summary>Full Popover Keyboard Shortcuts</summary>

| Shortcut | Action |
| :--- | :--- |
| `Alt + Shift + T` | Global toggle popover (customizable in Preferences) |
| `/` or `N` | Focus quick-add input |
| `↓` / `↑` or `J` / `K` | Move row selection (`↓` from empty quick-add enters the list) |
| `Space` or `X` | Complete selected todo (or press `Space` on a drag handle to grab and reorder with `↑/↓`) |
| `Enter` | Open / save inline editor (`Ctrl+Enter` saves from the notes textarea) |
| `P` | Toggle pin on selected todo (smooth FLIP glide to top) |
| `Delete` / `Backspace` | Delete selected todo (crimson halftone dissolve, 4s floating Undo bar) |
| `Ctrl + Z` | Undo last completion or deletion (amber halftone reverse materialize) |
| `Esc` | Layered escape: cancel drag/edit → clear selection → reset filter → hide popover |

</details>

### 3. Non-Activating Background Toast (`396 × 116`)

Appears in the bottom-right corner for AI completions, AI additions, and app updates **without stealing keyboard focus** from your editor or terminal. Auto-dismisses after ~3.4 seconds (pauses on hover or keyboard focus):

- **Click card body**: Opens the popover and surfaces the referenced item right at the front in focus (or opens Settings for update alerts).
- **Click the breathable `✓✓` double-check icon**: Background-free and borderless at rest—matching the popover header icons; hovering reveals a whisper-light neutral tint as both parallel strokes bloom into emerald. Clicking gives a subtle micro-rebound and fires an unclipped 2D Canvas **`6px` ordered emerald halftone wave** (`900ms`, left-to-right) to dissolve the toast while clearing the tray unread badge.
- **Click `Undo` / `View` / `Update`**: Clicking **Undo** triggers a reverse **`6px` warm amber halftone wave** (`680ms`, right-to-left) and reopens the todo; **View / Update** jumps straight to the target view.
- **Right-click**: Quiet instant dismiss. When Windows Reduced Motion is active, spatial scale/translation is suppressed while preserving the user-initiated in-place `6px` halftone wipe.

### 4. Settings & AI Integrations Hub (`780 × 520`)

Lazy-created on demand and destroyed on close so it uses zero idle memory:

- **AI Integrations**: Search, category filter, instant per-client switches, batch **Enable All**, expandable inline path inspector (copy config path / open folder), and dedicated **T3 Code / Generic MCP JSON / Companion Skill** manual guides.
- **Preferences**: Custom global hotkey recorder, Light / Dark / System theme switcher, taskbar strip toggle, notification mute, silent start at login, and auto update check.
- **Data & Backup**: Open SQLite & backup folders, migrate data directory (e.g., into a cloud-synced folder), and export todos to Markdown or JSON.

---

## Daily AI Workflows

Once MCP and `SKILL.md` are connected, use natural language inside any supported AI client:

- **Capture mid-task**: Say *"Add a todo to validate CSV export columns"* while coding—your AI tags it with the current repo name without breaking your flow.
- **Turn chat screenshots into todos**: Paste a screenshot or message block from Slack/Teams/Feishu/WeChat and say *"Extract action items into EasyTodo"*—your AI filters out chatter, checks for duplicates, and uses `batch_add_todos` to create everything with a single quiet notification.
- **Automatic completion with accountability**: After fixing a bug or finishing a task, your AI checks open todos for the project and calls `complete_todo` with a human-readable summary (e.g., *"Fixed WebSocket heartbeat timeout reset in ws_client.rs and verified tests"*), triggering instant desktop feedback with one-click undo.

---

## Design & Developer Notes

### Intentional Product & UX Decisions

1. **Zero built-in AI, 100% native companion**: No embedded models, no duplicate chat pane, and no API keys to maintain. Standard `stdio` MCP handles reliable CRUD while `SKILL.md` keeps tool calls disciplined and token-efficient.
2. **Accountable auto-completion**: `complete_todo` requires a non-empty `reason` at the protocol level. Paired with duplicate detection, a 3-second taskbar flash, toast undo, and 4-second popover undo, automated completion stays transparent and stress-free.
3. **Zero focus theft, spatial stability & unclipped motion**: Both the taskbar strip and toast use Win32 `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST` so typing is never interrupted. Session height locking and in-place overlays prevent target drift during edits, while the on-demand 2D Canvas `6px` halftone matrix fades every dot smoothly to `0px` with zero rectangular hard-edge clipping.
4. **Safe config mutation**: Every external AI config write creates a timestamped backup under `%AppData%\EasyTodo\backups\` first, performs lossless structural merges (using `toml_edit` for TOML to preserve comments and formatting), and commits via atomic rename.

### Lightweight Runtime Overview

EasyTodo is organized as a **Cargo Workspace + Tauri v2** app where the desktop shell and standalone MCP server share a single `easytodo-core` crate backed by local SQLite (WAL mode):

```text
AI Client (stdio JSON-RPC) ─▶ easytodo-mcp.exe ─┬─▶ Local SQLite WAL (%AppData%\EasyTodo\easytodo.db)
                                                └─▶ Windows Named Pipe (150ms non-blocking push) ─▶ EasyTodo.exe live UI refresh
```

- **Works even when the tray app is closed**: `easytodo-mcp.exe` reads/writes SQLite directly. When `EasyTodo.exe` is running, lightweight Named Pipe notifications refresh the popover, taskbar strip, and toast in real time with zero open TCP ports.
- For SQLite schema details, IPC payloads, and per-client config paths, see [ARCHITECTURE.md](docs/ARCHITECTURE.md) and [AI_INTEGRATION.md](docs/AI_INTEGRATION.md).

### MCP Tools (`easytodo-mcp.exe`)

| Tool | Purpose | Notes |
| :--- | :--- | :--- |
| `list_todos` | Query todos | Supports `status` (`open`/`done`/`all`), `project`, `query`, `limit` |
| `list_projects` | List project tags | Returns existing project names & open counts for consistent tagging |
| `add_todo` | Create a todo | Checks for high-similarity open duplicates in the same project by default |
| `batch_add_todos` | Batch-create todos | Built for screenshot extraction; coalesces into 1 desktop notification |
| `complete_todo` | Mark todo done | **Requires one-line `reason`**; triggers taskbar flash & toast with Undo |
| `reopen_todo` | Reopen todo | Restores a completed todo to `open` and refreshes UI |
| `update_todo` | Patch todo fields | Partially updates title, project, note, or pinned state |
| `delete_todo` | Delete todo | Only invoked when explicitly requested |

---

## Build from Source

### Prerequisites

- Windows 10 / 11 (WebView2 Runtime included)
- Rust 1.80+ (`x86_64-pc-windows-msvc`) & Visual Studio Build Tools
- Node.js 20+ & `pnpm`

### Commands

```powershell
# Run Rust core & MCP protocol tests
cargo test -p easytodo-core -p easytodo-mcp

# Typecheck & build desktop frontend
pnpm --dir apps/desktop install
pnpm --dir apps/desktop build

# Build release binaries & per-user NSIS installer
.\scripts\build-windows.ps1
```

Outputs are written to `target/release/` (`easytodo-desktop.exe`, `easytodo-mcp.exe`) and `target/release/bundle/nsis/EasyTodo_*_x64-setup.exe`.

### Repository Layout & Docs

```text
easytodo/
├── crates/
│   ├── easytodo-core/      # Shared Rust core (models, SQLite WAL, Named Pipe IPC, 29-client integrator, WinINet updater)
│   └── easytodo-mcp/       # Standalone single-binary stdio MCP server (easytodo-mcp.exe)
├── apps/desktop/           # Tauri v2 desktop app (Popover / Taskbar Strip / Toast / Settings & Integrations Hub)
├── skills/easytodo/        # Official companion Skill (SKILL.md)
├── scripts/                # Windows build & NSIS packaging script
├── docs/                   # PRD, Decisions, UI Spec, Architecture, and AI Integration specs (Chinese)
└── assets/                 # Brand icons, tray icons, and light/dark UI showcase renders
```

- [PRD](docs/PRD.md) · [Design Decisions](docs/DECISIONS.md) · [UI / UX Design Spec](docs/UI_DESIGN.md) · [AI Integration Spec](docs/AI_INTEGRATION.md) · [Architecture](docs/ARCHITECTURE.md)

---

## License

Released under the [MIT License](LICENSE).

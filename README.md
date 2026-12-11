<div align="center">

<img src="assets/logo-app-icon.png" width="72" height="72" alt="EasyTodo" />

# EasyTodo

**面向 AI 协作的 Windows 轻量桌面待办工具**

零内置模型 · 零 API Key · 任务栏透明待办条 · 原生 MCP & Skill

[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0A8155?style=flat-square&logo=windows&logoColor=white)](https://github.com/drydraft/easytodo/releases)
[![Release](https://img.shields.io/badge/Version-v1.0.1-10B276?style=flat-square)](https://github.com/drydraft/easytodo/releases)
[![Stack](https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-181B22?style=flat-square)](docs/ARCHITECTURE.md)
[![MCP](https://img.shields.io/badge/MCP-29%20Clients-10B276?style=flat-square)](docs/AI_INTEGRATION.md)
[![License](https://img.shields.io/badge/License-MIT-4D5856?style=flat-square)](LICENSE)

**简体中文** · [English](README_EN.md)

[快速开始](#快速开始) · [界面与交互](#界面与交互) · [开发者指南](#开发者指南) · [本地构建](#本地构建)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/showcase-light.png" />
  <img src="assets/showcase-light.png" alt="EasyTodo UI 全景展示" width="100%" />
</picture>

---

## 核心闭环

1. **桌面常驻**：托盘左侧嵌入透明待办条，`Alt+Shift+T` 或单击待办条呼出主面板。
2. **随手建单 / AI 建单**：手动输入（`#` 联想项目），或在任意 AI 工具中口述待办、贴入聊天截图批量拆解（自动防重、合并通知）。
3. **AI 自动完结**：AI 完成对应任务后自动划掉并记录一句原因，同步触发任务栏绿勾与右下角无焦点提示（支持一键划开消未读或撤销）。

---

## 快速开始

### 1. 安装

从 [GitHub Releases](https://github.com/drydraft/easytodo/releases) 下载并运行 `EasyTodo_*_x64-setup.exe`（免管理员权限，默认安装至 `%LocalAppData%\EasyTodo\`，内置自动更新，升级不断链）。

### 2. 接入 AI 工具

首次安装自动打开 **AI 工具接入** 中心（后续可从托盘右键或面板齿轮进入）：

- **一键接入**：扫描本机 29 款主流 AI 客户端，拨动开关（或点 **全部开启**）即自动备份原配置至 `%AppData%\EasyTodo\backups\`，写入 MCP 并同步部署 `SKILL.md`。重启客户端或新开会话生效。
- **T3 Code 手动接入**：在 **手动引导 → T3 Code** 复制 `easytodo-mcp.exe` 路径 → T3 Code **Settings → Tools → Add MCP Server**（Name `easytodo`，Type `stdio`，填入 Command，Args 留空）；如已接入本机 Claude Code / Codex / Antigravity，可直接从 **Found in your agents** 一键导入。

<details>
<summary>支持的 29 款 AI 客户端清单</summary>

| 分类 | 一键开关接入 | 客户端内引导 |
| :--- | :--- | :--- |
| **终端 Agent** | Claude Code、Codex CLI、Pi Agent、Antigravity、Gemini CLI、OpenCode、Qwen Code CLI、Kimi Code CLI、iFlow CLI、GitHub Copilot CLI、Factory Droid CLI、Amp | — |
| **AI IDE** | Cursor、Trae / Trae CN、Qoder、CodeBuddy、Windsurf、Kiro、VS Code、Cline、Roo Code、Kilo Code、Zed、文心快码 Comate | 通义灵码 Lingma |
| **桌面 / 编排** | Claude Desktop | T3 Code、WorkBuddy、Cherry Studio |

</details>

### 3. 日常用法

- **对话建单**：*"记个待办：补全订单导出的 CSV 字段校验"*（自动归入当前项目）。
- **截图拆单**：粘贴飞书 / 微信 / QQ 聊天截图 → *"把要我跟进的事项建到 EasyTodo"*。
- **自动划掉**：让 AI 修完 Bug 或跑通测试后，自动核对并调用 `complete_todo` 划掉对应事项。

---

## 界面与交互

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/interaction-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/interaction-light.png" />
  <img src="assets/interaction-light.png" alt="EasyTodo 核心交互三联图" width="100%" />
</picture>

| 界面 | 核心交互 |
| :--- | :--- |
| **任务栏透明待办条** | 滚轮 / 箭头切条 · 悬停长标题滚播 · 左边缘拖拽调宽（`112–420px`，双击还原 `188px`）· 点左侧方框原地划掉 · 点标题智能展开聚焦/二次点击收起 · 右键原生菜单（全屏或竖置任务栏自动隐藏） |
| **托盘主面板** | 默认向上堆叠紧凑态，悬停列表自然撑开（展开后锁定会话高度，Undo 条与历史抽屉原位覆层不跳动）· 左侧 6 点手柄拖拽排序（持久化 `sort_order`，跨置顶自动衔接）· 完成（翡翠 L→R）/ 撤回（琥珀 R→L）/ 删除（绯红 R→L）三色 `6px` 点阵波 · 统一弹性滚动与无箭头悬浮滚动条 |
| **AI 轻提示弹窗** | 右下角无焦点浮卡（悬停暂停倒计时）· 点正文定位对应待办 · 点 `✓✓` 触发翡翠 `6px` 点阵左→右划开并消未读 · 点 **撤销** 触发琥珀点阵右→左回卷恢复 · 右键静默关闭 |
| **设置与接入中心** | 按需懒加载、关闭释放内存 · **AI 接入**（搜索 / 筛选 / 开关 / 配置路径检查器）· **偏好**（自定义快捷键 / 深浅主题 / 静音 / 开机自启）· **数据**（迁移目录 / 导出 Markdown & JSON） |

<details>
<summary>主面板快捷键</summary>

| 快捷键 | 作用 |
| :--- | :--- |
| `Alt + Shift + T` | 全局呼出 / 收起主面板 |
| `/` 或 `N` | 聚焦新建输入框（`#` 联想项目） |
| `↓` / `↑` 或 `J` / `K` | 上下移动选中项 |
| `Space` 或 `X` | 划掉选中项（焦点在拖拽手柄时抓取并用 `↑/↓` 排序） |
| `Enter` | 展开 / 保存内联编辑（备注区 `Ctrl+Enter` 保存） |
| `P` | 置顶 / 取消置顶 |
| `Delete` / `Backspace` | 删除选中项（4 秒内可撤销） |
| `Ctrl + Z` | 撤销上次完成或删除 |
| `Esc` | 逐层退出（取消拖拽/编辑 → 取消选中 → 清筛选 → 收起面板） |

</details>

---

## 开发者指南

### 运行架构与关键机制

Cargo Workspace + Tauri v2，桌面端与独立 `easytodo-mcp.exe` 共享 `easytodo-core`：

```text
AI Client (stdio JSON-RPC) ─▶ easytodo-mcp.exe ─┬─▶ SQLite WAL (%AppData%\EasyTodo\easytodo.db)
                                                └─▶ Windows Named Pipe (150ms 非阻塞) ─▶ EasyTodo.exe 实时刷新
```

- **解耦与离线可用**：MCP Server 直连 SQLite WAL（多会话并发安全），托盘未启动同样可用；桌面端运行时经 Named Pipe 零端口实时同步。
- **防错协议**：`complete_todo` 强制非空 `reason`；`add_todo` 同项目相似度防重；`batch_add_todos` 合并为单条通知。
- **Win32 与动效实现**：待办条与弹窗采用 `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST` 零焦点抢占；点阵波采用按需启停的非裁切 2D Canvas（衰减至 `0px`，无硬边裁切）；外部配置写入前时间戳备份，TOML 使用 `toml_edit` 保注释，原子替换落盘。

### MCP 工具集（`easytodo-mcp.exe`）

| 工具 | 说明 |
| :--- | :--- |
| `list_todos` | 按 `status`（`open`/`done`/`all`）、`project`、`query`、`limit` 查询 |
| `list_projects` | 返回已有项目名及未完成计数 |
| `add_todo` | 新建单条待办（默认同项目防重） |
| `batch_add_todos` | 批量建单并合并为 1 条通知 |
| `complete_todo` | 划掉待办（**必填 `reason`**），触发任务栏与弹窗反馈 |
| `reopen_todo` | 恢复为未完成并刷新桌面端 |
| `update_todo` | 局部更新标题、项目、备注或置顶状态 |
| `delete_todo` | 删除待办 |

---

## 本地构建

环境要求：Windows 10/11、Rust 1.80+（`x86_64-pc-windows-msvc`）、Node.js 20+、`pnpm`。

```powershell
cargo test -p easytodo-core -p easytodo-mcp   # Rust 核心与 MCP 测试
pnpm --dir apps/desktop install               # 安装前端依赖
pnpm --dir apps/desktop build                 # 前端类型检查与构建
.\scripts\build-windows.ps1                   # 编译 Release 并生成 NSIS 安装包
```

产物位置：`target/release/`（`easytodo-desktop.exe`、`easytodo-mcp.exe`）及 `target/release/bundle/nsis/EasyTodo_*_x64-setup.exe`。

```text
easytodo/
├── crates/easytodo-core/   # 模型、SQLite WAL、Named Pipe、29 客户端接入器、WinINet 更新器
├── crates/easytodo-mcp/    # 独立单文件 stdio MCP Server
├── apps/desktop/           # Tauri v2 桌面端四窗口实现
├── skills/easytodo/        # 官方配套 Skill (SKILL.md)
└── docs/                   # 设计与架构文档
```

文档索引：[PRD](docs/PRD.md) · [设计决策](docs/DECISIONS.md) · [UI/UX 规范](docs/UI_DESIGN.md) · [AI 集成规范](docs/AI_INTEGRATION.md) · [技术架构](docs/ARCHITECTURE.md)

---

## License

[MIT](LICENSE)

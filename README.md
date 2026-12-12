<div align="center">

<img src="assets/logo-app-icon.png" width="76" height="76" alt="EasyTodo" />

# EasyTodo

**面向高频 AI 协作的 Windows 轻量桌面待办工具**

零内置模型 · 零 API Key · 任务栏透明待办条 · 原生 MCP & Skill 双向联动

[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0A8155?style=flat-square&logo=windows&logoColor=white)](https://github.com/drydraft/easytodo/releases)
[![Release](https://img.shields.io/badge/Version-v1.0.5-10B276?style=flat-square)](https://github.com/drydraft/easytodo/releases)
[![Stack](https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-181B22?style=flat-square)](docs/ARCHITECTURE.md)
[![MCP](https://img.shields.io/badge/MCP-29%20Integrations-10B276?style=flat-square)](docs/AI_INTEGRATION.md)
[![License](https://img.shields.io/badge/License-MIT-4D5856?style=flat-square)](LICENSE)

**简体中文** · [English](README_EN.md)

[快速开始](#快速开始) · [界面与交互](#界面与交互) · [日常 AI 协作](#日常-ai-协作) · [开发者指南](#开发者指南) · [本地构建](#本地构建)

</div>

<br />

<img src="assets/showcase-light.png" alt="EasyTodo 浅色主题 UI 全景" width="100%" />

<img src="assets/showcase-dark.png" alt="EasyTodo 深色主题 UI 全景" width="100%" />

---

## 核心闭环

1. **常驻不占屏**：托盘左侧嵌入透明无底框待办条；按 `Alt+Shift+T` 或单击待办条呼出主面板，点击外部自动收起。
2. **随手记 / AI 记**：在面板顶部直接输入（`#` 联想项目），或在任意 AI 客户端中口述待办、丢入聊天截图批量拆解建单。
3. **自动划掉可撤销**：AI 完成对应任务后自动划掉并附一句原因，任务栏原地亮绿勾 3 秒，右下角弹出无焦点提示，支持一键确认划开或撤销恢复。

---

## 快速开始

### 1. 安装

前往 [GitHub Releases](https://github.com/drydraft/easytodo/releases) 下载并运行 `EasyTodo_*_x64-setup.exe`：

- 默认安装至 `%LocalAppData%\EasyTodo\`，**免管理员权限**；
- 覆盖升级路径不变，已注册的 MCP 配置**不断链**；
- 内置自动版本检查，支持托盘/设置页一键下载并无感重启升级。

### 2. 一键接入 AI 工具

首次安装自动打开 **AI 工具接入** 中心（后续可从托盘右键或面板右上角齿轮进入）：

- **扫描 29 组接入配置**。按 `/` 搜索工具，或按桌面端、终端 Agent、IDE / 编辑器、IDE 插件、多智能体编排筛选。
- **支持自动接入的客户端**可直接打开开关，EasyTodo 先备份已有配置，再合并 MCP，并为支持的客户端部署 `SKILL.md`。
- **手动引导**按客户端提供配置入口、可复制的内容和验证步骤。保留已有配置，只合并 `easytodo` 这一项。

<details>
<summary>按产品类型查看支持的工具</summary>

| 分类 | 一键开关自动接入（MCP + Skill / MCP） | 客户端内手动引导 |
| :--- | :--- | :--- |
| **桌面端** | Codex 桌面版、Antigravity 桌面版、Claude Desktop、OpenCode、Qoder、TRAE SOLO CN | WorkBuddy、Cherry Studio |
| **终端 Agent** | Claude Code、Codex CLI、Antigravity CLI、Pi Agent、Gemini CLI、OpenCode、Qoder CLI、Kilo CLI、Qwen Code CLI、Kimi Code CLI、iFlow CLI、GitHub Copilot CLI、Factory Droid CLI、Amp | — |
| **IDE / 编辑器** | Antigravity IDE、Cursor、TRAE / TRAE CN、旧版 Qoder IDE、CodeBuddy IDE、Windsurf、Kiro、VS Code、Zed | 文心快码 Comate |
| **IDE 插件** | Codex IDE 插件、Cline、Roo Code、Kilo Code | 通义灵码 Lingma |
| **多智能体编排** | — | T3 Code |

同一组配置可以出现在多个分类中。例如，同时安装 Codex 桌面版和 CLI 时，两处共用一个开关，「全部」只计一次。批量开启只处理筛选结果中可自动接入的配置，改动对共用这些配置的客户端都生效。TRAE 会同步写入详情中列出的各版本配置。

</details>

### 3. 接入 T3 Code

T3 Code 是能接入 Codex、Claude Code 等多家智能体的桌面编排应用。请在实际使用的环境和智能体中验证 EasyTodo。

1. 在 T3 Code 选择运行 EasyTodo 的本机环境和常用智能体，请它调用 `easytodo` 的 `list_todos` 查询未完成项。能返回列表（包括空列表），该智能体就已经可用。
2. 如果找不到工具，打开 EasyTodo 的 **AI 接入 → 手动引导 → T3 Code**，把接入请求发给该环境的智能体。它可以检查现有配置，按需添加环境级 MCP。远程环境无法直接使用本机路径。
3. 在同一环境新开会话，再次查询。若当前 T3 Code 没有管理 MCP 的能力，可按实际使用的 Codex CLI、Claude Code 等客户端单独配置并验证。各智能体的支持范围见 [T3 Code 接入说明](docs/AI_INTEGRATION.md#32-t3-code-环境接入)。

---

## 界面与交互

<img src="assets/interaction-light.png" alt="EasyTodo 核心交互三联图（浅色主题）" width="100%" />

<img src="assets/interaction-dark.png" alt="EasyTodo 核心交互三联图（深色主题）" width="100%" />

### 1. 任务栏透明待办条

Windows 10 经典任务栏会为待办条缩短任务按钮区，关闭时还原。Windows 11 优先在托盘左侧显示，空间变小时自动缩窄。放不下文字时显示可点击的 EasyTodo 图标，连图标也放不下或无法确认空隙时，完整待办条贴在任务栏上方。腾出空间后自动归位。全屏、任务栏隐藏或竖置时暂时收起。可随时从系统托盘或用快捷键打开待办面板。

| 操作 | 效果 |
| :--- | :--- |
| **滚轮 / 左右箭头** | 原地切换未完成待办（右上角显示 `1/4`） |
| **悬停超长标题** | 自动跑马灯滚动展示完整标题，移开复位 |
| **拖拽左边缘** | 无级调宽（`112–420px`，持久化）；**双击手柄**恢复默认 `188px` |
| **单击左侧方框** | 原地划掉当前待办，不打开主面板 |
| **单击待办文字** | 未展开时呼出面板并聚焦该条；已聚焦该条时再次点击收起；滚轮切到新条后点击则平滑切换焦点 |
| **右键单击** | 呼出原生菜单（开关待办条、恢复默认宽度、静音通知、设置、检查更新、退出） |

### 2. 托盘主面板

按 `Alt+Shift+T`、单击待办条或托盘图标呼出，锚定在任务栏上方，点击外部自动收起：

- **向上堆叠与悬停展开**：默认紧凑向上堆叠展示（顶栏仅保留 `×` 并设防误触死区）；悬停列表（`95ms` 意图窗口）后自然撑开全部卡片，并渐进显示静音/设置按钮。
- **会话高度锁定**：展开后锁定本次窗口高度；打勾、撤回、切筛选、弹出 4 秒悬浮 Undo 条或展开历史抽屉均原位覆层展示，按钮位置不跳动。
- **拖拽排序与置顶**：卡片左侧提供 6 点拖拽手柄，支持指针拖拽（边缘自动滚屏、翡翠落点线、`Esc` 取消、FLIP 落位）与键盘排序（`Space` + `↑/↓`），顺序持久化至 SQLite `sort_order` 并同步任务栏，跨置顶边界自动衔接置顶态。
- **极速新建与内联编辑**：顶部回车即建，输入 `#` 联想已有项目并继承当前筛选标签；点击卡片展开内联编辑（标题、备注与一键项目标签，带中文 IME 防误提交守卫）。
- **三色 `6px` 点阵波**。完成时绿色从左向右擦除，撤销完成时琥珀色从右向左聚拢。删除时红色从右向左拂散，撤销删除时红色从左向右重组。
- **统一弹性滚动**：非线性阻尼滚轮 + 无箭头悬浮 `LinearScrollbar`，滚轮与拖轨共享 `tanh` 橡皮筋越界与临界阻尼回弹。

<details>
<summary>主面板完整快捷键</summary>

| 快捷键 | 作用 |
| :--- | :--- |
| `Alt + Shift + T` | 全局呼出 / 收起主面板（可在偏好中修改） |
| `/` 或 `N` | 聚焦新建输入框 |
| `↓` / `↑` 或 `J` / `K` | 上下移动选中行（空输入框按 `↓` 进入列表） |
| `Space` 或 `X` | 划掉选中待办（焦点在拖拽手柄时抓取并用 `↑/↓` 排序） |
| `Enter` | 展开 / 保存内联编辑（备注区 `Ctrl+Enter` 保存） |
| `P` | 置顶 / 取消置顶（FLIP 平滑移至首位） |
| `Delete` / `Backspace` | 删除选中待办（4 秒内可撤销） |
| `Ctrl + Z` | 撤销刚完成或刚删除的待办 |
| `Esc` | 逐层退出：取消拖拽/编辑 → 退出选中 → 清筛选 → 收起面板 |

</details>

### 3. 后台无焦点轻提示弹窗

AI 自动划掉、新建待办或检测到更新时在右下角弹出，**不抢占键盘焦点**；默认停留 3.4 秒（悬停或聚焦时暂停）：

- **点击正文**：打开主面板并高亮定位对应待办（更新提示直达设置页）；
- **点击 `✓✓` 图标**：轻回弹后触发 `900ms` **翡翠绿 `6px` 点阵波**从左向右划开关闭，同时消除托盘未读角标；
- **点击「撤销 / 查看 / 更新」**：点「撤销」触发 `680ms` **琥珀色 `6px` 点阵波**从右向左回卷并恢复待办；
- **右键弹窗**：静默关闭（关闭 Windows 系统动画时仍保留原地 `6px` 点阵擦除）。

### 4. 设置与接入中心

按需创建，关闭即释放 WebView 内存：

- **AI 接入**支持搜索、分类筛选、批量开启、配置与 Skill 路径检查，以及分客户端的手动引导。
- **偏好设置**：全局快捷键录制与重置、浅色 / 深色 / 跟随系统主题、任务栏待办条开关、弹窗静音、开机自启、自动检查更新；
- **数据与备份**：打开数据库与备份目录、一键迁移数据目录（支持网盘同步）、导出 Markdown / JSON。

---

## 日常 AI 协作

- **写代码顺手记**：*"先记个待办：补全订单导出的 CSV 字段校验"* —— 自动归入当前项目标签，不切窗。
- **聊天截图拆单**：粘贴飞书 / 微信 / QQ 截图并说 *"把要我跟进的事建到 EasyTodo"* —— 过滤寒暄、查重后经 `batch_add_todos` 批量建单，仅弹 1 条合并提示。
- **干完活自动划掉**：修完 Bug 或跑通测试后，AI 核对当前项目未完成项，调用 `complete_todo` 划掉并附原因（如 *"已在 ws_client.rs 修复心跳超时重置并通过单测"*），桌面即时反馈且随时可撤。

---

## 开发者指南

### 架构与关键设计

Cargo Workspace + Tauri v2，桌面端与独立 `easytodo-mcp.exe` 共享 `easytodo-core`：

```text
AI Client (stdio JSON-RPC) ─▶ easytodo-mcp.exe ─┬─▶ SQLite WAL (%AppData%\EasyTodo\easytodo.db)
                                                └─▶ Windows Named Pipe (150ms 非阻塞) ─▶ EasyTodo.exe 实时刷新
```

- **离线独立 & 零端口同步**：MCP Server 直连 SQLite WAL（多会话并发安全），托盘未启动同样可用；桌面端在线时通过 Named Pipe 实时刷新界面，零 TCP 端口占用。
- **零内置模型 & 协议防错**：通过 `stdio` MCP 提供精准 CRUD，由 `SKILL.md` 约束调用时机；`complete_todo` 强制非空 `reason`，`add_todo` 默认同项目相似度防重。
- **Win32 无焦点与非裁切动效**：待办条与弹窗采用 `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST` 杜绝抢焦点；三色 `6px` 点阵波由按需启停的 2D Canvas 渲染并自然衰减至 `0px`，无硬边裁切。
- **外部配置安全修改**：写入第三方客户端配置前自动时间戳备份至 `%AppData%\EasyTodo\backups\`，JSON 结构化合并、TOML 使用 `toml_edit` 保原注释，临时文件原子替换落盘。

### MCP 工具集（`easytodo-mcp.exe`）

| 工具 | 作用 | 关键说明 |
| :--- | :--- | :--- |
| `list_todos` | 查询待办 | 支持 `status`（`open`/`done`/`all`）、`project`、`query`、`limit` |
| `list_projects` | 列出项目 | 返回已有项目名及未完成计数 |
| `add_todo` | 新建待办 | 默认对同项目高相似度未完成项做防重检测 |
| `batch_add_todos` | 批量建单 | 用于截图/消息拆解，合并为 1 条桌面通知 |
| `complete_todo` | 划掉待办 | **必填 `reason`**，实时触发任务栏与弹窗反馈 |
| `reopen_todo` | 恢复未完成 | 撤销完结状态并实时刷新桌面端 |
| `update_todo` | 局部更新 | 更新传入的标题、项目、备注或置顶状态 |
| `delete_todo` | 删除待办 | 仅在明确要求删除时调用 |

---

## 本地构建

环境要求：Windows 10 / 11（内置 WebView2）、Rust 1.80+（`x86_64-pc-windows-msvc`）、Visual Studio Build Tools、Node.js 20+、`pnpm`。

```powershell
# Rust 核心库与 MCP 测试
cargo test -p easytodo-core -p easytodo-mcp

# 安装依赖并构建前端 UI
pnpm --dir apps/desktop install
pnpm --dir apps/desktop build

# 编译 Release 并生成免管理员 NSIS 安装包
.\scripts\build-windows.ps1
```

产物位于 `target/release/`（`easytodo-desktop.exe`、`easytodo-mcp.exe`）及 `target/release/bundle/nsis/EasyTodo_*_x64-setup.exe`。

```text
easytodo/
├── crates/
│   ├── easytodo-core/   # 核心模型、SQLite WAL、Named Pipe IPC、AI 工具接入、WinINet 更新器
│   └── easytodo-mcp/    # 单文件独立 stdio MCP Server
├── apps/desktop/        # Tauri v2 桌面端（主面板 / 任务栏待办条 / 轻提示弹窗 / 设置中心）
├── skills/easytodo/     # 官方配套 Skill（SKILL.md）
├── scripts/             # Windows 一键构建与 NSIS 打包脚本
└── docs/                # 设计与技术文档
```

文档索引：[PRD](docs/PRD.md) · [设计决策](docs/DECISIONS.md) · [UI / UX 规范](docs/UI_DESIGN.md) · [AI 集成规范](docs/AI_INTEGRATION.md) · [技术架构](docs/ARCHITECTURE.md)

---

## License

[MIT](LICENSE)

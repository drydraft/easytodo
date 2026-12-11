<img src="assets/logo-app-icon.png" width="64" height="64" alt="EasyTodo">

# EasyTodo

面向高频 AI 协作用户的 Windows 轻量桌面待办工具（Tauri v2 + Rust + MCP + Skill）。

- **极简常驻与任务栏待办条**：常驻 Windows 系统托盘，支持在任务栏托盘左侧嵌入全透明无底框「任务栏待办条」（类似任务栏歌词，滚轮切条、单击聚焦定位、再点当前条收起）；全局快捷键秒呼秒记，失焦自动收起，绝不加多余重型功能。
- **AI 原生协作（MCP + Skill）**：内置独立单文件 `easytodo-mcp.exe` 与官方配套 `SKILL.md`——做项目时顺手记待办，收到飞书/微信/QQ 消息截图直接丢给现有 AI 客户端提炼建待办（**零内置模型、零 API Key 配置**）。
- **更清晰的自动完结**：AI 会话解决对应任务后自动划掉待办并附一句明确原因，任务栏待办条原地亮翡翠绿对勾划掉 3 秒、右下角 3 秒无焦点反馈卡、托盘未读角标、「今日已完结」区直显留痕与一键撤销。
- **AI 工具接入**：免管理员权限安装至 `%LocalAppData%\EasyTodo`。首次启动扫描本机 AI 工具，支持一键接入的独立客户端会先备份原配置。T3 Code 在自己的环境中统一配置 MCP。
- **GitHub Release 自动检查与一键更新**：内置基于 Windows 原生 WinINet（自动继承系统代理）的更新器，启动时静默检测 GitHub Releases 最新版本；发现新版本后在托盘菜单、右下角轻量提示与设置侧栏高亮翡翠绿「更新」按钮，点击即可流式下载、校验并无感覆盖重启升级（保留全部待办数据与 AI 配置）。

---

## 仓库结构

```text
easytodo/
├── crates/
│   ├── easytodo-core/      # Rust 共享核心库（模型、SQLite WAL、Named Pipe IPC、AI 工具扫描注册器）
│   └── easytodo-mcp/       # 独立轻量 stdio MCP Server（easytodo-mcp.exe，8 个高内聚工具）
├── apps/
│   └── desktop/            # Tauri v2 桌面端（托盘面板 / 透明任务栏待办条 / 3 秒提示条 / Split-Shell 接入向导）
├── skills/
│   └── easytodo/           # 官方配套 Skill（SKILL.md）
├── scripts/                # Windows 一键构建与 NSIS 打包脚本
├── prototype/              # 可交互高保真桌面产品原型（prototype/index.html）
├── docs/                   # PRD、设计决策、架构、UI 与 AI 集成规范
└── assets/                 # 极简几何 Logo、线性图标与第三方官方透明图标
```

---

## 接入 T3 Code

1. 在 EasyTodo 的「AI 工具接入 → 手动配置」中复制 MCP 命令路径。
2. 在 T3 Code 的 **Settings → Tools** 添加名为 `easytodo` 的 MCP Server。使用 `stdio`，将路径填入 **Command**，**Args** 留空。
3. 新开 T3 Code 会话，使用支持 MCP 的 Harness（如 Codex、Claude Code 或 Antigravity）查询待办，确认工具已加载。

T3 Code 按环境管理 MCP，由当前会话所选的 Harness 调用。独立启动的 Codex CLI、Claude Code 或 Antigravity 在各自的配置中接入。如果 T3 Code 的 **Found in your agents** 已列出 EasyTodo，可直接添加到当前环境。需要截图提炼或自动完结时，可另外从 EasyTodo 导出 `SKILL.md`，按所用 Harness 的方式安装。详见 [AI 集成说明](docs/AI_INTEGRATION.md#32-t3-code-环境接入)。

---

## MCP 工具列表（`easytodo-mcp.exe`）

| 工具 | 作用 | 说明 |
| :--- | :--- | :--- |
| `list_todos` | 查询待办列表 | 支持 `status` (`open`/`done`/`all`)、`project`、`query`、`limit` |
| `list_projects` | 列出项目标签 | 返回已有项目名称与未完成计数，便于统一命名 |
| `add_todo` | 新建单条待办 | 默认对同项目高相似度未完成项做防重检测 |
| `batch_add_todos` | 批量新建待办 | 适配消息截图拆解多条待办，合并为 1 条桌面反馈不刷屏 |
| `complete_todo` | 自动划掉待办 | 必填一句话 `reason`，实时触发任务栏原地划掉动画与撤销入口 |
| `reopen_todo` | 撤销完结 | 一键恢复为未完成 |
| `update_todo` | 局部更新待办 | 更新标题、项目标签、备注或置顶状态 |
| `delete_todo` | 删除待办 | 仅在明确要求删除时使用 |

---

## 本地开发与构建（Windows）

### 环境要求
- Rust 1.80+（`x86_64-pc-windows-msvc`）与 Visual Studio Build Tools
- Node.js 20+ 与 `pnpm`
- Windows 10 / 11（内置 WebView2 Runtime）

### 运行测试

```powershell
cargo test -p easytodo-core -p easytodo-mcp
```

### 一键构建与生成免管理员 NSIS 安装包

```powershell
.\scripts\build-windows.ps1
```

构建完成后产出：
- `target/release/easytodo-mcp.exe` — 独立 MCP Server
- `target/release/easytodo-desktop.exe` — 桌面主程序
- `target/release/bundle/nsis/EasyTodo_*_x64-setup.exe` — 单用户免管理员 Windows 安装包（内置 `easytodo-mcp.exe` 与 `SKILL.md`）

---

## 设计与规范文档

- [产品需求文档（PRD）](docs/PRD.md)
- [设计决策记录（DECISIONS）](docs/DECISIONS.md)
- [技术架构与存储设计（ARCHITECTURE）](docs/ARCHITECTURE.md)
- [桌面 UI 与几何 Logo 规范（UI_DESIGN）](docs/UI_DESIGN.md)
- [AI 集成规范（AI_INTEGRATION）](docs/AI_INTEGRATION.md)
- [可交互产品原型（prototype/index.html）](prototype/index.html)

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

# EasyTodo 技术架构与存储设计（ARCHITECTURE）

> **架构目标**：极小安装包、极低常驻开销、桌面端与 MCP 共享同一 Rust 核心、多 AI 会话并发读写零冲突、离线可用、在线毫秒级 UI 同步。

---

## 1. 总体架构图

```text
+-------------------------------------------------------------------+
|                     AI 客户端（多会话并发）                        |
|  T3 Code / Claude Code / Codex / Antigravity / Cursor / VS Code   |
+------------------------------+------------------------------------+
                               | stdio (JSON-RPC / MCP)
                               v
+-------------------------------------------------------------------+
|              easytodo-mcp.exe（独立轻量 Rust 可执行文件）           |
|              依赖共享库: crates/easytodo-core                      |
+-------------------+---------------------------+-------------------+
                    | 读写 SQLite (WAL)          | 轻量本地 IPC 事件推送
                    v                           v
+-------------------------------+   +-------------------------------+
| %AppData%\EasyTodo\           |   | EasyTodo.exe（Tauri v2 托盘端）|
| ├── easytodo.db (SQLite WAL)  |<--| ├── Rust Backend              |
| ├── config.json               |   | │   ├── 系统托盘 & 角标       |
| └── backups/ (AI配置备份)      |   | │   ├── 全局快捷键监听        |
+-------------------------------+   | │   ├── IPC 监听服务          |
                                    | │   └── AI 工具扫描与注册器   |
                                    | └── WebView2 前端（极简 React）|
                                    |     ├── 托盘主弹出面板        |
                                    |     ├── 右下角 3 秒提示浮窗    |
                                    |     └── 极速接入向导 / 设置页 |
                                    +-------------------------------+
```

---

## 2. 仓库与工程结构

采用 **Cargo Workspace + Tauri v2** 统一管理，确保核心模型、SQLite 迁移逻辑、配置路径解析与 AI 注册逻辑只有一份单一真相源（Single Source of Truth）：

```text
easytodo/
├── docs/                        # 需求、决策、架构、UI 与 AI 集成规范
├── crates/
│   ├── easytodo-core/           # 共享 Rust 核心库
│   │   ├── model/               # Todo、Event、Settings 等强类型模型
│   │   ├── db/                  # SQLite WAL 初始化、Schema 迁移、CRUD、筛选与导出
│   │   ├── paths/               # 安装路径、%AppData% 配置、自定义数据目录解析
│   │   ├── ipc/                 # Windows Named Pipe 本地事件通知客户端/服务端
│   │   └── integrators/         # 各 AI 工具配置扫描、备份、增量合并与 Skill 安装
│   └── easytodo-mcp/            # 独立 stdio MCP Server（打包后为 easytodo-mcp.exe）
├── apps/
│   └── desktop/                 # Tauri v2 桌面托盘端（src-tauri + React/TypeScript/Vite）
├── skills/
│   └── easytodo/                # 官方配套 Skill 源文件（随安装包内置分发）
├── scripts/                     # 构建、打包与开发辅助脚本
└── assets/                      # 应用图标、托盘图标（含常规态与未读角标态）
```

---

## 3. 安装目录与数据目录规范（Windows）

### 3.1 程序安装目录（固定路径，免管理员权限）
- 默认路径：`%LocalAppData%\EasyTodo\`
- 内部文件：
  - `EasyTodo.exe`（桌面托盘主程序）
  - `easytodo-mcp.exe`（独立 stdio MCP Server，与主程序放于同一稳定目录）
  - `resources/skills/easytodo/SKILL.md`（内置官方 Skill 模板，用于向导一键安装与升级）
  - `uninstall.exe`（NSIS 卸载程序）
- **MCP 升级**保留客户端注册的 `<安装目录>\easytodo-mcp.exe` 路径。安装器先解压到同目录的 `.pending` 文件，再将旧程序改名，最后将新版移到原路径。已连接的智能体继续使用旧进程，下一次启动 MCP 时加载新版。切换失败时尝试还原旧文件。运行中的旧文件会在后续安装或卸载时再尝试清理。

### 3.2 配置与数据目录（独立可迁移）
- 基础引导配置：`%AppData%\EasyTodo\bootstrap.json`（仅记录当前 `data_dir` 路径，默认指向 `%AppData%\EasyTodo`）
- 数据目录内容（默认 `%AppData%\EasyTodo\`，用户可在设置页迁移到任意文件夹如云盘同步目录）：
  - `easytodo.db`（SQLite 主库，配合 `-wal` / `-shm`）
  - `settings.json`（快捷键、主题、静音通知、开机自启、历史清理策略等）
  - `backups/`（修改外部 AI 客户端配置前自动保存的时间戳备份文件）

---

## 4. 数据库设计（SQLite WAL）

### 4.1 并发与可靠性配置
每次打开连接时统一启用：
- `PRAGMA journal_mode = WAL;`
- `PRAGMA synchronous = NORMAL;`
- `PRAGMA busy_timeout = 5000;`
- `PRAGMA foreign_keys = ON;`

确保多个 AI 会话进程与桌面主程序并发读写时自动排队、不锁死、不丢数据。

### 4.2 核心表结构（v1）

```sql
CREATE TABLE IF NOT EXISTS todos (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    project           TEXT,
    note              TEXT,
    pinned            INTEGER NOT NULL DEFAULT 0,
    status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    created_by        TEXT NOT NULL DEFAULT 'manual' CHECK (created_by IN ('manual', 'ai')),
    created_source    TEXT,
    completed_by      TEXT CHECK (completed_by IN ('manual', 'ai')),
    completed_reason  TEXT,
    completed_source  TEXT,
    unread_event      TEXT NOT NULL DEFAULT 'none' CHECK (unread_event IN ('none', 'ai_created', 'ai_completed')),
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    completed_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_todos_status_pinned_created
    ON todos(status, pinned DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_todos_project_status
    ON todos(project, status);

CREATE INDEX IF NOT EXISTS idx_todos_completed_at
    ON todos(completed_at DESC);
```

### 4.3 查询与归档规则
- **未完成列表**：`status = 'open'`，排序：`pinned DESC, created_at DESC`。
- **今日已完结**：`status = 'done'` 且 `completed_at` 落在本地时区当天 `00:00:00` 之后，排序：`completed_at DESC`。
- **历史已完结**：`status = 'done'` 且 `completed_at` 早于本地当天 `00:00:00`，按 `completed_at DESC` 分页加载，支持关键词搜索与手动清理/按天数清理。
- **未读消红**：当用户呼出托盘面板并停留查看（或点击“全部已读”）时，将 `unread_event != 'none'` 清除并熄灭托盘角标。

---

## 5. 桌面端与 MCP 实时同步机制（Local IPC）

- **通信方式**：Windows Named Pipe（如 `\\.\pipe\easytodo-ipc-<username>`），无需占用 TCP 端口、无防火墙弹窗、用户会话天然隔离。
- **事件流**：
  1. `easytodo-mcp.exe` 直接将变更事务写入 SQLite（WAL），写入成功即代表持久化落盘——**即使托盘程序未启动，MCP 也 100% 可用**。
  2. 提交成功后，MCP 向 Named Pipe 异步发送一条轻量 JSON 事件（超时 150ms，若桌面端未运行则静默忽略，绝不阻塞 AI 工具调用）：
     ```json
     {
       "type": "todo_completed",
       "todo_ids": ["01J..."],
       "summary": "修复登录超时重试逻辑",
       "reason": "已在 auth.rs 添加指数退避重试并验证通过",
       "source": "t3-code",
       "count": 1
     }
     ```
  3. 运行中的 `EasyTodo.exe` 收到事件后：
     - 立即通过 Tauri Event 通知前端刷新列表状态；
     - 更新系统托盘图标为带未读角标状态（提示有新 AI 动态）；
     - 若未开启静音且事件属于 `ai_completed` 或 `ai_created`（批量或单条可配），弹出右下角 3 秒无焦点提示浮窗。

---

## 6. 多窗口与性能约束（Tauri v2）

- **单实例保护**：使用 `tauri-plugin-single-instance`，重复启动直接呼出已有托盘面板。
- **窗口拆分与极简策略**：
  1. **`taskbar`（任务栏待办条，默认开启）**使用透明无焦点窗口。在经典任务栏中，缩短 `ReBarWindow32` 内的 `MSTaskSwWClass`，读回 `MSTaskListWClass` 右边界确认任务按钮已经让位。仅当句柄和已应用宽度仍匹配时恢复原宽。在 Windows 11 原生 XAML 任务栏中，后台线程通过 UI Automation 获取按钮和通知区的实际边界，按可用宽度显示。文字放不下时显示 24 至 32 个逻辑像素宽的可点击图标。无法确认安全区域或连图标都放不下时，待办条移至任务栏旁的工作区内，有空间后自动归位。进入全屏、任务栏隐藏或竖置时收起。桌面工作区保持不变，仍可通过托盘和快捷键打开面板。
  2. **`popover`（托盘主面板）**：无边框圆角、不在任务栏显示（`skipTaskbar: true`）、置顶于当前屏幕工作区右下角（紧贴托盘/任务栏待办条正上方，智能防越界）、失焦自动隐藏（`on_window_event(Focused(false))` 延迟 80ms 防抖隐藏，避免点击托盘图标产生闪开闪闭）。
  3. **`toast`（3 秒轻量提示条）**：独立极简无边框透明小窗、`focusable: false`（绝不抢走用户当前编辑器的键盘焦点）、固定位于主屏工作区右下角，展示完毕自动隐藏（开启任务栏待办条时也可在设置中仅保留任务栏原地划掉反馈）。
  4. **`wizard`（首次接入向导 / 设置页）**：按需创建或懒加载独立小窗，平时不占内存；关闭后销毁释放 WebView 资源。
- **打包方式**：Tauri v2 内置 NSIS 安装包（`installMode: "currentUser"` 免管理员权限），安装完成后自动启动 `EasyTodo.exe --first-run` 触发极速 AI 接入向导。

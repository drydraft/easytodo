# EasyTodo AI 集成规范（MCP + Skill + 自动扫描注册）

> **核心理念**：EasyTodo 自身零模型、零 API Key，全面复用用户已有的 AI 客户端；通过 **MCP 提供稳定精准的读写能力**，通过 **配套 Skill 提供清晰克制的自动化行为准则**，并通过 **安装期自动扫描向导** 实现零门槛一键接入。

---

## 1. MCP Server 契约（`easytodo-mcp.exe`）

- **协议与传输**：Model Context Protocol（标准 `stdio` 传输，JSON-RPC 2.0），单文件 Rust 编译，启动耗时 `< 20ms`，零外部运行时依赖。
- **服务端标识**：
  - `name`: `easytodo`
  - `instructions`：内嵌精简行为提示（作为未加载 Skill 的 AI 客户端兜底指引）。

### 1.1 工具集（严守极简，共 8 个高内聚工具）

| 工具名 | 作用 | 核心入参 | 说明 |
| :--- | :--- | :--- | :--- |
| `list_todos` | 查询待办列表 | `status` (`open`/`done`/`all`, 默认 `open`), `project?`, `query?`, `limit?` | 返回精简字段数组，按置顶与时间排序，节省上下文 token |
| `list_projects` | 获取已有项目标签列表 | 无 | 返回现有 `project` 名称及各自未完成数量，帮助 AI 统一项目命名 |
| `add_todo` | 新建单条待办 | `title`, `project?`, `note?`, `pinned?`, `source?` | 自动检测同项目高度相似的未完成项并返回去重提示，写入后触发桌面端 IPC |
| `batch_add_todos` | 批量新建待办 | `items: [{title, project?, note?, pinned?}]`, `source?` | 专为“截图/长消息拆解出多条待办”设计，一次写入合并触发 1 条通知不刷屏 |
| `complete_todo` | 划掉（完结）待办 | `id`, `reason`（必填，一句话说明）, `source?` | **核心工具**：标记为 `done`、`completed_by='ai'`，记录 `completed_reason` 并触发右下角 3 秒清晰提示条 |
| `reopen_todo` | 撤销完结 / 恢复未完成 | `id` | 恢复为 `open` 状态并同步刷新面板 |
| `update_todo` | 更新待办内容 | `id`, `title?`, `project?`, `note?`, `pinned?` | 局部更新，仅修改传入字段 |
| `delete_todo` | 删除待办 | `id` | 仅在用户明确要求删除时使用 |

### 1.2 返回体与防错原则
- 所有工具返回精简结构化文本/JSON，仅包含 `id`、`title`、`project`、`note`、`status`、`pinned`、`completed_reason` 等核心字段，绝不塞冗余噪音。
- `complete_todo` 强制要求 `reason` 非空（建议 8–40 字中文短句，如“已在 auth.rs 修复重试逻辑并通过单测”），从协议层保证“更清晰的自动待办完结”。
- 写入前若发现同项目存在标题高度重合的未完成待办，在返回中提示已存在条目 ID（默认跳过重复创建或允许传 `allow_duplicate: true`），避免截图多次粘贴或重复对话产生垃圾条目。

---

## 2. 配套 Skill 行为规范（`skills/easytodo/SKILL.md`）

Skill 负责告诉 AI **“什么时候用、怎么用好、什么时候不要乱用”**，核心覆盖 4 条规则：

### 规则 1：项目上下文轻量自动联动（不盲查、省 Token）
- **何时主动查待办**：
  1. 在某个代码仓库/项目目录中开始处理实质性开发、排障或改造任务时，调用一次 `list_todos(status="open", project=<当前项目名>)`（如不确定项目命名可顺带看未分类或全量精简列表）。
  2. 完成一轮实际改动（修完 Bug、实现完功能、跑完验证）准备向用户收尾汇报前，对照刚刚拉取或最新查询的未完成待办，核对哪些条目已在本轮会话中真正完成。
- **何时不要查**：纯概念问答、简单闲聊、未涉及任务执行的单句回复，不主动调用 MCP，避免无谓消耗 token 与拖慢响应。

### 规则 2：更清晰、克制地自动划掉待办
- **确认标准**：只有当本轮会话中**确实完成了对应改动/动作并验证通过**（或用户明确告知已做完）时，才调用 `complete_todo`。仅停留在“讨论方案”或“改了一半”的事项，**绝不提前划掉**。
- **完结说明规范**：`reason` 必须简明扼要、说人话，一眼看懂做了什么（例：“已补齐订单导出字段校验并通过单元测试”），避免空泛的“已完成”“done”。
- **汇报配合**：自动划掉后，在给用户的回复末尾用 1 行简洁带过（如“已自动划掉待办：修复登录超时重试逻辑”），与桌面端提示条形成闭环。

### 规则 3：截图 / 聊天消息一键提炼待办
- 当用户粘贴聊天截图、转发消息片段并表达“记一下/建待办”意图（或直接甩截图配合指令）时：
  1. 精准提取真正需要用户后续跟进的行动项，忽略寒暄和背景噪音；多条事项使用 `batch_add_todos`。
  2. `title` 写成动作明确、精炼的一句话（建议 20 字以内）；把发送人、群名、截止口头约定、关键上下文放进折叠的 `note` 字段。
  3. 若能明确关联到某个项目则自动填 `project`，否则留空归入未分类。
  4. 创建前先快速核对未完成列表避免重复建单。

### 规则 4：项目内随手记待办
- 用户在做项目过程中随口说“待会还要改下 xxx”“先记个待办 xxx”时，立即调用 `add_todo`，自动填入当前工作区/仓库根目录名作为 `project`，不打断当前主任务流。

---

## 3. 安装期 AI 软件自动扫描与一键注册方案

安装完成后，EasyTodo 首次启动时会打开接入向导。探测逻辑集中在 `crates/easytodo-core/src/integrators.rs`。支持一键接入的客户端遵循以下接口。

```text
detect() -> DetectedClient (是否已安装、配置路径、Skill路径、当前接入状态)
register(mcp_exe_path, skill_src_dir) -> Result (先备份原配置 -> 结构化合并 MCP -> 复制/更新 Skill)
unregister() -> Result (安全移除 easytodo 节点与 Skill 目录，不动其他配置)
```

### 3.1 支持的目标工具清单（Windows · 共 26 款国内外主流 AI Harness）

| 分类 | AI 工具 | 检测方式 | MCP 配置路径与格式 | 配套 Skill 同步 |
| :--- | :--- | :--- | :--- | :--- |
| **编排/CLI** | **T3 Code** | `%USERPROFILE%\.t3\` 或 `t3` | 客户端内 **Settings → Tools** 添加（手动引导） | 导出/复制 `SKILL.md` |
| **国外主流** | **Claude Code** | `%USERPROFILE%\.claude\` / `.claude.json` / `claude` | `%USERPROFILE%\.claude.json`（`mcpServers`） | `%USERPROFILE%\.claude\skills\easytodo\SKILL.md` |
| **国外主流** | **Claude Desktop** | `%AppData%\Claude\` | `%AppData%\Claude\claude_desktop_config.json`（`mcpServers`） | 复用 MCP Instructions |
| **国外主流** | **Codex CLI** | `%USERPROFILE%\.codex\` 或 `codex` | `%USERPROFILE%\.codex\config.toml`（`[mcp_servers.easytodo]`） | `%USERPROFILE%\.codex\skills\easytodo\SKILL.md` |
| **国外主流** | **Antigravity（独立）** | `%USERPROFILE%\.gemini\config\` 或 `agy` | `%USERPROFILE%\.gemini\config\mcp_config.json`（`mcpServers`） | `%USERPROFILE%\.gemini\config\skills\easytodo\SKILL.md` |
| **国外主流** | **Gemini CLI** | `%USERPROFILE%\.gemini\settings.json` 或 `gemini` | `%USERPROFILE%\.gemini\settings.json`（`mcpServers`） | `%USERPROFILE%\.gemini\skills\easytodo\SKILL.md` |
| **国外主流** | **OpenCode** | `%USERPROFILE%\.config\opencode\` 或 `opencode` | `%USERPROFILE%\.config\opencode\opencode.json`（`mcp.easytodo`） | `%USERPROFILE%\.config\opencode\skills\easytodo\SKILL.md` |
| **国外主流** | **Cursor** | `%USERPROFILE%\.cursor\` / 安装目录 / `cursor` | `%USERPROFILE%\.cursor\mcp.json`（`mcpServers`） | `%USERPROFILE%\.cursor\skills\easytodo\SKILL.md` |
| **国外主流** | **Windsurf** | `%USERPROFILE%\.codeium\windsurf\` / 安装目录 | `%USERPROFILE%\.codeium\windsurf\mcp_config.json`（`mcpServers`） | `%USERPROFILE%\.codeium\windsurf\skills\easytodo\SKILL.md` |
| **国外主流** | **Kiro (AWS)** | `%USERPROFILE%\.kiro\` / 安装目录 / `kiro` | `%USERPROFILE%\.kiro\settings\mcp.json`（`mcpServers`） | — |
| **国外主流** | **GitHub Copilot CLI** | `%USERPROFILE%\.copilot\` 或 `copilot` | `%USERPROFILE%\.copilot\mcp-config.json`（`type:"local"`, `tools:["*"]`） | — |
| **国外主流** | **VS Code** | `%AppData%\Code\User\` 或 `code` | `%AppData%\Code\User\mcp.json`（`servers`, `type:"stdio"`） | — |
| **国外主流** | **Cline (VS Code)** | `globalStorage\saoudrizwan.claude-dev\` | `settings\cline_mcp_settings.json`（`mcpServers`） | — |
| **国外主流** | **Roo Code (VS Code)** | `globalStorage\rooveterinaryinc.roo-cline\` | `settings\mcp_settings.json`（兼容 `cline_mcp_settings.json`） | — |
| **国外主流** | **Zed** | `%AppData%\Zed\` 或 `zed` | `%AppData%\Zed\settings.json`（`context_servers`） | — |
| **国外主流** | **Factory Droid CLI** | `%USERPROFILE%\.factory\` 或 `droid` | `%USERPROFILE%\.factory\mcp.json`（`mcpServers`） | `%USERPROFILE%\.factory\skills\easytodo\SKILL.md` |
| **国外主流** | **Amp (Sourcegraph)** | `%USERPROFILE%\.config\amp\` 或 `amp` | `%USERPROFILE%\.config\amp\settings.json`（`amp.mcpServers`） | — |
| **国内热门** | **Trae / Trae CN** | `%AppData%\Trae*` / `%USERPROFILE%\.trae\` / `trae` | 自动同步所有已装变体（`Trae` / `Trae CN` / `TRAE SOLO CN`）`User\mcp.json` | `%USERPROFILE%\.trae\skills\easytodo\SKILL.md` |
| **国内热门** | **Qoder（阿里）** | `%USERPROFILE%\.qoder\` / `%AppData%\Qoder\` / `qoder` | `%USERPROFILE%\.qoder\settings.json`（兼容已有 `mcp.json`） | `%USERPROFILE%\.qoder\skills\easytodo\SKILL.md` |
| **国内热门** | **CodeBuddy（腾讯）** | `%USERPROFILE%\.codebuddy\` / `%AppData%\CodeBuddy\` / `codebuddy` | `%USERPROFILE%\.codebuddy\mcp.json`（`mcpServers`, `type:"stdio"`） | `%USERPROFILE%\.codebuddy\skills\easytodo\SKILL.md` |
| **国内热门** | **Qwen Code CLI** | `%USERPROFILE%\.qwen\` 或 `qwen` | `%USERPROFILE%\.qwen\settings.json`（`mcpServers`） | `%USERPROFILE%\.qwen\skills\easytodo\SKILL.md` |
| **国内热门** | **Kimi Code CLI** | `%USERPROFILE%\.kimi-code\` / `.kimi\` / `kimi` | `%USERPROFILE%\.kimi-code\mcp.json`（兼容旧版 `.kimi\mcp.json`） | `%USERPROFILE%\.kimi-code\skills\easytodo\SKILL.md` |
| **国内热门** | **iFlow CLI（心流）** | `%USERPROFILE%\.iflow\` 或 `iflow` | `%USERPROFILE%\.iflow\settings.json`（`mcpServers`） | `%USERPROFILE%\.iflow\skills\easytodo\SKILL.md` |
| **国内热门** | **文心快码 Comate** | `%USERPROFILE%\.comate\` / `%AppData%\Comate\` / `comate` | `%USERPROFILE%\.comate\mcp.json`（`mcpServers`） | — |
| **国内热门** | **Cherry Studio** | `%AppData%\CherryStudio\` 或 `.cherrystudio\` | 客户端内「设置 → MCP 服务器 → 从 JSON 导入」（手动引导） | 复制/导出 `SKILL.md` |
| **国内热门** | **通义灵码 Lingma** | `%USERPROFILE%\.lingma\` | 客户端内「个人设置 → MCP 服务 → 配置文件添加」（手动引导） | 复制/导出 `SKILL.md` |

### 3.2 T3 Code 环境接入

T3 Code 负责会话编排与环境级工具配置。Codex 通过 `codex app-server` 接入，Claude Code 通过 Claude Agent SDK 接入，Antigravity 通过 Google 的 ACP Agent 接入。T3 Code 可管理 Antigravity 运行时。保存 MCP 配置后，支持的 Harness 在新会话中加载此环境的 `easytodo` MCP，并调用 EasyTodo 的读写工具。

1. 在 EasyTodo 的「AI 工具接入 → 手动配置」复制 **MCP 命令路径**。
2. 在运行 EasyTodo 的 T3 Code 环境打开 **Settings → Tools**，新增 MCP Server。Name 填 `easytodo`，通信方式用 `stdio`，Command 填 `easytodo-mcp.exe` 的绝对路径，Args 留空。
3. 新开 T3 Code 会话，确认可以通过 EasyTodo 查询待办。需要取消接入时，在同一环境的 **Tools** 移除 `easytodo`。

MCP 命令由所选 T3 Code 环境执行，远程环境需要使用那台机器可访问的可执行文件。EasyTodo 向导里的 Codex CLI、Claude Code 和 Antigravity（独立）条目对应各客户端自己的配置。T3 Code 的 **Tools → Found in your agents** 会列出检测到的 Harness 原生 MCP 配置。如果里面已有 `easytodo`，可用 **Add** 将这条配置纳入 T3 Code 当前环境，供支持的 Harness 使用。Skill 与 MCP 分别安装，启用环境级 MCP 后，可从 EasyTodo 导出 `SKILL.md`，再按对应 Harness 的 Skill 配置方式使用。

旧版 EasyTodo 的 T3 Code 条目曾写入 Antigravity 的内部配置目录，或写入 `.t3/userdata/mcp_config.json`。新版用「在 T3 Code 中配置」显示该条目，状态以 T3 Code 的 **Tools** 和新会话中的工具列表为准。

参见 [T3 Code 工具配置](https://github.com/pingdotgg/t3code/blob/main/docs/user/tools.md)、[Codex 接入](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-codex.md)、[Antigravity 接入](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-antigravity.md)和 [Claude Code 接入说明](https://github.com/pingdotgg/t3code/blob/main/docs/user/faq.md)。

### 3.3 通用配置
- 界面底部提供**一键复制标准 MCP JSON** 与 **一键打开/导出 `SKILL.md` 文件夹**，方便接入 Cherry Studio 或未来新出的任意支持 MCP 的工具。

### 3.4 配置写入安全底线
1. **强制先备份**：每次改写任何外部工具配置文件前，先拷贝一份原文件到 `%AppData%\EasyTodo\backups\<tool>-<timestamp>.bak`。
2. **结构化无损合并**：JSON 使用标准 AST/Value 合并（TOML 使用 `toml_edit` 保留原文件注释与排版），只增改 `easytodo` 键，绝不覆盖用户其他 MCP Server。
3. **原子写入**：先写临时文件再 `rename` 替换，防止半写损坏配置。
4. **干净反注册**：支持在设置页一键取消某个工具的注册（以及卸载 EasyTodo 时可选一键清理所有已注册的 MCP 与 Skill）。

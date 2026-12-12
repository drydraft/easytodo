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

### 3.1 Windows 上的 29 组接入配置

向导按检测到的产品类型筛选，按接入配置计数。仅发现共享目录时，配置出现在「全部」，不会据此认定已安装某个具体客户端。分类可以重叠，例如 Codex 桌面版和 CLI 都已安装时，两类中各有一个入口，「全部」只计一次。

开关影响使用同一份用户配置的所有客户端。批量开启只处理当前筛选结果中可自动接入的配置，每组处理一次。Antigravity 的三个客户端共用一份全局配置，Gemini CLI 单独接入。TRAE 的多个版本使用各自的文件，向导会一起同步所列路径。

| 分类 | AI 工具 | 检测方式 | MCP 配置路径与格式 | 配套 Skill 同步 |
| :--- | :--- | :--- | :--- | :--- |
| **多智能体编排** | **[T3 Code](https://t3.codes/docs/tools)** | `%USERPROFILE%\.t3\` 或 `t3` | 在目标智能体会话中按需添加环境级 MCP（手动引导） | 导出/复制 `SKILL.md` |
| **终端 Agent** | **[Claude Code](https://code.claude.com/docs/en/mcp)** | `%USERPROFILE%\.claude\` / `.claude.json` / `claude` | `%USERPROFILE%\.claude.json`（`mcpServers`） | `%USERPROFILE%\.claude\skills\easytodo\SKILL.md` |
| **桌面端** | **[Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers)** | `%AppData%\Claude\` | `%AppData%\Claude\claude_desktop_config.json`（`mcpServers`） | 复用 MCP Instructions |
| **桌面端、终端 Agent、IDE 插件** | **[Codex 桌面版、CLI、IDE 插件](https://developers.openai.com/codex/mcp/)** | 桌面应用目录 / `codex` / IDE 插件目录。`~/.codex` 是共享目录 | `%USERPROFILE%\.codex\config.toml`（`[mcp_servers.easytodo]`） | `%USERPROFILE%\.codex\skills\easytodo\SKILL.md` |
| **终端 Agent** | **[Pi Agent](https://docs.pi.dev/latest/mcp)** | `%USERPROFILE%\.pi\` 或 `pi` | `%USERPROFILE%\.pi\agent\mcp.json`（支持 MCP 的独立版本） | `%USERPROFILE%\.pi\agent\skills\easytodo\SKILL.md` |
| **桌面端、终端 Agent、IDE / 编辑器** | **[Antigravity 桌面版、CLI、IDE](https://antigravity.google/docs/mcp/)** | 桌面应用目录 / `agy` / 独立 IDE 目录。`~/.gemini/config` 是共享目录 | `%USERPROFILE%\.gemini\config\mcp_config.json`（`mcpServers`） | `%USERPROFILE%\.gemini\config\skills\easytodo\SKILL.md` |
| **终端 Agent** | **[Gemini CLI](https://geminicli.com/docs/tools/mcp-server/)** | `%USERPROFILE%\.gemini\settings.json` 或 `gemini` | `%USERPROFILE%\.gemini\settings.json`（`mcpServers`） | `%USERPROFILE%\.gemini\skills\easytodo\SKILL.md` |
| **桌面端、终端 Agent** | **[OpenCode 桌面版、CLI](https://opencode.ai/docs/mcp-servers/)** | 桌面应用目录 / `opencode` / `~/.config/opencode` | `%USERPROFILE%\.config\opencode\opencode.json`（`mcp.easytodo`） | `%USERPROFILE%\.config\opencode\skills\easytodo\SKILL.md` |
| **IDE / 编辑器** | **[Cursor](https://developers.openai.com/resources/docs-mcp)** | `%USERPROFILE%\.cursor\` / 安装目录 / `cursor` | `%USERPROFILE%\.cursor\mcp.json`（`mcpServers`） | `%USERPROFILE%\.cursor\skills\easytodo\SKILL.md` |
| **IDE / 编辑器** | **[Windsurf](https://grafana.com/docs/grafana/latest/ai-tools/mcp/clients/windsurf/)** | `%USERPROFILE%\.codeium\windsurf\` / 安装目录 | `%USERPROFILE%\.codeium\windsurf\mcp_config.json`（`mcpServers`） | `%USERPROFILE%\.codeium\windsurf\skills\easytodo\SKILL.md` |
| **IDE / 编辑器** | **[Kiro (AWS)](https://kiro.dev/docs/mcp/configuration/)** | `%USERPROFILE%\.kiro\` / 安装目录 / `kiro` | `%USERPROFILE%\.kiro\settings\mcp.json`（`mcpServers`） | — |
| **终端 Agent** | **[GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)** | `%USERPROFILE%\.copilot\` 或 `copilot` | `%USERPROFILE%\.copilot\mcp-config.json`（`type:"local"`, `tools:["*"]`） | — |
| **IDE / 编辑器** | **[VS Code](https://code.visualstudio.com/docs/agent-customization/mcp-servers)** | `%AppData%\Code\User\` 或 `code` | `%AppData%\Code\User\mcp.json`（`servers`, `type:"stdio"`） | — |
| **IDE 插件** | **[Cline (VS Code)](https://docs.cline.bot/mcp/mcp-overview)** | `globalStorage\saoudrizwan.claude-dev\` | `settings\cline_mcp_settings.json`（`mcpServers`） | — |
| **IDE 插件** | **[Roo Code (VS Code)](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/docs/docs/features/mcp/using-mcp-in-roo.mdx)** | `globalStorage\rooveterinaryinc.roo-cline\` | `settings\mcp_settings.json`（兼容 `cline_mcp_settings.json`） | — |
| **终端 Agent、IDE 插件** | **[Kilo Code CLI、VS Code 插件](https://kilo.ai/docs/automate/mcp/using-in-kilo-code)** | `.config\kilo` / VS Code 扩展 / `kilo` | `~/.config/kilo/kilo.json` 或 `.jsonc`（`mcp`），旧版扩展使用 `settings\mcp_settings.json`（`mcpServers`） | 新版 `~/.config/kilo/skills/easytodo/SKILL.md` |
| **IDE / 编辑器** | **[Zed](https://zed.dev/docs/ai/mcp)** | `%AppData%\Zed\` 或 `zed` | `%AppData%\Zed\settings.json`（`context_servers`） | — |
| **终端 Agent** | **[Factory Droid CLI](https://docs.factory.com/harness/mcp)** | `%USERPROFILE%\.factory\` 或 `droid` | `%USERPROFILE%\.factory\mcp.json`（`mcpServers`） | `%USERPROFILE%\.factory\skills\easytodo\SKILL.md` |
| **终端 Agent** | **[Amp (Sourcegraph)](https://ampcode.com/docs/customize/mcp)** | `%USERPROFILE%\.config\amp\` 或 `amp` | `%USERPROFILE%\.config\amp\settings.json`（`amp.mcpServers`） | — |
| **IDE / 编辑器、桌面端** | **[TRAE / TRAE CN、TRAE SOLO CN](https://docs.trae.cn/ide_add-mcp-servers)** | `%AppData%` 下的 `Trae`、`Trae CN`（IDE）或 `TRAE SOLO CN`（桌面版）等 | 同一个开关同步详情中列出的各版本 `User\mcp.json` | `~/.trae/skills/easytodo/SKILL.md` 或 `~/.trae-cn/skills/easytodo/SKILL.md` |
| **桌面端、终端 Agent、IDE / 编辑器** | **[Qoder 桌面版、CLI、旧版 IDE](https://docs.qoder.com/qoder/connectors)** | `%USERPROFILE%\.qoder\` / `%AppData%\Qoder\` / `qoder` | 桌面版和 CLI 使用 `~/.qoder/settings.json`，旧版 IDE 使用已有的 `~/.qoder/mcp.json` | `%USERPROFILE%\.qoder\skills\easytodo\SKILL.md` |
| **IDE / 编辑器** | **[CodeBuddy IDE](https://www.codebuddy.cn/docs/ide/User-guide/MCP)** | CodeBuddy IDE 应用目录或用户配置 | `%USERPROFILE%\.codebuddy\mcp.json`（`mcpServers`, `type:"stdio"`） | `%USERPROFILE%\.codebuddy\skills\easytodo\SKILL.md` |
| **桌面端** | **[WorkBuddy](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide)** | `~/.workbuddy` 或 `%AppData%\WorkBuddy` 等 | 插件 → MCP 服务器 → 配置 MCP，合并到 `~/.workbuddy/mcp.json`（手动引导） | — |
| **终端 Agent** | **[Qwen Code CLI](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/mcp.md)** | `%USERPROFILE%\.qwen\` 或 `qwen` | `%USERPROFILE%\.qwen\settings.json`（`mcpServers`） | `%USERPROFILE%\.qwen\skills\easytodo\SKILL.md` |
| **终端 Agent** | **[Kimi Code CLI](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/customization/mcp.md)** | `%USERPROFILE%\.kimi-code\` / `.kimi\` / `kimi` | `%USERPROFILE%\.kimi-code\mcp.json`（兼容旧版 `.kimi\mcp.json`） | `%USERPROFILE%\.kimi-code\skills\easytodo\SKILL.md` |
| **终端 Agent** | **[iFlow CLI（心流）](https://docs.iflow.cn/cli/examples/mcp/)** | `%USERPROFILE%\.iflow\` 或 `iflow` | `%USERPROFILE%\.iflow\settings.json`（`mcpServers`） | `%USERPROFILE%\.iflow\skills\easytodo\SKILL.md` |
| **IDE / 编辑器** | **[文心快码 Comate](https://comate.baidu.com/docs/IDE%E5%8A%9F%E8%83%BD/MCP/)** | `%USERPROFILE%\.comate\` / `%AppData%\Comate\` / `comate` | Zulu 中配置 `<工程>\.comate\mcp.json`（手动引导） | — |
| **桌面端** | **[Cherry Studio](https://cherryai.com.cn/docs/zh-cn/advanced-basic/extensions/mcp/)** | `%AppData%\CherryStudio\` 或 `.cherrystudio\` | 从 JSON 导入后启用服务并绑定到目标智能体（手动引导） | 复制/导出 `SKILL.md` |
| **IDE 插件** | **[通义灵码 Lingma](https://help.aliyun.com/zh/lingma/guide-for-using-mcp)** | `%USERPROFILE%\.lingma\` | 客户端内「个人设置 → MCP 服务 → 配置文件添加」（手动引导） | 复制/导出 `SKILL.md` |

### 3.2 T3 Code 环境接入

T3 Code 是多智能体桌面编排应用，可以在同一环境中运行 Codex、Claude Code 等多家智能体。智能体自身和 T3 Code 环境都可能已经提供 EasyTodo。切换环境时，本机 EXE 路径与待办数据库不会自动跟过去。

1. 选择运行 EasyTodo 的本机环境和实际要用的智能体，发送「请调用 EasyTodo 的 `list_todos` 查询未完成待办，不要修改数据」。如果有成功的工具调用记录，即使返回空列表也已接通。
2. 若找不到工具，在 EasyTodo 的「AI 接入 → 手动引导 → T3 Code」查看并复制接入请求。该请求让智能体先检查当前环境和项目，仅在可访问命令、无同名服务且没有项目禁用项时，通过 `t3_mcp_server_update` 添加 `easytodo`。命令为安装目录中 `easytodo-mcp.exe` 的绝对路径，参数为空数组。复制本身不会改动 T3 Code。
3. 新开同一智能体的会话，或按 [T3 Code 会话说明](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) 重启智能体会话，重复查询。若服务被项目禁用，先确认项目的配置意图。若已找到工具但调用失败，检查运行环境、命令路径和权限，避免重复添加。

根据 [T3 Code 的支持范围](https://t3.codes/docs/tools)，Claude、Codex 和部分 ACP 智能体可以使用环境级命令服务。OpenCode 1.x 需要由 T3 Code 启动服务端，Pi、Muse Code 暂不接收环境级 MCP。若当前版本或智能体缺少管理工具，可用对应独立客户端的引导，并确认 T3 Code 实际加载了同一用户配置。更换智能体后再次验证。需要移除时，按当初添加的作用域处理。

### 3.3 手动配置与验证

「本机工具」的配置入口直达选中客户端，也可在「手动引导」的第一项切换客户端。下方片段和自动注册共用同一套格式生成逻辑。已有配置只合并 `easytodo` 条目，保留其他服务和用户设置。

- Codex 使用 TOML 表。VS Code 使用 `servers`，Zed 使用 `context_servers`，Amp 使用带点的完整键名 `amp.mcpServers`。OpenCode 与新版 Kilo 的 `command` 是数组。只有支持 `mcpServers` 和本地命令的其他客户端才适合使用「通用 MCP（JSON）」。
- 检测到 OpenCode、Kilo 或 Amp 仅有 JSONC 配置时，向导提供手动合并步骤，保留文件内注释。旧版 EasyTodo 写入的 Comate 用户级条目可以单独移除，新的项目配置请在目标工程中操作。
- 「配套 Skill」可导出 `SKILL.md` 或复制指令。是否加载由智能体决定。使用只读查询确认工具连通，再检查 Skill 是否生效。

### 3.4 配置写入安全底线
1. **强制先备份**：每次改写任何外部工具配置文件前，先拷贝一份原文件到 `%AppData%\EasyTodo\backups\<tool>-<timestamp>.bak`。
2. **结构化无损合并**：JSON 使用标准 AST/Value 合并（TOML 使用 `toml_edit` 保留原文件注释与排版），只增改 `easytodo` 键，绝不覆盖用户其他 MCP Server。
3. **原子写入**：先写临时文件再 `rename` 替换，防止半写损坏配置。
4. **干净反注册**：支持在设置页一键取消某个工具的注册（以及卸载 EasyTodo 时可选一键清理所有已注册的 MCP 与 Skill）。

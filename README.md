<div align="center">

<img src="assets/logo-app-icon.png" width="76" height="76" alt="EasyTodo Logo" />

# EasyTodo

**面向高频 AI 协作用户的 Windows 轻量桌面待办工具**

零内置模型 · 零 API Key · 透明任务栏待办条 · 原生 MCP & Skill 双向联动

[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0A8155?style=flat-square&logo=windows&logoColor=white)](https://github.com/drydraft/easytodo/releases)
[![Release](https://img.shields.io/badge/Version-v1.0.1-10B276?style=flat-square)](https://github.com/drydraft/easytodo/releases)
[![Stack](https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-181B22?style=flat-square)](docs/ARCHITECTURE.md)
[![Protocol](https://img.shields.io/badge/MCP-29%20AI%20Clients-10B276?style=flat-square)](docs/AI_INTEGRATION.md)
[![License](https://img.shields.io/badge/License-MIT-4D5856?style=flat-square)](LICENSE)

**简体中文** · [English](README_EN.md)

[快速上手](#快速上手) · [交互与界面指南](#界面与交互指南) · [AI 协作玩法](#日常-ai-协作玩法) · [设计细节与进阶](#面向开发者的设计与进阶信息) · [本地构建](#本地开发与构建)

</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/showcase-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/showcase-light.png" />
  <img src="assets/showcase-light.png" alt="EasyTodo 产品界面全景：AI 工具接入与设置中心、托盘主面板、带确认划开按钮的自动完成弹窗、Windows 任务栏嵌入式透明待办条" width="100%" />
</picture>

<p align="center">
  <sub>EasyTodo 全景视图（自动跟随 GitHub 浅色 / 深色主题）：AI 工具接入中心 · 托盘主面板 · AI 自动完成弹窗 · 任务栏透明待办条</sub>
</p>

---

## 核心使用逻辑

传统待办软件需要你反复切窗、手动维护进度，往往记完就忘。**EasyTodo** 围绕高频 AI 编码与办公流，把待办收束为一条无负担的三步闭环：

1. **安静常驻，抬眼可见**：程序常驻 Windows 系统托盘，并在任务栏托盘左侧直接嵌入一条**全透明、无底框的待办条**（类似任务栏歌词），不占任何桌面空间；按全局快捷键 `Alt+Shift+T` 或单击待办条即可秒呼主面板。
2. **随手记，或直接甩给 AI 记**：在面板顶部输入后回车即建（键入 `#` 自动联想项目）；在写代码或看群消息时，也可以直接在你常用的 AI 工具里口头说一句“记个待办”，或者把飞书/微信/QQ 聊天截图直接甩给 AI 批量拆解建单。
3. **干完活自动划掉，留痕可撤销**：AI 在会话中实际解决了对应任务后，会自动划掉该待办并写明一句清晰原因——任务栏原地亮起翡翠绿对勾 3 秒、右下角弹出无焦点轻提示（点无背景双层 `✓✓` 图标触发 `6px` 翡翠点阵波自左向右划开关闭，点 **撤销** 触发琥珀点阵波右→左回卷恢复），并在主面板「今日完成」区留下完整记录。

---

## 快速上手

### 1. 安装（免管理员权限）

前往 [GitHub Releases](https://github.com/drydraft/easytodo/releases) 下载最新 `EasyTodo_*_x64-setup.exe` 安装包并运行。

- 默认安装到当前用户目录 `%LocalAppData%\EasyTodo\`，**无需管理员权限**；
- 升级覆盖时路径保持稳定，已注册给各 AI 工具的 MCP 命令**永不断链**；
- 内置静默版本检查，发现新版本后在托盘菜单、通知卡片与设置侧栏提供一键流式下载与无感重启升级。

### 2. 一键接入本机 AI 工具

首次安装完成会自动打开**「AI 工具接入」**中心（后续可从托盘右键菜单或主面板右上角齿轮随时进入）：

- **自动扫描 29 款主流 AI 工具**：覆盖终端 Agent、AI IDE 与桌面客户端，按分类与搜索框（`/`）快速定位；
- **拨动开关即接入**：自动备份原配置文件至 `%AppData%\EasyTodo\backups\`，随后无损合并 MCP 配置并同步部署配套 `SKILL.md`；也支持点击右上角**「全部开启」**批量接入；
- **重启客户端或新开会话生效**：随时可拨回开关干净反注册，不动其他 MCP 配置。

<details>
<summary>查看已支持的 29 款 AI 客户端清单</summary>

| 分类 | 一键开关自动接入（MCP + Skill / MCP） | 客户端内手动引导 |
| :--- | :--- | :--- |
| **终端 Agent** | Claude Code、Codex CLI、Pi Agent、Antigravity（独立）、Gemini CLI、OpenCode、Qwen Code CLI、Kimi Code CLI、iFlow CLI（心流）、GitHub Copilot CLI、Factory Droid CLI、Amp (Sourcegraph) | — |
| **AI IDE** | Cursor、Trae / Trae CN、Qoder（阿里）、CodeBuddy（腾讯）、Windsurf、Kiro (AWS)、VS Code、Cline、Roo Code、Kilo Code、Zed、文心快码 Comate | 通义灵码 Lingma |
| **桌面端 / 编排** | Claude Desktop | T3 Code、WorkBuddy（腾讯）、Cherry Studio |

</details>

### 3. 接入 T3 Code（手动 3 步）

T3 Code 按环境统一管理 MCP 工具，由当前会话的 Harness（Codex / Claude Code / Antigravity）调用：

1. 在 EasyTodo 的**「AI 接入 → 手动引导 → T3 Code」**中一键复制 `easytodo-mcp.exe` 路径；
2. 打开 T3 Code 的 **Settings → Tools → Add MCP Server**，名称填 `easytodo`，类型选 `stdio`，路径填入 **Command**，**Args** 留空；
   > 若已通过 EasyTodo 一键接入了本机 Claude Code / Codex / Antigravity，也可在 T3 Code 的 **Found in your agents** 中直接点 **Add** 一键导入。
3. 新开会话，发一句 `帮我查一下 EasyTodo 里还有哪些未完成待办` 验证连通；如需截图提炼与自动完结准则，可在同一引导页一键导出或复制 `SKILL.md`。

---

## 界面与交互指南

EasyTodo 遵循低噪声、键盘优先的桌面交互设计，由四个轻量化窗口协同构成：

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/interaction-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/interaction-light.png" />
  <img src="assets/interaction-light.png" alt="EasyTodo 核心交互三联图解：向上堆叠默认态、悬停自然撑开与拖拽排序、三色 6px 点阵波语义动效" width="100%" />
</picture>

<p align="center">
  <sub>核心交互图解：向上堆叠默认紧凑态 · 悬停自然撑开与拖拽排序 · 完成 / 撤回 / 删除三色 6px 点阵波</sub>
</p>

### 1. 任务栏嵌入式透明待办条

锚定在主屏 Windows 任务栏系统托盘左侧，完全透明融入浅色/深色任务栏；当进入全屏应用、任务栏自动隐藏或改为竖置时自动收起让位。

| 操作 | 交互效果 |
| :--- | :--- |
| **鼠标滚轮 / 悬停左右箭头** | 原地静默切换未完成待办（右上角显示 `1/4` 序号） |
| **悬停超长标题** | 自动平滑跑马灯滚动展示完整标题，移开复位 |
| **拖拽左边缘竖条** | 实时无级调节待办条宽度（`112–420px` 并持久化）；**双击手柄**或托盘右键恢复默认 `188px` |
| **单击左侧小方框** | 不打开面板，直接原地划掉当前待办 |
| **右键单击** | 呼出原生系统菜单（开关待办条、恢复默认宽度、静音通知、打开设置、检查更新、退出） |
| **单击待办文字（智能聚焦状态机）** | 遵循确定性的单键聚焦逻辑，彻底消除“点击关闭时闪开闪闭”：<br>• 面板未展开 → 展开面板，并将该条未完成待办直接置为首卡前端高亮聚焦（若为已划掉项则定位至「今日完成」）；<br>• 面板已展开且正聚焦该条目 → 再次点击直接收起面板；<br>• 滚轮切到另一条并点击 → 保持面板展开，平滑切换聚焦到新条目；<br>• 滚轮切到另一条但未点击、再切回原条目后点击 → 仍视为二次点击原条目，直接收起。 |

### 2. 托盘主面板（`380 × 自适应..540` · 向上堆叠卡片与悬停展开）

按 `Alt+Shift+T`、单击任务栏待办条或单击系统托盘图标呼出；面板底部锚定于任务栏上方，点击面板外失焦自动收起，不残留桌面窗口。

- **向上堆叠聚焦与悬停自然撑开**：打开时默认以紧凑向上堆叠态呈现（主卡居底最前、后方卡片向上阶梯露边，无空余留白）。鼠标初次移入时后卡即时轻盈预抬起，停顿 `95ms` 确认意图后整列卡片平滑向上展开，顶栏静音/设置按钮在落定后错峰浮现；移出后从容折回（紧凑态右上角 `×` 与外缘构成防误触展开死区）。
- **零目标丢失（会话高度锁定）**：进入展开态后锁定本次会话视口高度，期间打勾、撤回、切换项目筛选或开关历史抽屉均不跳变面板高度；撤销提示条与历史记录抽屉均在工作区内原位覆层滑出，底部触发按钮始终停在鼠标原位一像素不移。
- **卡片拖拽排序与置顶**：展开态每张卡片左侧提供 6 点拖拽手柄，支持指针拖拽（视口边缘自动滚屏、翡翠落点指示线、`Esc` 取消、释放后 FLIP 平滑落位）以及键盘 `Space` 抓取 + `↑/↓` 排序；自定义顺序持久化至 SQLite `sort_order` 并实时同步任务栏待办条，跨置顶分界拖放自动衔接置顶态。
- **极速新建与内联编辑**：顶部输入回车即建，键入 `#` 自动弹出已有项目联想列表（`↑/↓` 与 `Tab`/`Enter` 秒选），处于特定项目筛选下自动继承标签；点击卡片展开内联编辑（标题、备注与一键项目标签，内置中文 IME 防误提交守卫），再次点击标题行保存并收起。
- **三色 `6px` 点阵波语义动效**：
  - **完成（翡翠绿 · 左→右）**：轻透浅灰雾罩 → 中央无画笔自绘发光翡翠大勾 → 无边界 `6px` 翡翠点阵光波自左向右连同卡片一并擦除；
  - **撤回（琥珀暖金 · 右→左）**：对称倒放——`6px` 琥珀点阵光波自右向左聚拢显形 → 大勾逆向收回 → 雾罩褪去；
  - **删除（绯红珊瑚 · 右→左）**：暖红轻雾与 `×` 微缩脉冲 → `6px` 绯红点阵光波自右向左拂散，底部悬浮 4 秒无损撤销条即时承接。
- **Linear 统一弹性滚动**：采用「快响应，慢落地」非线性阻尼滚轮与无箭头悬浮滚动条（`LinearScrollbar`），无论滚轮还是拖拉滑块越过顶/底边界，均由同一条 `tanh` 橡皮筋曲线与临界阻尼弹簧平滑回弹，并内置回弹死区防抽动。

<details>
<summary>主面板完整键盘流快捷键</summary>

| 快捷键 | 作用 |
| :--- | :--- |
| `Alt + Shift + T` | 全局呼出 / 收起主面板（可在偏好设置中录制修改） |
| `/` 或 `N` | 聚焦顶部极速新建输入框 |
| `↓` / `↑` 或 `J` / `K` | 在未完成待办列表中上下移动选中行（输入框为空时按 `↓` 直接进入列表） |
| `Space` 或 `X` | 划掉当前选中待办（焦点落在左侧 6 点手柄时按 `Space` 抓取卡片并用 `↑/↓` 排序） |
| `Enter` | 展开 / 保存当前选中待办的内联编辑卡（备注区支持 `Ctrl+Enter` 保存） |
| `P` | 置顶 / 取消置顶当前选中待办（FLIP 平滑升至首位） |
| `Delete` / `Backspace` | 删除当前选中待办（绯红点阵消散，底部 4 秒可无损撤销） |
| `Ctrl + Z` | 撤销刚完成或刚删除的待办（触发琥珀点阵反向聚拢复活） |
| `Esc` | 逐层退出：取消拖拽/编辑 → 退出选中 → 重置项目筛选 → 收起主面板 |

</details>

### 3. 后台无焦点轻提示弹窗（`396 × 116`）

当 AI 自动划掉待办、新建待办或检测到新版本时，在屏幕右下角弹出 **不抢占键盘焦点** 的极简分栏浮卡（打字写代码完全不受打断），默认停留约 3.4 秒后轻淡收起，鼠标悬停或键盘聚焦时自动暂停计时：

- **点击正文区域**：打开主面板并将对应待办置顶聚焦或滚动高亮定位（更新通知则直接打开设置页）。
- **点击双层打勾图标 `✓✓`（零背景呼吸感）**：悬浮于正文右侧留白区，与面板顶栏图标同源；静息无底色无边框，悬停轻现中性底雾且双层对勾翡翠舒展。点击瞬间微幅回弹反馈，随后由无边界 2D Canvas 渲染 **`6px` 有序翡翠点阵光波**（`900ms`）自左向右拂过并擦除卡片，同步消除系统托盘未读角标。
- **点击右侧「撤销 / 查看 / 更新」**：点击「撤销」触发反向语义 **`6px` 琥珀暖金点阵光波**（`680ms`）自右向左回卷擦除卡片并恢复待办；点击「查看 / 更新」一步直达对应页面。
- **右键弹窗**：快速静默关闭（关闭 Windows 系统动画时，仍原地保留用户主动点击触发的 `6px` 点阵波擦除质感，仅抑制缩放与位移）。

### 4. 设置与 AI 接入中心（`780 × 520`）

按需懒加载、关闭即释放 WebView 内存，包含三个视图：

- **AI 接入**：支持关键字搜索、分类筛选、直控开关与「全部开启」批处理；点击任一工具行可内联展开配置文件与 Skill 路径检查器（一键复制路径或打开所在文件夹）；「手动引导」拆分为 **T3 Code / 通用 MCP (JSON) / 配套 Skill** 三个独立指引页。
- **偏好设置**：自定义全局快捷键录制与一键重置；浅色 / 深色 / 跟随系统三态主题切换；任务栏嵌入式待办条开关、后台弹窗静音、开机静默自启、自动检查更新。
- **数据与备份**：查看本地 SQLite 与自动备份目录；支持一键迁移数据目录（如迁至 OneDrive / 坚果云等同步目录）；支持导出 Markdown / JSON 备份。

---

## 日常 AI 协作玩法

接入 MCP 与配套 `SKILL.md` 后，你不需要记任何命令，按自然习惯对话即可：

- **写代码顺手记**：在 IDE 或终端 Agent 里随口说一句 *“先记个待办：补一下订单导出的 CSV 字段校验”*，AI 自动写入当前项目标签，不打断主线任务。
- **截图 / 聊天记录一键拆解**：收到飞书、微信或 QQ 里的长消息或截图，直接贴给 AI 说 *“把这里要我跟进的事建到 EasyTodo”*，AI 自动过滤寒暄、查重并用 `batch_add_todos` 批量建单，且只弹出 1 条合并通知不刷屏。
- **干完活自动划掉**：当你在项目仓库中让 AI 修完 Bug、跑通测试后，AI 会核对当前项目未完成待办，调用 `complete_todo` 划掉对应事项并附上一句人话说明（例如 *“已在 ws_client.rs 修复心跳超时重置并通过单测”*），桌面端即时反馈且随时可撤销。

---

## 面向开发者的设计与进阶信息

### 几个刻意做“轻”的设计决策

1. **零内置模型，全面复用现有 AI 工具**：不内置任何 LLM、不要求用户配置 API Key，也不做重复的聊天框；通过标准 `stdio` MCP 提供稳定精准的数据操作，通过 `SKILL.md` 约束 AI 仅在必要时机调用、避免无谓消耗 Token。
2. **明确留痕 + 协议层防错**：`complete_todo` 强制要求传入非空 `reason`，结合 `add_todo` 的同项目相似度防重检测、任务栏 3 秒原地反馈、弹窗一键撤销与主面板 4 秒无损撤销条，让“AI 自动划掉”既省心又零失控焦虑。
3. **无焦点浮窗、空间稳定与无硬边动效**：任务栏待办条与轻提示弹窗均配置 Win32 `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST`，弹出或点击绝不抢走编辑器光标；主面板通过会话高度锁定与覆层抽屉杜绝操作时的高度跳变；三色 `6px` 点阵波采用按需启停的 2D Canvas 晶点能量场，自然衰减至 `0px` 彻底告别矩形图层裁切感。
4. **安全修改外部配置**：写入任何第三方 AI 工具配置前，强制时间戳备份至 `%AppData%\EasyTodo\backups\`；JSON 采用结构化合并，TOML（如 Codex）使用 `toml_edit` 无损保留原注释与格式，并以临时文件原子替换写入。

### 极简运行机制

EasyTodo 采用 **Cargo Workspace + Tauri v2**，桌面端与独立 MCP Server 共享同一个 Rust 核心库 `easytodo-core`，直接读写本地 SQLite（WAL 模式，支持多 AI 会话并发读写）：

```text
AI 客户端 (stdio JSON-RPC) ─▶ easytodo-mcp.exe ─┬─▶ 本地 SQLite WAL (%AppData%\EasyTodo\easytodo.db)
                                                 └─▶ Windows Named Pipe (150ms 非阻塞通知) ─▶ EasyTodo.exe 实时刷新 UI
```

- **离线独立可用**：即使桌面托盘程序未启动，MCP Server 仍直接读写 SQLite 100% 正常工作；桌面端运行时通过本地命名管道（零 TCP 端口占用、无防火墙弹窗）即时同步界面、任务栏条与弹窗。
- 更多存储 Schema、IPC 载荷与客户端适配路径详见 [技术架构文档](docs/ARCHITECTURE.md) 与 [AI 集成规范](docs/AI_INTEGRATION.md)。

### MCP 工具集（`easytodo-mcp.exe`）

| 工具名 | 作用 | 关键说明 |
| :--- | :--- | :--- |
| `list_todos` | 查询待办 | 支持 `status`（`open`/`done`/`all`）、`project`、`query`、`limit` |
| `list_projects` | 列出项目标签 | 返回已有项目名及未完成计数，便于 AI 统一命名 |
| `add_todo` | 新建单条待办 | 默认对同项目高相似度未完成项做防重检测 |
| `batch_add_todos` | 批量新建待办 | 专为消息截图拆解设计，合并为 1 条通知不刷屏 |
| `complete_todo` | 自动划掉待办 | **必填一句话 `reason`**，实时触发任务栏原地划掉与弹窗反馈 |
| `reopen_todo` | 恢复未完成 | 撤销完结状态并实时刷新桌面端 |
| `update_todo` | 局部更新待办 | 仅更新传入的标题、项目、备注或置顶字段 |
| `delete_todo` | 删除待办 | 仅在明确要求删除时使用 |

---

## 本地开发与构建

### 环境要求

- Windows 10 / 11（内置 WebView2 Runtime）
- Rust 1.80+（`x86_64-pc-windows-msvc`）与 Visual Studio Build Tools
- Node.js 20+ 与 `pnpm`

### 常用命令

```powershell
# 运行 Rust 核心库与 MCP 协议测试
cargo test -p easytodo-core -p easytodo-mcp

# 仅校验与构建前端桌面 UI
pnpm --dir apps/desktop install
pnpm --dir apps/desktop build

# 一键编译 Release 并生成免管理员 NSIS 安装包
.\scripts\build-windows.ps1
```

构建产物位于 `target/release/`（`easytodo-desktop.exe`、`easytodo-mcp.exe`）及 `target/release/bundle/nsis/EasyTodo_*_x64-setup.exe`。

### 仓库结构与文档索引

```text
easytodo/
├── crates/
│   ├── easytodo-core/      # Rust 共享核心（模型、SQLite WAL、Named Pipe IPC、29 款 AI 接入器、WinINet 更新器）
│   └── easytodo-mcp/       # 单文件独立 stdio MCP Server（easytodo-mcp.exe）
├── apps/desktop/           # Tauri v2 桌面端（托盘面板 / 任务栏待办条 / 轻提示弹窗 / 设置与接入中心）
├── skills/easytodo/        # 官方配套 Skill（SKILL.md）
├── scripts/                # Windows 一键构建与 NSIS 打包脚本
├── docs/                   # 需求、设计决策、UI 规范、架构与 AI 集成文档
└── assets/                 # 品牌图标、托盘四态图标与全景 UI 展示图
```

- [产品需求文档（PRD）](docs/PRD.md) · [设计决策记录（DECISIONS）](docs/DECISIONS.md) · [桌面 UI / UX 规范（UI_DESIGN）](docs/UI_DESIGN.md)
- [AI 集成规范（AI_INTEGRATION）](docs/AI_INTEGRATION.md) · [技术架构与存储设计（ARCHITECTURE）](docs/ARCHITECTURE.md)

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

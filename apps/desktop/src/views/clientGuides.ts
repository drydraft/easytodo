import type { ClientCategory, DetectedClient } from '../types';

export const VERIFY_PROMPT = '请调用 EasyTodo 的 list_todos 查询未完成待办，不要修改数据。';

export function t3SetupPrompt(path: string) {
  if (!path) return '';
  return [
    '请先检查本机 T3 Code 会话能否调用 EasyTodo，已可用就停止。',
    '仅在运行环境能访问下方文件时，使用 T3 的 MCP 管理工具检查本环境和当前项目。',
    '如已有同名配置或项目禁用项，请告知我并保留原设置。',
    '否则请用 t3_mcp_server_update 添加环境级 stdio 服务 easytodo，args 为空数组。',
    '如工具不可用，请告诉我，不要修改配置文件。',
    'command 为 ' + path,
  ].join('');
}

type GuideSteps = {
  open: string;
  save?: string;
  verify: string;
};

const guides: Record<string, GuideSteps> = {
  claude: {
    open: '编辑 Claude Code 的用户配置，所有项目共用顶层 mcpServers',
    verify: '重开 Claude Code，输入 /mcp 查看 easytodo',
  },
  codex: {
    open: '打开 Codex 的用户级 config.toml，自定义目录以 CODEX_HOME 为准',
    save: '合并下方 TOML，已存在同名表时只更新其中的命令',
    verify: '重开 Codex 桌面版，在本机项目中新开会话验证',
  },
  pi: {
    open: '打开支持原生 MCP 的 Pi 用户配置。可信项目的 .pi/mcp.json 可覆盖同名服务',
    verify: '在 Pi 输入 /reload，再用 /mcp 检查连接',
  },
  antigravity: {
    open: '打开 Antigravity 的全局配置。仅当前项目可用 .agents/mcp_config.json',
    verify: '刷新 Antigravity 桌面版的 MCP 列表，在新会话中验证',
  },
  gemini_cli: {
    open: '编辑 Gemini CLI 的用户级 settings.json，保留模型等其他设置',
    verify: '重开 Gemini CLI，用 /mcp list 检查 easytodo',
  },
  opencode: {
    open: '编辑 OpenCode 全局配置。项目目录里的同名配置优先',
    save: '合并到 mcp 下，保留 local 类型和命令数组',
    verify: '重开 OpenCode 桌面版，在本地会话中验证',
  },
  claude_desktop: {
    open: '打开 Claude 桌面版的开发者设置，选择 Edit Config',
    verify: '从托盘彻底退出 Claude 再打开，在新对话中启用工具',
  },
  trae: {
    open: '在对应版本的 TRAE 打开设置 → MCP → 添加 → 手动添加',
    save: '粘贴 JSON 并保存。仅项目使用时合并到 .trae/mcp.json',
    verify: '在本地任务或工作树的 Agent 中启用 easytodo 并验证',
  },
  qoder: {
    open: 'Qoder 桌面端打开连接器 → 添加连接器 → 自定义 MCP → JSON',
    save: '粘贴配置，确认服务器名称与命令后保存',
    verify: '选中连接器后新建对话验证',
  },
  codebuddy: {
    open: '在 CodeBuddy IDE 的对话框点 + → MCP → 配置 MCP',
    verify: '在「我的 MCP」确认 easytodo 已连接，再发起会话',
  },
  workbuddy: {
    open: '在 WorkBuddy 侧栏打开插件 → MCP 服务器 → 配置 MCP',
    save: '将 easytodo 合并到 ~/.workbuddy/mcp.json 的 mcpServers 下',
    verify: '等 WorkBuddy 服务器状态变绿后，再发起任务',
  },
  qwen_code: {
    open: '打开 Qwen Code 的用户级 settings.json，保留其他 CLI 设置',
    verify: '在可信目录启动 qwen，输入 /mcp 检查连接',
  },
  kimi_cli: {
    open: '编辑 Kimi Code 用户配置。旧版 kimi-cli 使用 ~/.kimi/mcp.json',
    verify: '重开 Kimi 会话并输入 /mcp 检查服务',
  },
  iflow: {
    open: '编辑 iFlow CLI 的用户级 settings.json',
    verify: '在 iFlow 输入 /mcp refresh，再用 /mcp list 检查',
  },
  comate: {
    open: '打开目标工程，在文心快码 Zulu 中选择更多 → MCP → ＋配置',
    save: '合并到当前工程的 .comate/mcp.json，避免提交本机路径',
    verify: '在「已安装」中启用 easytodo，回到 Zulu 验证',
  },
  cherry_studio: {
    open: '打开 Cherry Studio 设置 → MCP → MCP 服务器 → 添加 → 从 JSON 导入',
    save: '确认无同名服务后导入完整 JSON 并启用服务器',
    verify: '为目标智能体绑定 easytodo 或在支持工具调用的对话中启用',
  },
  lingma: {
    open: '在灵码插件打开个人设置 → MCP 服务 → + → 配置文件添加',
    save: '在配置框中粘贴 JSON，保存并启用 easytodo',
    verify: '打开工程，切到智能体模式后验证',
  },
  cursor: {
    open: '编辑 Cursor 全局 MCP 文件，单个项目也可使用 .cursor/mcp.json',
    verify: '在 Cursor 中确认 easytodo 已启用，切到 Agent 验证',
  },
  windsurf: {
    open: '编辑 Windsurf 的 Cascade 全局 MCP 配置',
    verify: '在 Cascade 的 MCP 面板刷新服务后验证',
  },
  kiro: {
    open: '编辑 Kiro 用户级 MCP 配置，单个工作区可用 .kiro/settings/mcp.json',
    verify: '在 Kiro 的 MCP Servers 面板重连 easytodo 后验证',
  },
  copilot_cli: {
    open: '打开 GitHub Copilot CLI 的用户级 mcp-config.json',
    save: '合并 local 服务。tools 中的 * 允许使用该服务的所有工具',
    verify: '重开 Copilot CLI，用 /mcp 检查服务',
  },
  cline: {
    open: '在 VS Code 打开 Cline 的 MCP Servers，编辑 MCP Settings',
    verify: '在 Cline 的已安装服务器中确认连接并新建任务',
  },
  roo_code: {
    open: '在已安装的 Roo Code 扩展内打开 MCP Servers 的全局配置',
    verify: '检查 Roo Code 中 easytodo 的状态，在支持 MCP 的模式验证',
  },
  kilo_code: {
    open: '打开 Kilo 全局配置，项目也可使用 .kilo/kilo.jsonc',
    save: '在 mcp 下合并 local 服务，保留命令数组',
    verify: '在 Kilo 的 MCP Servers 中确认服务已启用',
  },
  zed: {
    open: '打开 Zed 的用户设置 JSON，找到 context_servers',
    save: '合并 easytodo 到 context_servers，保留其他编辑器设置',
    verify: '在 Zed Agent 面板启用该服务器的工具后验证',
  },
  droid: {
    open: '打开 Factory Droid 的用户配置，单个项目可用 .factory/mcp.json',
    verify: '重开 Droid，在 /mcp 中检查 easytodo',
  },
  amp: {
    open: '打开 Amp 用户设置，找到名为 amp.mcpServers 的完整键名',
    save: '保留键名中的点，合并 easytodo 并保存',
    verify: '重开 Amp，在新线程里调用 EasyTodo',
  },
  vscode: {
    open: '打开 VS Code 用户级 mcp.json，项目也可用 .vscode/mcp.json',
    save: '将 easytodo 合并到 servers，保留 type 为 stdio',
    verify: '在 VS Code 启动此服务器，在 Copilot 的 Agent 模式中启用工具',
  },
};

export function clientGuide(client: DetectedClient, category?: ClientCategory): GuideSteps | undefined {
  const base = guides[client.id];
  if (category === 'cli') {
    switch (client.id) {
      case 'codex':
        return { ...base, verify: '运行 codex mcp list，在新的 Codex CLI 会话中验证' };
      case 'antigravity':
        return { ...base, verify: '重新启动 agy，输入 /mcp 检查 easytodo' };
      case 'opencode':
        return { ...base, verify: '运行 opencode mcp list，在新会话中验证' };
      case 'qoder':
        return { open: '打开 Qoder CLI 用户级 settings.json', verify: '运行 qoder mcp list 检查连接' };
      case 'kilo_code':
        return { ...base, verify: '重开 Kilo CLI，在新会话中验证' };
    }
  }
  if (client.id === 'codex' && category === 'extension') {
    return { ...base, verify: '重新加载编辑器，在 Codex 插件中新建会话验证' };
  }
  if (client.id === 'antigravity' && category === 'ide') {
    return {
      open: '在 Antigravity IDE 的智能体侧栏打开 MCP Servers → Manage MCP Servers → View raw config',
      verify: '刷新 IDE 的 MCP 列表，在编辑器的智能体侧栏验证',
    };
  }
  if (client.id === 'qoder' && category === 'ide') {
    return { open: '打开旧版 Qoder IDE 已有的 mcp.json', verify: '在 Qoder IDE 重新加载服务后验证' };
  }
  if (client.id === 'kilo_code' && client.configPath?.endsWith('mcp_settings.json')) {
    return {
      open: '打开旧版 Kilo Code 扩展的 MCP Servers 全局配置',
      verify: '在旧版扩展中重连 easytodo 后验证',
    };
  }
  return base;
}

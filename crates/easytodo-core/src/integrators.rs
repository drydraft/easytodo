use crate::error::{CoreError, Result};
use crate::model::{ClientCategory, ClientOperationResult, DetectedClient, IntegrationStatus};
use crate::paths::{atomic_write, backups_dir, resolve_mcp_exe_path};
use crate::EMBEDDED_SKILL_MD;
use chrono::Local;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{Array, DocumentMut, Item, Table, Value as TomlValue};

const T3_MCP_SETTINGS: &str = "在 T3 Code 的 Settings → Tools 中添加 EasyTodo MCP";
const WORKBUDDY_MCP_SETTINGS: &str = "在 WorkBuddy 的 设置 → 连接器 / MCP 中导入标准 JSON 配置";
const CHERRY_MCP_SETTINGS: &str = "在 Cherry Studio 的 设置 → MCP 服务器 → 从 JSON 导入";
const LINGMA_MCP_SETTINGS: &str = "在通义灵码 个人设置 → MCP 服务 → 配置文件添加";

#[derive(Debug, Clone)]
pub struct ClientEnv {
    pub home_dir: PathBuf,
    pub appdata_dir: PathBuf,
    pub local_appdata_dir: PathBuf,
    pub backups_dir: PathBuf,
    pub check_path_cli: bool,
}

impl ClientEnv {
    pub fn system() -> Self {
        let home_dir = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        let appdata_dir = std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home_dir.join("AppData").join("Roaming"));
        let local_appdata_dir = std::env::var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home_dir.join("AppData").join("Local"));
        Self {
            home_dir,
            appdata_dir,
            local_appdata_dir,
            backups_dir: backups_dir(),
            check_path_cli: true,
        }
    }
}

#[derive(Debug, Clone)]
enum ConfigFormat {
    /// Client manages MCP registrations inside its own UI / internal store.
    Manual(&'static str),
    /// Standard JSON `{ "<root_key>": { "easytodo": { "command": "...", "args": [] } } }`
    JsonMcpServers {
        root_key: &'static str,
        include_stdio_type: bool,
    },
    /// GitHub Copilot CLI `{ "mcpServers": { "easytodo": { "type": "local", "command": "...", "args": [], "tools": ["*"] } } }`
    JsonCopilotCli,
    /// OpenCode `{ "mcp": { "easytodo": { "type": "local", "command": ["..."], "enabled": true } } }`
    JsonOpenCodeMcp,
    /// Codex TOML `[mcp_servers.easytodo]`
    TomlMcpServers,
}

#[derive(Debug, Clone)]
struct ClientTarget {
    id: &'static str,
    name: &'static str,
    icon_key: &'static str,
    category: ClientCategory,
    priority: u8,
    format: ConfigFormat,
    installed: bool,
    config_paths: Vec<PathBuf>,
    skill_files: Vec<PathBuf>,
}

pub fn scan_clients() -> Vec<DetectedClient> {
    let env = ClientEnv::system();
    let mcp_exe = resolve_mcp_exe_path();
    scan_clients_with_env(&env, &mcp_exe)
}

pub fn scan_clients_with_env(env: &ClientEnv, expected_mcp: &Path) -> Vec<DetectedClient> {
    let targets = build_targets(env);
    let mut indexed: Vec<(bool, u8, usize, DetectedClient)> = targets
        .into_iter()
        .enumerate()
        .map(|(idx, t)| {
            let installed = t.installed;
            let prio = t.priority;
            let evaluated = evaluate_target(t, expected_mcp);
            (!installed, prio, idx, evaluated)
        })
        .collect();
    indexed.sort_by_key(|(not_installed, prio, idx, _)| (*not_installed, *prio, *idx));
    indexed.into_iter().map(|(_, _, _, c)| c).collect()
}

pub fn register_client(client_id: &str) -> Result<ClientOperationResult> {
    let env = ClientEnv::system();
    let mcp_exe = resolve_mcp_exe_path();
    register_client_with_env(&env, client_id, &mcp_exe)
}

pub fn register_client_with_env(
    env: &ClientEnv,
    client_id: &str,
    mcp_exe: &Path,
) -> Result<ClientOperationResult> {
    let target = build_targets(env)
        .into_iter()
        .find(|t| t.id == client_id)
        .ok_or_else(|| CoreError::NotFound(format!("未知 AI 工具: {client_id}")))?;

    if !target.installed {
        return Err(CoreError::Integration(format!(
            "未检测到 {}，请先安装或使用手动引导",
            target.name
        )));
    }
    if let ConfigFormat::Manual(hint) = target.format {
        return Err(CoreError::Integration(hint.into()));
    }

    let mut backup_paths = Vec::new();
    for cfg_path in &target.config_paths {
        if let Some(bak) = backup_file_if_exists(&env.backups_dir, target.id, cfg_path)? {
            backup_paths.push(bak.to_string_lossy().to_string());
        }
        match target.format {
            ConfigFormat::Manual(_) => unreachable!(),
            ConfigFormat::JsonMcpServers {
                root_key,
                include_stdio_type,
            } => merge_json_mcp(cfg_path, root_key, include_stdio_type, mcp_exe)?,
            ConfigFormat::JsonCopilotCli => merge_copilot_cli_mcp(cfg_path, mcp_exe)?,
            ConfigFormat::JsonOpenCodeMcp => merge_opencode_mcp(cfg_path, mcp_exe)?,
            ConfigFormat::TomlMcpServers => merge_toml_mcp(cfg_path, mcp_exe)?,
        }
    }

    for skill_file in &target.skill_files {
        atomic_write(skill_file, EMBEDDED_SKILL_MD.as_bytes())?;
    }

    Ok(ClientOperationResult {
        client_id: target.id.to_string(),
        ok: true,
        message: format!("已接入 {}", target.name),
        backup_paths,
    })
}

pub fn unregister_client(client_id: &str) -> Result<ClientOperationResult> {
    let env = ClientEnv::system();
    unregister_client_with_env(&env, client_id)
}

pub fn unregister_client_with_env(
    env: &ClientEnv,
    client_id: &str,
) -> Result<ClientOperationResult> {
    let target = build_targets(env)
        .into_iter()
        .find(|t| t.id == client_id)
        .ok_or_else(|| CoreError::NotFound(format!("未知 AI 工具: {client_id}")))?;
    if let ConfigFormat::Manual(hint) = target.format {
        return Err(CoreError::Integration(hint.into()));
    }

    let mut backup_paths = Vec::new();
    for cfg_path in &target.config_paths {
        if cfg_path.exists() {
            if let Some(bak) = backup_file_if_exists(&env.backups_dir, target.id, cfg_path)? {
                backup_paths.push(bak.to_string_lossy().to_string());
            }
            match target.format {
                ConfigFormat::Manual(_) => unreachable!(),
                ConfigFormat::JsonMcpServers { root_key, .. } => {
                    remove_json_mcp(cfg_path, root_key)?
                }
                ConfigFormat::JsonCopilotCli => remove_json_mcp(cfg_path, "mcpServers")?,
                ConfigFormat::JsonOpenCodeMcp => remove_json_mcp(cfg_path, "mcp")?,
                ConfigFormat::TomlMcpServers => remove_toml_mcp(cfg_path)?,
            }
        }
    }

    for skill_file in &target.skill_files {
        if skill_file.exists() {
            let _ = fs::remove_file(skill_file);
        }
        if let Some(skill_dir) = skill_file.parent() {
            if skill_dir
                .file_name()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("easytodo"))
                .unwrap_or(false)
            {
                let _ = fs::remove_dir(skill_dir);
            }
        }
    }

    Ok(ClientOperationResult {
        client_id: target.id.to_string(),
        ok: true,
        message: format!("已取消 {} 接入", target.name),
        backup_paths,
    })
}

pub fn client_config_dir(client_id: &str) -> Result<PathBuf> {
    let env = ClientEnv::system();
    client_config_dir_with_env(&env, client_id)
}

pub fn client_config_dir_with_env(env: &ClientEnv, client_id: &str) -> Result<PathBuf> {
    let target = build_targets(env)
        .into_iter()
        .find(|t| t.id == client_id)
        .ok_or_else(|| CoreError::NotFound(format!("未知 AI 工具: {client_id}")))?;

    for cfg in &target.config_paths {
        if let Some(parent) = cfg.parent() {
            if parent.is_dir() {
                return Ok(parent.to_path_buf());
            }
            if let Some(grand) = parent.parent() {
                if grand.is_dir() {
                    return Ok(grand.to_path_buf());
                }
            }
        }
    }
    Err(CoreError::NotFound(format!(
        "尚未找到 {} 的本地配置目录",
        target.name
    )))
}

pub fn standard_mcp_json_snippet() -> String {
    let mcp_path = resolve_mcp_exe_path();
    let doc = json!({
        "mcpServers": {
            "easytodo": {
                "command": mcp_path.to_string_lossy().to_string(),
                "args": []
            }
        }
    });
    serde_json::to_string_pretty(&doc).unwrap_or_default()
}

fn build_targets(env: &ClientEnv) -> Vec<ClientTarget> {
    let mut targets = Vec::new();
    let std_json = ConfigFormat::JsonMcpServers {
        root_key: "mcpServers",
        include_stdio_type: false,
    };
    let has_cli = |cmd: &str| env.check_path_cli && command_exists(cmd);

    // =====================================================
    // Core Agent Harnesses & Orchestrators
    // =====================================================

    // 1. T3 Code (Environment-level MCP via Settings → Tools)
    let t3_installed = env.home_dir.join(".t3").is_dir() || has_cli("t3");
    targets.push(ClientTarget {
        id: "t3code",
        name: "T3 Code",
        icon_key: "t3code",
        category: ClientCategory::Desktop,
        priority: 1,
        format: ConfigFormat::Manual(T3_MCP_SETTINGS),
        installed: t3_installed,
        config_paths: vec![],
        skill_files: vec![],
    });

    // 2. Claude Code
    let claude_dir = env.home_dir.join(".claude");
    let claude_json = env.home_dir.join(".claude.json");
    let claude_installed = claude_dir.is_dir() || claude_json.exists() || has_cli("claude");
    targets.push(ClientTarget {
        id: "claude",
        name: "Claude Code",
        icon_key: "claude",
        category: ClientCategory::Cli,
        priority: 2,
        format: std_json.clone(),
        installed: claude_installed,
        config_paths: vec![claude_json],
        skill_files: vec![claude_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 3. Codex CLI / App
    let codex_dir = env.home_dir.join(".codex");
    let codex_cfg = codex_dir.join("config.toml");
    let codex_installed = codex_dir.is_dir() || has_cli("codex");
    targets.push(ClientTarget {
        id: "codex",
        name: "Codex CLI",
        icon_key: "codex",
        category: ClientCategory::Cli,
        priority: 3,
        format: ConfigFormat::TomlMcpServers,
        installed: codex_installed,
        config_paths: vec![codex_cfg],
        skill_files: vec![codex_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 4. Pi Agent (native MCP + pi-mcp-adapter via ~/.pi/agent/mcp.json)
    let pi_root = env.home_dir.join(".pi");
    let pi_agent_dir = pi_root.join("agent");
    let pi_installed = pi_agent_dir.is_dir() || pi_root.is_dir() || has_cli("pi");
    targets.push(ClientTarget {
        id: "pi",
        name: "Pi Agent",
        icon_key: "pi",
        category: ClientCategory::Cli,
        priority: 4,
        format: std_json.clone(),
        installed: pi_installed,
        config_paths: vec![pi_agent_dir.join("mcp.json")],
        skill_files: vec![pi_agent_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 5. Antigravity (standalone profile)
    let gemini_dir = env.home_dir.join(".gemini");
    let agy_cfg_dir = gemini_dir.join("config");
    let agy_cfg = agy_cfg_dir.join("mcp_config.json");
    let agy_installed = agy_cfg_dir.is_dir() || has_cli("agy");
    targets.push(ClientTarget {
        id: "antigravity",
        name: "Antigravity（独立）",
        icon_key: "antigravity",
        category: ClientCategory::Ide,
        priority: 5,
        format: std_json.clone(),
        installed: agy_installed,
        config_paths: vec![agy_cfg],
        skill_files: vec![agy_cfg_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 6. Gemini CLI (Google official CLI)
    let gemini_cli_cfg = gemini_dir.join("settings.json");
    let gemini_cli_installed = gemini_cli_cfg.exists() || has_cli("gemini");
    targets.push(ClientTarget {
        id: "gemini_cli",
        name: "Gemini CLI",
        icon_key: "gemini",
        category: ClientCategory::Cli,
        priority: 6,
        format: std_json.clone(),
        installed: gemini_cli_installed,
        config_paths: vec![gemini_cli_cfg],
        skill_files: vec![gemini_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 7. OpenCode
    let opencode_dir = env.home_dir.join(".config").join("opencode");
    let opencode_installed = opencode_dir.is_dir() || has_cli("opencode");
    targets.push(ClientTarget {
        id: "opencode",
        name: "OpenCode",
        icon_key: "opencode",
        category: ClientCategory::Cli,
        priority: 7,
        format: ConfigFormat::JsonOpenCodeMcp,
        installed: opencode_installed,
        config_paths: vec![opencode_dir.join("opencode.json")],
        skill_files: vec![opencode_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 8. Claude Desktop
    let claude_desktop_dir = env.appdata_dir.join("Claude");
    let claude_desktop_cfg = claude_desktop_dir.join("claude_desktop_config.json");
    let claude_desktop_installed = claude_desktop_dir.is_dir() || claude_desktop_cfg.exists();
    targets.push(ClientTarget {
        id: "claude_desktop",
        name: "Claude Desktop",
        icon_key: "claude",
        category: ClientCategory::Desktop,
        priority: 8,
        format: std_json.clone(),
        installed: claude_desktop_installed,
        config_paths: vec![claude_desktop_cfg],
        skill_files: vec![],
    });

    // =====================================================
    // Popular Domestic AI IDEs, CLIs & Desktop Clients (国内热门)
    // =====================================================

    // 9. Trae / Trae CN (ByteDance) — auto-syncs all installed Trae AppData & skill variants
    let trae_global_appdata = env.appdata_dir.join("Trae");
    let trae_cn_appdata = env.appdata_dir.join("Trae CN");
    let trae_solo_cn_appdata = env.appdata_dir.join("TRAE SOLO CN");
    let trae_variants = [&trae_global_appdata, &trae_cn_appdata, &trae_solo_cn_appdata];
    let mut trae_cfgs: Vec<PathBuf> = trae_variants
        .iter()
        .filter(|d| d.is_dir())
        .map(|d| d.join("User").join("mcp.json"))
        .collect();
    let trae_home = env.home_dir.join(".trae");
    let trae_cn_home = env.home_dir.join(".trae-cn");
    let trae_installed =
        !trae_cfgs.is_empty() || trae_home.is_dir() || trae_cn_home.is_dir() || has_cli("trae");
    if trae_cfgs.is_empty() {
        trae_cfgs.push(trae_cn_appdata.join("User").join("mcp.json"));
    }
    let mut trae_skills = Vec::new();
    if trae_cn_home.is_dir() || trae_cn_appdata.is_dir() || trae_solo_cn_appdata.is_dir() {
        trae_skills.push(trae_cn_home.join("skills").join("easytodo").join("SKILL.md"));
    }
    if trae_home.is_dir() || trae_global_appdata.is_dir() || trae_skills.is_empty() {
        trae_skills.push(trae_home.join("skills").join("easytodo").join("SKILL.md"));
    }
    targets.push(ClientTarget {
        id: "trae",
        name: "Trae / Trae CN",
        icon_key: "trae",
        category: ClientCategory::Ide,
        priority: 10,
        format: std_json.clone(),
        installed: trae_installed,
        config_paths: trae_cfgs,
        skill_files: trae_skills,
    });

    // 10. Qoder (Alibaba AI IDE / CLI)
    let qoder_dir = env.home_dir.join(".qoder");
    let qoder_appdata = env.appdata_dir.join("Qoder");
    let qoder_mcp = qoder_dir.join("mcp.json");
    let qoder_cfg = if qoder_mcp.exists() {
        qoder_mcp
    } else {
        qoder_dir.join("settings.json")
    };
    let qoder_installed = qoder_dir.is_dir() || qoder_appdata.is_dir() || has_cli("qoder");
    targets.push(ClientTarget {
        id: "qoder",
        name: "Qoder（阿里）",
        icon_key: "qoder",
        category: ClientCategory::Ide,
        priority: 11,
        format: std_json.clone(),
        installed: qoder_installed,
        config_paths: vec![qoder_cfg],
        skill_files: vec![qoder_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 11. CodeBuddy (Tencent IDE / CLI)
    let codebuddy_dir = env.home_dir.join(".codebuddy");
    let codebuddy_appdata = env.appdata_dir.join("CodeBuddy");
    let codebuddy_installed =
        codebuddy_dir.is_dir() || codebuddy_appdata.is_dir() || has_cli("codebuddy");
    targets.push(ClientTarget {
        id: "codebuddy",
        name: "CodeBuddy（腾讯）",
        icon_key: "codebuddy",
        category: ClientCategory::Ide,
        priority: 12,
        format: ConfigFormat::JsonMcpServers {
            root_key: "mcpServers",
            include_stdio_type: true,
        },
        installed: codebuddy_installed,
        config_paths: vec![codebuddy_dir.join("mcp.json")],
        skill_files: vec![codebuddy_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 12. WorkBuddy (Tencent AI Workstation — GUI connector/MCP import)
    let workbuddy_installed = env.home_dir.join(".workbuddy").is_dir()
        || env.home_dir.join(".workbuddy-ai").is_dir()
        || env.appdata_dir.join("WorkBuddy").is_dir()
        || env.appdata_dir.join("WorkBuddy AI").is_dir();
    targets.push(ClientTarget {
        id: "workbuddy",
        name: "WorkBuddy（腾讯）",
        icon_key: "workbuddy",
        category: ClientCategory::Desktop,
        priority: 13,
        format: ConfigFormat::Manual(WORKBUDDY_MCP_SETTINGS),
        installed: workbuddy_installed,
        config_paths: vec![],
        skill_files: vec![],
    });

    // 13. Qwen Code CLI (Alibaba)
    let qwen_dir = env.home_dir.join(".qwen");
    let qwen_installed = qwen_dir.is_dir() || has_cli("qwen");
    targets.push(ClientTarget {
        id: "qwen_code",
        name: "Qwen Code CLI",
        icon_key: "qwen",
        category: ClientCategory::Cli,
        priority: 14,
        format: std_json.clone(),
        installed: qwen_installed,
        config_paths: vec![qwen_dir.join("settings.json")],
        skill_files: vec![qwen_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 14. Kimi Code CLI (Moonshot AI) — supports ~/.kimi-code (modern) and ~/.kimi (legacy)
    let kimi_code_dir = env.home_dir.join(".kimi-code");
    let kimi_legacy_dir = env.home_dir.join(".kimi");
    let kimi_active_dir = if kimi_code_dir.is_dir() || !kimi_legacy_dir.is_dir() {
        kimi_code_dir.clone()
    } else {
        kimi_legacy_dir.clone()
    };
    let kimi_installed = kimi_code_dir.is_dir() || kimi_legacy_dir.is_dir() || has_cli("kimi");
    targets.push(ClientTarget {
        id: "kimi_cli",
        name: "Kimi Code CLI",
        icon_key: "kimi",
        category: ClientCategory::Cli,
        priority: 15,
        format: std_json.clone(),
        installed: kimi_installed,
        config_paths: vec![kimi_active_dir.join("mcp.json")],
        skill_files: vec![kimi_active_dir
            .join("skills")
            .join("easytodo")
            .join("SKILL.md")],
    });

    // 15. iFlow CLI (心流)
    let iflow_dir = env.home_dir.join(".iflow");
    let iflow_installed = iflow_dir.is_dir() || has_cli("iflow");
    targets.push(ClientTarget {
        id: "iflow",
        name: "iFlow CLI（心流）",
        icon_key: "iflow",
        category: ClientCategory::Cli,
        priority: 16,
        format: std_json.clone(),
        installed: iflow_installed,
        config_paths: vec![iflow_dir.join("settings.json")],
        skill_files: vec![iflow_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 16. Baidu Comate (文心快码)
    let comate_dir = env.home_dir.join(".comate");
    let comate_appdata = env.appdata_dir.join("Comate");
    let comate_installed = comate_dir.is_dir() || comate_appdata.is_dir() || has_cli("comate");
    targets.push(ClientTarget {
        id: "comate",
        name: "文心快码 Comate",
        icon_key: "comate",
        category: ClientCategory::Ide,
        priority: 17,
        format: std_json.clone(),
        installed: comate_installed,
        config_paths: vec![comate_dir.join("mcp.json")],
        skill_files: vec![],
    });

    // 17. Cherry Studio (GUI JSON import)
    let cherry_installed =
        env.appdata_dir.join("CherryStudio").is_dir() || env.home_dir.join(".cherrystudio").is_dir();
    targets.push(ClientTarget {
        id: "cherry_studio",
        name: "Cherry Studio",
        icon_key: "cherrystudio",
        category: ClientCategory::Desktop,
        priority: 18,
        format: ConfigFormat::Manual(CHERRY_MCP_SETTINGS),
        installed: cherry_installed,
        config_paths: vec![],
        skill_files: vec![],
    });

    // 18. Lingma (通义灵码, GUI JSON import)
    let lingma_installed = env.home_dir.join(".lingma").is_dir();
    targets.push(ClientTarget {
        id: "lingma",
        name: "通义灵码 Lingma",
        icon_key: "lingma",
        category: ClientCategory::Ide,
        priority: 19,
        format: ConfigFormat::Manual(LINGMA_MCP_SETTINGS),
        installed: lingma_installed,
        config_paths: vec![],
        skill_files: vec![],
    });

    // =====================================================
    // Popular Global AI IDEs, Extensions & Terminal Agents (国外热门)
    // =====================================================

    // 19. Cursor
    let cursor_dir = env.home_dir.join(".cursor");
    let cursor_prog = env.local_appdata_dir.join("Programs").join("cursor");
    let cursor_installed = cursor_dir.is_dir() || cursor_prog.is_dir() || has_cli("cursor");
    targets.push(ClientTarget {
        id: "cursor",
        name: "Cursor",
        icon_key: "cursor",
        category: ClientCategory::Ide,
        priority: 20,
        format: std_json.clone(),
        installed: cursor_installed,
        config_paths: vec![cursor_dir.join("mcp.json")],
        skill_files: vec![cursor_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 20. Windsurf
    let windsurf_dir = env.home_dir.join(".codeium").join("windsurf");
    let windsurf_prog = env.local_appdata_dir.join("Programs").join("Windsurf");
    let windsurf_installed = windsurf_dir.is_dir() || windsurf_prog.is_dir();
    targets.push(ClientTarget {
        id: "windsurf",
        name: "Windsurf",
        icon_key: "windsurf",
        category: ClientCategory::Ide,
        priority: 21,
        format: std_json.clone(),
        installed: windsurf_installed,
        config_paths: vec![windsurf_dir.join("mcp_config.json")],
        skill_files: vec![windsurf_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 21. Kiro (AWS AI IDE)
    let kiro_dir = env.home_dir.join(".kiro");
    let kiro_prog = env.local_appdata_dir.join("Programs").join("Kiro");
    let kiro_installed = kiro_dir.is_dir() || kiro_prog.is_dir() || has_cli("kiro");
    targets.push(ClientTarget {
        id: "kiro",
        name: "Kiro (AWS)",
        icon_key: "kiro",
        category: ClientCategory::Ide,
        priority: 22,
        format: std_json.clone(),
        installed: kiro_installed,
        config_paths: vec![kiro_dir.join("settings").join("mcp.json")],
        skill_files: vec![],
    });

    // 22. GitHub Copilot CLI
    let copilot_dir = env.home_dir.join(".copilot");
    let copilot_installed = copilot_dir.is_dir() || has_cli("copilot");
    targets.push(ClientTarget {
        id: "copilot_cli",
        name: "GitHub Copilot CLI",
        icon_key: "copilot",
        category: ClientCategory::Cli,
        priority: 23,
        format: ConfigFormat::JsonCopilotCli,
        installed: copilot_installed,
        config_paths: vec![copilot_dir.join("mcp-config.json")],
        skill_files: vec![],
    });

    // 23. Cline (VS Code extension)
    let vscode_user = env.appdata_dir.join("Code").join("User");
    let cline_storage = vscode_user
        .join("globalStorage")
        .join("saoudrizwan.claude-dev");
    let cline_installed = cline_storage.is_dir();
    targets.push(ClientTarget {
        id: "cline",
        name: "Cline (VS Code)",
        icon_key: "cline",
        category: ClientCategory::Ide,
        priority: 24,
        format: std_json.clone(),
        installed: cline_installed,
        config_paths: vec![cline_storage.join("settings").join("cline_mcp_settings.json")],
        skill_files: vec![],
    });

    // 24. Roo Code (VS Code extension)
    let roo_storage = vscode_user
        .join("globalStorage")
        .join("rooveterinaryinc.roo-cline");
    let roo_legacy_cfg = roo_storage.join("settings").join("cline_mcp_settings.json");
    let roo_cfg = if roo_legacy_cfg.exists() {
        roo_legacy_cfg
    } else {
        roo_storage.join("settings").join("mcp_settings.json")
    };
    let roo_installed = roo_storage.is_dir();
    targets.push(ClientTarget {
        id: "roo_code",
        name: "Roo Code (VS Code)",
        icon_key: "roocode",
        category: ClientCategory::Ide,
        priority: 25,
        format: std_json.clone(),
        installed: roo_installed,
        config_paths: vec![roo_cfg],
        skill_files: vec![],
    });

    // 25. Kilo Code (supports v7+ ~/.config/kilo/kilo.json and legacy VS Code globalStorage)
    let kilo_modern_dir = env.home_dir.join(".config").join("kilo");
    let kilo_legacy_storage = vscode_user
        .join("globalStorage")
        .join("kilocode.kilo-code");
    let kilo_installed =
        kilo_modern_dir.is_dir() || kilo_legacy_storage.is_dir() || has_cli("kilo");
    let kilo_use_modern =
        kilo_modern_dir.is_dir() || has_cli("kilo") || !kilo_legacy_storage.is_dir();
    let (kilo_format, kilo_cfg_paths, kilo_skills) = if kilo_use_modern {
        (
            ConfigFormat::JsonOpenCodeMcp,
            vec![kilo_modern_dir.join("kilo.json")],
            vec![kilo_modern_dir.join("skills").join("easytodo").join("SKILL.md")],
        )
    } else {
        (
            std_json.clone(),
            vec![kilo_legacy_storage.join("settings").join("mcp_settings.json")],
            vec![],
        )
    };
    targets.push(ClientTarget {
        id: "kilo_code",
        name: "Kilo Code",
        icon_key: "kilocode",
        category: ClientCategory::Ide,
        priority: 26,
        format: kilo_format,
        installed: kilo_installed,
        config_paths: kilo_cfg_paths,
        skill_files: kilo_skills,
    });

    // 26. Zed Editor
    let zed_dir = env.appdata_dir.join("Zed");
    let zed_installed = zed_dir.is_dir() || has_cli("zed");
    targets.push(ClientTarget {
        id: "zed",
        name: "Zed",
        icon_key: "zed",
        category: ClientCategory::Ide,
        priority: 27,
        format: ConfigFormat::JsonMcpServers {
            root_key: "context_servers",
            include_stdio_type: false,
        },
        installed: zed_installed,
        config_paths: vec![zed_dir.join("settings.json")],
        skill_files: vec![],
    });

    // 27. Factory Droid CLI
    let factory_dir = env.home_dir.join(".factory");
    let factory_installed = factory_dir.is_dir() || has_cli("droid");
    targets.push(ClientTarget {
        id: "droid",
        name: "Factory Droid CLI",
        icon_key: "droid",
        category: ClientCategory::Cli,
        priority: 28,
        format: std_json,
        installed: factory_installed,
        config_paths: vec![factory_dir.join("mcp.json")],
        skill_files: vec![factory_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 28. Amp (Sourcegraph)
    let amp_dir = env.home_dir.join(".config").join("amp");
    let amp_installed = amp_dir.is_dir() || has_cli("amp");
    targets.push(ClientTarget {
        id: "amp",
        name: "Amp (Sourcegraph)",
        icon_key: "amp",
        category: ClientCategory::Cli,
        priority: 29,
        format: ConfigFormat::JsonMcpServers {
            root_key: "amp.mcpServers",
            include_stdio_type: false,
        },
        installed: amp_installed,
        config_paths: vec![amp_dir.join("settings.json")],
        skill_files: vec![],
    });

    // 29. VS Code (Native Copilot MCP)
    let vscode_installed = vscode_user.is_dir() || has_cli("code");
    targets.push(ClientTarget {
        id: "vscode",
        name: "VS Code",
        icon_key: "vscode",
        category: ClientCategory::Ide,
        priority: 30,
        format: ConfigFormat::JsonMcpServers {
            root_key: "servers",
            include_stdio_type: true,
        },
        installed: vscode_installed,
        config_paths: vec![vscode_user.join("mcp.json")],
        skill_files: vec![],
    });

    targets
}

fn evaluate_target(target: ClientTarget, expected_mcp: &Path) -> DetectedClient {
    if let ConfigFormat::Manual(hint) = target.format {
        if target.installed {
            return DetectedClient {
                id: target.id.into(),
                name: target.name.into(),
                icon_key: target.icon_key.into(),
                category: target.category,
                version: None,
                installed: true,
                connected: false,
                status: IntegrationStatus::Manual,
                status_detail: Some(hint.into()),
                config_path: None,
                config_paths: vec![],
                skill_path: None,
                skill_paths: vec![],
                tooltip: hint.into(),
            };
        }
    }

    let config_paths_str: Vec<String> = target
        .config_paths
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    let skill_paths_str: Vec<String> = target
        .skill_files
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    let first_cfg = config_paths_str.first().cloned();
    let first_skill = skill_paths_str.first().cloned();

    let tooltip = match (&first_cfg, &first_skill) {
        (Some(c), Some(s)) => format!("配置: {c}\nSkill: {s}"),
        (Some(c), None) => format!("配置: {c}"),
        _ => "未检测到安装目录".into(),
    };

    if !target.installed {
        return DetectedClient {
            id: target.id.into(),
            name: target.name.into(),
            icon_key: target.icon_key.into(),
            category: target.category,
            version: None,
            installed: false,
            connected: false,
            status: IntegrationStatus::NotInstalled,
            status_detail: None,
            config_path: first_cfg,
            config_paths: config_paths_str,
            skill_path: first_skill,
            skill_paths: skill_paths_str,
            tooltip: "未检测到本地安装目录".into(),
        };
    }

    let expected_norm = normalize_path_str(expected_mcp);
    let mut mcp_registered_all = !target.config_paths.is_empty();
    let mut mcp_any_registered = false;
    let mut mcp_outdated = false;
    let mut parse_err: Option<String> = None;

    for cfg in &target.config_paths {
        match inspect_registered_command(cfg, &target.format) {
            Ok(Some(cmd)) => {
                mcp_any_registered = true;
                if normalize_path_str(Path::new(&cmd)) != expected_norm {
                    mcp_outdated = true;
                }
            }
            Ok(None) => {
                mcp_registered_all = false;
            }
            Err(e) => {
                mcp_registered_all = false;
                parse_err = Some(e.to_string());
            }
        }
    }

    let mut skill_missing = false;
    let mut skill_outdated = false;
    for sf in &target.skill_files {
        match fs::read_to_string(sf) {
            Ok(content) => {
                if content.trim() != EMBEDDED_SKILL_MD.trim() {
                    skill_outdated = true;
                }
            }
            Err(_) => {
                skill_missing = true;
            }
        }
    }

    let (connected, status, status_detail) = if let Some(err) = parse_err {
        (false, IntegrationStatus::Error, Some(err))
    } else if mcp_registered_all && !mcp_outdated && !skill_missing && !skill_outdated {
        (true, IntegrationStatus::Connected, None)
    } else if mcp_any_registered {
        let detail = if mcp_outdated {
            "MCP 路径待更新"
        } else if skill_missing {
            "Skill 待安装"
        } else if skill_outdated {
            "Skill 待更新"
        } else {
            "部分配置待同步"
        };
        (false, IntegrationStatus::UpdateNeeded, Some(detail.into()))
    } else {
        (false, IntegrationStatus::Pending, None)
    };

    DetectedClient {
        id: target.id.into(),
        name: target.name.into(),
        icon_key: target.icon_key.into(),
        category: target.category,
        version: None,
        installed: true,
        connected,
        status,
        status_detail,
        config_path: first_cfg,
        config_paths: config_paths_str,
        skill_path: first_skill,
        skill_paths: skill_paths_str,
        tooltip,
    }
}

fn inspect_registered_command(path: &Path, format: &ConfigFormat) -> Result<Option<String>> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path)?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    match format {
        ConfigFormat::Manual(_) => Ok(None),
        ConfigFormat::JsonMcpServers { root_key, .. } => {
            let val: Value = serde_json::from_str(trimmed)?;
            Ok(val
                .get(*root_key)
                .and_then(|m| m.get("easytodo"))
                .and_then(|e| e.get("command"))
                .and_then(|c| c.as_str())
                .map(|s| s.to_string()))
        }
        ConfigFormat::JsonCopilotCli => {
            let val: Value = serde_json::from_str(trimmed)?;
            Ok(val
                .get("mcpServers")
                .and_then(|m| m.get("easytodo"))
                .and_then(|e| e.get("command"))
                .and_then(|c| c.as_str())
                .map(|s| s.to_string()))
        }
        ConfigFormat::JsonOpenCodeMcp => {
            let val: Value = serde_json::from_str(trimmed)?;
            Ok(val
                .get("mcp")
                .and_then(|m| m.get("easytodo"))
                .and_then(|e| e.get("command"))
                .and_then(|c| {
                    c.as_array()
                        .and_then(|arr| arr.first())
                        .and_then(|first| first.as_str())
                        .or_else(|| c.as_str())
                })
                .map(|s| s.to_string()))
        }
        ConfigFormat::TomlMcpServers => {
            let doc: DocumentMut = trimmed.parse()?;
            Ok(doc
                .get("mcp_servers")
                .and_then(|m| m.get("easytodo"))
                .and_then(|e| e.get("command"))
                .and_then(|c| c.as_str())
                .map(|s| s.to_string()))
        }
    }
}

fn read_json_object_or_empty(path: &Path) -> Result<Value> {
    if path.exists() {
        let raw = fs::read_to_string(path)?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            Ok(Value::Object(Map::new()))
        } else {
            Ok(serde_json::from_str::<Value>(trimmed)?)
        }
    } else {
        Ok(Value::Object(Map::new()))
    }
}

fn merge_json_mcp(
    path: &Path,
    root_key: &str,
    include_stdio_type: bool,
    mcp_exe: &Path,
) -> Result<()> {
    let mut root = read_json_object_or_empty(path)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration("目标配置文件顶层不是 JSON 对象".into()))?;

    let servers_val = obj
        .entry(root_key.to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let servers = servers_val
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration(format!("配置项 {root_key} 不是 JSON 对象")))?;

    let mut entry = Map::new();
    if include_stdio_type {
        entry.insert("type".into(), Value::String("stdio".into()));
    }
    entry.insert(
        "command".into(),
        Value::String(mcp_exe.to_string_lossy().to_string()),
    );
    entry.insert("args".into(), Value::Array(vec![]));
    servers.insert("easytodo".into(), Value::Object(entry));

    let formatted = serde_json::to_string_pretty(&root)?;
    atomic_write(path, formatted.as_bytes())
}

fn merge_copilot_cli_mcp(path: &Path, mcp_exe: &Path) -> Result<()> {
    let mut root = read_json_object_or_empty(path)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration("目标配置文件顶层不是 JSON 对象".into()))?;

    let servers = obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration("配置项 mcpServers 不是 JSON 对象".into()))?;

    let mut entry = Map::new();
    entry.insert("type".into(), Value::String("local".into()));
    entry.insert(
        "command".into(),
        Value::String(mcp_exe.to_string_lossy().to_string()),
    );
    entry.insert("args".into(), Value::Array(vec![]));
    entry.insert("tools".into(), json!(["*"]));
    servers.insert("easytodo".into(), Value::Object(entry));

    let formatted = serde_json::to_string_pretty(&root)?;
    atomic_write(path, formatted.as_bytes())
}

fn merge_opencode_mcp(path: &Path, mcp_exe: &Path) -> Result<()> {
    let mut root = read_json_object_or_empty(path)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration("目标配置文件顶层不是 JSON 对象".into()))?;

    let mcp_tbl = obj
        .entry("mcp".to_string())
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration("配置项 mcp 不是 JSON 对象".into()))?;

    let mut entry = Map::new();
    entry.insert("type".into(), Value::String("local".into()));
    entry.insert(
        "command".into(),
        Value::Array(vec![Value::String(mcp_exe.to_string_lossy().to_string())]),
    );
    entry.insert("enabled".into(), Value::Bool(true));
    mcp_tbl.insert("easytodo".into(), Value::Object(entry));

    let formatted = serde_json::to_string_pretty(&root)?;
    atomic_write(path, formatted.as_bytes())
}

fn remove_json_mcp(path: &Path, root_key: &str) -> Result<()> {
    let raw = fs::read_to_string(path)?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let mut root: Value = serde_json::from_str(trimmed)?;
    if let Some(servers) = root
        .as_object_mut()
        .and_then(|o| o.get_mut(root_key))
        .and_then(|v| v.as_object_mut())
    {
        if servers.remove("easytodo").is_some() {
            let formatted = serde_json::to_string_pretty(&root)?;
            atomic_write(path, formatted.as_bytes())?;
        }
    }
    Ok(())
}

fn merge_toml_mcp(path: &Path, mcp_exe: &Path) -> Result<()> {
    let mut doc: DocumentMut = if path.exists() {
        let raw = fs::read_to_string(path)?;
        if raw.trim().is_empty() {
            DocumentMut::new()
        } else {
            raw.parse()?
        }
    } else {
        DocumentMut::new()
    };

    if doc.get("mcp_servers").is_none() {
        let mut tbl = Table::new();
        tbl.set_implicit(true);
        doc["mcp_servers"] = Item::Table(tbl);
    }

    let mut entry = Table::new();
    entry["command"] = Item::Value(TomlValue::from(mcp_exe.to_string_lossy().to_string()));
    entry["args"] = Item::Value(TomlValue::Array(Array::new()));

    if let Some(mcp_tbl) = doc["mcp_servers"].as_table_mut() {
        mcp_tbl.insert("easytodo", Item::Table(entry));
    }

    atomic_write(path, doc.to_string().as_bytes())
}

fn remove_toml_mcp(path: &Path) -> Result<()> {
    let raw = fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok(());
    }
    let mut doc: DocumentMut = raw.parse()?;
    let removed = doc
        .get_mut("mcp_servers")
        .and_then(|m| m.as_table_mut())
        .and_then(|t| t.remove("easytodo"))
        .is_some();
    if removed {
        atomic_write(path, doc.to_string().as_bytes())?;
    }
    Ok(())
}

fn backup_file_if_exists(backup_root: &Path, client_id: &str, src: &Path) -> Result<Option<PathBuf>> {
    if !src.exists() {
        return Ok(None);
    }
    fs::create_dir_all(backup_root)?;
    let stamp = Local::now().format("%Y%m%d-%H%M%S");
    let orig_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
    let dst = backup_root.join(format!("{client_id}-{orig_name}-{stamp}.bak"));
    fs::copy(src, &dst)?;
    Ok(Some(dst))
}

fn normalize_path_str(p: &Path) -> String {
    p.to_string_lossy()
        .replace('/', "\\")
        .trim()
        .to_lowercase()
}

fn command_exists(name: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    let exts = ["exe", "cmd", "bat", "ps1"];
    for dir in std::env::split_paths(&path_var) {
        if dir.join(name).is_file() {
            return true;
        }
        for ext in exts {
            if dir.join(format!("{name}.{ext}")).is_file() {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn t3_code_requires_environment_configuration() {
        let dir = tempdir().unwrap();
        let env = ClientEnv {
            home_dir: dir.path().join("home"),
            appdata_dir: dir.path().join("appdata"),
            local_appdata_dir: dir.path().join("local"),
            backups_dir: dir.path().join("backups"),
            check_path_cli: false,
        };
        let mcp = env.local_appdata_dir.join("EasyTodo/easytodo-mcp.exe");
        let private_config = env
            .home_dir
            .join(".t3/userdata/providers/antigravity/profile/config");
        let legacy_file = private_config.join("mcp_config.json");
        fs::create_dir_all(&private_config).unwrap();
        let legacy_content = json!({"mcpServers": {"easytodo": {"command": mcp}}});
        fs::write(&legacy_file, legacy_content.to_string()).unwrap();
        let legacy_skill = private_config.join("skills/easytodo/SKILL.md");
        fs::create_dir_all(legacy_skill.parent().unwrap()).unwrap();
        fs::write(&legacy_skill, EMBEDDED_SKILL_MD).unwrap();

        let client = scan_clients_with_env(&env, &mcp)
            .into_iter()
            .find(|client| client.id == "t3code")
            .unwrap();
        assert!(client.installed);
        assert!(!client.connected);
        assert_eq!(client.status, IntegrationStatus::Manual);
        assert!(client.config_path.is_none());
        assert!(register_client_with_env(&env, "t3code", &mcp).is_err());
        assert!(unregister_client_with_env(&env, "t3code").is_err());
        assert_eq!(
            fs::read_to_string(legacy_file).unwrap(),
            legacy_content.to_string()
        );
        assert_eq!(
            fs::read_to_string(legacy_skill).unwrap(),
            EMBEDDED_SKILL_MD
        );
        assert!(!env.backups_dir.exists());
    }

    #[test]
    fn lossless_json_toml_merge_backup_and_unregister() {
        let dir = tempdir().unwrap();
        let home = dir.path().join("home");
        let appdata = dir.path().join("appdata");
        let local = dir.path().join("local");
        let backups = dir.path().join("backups");
        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::create_dir_all(home.join(".gemini").join("config")).unwrap();
        fs::create_dir_all(appdata.join("Code").join("User")).unwrap();

        fs::write(
            home.join(".claude.json"),
            r#"{"theme":"dark","mcpServers":{"other":{"command":"foo.exe","args":[]}}}"#,
        )
        .unwrap();
        fs::write(
            home.join(".codex").join("config.toml"),
            "# keep my comment\nmodel = \"o3\"\n\n[mcp_servers.node_repl]\ncommand = \"node\"\n",
        )
        .unwrap();
        fs::write(
            home.join(".gemini").join("config").join("mcp_config.json"),
            "",
        )
        .unwrap();

        let env = ClientEnv {
            home_dir: home.clone(),
            appdata_dir: appdata.clone(),
            local_appdata_dir: local.clone(),
            backups_dir: backups.clone(),
            check_path_cli: false,
        };
        let mcp = local.join("EasyTodo").join("easytodo-mcp.exe");

        for id in ["claude", "codex", "antigravity", "vscode"] {
            let res = register_client_with_env(&env, id, &mcp).unwrap();
            assert!(res.ok);
        }

        assert!(fs::read_dir(&backups).unwrap().count() >= 3);

        let claude_val: Value =
            serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
        assert_eq!(claude_val["theme"], "dark");
        assert_eq!(claude_val["mcpServers"]["other"]["command"], "foo.exe");
        assert_eq!(
            claude_val["mcpServers"]["easytodo"]["command"],
            mcp.to_string_lossy().as_ref()
        );

        let codex_txt = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
        assert!(codex_txt.contains("# keep my comment"));
        assert!(codex_txt.contains("[mcp_servers.node_repl]"));
        assert!(codex_txt.contains("[mcp_servers.easytodo]"));

        let scanned = scan_clients_with_env(&env, &mcp);
        for id in ["claude", "codex", "antigravity", "vscode"] {
            let c = scanned.iter().find(|x| x.id == id).unwrap();
            assert_eq!(
                c.status,
                IntegrationStatus::Connected,
                "client {id} should be connected"
            );
        }

        unregister_client_with_env(&env, "claude").unwrap();
        unregister_client_with_env(&env, "codex").unwrap();
        let claude_after: Value =
            serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
        assert!(claude_after["mcpServers"].get("easytodo").is_none());
        assert_eq!(claude_after["mcpServers"]["other"]["command"], "foo.exe");
        assert!(!home
            .join(".claude")
            .join("skills")
            .join("easytodo")
            .join("SKILL.md")
            .exists());

        let codex_after = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
        assert!(codex_after.contains("# keep my comment"));
        assert!(codex_after.contains("[mcp_servers.node_repl]"));
        assert!(!codex_after.contains("easytodo"));
    }

    #[test]
    fn domestic_and_global_harnesses_special_formats_roundtrip() {
        let dir = tempdir().unwrap();
        let home = dir.path().join("home");
        let appdata = dir.path().join("appdata");
        let local = dir.path().join("local");
        let backups = dir.path().join("backups");

        // Domestic: Trae + Trae CN dual install, Qoder, CodeBuddy, Qwen, Kimi, iFlow, Comate, Cherry, Lingma
        fs::create_dir_all(appdata.join("Trae").join("User")).unwrap();
        fs::create_dir_all(appdata.join("Trae CN").join("User")).unwrap();
        fs::create_dir_all(home.join(".qoder")).unwrap();
        fs::create_dir_all(home.join(".codebuddy")).unwrap();
        fs::create_dir_all(home.join(".qwen")).unwrap();
        fs::create_dir_all(home.join(".kimi-code")).unwrap();
        fs::create_dir_all(home.join(".iflow")).unwrap();
        fs::create_dir_all(home.join(".comate")).unwrap();
        fs::create_dir_all(appdata.join("CherryStudio")).unwrap();
        fs::create_dir_all(home.join(".lingma")).unwrap();

        // Global special formats: OpenCode, Copilot CLI, Zed, Amp, Cline, Roo Code, Kiro, Gemini CLI, Droid
        fs::create_dir_all(home.join(".config").join("opencode")).unwrap();
        fs::create_dir_all(home.join(".copilot")).unwrap();
        fs::create_dir_all(appdata.join("Zed")).unwrap();
        fs::create_dir_all(home.join(".config").join("amp")).unwrap();
        fs::create_dir_all(
            appdata
                .join("Code")
                .join("User")
                .join("globalStorage")
                .join("saoudrizwan.claude-dev"),
        )
        .unwrap();
        fs::create_dir_all(
            appdata
                .join("Code")
                .join("User")
                .join("globalStorage")
                .join("rooveterinaryinc.roo-cline"),
        )
        .unwrap();
        fs::create_dir_all(home.join(".kiro")).unwrap();
        fs::create_dir_all(home.join(".gemini")).unwrap();
        fs::write(home.join(".gemini").join("settings.json"), r#"{"theme":"dark"}"#).unwrap();
        fs::create_dir_all(home.join(".factory")).unwrap();

        let env = ClientEnv {
            home_dir: home.clone(),
            appdata_dir: appdata.clone(),
            local_appdata_dir: local.clone(),
            backups_dir: backups.clone(),
            check_path_cli: false,
        };
        let mcp = local.join("EasyTodo").join("easytodo-mcp.exe");

        let auto_ids = [
            "trae",
            "qoder",
            "codebuddy",
            "qwen_code",
            "kimi_cli",
            "iflow",
            "comate",
            "opencode",
            "copilot_cli",
            "zed",
            "amp",
            "cline",
            "roo_code",
            "kiro",
            "gemini_cli",
            "droid",
        ];

        for id in auto_ids {
            let res = register_client_with_env(&env, id, &mcp).unwrap();
            assert!(res.ok, "failed registering {id}");
        }

        // Verify Trae synced BOTH Trae and Trae CN
        assert!(appdata.join("Trae").join("User").join("mcp.json").exists());
        assert!(appdata.join("Trae CN").join("User").join("mcp.json").exists());

        // Verify OpenCode array command format
        let oc: Value = serde_json::from_str(
            &fs::read_to_string(home.join(".config/opencode/opencode.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(oc["mcp"]["easytodo"]["type"], "local");
        assert_eq!(oc["mcp"]["easytodo"]["enabled"], true);
        assert_eq!(
            oc["mcp"]["easytodo"]["command"][0],
            mcp.to_string_lossy().as_ref()
        );

        // Verify Copilot CLI tools:["*"] format
        let cp: Value = serde_json::from_str(
            &fs::read_to_string(home.join(".copilot/mcp-config.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(cp["mcpServers"]["easytodo"]["type"], "local");
        assert_eq!(cp["mcpServers"]["easytodo"]["tools"][0], "*");

        // Verify Zed context_servers and Amp amp.mcpServers
        let zed: Value =
            serde_json::from_str(&fs::read_to_string(appdata.join("Zed/settings.json")).unwrap())
                .unwrap();
        assert_eq!(
            zed["context_servers"]["easytodo"]["command"],
            mcp.to_string_lossy().as_ref()
        );
        let amp: Value = serde_json::from_str(
            &fs::read_to_string(home.join(".config/amp/settings.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            amp["amp.mcpServers"]["easytodo"]["command"],
            mcp.to_string_lossy().as_ref()
        );

        // Scan reports all 16 auto clients as Connected, and Cherry/Lingma as Manual
        let scanned = scan_clients_with_env(&env, &mcp);
        for id in auto_ids {
            let c = scanned.iter().find(|x| x.id == id).unwrap();
            assert_eq!(
                c.status,
                IntegrationStatus::Connected,
                "expected {id} Connected"
            );
        }
        for manual_id in ["cherry_studio", "lingma"] {
            let c = scanned.iter().find(|x| x.id == manual_id).unwrap();
            assert!(c.installed);
            assert_eq!(c.status, IntegrationStatus::Manual);
        }

        // Unregister OpenCode & Zed and confirm clean removal
        unregister_client_with_env(&env, "opencode").unwrap();
        unregister_client_with_env(&env, "zed").unwrap();
        let oc_after: Value = serde_json::from_str(
            &fs::read_to_string(home.join(".config/opencode/opencode.json")).unwrap(),
        )
        .unwrap();
        assert!(oc_after["mcp"].get("easytodo").is_none());
    }

    #[test]
    fn pi_agent_kilo_code_workbuddy_and_trae_cn_skills_roundtrip() {
        let dir = tempdir().unwrap();
        let home = dir.path().join("home");
        let appdata = dir.path().join("appdata");
        let local = dir.path().join("local");
        let backups = dir.path().join("backups");

        // Pi Agent, modern Kilo Code, WorkBuddy, and Trae CN
        fs::create_dir_all(home.join(".pi").join("agent")).unwrap();
        fs::create_dir_all(home.join(".config").join("kilo")).unwrap();
        fs::create_dir_all(home.join(".workbuddy")).unwrap();
        fs::create_dir_all(appdata.join("Trae CN").join("User")).unwrap();
        fs::create_dir_all(home.join(".trae-cn")).unwrap();

        let env = ClientEnv {
            home_dir: home.clone(),
            appdata_dir: appdata.clone(),
            local_appdata_dir: local.clone(),
            backups_dir: backups.clone(),
            check_path_cli: false,
        };
        let mcp = local.join("EasyTodo").join("easytodo-mcp.exe");

        // Register Pi, modern Kilo Code, and Trae CN
        for id in ["pi", "kilo_code", "trae"] {
            let res = register_client_with_env(&env, id, &mcp).unwrap();
            assert!(res.ok, "failed registering {id}");
        }

        // Pi Agent mcp.json + skill
        let pi_json: Value = serde_json::from_str(
            &fs::read_to_string(home.join(".pi/agent/mcp.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            pi_json["mcpServers"]["easytodo"]["command"],
            mcp.to_string_lossy().as_ref()
        );
        assert!(home.join(".pi/agent/skills/easytodo/SKILL.md").exists());
        assert_eq!(
            client_config_dir_with_env(&env, "pi").unwrap(),
            home.join(".pi").join("agent")
        );

        // Modern Kilo Code kilo.json (OpenCode schema) + skill
        let kilo_json: Value = serde_json::from_str(
            &fs::read_to_string(home.join(".config/kilo/kilo.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(kilo_json["mcp"]["easytodo"]["type"], "local");
        assert_eq!(kilo_json["mcp"]["easytodo"]["enabled"], true);
        assert_eq!(
            kilo_json["mcp"]["easytodo"]["command"][0],
            mcp.to_string_lossy().as_ref()
        );
        assert!(home.join(".config/kilo/skills/easytodo/SKILL.md").exists());

        // Trae CN synced skill to ~/.trae-cn/skills/easytodo/SKILL.md
        assert!(home.join(".trae-cn/skills/easytodo/SKILL.md").exists());

        // Scan verifies Connected states & WorkBuddy Manual state
        let scanned = scan_clients_with_env(&env, &mcp);
        for id in ["pi", "kilo_code", "trae"] {
            let c = scanned.iter().find(|x| x.id == id).unwrap();
            assert_eq!(c.status, IntegrationStatus::Connected, "{id} should be connected");
        }
        let wb = scanned.iter().find(|x| x.id == "workbuddy").unwrap();
        assert!(wb.installed);
        assert_eq!(wb.status, IntegrationStatus::Manual);
        assert_eq!(wb.category, ClientCategory::Desktop);

        // Unregister Pi cleanly removes entry & skill
        unregister_client_with_env(&env, "pi").unwrap();
        let pi_after: Value = serde_json::from_str(
            &fs::read_to_string(home.join(".pi/agent/mcp.json")).unwrap(),
        )
        .unwrap();
        assert!(pi_after["mcpServers"].get("easytodo").is_none());
        assert!(!home.join(".pi/agent/skills/easytodo/SKILL.md").exists());

        // Legacy Kilo Code fallback (when ~/.config/kilo does not exist)
        let dir2 = tempdir().unwrap();
        let home2 = dir2.path().join("home");
        let appdata2 = dir2.path().join("appdata");
        let legacy_kilo = appdata2
            .join("Code/User/globalStorage/kilocode.kilo-code");
        fs::create_dir_all(&legacy_kilo).unwrap();
        let env2 = ClientEnv {
            home_dir: home2,
            appdata_dir: appdata2,
            local_appdata_dir: dir2.path().join("local"),
            backups_dir: dir2.path().join("backups"),
            check_path_cli: false,
        };
        register_client_with_env(&env2, "kilo_code", &mcp).unwrap();
        let legacy_json: Value = serde_json::from_str(
            &fs::read_to_string(legacy_kilo.join("settings/mcp_settings.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            legacy_json["mcpServers"]["easytodo"]["command"],
            mcp.to_string_lossy().as_ref()
        );
    }
}

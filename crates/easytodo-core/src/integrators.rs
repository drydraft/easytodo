use crate::error::{CoreError, Result};
use crate::model::{
    ClientCategory, ClientOperationResult, ClientProduct, DetectedClient, IntegrationStatus,
};
use crate::paths::{atomic_write, backups_dir, resolve_mcp_exe_path};
use crate::EMBEDDED_SKILL_MD;
use chrono::Local;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{Array, DocumentMut, Item, Table, Value as TomlValue};

const T3_MCP_SETTINGS: &str = "多智能体桌面编排 · 按环境接入";
const WORKBUDDY_MCP_SETTINGS: &str = "从插件打开 MCP 服务器配置";
const CHERRY_MCP_SETTINGS: &str = "导入 JSON 后为智能体启用 MCP";
const LINGMA_MCP_SETTINGS: &str = "在个人设置中添加 MCP 服务";
const COMATE_MCP_SETTINGS: &str = "在 Zulu 中为当前工程配置 MCP";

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

fn product(name: &str, category: ClientCategory, detected: bool) -> ClientProduct {
    ClientProduct {
        name: name.into(),
        category,
        detected,
    }
}

// A target owns the configuration and switch. Its products determine where it appears.
#[derive(Debug, Clone)]
enum Products {
    Single(ClientCategory),
    Shared(Vec<ClientProduct>),
}

#[derive(Debug, Clone)]
struct ClientTarget {
    id: &'static str,
    name: &'static str,
    icon_key: &'static str,
    products: Products,
    priority: u8,
    format: ConfigFormat,
    installed: bool,
    config_paths: Vec<PathBuf>,
    skill_files: Vec<PathBuf>,
}

impl ClientTarget {
    fn detected(&self) -> bool {
        self.installed
            || matches!(&self.products, Products::Shared(items) if items.iter().any(|p| p.detected))
    }

    fn manual_hint(&self) -> Option<&'static str> {
        if let ConfigFormat::Manual(hint) = self.format {
            return Some(hint);
        }
        // The strict JSON writer would lose comments or create a second config beside JSONC.
        if self
            .config_paths
            .iter()
            .any(|p| p.extension().is_some_and(|s| s == "jsonc"))
        {
            return Some("在现有 JSONC 文件中手动合并，保留注释");
        }
        None
    }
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
            let installed = t.detected();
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

    if !target.detected() {
        return Err(CoreError::Integration(format!(
            "未检测到 {}，请先安装或使用手动引导",
            target.name
        )));
    }
    if let Some(hint) = target.manual_hint() {
        return Err(CoreError::Integration(hint.into()));
    }

    let mut backup_paths = Vec::new();
    for cfg_path in &target.config_paths {
        if let Some(bak) = backup_file_if_exists(&env.backups_dir, target.id, cfg_path)? {
            backup_paths.push(bak.to_string_lossy().to_string());
        }
        if matches!(target.format, ConfigFormat::TomlMcpServers) {
            merge_toml_mcp(cfg_path, mcp_exe)?;
        } else {
            merge_json_mcp(cfg_path, &target.format, mcp_exe)?;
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
    let mut target = build_targets(env)
        .into_iter()
        .find(|t| t.id == client_id)
        .ok_or_else(|| CoreError::NotFound(format!("未知 AI 工具: {client_id}")))?;
    // Earlier versions wrote a user-level Comate entry. Only allow removing that entry.
    if client_id == "comate" && !target.config_paths.is_empty() {
        target.format = ConfigFormat::JsonMcpServers {
            root_key: "mcpServers",
            include_stdio_type: false,
        };
    }
    if let Some(hint) = target.manual_hint() {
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
        message: if client_id == "comate" {
            "已移除文心快码旧版用户级配置".into()
        } else {
            format!("已取消 {} 接入", target.name)
        },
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
    mcp_snippet(
        &ConfigFormat::JsonMcpServers {
            root_key: "mcpServers",
            include_stdio_type: false,
        },
        &resolve_mcp_exe_path(),
    )
}

fn mcp_snippet(format: &ConfigFormat, mcp_exe: &Path) -> String {
    if matches!(format, ConfigFormat::TomlMcpServers) {
        let mut doc = DocumentMut::new();
        insert_toml_mcp(&mut doc, mcp_exe);
        doc.to_string()
    } else {
        let (key, entry) = json_mcp_entry(format, mcp_exe);
        serde_json::to_string_pretty(&json!({(key): {"easytodo": entry}})).unwrap_or_default()
    }
}

fn prefer_existing_config(dir: &Path, basename: &str) -> PathBuf {
    let json = dir.join(format!("{basename}.json"));
    let jsonc = dir.join(format!("{basename}.jsonc"));
    if jsonc.is_file() && !json.exists() {
        jsonc
    } else {
        json
    }
}

fn has_vscode_extension(env: &ClientEnv, extension_id: &str) -> bool {
    let prefix = format!("{extension_id}-");
    [".vscode", ".vscode-insiders", ".cursor", ".windsurf"]
        .iter()
        .any(|editor| {
            fs::read_dir(env.home_dir.join(editor).join("extensions"))
                .into_iter()
                .flatten()
                .flatten()
                .any(|entry| {
                    entry.file_name().to_string_lossy().starts_with(&prefix)
                        && entry.path().join("package.json").is_file()
                })
        })
}

fn build_targets(env: &ClientEnv) -> Vec<ClientTarget> {
    use ClientCategory::{Cli, Desktop, Extension, Ide, Orchestrator};
    use Products::{Shared, Single};

    let mut targets = Vec::new();
    let std_json = ConfigFormat::JsonMcpServers {
        root_key: "mcpServers",
        include_stdio_type: false,
    };
    let has_cli = |cmd: &str| env.check_path_cli && command_exists(cmd);
    let programs = env.local_appdata_dir.join("Programs");

    // =====================================================
    // Core Agent Harnesses & Orchestrators
    // =====================================================

    // 1. T3 Code delegates environment-level MCP to its agents.
    let t3_installed = env.home_dir.join(".t3").is_dir()
        || env.appdata_dir.join("t3code-v2").is_dir()
        || has_cli("t3");
    targets.push(ClientTarget {
        id: "t3code",
        name: "T3 Code",
        icon_key: "t3code",
        products: Single(Orchestrator),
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
        icon_key: "claude-code",
        products: Single(Cli),
        priority: 2,
        format: std_json.clone(),
        installed: claude_installed,
        config_paths: vec![claude_json],
        skill_files: vec![claude_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 3. A Codex profile can also be created by a host such as T3 Code.
    let codex_dir = env.home_dir.join(".codex");
    let codex_cfg = codex_dir.join("config.toml");
    let codex_app = env.appdata_dir.join("Codex").is_dir()
        || programs.join("Codex/Codex.exe").is_file()
        || env.local_appdata_dir.join("Packages/OpenAI.Codex_2p2nqsd0c76g0").is_dir();
    targets.push(ClientTarget {
        id: "codex",
        name: "Codex",
        icon_key: "codex",
        products: Shared(vec![
            product("Codex 桌面版", Desktop, codex_app),
            product("Codex CLI", Cli, has_cli("codex")),
            product("Codex IDE 插件", Extension, has_vscode_extension(env, "openai.chatgpt")),
        ]),
        priority: 3,
        format: ConfigFormat::TomlMcpServers,
        installed: codex_dir.is_dir(),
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
        products: Single(Cli),
        priority: 4,
        format: std_json.clone(),
        installed: pi_installed,
        config_paths: vec![pi_agent_dir.join("mcp.json")],
        skill_files: vec![pi_agent_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 5. App, IDE and agy share the current global profile, separate from Gemini CLI.
    let gemini_dir = env.home_dir.join(".gemini");
    let agy_cfg_dir = gemini_dir.join("config");
    let agy_cfg = agy_cfg_dir.join("mcp_config.json");
    let agy_app = env.appdata_dir.join("Antigravity/app_storage.json").is_file()
        || programs.join("Antigravity/Antigravity.exe").is_file();
    let agy_ide = env.appdata_dir.join("Antigravity IDE").is_dir()
        || programs.join("Antigravity IDE/Antigravity IDE.exe").is_file()
        || env.home_dir.join(".antigravity-ide").is_dir()
        || has_cli("antigravity-ide");
    let agy_cli = has_cli("agy") || env.local_appdata_dir.join("agy/bin/agy.exe").is_file();
    targets.push(ClientTarget {
        id: "antigravity",
        name: "Antigravity",
        icon_key: "antigravity",
        products: Shared(vec![
            product("Antigravity 桌面版", Desktop, agy_app),
            product("Antigravity CLI", Cli, agy_cli),
            product("Antigravity IDE", Ide, agy_ide),
        ]),
        priority: 5,
        format: std_json.clone(),
        installed: agy_cfg_dir.is_dir(),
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
        products: Single(Cli),
        priority: 6,
        format: std_json.clone(),
        installed: gemini_cli_installed,
        config_paths: vec![gemini_cli_cfg],
        skill_files: vec![gemini_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 7. OpenCode
    let opencode_dir = env.home_dir.join(".config").join("opencode");
    let opencode_app = env.appdata_dir.join("ai.opencode.desktop").is_dir()
        || env.appdata_dir.join("OpenCode").is_dir()
        || programs.join("OpenCode/OpenCode.exe").is_file();
    targets.push(ClientTarget {
        id: "opencode",
        name: "OpenCode",
        icon_key: "opencode",
        products: Shared(vec![
            product("OpenCode 桌面版", Desktop, opencode_app),
            product("OpenCode CLI", Cli, has_cli("opencode")),
        ]),
        priority: 7,
        format: ConfigFormat::JsonOpenCodeMcp,
        installed: opencode_dir.is_dir(),
        config_paths: vec![prefer_existing_config(&opencode_dir, "opencode")],
        skill_files: vec![opencode_dir
            .join("skills")
            .join("easytodo")
            .join("SKILL.md")],
    });

    // 8. Claude Desktop
    let claude_desktop_dir = env.appdata_dir.join("Claude");
    let claude_desktop_cfg = claude_desktop_dir.join("claude_desktop_config.json");
    let claude_desktop_installed = claude_desktop_dir.is_dir() || claude_desktop_cfg.exists();
    targets.push(ClientTarget {
        id: "claude_desktop",
        name: "Claude Desktop",
        icon_key: "claude",
        products: Single(Desktop),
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
    let trae_variants = [
        &trae_global_appdata,
        &trae_cn_appdata,
        &trae_solo_cn_appdata,
    ];
    let mut trae_cfgs: Vec<PathBuf> = trae_variants
        .iter()
        .filter(|d| d.is_dir())
        .map(|d| d.join("User").join("mcp.json"))
        .collect();
    let trae_home = env.home_dir.join(".trae");
    let trae_cn_home = env.home_dir.join(".trae-cn");
    let trae_ide = trae_global_appdata.is_dir() || trae_cn_appdata.is_dir() || has_cli("trae");
    if trae_cfgs.is_empty() {
        trae_cfgs.push(trae_cn_appdata.join("User").join("mcp.json"));
    }
    let mut trae_skills = Vec::new();
    if trae_cn_home.is_dir() || trae_cn_appdata.is_dir() || trae_solo_cn_appdata.is_dir() {
        trae_skills.push(
            trae_cn_home
                .join("skills")
                .join("easytodo")
                .join("SKILL.md"),
        );
    }
    if trae_home.is_dir() || trae_global_appdata.is_dir() || trae_skills.is_empty() {
        trae_skills.push(trae_home.join("skills").join("easytodo").join("SKILL.md"));
    }
    targets.push(ClientTarget {
        id: "trae",
        name: "TRAE",
        icon_key: "trae",
        products: Shared(vec![
            product("TRAE / TRAE CN", Ide, trae_ide),
            product("TRAE SOLO CN", Desktop, trae_solo_cn_appdata.is_dir()),
        ]),
        priority: 10,
        format: std_json.clone(),
        installed: trae_home.is_dir() || trae_cn_home.is_dir(),
        config_paths: trae_cfgs,
        skill_files: trae_skills,
    });

    // 10. Qoder desktop and CLI use settings.json. Keep the legacy IDE target distinct.
    let qoder_dir = env.home_dir.join(".qoder");
    let qoder_appdata = env.appdata_dir.join("Qoder");
    let qoder_mcp = qoder_dir.join("mcp.json");
    let qoder_legacy = qoder_mcp.exists();
    let qoder_cfg = if qoder_legacy {
        qoder_mcp
    } else {
        qoder_dir.join("settings.json")
    };
    targets.push(ClientTarget {
        id: "qoder",
        name: if qoder_legacy { "Qoder IDE" } else { "Qoder" },
        icon_key: "qoder",
        products: if qoder_legacy {
            Single(Ide)
        } else {
            Shared(vec![
                product("Qoder 桌面版", Desktop, qoder_appdata.is_dir()),
                product("Qoder CLI", Cli, has_cli("qoder")),
            ])
        },
        priority: 11,
        format: std_json.clone(),
        installed: qoder_dir.is_dir(),
        config_paths: vec![qoder_cfg],
        skill_files: vec![qoder_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 11. CodeBuddy IDE. Its CLI can use a different, higher-priority .mcp.json.
    let codebuddy_dir = env.home_dir.join(".codebuddy");
    let codebuddy_appdata = env.appdata_dir.join("CodeBuddy");
    let codebuddy_installed = codebuddy_dir.join("mcp.json").is_file()
        || codebuddy_appdata.is_dir()
        || programs.join("CodeBuddy/CodeBuddy.exe").is_file();
    targets.push(ClientTarget {
        id: "codebuddy",
        name: "CodeBuddy IDE（腾讯）",
        icon_key: "codebuddy",
        products: Single(Ide),
        priority: 12,
        format: ConfigFormat::JsonMcpServers {
            root_key: "mcpServers",
            include_stdio_type: true,
        },
        installed: codebuddy_installed,
        config_paths: vec![codebuddy_dir.join("mcp.json")],
        skill_files: vec![codebuddy_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 12. WorkBuddy (MCP server editor under Plugins)
    let workbuddy_installed = env.home_dir.join(".workbuddy").is_dir()
        || env.home_dir.join(".workbuddy-ai").is_dir()
        || env.appdata_dir.join("WorkBuddy").is_dir()
        || env.appdata_dir.join("WorkBuddy AI").is_dir();
    targets.push(ClientTarget {
        id: "workbuddy",
        name: "WorkBuddy（腾讯）",
        icon_key: "workbuddy",
        products: Single(Desktop),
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
        products: Single(Cli),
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
        products: Single(Cli),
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
        products: Single(Cli),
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
    let legacy_comate = comate_dir.join("mcp.json");
    let has_legacy_comate = inspect_registered_command(&legacy_comate, &std_json)
        .ok()
        .flatten()
        .is_some_and(|command| {
            Path::new(&command)
                .file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case("easytodo-mcp.exe"))
        });
    targets.push(ClientTarget {
        id: "comate",
        name: "文心快码 Comate",
        icon_key: "comate",
        products: Single(Ide),
        priority: 17,
        format: ConfigFormat::Manual(COMATE_MCP_SETTINGS),
        installed: comate_installed,
        config_paths: has_legacy_comate
            .then_some(legacy_comate)
            .into_iter()
            .collect(),
        skill_files: vec![],
    });

    // 17. Cherry Studio (GUI JSON import)
    let cherry_installed =
        env.appdata_dir.join("CherryStudio").is_dir() || env.home_dir.join(".cherrystudio").is_dir();
    targets.push(ClientTarget {
        id: "cherry_studio",
        name: "Cherry Studio",
        icon_key: "cherrystudio",
        products: Single(Desktop),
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
        products: Single(Extension),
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
        products: Single(Ide),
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
        products: Single(Ide),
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
        products: Single(Ide),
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
        products: Single(Cli),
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
        products: Single(Extension),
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
        products: Single(Extension),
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
    let kilo_cli = has_cli("kilo");
    let kilo_extension = kilo_legacy_storage.is_dir() || has_vscode_extension(env, "kilocode.kilo-code");
    let kilo_use_modern = kilo_modern_dir.is_dir() || kilo_cli || !kilo_legacy_storage.is_dir();
    let (kilo_format, kilo_cfg_paths, kilo_skills) = if kilo_use_modern {
        (
            ConfigFormat::JsonOpenCodeMcp,
            vec![prefer_existing_config(&kilo_modern_dir, "kilo")],
            vec![kilo_modern_dir
                .join("skills")
                .join("easytodo")
                .join("SKILL.md")],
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
        products: if kilo_use_modern {
            Shared(vec![
                product("Kilo CLI", Cli, kilo_cli),
                product("Kilo Code 插件", Extension, kilo_extension),
            ])
        } else {
            Single(Extension)
        },
        priority: 26,
        format: kilo_format,
        installed: kilo_modern_dir.is_dir() || kilo_legacy_storage.is_dir(),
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
        products: Single(Ide),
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
        products: Single(Cli),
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
        products: Single(Cli),
        priority: 29,
        format: ConfigFormat::JsonMcpServers {
            root_key: "amp.mcpServers",
            include_stdio_type: false,
        },
        installed: amp_installed,
        config_paths: vec![prefer_existing_config(&amp_dir, "settings")],
        skill_files: vec![],
    });

    // 29. VS Code (Native Copilot MCP)
    let vscode_installed = vscode_user.is_dir() || has_cli("code");
    targets.push(ClientTarget {
        id: "vscode",
        name: "VS Code",
        icon_key: "vscode",
        products: Single(Ide),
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
    let mcp_snippet = (target.id != "t3code").then(|| mcp_snippet(&target.format, expected_mcp));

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

    let manual_hint = target.manual_hint();
    let installed = target.detected();
    let products = match target.products {
        Products::Single(category) => vec![product(target.name, category, installed)],
        Products::Shared(items) => items,
    };
    if !installed || manual_hint.is_some() {
        return DetectedClient {
            id: target.id.into(),
            name: target.name.into(),
            icon_key: target.icon_key.into(),
            products,
            version: None,
            installed,
            mcp_snippet,
            connected: false,
            status: if installed {
                IntegrationStatus::Manual
            } else {
                IntegrationStatus::NotInstalled
            },
            status_detail: manual_hint.map(str::to_string),
            config_path: first_cfg,
            config_paths: config_paths_str,
            skill_path: first_skill,
            skill_paths: skill_paths_str,
            tooltip: manual_hint.unwrap_or("未检测到本地安装目录").into(),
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
        products,
        version: None,
        installed: true,
        mcp_snippet,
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

fn json_mcp_entry(format: &ConfigFormat, mcp_exe: &Path) -> (&'static str, Value) {
    let command = mcp_exe.to_string_lossy();
    match format {
        ConfigFormat::JsonOpenCodeMcp => (
            "mcp",
            json!({"type": "local", "command": [command], "enabled": true}),
        ),
        ConfigFormat::JsonCopilotCli => (
            "mcpServers",
            json!({"type": "local", "command": command, "args": [], "tools": ["*"]}),
        ),
        ConfigFormat::JsonMcpServers {
            root_key,
            include_stdio_type,
        } => {
            let mut entry = json!({"command": command, "args": []});
            if *include_stdio_type {
                entry["type"] = json!("stdio");
            }
            (root_key, entry)
        }
        ConfigFormat::Manual(_) => ("mcpServers", json!({"command": command, "args": []})),
        ConfigFormat::TomlMcpServers => unreachable!(),
    }
}

fn merge_json_mcp(path: &Path, format: &ConfigFormat, mcp_exe: &Path) -> Result<()> {
    let (root_key, entry) = json_mcp_entry(format, mcp_exe);
    let mut root = read_json_object_or_empty(path)?;
    let servers = root
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration("目标配置文件顶层不是 JSON 对象".into()))?
        .entry(root_key)
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| CoreError::Integration(format!("配置项 {root_key} 不是 JSON 对象")))?;
    servers.insert("easytodo".into(), entry);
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

    insert_toml_mcp(&mut doc, mcp_exe);
    atomic_write(path, doc.to_string().as_bytes())
}

fn insert_toml_mcp(doc: &mut DocumentMut, mcp_exe: &Path) {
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

fn backup_file_if_exists(
    backup_root: &Path,
    client_id: &str,
    src: &Path,
) -> Result<Option<PathBuf>> {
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
    use ClientCategory::{Cli, Desktop, Extension, Ide, Orchestrator};

    fn isolated_env(root: &Path) -> ClientEnv {
        ClientEnv {
            home_dir: root.join("home"),
            appdata_dir: root.join("appdata"),
            local_appdata_dir: root.join("local"),
            backups_dir: root.join("backups"),
            check_path_cli: false,
        }
    }

    #[test]
    fn every_client_has_a_bundled_icon() {
        let root = tempdir().unwrap();
        let icons: Value = serde_json::from_str(include_str!(
            "../../../apps/desktop/src/views/clientIcons.json"
        ))
        .unwrap();
        for target in build_targets(&isolated_env(root.path())) {
            assert!(icons[target.icon_key]["file"].is_string(), "{}", target.id);
        }
    }

    fn assert_products<'a>(
        clients: &'a [DetectedClient],
        id: &str,
        expected: &[ClientCategory],
    ) -> &'a DetectedClient {
        let mut matches = clients.iter().filter(|c| c.id == id);
        let client = matches.next().unwrap();
        assert!(matches.next().is_none(), "duplicate target {id}");
        assert!(client.installed, "{id}");
        for path in &client.config_paths {
            let owners = clients.iter().filter(|c| c.config_paths.contains(path));
            assert_eq!(owners.count(), 1, "multiple switches for {path}");
        }
        let detected: Vec<_> = client
            .products
            .iter()
            .filter(|p| p.detected)
            .map(|p| p.category)
            .collect();
        assert_eq!(detected, expected, "{id}");
        client
    }

    #[test]
    fn codex_desktop_and_extension_do_not_imply_cli() {
        for category in [Desktop, Extension] {
            let dir = tempdir().unwrap();
            let env = isolated_env(dir.path());
            let mcp = dir.path().join("easytodo-mcp.exe");
            if category == Desktop {
                fs::create_dir_all(env.appdata_dir.join("Codex")).unwrap();
            } else {
                let ext = env.home_dir.join(".vscode/extensions/openai.chatgpt-1.0.0");
                fs::create_dir_all(&ext).unwrap();
                fs::write(ext.join("package.json"), "{}").unwrap();
            }
            assert_products(&scan_clients_with_env(&env, &mcp), "codex", &[category]);
            register_client_with_env(&env, "codex", &mcp).unwrap();
            let scanned = scan_clients_with_env(&env, &mcp);
            let codex = assert_products(&scanned, "codex", &[category]);
            assert!(codex.connected);
            assert_eq!(codex.config_paths.len(), 1);
        }
    }

    #[test]
    fn antigravity_products_share_one_switch_separate_from_gemini_cli() {
        let dir = tempdir().unwrap();
        let env = isolated_env(dir.path());
        let mcp = dir.path().join("easytodo-mcp.exe");
        let scan = || scan_clients_with_env(&env, &mcp);
        let config = env.home_dir.join(".gemini/config");
        fs::create_dir_all(&config).unwrap();
        let initial = scan();
        assert_products(&initial, "antigravity", &[]);
        let gemini_cli = initial.iter().find(|c| c.id == "gemini_cli").unwrap();
        assert!(!gemini_cli.installed);

        let app = env.appdata_dir.join("Antigravity");
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join("app_storage.json"), "{}").unwrap();
        assert_products(&scan(), "antigravity", &[Desktop]);
        let cli = env.local_appdata_dir.join("agy/bin");
        fs::create_dir_all(&cli).unwrap();
        fs::write(cli.join("agy.exe"), "").unwrap();
        fs::create_dir_all(env.appdata_dir.join("Antigravity IDE")).unwrap();
        let gemini = env.home_dir.join(".gemini/settings.json");
        fs::write(&gemini, "{}").unwrap();

        register_client_with_env(&env, "antigravity", &mcp).unwrap();
        let scanned = scan();
        let agy = assert_products(&scanned, "antigravity", &[Desktop, Cli, Ide]);
        assert!(agy.connected);
        assert_eq!(agy.config_paths.len(), 1);
        assert_eq!(
            Path::new(&agy.config_paths[0]),
            config.join("mcp_config.json")
        );
        assert_eq!(agy.skill_paths.len(), 1);
        assert!(config.join("skills/easytodo/SKILL.md").is_file());
        assert!(!assert_products(&scanned, "gemini_cli", &[Cli]).connected);
        unregister_client_with_env(&env, "antigravity").unwrap();
        assert!(!assert_products(&scan(), "antigravity", &[Desktop, Cli, Ide]).connected);
        assert_eq!(fs::read_to_string(gemini).unwrap(), "{}");
    }

    #[test]
    fn codebuddy_cli_directory_does_not_identify_the_ide() {
        let dir = tempdir().unwrap();
        let env = isolated_env(dir.path());
        let mcp = dir.path().join("easytodo-mcp.exe");
        let profile = env.home_dir.join(".codebuddy");
        fs::create_dir_all(&profile).unwrap();
        let scanned = scan_clients_with_env(&env, &mcp);
        let codebuddy = scanned.iter().find(|c| c.id == "codebuddy").unwrap();
        assert!(!codebuddy.installed);
        assert!(register_client_with_env(&env, "codebuddy", &mcp).is_err());
        fs::write(profile.join("mcp.json"), "{}").unwrap();
        assert_products(&scan_clients_with_env(&env, &mcp), "codebuddy", &[Ide]);
    }

    #[test]
    fn guide_snippets_follow_client_formats_even_before_installation() {
        let dir = tempdir().unwrap();
        let env = isolated_env(dir.path());
        let mcp = Path::new(r"D:\工具 文件\easytodo-mcp.exe");
        let clients = scan_clients_with_env(&env, mcp);
        assert_eq!(clients.len(), 29);
        for client in clients {
            assert!(!client.installed);
            if client.id == "t3code" {
                assert!(client.mcp_snippet.is_none());
                continue;
            }
            let snippet = client.mcp_snippet.unwrap();
            if client.id == "codex" {
                let doc: DocumentMut = snippet.parse().unwrap();
                assert_eq!(
                    doc["mcp_servers"]["easytodo"]["command"].as_str(),
                    mcp.to_str()
                );
                continue;
            }
            let json: Value = serde_json::from_str(&snippet).unwrap();
            let key = match client.id.as_str() {
                "opencode" | "kilo_code" => "mcp",
                "vscode" => "servers",
                "amp" => "amp.mcpServers",
                "zed" => "context_servers",
                _ => "mcpServers",
            };
            let entry = &json[key]["easytodo"];
            if key == "mcp" {
                assert_eq!(entry["command"], json!([mcp]));
                assert_eq!(entry["type"], "local");
                assert_eq!(entry["enabled"], true);
            } else {
                assert_eq!(entry["command"], json!(mcp), "{}", client.id);
                if matches!(client.id.as_str(), "vscode" | "codebuddy") {
                    assert_eq!(entry["type"], "stdio");
                }
                if client.id == "copilot_cli" {
                    assert_eq!(entry["type"], "local");
                    assert_eq!(entry["tools"], json!(["*"]));
                }
            }
        }
        assert!(!env.home_dir.exists());
    }

    #[test]
    fn existing_jsonc_uses_manual_guide_and_never_creates_shadow_config() {
        let dir = tempdir().unwrap();
        let env = isolated_env(dir.path());
        let mcp = Path::new("easytodo-mcp.exe");
        let original = "{\n// user comment\n}";
        for (id, file) in [
            ("kilo_code", ".config/kilo/kilo.jsonc"),
            ("opencode", ".config/opencode/opencode.jsonc"),
            ("amp", ".config/amp/settings.jsonc"),
        ] {
            let path = env.home_dir.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, original).unwrap();
            let client = scan_clients_with_env(&env, mcp)
                .into_iter()
                .find(|client| client.id == id)
                .unwrap();
            assert_eq!(
                client.config_path.as_deref().map(Path::new),
                Some(path.as_path())
            );
            assert_eq!(client.status, IntegrationStatus::Manual);
            assert!(client.mcp_snippet.is_some());
            assert!(register_client_with_env(&env, id, mcp).is_err());
            assert!(unregister_client_with_env(&env, id).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
            assert!(!path.with_extension("json").exists());
        }
    }

    #[test]
    fn comate_legacy_registration_can_only_be_removed() {
        let dir = tempdir().unwrap();
        let env = isolated_env(dir.path());
        let path = env.home_dir.join(".comate/mcp.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mcp = dir.path().join("easytodo-mcp.exe");
        let original = json!({"mcpServers": {"easytodo": {"command": mcp}, "other": {}}});
        fs::write(&path, original.to_string()).unwrap();
        assert!(register_client_with_env(&env, "comate", &mcp).is_err());
        let result = unregister_client_with_env(&env, "comate").unwrap();
        assert_eq!(
            fs::read_to_string(&result.backup_paths[0]).unwrap(),
            original.to_string()
        );
        let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(after, json!({"mcpServers": {"other": {}}}));
        assert!(unregister_client_with_env(&env, "comate").is_err());
    }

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

        let scanned = scan_clients_with_env(&env, &mcp);
        let client = assert_products(&scanned, "t3code", &[Orchestrator]);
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
        fs::create_dir_all(appdata.join("CodeBuddy")).unwrap();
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
        fs::write(
            home.join(".gemini").join("settings.json"),
            r#"{"theme":"dark"}"#,
        )
        .unwrap();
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

        // Scan reports auto clients as Connected and project/UI-only clients as Manual.
        let scanned = scan_clients_with_env(&env, &mcp);
        for id in ["cline", "roo_code", "lingma"] {
            assert_products(&scanned, id, &[Extension]);
        }
        for id in auto_ids {
            let c = scanned.iter().find(|x| x.id == id).unwrap();
            assert_eq!(
                c.status,
                IntegrationStatus::Connected,
                "expected {id} Connected"
            );
        }
        for manual_id in ["cherry_studio", "lingma", "comate"] {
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

        // Pi Agent, modern Kilo Code, WorkBuddy, and TRAE SOLO CN
        fs::create_dir_all(home.join(".pi").join("agent")).unwrap();
        fs::create_dir_all(home.join(".config").join("kilo")).unwrap();
        fs::create_dir_all(home.join(".workbuddy")).unwrap();
        fs::create_dir_all(appdata.join("TRAE SOLO CN").join("User")).unwrap();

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
        let pi_json: Value =
            serde_json::from_str(&fs::read_to_string(home.join(".pi/agent/mcp.json")).unwrap())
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
        let kilo_json: Value =
            serde_json::from_str(&fs::read_to_string(home.join(".config/kilo/kilo.json")).unwrap())
                .unwrap();
        assert_eq!(kilo_json["mcp"]["easytodo"]["type"], "local");
        assert_eq!(kilo_json["mcp"]["easytodo"]["enabled"], true);
        assert_eq!(
            kilo_json["mcp"]["easytodo"]["command"][0],
            mcp.to_string_lossy().as_ref()
        );
        assert!(home.join(".config/kilo/skills/easytodo/SKILL.md").exists());

        // SOLO shares the CN skill location without creating an IDE profile.
        assert!(home.join(".trae-cn/skills/easytodo/SKILL.md").exists());
        assert!(appdata.join("TRAE SOLO CN/User/mcp.json").is_file());
        assert!(!appdata.join("Trae CN").exists());

        // Scan verifies Connected states & WorkBuddy Manual state
        let scanned = scan_clients_with_env(&env, &mcp);
        assert_products(&scanned, "trae", &[Desktop]);
        for id in ["pi", "kilo_code", "trae"] {
            let c = scanned.iter().find(|x| x.id == id).unwrap();
            assert_eq!(c.status, IntegrationStatus::Connected, "{id} should be connected");
        }
        let wb = scanned.iter().find(|x| x.id == "workbuddy").unwrap();
        assert!(wb.installed);
        assert_eq!(wb.status, IntegrationStatus::Manual);
        assert_eq!(wb.products[0].category, ClientCategory::Desktop);

        // Unregister Pi cleanly removes entry & skill
        unregister_client_with_env(&env, "pi").unwrap();
        let pi_after: Value =
            serde_json::from_str(&fs::read_to_string(home.join(".pi/agent/mcp.json")).unwrap())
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
        let legacy = scan_clients_with_env(&env2, &mcp);
        assert_products(&legacy, "kilo_code", &[Extension]);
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

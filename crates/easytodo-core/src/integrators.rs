use crate::error::{CoreError, Result};
use crate::model::{ClientOperationResult, DetectedClient, IntegrationStatus};
use crate::paths::{atomic_write, backups_dir, resolve_mcp_exe_path};
use crate::EMBEDDED_SKILL_MD;
use chrono::Local;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{Array, DocumentMut, Item, Table, Value as TomlValue};

const T3_MCP_SETTINGS: &str = "在 T3 Code 的 Settings → Tools 中管理 EasyTodo MCP";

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
    /// The client manages its own environment-level MCP registrations.
    Manual,
    /// Standard JSON `{ "mcpServers": { "easytodo": { "command": "...", "args": [] } } }`
    JsonMcpServers,
    /// VS Code JSON `{ "servers": { "easytodo": { "type": "stdio", "command": "...", "args": [] } } }`
    JsonVsCodeServers,
    /// Codex TOML `[mcp_servers.easytodo]`
    TomlMcpServers,
}

#[derive(Debug, Clone)]
struct ClientTarget {
    id: &'static str,
    name: &'static str,
    icon_key: &'static str,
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
    let mut results: Vec<DetectedClient> = targets
        .into_iter()
        .map(|t| evaluate_target(t, expected_mcp))
        .collect();
    // Installed clients first, uninstalled dimmed at bottom
    results.sort_by_key(|c| (!c.installed, c.id == "vscode", c.id == "windsurf"));
    results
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
            "未检测到 {}，请先安装或使用手动配置",
            target.name
        )));
    }
    if matches!(target.format, ConfigFormat::Manual) {
        return Err(CoreError::Integration(T3_MCP_SETTINGS.into()));
    }

    let mut backup_paths = Vec::new();
    for cfg_path in &target.config_paths {
        if let Some(bak) = backup_file_if_exists(&env.backups_dir, target.id, cfg_path)? {
            backup_paths.push(bak.to_string_lossy().to_string());
        }
        match target.format {
            ConfigFormat::Manual => unreachable!(),
            ConfigFormat::JsonMcpServers => merge_json_mcp(cfg_path, "mcpServers", false, mcp_exe)?,
            ConfigFormat::JsonVsCodeServers => merge_json_mcp(cfg_path, "servers", true, mcp_exe)?,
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
    if matches!(target.format, ConfigFormat::Manual) {
        return Err(CoreError::Integration(T3_MCP_SETTINGS.into()));
    }

    let mut backup_paths = Vec::new();
    for cfg_path in &target.config_paths {
        if cfg_path.exists() {
            if let Some(bak) = backup_file_if_exists(&env.backups_dir, target.id, cfg_path)? {
                backup_paths.push(bak.to_string_lossy().to_string());
            }
            match target.format {
                ConfigFormat::Manual => unreachable!(),
                ConfigFormat::JsonMcpServers => remove_json_mcp(cfg_path, "mcpServers")?,
                ConfigFormat::JsonVsCodeServers => remove_json_mcp(cfg_path, "servers")?,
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

    // 1. T3 Code manages MCP servers for the environment in Settings → Tools.
    let t3_installed = env.home_dir.join(".t3").is_dir()
        || (env.check_path_cli && command_exists("t3"));
    targets.push(ClientTarget {
        id: "t3code",
        name: "T3 Code",
        icon_key: "t3code",
        format: ConfigFormat::Manual,
        installed: t3_installed,
        config_paths: vec![],
        skill_files: vec![],
    });

    // 2. Claude Code
    let claude_dir = env.home_dir.join(".claude");
    let claude_json = env.home_dir.join(".claude.json");
    let claude_installed = claude_dir.is_dir()
        || claude_json.exists()
        || (env.check_path_cli && command_exists("claude"));
    targets.push(ClientTarget {
        id: "claude",
        name: "Claude Code",
        icon_key: "claude",
        format: ConfigFormat::JsonMcpServers,
        installed: claude_installed,
        config_paths: vec![claude_json],
        skill_files: vec![claude_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 3. Claude Desktop
    let claude_desktop_dir = env.appdata_dir.join("Claude");
    let claude_desktop_cfg = claude_desktop_dir.join("claude_desktop_config.json");
    let claude_desktop_installed = claude_desktop_dir.is_dir() || claude_desktop_cfg.exists();
    targets.push(ClientTarget {
        id: "claude_desktop",
        name: "Claude Desktop",
        icon_key: "claude",
        format: ConfigFormat::JsonMcpServers,
        installed: claude_desktop_installed,
        config_paths: vec![claude_desktop_cfg],
        skill_files: vec![],
    });

    // 4. Antigravity / Gemini CLI
    let gemini_dir = env.home_dir.join(".gemini");
    let gemini_cfg = gemini_dir.join("config").join("mcp_config.json");
    let agy_installed = gemini_dir.is_dir() || (env.check_path_cli && command_exists("agy"));
    targets.push(ClientTarget {
        id: "antigravity",
        name: "Antigravity（独立）",
        icon_key: "antigravity",
        format: ConfigFormat::JsonMcpServers,
        installed: agy_installed,
        config_paths: vec![gemini_cfg],
        skill_files: vec![gemini_dir
            .join("config")
            .join("skills")
            .join("easytodo")
            .join("SKILL.md")],
    });

    // 5. Codex CLI / App
    let codex_dir = env.home_dir.join(".codex");
    let codex_cfg = codex_dir.join("config.toml");
    let codex_installed = codex_dir.is_dir() || (env.check_path_cli && command_exists("codex"));
    targets.push(ClientTarget {
        id: "codex",
        name: "Codex CLI",
        icon_key: "codex",
        format: ConfigFormat::TomlMcpServers,
        installed: codex_installed,
        config_paths: vec![codex_cfg],
        skill_files: vec![codex_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 6. Cursor
    let cursor_dir = env.home_dir.join(".cursor");
    let cursor_prog = env.local_appdata_dir.join("Programs").join("cursor");
    let cursor_installed = cursor_dir.is_dir()
        || cursor_prog.is_dir()
        || (env.check_path_cli && command_exists("cursor"));
    targets.push(ClientTarget {
        id: "cursor",
        name: "Cursor",
        icon_key: "cursor",
        format: ConfigFormat::JsonMcpServers,
        installed: cursor_installed,
        config_paths: vec![cursor_dir.join("mcp.json")],
        skill_files: vec![cursor_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 7. Windsurf
    let windsurf_dir = env.home_dir.join(".codeium").join("windsurf");
    let windsurf_prog = env.local_appdata_dir.join("Programs").join("Windsurf");
    let windsurf_installed = windsurf_dir.is_dir() || windsurf_prog.is_dir();
    targets.push(ClientTarget {
        id: "windsurf",
        name: "Windsurf",
        icon_key: "windsurf",
        format: ConfigFormat::JsonMcpServers,
        installed: windsurf_installed,
        config_paths: vec![windsurf_dir.join("mcp_config.json")],
        skill_files: vec![windsurf_dir.join("skills").join("easytodo").join("SKILL.md")],
    });

    // 8. VS Code
    let vscode_user = env.appdata_dir.join("Code").join("User");
    let vscode_installed = vscode_user.is_dir() || (env.check_path_cli && command_exists("code"));
    targets.push(ClientTarget {
        id: "vscode",
        name: "VS Code",
        icon_key: "vscode",
        format: ConfigFormat::JsonVsCodeServers,
        installed: vscode_installed,
        config_paths: vec![vscode_user.join("mcp.json")],
        skill_files: vec![],
    });

    targets
}

fn evaluate_target(target: ClientTarget, expected_mcp: &Path) -> DetectedClient {
    if target.installed && matches!(target.format, ConfigFormat::Manual) {
        return DetectedClient {
            id: target.id.into(),
            name: target.name.into(),
            icon_key: target.icon_key.into(),
            version: None,
            installed: true,
            connected: false,
            status: IntegrationStatus::Manual,
            status_detail: Some(T3_MCP_SETTINGS.into()),
            config_path: None,
            skill_path: None,
            tooltip: T3_MCP_SETTINGS.into(),
        };
    }

    let first_cfg = target
        .config_paths
        .first()
        .map(|p| p.to_string_lossy().to_string());
    let first_skill = target
        .skill_files
        .first()
        .map(|p| p.to_string_lossy().to_string());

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
            version: None,
            installed: false,
            connected: false,
            status: IntegrationStatus::NotInstalled,
            status_detail: None,
            config_path: first_cfg,
            skill_path: first_skill,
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
        version: None,
        installed: true,
        connected,
        status,
        status_detail,
        config_path: first_cfg,
        skill_path: first_skill,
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
        ConfigFormat::Manual => Ok(None),
        ConfigFormat::JsonMcpServers => {
            let val: Value = serde_json::from_str(trimmed)?;
            Ok(val
                .get("mcpServers")
                .and_then(|m| m.get("easytodo"))
                .and_then(|e| e.get("command"))
                .and_then(|c| c.as_str())
                .map(|s| s.to_string()))
        }
        ConfigFormat::JsonVsCodeServers => {
            let val: Value = serde_json::from_str(trimmed)?;
            Ok(val
                .get("servers")
                .and_then(|m| m.get("easytodo"))
                .and_then(|e| e.get("command"))
                .and_then(|c| c.as_str())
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

fn merge_json_mcp(path: &Path, root_key: &str, include_stdio_type: bool, mcp_exe: &Path) -> Result<()> {
    let mut root = if path.exists() {
        let raw = fs::read_to_string(path)?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str::<Value>(trimmed)?
        }
    } else {
        Value::Object(Map::new())
    };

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
        assert_eq!(fs::read_to_string(legacy_file).unwrap(), legacy_content.to_string());
        assert_eq!(fs::read_to_string(legacy_skill).unwrap(), EMBEDDED_SKILL_MD);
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

        // Pre-populate Claude with an existing server
        fs::write(
            home.join(".claude.json"),
            r#"{"theme":"dark","mcpServers":{"other":{"command":"foo.exe","args":[]}}}"#,
        )
        .unwrap();
        // Pre-populate Codex TOML with user comment & existing server
        fs::write(
            home.join(".codex").join("config.toml"),
            "# keep my comment\nmodel = \"o3\"\n\n[mcp_servers.node_repl]\ncommand = \"node\"\n",
        )
        .unwrap();
        // Empty file for Antigravity (exact real-world edge case!)
        fs::write(home.join(".gemini").join("config").join("mcp_config.json"), "").unwrap();

        let env = ClientEnv {
            home_dir: home.clone(),
            appdata_dir: appdata.clone(),
            local_appdata_dir: local.clone(),
            backups_dir: backups.clone(),
            check_path_cli: false,
        };
        let mcp = local.join("EasyTodo").join("easytodo-mcp.exe");

        // Register all 4
        for id in ["claude", "codex", "antigravity", "vscode"] {
            let res = register_client_with_env(&env, id, &mcp).unwrap();
            assert!(res.ok);
        }

        // Verify backups were created
        assert!(fs::read_dir(&backups).unwrap().count() >= 3);

        // Verify Claude preserved existing MCP server & theme
        let claude_val: Value =
            serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
        assert_eq!(claude_val["theme"], "dark");
        assert_eq!(claude_val["mcpServers"]["other"]["command"], "foo.exe");
        assert_eq!(
            claude_val["mcpServers"]["easytodo"]["command"],
            mcp.to_string_lossy().as_ref()
        );

        // Verify Codex preserved comment and node_repl
        let codex_txt = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
        assert!(codex_txt.contains("# keep my comment"));
        assert!(codex_txt.contains("[mcp_servers.node_repl]"));
        assert!(codex_txt.contains("[mcp_servers.easytodo]"));

        // Verify scan reports Connected
        let scanned = scan_clients_with_env(&env, &mcp);
        for id in ["claude", "codex", "antigravity", "vscode"] {
            let c = scanned.iter().find(|x| x.id == id).unwrap();
            assert_eq!(c.status, IntegrationStatus::Connected, "client {id} should be connected");
        }

        // Unregister Claude & Codex and confirm other settings untouched
        unregister_client_with_env(&env, "claude").unwrap();
        unregister_client_with_env(&env, "codex").unwrap();
        let claude_after: Value =
            serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
        assert!(claude_after["mcpServers"].get("easytodo").is_none());
        assert_eq!(claude_after["mcpServers"]["other"]["command"], "foo.exe");
        assert!(!home.join(".claude").join("skills").join("easytodo").join("SKILL.md").exists());

        let codex_after = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
        assert!(codex_after.contains("# keep my comment"));
        assert!(codex_after.contains("[mcp_servers.node_repl]"));
        assert!(!codex_after.contains("easytodo"));
    }
}

use crate::error::{CoreError, Result};
use crate::model::{AppSettings, BootstrapConfig};
use directories::BaseDirs;
use std::fs;
use std::path::{Path, PathBuf};

pub fn roaming_config_dir() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata).join("EasyTodo");
        }
    }
    if let Some(dirs) = BaseDirs::new() {
        return dirs.data_dir().join("EasyTodo");
    }
    PathBuf::from(".").join("EasyTodoData")
}

pub fn default_install_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("EasyTodo");
        }
    }
    if let Some(dirs) = BaseDirs::new() {
        return dirs.data_local_dir().join("EasyTodo");
    }
    PathBuf::from(".").join("EasyTodo")
}

pub fn bootstrap_path() -> PathBuf {
    roaming_config_dir().join("bootstrap.json")
}

pub fn data_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("EASYTODO_DATA_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let bp = bootstrap_path();
    if let Ok(raw) = fs::read_to_string(&bp) {
        if let Ok(cfg) = serde_json::from_str::<BootstrapConfig>(&raw) {
            if !cfg.data_dir.as_os_str().is_empty() {
                return cfg.data_dir;
            }
        }
    }
    roaming_config_dir()
}

pub fn db_path() -> PathBuf {
    data_dir().join("easytodo.db")
}

pub fn settings_path() -> PathBuf {
    data_dir().join("settings.json")
}

pub fn backups_dir() -> PathBuf {
    data_dir().join("backups")
}

pub fn resolve_mcp_exe_path() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("easytodo-mcp.exe");
            if sibling.exists() {
                return sibling;
            }
            // During Tauri dev or cargo workspace builds, check triple-suffixed sidecar too
            let sidecar = dir.join("easytodo-mcp-x86_64-pc-windows-msvc.exe");
            if sidecar.exists() {
                return sidecar;
            }
        }
    }
    default_install_dir().join("easytodo-mcp.exe")
}

pub fn load_settings() -> AppSettings {
    let path = settings_path();
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => AppSettings::default(),
    }
}

pub fn save_settings(settings: &AppSettings) -> Result<()> {
    let path = settings_path();
    let json = serde_json::to_string_pretty(settings)?;
    atomic_write(&path, json.as_bytes())
}

pub fn atomic_write(path: &Path, content: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_name = format!(
        ".{}.{}.easytodo.tmp",
        file_name,
        ulid::Ulid::new().to_string().to_lowercase()
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, content)?;

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};

        let src: Vec<u16> = tmp_path.as_os_str().encode_wide().chain(Some(0)).collect();
        let dst: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let ok = unsafe {
            MoveFileExW(
                src.as_ptr(),
                dst.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            let err = std::io::Error::last_os_error();
            let _ = fs::remove_file(&tmp_path);
            return Err(CoreError::Io(err));
        }
    }

    #[cfg(not(windows))]
    {
        fs::rename(&tmp_path, path)?;
    }

    Ok(())
}

pub fn migrate_data_dir(new_dir: &Path) -> Result<PathBuf> {
    let current = data_dir();
    if new_dir.as_os_str().is_empty() {
        return Err(CoreError::InvalidInput("目标数据目录不能为空".into()));
    }
    fs::create_dir_all(new_dir)?;
    let canon_cur = fs::canonicalize(&current).unwrap_or_else(|_| current.clone());
    let canon_new = fs::canonicalize(new_dir).unwrap_or_else(|_| new_dir.to_path_buf());
    if canon_cur == canon_new {
        return Ok(canon_new);
    }

    // Flush WAL before copying the database
    let cur_db = current.join("easytodo.db");
    if cur_db.exists() {
        if let Ok(conn) = rusqlite::Connection::open(&cur_db) {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        fs::copy(&cur_db, new_dir.join("easytodo.db"))?;
    }

    let cur_settings = current.join("settings.json");
    if cur_settings.exists() {
        fs::copy(&cur_settings, new_dir.join("settings.json"))?;
    }

    let cur_backups = current.join("backups");
    if cur_backups.is_dir() {
        let new_backups = new_dir.join("backups");
        fs::create_dir_all(&new_backups)?;
        if let Ok(entries) = fs::read_dir(&cur_backups) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    if let Some(name) = path.file_name() {
                        let _ = fs::copy(&path, new_backups.join(name));
                    }
                }
            }
        }
    }

    let cfg = BootstrapConfig {
        data_dir: new_dir.to_path_buf(),
    };
    let json = serde_json::to_string_pretty(&cfg)?;
    atomic_write(&bootstrap_path(), json.as_bytes())?;
    Ok(new_dir.to_path_buf())
}

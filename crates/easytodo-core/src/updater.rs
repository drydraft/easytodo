use crate::error::{CoreError, Result};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const GITHUB_REPO: &str = "drydraft/easytodo";
pub const GITHUB_RELEASES_URL: &str = "https://github.com/drydraft/easytodo/releases";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub no_release_yet: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub asset_size: Option<u64>,
    pub published_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: u8,
    pub stage: String,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

pub fn check_for_updates(current_version: &str) -> Result<UpdateInfo> {
    let api_url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let headers = format!(
        "Accept: application/vnd.github+json\r\nX-GitHub-Api-Version: 2022-11-28\r\nUser-Agent: EasyTodo/{current_version}\r\n"
    );

    let (status, body) = http_get_bytes(&api_url, &headers)?;
    if status == 404 {
        return Ok(UpdateInfo {
            current_version: current_version.to_string(),
            latest_version: current_version.to_string(),
            has_update: false,
            no_release_yet: true,
            release_name: "尚未发布正式版".into(),
            release_notes: String::new(),
            release_url: GITHUB_RELEASES_URL.into(),
            asset_name: None,
            download_url: None,
            asset_size: None,
            published_at: None,
        });
    }
    if status != 200 {
        return Err(CoreError::Integration(format!(
            "检查更新失败（GitHub API HTTP {status}）"
        )));
    }

    let release: GhRelease = serde_json::from_slice(&body)?;
    Ok(parse_release_info(current_version, release))
}

fn parse_release_info(current_version: &str, release: GhRelease) -> UpdateInfo {
    let latest_clean = strip_v(&release.tag_name);
    let current_clean = strip_v(current_version);
    let has_update = compare_semver(latest_clean, current_clean) == Ordering::Greater;
    let selected = select_windows_installer(&release.assets);

    UpdateInfo {
        current_version: current_clean.to_string(),
        latest_version: latest_clean.to_string(),
        has_update,
        no_release_yet: false,
        release_name: release
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("v{latest_clean}")),
        release_notes: release.body.unwrap_or_default(),
        release_url: release
            .html_url
            .unwrap_or_else(|| GITHUB_RELEASES_URL.to_string()),
        asset_name: selected.map(|a| a.name.clone()),
        download_url: selected.map(|a| a.browser_download_url.clone()),
        asset_size: selected.map(|a| a.size),
        published_at: release.published_at,
    }
}

fn select_windows_installer(assets: &[GhAsset]) -> Option<&GhAsset> {
    let lower = |a: &GhAsset| a.name.to_lowercase();
    assets
        .iter()
        .find(|a| {
            let n = lower(a);
            n.ends_with(".exe") && n.contains("x64") && n.contains("setup")
        })
        .or_else(|| {
            assets.iter().find(|a| {
                let n = lower(a);
                n.ends_with(".exe") && n.contains("setup")
            })
        })
        .or_else(|| assets.iter().find(|a| lower(a).ends_with(".exe")))
}

pub fn download_update_installer<F>(info: &UpdateInfo, mut on_progress: F) -> Result<PathBuf>
where
    F: FnMut(UpdateProgress),
{
    let url = info
        .download_url
        .as_deref()
        .ok_or_else(|| CoreError::Integration("该 Release 未包含 Windows 安装包（.exe）".into()))?;
    let file_name = info
        .asset_name
        .as_deref()
        .unwrap_or("EasyTodo-update-setup.exe");

    let update_dir = std::env::temp_dir().join("EasyTodo-Update");
    fs::create_dir_all(&update_dir)?;
    let final_path = update_dir.join(file_name);
    let part_path = update_dir.join(format!("{file_name}.part"));

    let headers = format!(
        "Accept: application/octet-stream\r\nUser-Agent: EasyTodo/{}\r\n",
        info.current_version
    );

    let expected_size = info.asset_size.unwrap_or(0);
    on_progress(UpdateProgress {
        downloaded: 0,
        total: expected_size,
        percent: 0,
        stage: "connecting".into(),
    });

    let total_written = http_download_to_file(url, &headers, &part_path, expected_size, |dl, tot| {
        let pct = if tot > 0 {
            ((dl.saturating_mul(100)) / tot).min(100) as u8
        } else {
            0
        };
        on_progress(UpdateProgress {
            downloaded: dl,
            total: tot,
            percent: pct,
            stage: "downloading".into(),
        });
    })?;

    // Verify PE executable header ("MZ") and expected file size
    let header_bytes = fs::read(&part_path)?;
    if header_bytes.len() < 2 || &header_bytes[..2] != b"MZ" {
        let _ = fs::remove_file(&part_path);
        return Err(CoreError::Integration(
            "下载的安装包校验失败（不是有效的 Windows 可执行文件）".into(),
        ));
    }
    if expected_size > 0 && total_written != expected_size {
        let _ = fs::remove_file(&part_path);
        return Err(CoreError::Integration(format!(
            "下载的安装包大小不一致（预期 {expected_size} 字节，实际 {total_written} 字节）"
        )));
    }

    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part_path, &final_path)?;

    on_progress(UpdateProgress {
        downloaded: total_written,
        total: total_written,
        percent: 100,
        stage: "installing".into(),
    });

    Ok(final_path)
}

/// Launch the downloaded Tauri NSIS installer in passive update mode with automatic relaunch (`/P /UPDATE /R`).
pub fn launch_update_installer(installer_path: &Path) -> Result<()> {
    std::process::Command::new(installer_path)
        .args(["/P", "/UPDATE", "/R"])
        .spawn()?;
    Ok(())
}

fn strip_v(s: &str) -> &str {
    s.trim().trim_start_matches(['v', 'V'])
}

#[derive(Debug, PartialEq, Eq)]
struct SemVer {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Option<String>,
}

fn parse_semver(raw: &str) -> SemVer {
    let s = strip_v(raw).split('+').next().unwrap_or("");
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => (c, Some(p.to_string())),
        None => (s, None),
    };
    let mut parts = core.split('.');
    let major = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0);
    SemVer {
        major,
        minor,
        patch,
        pre,
    }
}

pub fn compare_semver(a: &str, b: &str) -> Ordering {
    let va = parse_semver(a);
    let vb = parse_semver(b);
    match (va.major, va.minor, va.patch).cmp(&(vb.major, vb.minor, vb.patch)) {
        Ordering::Equal => match (&va.pre, &vb.pre) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater, // release > prerelease
            (Some(_), None) => Ordering::Less,
            (Some(pa), Some(pb)) => pa.cmp(pb),
        },
        ord => ord,
    }
}

#[cfg(windows)]
mod wininet_http {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Networking::WinInet::{
        HttpQueryInfoW, InternetCloseHandle, InternetOpenUrlW, InternetOpenW, InternetReadFile,
        InternetSetOptionW, HTTP_QUERY_CONTENT_LENGTH, HTTP_QUERY_FLAG_NUMBER,
        HTTP_QUERY_STATUS_CODE, INTERNET_FLAG_NO_CACHE_WRITE, INTERNET_FLAG_RELOAD,
        INTERNET_FLAG_SECURE, INTERNET_OPEN_TYPE_PRECONFIG, INTERNET_OPTION_CONNECT_TIMEOUT,
        INTERNET_OPTION_RECEIVE_TIMEOUT,
    };

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    struct InetHandle(*mut core::ffi::c_void);
    impl Drop for InetHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    InternetCloseHandle(self.0);
                }
            }
        }
    }

    fn open_url(url: &str, headers: &str, receive_timeout_ms: u32) -> Result<(InetHandle, InetHandle, u32, u64)> {
        let agent = wide("EasyTodo-Updater");
        let h_session = unsafe {
            InternetOpenW(
                agent.as_ptr(),
                INTERNET_OPEN_TYPE_PRECONFIG,
                std::ptr::null(),
                std::ptr::null(),
                0,
            )
        };
        if h_session.is_null() {
            return Err(CoreError::Io(std::io::Error::last_os_error()));
        }
        let session = InetHandle(h_session);

        let connect_timeout: u32 = 10_000;
        unsafe {
            InternetSetOptionW(
                session.0,
                INTERNET_OPTION_CONNECT_TIMEOUT,
                &connect_timeout as *const u32 as *const _,
                std::mem::size_of::<u32>() as u32,
            );
            InternetSetOptionW(
                session.0,
                INTERNET_OPTION_RECEIVE_TIMEOUT,
                &receive_timeout_ms as *const u32 as *const _,
                std::mem::size_of::<u32>() as u32,
            );
        }

        let url_w = wide(url);
        let hdr_w = wide(headers);
        let flags = INTERNET_FLAG_RELOAD | INTERNET_FLAG_NO_CACHE_WRITE | INTERNET_FLAG_SECURE;
        let h_url = unsafe {
            InternetOpenUrlW(
                session.0,
                url_w.as_ptr(),
                hdr_w.as_ptr(),
                (hdr_w.len().saturating_sub(1)) as u32,
                flags,
                0,
            )
        };
        if h_url.is_null() {
            return Err(CoreError::Integration(format!(
                "无法连接 GitHub（请检查网络或系统代理）：{}",
                std::io::Error::last_os_error()
            )));
        }
        let req = InetHandle(h_url);

        let mut status_code: u32 = 0;
        let mut status_len: u32 = std::mem::size_of::<u32>() as u32;
        unsafe {
            HttpQueryInfoW(
                req.0,
                HTTP_QUERY_STATUS_CODE | HTTP_QUERY_FLAG_NUMBER,
                &mut status_code as *mut u32 as *mut _,
                &mut status_len,
                std::ptr::null_mut(),
            );
        }

        let mut content_len: u32 = 0;
        let mut cl_len: u32 = std::mem::size_of::<u32>() as u32;
        let has_cl = unsafe {
            HttpQueryInfoW(
                req.0,
                HTTP_QUERY_CONTENT_LENGTH | HTTP_QUERY_FLAG_NUMBER,
                &mut content_len as *mut u32 as *mut _,
                &mut cl_len,
                std::ptr::null_mut(),
            )
        };
        let total = if has_cl != 0 { content_len as u64 } else { 0 };

        Ok((session, req, status_code, total))
    }

    pub fn http_get_bytes(url: &str, headers: &str) -> Result<(u32, Vec<u8>)> {
        let (_session, req, status, _total) = open_url(url, headers, 15_000)?;
        let mut out = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            let mut read: u32 = 0;
            let ok = unsafe {
                InternetReadFile(req.0, buf.as_mut_ptr() as *mut _, buf.len() as u32, &mut read)
            };
            if ok == 0 {
                return Err(CoreError::Io(std::io::Error::last_os_error()));
            }
            if read == 0 {
                break;
            }
            out.extend_from_slice(&buf[..read as usize]);
            if out.len() > 2 * 1024 * 1024 {
                break;
            }
        }
        Ok((status, out))
    }

    pub fn http_download_to_file<F>(
        url: &str,
        headers: &str,
        dest: &Path,
        expected_total: u64,
        mut on_chunk: F,
    ) -> Result<u64>
    where
        F: FnMut(u64, u64),
    {
        let (_session, req, status, header_total) = open_url(url, headers, 60_000)?;
        if status != 200 {
            return Err(CoreError::Integration(format!(
                "下载安装包失败（HTTP {status}）"
            )));
        }
        let total = if expected_total > 0 {
            expected_total
        } else {
            header_total
        };

        let mut file = File::create(dest)?;
        let mut buf = [0u8; 32768];
        let mut downloaded: u64 = 0;
        let mut last_reported: u64 = 0;

        loop {
            let mut read: u32 = 0;
            let ok = unsafe {
                InternetReadFile(req.0, buf.as_mut_ptr() as *mut _, buf.len() as u32, &mut read)
            };
            if ok == 0 {
                return Err(CoreError::Io(std::io::Error::last_os_error()));
            }
            if read == 0 {
                break;
            }
            file.write_all(&buf[..read as usize])?;
            downloaded += read as u64;
            if downloaded.saturating_sub(last_reported) >= 65536 || (total > 0 && downloaded >= total) {
                last_reported = downloaded;
                on_chunk(downloaded, total);
            }
        }
        file.flush()?;
        Ok(downloaded)
    }
}

#[cfg(not(windows))]
mod wininet_http {
    use super::*;
    pub fn http_get_bytes(_url: &str, _headers: &str) -> Result<(u32, Vec<u8>)> {
        Err(CoreError::Integration("当前仅支持 Windows 自动更新".into()))
    }
    pub fn http_download_to_file<F>(
        _url: &str,
        _headers: &str,
        _dest: &Path,
        _expected_total: u64,
        _on_chunk: F,
    ) -> Result<u64>
    where
        F: FnMut(u64, u64),
    {
        Err(CoreError::Integration("当前仅支持 Windows 自动更新".into()))
    }
}

use wininet_http::{http_download_to_file, http_get_bytes};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_and_asset_selection() {
        assert_eq!(compare_semver("0.2.0", "0.1.0"), Ordering::Greater);
        assert_eq!(compare_semver("v0.1.10", "0.1.2"), Ordering::Greater);
        assert_eq!(compare_semver("1.0.0", "0.9.9"), Ordering::Greater);
        assert_eq!(compare_semver("0.1.0", "0.1.0"), Ordering::Equal);
        assert_eq!(compare_semver("0.2.0", "0.2.0-beta.1"), Ordering::Greater);
        assert_eq!(compare_semver("0.1.0", "0.2.0"), Ordering::Less);

        let release = GhRelease {
            tag_name: "v0.2.0".into(),
            name: Some("EasyTodo v0.2.0".into()),
            body: Some("优化任务栏交互".into()),
            html_url: Some("https://github.com/drydraft/easytodo/releases/tag/v0.2.0".into()),
            published_at: Some("2026-12-12T00:00:00Z".into()),
            assets: vec![
                GhAsset {
                    name: "easytodo-mcp.exe".into(),
                    browser_download_url: "https://example.com/mcp.exe".into(),
                    size: 1300000,
                },
                GhAsset {
                    name: "EasyTodo_0.2.0_x64-setup.exe".into(),
                    browser_download_url: "https://example.com/EasyTodo_0.2.0_x64-setup.exe".into(),
                    size: 2400000,
                },
            ],
        };
        let info = parse_release_info("0.1.0", release);
        assert!(info.has_update);
        assert_eq!(info.latest_version, "0.2.0");
        assert_eq!(
            info.asset_name.as_deref(),
            Some("EasyTodo_0.2.0_x64-setup.exe")
        );
    }
}

use crate::error::{CoreError, Result};
use crate::model::IpcEvent;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

pub fn default_pipe_name() -> String {
    if let Ok(custom) = std::env::var("EASYTODO_IPC_PIPE") {
        if !custom.trim().is_empty() {
            return custom;
        }
    }
    let raw_user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "default".into());
    let sanitized: String = raw_user
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!(r"\\.\pipe\easytodo-ipc-{sanitized}")
}

/// Non-blocking IPC event push (<= 150ms). Returns Ok(true) if delivered to a running desktop app,
/// Ok(false) if no desktop app is currently listening.
pub fn notify_desktop(event: &IpcEvent) -> Result<bool> {
    notify_pipe(&default_pipe_name(), event)
}

#[cfg(windows)]
pub fn notify_pipe(pipe_name: &str, event: &IpcEvent) -> Result<bool> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, ERROR_SEM_TIMEOUT,
        GENERIC_WRITE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, WriteFile, FILE_ATTRIBUTE_NORMAL, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Pipes::WaitNamedPipeW;

    let mut payload = serde_json::to_vec(event)?;
    payload.push(b'\n');

    let wide: Vec<u16> = OsStr::new(pipe_name)
        .encode_wide()
        .chain(Some(0))
        .collect();

    let open_pipe = || unsafe {
        CreateFileW(
            wide.as_ptr(),
            GENERIC_WRITE,
            0,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };

    let mut handle = open_pipe();
    if handle == INVALID_HANDLE_VALUE {
        let err = unsafe { GetLastError() };
        if err == ERROR_FILE_NOT_FOUND {
            return Ok(false);
        }
        if err == ERROR_PIPE_BUSY {
            let waited = unsafe { WaitNamedPipeW(wide.as_ptr(), 150) };
            if waited == 0 {
                let werr = unsafe { GetLastError() };
                if werr == ERROR_SEM_TIMEOUT || werr == ERROR_FILE_NOT_FOUND {
                    return Ok(false);
                }
                return Ok(false);
            }
            handle = open_pipe();
            if handle == INVALID_HANDLE_VALUE {
                return Ok(false);
            }
        } else {
            return Ok(false);
        }
    }

    let mut written: u32 = 0;
    let ok = unsafe {
        WriteFile(
            handle,
            payload.as_ptr(),
            payload.len() as u32,
            &mut written,
            std::ptr::null_mut(),
        )
    };
    unsafe {
        CloseHandle(handle);
    }
    Ok(ok != 0 && written as usize == payload.len())
}

#[cfg(not(windows))]
pub fn notify_pipe(_pipe_name: &str, _event: &IpcEvent) -> Result<bool> {
    Ok(false)
}

pub struct IpcServerHandle {
    stop: Arc<AtomicBool>,
    pipe_name: String,
    join: Option<thread::JoinHandle<()>>,
}

impl IpcServerHandle {
    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = notify_pipe(
            &self.pipe_name,
            &IpcEvent {
                event_type: "__shutdown__".into(),
                todo_ids: vec![],
                summary: String::new(),
                reason: None,
                project: None,
                source: None,
                count: 0,
            },
        );
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

/// Start a Windows Named Pipe server on a background thread and invoke `on_event` for each incoming event.
#[cfg(windows)]
pub fn start_server<F>(pipe_name: String, on_event: F) -> Result<IpcServerHandle>
where
    F: Fn(IpcEvent) + Send + 'static,
{
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, PIPE_ACCESS_INBOUND};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
        PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };

    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = stop.clone();
    let pipe_bg = pipe_name.clone();

    let join = thread::Builder::new()
        .name("easytodo-ipc-server".into())
        .spawn(move || {
            let wide: Vec<u16> = OsStr::new(&pipe_bg)
                .encode_wide()
                .chain(Some(0))
                .collect();

            while !stop_bg.load(Ordering::SeqCst) {
                let handle = unsafe {
                    CreateNamedPipeW(
                        wide.as_ptr(),
                        PIPE_ACCESS_INBOUND,
                        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                        PIPE_UNLIMITED_INSTANCES,
                        4096,
                        8192,
                        150,
                        std::ptr::null(),
                    )
                };
                if handle == INVALID_HANDLE_VALUE {
                    thread::sleep(std::time::Duration::from_millis(250));
                    continue;
                }

                let connected = unsafe { ConnectNamedPipe(handle, std::ptr::null_mut()) };
                let ok = connected != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                if ok {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 2048];
                    loop {
                        let mut read_bytes: u32 = 0;
                        let r = unsafe {
                            ReadFile(
                                handle,
                                chunk.as_mut_ptr(),
                                chunk.len() as u32,
                                &mut read_bytes,
                                std::ptr::null_mut(),
                            )
                        };
                        if r == 0 || read_bytes == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..read_bytes as usize]);
                        if buf.len() > 64 * 1024 {
                            break;
                        }
                    }
                    unsafe {
                        DisconnectNamedPipe(handle);
                    }
                    if let Ok(text) = std::str::from_utf8(&buf) {
                        for line in text.lines() {
                            let trimmed = line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            if let Ok(ev) = serde_json::from_str::<IpcEvent>(trimmed) {
                                if ev.event_type == "__shutdown__" {
                                    stop_bg.store(true, Ordering::SeqCst);
                                    break;
                                }
                                on_event(ev);
                            }
                        }
                    }
                }
                unsafe {
                    CloseHandle(handle);
                }
            }
        })
        .map_err(CoreError::Io)?;

    // Brief yield so pipe instance is created before first client connect in tests
    thread::sleep(std::time::Duration::from_millis(20));

    Ok(IpcServerHandle {
        stop,
        pipe_name,
        join: Some(join),
    })
}

#[cfg(not(windows))]
pub fn start_server<F>(_pipe_name: String, _on_event: F) -> Result<IpcServerHandle>
where
    F: Fn(IpcEvent) + Send + 'static,
{
    Ok(IpcServerHandle {
        stop: Arc::new(AtomicBool::new(false)),
        pipe_name: String::new(),
        join: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    #[cfg(windows)]
    fn named_pipe_roundtrip() {
        let pipe = format!(r"\\.\pipe\easytodo-test-{}", ulid::Ulid::new());
        let (tx, rx) = mpsc::channel();
        let server = start_server(pipe.clone(), move |ev| {
            let _ = tx.send(ev);
        })
        .unwrap();

        let sent = notify_pipe(
            &pipe,
            &IpcEvent {
                event_type: "todo_completed".into(),
                todo_ids: vec!["01TEST".into()],
                summary: "修复超时".into(),
                reason: Some("已完成单测".into()),
                project: Some("work-api".into()),
                source: Some("codex".into()),
                count: 1,
            },
        )
        .unwrap();
        assert!(sent);

        let received = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(received.event_type, "todo_completed");
        assert_eq!(received.summary, "修复超时");
        server.stop();
    }
}

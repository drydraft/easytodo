use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl ScreenRect {
    pub fn width(&self) -> i32 {
        (self.right - self.left).max(0)
    }

    pub fn height(&self) -> i32 {
        (self.bottom - self.top).max(0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TaskbarGeometry {
    pub shell_rect: ScreenRect,
    pub tray_rect: ScreenRect,
    pub work_area: ScreenRect,
    pub taskbar_light: bool,
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW, HKEY,
        HKEY_CURRENT_USER, KEY_SET_VALUE, REG_SZ, RRF_RT_REG_DWORD,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, GetWindowLongPtrW, GetWindowRect, SetWindowLongPtrW,
        SetWindowPos, SystemParametersInfoW, GWL_EXSTYLE, HWND_TOPMOST, SPI_GETWORKAREA,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_APPWINDOW,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn rect_to_screen(r: RECT) -> ScreenRect {
        ScreenRect {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
        }
    }

    pub fn apply_non_activating_tool_window(hwnd_raw: isize) {
        let hwnd = hwnd_raw as HWND;
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let next = (ex
                | WS_EX_TOOLWINDOW as isize
                | WS_EX_TOPMOST as isize
                | WS_EX_NOACTIVATE as isize)
                & !(WS_EX_APPWINDOW as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    pub fn apply_rounded_window(hwnd_raw: isize) {
        let hwnd = hwnd_raw as HWND;
        let pref = DWMWCP_ROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                &pref as *const _ as *const _,
                std::mem::size_of_val(&pref) as u32,
            );
        }
    }

    pub fn is_taskbar_light() -> bool {
        let subkey = wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
        let val_name = wide("SystemUsesLightTheme");
        let mut data: u32 = 0;
        let mut size: u32 = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                val_name.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                &mut data as *mut u32 as *mut _,
                &mut size,
            )
        };
        if status == 0 {
            data != 0
        } else {
            false
        }
    }

    pub fn query_work_area() -> ScreenRect {
        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        unsafe {
            SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut rc as *mut RECT as *mut _, 0);
        }
        rect_to_screen(rc)
    }

    pub fn query_taskbar_geometry() -> Option<TaskbarGeometry> {
        let shell_cls = wide("Shell_TrayWnd");
        let tray_cls = wide("TrayNotifyWnd");
        let shell = unsafe { FindWindowW(shell_cls.as_ptr(), std::ptr::null()) };
        if shell.is_null() {
            return None;
        }
        let mut shell_rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if unsafe { GetWindowRect(shell, &mut shell_rc) } == 0 {
            return None;
        }

        let tray = unsafe {
            FindWindowExW(
                shell,
                std::ptr::null_mut(),
                tray_cls.as_ptr(),
                std::ptr::null(),
            )
        };
        let mut tray_rc = shell_rc;
        if !tray.is_null() {
            let _ = unsafe { GetWindowRect(tray, &mut tray_rc) };
        } else {
            tray_rc.left = (shell_rc.right - 220).max(shell_rc.left);
        }

        Some(TaskbarGeometry {
            shell_rect: rect_to_screen(shell_rc),
            tray_rect: rect_to_screen(tray_rc),
            work_area: query_work_area(),
            taskbar_light: is_taskbar_light(),
        })
    }

    /// Position the transparent taskbar todo strip immediately to the left of TrayNotifyWnd.
    /// Uses physical screen pixels directly for crisp DPI-accurate alignment.
    pub fn position_taskbar_strip(hwnd_raw: isize, scale_factor: f64) -> Option<TaskbarGeometry> {
        let geo = query_taskbar_geometry()?;
        let shell_h = geo.shell_rect.height();
        if shell_h <= 0 || geo.shell_rect.width() <= 0 {
            return Some(geo);
        }

        // Only dock automatically when taskbar is horizontal (bottom or top)
        if geo.shell_rect.width() < geo.shell_rect.height() {
            return Some(geo);
        }

        let desired_w = (268.0 * scale_factor).round() as i32;
        let max_avail = (geo.tray_rect.left - geo.shell_rect.left - (140.0 * scale_factor) as i32)
            .clamp((160.0 * scale_factor) as i32, desired_w);
        let strip_w = desired_w.min(max_avail);
        let pad_v = (4.0 * scale_factor).round() as i32;
        let strip_h = (shell_h - pad_v * 2).max(28);
        let gap_right = (6.0 * scale_factor).round() as i32;

        let x = (geo.tray_rect.left - strip_w - gap_right).max(geo.shell_rect.left + 8);
        let y = geo.shell_rect.top + (shell_h - strip_h) / 2;

        let hwnd = hwnd_raw as HWND;
        unsafe {
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                x,
                y,
                strip_w,
                strip_h,
                SWP_NOACTIVATE,
            );
        }
        Some(geo)
    }

    pub fn position_popover_above_tray(hwnd_raw: isize, scale_factor: f64, width_logical: f64, height_logical: f64) {
        let wa = query_work_area();
        let w = (width_logical * scale_factor).round() as i32;
        let h = (height_logical * scale_factor).round() as i32;
        let margin_x = (12.0 * scale_factor).round() as i32;
        let margin_y = (10.0 * scale_factor).round() as i32;

        let x = (wa.right - w - margin_x).max(wa.left + margin_x);
        let y = (wa.bottom - h - margin_y).max(wa.top + margin_y);

        let hwnd = hwnd_raw as HWND;
        unsafe {
            SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, 0);
        }
    }

    pub fn position_toast_bottom_right(hwnd_raw: isize, scale_factor: f64, width_logical: f64, height_logical: f64) {
        let wa = query_work_area();
        let w = (width_logical * scale_factor).round() as i32;
        let h = (height_logical * scale_factor).round() as i32;
        let margin = (14.0 * scale_factor).round() as i32;

        let x = (wa.right - w - margin).max(wa.left + margin);
        let y = (wa.bottom - h - margin).max(wa.top + margin);

        let hwnd = hwnd_raw as HWND;
        unsafe {
            SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE);
        }
    }

    pub fn set_autostart(enabled: bool) -> Result<(), String> {
        let run_key = wide(r"Software\Microsoft\Windows\CurrentVersion\Run");
        let val_name = wide("EasyTodo");
        let mut hkey: HKEY = std::ptr::null_mut();
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                run_key.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if status != 0 {
            return Err(format!("打开注册表启动项失败: code {status}"));
        }

        let res = if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let cmd = format!("\"{}\" --silent", exe.to_string_lossy());
            let cmd_w = wide(&cmd);
            let bytes = cmd_w.len() * std::mem::size_of::<u16>();
            let st = unsafe {
                RegSetValueExW(
                    hkey,
                    val_name.as_ptr(),
                    0,
                    REG_SZ,
                    cmd_w.as_ptr() as *const u8,
                    bytes as u32,
                )
            };
            if st == 0 {
                Ok(())
            } else {
                Err(format!("写入开机自启失败: code {st}"))
            }
        } else {
            let _ = unsafe { RegDeleteValueW(hkey, val_name.as_ptr()) };
            Ok(())
        };

        unsafe {
            RegCloseKey(hkey);
        }
        res
    }

    pub fn open_in_explorer(path: &Path) -> Result<(), String> {
        let _ = std::fs::create_dir_all(path);
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn apply_non_activating_tool_window(_hwnd_raw: isize) {}
    pub fn apply_rounded_window(_hwnd_raw: isize) {}
    pub fn is_taskbar_light() -> bool { false }
    pub fn query_taskbar_geometry() -> Option<TaskbarGeometry> { None }
    pub fn position_taskbar_strip(_hwnd_raw: isize, _scale_factor: f64) -> Option<TaskbarGeometry> { None }
    pub fn position_popover_above_tray(_hwnd_raw: isize, _scale_factor: f64, _w: f64, _h: f64) {}
    pub fn position_toast_bottom_right(_hwnd_raw: isize, _scale_factor: f64, _w: f64, _h: f64) {}
    pub fn set_autostart(_enabled: bool) -> Result<(), String> { Ok(()) }
    pub fn open_in_explorer(_path: &Path) -> Result<(), String> { Ok(()) }
}

pub use imp::*;

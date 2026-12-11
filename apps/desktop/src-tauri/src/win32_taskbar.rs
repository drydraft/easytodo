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

#[cfg(windows)]
mod imp {
    use super::*;
    use std::cell::Cell;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW, HKEY,
        HKEY_CURRENT_USER, KEY_SET_VALUE, REG_SZ, RRF_RT_REG_DWORD,
    };
    use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, GetClassNameW, GetDesktopWindow, GetForegroundWindow,
        GetShellWindow, GetWindow, GetWindowLongPtrW, GetWindowRect, IsWindow, IsWindowVisible,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, SystemParametersInfoW, EVENT_OBJECT_REORDER,
        EVENT_SYSTEM_CAPTUREEND, EVENT_SYSTEM_CAPTURESTART, EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE,
        GWL_STYLE, GW_HWNDNEXT, HWND_TOPMOST, SPI_GETWORKAREA, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE,
        WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_VISIBLE,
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

    fn primary_taskbar() -> HWND {
        unsafe { FindWindowW(wide("Shell_TrayWnd").as_ptr(), std::ptr::null()) }
    }

    fn taskbar_strip_rect(shell: HWND, scale_factor: f64, width_logical: f64) -> Option<ScreenRect> {
        let tray_cls = wide("TrayNotifyWnd");
        if shell.is_null() || unsafe { IsWindowVisible(shell) } == 0 {
            return None;
        }
        let mut shell_rect = unsafe { std::mem::zeroed() };
        if unsafe { GetWindowRect(shell, &mut shell_rect) } == 0 {
            return None;
        }
        let shell_rect = rect_to_screen(shell_rect);
        if shell_rect.height() < (24.0 * scale_factor).round() as i32
            || shell_rect.width() <= shell_rect.height()
        {
            return None;
        }

        let monitor = unsafe { MonitorFromWindow(shell, MONITOR_DEFAULTTONULL) };
        let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if monitor.is_null() || unsafe { GetMonitorInfoW(monitor, &mut info) } == 0 {
            return None;
        }
        let screen = rect_to_screen(info.rcMonitor);
        if shell_rect.top < screen.top || shell_rect.bottom > screen.bottom {
            // Explorer moves an auto-hidden taskbar beyond the monitor edge.
            return None;
        }
        if is_fullscreen_on_monitor(shell, monitor, screen) {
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
        let mut tray_rect = unsafe { std::mem::zeroed::<RECT>() };
        let tray_left = if !tray.is_null() && unsafe { GetWindowRect(tray, &mut tray_rect) } != 0 {
            tray_rect.left.min(shell_rect.right)
        } else {
            shell_rect.right - (220.0 * scale_factor).round() as i32
        };

        let gap_right = (6.0 * scale_factor).round() as i32;
        let reserved_left = (120.0 * scale_factor).round() as i32;
        let right = tray_left - gap_right;
        let clamped_logical = width_logical.clamp(112.0, 420.0);
        let width = ((clamped_logical * scale_factor).round() as i32)
            .min(right - shell_rect.left - reserved_left);
        if width < (100.0 * scale_factor).round() as i32 {
            return None;
        }

        let pad = (4.0 * scale_factor).round() as i32;
        let height = (shell_rect.height() - 2 * pad)
            .max((28.0 * scale_factor).round() as i32)
            .min(shell_rect.height());
        let top = shell_rect.top + (shell_rect.height() - height) / 2;
        Some(ScreenRect {
            left: right - width,
            top,
            right,
            bottom: top + height,
        })
    }

    fn window_class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if len <= 0 {
            String::new()
        } else {
            String::from_utf16_lossy(&buf[..len as usize])
        }
    }

    fn is_fullscreen_on_monitor(
        shell: HWND,
        monitor: windows_sys::Win32::Graphics::Gdi::HMONITOR,
        screen: ScreenRect,
    ) -> bool {
        let fg = unsafe { GetForegroundWindow() };
        if fg.is_null()
            || fg == shell
            || fg == unsafe { GetDesktopWindow() }
            || fg == unsafe { GetShellWindow() }
        {
            return false;
        }
        let is_own_window = ORDER_WATCH
            .try_with(|w| {
                fg == w.strip.get() || fg == w.popover.get() || fg == w.toast.get()
            })
            .unwrap_or(false);
        if is_own_window {
            return false;
        }
        if unsafe { IsWindowVisible(fg) } == 0
            || (unsafe { GetWindowLongPtrW(fg, GWL_STYLE) } & WS_VISIBLE as isize) == 0
        {
            return false;
        }
        let cls = window_class_name(fg);
        if matches!(
            cls.as_str(),
            "Progman"
                | "WorkerW"
                | "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "TopLevelWindowForOverflowXamlIsland"
                | "NotifyIconOverflowWindow"
                | "Windows.UI.Core.CoreWindow"
                | "XamlExplorerHostIslandWindow"
        ) {
            return false;
        }
        if unsafe { MonitorFromWindow(fg, MONITOR_DEFAULTTONULL) } != monitor {
            return false;
        }
        let mut rc = unsafe { std::mem::zeroed::<RECT>() };
        if unsafe { GetWindowRect(fg, &mut rc) } == 0 {
            return false;
        }
        rc.left <= screen.left
            && rc.top <= screen.top
            && rc.right >= screen.right
            && rc.bottom >= screen.bottom
    }

    fn is_window_above(upper: HWND, lower: HWND) -> bool {
        if upper.is_null() || lower.is_null() || upper == lower {
            return false;
        }
        unsafe {
            let ex = GetWindowLongPtrW(upper, GWL_EXSTYLE);
            if (ex & WS_EX_TOPMOST as isize) == 0 {
                return false;
            }
            let mut cur = GetWindow(upper, GW_HWNDNEXT);
            for _ in 0..512 {
                if cur.is_null() {
                    return false;
                }
                if cur == lower {
                    return true;
                }
                cur = GetWindow(cur, GW_HWNDNEXT);
            }
        }
        false
    }

    fn raise_overlays_above_strip() {
        let _ = ORDER_WATCH.try_with(|watch| {
            for overlay in [watch.popover.get(), watch.toast.get()] {
                unsafe {
                    if !overlay.is_null()
                        && IsWindow(overlay) != 0
                        && IsWindowVisible(overlay) != 0
                    {
                        SetWindowPos(
                            overlay,
                            HWND_TOPMOST,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                        );
                    }
                }
            }
        });
    }

    struct TaskbarOrderWatch {
        strip: Cell<HWND>,
        popover: Cell<HWND>,
        toast: Cell<HWND>,
        hooks: [HWINEVENTHOOK; 4],
    }

    impl Drop for TaskbarOrderWatch {
        fn drop(&mut self) {
            for hook in self.hooks {
                if !hook.is_null() {
                    unsafe { UnhookWinEvent(hook) };
                }
            }
        }
    }

    // Out-of-context events are delivered on the installing UI thread.
    thread_local! {
        static ORDER_WATCH: TaskbarOrderWatch = TaskbarOrderWatch {
            strip: Cell::new(std::ptr::null_mut()),
            popover: Cell::new(std::ptr::null_mut()),
            toast: Cell::new(std::ptr::null_mut()),
            hooks: [
                EVENT_SYSTEM_FOREGROUND,
                EVENT_OBJECT_REORDER,
                EVENT_SYSTEM_CAPTURESTART,
                EVENT_SYSTEM_CAPTUREEND,
            ]
            .map(|event| unsafe {
                SetWinEventHook(
                    event,
                    event,
                    std::ptr::null_mut(),
                    Some(on_shell_order_change),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                )
            }),
        };
    }

    pub fn watch_taskbar_order(
        strip_hwnd: isize,
        popover_hwnd: Option<isize>,
        toast_hwnd: Option<isize>,
    ) {
        ORDER_WATCH.with(|watch| {
            watch.strip.set(strip_hwnd as HWND);
            if let Some(h) = popover_hwnd {
                watch.popover.set(h as HWND);
            }
            if let Some(h) = toast_hwnd {
                watch.toast.set(h as HWND);
            }
        });
    }

    unsafe extern "system" fn on_shell_order_change(
        _: HWINEVENTHOOK,
        event: u32,
        changed: HWND,
        _: i32,
        _: i32,
        _: u32,
        _: u32,
    ) {
        let shell = primary_taskbar();
        // Ignore reordering of unrelated child controls; keep desktop & taskbar reorders.
        if event == EVENT_OBJECT_REORDER
            && !changed.is_null()
            && changed != GetDesktopWindow()
            && changed != shell
        {
            return;
        }
        let Ok(strip) = ORDER_WATCH.try_with(|watch| watch.strip.get()) else {
            return;
        };
        if strip.is_null() || IsWindowVisible(strip) == 0 {
            return;
        }
        if !shell.is_null() && IsWindowVisible(shell) != 0 && !is_window_above(strip, shell) {
            SetWindowPos(
                strip,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
            raise_overlays_above_strip();
        }
    }

    pub fn sync_taskbar_strip(
        hwnd_raw: isize,
        scale_factor: f64,
        enabled: bool,
        width_logical: f64,
    ) {
        let hwnd = hwnd_raw as HWND;
        let visible = unsafe { IsWindowVisible(hwnd) } != 0;
        let shell = primary_taskbar();
        let bounds = if enabled {
            taskbar_strip_rect(shell, scale_factor, width_logical)
        } else {
            None
        };
        let Some(bounds) = bounds else {
            if visible {
                unsafe { ShowWindow(hwnd, SW_HIDE) };
            }
            return;
        };

        let mut current = unsafe { std::mem::zeroed() };
        let positioned = visible
            && unsafe { GetWindowRect(hwnd, &mut current) } != 0
            && rect_to_screen(current) == bounds;
        let needs_raise = !visible || !is_window_above(hwnd, shell);
        if positioned && !needs_raise {
            return;
        }

        let mut flags = SWP_NOACTIVATE | SWP_NOOWNERZORDER;
        if !visible {
            flags |= SWP_SHOWWINDOW;
        }
        if positioned {
            flags |= SWP_NOMOVE | SWP_NOSIZE;
        }
        if !needs_raise {
            flags |= SWP_NOZORDER;
        }
        unsafe {
            SetWindowPos(
                hwnd,
                if needs_raise {
                    HWND_TOPMOST
                } else {
                    std::ptr::null_mut()
                },
                bounds.left,
                bounds.top,
                bounds.width(),
                bounds.height(),
                flags,
            );
        }
        if needs_raise {
            raise_overlays_above_strip();
        }
    }

    pub fn position_popover_above_tray(hwnd_raw: isize, scale_factor: f64, width_logical: f64, height_logical: f64) {
        let wa = query_work_area();
        let w = (width_logical * scale_factor).round() as i32;
        let h = (height_logical * scale_factor).round() as i32;

        // Popover host includes transparent shadow padding (16px top/left, 12px right, 10px bottom),
        // so docking the host flush with work-area right/bottom keeps the visible 380px shell
        // positioned at the exact 12px right / 10px bottom margin above the taskbar.
        let x = (wa.right - w).max(wa.left);
        let y = (wa.bottom - h).max(wa.top);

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
    pub fn watch_taskbar_order(
        _strip_hwnd: isize,
        _popover_hwnd: Option<isize>,
        _toast_hwnd: Option<isize>,
    ) {
    }
    pub fn sync_taskbar_strip(
        _hwnd_raw: isize,
        _scale_factor: f64,
        _enabled: bool,
        _width_logical: f64,
    ) {
    }
    pub fn position_popover_above_tray(_hwnd_raw: isize, _scale_factor: f64, _w: f64, _h: f64) {}
    pub fn position_toast_bottom_right(_hwnd_raw: isize, _scale_factor: f64, _w: f64, _h: f64) {}
    pub fn set_autostart(_enabled: bool) -> Result<(), String> { Ok(()) }
    pub fn open_in_explorer(_path: &Path) -> Result<(), String> { Ok(()) }
}

pub use imp::*;

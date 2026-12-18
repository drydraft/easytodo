use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HitRectLogical {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// Computes whether the transparent popover window should ignore cursor events
/// (`WS_EX_TRANSPARENT` click-through) for the current cursor coordinates.
pub fn should_ignore_popover_cursor(
    win_rect: ScreenRect,
    scale_factor: f64,
    hit_rect: Option<HitRectLogical>,
    cursor: (i32, i32),
    pointer_locked: bool,
    mouse_btn_down: bool,
    currently_ignoring: bool,
) -> bool {
    if pointer_locked {
        return false;
    }
    if mouse_btn_down {
        return currently_ignoring;
    }
    if win_rect.width() <= 0 || win_rect.height() <= 0 {
        return false;
    }
    let Some(r) = hit_rect else {
        return false;
    };
    let s = if scale_factor > 0.0 && scale_factor.is_finite() {
        scale_factor
    } else {
        1.0
    };
    let phys_left = win_rect.left + (r.left * s).floor() as i32;
    let phys_top = win_rect.top + (r.top * s).floor() as i32;
    let phys_right = win_rect.left + (r.right * s).ceil() as i32;
    let phys_bottom = win_rect.top + (r.bottom * s).ceil() as i32;
    let (cx, cy) = cursor;
    let inside = cx >= phys_left && cx <= phys_right && cy >= phys_top && cy <= phys_bottom;
    !inside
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
mod xaml;

#[cfg(windows)]
mod imp {
    use super::*;
    use std::cell::Cell;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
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
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, GetClassNameW, GetCursorPos, GetDesktopWindow,
        GetForegroundWindow, GetShellWindow, GetWindow, GetWindowLongPtrW, GetWindowRect,
        IsHungAppWindow, IsWindow, IsWindowVisible, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        SystemParametersInfoW, EVENT_OBJECT_REORDER, EVENT_SYSTEM_CAPTUREEND,
        EVENT_SYSTEM_CAPTURESTART, EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, GWL_STYLE, GW_HWNDNEXT,
        HWND_TOPMOST, SPI_GETWORKAREA, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE,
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

    fn child(parent: HWND, class: &str) -> Option<HWND> {
        let hwnd = unsafe {
            FindWindowExW(
                parent,
                std::ptr::null_mut(),
                wide(class).as_ptr(),
                std::ptr::null(),
            )
        };
        (!hwnd.is_null()).then_some(hwnd)
    }

    fn rect(hwnd: HWND) -> Option<ScreenRect> {
        let mut rc = unsafe { std::mem::zeroed() };
        (unsafe { GetWindowRect(hwnd, &mut rc) } != 0).then(|| rect_to_screen(rc))
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    struct TaskBand {
        shell: HWND,
        rebar: HWND,
        host: HWND,
        list: HWND,
    }

    impl TaskBand {
        fn find(shell: HWND) -> Option<Self> {
            let rebar = child(shell, "ReBarWindow32")?;
            let host = child(rebar, "MSTaskSwWClass")?;
            let list = child(host, "MSTaskListWClass")?;
            Some(Self {
                shell,
                rebar,
                host,
                list,
            })
        }

        fn resize(self, width: i32, height: i32) -> bool {
            // Preserve Explorer's child coordinates, row height, activation and Z order.
            unsafe {
                IsHungAppWindow(self.host) == 0
                    && SetWindowPos(
                        self.host,
                        std::ptr::null_mut(),
                        0,
                        0,
                        width,
                        height,
                        SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOZORDER,
                    ) != 0
            }
        }
    }

    #[derive(Clone, Copy)]
    struct Reservation {
        band: TaskBand,
        original_width: i32,
        applied_width: i32,
    }

    thread_local! {
        static RESERVED: Cell<Option<Reservation>> = const { Cell::new(None) };
    }

    fn original_width(band: TaskBand, current: i32) -> i32 {
        // Explorer can reset the band when the notification area or monitor changes.
        // Only reuse our baseline if we still own the last size we set.
        RESERVED
            .get()
            .filter(|last| last.band == band && last.applied_width == current)
            .map_or(current, |last| last.original_width)
    }

    pub fn release_taskbar_space() {
        let Some(last) = RESERVED.take() else { return };
        let band = last.band;
        if primary_taskbar() != band.shell || TaskBand::find(band.shell) != Some(band) {
            return;
        }
        if let (Some(host), Some(rebar)) = (rect(band.host), rect(band.rebar)) {
            let width = last.original_width.min(rebar.right - host.left);
            if host.width() == last.applied_width
                && width > host.width()
                && !band.resize(width, host.height())
            {
                RESERVED.set(Some(last));
            }
        }
    }

    const MIN_STRIP_WIDTH: f64 = 112.0;
    const STRIP_MARGIN: f64 = 6.0;
    const MIN_ICON_WIDTH: f64 = 24.0;
    const ICON_MARGIN: f64 = 2.0;

    fn strip_in_gap(
        shell: ScreenRect,
        left: i32,
        end: i32,
        scale: f64,
        width_logical: f64,
    ) -> Option<ScreenRect> {
        let px = |logical: f64| (logical * scale).round() as i32;
        let right = end - px(STRIP_MARGIN);
        let width = px(width_logical.clamp(MIN_STRIP_WIDTH, 420.0)).min(right - left);
        if width < px(MIN_STRIP_WIDTH) {
            return None;
        }
        let height = (shell.height() - 2 * px(4.0))
            .max(px(28.0))
            .min(shell.height());
        let top = shell.top + (shell.height() - height) / 2;
        Some(ScreenRect {
            left: right - width,
            top,
            right,
            bottom: top + height,
        })
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    struct Placement {
        bounds: ScreenRect,
        floating: bool,
    }

    fn modern_placement(
        shell: ScreenRect,
        work: ScreenRect,
        gap: Option<(i32, i32)>,
        scale: f64,
        width_logical: f64,
    ) -> Option<Placement> {
        let px = |logical: f64| (logical * scale).round() as i32;
        if let Some((left, end)) = gap {
            if let Some(bounds) = strip_in_gap(shell, left, end, scale, width_logical) {
                return Some(Placement { bounds, floating: false });
            }
            let right = end - px(ICON_MARGIN);
            let width = (right - left).min(px(32.0));
            if width >= px(MIN_ICON_WIDTH) {
                let height = shell.height().min(px(36.0));
                let top = shell.top + (shell.height() - height) / 2;
                let bounds = ScreenRect { left: right - width, top, right, bottom: top + height };
                return Some(Placement { bounds, floating: false });
            }
        }

        // No verified space inside Explorer. Stay on the work-area side of the
        // bar even when auto-hide makes rcWork include the visible taskbar.
        let margin = px(6.0);
        let right = work.right - margin;
        let left = (right - px(width_logical.clamp(MIN_STRIP_WIDTH, 420.0))).max(work.left);
        let height = px(36.0);
        let top = if shell.top - work.top >= work.bottom - shell.bottom {
            work.bottom.min(shell.top) - margin - height
        } else {
            work.top.max(shell.bottom) + margin
        };
        let bounds = ScreenRect { left, top, right, bottom: top + height };
        (bounds.width() >= px(MIN_STRIP_WIDTH) && top >= work.top && bounds.bottom <= work.bottom)
            .then_some(Placement { bounds, floating: true })
    }

    fn reserve_classic(
        band: TaskBand,
        shell: ScreenRect,
        tray_left: i32,
        scale: f64,
        width_logical: f64,
    ) -> Option<ScreenRect> {
        let host = rect(band.host)?;
        let rebar = rect(band.rebar)?;
        if host.width() == 0
            || host.height() == 0
            || host.left < shell.left
            || host.top < shell.top
            || host.bottom > shell.bottom
        {
            return None;
        }
        let original = original_width(band, host.width());
        // Reserve inside the task band itself, leaving other toolbars untouched.
        let end = (host.left + original).min(rebar.right).min(tray_left);
        let strip = strip_in_gap(
            shell,
            host.left + (120.0 * scale).round() as i32,
            end,
            scale,
            width_logical,
        )?;
        let width = strip.left - host.left;
        if width != host.width() {
            if !band.resize(width, host.height()) {
                return None;
            }
            RESERVED.set(Some(Reservation {
                band,
                original_width: original,
                applied_width: width,
            }));
        }
        // A successful SetWindowPos alone doesn't prove Explorer reflowed its buttons.
        let actual = rect(band.host)?;
        let list = rect(band.list)?;
        (actual.right == strip.left && list.right <= strip.left && list.width() > 0)
            .then_some(strip)
    }

    fn classic_band(shell: HWND) -> Option<TaskBand> {
        // Windows 11 keeps compatibility HWNDs that may be visible but no
        // longer own the app buttons. Never resize them or skip UIA for them.
        if windows_version::OsVersion::current().build >= 22000 {
            return None;
        }
        let band = TaskBand::find(shell)?;
        if unsafe { IsWindowVisible(band.list) } == 0 {
            return None;
        }
        // A smaller XAML island (e.g. a widget) does not own the button band.
        if let Some(bridge) = child(shell, "Windows.UI.Composition.DesktopWindowContentBridge") {
            if unsafe { IsWindowVisible(bridge) } != 0
                && child(bridge, "Windows.UI.Input.InputSite.WindowClass").is_some()
            {
                let content = rect(bridge)?;
                let list = rect(band.list)?;
                if content.left <= list.left && content.right >= list.right {
                    return None;
                }
            }
        }
        Some(band)
    }

    // Called exclusively by the tracker thread. UI Automation may block or dispatch
    // messages while talking to Explorer, so never call it from Tauri's event loop.
    pub fn measure_xaml_taskbar(enabled: bool) {
        let shell = primary_taskbar();
        let target = if enabled && !shell.is_null() && classic_band(shell).is_none() {
            rect(shell).map(|bounds| (shell, bounds))
        } else {
            None
        };
        xaml::measure(target);
    }

    fn taskbar_strip_rect(
        shell: HWND,
        scale_factor: f64,
        width_logical: f64,
    ) -> Option<Placement> {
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

        let tray = child(shell, "TrayNotifyWnd").and_then(rect).filter(|tray| {
            tray.left > shell_rect.left && tray.left < shell_rect.right && tray.width() > 0
        });
        if let Some(band) = classic_band(shell) {
            return reserve_classic(band, shell_rect, tray?.left, scale_factor, width_logical)
                .map(|bounds| Placement { bounds, floating: false });
        }
        release_taskbar_space();
        let px = |logical: f64| (logical * scale_factor).round() as i32;
        let find_gap = |min| xaml::gap(shell, shell_rect, tray.map(|t| t.left), min);
        let gap = find_gap(px(MIN_STRIP_WIDTH) + px(STRIP_MARGIN))
            .or_else(|| find_gap(px(MIN_ICON_WIDTH) + px(ICON_MARGIN)));
        modern_placement(shell_rect, rect_to_screen(info.rcWork), gap, scale_factor, width_logical)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn crowded_tray_keeps_an_icon_then_moves_above_and_recovers() {
            let shell = ScreenRect { left: 0, top: 1032, right: 1920, bottom: 1080 };
            let work = ScreenRect { left: 0, top: 0, right: 1920, bottom: 1032 };
            let layout = |gap| modern_placement(shell, work, gap, 1.0, 188.).unwrap();
            let initial = layout(Some((1100, 1630)));
            assert_eq!(initial.bounds.width(), 188);
            assert!(!initial.floating);
            for (space, width) in [(118, 112), (117, 32), (54, 32), (26, 24)] {
                let shown = layout(Some((1630 - space, 1630)));
                assert_eq!(shown.bounds.width(), width);
                assert!(shown.bounds.left >= 1630 - space && shown.bounds.right < 1630);
                assert!(shown.bounds.top >= shell.top && !shown.floating);
            }
            for gap in [Some((1605, 1630)), None] {
                let shown = layout(gap);
                assert!(shown.floating);
                assert_eq!(shown.bounds.width(), 188);
                assert!(shown.bounds.bottom <= shell.top && shown.bounds.right <= work.right);
            }
            assert_eq!(layout(Some((1100, 1630))), initial);
        }

        #[test]
        fn fallback_respects_work_area_and_dpi_on_an_offset_monitor() {
            let shell = ScreenRect { left: -2560, top: -1440, right: 0, bottom: -1368 };
            let work = ScreenRect { left: -2560, top: -1368, right: -40, bottom: 0 };
            let layout = |gap| modern_placement(shell, work, gap, 1.5, 265.).unwrap();
            let icon = layout(Some((-339, -300)));
            assert_eq!(icon.bounds.width(), 36);
            assert_eq!(icon.bounds.left, -339);
            assert_eq!(icon.bounds.right, -303);
            let floating = layout(Some((-338, -300)));
            assert!(floating.floating);
            assert_eq!(floating.bounds.width(), 398);
            assert!(floating.bounds.top >= work.top && floating.bounds.right <= work.right);
        }

        #[test]
        fn shrink_hide_and_recover_without_changing_the_preference() {
            let shell = ScreenRect {
                left: -1920,
                top: 0,
                right: 0,
                bottom: 60,
            };
            for scale in [1.0, 1.25, 1.5, 2.0] {
                let right = -240 - (6.0_f64 * scale).round() as i32;
                let min_width = (112.0_f64 * scale).round() as i32;
                let layout = |buttons_end| strip_in_gap(shell, buttons_end, -240, scale, 188.);
                let initial = layout(-900).unwrap();
                assert_eq!(initial.width(), (188.0 * scale).round() as i32);
                assert_eq!(initial.right, right);
                assert_eq!(layout(right - min_width).unwrap().width(), min_width);
                assert_eq!(layout(right - min_width + 1), None);
                assert_eq!(layout(-900), Some(initial));
            }
        }

        #[test]
        #[ignore = "checks UI Automation against the local Explorer shell"]
        fn live_uia_query() {
            let _guard = xaml::SAMPLE_TEST.lock().unwrap();
            let shell = primary_taskbar();
            let bounds = rect(shell).unwrap();
            xaml::measure(Some((shell, bounds)));
            assert!(xaml::has_sample(shell, bounds));
            if classic_band(shell).is_none() {
                let tray = child(shell, "TrayNotifyWnd").and_then(rect).map(|t| t.left);
                println!("XAML taskbar gap {:?}", xaml::gap(shell, bounds, tray, 118));
            }
        }

        #[test]
        #[ignore = "briefly resizes the real Explorer task band on a classic Windows taskbar"]
        fn live_classic_reservation() {
            let shell = primary_taskbar();
            let band = classic_band(shell).expect("requires a classic taskbar");
            assert_ne!(unsafe { IsWindowVisible(band.list) }, 0);
            let measure = || (rect(band.host).unwrap(), rect(band.list).unwrap());
            let before = measure();
            let work_area = query_work_area();
            let tray = rect(child(shell, "TrayNotifyWnd").unwrap()).unwrap();
            let shell_rect = rect(shell).unwrap();
            // Never compete with a running copy's tracker for Explorer's band.
            let running =
                unsafe { FindWindowW(std::ptr::null(), wide("EasyTodo Taskbar").as_ptr()) };
            if !running.is_null() {
                assert_ne!(
                    unsafe { IsWindowVisible(running) }, 0,
                    "close the other copy before testing reservation"
                );
                let strip = rect(running).unwrap();
                println!("Read-only check of running copy: {before:?} {strip:?} {tray:?}");
                assert_eq!(before.0.right, strip.left);
                assert!(before.1.right <= strip.left && strip.right < tray.left);
                return;
            }
            struct Restore;
            impl Drop for Restore {
                fn drop(&mut self) {
                    release_taskbar_space();
                }
            }
            let guard = Restore;
            println!("Before: {before:?}");
            for width in [188.0, 188.0, 265.0, 112.0] {
                let strip = reserve_classic(band, shell_rect, tray.left, 1.0, width).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(50));
                let (host, list) = measure();
                println!("During: {host:?} {list:?} {strip:?}");
                assert_eq!(host.right, strip.left);
                assert!(list.right <= strip.left);
                assert_eq!(strip.right, before.0.right - 6);
                assert_eq!(query_work_area(), work_area);
            }
            drop(guard);
            println!("Restored: {:?}", measure());
            assert_eq!(measure(), before);
        }

        #[test]
        fn popover_hit_testing_passes_through_transparent_margins() {
            let win = ScreenRect { left: 1512, top: 474, right: 1920, bottom: 1040 };
            // 380x229 shell inside 408x566 transparent window (16px left, 12px right, 10px bottom padding)
            let shell = HitRectLogical { left: 15.0, top: 326.0, right: 397.0, bottom: 557.0 };

            // Top transparent area above compact shell -> click-through
            assert!(should_ignore_popover_cursor(win, 1.0, Some(shell), (1700, 520), false, false, false));
            // Left / right / bottom shadow padding outside shell -> click-through
            assert!(should_ignore_popover_cursor(win, 1.0, Some(shell), (1520, 850), false, false, false));
            assert!(should_ignore_popover_cursor(win, 1.0, Some(shell), (1914, 850), false, false, false));
            assert!(should_ignore_popover_cursor(win, 1.0, Some(shell), (1700, 1036), false, false, false));

            // Inside shell -> interactive
            assert!(!should_ignore_popover_cursor(win, 1.0, Some(shell), (1700, 850), false, false, true));

            // DPI scaling (1.5x)
            let win_hi = ScreenRect { left: 1000, top: 200, right: 1612, bottom: 1049 };
            assert!(should_ignore_popover_cursor(win_hi, 1.5, Some(shell), (1300, 680), false, false, false));
            assert!(!should_ignore_popover_cursor(win_hi, 1.5, Some(shell), (1300, 700), false, false, true));

            // Drag locks and mouse button state preservation
            assert!(!should_ignore_popover_cursor(win, 1.0, Some(shell), (1700, 520), true, false, false));
            assert!(!should_ignore_popover_cursor(win, 1.0, Some(shell), (1700, 520), false, true, false));
            assert!(should_ignore_popover_cursor(win, 1.0, Some(shell), (1700, 850), false, true, true));

            // Missing layout rect stays interactive
            assert!(!should_ignore_popover_cursor(win, 1.0, None, (1700, 520), false, false, false));
        }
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
    ) -> bool {
        let hwnd = hwnd_raw as HWND;
        let visible = unsafe { IsWindowVisible(hwnd) } != 0;
        let shell = primary_taskbar();
        let bounds = if enabled {
            taskbar_strip_rect(shell, scale_factor, width_logical)
        } else {
            None
        };
        let Some(Placement { bounds, floating }) = bounds else {
            if visible {
                unsafe { ShowWindow(hwnd, SW_HIDE) };
            }
            release_taskbar_space();
            return false;
        };

        let mut current = unsafe { std::mem::zeroed() };
        let positioned = visible
            && unsafe { GetWindowRect(hwnd, &mut current) } != 0
            && rect_to_screen(current) == bounds;
        let needs_raise = !visible || !is_window_above(hwnd, shell);
        if positioned && !needs_raise {
            return floating;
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
        let placed = unsafe {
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
            )
        };
        if placed == 0 {
            unsafe { ShowWindow(hwnd, SW_HIDE) };
            release_taskbar_space();
            return false;
        }
        if needs_raise {
            raise_overlays_above_strip();
        }
        floating
    }

    pub fn window_screen_rect(hwnd_raw: isize) -> Option<ScreenRect> {
        let hwnd = hwnd_raw as HWND;
        if hwnd.is_null() {
            return None;
        }
        rect(hwnd)
    }

    pub fn is_window_visible(hwnd_raw: isize) -> bool {
        let hwnd = hwnd_raw as HWND;
        !hwnd.is_null() && unsafe { IsWindowVisible(hwnd) } != 0
    }

    pub fn cursor_screen_pos() -> Option<(i32, i32)> {
        let mut pt = POINT { x: 0, y: 0 };
        (unsafe { GetCursorPos(&mut pt) } != 0).then_some((pt.x, pt.y))
    }

    pub fn is_pointer_button_down() -> bool {
        unsafe {
            ((GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0)
                || ((GetAsyncKeyState(VK_RBUTTON as i32) as u16 & 0x8000) != 0)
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
    ) -> bool {
        false
    }
    pub fn release_taskbar_space() {}
    pub fn measure_xaml_taskbar(_enabled: bool) {}
    pub fn window_screen_rect(_hwnd_raw: isize) -> Option<ScreenRect> { None }
    pub fn is_window_visible(_hwnd_raw: isize) -> bool { false }
    pub fn cursor_screen_pos() -> Option<(i32, i32)> { None }
    pub fn is_pointer_button_down() -> bool { false }
    pub fn position_popover_above_tray(_hwnd_raw: isize, _scale_factor: f64, _w: f64, _h: f64) {}
    pub fn position_toast_bottom_right(_hwnd_raw: isize, _scale_factor: f64, _w: f64, _h: f64) {}
    pub fn set_autostart(_enabled: bool) -> Result<(), String> { Ok(()) }
    pub fn open_in_explorer(_path: &Path) -> Result<(), String> { Ok(()) }
}

pub use imp::*;

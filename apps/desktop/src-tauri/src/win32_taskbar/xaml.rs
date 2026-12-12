//! Win11's XAML taskbar has no resizable HWND for its button strip. Measure
//! the real button and notification bounds in one cross-process UIA request.
use super::ScreenRect;
use std::cell::Cell;
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, TreeScope_Descendants, UIA_AutomationIdPropertyId,
    UIA_BoundingRectanglePropertyId, UIA_ButtonControlTypeId, UIA_ClassNamePropertyId,
    UIA_ControlTypePropertyId, UIA_IsOffscreenPropertyId,
};
use windows_sys::Win32::Foundation::HWND as RawHwnd;

struct Sample {
    shell: isize,
    bounds: ScreenRect,
    measured: Instant,
    occupancy: Occupancy,
}

static LATEST: Mutex<Option<Sample>> = Mutex::new(None);

#[cfg(test)]
pub(super) static SAMPLE_TEST: Mutex<()> = Mutex::new(());

#[cfg(test)]
pub(super) fn has_sample(shell: RawHwnd, bounds: ScreenRect) -> bool {
    LATEST
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|sample| sample.shell == shell as isize && sample.bounds == bounds)
}

pub(super) fn gap(
    shell: RawHwnd,
    bounds: ScreenRect,
    tray: Option<i32>,
    min_gap: i32,
) -> Option<(i32, i32)> {
    let data = LATEST.lock().ok()?;
    let sample = data.as_ref()?;
    if sample.shell != shell as isize
        || sample.bounds != bounds
        || sample.measured.elapsed() >= Duration::from_secs(1)
    {
        return None;
    }
    sample.occupancy.gap(tray, bounds.left, min_gap)
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

type Request = (isize, ScreenRect, mpsc::Sender<Option<Occupancy>>);

// UIA can stall while Explorer restarts. A single, bounded worker keeps the
// tracker responsive, and a late reply cannot satisfy a newer layout request.
thread_local! {
    static WORKER: Cell<Option<mpsc::SyncSender<Request>>> = const { Cell::new(None) };
}

fn start_worker() -> Option<mpsc::SyncSender<Request>> {
    let (send, recv) = mpsc::sync_channel::<Request>(1);
    std::thread::Builder::new()
        .name("easytodo-taskbar-uia".into())
        .spawn(move || unsafe {
            if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                return;
            }
            let _apartment = Apartment;
            let Ok(uia) = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) else {
                return;
            };
            for (shell, bounds, reply) in recv {
                let _ = reply.send(read_occupancy(&uia, HWND(shell as RawHwnd), bounds));
            }
        })
        .ok()?;
    Some(send)
}

pub(super) fn measure(target: Option<(RawHwnd, ScreenRect)>) {
    let sample = target.and_then(|(shell, bounds)| {
        let measured = Instant::now();
        // Retry a failed COM initialization or disconnected worker on the next
        // tick. A busy worker stays alive, with at most one queued request.
        let worker = WORKER.take().or_else(start_worker)?;
        let (reply, recv) = mpsc::channel();
        let sent = worker.try_send((shell as isize, bounds, reply));
        if !matches!(sent, Err(mpsc::TrySendError::Disconnected(_))) {
            WORKER.set(Some(worker));
        }
        sent.ok()?;
        // Leave room for the 350 ms tracker interval inside the 1 s sample TTL.
        let occupancy = recv.recv_timeout(Duration::from_millis(500)).ok()??;
        Some(Sample {
            shell: shell as isize,
            bounds,
            measured,
            occupancy,
        })
    });
    if let Ok(mut latest) = LATEST.lock() {
        *latest = sample;
    }
}

unsafe fn read_occupancy(uia: &IUIAutomation, hwnd: HWND, shell: ScreenRect) -> Option<Occupancy> {
    let root = uia.ElementFromHandle(hwnd).ok()?;
    let request = uia.CreateCacheRequest().ok()?;
    for property in [
        UIA_AutomationIdPropertyId,
        UIA_ClassNamePropertyId,
        UIA_ControlTypePropertyId,
        UIA_BoundingRectanglePropertyId,
        UIA_IsOffscreenPropertyId,
    ] {
        request.AddProperty(property).ok()?;
    }
    let condition = uia.CreateTrueCondition().ok()?;
    let elements = root
        .FindAllBuildCache(TreeScope_Descendants, &condition, &request)
        .ok()?;
    let mut occupancy = Occupancy::default();
    for i in 0..elements.Length().ok()? {
        let element = elements.GetElement(i).ok()?;
        if element
            .CachedIsOffscreen()
            .is_ok_and(|value| value.as_bool())
        {
            continue;
        }
        // Some providers omit optional metadata on decorative descendants.
        // A button without a name still blocks its entire rectangle.
        let id = element.CachedAutomationId().unwrap_or_default().to_string();
        let class = element.CachedClassName().unwrap_or_default().to_string();
        let button = element.CachedControlType().ok()? == UIA_ButtonControlTypeId;
        let Ok(rc) = element.CachedBoundingRectangle() else {
            if button || !id.is_empty() || class.starts_with("SystemTray.") {
                return None;
            }
            continue;
        };
        if rc.right <= rc.left
            || rc.bottom <= rc.top
            || rc.bottom <= shell.top
            || rc.top >= shell.bottom
            || rc.right <= shell.left
            || rc.left >= shell.right
        {
            continue;
        }
        occupancy.include(&id, &class, button, rc.left, rc.right);
    }
    Some(occupancy)
}

#[derive(Default)]
struct Occupancy {
    frame_end: Option<i32>,
    start: Option<(i32, i32)>,
    app_end: Option<i32>,
    buttons: Vec<(i32, i32)>,
    tray_start: Option<i32>,
}

impl Occupancy {
    fn include(&mut self, id: &str, class: &str, button: bool, left: i32, right: i32) {
        if matches!(id, "SystemTrayIcon" | "NotifyItemIcon")
            || (button && class.starts_with("SystemTray."))
        {
            self.tray_start = Some(self.tray_start.map_or(left, |x| x.min(left)));
        } else if id == "TaskbarFrameRepeater" {
            self.frame_end = Some(self.frame_end.map_or(right, |x| x.max(right)));
        } else if id == "StartButton" {
            self.start = Some((left, right));
        } else if class.starts_with("Taskbar.TaskListButton") || id.starts_with("Appid:") {
            self.app_end = Some(self.app_end.map_or(right, |x| x.max(right)));
            self.buttons.push((left, right));
        } else if button || id == "WidgetsButton" {
            self.buttons.push((left, right));
        }
    }

    fn gap(&self, tray: Option<i32>, shell_left: i32, min_gap: i32) -> Option<(i32, i32)> {
        let tray = self.tray_start.into_iter().chain(tray).min()?;
        // The repeater can stretch all the way to the tray. Prefer the actual
        // app controls, keeping the frame as a conservative fallback.
        let app_end = match (self.start, self.app_end, self.frame_end) {
            (Some((_, start_end)), Some(end), _) => start_end.max(end),
            (_, Some(end), Some(_)) => end,
            (start, None, Some(frame)) => frame.max(start.map_or(shell_left, |(_, end)| end)),
            _ => return None,
        };
        let mut buttons = self.buttons.clone();
        buttons.sort_unstable_by_key(|&(_, end)| std::cmp::Reverse(end));
        // Search from the tray inwards. Widgets, overflow and other buttons
        // can sit on either side of the gap, and their bounds may be nested.
        let find = |left: i32, mut right: i32| {
            for &(start, end) in &buttons {
                if end <= left {
                    break;
                }
                if start >= right {
                    continue;
                }
                if right - end >= min_gap {
                    return Some((end, right));
                }
                right = start;
            }
            (right - left >= min_gap).then_some((left, right))
        };
        find(app_end, tray).or_else(|| {
            let (start, _) = self.start?;
            self.app_end?;
            find(shell_left, start.min(tray))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_sample_recovers_then_rejects_another_shell_or_too_little_space() {
        let _guard = SAMPLE_TEST.lock().unwrap();
        let bounds = ScreenRect {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 60,
        };
        let shell = 1 as RawHwnd;
        let (send, recv) = mpsc::sync_channel::<Request>(1);
        WORKER.set(Some(send));
        let worker = std::thread::spawn(move || {
            let (_, _, reply) = recv.recv().unwrap();
            let mut occupied = Occupancy::default();
            occupied.include("StartButton", "", true, -1920, -1860);
            occupied.include("Appid:Editor", "", true, -448, -388);
            std::thread::sleep(Duration::from_millis(220));
            let _ = reply.send(Some(occupied));
        });
        measure(Some((shell, bounds)));
        worker.join().unwrap();
        assert_eq!(gap(shell, bounds, Some(-240), 148), Some((-388, -240)));
        assert_eq!(gap(shell, bounds, Some(-241), 148), None);
        assert_eq!(gap(2 as RawHwnd, bounds, Some(-240), 148), None);
        assert_eq!(
            gap(
                shell,
                ScreenRect {
                    bottom: 72,
                    ..bounds
                },
                Some(-240),
                148
            ),
            None
        );
        measure(None);
        assert_eq!(gap(shell, bounds, Some(-240), 148), None);
    }

    #[test]
    #[ignore = "requires a running Explorer for the retry"]
    fn live_retry_after_worker_disconnect() {
        let _guard = SAMPLE_TEST.lock().unwrap();
        let (send, recv) = mpsc::sync_channel::<Request>(1);
        drop(recv);
        WORKER.set(Some(send));
        let shell = unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::FindWindowW(
                windows::core::w!("Shell_TrayWnd").as_ptr(),
                std::ptr::null(),
            )
        };
        assert!(!shell.is_null());
        let bounds = ScreenRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        };
        measure(Some((shell, bounds)));
        measure(Some((shell, bounds)));
        assert!(has_sample(shell, bounds));
    }

    #[test]
    fn stretched_repeater_is_not_the_last_app_button() {
        let mut occupied = Occupancy::default();
        occupied.include("TaskbarFrameRepeater", "", false, 0, 1700);
        occupied.include("StartButton", "ToggleButton", true, 580, 628);
        occupied.include("", "Taskbar.TaskListButtonAutomationPeer", true, 1200, 1248);
        occupied.include("OverflowButton", "Button", true, 1248, 1296);
        occupied.include(
            "SystemTrayIcon",
            "SystemTray.NormalButton",
            true,
            1700,
            1732,
        );
        assert_eq!(occupied.gap(None, 0, 118), Some((1296, 1700)));
    }

    #[test]
    fn tray_layout_container_cannot_mask_real_tray_icons() {
        let mut occupied = Occupancy::default();
        occupied.include("StartButton", "ToggleButton", true, 0, 48);
        occupied.include("Appid:Editor", "", true, 740, 788);
        occupied.include("", "SystemTray.SystemTrayFrame", false, 0, 1920);
        occupied.include(
            "SystemTrayIcon",
            "SystemTray.NormalButton",
            true,
            1680,
            1712,
        );
        assert_eq!(occupied.gap(Some(1700), 0, 118), Some((788, 1680)));
    }

    #[test]
    fn shift_before_unlabelled_tray_button_instead_of_hiding() {
        let mut occupied = Occupancy::default();
        occupied.include("StartButton", "", true, 0, 48);
        occupied.include("Appid:Editor", "", true, 740, 788);
        occupied.include("", "Button", true, 1620, 1660);
        occupied.include("", "Button", true, 1660, 1700);
        assert_eq!(occupied.gap(Some(1700), 0, 118), Some((788, 1620)));
    }

    #[test]
    fn crowded_centered_taskbar_can_use_space_between_widgets_and_start() {
        let mut occupied = Occupancy::default();
        occupied.include("StartButton", "", true, 400, 448);
        occupied.include("Appid:Editor", "", true, 1580, 1628);
        occupied.include("WidgetsButton", "", true, 0, 160);
        assert_eq!(occupied.gap(Some(1650), 0, 118), Some((160, 400)));
        occupied.include("", "Button", true, 160, 300);
        assert_eq!(occupied.gap(Some(1650), 0, 118), None);
        assert_eq!(occupied.gap(Some(1810), 0, 118), Some((1628, 1810)));
    }

    #[test]
    fn centered_or_left_aligned_uses_real_buttons_and_earliest_tray_edge() {
        for start in [0, 580] {
            let mut occupied = Occupancy::default();
            occupied.include("TaskbarFrameRepeater", "", false, start, start + 750);
            occupied.include(
                "",
                "Taskbar.TaskListButtonAutomationPeer",
                true,
                start + 730,
                start + 766,
            );
            occupied.include("SystemTrayIcon", "", true, 1740, 1772);
            occupied.include("", "SystemTray.OmniButton", true, 1800, 1900);
            occupied.include("", "Button", true, 1880, 1895);
            assert_eq!(occupied.gap(Some(1756), 0, 118), Some((start + 766, 1740)));
            assert_eq!(occupied.gap(None, 0, 118), Some((start + 766, 1740)));
            assert_eq!(occupied.gap(Some(1700), 0, 118), Some((start + 766, 1700)));
        }
    }

    #[test]
    fn widgets_beside_tray_leave_space_after_left_aligned_apps() {
        let mut occupied = Occupancy::default();
        occupied.include("StartButton", "", true, 0, 48);
        occupied.include("Appid:Editor", "", true, 640, 690);
        occupied.include("WidgetsButton", "", true, 1350, 1500);
        occupied.include("", "Button", true, 1360, 1460);
        assert_eq!(occupied.gap(Some(1500), 0, 118), Some((690, 1350)));
    }

    #[test]
    fn fail_closed_on_missing_or_overlapping_controls() {
        let mut occupied = Occupancy::default();
        assert_eq!(occupied.gap(Some(1600), 0, 118), None);
        occupied.include("TaskbarFrameRepeater", "", false, 0, 1500);
        assert_eq!(occupied.gap(None, 0, 118), None);
        assert_eq!(occupied.gap(Some(1600), 0, 100), Some((1500, 1600)));
        occupied.include("", "Button", true, 1510, 1605);
        assert_eq!(occupied.gap(Some(1600), 0, 118), None);
    }

    #[test]
    fn handles_xaml_with_no_repeater_or_tray_window() {
        let mut occupied = Occupancy::default();
        occupied.include("StartButton", "", true, 590, 635);
        occupied.include("NotifyItemIcon", "NotifyIconView", true, 1650, 1690);
        occupied.include("", "Button", true, 1730, 1770);
        assert_eq!(occupied.gap(None, 0, 118), None);
        occupied.include("Appid:Test", "", true, 810, 855);
        occupied.include("WidgetsButton", "", true, 10, 70);
        assert_eq!(occupied.gap(None, 0, 118), Some((855, 1650)));
    }
}

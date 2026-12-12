//! Win11's XAML taskbar has no resizable HWND for its button strip. Measure
//! the real button and notification bounds in one cross-process UIA request.
use super::ScreenRect;
use std::cell::OnceCell;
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
pub(super) fn has_sample(shell: RawHwnd, bounds: ScreenRect) -> bool {
    LATEST
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|sample| sample.shell == shell as isize && sample.bounds == bounds)
}

pub(super) fn gap(shell: RawHwnd, bounds: ScreenRect, tray: Option<i32>) -> Option<(i32, i32)> {
    let data = LATEST.lock().ok()?;
    let sample = data.as_ref()?;
    if sample.shell != shell as isize
        || sample.bounds != bounds
        || sample.measured.elapsed() >= Duration::from_secs(1)
    {
        return None;
    }
    sample.occupancy.gap(tray)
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
    static WORKER: OnceCell<Option<mpsc::SyncSender<Request>>> = const { OnceCell::new() };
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
        let occupancy = WORKER.with(|slot| {
            let worker = slot.get_or_init(start_worker).as_ref()?;
            let (reply, recv) = mpsc::channel();
            worker.try_send((shell as isize, bounds, reply)).ok()?;
            recv.recv_timeout(Duration::from_millis(180)).ok()?
        })?;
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
        if element.CachedIsOffscreen().ok()?.as_bool() {
            continue;
        }
        let rc = element.CachedBoundingRectangle().ok()?;
        if rc.right <= rc.left
            || rc.bottom <= rc.top
            || rc.bottom <= shell.top
            || rc.top >= shell.bottom
            || rc.right <= shell.left
            || rc.left >= shell.right
        {
            continue;
        }
        occupancy.include(
            &element.CachedAutomationId().ok()?.to_string(),
            &element.CachedClassName().ok()?.to_string(),
            element.CachedControlType().ok()? == UIA_ButtonControlTypeId,
            rc.left,
            rc.right,
        );
    }
    Some(occupancy)
}

#[derive(Default)]
struct Occupancy {
    frame_end: Option<i32>,
    start_end: Option<i32>,
    app_end: Option<i32>,
    widgets: Option<(i32, i32)>,
    buttons: Vec<(i32, i32)>,
    tray_start: Option<i32>,
}

impl Occupancy {
    fn include(&mut self, id: &str, class: &str, button: bool, left: i32, right: i32) {
        if matches!(id, "SystemTrayIcon" | "NotifyItemIcon") || class.starts_with("SystemTray.") {
            self.tray_start = Some(self.tray_start.map_or(left, |x| x.min(left)));
        } else if id == "TaskbarFrameRepeater" {
            self.frame_end = Some(self.frame_end.map_or(right, |x| x.max(right)));
        } else if id == "StartButton" {
            self.start_end = Some(right);
        } else if class.starts_with("Taskbar.TaskListButton") || id.starts_with("Appid:") {
            self.app_end = Some(self.app_end.map_or(right, |x| x.max(right)));
        } else if id == "WidgetsButton" {
            self.widgets = Some((left, right));
        } else if button {
            self.buttons.push((left, right));
        }
    }

    fn gap(&self, tray: Option<i32>) -> Option<(i32, i32)> {
        let mut right = self.tray_start.into_iter().chain(tray).min()?;
        // Some builds expose individual app buttons but omit the repeater.
        // Require both a Start and an app anchor if the frame itself is absent.
        let mut left = self.frame_end.or(self.start_end.and(self.app_end))?;
        if let Some(app_end) = self.app_end {
            left = left.max(app_end);
        }
        if let Some(start_end) = self.start_end {
            left = left.max(start_end);
        }
        // With left-aligned apps, Windows may put Widgets against the tray.
        if let Some((start, end)) = self.widgets {
            if start >= left {
                right = right.min(start);
            } else {
                left = left.max(end);
            }
        }
        for &(start, end) in &self.buttons {
            if start < right {
                left = left.max(end);
            }
        }
        (left < right).then_some((left, right))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            assert_eq!(occupied.gap(Some(1756)), Some((start + 766, 1740)));
            assert_eq!(occupied.gap(None), Some((start + 766, 1740)));
            assert_eq!(occupied.gap(Some(1700)), Some((start + 766, 1700)));
        }
    }

    #[test]
    fn widgets_beside_tray_leave_space_after_left_aligned_apps() {
        let mut occupied = Occupancy::default();
        occupied.include("StartButton", "", true, 0, 48);
        occupied.include("Appid:Editor", "", true, 640, 690);
        occupied.include("WidgetsButton", "", true, 1350, 1500);
        occupied.include("", "Button", true, 1360, 1460);
        assert_eq!(occupied.gap(Some(1500)), Some((690, 1350)));
    }

    #[test]
    fn fail_closed_on_missing_or_overlapping_controls() {
        let mut occupied = Occupancy::default();
        assert_eq!(occupied.gap(Some(1600)), None);
        occupied.include("TaskbarFrameRepeater", "", false, 0, 1500);
        assert_eq!(occupied.gap(None), None);
        assert_eq!(occupied.gap(Some(1600)), Some((1500, 1600)));
        occupied.include("", "Button", true, 1510, 1605);
        assert_eq!(occupied.gap(Some(1600)), None);
    }

    #[test]
    fn handles_xaml_with_no_repeater_or_tray_window() {
        let mut occupied = Occupancy::default();
        occupied.include("StartButton", "", true, 590, 635);
        occupied.include("NotifyItemIcon", "NotifyIconView", true, 1650, 1690);
        occupied.include("", "Button", true, 1730, 1770);
        assert_eq!(occupied.gap(None), None);
        occupied.include("Appid:Test", "", true, 810, 855);
        occupied.include("WidgetsButton", "", true, 10, 70);
        assert_eq!(occupied.gap(None), Some((855, 1650)));
    }
}

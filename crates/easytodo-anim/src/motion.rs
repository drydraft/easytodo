//! 100% Rust Interruptible Multi-Slot FLIP Spring Engine, Pure-Compositor
//! Quick-Add Flight Morph Engine, and History Sheet / Overlay Spring Engine.

use crate::math::{clamp, clamp01, ease_out_cubic, Spring1D};

pub const MAX_FLIP_SLOTS: usize = 64;
/// Output stride per FLIP slot: `[x, y, active, dirty]`.
pub const FLIP_SLOT_STRIDE: usize = 4;

#[derive(Debug, Clone, Copy)]
struct FlipSlot {
    active: bool,
    x: Spring1D,
    y: Spring1D,
    prev_x: f32,
    prev_y: f32,
}

impl FlipSlot {
    fn new() -> Self {
        Self {
            active: false,
            x: Spring1D::new(0.0, 19.0, 0.96),
            y: Spring1D::new(0.0, 19.0, 0.96),
            prev_x: 0.0,
            prev_y: 0.0,
        }
    }
}

pub struct FlipPool {
    slots: [FlipSlot; MAX_FLIP_SLOTS],
    pub any_active: bool,
    pub out: [f32; MAX_FLIP_SLOTS * FLIP_SLOT_STRIDE],
}

impl FlipPool {
    pub fn new() -> Self {
        Self {
            slots: std::array::from_fn(|_| FlipSlot::new()),
            any_active: false,
            out: [0.0; MAX_FLIP_SLOTS * FLIP_SLOT_STRIDE],
        }
    }

    /// Triggers or interrupts a FLIP displacement on `slot_idx`, adding `(dx, dy)`
    /// onto its current in-flight offset while preserving continuous velocity!
    pub fn trigger(&mut self, slot_idx: usize, dx: f32, dy: f32, omega: f32, zeta: f32) {
        if slot_idx >= MAX_FLIP_SLOTS {
            return;
        }
        let s = &mut self.slots[slot_idx];
        s.x.value += dx;
        s.y.value += dy;
        s.x.set_target(0.0, omega.max(8.0), zeta.max(0.5));
        s.y.set_target(0.0, omega.max(8.0), zeta.max(0.5));
        s.active = !s.x.is_settled(0.15, 0.5) || !s.y.is_settled(0.15, 0.5);
        s.prev_x = f32::NAN;
        s.prev_y = f32::NAN;
        if s.active {
            self.any_active = true;
            let base = slot_idx * FLIP_SLOT_STRIDE;
            self.out[base] = s.x.value;
            self.out[base + 1] = s.y.value;
            self.out[base + 2] = 1.0;
            self.out[base + 3] = 1.0;
        }
    }

    pub fn cancel(&mut self, slot_idx: usize) {
        if slot_idx >= MAX_FLIP_SLOTS {
            return;
        }
        let s = &mut self.slots[slot_idx];
        s.active = false;
        s.x.snap(0.0);
        s.y.snap(0.0);
        s.prev_x = 0.0;
        s.prev_y = 0.0;
        let base = slot_idx * FLIP_SLOT_STRIDE;
        self.out[base] = 0.0;
        self.out[base + 1] = 0.0;
        self.out[base + 2] = 0.0;
        self.out[base + 3] = 1.0;
    }

    pub fn clear_all(&mut self) {
        for i in 0..MAX_FLIP_SLOTS {
            self.cancel(i);
        }
        self.any_active = false;
    }

    pub fn tick(&mut self, dt_sec: f32) -> bool {
        if !self.any_active {
            return false;
        }
        let dt = clamp(dt_sec, 0.0005, 0.05);
        let mut still_any = false;
        for (i, s) in self.slots.iter_mut().enumerate() {
            let base = i * FLIP_SLOT_STRIDE;
            if !s.active {
                self.out[base + 3] = 0.0;
                continue;
            }
            let bx = s.x.step(dt, 0.1, 0.4);
            let by = s.y.step(dt, 0.1, 0.4);
            let active = bx || by;
            s.active = active;
            if active {
                still_any = true;
            }
            let x = if active { s.x.value } else { 0.0 };
            let y = if active { s.y.value } else { 0.0 };
            let dirty = !active
                || (x - s.prev_x).abs() >= 0.02
                || (y - s.prev_y).abs() >= 0.02
                || s.prev_x.is_nan();
            if dirty {
                s.prev_x = x;
                s.prev_y = y;
            }
            self.out[base] = x;
            self.out[base + 1] = y;
            self.out[base + 2] = if active { 1.0 } else { 0.0 };
            self.out[base + 3] = if dirty { 1.0 } else { 0.0 };
        }
        self.any_active = still_any;
        still_any
    }
}

/// Pure-Compositor Quick-Add Flight Morph Output (16 f32s = 64 bytes).
/// Uses ONLY `translate3d`, `scale`, `rotate`, and `opacity` — ZERO layout / blur thrash!
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct FlightFrameOut {
    pub active: f32,        // 0
    pub ghost_x: f32,       // 1
    pub ghost_y: f32,       // 2
    pub ghost_scale_x: f32, // 3
    pub ghost_scale_y: f32, // 4
    pub ghost_opacity: f32, // 5
    pub plus_opacity: f32,  // 6
    pub plus_scale: f32,    // 7
    pub plus_rot_deg: f32,  // 8
    pub icons_opacity: f32, // 9
    pub icons_scale: f32,   // 10
    pub accent_opacity: f32,// 11
    pub proj_opacity: f32,  // 12
    pub proj_tx: f32,       // 13
    pub slot_opacity: f32,  // 14
    pub done: f32,          // 15
}

pub struct FlightAnim {
    pub active: bool,
    reduced: bool,
    start_x: f32,
    start_y: f32,
    start_w: f32,
    start_h: f32,
    dest_x: f32,
    dest_y: f32,
    dest_w: f32,
    dest_h: f32,
    elapsed_ms: f32,
    duration_ms: f32,
    progress: Spring1D,
    pub out: FlightFrameOut,
}

impl FlightAnim {
    pub fn new() -> Self {
        Self {
            active: false,
            reduced: false,
            start_x: 0.0,
            start_y: 0.0,
            start_w: 380.0,
            start_h: 42.0,
            dest_x: 12.0,
            dest_y: 96.0,
            dest_w: 356.0,
            dest_h: 44.0,
            elapsed_ms: 0.0,
            duration_ms: 360.0,
            progress: Spring1D::new(0.0, 16.5, 0.96),
            out: FlightFrameOut::default(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &mut self,
        start_x: f32,
        start_y: f32,
        start_w: f32,
        start_h: f32,
        dest_x: f32,
        dest_y: f32,
        dest_w: f32,
        dest_h: f32,
        reduced: bool,
    ) {
        self.active = true;
        self.reduced = reduced;
        self.start_x = start_x;
        self.start_y = start_y;
        self.start_w = start_w.max(1.0);
        self.start_h = start_h.max(1.0);
        self.dest_x = dest_x;
        self.dest_y = dest_y;
        self.dest_w = dest_w.max(1.0);
        self.dest_h = dest_h.max(1.0);
        self.elapsed_ms = 0.0;
        self.duration_ms = if reduced { 240.0 } else { 360.0 };
        self.progress.snap(0.0);
        self.progress.set_target(1.0, if reduced { 24.0 } else { 17.5 }, 0.96);
        self.evaluate(0.0);
    }

    pub fn cancel(&mut self) {
        self.active = false;
        self.out = FlightFrameOut::default();
        self.out.slot_opacity = 1.0;
    }

    pub fn tick(&mut self, dt_sec: f32) -> bool {
        if !self.active {
            return false;
        }
        let dt = clamp(dt_sec, 0.0005, 0.05);
        self.elapsed_ms += dt * 1000.0;
        let busy = self.progress.step(dt, 0.002, 0.01);
        let done = !busy || self.elapsed_ms >= self.duration_ms + 80.0;
        self.evaluate(if done { 1.0 } else { self.progress.value });
        if done {
            self.active = false;
            self.out.active = 0.0;
            self.out.done = 1.0;
            self.out.ghost_opacity = 0.0;
            self.out.slot_opacity = 1.0;
        }
        self.active
    }

    fn evaluate(&mut self, p: f32) {
        let u = clamp01(p);
        let t = clamp01(self.elapsed_ms / self.duration_ms);

        // Ghost is laid out at dest size (dest_w x dest_h) and scaled smoothly from start size -> 1.0
        let sx0 = self.start_w / self.dest_w;
        let sy0 = self.start_h / self.dest_h;
        let scale_u = ease_out_cubic(clamp01(u * 1.45));
        let scale_x = sx0 + (1.0 - sx0) * scale_u;
        let scale_y = sy0 + (1.0 - sy0) * scale_u;

        let x = self.start_x + (self.dest_x - self.start_x) * u;
        let y = self.start_y + (self.dest_y - self.start_y) * u;

        let plus_u = ease_out_cubic(clamp01(self.elapsed_ms / 120.0));
        let icons_u = ease_out_cubic(clamp01((self.elapsed_ms - 35.0) / 180.0));
        let accent_u = ease_out_cubic(clamp01((self.elapsed_ms - 40.0) / 170.0));

        // Clean cross-fade handoff onto the real card slot at the very tail
        let (ghost_op, slot_op) = if t < 0.86 && u < 0.96 {
            (1.0, 0.0)
        } else {
            let handoff = clamp01((t - 0.86) / 0.12).max(clamp01((u - 0.96) / 0.04));
            (1.0 - handoff, handoff)
        };

        self.out = FlightFrameOut {
            active: 1.0,
            ghost_x: x,
            ghost_y: y,
            ghost_scale_x: scale_x,
            ghost_scale_y: scale_y,
            ghost_opacity: ghost_op,
            plus_opacity: 1.0 - plus_u,
            plus_scale: if self.reduced { 1.0 } else { 1.0 - 0.45 * plus_u },
            plus_rot_deg: if self.reduced { 0.0 } else { 90.0 * plus_u },
            icons_opacity: icons_u,
            icons_scale: if self.reduced { 1.0 } else { 0.82 + 0.18 * icons_u },
            accent_opacity: accent_u,
            proj_opacity: icons_u,
            proj_tx: if self.reduced { 0.0 } else { 6.0 * (1.0 - icons_u) },
            slot_opacity: slot_op,
            done: 0.0,
        };
    }
}

/// Interruptible Spring for History Sheet & Toast Enter/Exit (6 f32s).
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct SheetFrameOut {
    pub active: f32,    // 0
    pub progress: f32,  // 1 (0 = closed, 1 = open)
    pub y_pct: f32,     // 2 (100% -> 0%)
    pub opacity: f32,   // 3
    pub visible: f32,   // 4 (1.0 while open or closing)
    pub open_state: f32,// 5
}

pub struct SheetAnim {
    pub open: bool,
    pub active: bool,
    spring: Spring1D,
    pub out: SheetFrameOut,
}

impl SheetAnim {
    pub fn new() -> Self {
        Self {
            open: false,
            active: false,
            spring: Spring1D::new(0.0, 17.0, 0.98),
            out: SheetFrameOut::default(),
        }
    }

    pub fn set_open(&mut self, open: bool, instant: bool, reduced: bool) {
        self.open = open;
        let target = if open { 1.0 } else { 0.0 };
        if instant {
            self.spring.snap(target);
            self.active = false;
        } else {
            let (omega, zeta) = if reduced {
                (26.0, 1.0)
            } else if open {
                (16.0, 0.96)
            } else {
                (19.5, 1.0)
            };
            self.spring.set_target(target, omega, zeta);
            self.active = !self.spring.is_settled(0.002, 0.01);
        }
        self.write_out();
    }

    pub fn tick(&mut self, dt_sec: f32) -> bool {
        if !self.active {
            return false;
        }
        let dt = clamp(dt_sec, 0.0005, 0.05);
        self.active = self.spring.step(dt, 0.002, 0.01);
        self.write_out();
        self.active
    }

    fn write_out(&mut self) {
        let p = clamp01(self.spring.value);
        let y_pct = (1.0 - self.spring.value).max(0.0) * 100.0;
        let opacity = clamp01(p * 1.15);
        let visible = self.open || self.active || p > 0.005;
        self.out = SheetFrameOut {
            active: if self.active { 1.0 } else { 0.0 },
            progress: p,
            y_pct,
            opacity,
            visible: if visible { 1.0 } else { 0.0 },
            open_state: if self.open { 1.0 } else { 0.0 },
        };
    }
}

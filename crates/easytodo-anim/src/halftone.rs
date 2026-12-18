//! 100% Rust Choreography State Machine and Direct Anti-Aliased SDF RGBA8
//! 6px Halftone Matrix Wave Rasterizer with 256-entry RGB palettes, column
//! window culling, and dirty-rect tracking.

use crate::math::{cell_hash, checkmark_lut, clamp, clamp01, ease_in_out_quad, ease_out_cubic, ease_stroke, ease_swipe};
use std::sync::OnceLock;

pub const TOAST_COMPLETE_MS: f32 = 900.0;
pub const TOAST_UNDO_MS: f32 = 680.0;
pub const TODO_COMPLETE_MS: f32 = 1040.0;
pub const TODO_UNDO_MS: f32 = 980.0;
pub const TODO_DELETE_MS: f32 = 560.0;
pub const TODO_RESTORE_DELETE_MS: f32 = 620.0;

const HALFTONE_PITCH: f32 = 6.0;
const HALFTONE_MAX_R: f32 = 2.08;
const PAD_X: f32 = 14.0;
const PAD_Y: f32 = 12.0;
const FEATHER_PX: f32 = 26.0;

#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChoreographyKind {
    TodoComplete = 0,
    TodoUndo = 1,
    TodoDelete = 2,
    TodoRestoreDelete = 3,
    ToastComplete = 4,
    ToastUndo = 5,
}

impl ChoreographyKind {
    pub fn from_u32(v: u32) -> Self {
        match v {
            0 => Self::TodoComplete,
            1 => Self::TodoUndo,
            2 => Self::TodoDelete,
            3 => Self::TodoRestoreDelete,
            4 => Self::ToastComplete,
            _ => Self::ToastUndo,
        }
    }

    pub fn duration_ms(self) -> f32 {
        match self {
            Self::TodoComplete => TODO_COMPLETE_MS,
            Self::TodoUndo => TODO_UNDO_MS,
            Self::TodoDelete => TODO_DELETE_MS,
            Self::TodoRestoreDelete => TODO_RESTORE_DELETE_MS,
            Self::ToastComplete => TOAST_COMPLETE_MS,
            Self::ToastUndo => TOAST_UNDO_MS,
        }
    }

    #[inline]
    pub fn tone_index(self) -> usize {
        match self {
            Self::TodoComplete | Self::ToastComplete => 0, // emerald
            Self::TodoUndo | Self::ToastUndo => 1,         // amber
            Self::TodoDelete | Self::TodoRestoreDelete => 2, // crimson
        }
    }

    #[inline]
    pub fn dir_sign(self) -> f32 {
        match self {
            Self::TodoComplete | Self::TodoRestoreDelete | Self::ToastComplete => 1.0,
            Self::TodoUndo | Self::TodoDelete | Self::ToastUndo => -1.0,
        }
    }

    #[inline]
    pub fn is_materialize(self) -> bool {
        matches!(self, Self::TodoUndo | Self::TodoRestoreDelete)
    }

    #[inline]
    pub fn uses_check(self) -> bool {
        matches!(self, Self::TodoComplete | Self::TodoUndo)
    }
}

/// Mask mode flags written into `HalftoneFrameOut`.
/// - 0: hidden (`opacity = 0`, no mask)
/// - 1: fully visible (`opacity = 1`, no mask)
/// - 2: masked (`opacity = 1`, shift static pre-baked mask via `mask_pos_x`)
pub const MASK_HIDDEN: f32 = 0.0;
pub const MASK_FULL: f32 = 1.0;
pub const MASK_ACTIVE: f32 = 2.0;

/// Flat zero-copy output buffer (24 f32s = 96 bytes) read directly from WASM memory.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct HalftoneFrameOut {
    pub card_tx: f32,         // 0
    pub card_scale: f32,      // 1
    pub veil_opacity: f32,    // 2
    pub check_scale: f32,     // 3
    pub stroke_offset: f32,   // 4 (NaN or < 0 means unused)
    pub spark_opacity: f32,   // 5
    pub spark_x: f32,         // 6
    pub spark_y: f32,         // 7
    pub spark_scale: f32,     // 8
    pub mask_mode: f32,       // 9 (MASK_HIDDEN / MASK_FULL / MASK_ACTIVE)
    pub mask_pos_x: f32,      // 10
    pub mask_span: f32,       // 11
    pub mask_p0_pct: f32,     // 12
    pub mask_p1_pct: f32,     // 13
    pub sweeping_card: f32,   // 14 (1.0 when outer card border/bg switches to surface)
    pub dirty_x: f32,         // 15
    pub dirty_y: f32,         // 16
    pub dirty_w: f32,         // 17
    pub dirty_h: f32,         // 18
    pub canvas_w: f32,        // 19 (physical pixels)
    pub canvas_h: f32,        // 20 (physical pixels)
    pub done: f32,            // 21 (1.0 when animation completed)
    pub front_x: f32,         // 22
    pub sweep_u: f32,         // 23
}

/// Precomputed 256-entry RGB LUTs for `[dark: 0..2][tone: 0..3][energy: 0..256]`.
struct PaletteLuts {
    /// `[is_dark][tone][energy_u8] = [r, g, b]`
    table: [[[[u8; 3]; 256]; 3]; 2],
}

fn sample_palette_exact(energy: f32, is_dark: bool, tone: usize) -> [u8; 3] {
    let e = clamp01(energy);
    let r_u8 = |v: f32| clamp(v.round(), 0.0, 255.0) as u8;
    match (tone, is_dark) {
        // Crimson (delete / restore-delete)
        (2, false) => {
            if e < 0.45 {
                let k = e / 0.45;
                [r_u8(248.0 - 31.0 * k), r_u8(196.0 - 128.0 * k), r_u8(196.0 - 128.0 * k)]
            } else if e < 0.84 {
                let k = (e - 0.45) / 0.39;
                [r_u8(217.0 - 57.0 * k), r_u8(68.0 - 36.0 * k), r_u8(68.0 - 36.0 * k)]
            } else {
                let k = (e - 0.84) / 0.16;
                [r_u8(160.0 - 28.0 * k), r_u8(32.0 - 12.0 * k), r_u8(32.0 - 12.0 * k)]
            }
        }
        (2, true) => {
            if e < 0.42 {
                let k = e / 0.42;
                [r_u8(98.0 + 131.0 * k), r_u8(24.0 + 67.0 * k), r_u8(28.0 + 63.0 * k)]
            } else if e < 0.80 {
                let k = (e - 0.42) / 0.38;
                [r_u8(229.0 + 21.0 * k), r_u8(91.0 + 65.0 * k), r_u8(91.0 + 65.0 * k)]
            } else {
                let k = (e - 0.80) / 0.20;
                [r_u8(250.0 + 5.0 * k), r_u8(156.0 + 66.0 * k), r_u8(156.0 + 66.0 * k)]
            }
        }
        // Amber (undo)
        (1, false) => {
            if e < 0.45 {
                let k = e / 0.45;
                [r_u8(246.0 - 29.0 * k), r_u8(216.0 - 82.0 * k), r_u8(168.0 - 134.0 * k)]
            } else if e < 0.84 {
                let k = (e - 0.45) / 0.39;
                [r_u8(217.0 - 65.0 * k), r_u8(134.0 - 52.0 * k), r_u8(34.0 - 24.0 * k)]
            } else {
                let k = (e - 0.84) / 0.16;
                [r_u8(152.0 - 32.0 * k), r_u8(82.0 - 22.0 * k), r_u8(10.0 - 6.0 * k)]
            }
        }
        (1, true) => {
            if e < 0.42 {
                let k = e / 0.42;
                [r_u8(94.0 + 138.0 * k), r_u8(52.0 + 109.0 * k), r_u8(10.0 + 52.0 * k)]
            } else if e < 0.80 {
                let k = (e - 0.42) / 0.38;
                [r_u8(232.0 + 19.0 * k), r_u8(161.0 + 50.0 * k), r_u8(62.0 + 79.0 * k)]
            } else {
                let k = (e - 0.80) / 0.20;
                [r_u8(251.0 + 4.0 * k), r_u8(211.0 + 31.0 * k), r_u8(141.0 + 73.0 * k)]
            }
        }
        // Emerald (complete)
        (_, false) => {
            if e < 0.45 {
                let k = e / 0.45;
                [r_u8(156.0 - 140.0 * k), r_u8(230.0 - 52.0 * k), r_u8(202.0 - 84.0 * k)]
            } else if e < 0.84 {
                let k = (e - 0.45) / 0.39;
                [r_u8(16.0 - 10.0 * k), r_u8(178.0 - 72.0 * k), r_u8(118.0 - 48.0 * k)]
            } else {
                let k = (e - 0.84) / 0.16;
                [r_u8(6.0 - 3.0 * k), r_u8(106.0 - 26.0 * k), r_u8(70.0 - 18.0 * k)]
            }
        }
        (_, true) => {
            if e < 0.42 {
                let k = e / 0.42;
                [r_u8(7.0 + 9.0 * k), r_u8(71.0 + 107.0 * k), r_u8(49.0 + 69.0 * k)]
            } else if e < 0.80 {
                let k = (e - 0.42) / 0.38;
                [r_u8(16.0 + 42.0 * k), r_u8(178.0 + 50.0 * k), r_u8(118.0 + 46.0 * k)]
            } else {
                let k = (e - 0.80) / 0.20;
                [r_u8(58.0 + 140.0 * k), r_u8(228.0 + 27.0 * k), r_u8(164.0 + 70.0 * k)]
            }
        }
    }
}

fn palette_luts() -> &'static PaletteLuts {
    static LUTS: OnceLock<PaletteLuts> = OnceLock::new();
    LUTS.get_or_init(|| {
        let mut table = [[[[0u8; 3]; 256]; 3]; 2];
        for dark in 0..2 {
            for tone in 0..3 {
                for i in 0..256 {
                    table[dark][tone][i] =
                        sample_palette_exact(i as f32 / 255.0, dark == 1, tone);
                }
            }
        }
        PaletteLuts { table }
    })
}

#[inline(always)]
fn field_noise(x: f32, y: f32, t_sec: f32) -> f32 {
    0.5 * (x * 0.042 + y * 0.075 - t_sec * 3.8).sin()
        + 0.32 * (x * 0.088 - y * 0.11 + t_sec * 5.2).cos()
        + 0.18 * ((x + y) * 0.14 - t_sec * 7.0).sin()
}

#[derive(Debug, Clone, Copy, Default)]
struct DirtyRect {
    min_x: u32,
    min_y: u32,
    max_x: u32, // exclusive
    max_y: u32, // exclusive
}

impl DirtyRect {
    #[inline]
    fn is_empty(&self) -> bool {
        self.max_x <= self.min_x || self.max_y <= self.min_y
    }

    #[inline]
    fn include(&mut self, x0: u32, y0: u32, x1: u32, y1: u32) {
        if self.is_empty() {
            self.min_x = x0;
            self.min_y = y0;
            self.max_x = x1;
            self.max_y = y1;
        } else {
            self.min_x = self.min_x.min(x0);
            self.min_y = self.min_y.min(y0);
            self.max_x = self.max_x.max(x1);
            self.max_y = self.max_y.max(y1);
        }
    }

    #[inline]
    fn union(&self, other: &Self) -> Self {
        if self.is_empty() {
            return *other;
        }
        if other.is_empty() {
            return *self;
        }
        Self {
            min_x: self.min_x.min(other.min_x),
            min_y: self.min_y.min(other.min_y),
            max_x: self.max_x.max(other.max_x),
            max_y: self.max_y.max(other.max_y),
        }
    }
}

pub struct HalftoneSlot {
    pub active: bool,
    pub kind: ChoreographyKind,
    pub is_dark: bool,
    pub reduced: bool,
    pub logical_w: f32,
    pub logical_h: f32,
    pub dpr: f32,
    pub canvas_w: u32,
    pub canvas_h: u32,
    pub start_ms: f32,
    pub path_len: f32,
    pub rgba: Vec<u8>,
    prev_dirty: DirtyRect,
    pub out: HalftoneFrameOut,
}

impl HalftoneSlot {
    pub fn new() -> Self {
        Self {
            active: false,
            kind: ChoreographyKind::TodoComplete,
            is_dark: false,
            reduced: false,
            logical_w: 350.0,
            logical_h: 44.0,
            dpr: 1.0,
            canvas_w: 0,
            canvas_h: 0,
            start_ms: 0.0,
            path_len: checkmark_lut().total_length,
            rgba: Vec::new(),
            prev_dirty: DirtyRect::default(),
            out: HalftoneFrameOut::default(),
        }
    }

    pub fn start(
        &mut self,
        kind: ChoreographyKind,
        logical_w: f32,
        logical_h: f32,
        dpr: f32,
        is_dark: bool,
        reduced: bool,
        now_ms: f32,
        path_len_override: f32,
        render_pixels: bool,
    ) {
        let min_w = matches!(kind, ChoreographyKind::ToastComplete | ChoreographyKind::ToastUndo)
            .then_some(220.0)
            .unwrap_or(200.0);
        let min_h = matches!(kind, ChoreographyKind::ToastComplete | ChoreographyKind::ToastUndo)
            .then_some(46.0)
            .unwrap_or(40.0);
        self.active = true;
        self.kind = kind;
        self.logical_w = logical_w.max(min_w).round();
        self.logical_h = logical_h.max(min_h).round();
        self.dpr = clamp(dpr, 1.0, 2.0);
        self.is_dark = is_dark;
        self.reduced = reduced;
        self.start_ms = now_ms;
        self.path_len = if path_len_override > 1.0 {
            path_len_override
        } else {
            checkmark_lut().total_length
        };

        if render_pixels {
            let need_w = ((self.logical_w + PAD_X * 2.0) * self.dpr).round().max(1.0) as u32;
            let need_h = ((self.logical_h + PAD_Y * 2.0) * self.dpr).round().max(1.0) as u32;
            let need_bytes = (need_w as usize) * (need_h as usize) * 4;
            if self.canvas_w != need_w || self.canvas_h != need_h || self.rgba.len() != need_bytes {
                self.canvas_w = need_w;
                self.canvas_h = need_h;
                self.rgba.clear();
                self.rgba.resize(need_bytes, 0);
            } else {
                self.clear_prev_dirty();
            }
        } else {
            self.canvas_w = 0;
            self.canvas_h = 0;
        }
        self.prev_dirty = DirtyRect::default();
        self.out = HalftoneFrameOut::default();
    }

    pub fn release(&mut self) {
        self.active = false;
        self.clear_prev_dirty();
        self.prev_dirty = DirtyRect::default();
    }

    #[inline]
    fn clear_prev_dirty(&mut self) {
        let d = self.prev_dirty;
        if d.is_empty() || self.rgba.is_empty() || self.canvas_w == 0 {
            return;
        }
        let stride = (self.canvas_w as usize) * 4;
        let x0 = (d.min_x as usize).min(self.canvas_w as usize);
        let x1 = (d.max_x as usize).min(self.canvas_w as usize);
        let y0 = (d.min_y as usize).min(self.canvas_h as usize);
        let y1 = (d.max_y as usize).min(self.canvas_h as usize);
        if x1 <= x0 || y1 <= y0 {
            return;
        }
        let row_bytes = (x1 - x0) * 4;
        for y in y0..y1 {
            let start = y * stride + x0 * 4;
            self.rgba[start..start + row_bytes].fill(0);
        }
    }

    /// Evaluates one frame of the choreography and directly rasterizes anti-aliased
    /// rounded-square halftone dots into `self.rgba`. Returns `true` if still running.
    pub fn step(&mut self, now_ms: f32, render_pixels: bool) -> bool {
        if !self.active {
            return false;
        }
        let total = self.kind.duration_ms();
        let ms = clamp(now_ms - self.start_ms, 0.0, total);
        let w = self.logical_w;
        let reduced = self.reduced;
        let lut = checkmark_lut();

        let mut card_tx = 0.0f32;
        let mut card_scale = 1.0f32;
        let mut veil_opacity = 0.0f32;
        let mut check_scale = 1.0f32;
        let mut stroke_offset = -1.0f32;
        let mut spark_opacity = 0.0f32;
        let mut spark_x = 0.0f32;
        let mut spark_y = 0.0f32;
        let mut spark_scale = 1.0f32;
        let mut sweeping_card = 0.0f32;

        let (front_x, sweep_u, trail_w, lead_w) = match self.kind {
            ChoreographyKind::ToastComplete => {
                if !reduced {
                    if ms < 55.0 {
                        card_scale = 1.0 - 0.013 * (ms / 55.0);
                    } else if ms < 135.0 {
                        card_scale =
                            0.987 + 0.018 * (((ms - 55.0) / 80.0) * std::f32::consts::PI * 0.85).sin();
                    } else {
                        let u = clamp01((ms - 135.0) / (total - 135.0));
                        card_scale = 1.0 - 0.008 * u;
                        card_tx = 10.0 * ease_swipe(u);
                    }
                }
                let sweep_start = if reduced { 40.0 } else { 90.0 };
                let sweep_dur = if reduced { 760.0 } else { 730.0 };
                let su = clamp01((ms - sweep_start) / sweep_dur);
                let fx = -36.0 + ease_swipe(su) * (w + 92.0);
                (fx, su, 62.0, 22.0)
            }
            ChoreographyKind::ToastUndo => {
                if !reduced {
                    if ms < 45.0 {
                        card_scale = 1.0 - 0.01 * (ms / 45.0);
                    } else {
                        let u = clamp01((ms - 45.0) / (total - 45.0));
                        card_scale = 0.99 + 0.006 * (u * std::f32::consts::FRAC_PI_2).sin();
                        card_tx = -8.0 * ease_swipe(u);
                    }
                }
                let su = clamp01((ms - 50.0) / 550.0);
                let fx = w + 36.0 - ease_swipe(su) * (w + 92.0);
                (fx, su, 62.0, 22.0)
            }
            ChoreographyKind::TodoRestoreDelete => {
                let su = clamp01(ms / 420.0);
                let fx = -28.0 + ease_swipe(su) * (w + 86.0);
                let fade = ease_in_out_quad(clamp01((ms - 345.0) / 260.0));
                veil_opacity = 1.0 - fade;
                if !reduced {
                    let settle = 1.0 - ease_out_cubic(clamp01(ms / 510.0));
                    card_tx = -7.0 * settle;
                    card_scale = 1.0 - 0.018 * settle;
                    check_scale = 1.0 - 0.4 * fade;
                }
                sweeping_card = 1.0;
                (fx, su, 44.0, 18.0)
            }
            ChoreographyKind::TodoDelete => {
                veil_opacity = ease_out_cubic(clamp01(ms / 115.0));
                if !reduced {
                    let shrink_u = clamp01(ms / total);
                    card_scale = 1.0 - 0.018 * ease_out_cubic(shrink_u);
                    card_tx = -7.0 * ease_swipe(clamp01((ms - 120.0) / (total - 120.0)));
                    check_scale = 0.8 + 0.2 * ease_out_cubic(clamp01(ms / 150.0));
                }
                let su = clamp01((ms - 110.0) / 430.0);
                let fx = w + 28.0 - ease_swipe(su) * (w + 86.0);
                if su > 0.0 {
                    sweeping_card = 1.0;
                }
                (fx, su, 56.0, 18.0)
            }
            ChoreographyKind::TodoComplete => {
                veil_opacity = ease_out_cubic(clamp01(ms / 135.0));
                let draw_u = clamp01((ms - 45.0) / 350.0);
                let stroke_prog = ease_stroke(draw_u);
                stroke_offset = self.path_len * (1.0 - stroke_prog);

                if !reduced {
                    let bloom_u = clamp01((ms - 385.0) / 110.0);
                    if bloom_u > 0.0 && bloom_u < 1.0 {
                        check_scale = 1.0 + 0.075 * (bloom_u * std::f32::consts::PI).sin();
                    }
                }
                if (45.0..=425.0).contains(&ms) {
                    let (px, py) = lut.sample_progress(stroke_prog);
                    let fade_in = clamp01((ms - 45.0) / 45.0);
                    let fade_out = clamp01((ms - 375.0) / 50.0);
                    spark_opacity = fade_in * (1.0 - fade_out) * 0.95;
                    spark_x = px;
                    spark_y = py;
                    spark_scale = 1.0 - fade_out * 0.4;
                }
                let su = clamp01((ms - 445.0) / 565.0);
                let fx = -30.0 + ease_swipe(su) * (w + 88.0);
                if su > 0.0 {
                    sweeping_card = 1.0;
                }
                (fx, su, 58.0, 20.0)
            }
            ChoreographyKind::TodoUndo => {
                let su = clamp01((ms - 18.0) / 475.0);
                let fx = w + 30.0 - ease_swipe(su) * (w + 88.0);
                let veil_out = clamp01((ms - 750.0) / 215.0);
                veil_opacity = 1.0 - ease_in_out_quad(veil_out);

                let erase_u = clamp01((ms - 480.0) / 330.0);
                let remain_prog = 1.0 - ease_stroke(erase_u);
                stroke_offset = self.path_len * (1.0 - remain_prog);

                if (480.0..=820.0).contains(&ms) {
                    let (px, py) = lut.sample_progress(remain_prog);
                    let fade_in = clamp01((ms - 480.0) / 45.0);
                    let fade_out = clamp01((ms - 775.0) / 45.0);
                    spark_opacity = fade_in * (1.0 - fade_out) * 0.92;
                    spark_x = px;
                    spark_y = py;
                }
                if su < 1.0 {
                    sweeping_card = 1.0;
                }
                (fx, su, 58.0, 20.0)
            }
        };

        // Surface mask parameters (static gradient shifted via mask-position)
        let mask_span = 2.0 * w + 160.0;
        let feather_pct = (FEATHER_PX / mask_span) * 100.0;
        let mask_p0_pct = 50.0 - feather_pct;
        let mask_p1_pct = 50.0 + feather_pct;
        let mask_pos_x = front_x - mask_span * 0.5;

        let p0 = ((front_x - FEATHER_PX) / w) * 100.0;
        let p1 = ((front_x + FEATHER_PX) / w) * 100.0;
        let mask_mode = if sweep_u <= 0.0 {
            if self.kind.is_materialize() {
                MASK_HIDDEN
            } else {
                MASK_FULL
            }
        } else if self.kind.is_materialize() {
            let from_left = self.kind == ChoreographyKind::TodoRestoreDelete;
            if (from_left && p0 >= 104.0) || (!from_left && p1 <= -4.0) {
                MASK_FULL
            } else {
                MASK_ACTIVE
            }
        } else if self.kind.dir_sign() < 0.0 {
            // Dissolve R->L (delete / toast undo)
            if p1 <= -4.0 {
                MASK_HIDDEN
            } else {
                MASK_ACTIVE
            }
        } else {
            // Dissolve L->R (complete / toast complete)
            if p0 >= 104.0 {
                MASK_HIDDEN
            } else {
                MASK_ACTIVE
            }
        };

        // Rasterize anti-aliased SDF halftone wave directly into linear memory RGBA buffer
        let upload_dirty = if render_pixels && self.canvas_w > 0 && self.canvas_h > 0 {
            let prev = self.prev_dirty;
            self.clear_prev_dirty();
            let curr = self.rasterize_halftone_wave(front_x, sweep_u, ms * 0.001, trail_w, lead_w);
            self.prev_dirty = curr;
            prev.union(&curr)
        } else {
            DirtyRect::default()
        };

        let done = ms >= total;
        if done {
            self.active = false;
        }

        self.out = HalftoneFrameOut {
            card_tx,
            card_scale,
            veil_opacity,
            check_scale,
            stroke_offset,
            spark_opacity,
            spark_x,
            spark_y,
            spark_scale,
            mask_mode,
            mask_pos_x,
            mask_span,
            mask_p0_pct,
            mask_p1_pct,
            sweeping_card,
            dirty_x: upload_dirty.min_x as f32,
            dirty_y: upload_dirty.min_y as f32,
            dirty_w: upload_dirty.max_x.saturating_sub(upload_dirty.min_x) as f32,
            dirty_h: upload_dirty.max_y.saturating_sub(upload_dirty.min_y) as f32,
            canvas_w: self.canvas_w as f32,
            canvas_h: self.canvas_h as f32,
            done: if done { 1.0 } else { 0.0 },
            front_x,
            sweep_u,
        };

        !done
    }

    fn rasterize_halftone_wave(
        &mut self,
        front_x: f32,
        sweep_u: f32,
        t_sec: f32,
        trail_w: f32,
        lead_w: f32,
    ) -> DirtyRect {
        if sweep_u <= 0.0 || sweep_u >= 1.0 {
            return DirtyRect::default();
        }
        let master_env = (sweep_u / 0.11).min(1.0) * ((1.0 - sweep_u) / 0.16).min(1.0);
        if master_env <= 0.01 {
            return DirtyRect::default();
        }

        let w = self.logical_w;
        let h = self.logical_h;
        let dpr = self.dpr;
        let cw = self.canvas_w as i32;
        let ch = self.canvas_h as i32;
        let stride = (self.canvas_w as usize) * 4;
        let lut = &palette_luts().table[usize::from(self.is_dark)][self.kind.tone_index()];

        let cols = ((w + 20.0) / HALFTONE_PITCH).ceil() as i32;
        let rows = ((h + 16.0) / HALFTONE_PITCH).ceil() as i32;
        let start_x = -10.0f32;
        let start_y = -8.0f32;
        let half_h = h * 0.5;
        let dir_sign = self.kind.dir_sign();

        // Tight horizontal column culling around the active wave envelope (~70% fewer cells!)
        let max_slant = (half_h + 10.0) * 0.22;
        let margin = max_slant + 12.0;
        let (x_min, x_max) = if dir_sign > 0.0 {
            (front_x - trail_w * 2.66 - margin, front_x + lead_w * 2.66 + margin)
        } else {
            (front_x - lead_w * 2.66 - margin, front_x + trail_w * 2.66 + margin)
        };
        let min_col = (((x_min - start_x) / HALFTONE_PITCH).floor() as i32).max(0);
        let max_col = (((x_max - start_x) / HALFTONE_PITCH).ceil() as i32).min(cols);
        if min_col > max_col {
            return DirtyRect::default();
        }

        let inv_2_lead2 = -0.5 / (lead_w * lead_w);
        let inv_2_trail2 = -0.5 / (trail_w * trail_w);
        let t_dir = t_sec * dir_sign;
        let t_shimmer = t_sec * 9.0;

        let mut dirty = DirtyRect::default();

        for iy in 0..=rows {
            let y = start_y + (iy as f32) * HALFTONE_PITCH;
            let dy_out = ((y - half_h).abs() - (half_h - 2.0)).max(0.0);
            let v_env = (-(dy_out * dy_out) * (1.0 / 46.0)).exp();
            if v_env < 0.04 {
                continue;
            }
            let slant = (y - half_h) * 0.22 * dir_sign;
            let cy_phys = (PAD_Y + y) * dpr;

            for ix in min_col..=max_col {
                let x = start_x + (ix as f32) * HALFTONE_PITCH;
                let dx_l = (-x).max(0.0);
                let dx_r = (x - w).max(0.0);
                let h_env = (-((dx_l * dx_l + dx_r * dx_r) * (1.0 / 64.0))).exp();
                if h_env < 0.04 {
                    continue;
                }

                let local_front = front_x + slant + field_noise(x, y, t_dir) * 10.0;
                let along = (x - local_front) * dir_sign;
                let wave = if along >= 0.0 {
                    (along * along * inv_2_lead2).exp()
                } else {
                    (along * along * inv_2_trail2).exp()
                };
                if wave < 0.03 {
                    continue;
                }

                let h1 = cell_hash(ix, iy);
                let h2 = cell_hash(ix + 131, iy + 57);
                let shimmer = 0.74 + 0.26 * (t_shimmer + h2 * 6.283_185_5).sin();

                let raw_energy = wave * v_env * h_env * master_env * 1.03;
                let energy =
                    ((raw_energy - (1.0 - wave) * 0.26 * h1) * (0.78 + 0.32 * h1) * shimmer).max(0.0);
                if energy < 0.055 {
                    continue;
                }

                let ce = energy.min(1.0);
                let ce_p72 = ce.powf(0.72);
                let r = HALFTONE_MAX_R * (0.28 + 0.72 * ce_p72);
                if r < 0.34 {
                    continue;
                }

                let ga = (0.24 + 0.76 * ce.powf(0.74)).min(0.95);
                let [cr, cg, cb] = lut[((ce * 255.0 + 0.5) as usize).min(255)];

                // Rasterize anti-aliased rounded-square SDF directly into RGBA buffer
                let cx_phys = (PAD_X + x) * dpr;
                let pr = r * dpr;
                let pcr = (r * 0.45).min(0.75) * dpr;
                let inner = (pr - pcr).max(0.0);

                let px0 = ((cx_phys - pr - 0.75).floor() as i32).max(0);
                let py0 = ((cy_phys - pr - 0.75).floor() as i32).max(0);
                let px1 = ((cx_phys + pr + 0.75).ceil() as i32).min(cw);
                let py1 = ((cy_phys + pr + 0.75).ceil() as i32).min(ch);
                if px0 >= px1 || py0 >= py1 {
                    continue;
                }

                dirty.include(px0 as u32, py0 as u32, px1 as u32, py1 as u32);
                let ga255 = ga * 255.0;

                for py in py0..py1 {
                    let qy = ((py as f32 + 0.5) - cy_phys).abs() - inner;
                    let qy_pos = qy.max(0.0);
                    let qy_pos2 = qy_pos * qy_pos;
                    let row_off = (py as usize) * stride;
                    for px in px0..px1 {
                        let qx = ((px as f32 + 0.5) - cx_phys).abs() - inner;
                        let qx_pos = qx.max(0.0);
                        let dist = (qx_pos * qx_pos + qy_pos2).sqrt() + qx.max(qy).min(0.0) - pcr;
                        let cov = clamp01(0.5 - dist);
                        if cov > 0.002 {
                            let a = (cov * ga255 + 0.5) as u8;
                            if a > 0 {
                                let off = row_off + (px as usize) * 4;
                                self.rgba[off] = cr;
                                self.rgba[off + 1] = cg;
                                self.rgba[off + 2] = cb;
                                self.rgba[off + 3] = a;
                            }
                        }
                    }
                }
            }
        }

        dirty
    }
}

pub const MAX_HALFTONE_SLOTS: usize = 8;

pub struct HalftonePool {
    pub slots: [HalftoneSlot; MAX_HALFTONE_SLOTS],
}

impl HalftonePool {
    pub fn new() -> Self {
        Self {
            slots: std::array::from_fn(|_| HalftoneSlot::new()),
        }
    }

    pub fn alloc(
        &mut self,
        kind: ChoreographyKind,
        logical_w: f32,
        logical_h: f32,
        dpr: f32,
        is_dark: bool,
        reduced: bool,
        now_ms: f32,
        path_len_override: f32,
        render_pixels: bool,
    ) -> i32 {
        for (idx, slot) in self.slots.iter_mut().enumerate() {
            if !slot.active {
                slot.start(
                    kind,
                    logical_w,
                    logical_h,
                    dpr,
                    is_dark,
                    reduced,
                    now_ms,
                    path_len_override,
                    render_pixels,
                );
                return idx as i32;
            }
        }
        // Fallback: reuse slot 0 if all 8 are busy
        self.slots[0].start(
            kind,
            logical_w,
            logical_h,
            dpr,
            is_dark,
            reduced,
            now_ms,
            path_len_override,
            render_pixels,
        );
        0
    }

    #[inline]
    pub fn slot_mut(&mut self, id: usize) -> Option<&mut HalftoneSlot> {
        self.slots.get_mut(id)
    }

    #[inline]
    pub fn slot(&self, id: usize) -> Option<&HalftoneSlot> {
        self.slots.get(id)
    }
}

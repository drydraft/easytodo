//! 100% Rust Interruptible Deck Spring Engine (Expand / Peek / Collapse +
//! Stage Height + Header Tools / TodayDone Reveal + Pointer-Origin Wave Stagger)
//! and 240fps Expanded Cursor-Proximity Ripple Solver.

use crate::math::{clamp, clamp01, Spring1D};

pub const TODO_CARD_HEIGHT: f32 = 44.0;
pub const TODO_CARD_GAP: f32 = 8.0;
pub const TODO_CARD_STRIDE: f32 = TODO_CARD_HEIGHT + TODO_CARD_GAP;
pub const STACK_PEEK_OFFSETS: [f32; 3] = [0.0, 8.0, 15.0];
pub const STACK_ANTICIPATION_OFFSETS: [f32; 3] = [0.0, 11.0, 20.0];
pub const MAX_DECK_CARDS: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum DeckMode {
    Stacked = 0,
    Peeking = 1,
    Expanded = 2,
}

impl DeckMode {
    pub fn from_u32(v: u32) -> Self {
        match v {
            1 => Self::Peeking,
            2 => Self::Expanded,
            _ => Self::Stacked,
        }
    }
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct StackedSlotGeom {
    pub visual_top: f32,
    pub visual_bottom: f32,
    pub translate_y: f32,
    pub scale: f32,
    pub opacity: f32,
}

/// Exact downward-tucked card stack geometry with `transform-origin: top center`.
#[inline]
pub fn stacked_slot_geometry(index: usize, is_peeking: bool) -> StackedSlotGeom {
    let stack_depth = index.min(2);
    let base_scale: f32 = match index {
        0 => 1.0,
        1 => 0.945,
        2 => 0.89,
        _ => 0.85,
    };
    let scale = if is_peeking && index > 0 && index <= 2 {
        ((base_scale + 0.012) * 1000.0).round() / 1000.0
    } else {
        base_scale
    };
    let peek_down = if index == 0 {
        0.0
    } else if is_peeking {
        STACK_ANTICIPATION_OFFSETS[stack_depth]
    } else {
        STACK_PEEK_OFFSETS[stack_depth]
    };
    let visual_bottom = TODO_CARD_HEIGHT + peek_down;
    let visual_top = visual_bottom - TODO_CARD_HEIGHT * scale;
    let translate_y = ((visual_top - (index as f32) * TODO_CARD_STRIDE) * 100.0).round() / 100.0;
    let opacity = match index {
        0 => 1.0,
        1 => 0.96,
        2 => 0.84,
        _ => 0.0,
    };
    StackedSlotGeom {
        visual_top: (visual_top * 100.0).round() / 100.0,
        visual_bottom: (visual_bottom * 100.0).round() / 100.0,
        translate_y,
        scale,
        opacity,
    }
}

#[inline]
pub fn resolve_wave_origin_rank(
    has_pointer: bool,
    pointer_y: f32,
    deck_top: f32,
    deck_height: f32,
    count: usize,
) -> f32 {
    if count <= 1 || !has_pointer || deck_height <= 0.0 {
        return 0.0;
    }
    let norm = clamp01((pointer_y - deck_top) / deck_height);
    let max_r = (count - 1).min(4) as f32;
    ((norm * max_r) * 1000.0).round() / 1000.0
}

#[inline]
pub fn deck_wave_delay_ms(
    index: usize,
    count: usize,
    origin_rank: f32,
    is_expand: bool,
    reduced_motion: bool,
) -> (f32, f32) {
    if count <= 1 {
        return (0.0, 0.0);
    }
    let max_origin = (count - 1) as f32;
    let clamped_origin = clamp(origin_rank, 0.0, max_origin);
    if is_expand {
        let max_cap = if reduced_motion { 80.0 } else { 115.0 };
        let row_lag = if reduced_motion { 16.0 } else { 24.0 };
        let dist = (index as f32 - clamped_origin).abs();
        let slot_delay = (max_cap * (1.0 - (-dist * 0.36).exp())).round();
        (slot_delay, slot_delay + row_lag)
    } else {
        let max_cap = if reduced_motion { 56.0 } else { 84.0 };
        let from_bottom = max_origin - index as f32;
        let slot_delay = (max_cap * (1.0 - (-from_bottom * 0.38).exp())).round();
        (slot_delay, 0.0)
    }
}

#[inline]
pub fn compute_proximity_slot(
    index: usize,
    count: usize,
    focal_index: f32,
    strength: f32,
    reduced_motion: bool,
) -> (f32, f32, f32) {
    let k = clamp01(strength);
    if count == 0 || k <= 0.001 {
        return (0.0, 1.0, 0.0);
    }
    let f = clamp(focal_index, 0.0, (count - 1) as f32);
    let sigma = 1.35f32;
    let amp = if reduced_motion { 0.52 } else { 1.0 };

    let signed = index as f32 - f;
    let abs_dist = signed.abs();
    let ratio = abs_dist / sigma;
    let focus = (-0.5 * ratio * ratio).exp();
    let scale_delta = (-0.005 + 0.016 * focus) * k * amp;
    let scale = ((1.0 + scale_delta) * 10_000.0).round() / 10_000.0;

    let y = if abs_dist > 0.001 {
        let dir = if signed > 0.0 { 1.0 } else { -1.0 };
        let ramp = ((abs_dist / 1.05).min(1.0) * std::f32::consts::FRAC_PI_2).sin();
        let t = (abs_dist - 0.85).max(0.0) / 1.25;
        let tail = (-0.5 * t * t).exp();
        ((dir * 2.1 * ramp * tail * k * amp) * 100.0).round() / 100.0
    } else {
        0.0
    };

    let prox = ((focus * k) * 10_000.0).round() / 10_000.0;
    (y, scale, prox)
}

#[derive(Debug, Clone, Copy)]
struct CardSpringState {
    y: Spring1D,
    scale: Spring1D,
    opacity: Spring1D,
    row_opacity: Spring1D,
    slot_delay_ms: f32,
    row_delay_ms: f32,
    target_y: f32,
    target_scale: f32,
    target_opacity: f32,
    target_row_opacity: f32,
    spring_omega: f32,
    spring_zeta: f32,
}

impl CardSpringState {
    fn at_stacked(index: usize) -> Self {
        let g = stacked_slot_geometry(index, false);
        let row_op = if index == 0 { 1.0 } else { 0.0 };
        Self {
            y: Spring1D::new(g.translate_y, 17.0, 0.96),
            scale: Spring1D::new(g.scale, 17.0, 0.96),
            opacity: Spring1D::new(g.opacity, 18.0, 1.0),
            row_opacity: Spring1D::new(row_op, 18.0, 1.0),
            slot_delay_ms: 0.0,
            row_delay_ms: 0.0,
            target_y: g.translate_y,
            target_scale: g.scale,
            target_opacity: g.opacity,
            target_row_opacity: row_op,
            spring_omega: 17.0,
            spring_zeta: 0.96,
        }
    }

    fn at_expanded() -> Self {
        Self {
            y: Spring1D::new(0.0, 17.0, 0.96),
            scale: Spring1D::new(1.0, 17.0, 0.96),
            opacity: Spring1D::new(1.0, 18.0, 1.0),
            row_opacity: Spring1D::new(1.0, 18.0, 1.0),
            slot_delay_ms: 0.0,
            row_delay_ms: 0.0,
            target_y: 0.0,
            target_scale: 1.0,
            target_opacity: 1.0,
            target_row_opacity: 1.0,
            spring_omega: 17.0,
            spring_zeta: 0.96,
        }
    }
}

/// Header block written to flat WASM memory (16 f32s) for zero-copy read.
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct DeckFrameHeader {
    pub stage_height: f32,       // 0: current animated stage height
    pub shell_dy: f32,           // 1: layout_stage_h - stage_height (>= 0)
    pub shadow_scale_y: f32,     // 2: current_shell_h / layout_shell_h
    pub tools_opacity: f32,      // 3
    pub tools_y: f32,            // 4
    pub tools_scale: f32,        // 5
    pub today_done_opacity: f32, // 6
    pub today_done_y: f32,       // 7
    pub ambient_opacity: f32,    // 8
    pub active: f32,             // 9: 1.0 while any spring is in flight
    pub stage_active: f32,       // 10: 1.0 while stage clip animation is active
    pub card_count: f32,         // 11
    pub layout_stage_h: f32,     // 12: locked max stage height during animation
    pub target_stage_h: f32,     // 13: final stage height at rest
    pub chrome_h: f32,           // 14
    pub mode: f32,               // 15
}

/// Per-card output stride = 5 f32s: `[y, scale, opacity, row_opacity, dirty]`.
pub const DECK_SLOT_STRIDE: usize = 5;

pub struct DeckEngine {
    pub mode: DeckMode,
    pub card_count: usize,
    pub reduced_motion: bool,
    pub stage: Spring1D,
    pub reveal: Spring1D, // 0.0 (compact) .. 1.0 (expanded)
    pub layout_stage_h: f32,
    pub chrome_h: f32,
    pub active: bool,
    pub stage_active: bool,
    cards: Vec<CardSpringState>,
    prev_slot_out: Vec<[f32; 4]>,
    pub header: DeckFrameHeader,
    pub slots_out: Vec<f32>, // length = MAX_DECK_CARDS * DECK_SLOT_STRIDE
}

impl DeckEngine {
    pub fn new() -> Self {
        Self {
            mode: DeckMode::Stacked,
            card_count: 0,
            reduced_motion: false,
            stage: Spring1D::new(87.0, 16.5, 0.96),
            reveal: Spring1D::new(0.0, 16.0, 0.96),
            layout_stage_h: 87.0,
            chrome_h: 123.0,
            active: false,
            stage_active: false,
            cards: Vec::with_capacity(32),
            prev_slot_out: Vec::with_capacity(32),
            header: DeckFrameHeader::default(),
            slots_out: vec![0.0; MAX_DECK_CARDS * DECK_SLOT_STRIDE],
        }
    }

    /// Synchronizes card count and resting heights without interrupting ongoing springs.
    pub fn sync_count(&mut self, count: usize, mode: DeckMode) {
        let clamped = count.min(MAX_DECK_CARDS);
        self.card_count = clamped;
        let is_stacked = mode != DeckMode::Expanded && clamped > 1;
        while self.cards.len() < clamped {
            let idx = self.cards.len();
            let c = if is_stacked {
                CardSpringState::at_stacked(idx)
            } else {
                CardSpringState::at_expanded()
            };
            self.prev_slot_out
                .push([c.y.value, c.scale.value, c.opacity.value, c.row_opacity.value]);
            self.cards.push(c);
        }
        self.cards.truncate(clamped);
        self.prev_slot_out.truncate(clamped);
    }

    /// Snaps deck & stage immediately to a settled target (e.g. popover open / instant collapse).
    pub fn snap_state(
        &mut self,
        mode: DeckMode,
        card_count: usize,
        stage_h: f32,
        chrome_h: f32,
        reduced: bool,
    ) {
        self.mode = mode;
        self.reduced_motion = reduced;
        self.chrome_h = chrome_h.max(60.0);
        self.layout_stage_h = stage_h.max(40.0);
        self.stage.snap(self.layout_stage_h);
        let rev = if mode == DeckMode::Expanded { 1.0 } else { 0.0 };
        self.reveal.snap(rev);
        self.active = false;
        self.stage_active = false;

        let clamped = card_count.min(MAX_DECK_CARDS);
        self.card_count = clamped;
        self.cards.clear();
        self.prev_slot_out.clear();

        let is_stacked = mode != DeckMode::Expanded && clamped > 1;
        let is_peeking = mode == DeckMode::Peeking;
        for i in 0..clamped {
            let mut c = if is_stacked {
                let g = stacked_slot_geometry(i, is_peeking);
                let row_op = if i == 0 { 1.0 } else { 0.0 };
                CardSpringState {
                    y: Spring1D::new(g.translate_y, 17.0, 0.96),
                    scale: Spring1D::new(g.scale, 17.0, 0.96),
                    opacity: Spring1D::new(g.opacity, 18.0, 1.0),
                    row_opacity: Spring1D::new(row_op, 18.0, 1.0),
                    slot_delay_ms: 0.0,
                    row_delay_ms: 0.0,
                    target_y: g.translate_y,
                    target_scale: g.scale,
                    target_opacity: g.opacity,
                    target_row_opacity: row_op,
                    spring_omega: 17.0,
                    spring_zeta: 0.96,
                }
            } else {
                CardSpringState::at_expanded()
            };
            c.slot_delay_ms = 0.0;
            c.row_delay_ms = 0.0;
            self.cards.push(c);
            self.prev_slot_out.push([f32::NAN; 4]);
        }
        self.write_output(true);
    }

    /// Transitions smoothly to a new deck mode (`Stacked` / `Peeking` / `Expanded`) and stage height
    /// while conserving EVERY spring's current position and velocity (100% interruptible!).
    pub fn transition(
        &mut self,
        mode: DeckMode,
        card_count: usize,
        target_stage_h: f32,
        chrome_h: f32,
        origin_rank: f32,
        reduced: bool,
    ) {
        let clamped = card_count.min(MAX_DECK_CARDS);
        self.sync_count(clamped, self.mode);
        self.mode = mode;
        self.reduced_motion = reduced;
        self.chrome_h = chrome_h.max(60.0);

        let target_h = target_stage_h.max(40.0);
        // Lock layout_stage_h to max(current_height, target_height) so ZERO layout happens mid-flight!
        self.layout_stage_h = self.stage.value.max(target_h);

        let (stage_w, stage_z) = if reduced {
            (22.0, 1.0)
        } else if mode == DeckMode::Expanded {
            (15.5, 0.95)
        } else {
            (17.5, 1.0)
        };
        self.stage.set_target(target_h, stage_w, stage_z);
        self.stage_active = !self.stage.is_settled(0.15, 0.5);

        let rev_target = if mode == DeckMode::Expanded { 1.0 } else { 0.0 };
        self.reveal.set_target(rev_target, stage_w, 1.0);

        let is_stacked = mode != DeckMode::Expanded && clamped > 1;
        let is_peeking = mode == DeckMode::Peeking;
        let (card_w, card_z) = if reduced {
            (21.0, 1.0)
        } else if is_peeking {
            (22.0, 0.94)
        } else if mode == DeckMode::Expanded {
            (16.5, 0.92)
        } else {
            (18.5, 1.0)
        };

        for i in 0..clamped {
            let c = &mut self.cards[i];
            c.spring_omega = card_w;
            c.spring_zeta = card_z;
            if is_stacked {
                let g = stacked_slot_geometry(i, is_peeking);
                let (slot_d, row_d) = if is_peeking {
                    (0.0, 0.0)
                } else {
                    deck_wave_delay_ms(i, clamped, origin_rank, false, reduced)
                };
                c.slot_delay_ms = slot_d;
                c.row_delay_ms = row_d;
                c.target_y = g.translate_y;
                c.target_scale = g.scale;
                c.target_opacity = g.opacity;
                c.target_row_opacity = if i == 0 { 1.0 } else { 0.0 };
            } else {
                let (slot_d, row_d) = deck_wave_delay_ms(i, clamped, origin_rank, true, reduced);
                c.slot_delay_ms = slot_d;
                c.row_delay_ms = row_d;
                c.target_y = 0.0;
                c.target_scale = 1.0;
                c.target_opacity = 1.0;
                c.target_row_opacity = 1.0;
            }
            if c.slot_delay_ms <= 0.0 {
                c.y.set_target(c.target_y, card_w, card_z);
                c.scale.set_target(c.target_scale, card_w, card_z);
                c.opacity.set_target(c.target_opacity, card_w * 1.15, 1.0);
            }
            if c.row_delay_ms <= 0.0 {
                c.row_opacity.set_target(c.target_row_opacity, card_w * 1.25, 1.0);
            }
        }

        self.active = true;
        self.write_output(true);
    }

    /// Updates target stage height (e.g. undo bar / inline edit / delete shrink / quick-add grow)
    /// smoothly with zero layout thrash.
    pub fn set_target_stage_height(&mut self, target_stage_h: f32, chrome_h: f32, instant: bool) {
        self.chrome_h = chrome_h.max(60.0);
        let target_h = target_stage_h.max(40.0);
        if instant || (self.stage.value - target_h).abs() < 0.5 && self.stage.velocity.abs() < 1.0 {
            self.layout_stage_h = target_h;
            self.stage.snap(target_h);
            self.stage_active = false;
            self.write_output(false);
            return;
        }
        self.layout_stage_h = self.stage.value.max(target_h);
        let omega = if self.reduced_motion { 24.0 } else { 18.5 };
        self.stage.set_target(target_h, omega, 1.0);
        self.stage_active = true;
        self.active = true;
        self.write_output(false);
    }

    /// Steps all active deck & stage springs analytically by `dt` seconds.
    pub fn tick(&mut self, dt_sec: f32) -> bool {
        if !self.active {
            return false;
        }
        let dt = clamp(dt_sec, 0.0005, 0.05);
        let dt_ms = dt * 1000.0;

        let stage_busy = self.stage.step(dt, 0.12, 0.4);
        let rev_busy = self.reveal.step(dt, 0.002, 0.01);
        self.stage_active = stage_busy;
        if !stage_busy {
            // Once settled, layout height matches exact resting target height
            self.layout_stage_h = self.stage.target;
        }

        let mut cards_busy = false;
        for c in &mut self.cards {
            if c.slot_delay_ms > 0.0 {
                c.slot_delay_ms = (c.slot_delay_ms - dt_ms).max(0.0);
                cards_busy = true;
                if c.slot_delay_ms <= 0.0 {
                    c.y.set_target(c.target_y, c.spring_omega, c.spring_zeta);
                    c.scale.set_target(c.target_scale, c.spring_omega, c.spring_zeta);
                    c.opacity.set_target(c.target_opacity, c.spring_omega * 1.15, 1.0);
                }
            }
            if c.row_delay_ms > 0.0 {
                c.row_delay_ms = (c.row_delay_ms - dt_ms).max(0.0);
                cards_busy = true;
                if c.row_delay_ms <= 0.0 {
                    c.row_opacity.set_target(c.target_row_opacity, c.spring_omega * 1.25, 1.0);
                }
            }
            let by = c.y.step(dt, 0.05, 0.25);
            let bs = c.scale.step(dt, 0.0005, 0.003);
            let bo = c.opacity.step(dt, 0.002, 0.01);
            let br = c.row_opacity.step(dt, 0.002, 0.01);
            if by || bs || bo || br {
                cards_busy = true;
            }
        }

        self.active = stage_busy || rev_busy || cards_busy;
        self.write_output(false);
        self.active
    }

    fn write_output(&mut self, force_all_dirty: bool) {
        let rev = clamp01(self.reveal.value);
        let stage_h = self.stage.value;
        let layout_h = self.layout_stage_h.max(stage_h);
        let shell_dy = (layout_h - stage_h).max(0.0);
        let layout_shell_h = (layout_h + self.chrome_h).max(1.0);
        let current_shell_h = (stage_h + self.chrome_h).max(1.0);
        let shadow_scale_y = clamp(current_shell_h / layout_shell_h, 0.05, 1.0);

        self.header = DeckFrameHeader {
            stage_height: stage_h,
            shell_dy,
            shadow_scale_y,
            tools_opacity: rev,
            tools_y: (1.0 - rev) * 5.0,
            tools_scale: 0.94 + 0.06 * rev,
            today_done_opacity: rev,
            today_done_y: (1.0 - rev) * 6.0,
            ambient_opacity: rev,
            active: if self.active { 1.0 } else { 0.0 },
            stage_active: if self.stage_active { 1.0 } else { 0.0 },
            card_count: self.card_count as f32,
            layout_stage_h: layout_h,
            target_stage_h: self.stage.target,
            chrome_h: self.chrome_h,
            mode: self.mode as u32 as f32,
        };

        for (i, c) in self.cards.iter().enumerate() {
            let y = c.y.value;
            let s = c.scale.value;
            let op = clamp01(c.opacity.value);
            let rop = clamp01(c.row_opacity.value);
            let prev = &mut self.prev_slot_out[i];
            let dirty = force_all_dirty
                || (y - prev[0]).abs() > 0.015
                || (s - prev[1]).abs() > 0.00015
                || (op - prev[2]).abs() > 0.0015
                || (rop - prev[3]).abs() > 0.0015
                || prev[0].is_nan();
            if dirty {
                *prev = [y, s, op, rop];
            }
            let base = i * DECK_SLOT_STRIDE;
            self.slots_out[base] = y;
            self.slots_out[base + 1] = s;
            self.slots_out[base + 2] = op;
            self.slots_out[base + 3] = rop;
            self.slots_out[base + 4] = if dirty { 1.0 } else { 0.0 };
        }
    }
}

/// Output stride per slot in `ProxEngine`: `[y, scale, dirty]`.
pub const PROX_SLOT_STRIDE: usize = 3;

/// 240fps Cursor-Proximity Wave Solver with dirty-slot culling so untouched cards do 0 DOM writes.
pub struct ProxEngine {
    pub count: usize,
    pub hovering: bool,
    pub reduced_motion: bool,
    pub target_f: f32,
    pub current_f: f32,
    pub strength: f32,
    pub active: bool,
    prev_out: Vec<[f32; 2]>,
    pub slots_out: Vec<f32>, // length = MAX_DECK_CARDS * PROX_SLOT_STRIDE
}

impl ProxEngine {
    pub fn new() -> Self {
        Self {
            count: 0,
            hovering: false,
            reduced_motion: false,
            target_f: 0.0,
            current_f: 0.0,
            strength: 0.0,
            active: false,
            prev_out: vec![[0.0, 1.0]; MAX_DECK_CARDS],
            slots_out: vec![0.0; MAX_DECK_CARDS * PROX_SLOT_STRIDE],
        }
    }

    pub fn set_target(&mut self, count: usize, focal: f32, hovering: bool, reduced: bool) {
        let clamped = count.min(MAX_DECK_CARDS);
        self.count = clamped;
        self.reduced_motion = reduced;
        self.hovering = hovering;
        if clamped <= 1 {
            self.clear();
            return;
        }
        let f = clamp(focal, 0.0, (clamped - 1) as f32);
        if self.strength < 0.02 && hovering {
            self.current_f = f;
        }
        self.target_f = f;
        self.active = true;
    }

    pub fn set_hovering(&mut self, hovering: bool) {
        self.hovering = hovering;
        if !hovering && self.strength > 0.001 {
            self.active = true;
        }
    }

    pub fn clear(&mut self) {
        self.hovering = false;
        self.strength = 0.0;
        self.active = false;
        for i in 0..self.count.min(MAX_DECK_CARDS) {
            let base = i * PROX_SLOT_STRIDE;
            let dirty = self.prev_out[i][0] != 0.0 || self.prev_out[i][1] != 1.0;
            self.prev_out[i] = [0.0, 1.0];
            self.slots_out[base] = 0.0;
            self.slots_out[base + 1] = 1.0;
            self.slots_out[base + 2] = if dirty { 1.0 } else { 0.0 };
        }
    }

    pub fn tick(&mut self, dt_sec: f32) -> bool {
        if !self.active || self.count <= 1 {
            self.active = false;
            return false;
        }
        let dt = clamp(dt_sec, 0.0005, 0.05);
        let max_idx = (self.count - 1) as f32;
        let target_f = clamp(self.target_f, 0.0, max_idx);
        let current_f = clamp(self.current_f, 0.0, max_idx);
        let target_s = if self.hovering { 1.0 } else { 0.0 };
        let current_s = self.strength;

        let next_f = current_f + (target_f - current_f) * (1.0 - (-dt * 24.0).exp());
        let s_rate = if target_s > current_s { 18.0 } else { 13.0 };
        let next_s = current_s + (target_s - current_s) * (1.0 - (-dt * s_rate).exp());

        let settled = (target_f - next_f).abs() < 0.0015 && (target_s - next_s).abs() < 0.002;
        self.current_f = if settled { target_f } else { next_f };
        self.strength = if settled { target_s } else { next_s };

        if settled && target_s == 0.0 {
            self.clear();
            return false;
        }

        let s = self.strength;
        let f = self.current_f;
        let red = self.reduced_motion;
        let cnt = self.count;

        for i in 0..cnt {
            let (y, scale, _) = compute_proximity_slot(i, cnt, f, s, red);
            let prev = &mut self.prev_out[i];
            let dirty = (y - prev[0]).abs() >= 0.01 || (scale - prev[1]).abs() >= 0.0001;
            if dirty {
                *prev = [y, scale];
            }
            let base = i * PROX_SLOT_STRIDE;
            self.slots_out[base] = y;
            self.slots_out[base + 1] = scale;
            self.slots_out[base + 2] = if dirty { 1.0 } else { 0.0 };
        }

        self.active = !settled;
        self.active
    }
}

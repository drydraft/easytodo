//! 100% Rust Linear-grade Smooth Scrolling ("快响应，慢落地") + Continuous
//! Zero-Hitch Rubber-Band Overscroll Physics + Scrollbar Thumb Geometry Engine.

use crate::math::clamp;

const STRETCH_K: f32 = 68.0;
const STRETCH_C: f32 = 16.5;
const RETURN_K: f32 = 84.0;
const RETURN_C: f32 = 18.33;
const VIRTUAL_RUNWAY_PX: f32 = 180.0;

const STRETCH_ACCEPT_WINDOW_MS: f32 = 155.0;
const POST_REBOUND_DEADZONE_MS: f32 = 320.0;
const ROLLING_DEADZONE_EXTEND_MS: f32 = 220.0;

const MIN_THUMB_PX: f32 = 28.0;
const TRACK_INSET_Y: f32 = 4.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OverscrollPhase {
    Idle,
    Stretching,
    Rebounding,
}

/// Zero-copy frame output struct written directly to WASM linear memory (14 f32s).
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct ScrollFrameOut {
    pub scroll_top: f32,         // 0
    pub write_scroll_top: f32,   // 1 (1.0 if DOM scrollTop should be updated)
    pub overscroll_px: f32,      // 2
    pub overscroll_changed: f32, // 3 (1.0 if transform changed)
    pub thumb_y: f32,            // 4 (translate3d Y offset including TRACK_INSET_Y)
    pub thumb_scale_y: f32,      // 5 (GPU-only elastic thumb compression scaleY)
    pub thumb_base_h: f32,       // 6 (base height; only mutate style.height when changed)
    pub thumb_travel: f32,       // 7
    pub progress_pct: f32,       // 8 (0..100)
    pub is_empty: f32,           // 9 (1.0 when non-scrollable)
    pub is_active: f32,          // 10
    pub keep_running: f32,       // 11 (1.0 if rAF should continue)
    pub max_scroll: f32,         // 12
    pub thumb_base_changed: f32, // 13
}

pub struct ScrollEngine {
    pub in_use: bool,
    pub max_bounce_px: f32,
    pub scroll_height: f32,
    pub client_height: f32,
    pub track_height: f32,

    current_scroll: f32,
    target_scroll: f32,
    last_written_top: f32,
    last_write_at_ms: f32,
    is_trackpad: bool,

    overscroll_raw: f32,
    overscroll_vel: f32,
    overscroll_visual: f32,
    prev_overscroll_visual: f32,
    overscroll_phase: OverscrollPhase,
    overscroll_edge: i8, // +1 top, -1 bottom, 0 none
    stretch_started_ms: f32,
    dead_zone_on_settle: bool,

    dead_zone_edge: i8,
    dead_zone_until_ms: f32,

    thumb_dragging: bool,
    last_thumb_top: f32,
    last_thumb_ms: f32,
    thumb_velocity: f32,
    last_thumb_base_h: f32,

    running: bool,
    last_frame_ms: f32,
    pub out: ScrollFrameOut,
}

impl ScrollEngine {
    pub fn new() -> Self {
        Self {
            in_use: false,
            max_bounce_px: 18.0,
            scroll_height: 0.0,
            client_height: 0.0,
            track_height: 0.0,
            current_scroll: 0.0,
            target_scroll: 0.0,
            last_written_top: 0.0,
            last_write_at_ms: 0.0,
            is_trackpad: false,
            overscroll_raw: 0.0,
            overscroll_vel: 0.0,
            overscroll_visual: 0.0,
            prev_overscroll_visual: 0.0,
            overscroll_phase: OverscrollPhase::Idle,
            overscroll_edge: 0,
            stretch_started_ms: 0.0,
            dead_zone_on_settle: true,
            dead_zone_edge: 0,
            dead_zone_until_ms: 0.0,
            thumb_dragging: false,
            last_thumb_top: 0.0,
            last_thumb_ms: 0.0,
            thumb_velocity: 0.0,
            last_thumb_base_h: -1.0,
            running: false,
            last_frame_ms: 0.0,
            out: ScrollFrameOut::default(),
        }
    }

    pub fn init(&mut self, max_bounce_px: f32, scroll_top: f32, scroll_h: f32, client_h: f32, track_h: f32) {
        *self = Self::new();
        self.in_use = true;
        self.max_bounce_px = max_bounce_px.max(4.0);
        self.scroll_height = scroll_h.max(0.0);
        self.client_height = client_h.max(0.0);
        self.track_height = track_h.max(0.0);
        self.current_scroll = scroll_top.max(0.0);
        self.target_scroll = self.current_scroll;
        self.last_written_top = self.current_scroll;
        self.build_out(false, false);
    }

    pub fn release(&mut self) {
        self.in_use = false;
        self.running = false;
        self.thumb_dragging = false;
    }

    #[inline]
    fn max_scroll(&self) -> f32 {
        (self.scroll_height - self.client_height).max(0.0)
    }

    #[inline]
    fn map_rubber_band(&self, raw: f32) -> f32 {
        if raw.abs() < 0.01 {
            return 0.0;
        }
        self.max_bounce_px * (raw / (self.max_bounce_px * 1.35)).tanh()
    }

    #[inline]
    fn apply_overscroll(&mut self, raw: f32) {
        let px = self.map_rubber_band(raw);
        self.overscroll_visual = if px.abs() < 0.05 { 0.0 } else { px };
    }

    #[inline]
    fn clear_dead_zone(&mut self) {
        self.dead_zone_edge = 0;
        self.dead_zone_until_ms = 0.0;
    }

    #[inline]
    fn reset_overscroll(&mut self) {
        self.overscroll_raw = 0.0;
        self.overscroll_vel = 0.0;
        self.overscroll_phase = OverscrollPhase::Idle;
        self.overscroll_edge = 0;
        self.stretch_started_ms = 0.0;
        self.dead_zone_on_settle = true;
        self.apply_overscroll(0.0);
    }

    fn is_edge_blocked(&mut self, edge: i8, now_ms: f32) -> bool {
        if edge == 0 {
            return false;
        }
        if self.overscroll_phase == OverscrollPhase::Rebounding && self.overscroll_edge == edge {
            return true;
        }
        if self.overscroll_phase == OverscrollPhase::Stretching
            && self.overscroll_edge == edge
            && now_ms - self.stretch_started_ms > STRETCH_ACCEPT_WINDOW_MS
        {
            return true;
        }
        if self.dead_zone_edge == edge && now_ms < self.dead_zone_until_ms {
            self.dead_zone_until_ms = self.dead_zone_until_ms.max(now_ms + ROLLING_DEADZONE_EXTEND_MS);
            return true;
        }
        false
    }

    fn push_stretch_impulse(&mut self, edge: i8, impulse_mag: f32, now_ms: f32) {
        if edge == 0 || impulse_mag <= 0.0 {
            return;
        }
        if self.is_edge_blocked(edge, now_ms) {
            return;
        }
        let edge_f = edge as f32;
        if self.overscroll_phase != OverscrollPhase::Stretching || self.overscroll_edge != edge {
            self.overscroll_phase = OverscrollPhase::Stretching;
            self.overscroll_edge = edge;
            self.stretch_started_ms = now_ms;
            self.dead_zone_on_settle = true;
            if self.overscroll_vel * edge_f < 0.0 {
                self.overscroll_vel = 0.0;
            }
        }
        let tension = 1.0 / (1.0 + self.overscroll_raw.abs() / 22.0);
        self.overscroll_vel = clamp(self.overscroll_vel + edge_f * impulse_mag * tension, -380.0, 380.0);
    }

    fn enter_crossing_bounce(
        &mut self,
        edge: i8,
        past_px: f32,
        cross_vel: f32,
        remain_excess: f32,
        now_ms: f32,
    ) -> bool {
        if self.is_edge_blocked(edge, now_ms) {
            return false;
        }
        self.overscroll_phase = OverscrollPhase::Stretching;
        self.overscroll_edge = edge;
        self.stretch_started_ms = now_ms;
        self.dead_zone_on_settle = true;
        let init_raw = clamp(past_px * 0.35, 0.0, 4.2);
        let init_vel = clamp(cross_vel * 0.22 + remain_excess * 1.15, 70.0, 310.0);
        if edge > 0 {
            self.overscroll_raw = self.overscroll_raw.max(init_raw);
            self.overscroll_vel = self.overscroll_vel.max(init_vel);
        } else {
            self.overscroll_raw = self.overscroll_raw.min(-init_raw);
            self.overscroll_vel = self.overscroll_vel.min(-init_vel);
        }
        self.apply_overscroll(self.overscroll_raw);
        true
    }

    pub fn sync_metrics(&mut self, scroll_top: f32, scroll_h: f32, client_h: f32, track_h: f32) {
        self.scroll_height = scroll_h.max(0.0);
        self.client_height = client_h.max(0.0);
        if track_h > 0.0 {
            self.track_height = track_h;
        }
        let max_s = self.max_scroll();
        self.current_scroll = clamp(scroll_top, 0.0, max_s);
        self.target_scroll = if self.running {
            clamp(self.target_scroll, -VIRTUAL_RUNWAY_PX, max_s + VIRTUAL_RUNWAY_PX)
        } else {
            self.current_scroll
        };
        self.last_written_top = self.current_scroll;
        self.build_out(false, self.running || self.thumb_dragging);
    }

    pub fn on_wheel(
        &mut self,
        delta_y: f32,
        delta_mode: u32,
        actual_scroll_top: f32,
        now_ms: f32,
    ) -> bool {
        if self.thumb_dragging || delta_y.abs() < 0.01 {
            return false;
        }
        let max_s = self.max_scroll();
        if max_s <= 1.0 && self.overscroll_raw.abs() < 0.1 {
            return false;
        }

        let mut raw_delta = delta_y;
        if delta_mode == 1 {
            raw_delta *= 34.0;
        } else if delta_mode == 2 {
            raw_delta *= (self.client_height * 0.85).max(140.0);
        }

        let is_precision = delta_mode == 0 && raw_delta.abs() < 42.0;
        self.is_trackpad = is_precision;
        let scaled = if is_precision {
            raw_delta
        } else {
            clamp(raw_delta * 1.05, -240.0, 240.0)
        };

        if !self.running {
            self.current_scroll = clamp(actual_scroll_top, 0.0, max_s);
            self.target_scroll = self.current_scroll;
        }

        let wheel_edge: i8 = if scaled < 0.0 { 1 } else { -1 };
        if self.dead_zone_edge != 0 && self.dead_zone_edge != wheel_edge {
            self.clear_dead_zone();
        }

        let existing_dir = self.target_scroll - self.current_scroll;
        if existing_dir * scaled < 0.0 {
            self.target_scroll = self.current_scroll;
        }

        let already_top = self.current_scroll <= 0.5 && scaled < 0.0;
        let already_bottom = self.current_scroll >= max_s - 0.5 && scaled > 0.0;
        let mut wrote_scroll = false;

        if already_top || already_bottom {
            let edge: i8 = if already_top { 1 } else { -1 };
            self.target_scroll = if already_top { 0.0 } else { max_s };
            let impulse = if is_precision {
                clamp(scaled.abs(), 0.0, 110.0) * 3.0
            } else {
                clamp(scaled.abs(), 0.0, 160.0) * 2.5
            };
            self.push_stretch_impulse(edge, impulse, now_ms);
        } else {
            if self.overscroll_phase != OverscrollPhase::Idle
                && ((self.overscroll_raw > 0.0 && scaled > 0.0)
                    || (self.overscroll_raw < 0.0 && scaled < 0.0))
            {
                self.overscroll_phase = OverscrollPhase::Rebounding;
                self.dead_zone_on_settle = false;
                if self.overscroll_raw > 0.0 {
                    self.overscroll_vel = self.overscroll_vel.min(0.0);
                } else {
                    self.overscroll_vel = self.overscroll_vel.max(0.0);
                }
            }

            self.target_scroll = clamp(
                self.target_scroll + scaled,
                -VIRTUAL_RUNWAY_PX,
                max_s + VIRTUAL_RUNWAY_PX,
            );

            if !is_precision {
                let kick = clamp((self.target_scroll - self.current_scroll) * 0.16, -24.0, 24.0);
                self.current_scroll += kick;
                if self.current_scroll < 0.0 {
                    let past = -self.current_scroll;
                    let excess = (-self.target_scroll).max(0.0);
                    self.current_scroll = 0.0;
                    self.target_scroll = 0.0;
                    self.last_written_top = 0.0;
                    self.last_write_at_ms = now_ms;
                    wrote_scroll = true;
                    self.enter_crossing_bounce(1, past, kick.abs() * 60.0, excess, now_ms);
                } else if self.current_scroll > max_s {
                    let past = self.current_scroll - max_s;
                    let excess = (self.target_scroll - max_s).max(0.0);
                    self.current_scroll = max_s;
                    self.target_scroll = max_s;
                    self.last_written_top = max_s;
                    self.last_write_at_ms = now_ms;
                    wrote_scroll = true;
                    self.enter_crossing_bounce(-1, past, kick.abs() * 60.0, excess, now_ms);
                } else {
                    self.last_written_top = self.current_scroll;
                    self.last_write_at_ms = now_ms;
                    wrote_scroll = true;
                }
            }
        }

        self.running = true;
        self.build_out(wrote_scroll, true);
        true
    }

    pub fn on_native_scroll(&mut self, actual_scroll_top: f32, now_ms: f32) {
        if !self.thumb_dragging {
            let recent_own = self.running || (now_ms - self.last_write_at_ms) < 140.0;
            if recent_own && (actual_scroll_top - self.last_written_top).abs() <= 2.5 {
                self.build_out(false, true);
                return;
            }
            self.running = false;
            self.last_frame_ms = 0.0;
            self.current_scroll = actual_scroll_top;
            self.target_scroll = actual_scroll_top;
            self.last_written_top = actual_scroll_top;
            if self.overscroll_raw != 0.0
                || self.overscroll_vel != 0.0
                || self.overscroll_phase != OverscrollPhase::Idle
            {
                self.reset_overscroll();
            }
        }
        self.build_out(false, false);
    }

    pub fn scroll_to_y(&mut self, top: f32, actual_scroll_top: f32, instant: bool, now_ms: f32) {
        let max_s = self.max_scroll();
        let clamped = clamp(top, 0.0, max_s);
        self.clear_dead_zone();
        if instant {
            self.running = false;
            self.last_frame_ms = 0.0;
            self.thumb_dragging = false;
            self.current_scroll = clamped;
            self.target_scroll = clamped;
            self.reset_overscroll();
            self.last_written_top = clamped;
            self.last_write_at_ms = now_ms;
            self.build_out(true, false);
        } else {
            self.is_trackpad = false;
            self.current_scroll = clamp(actual_scroll_top, 0.0, max_s);
            self.target_scroll = clamped;
            if self.overscroll_phase != OverscrollPhase::Idle {
                self.overscroll_phase = OverscrollPhase::Rebounding;
                self.dead_zone_on_settle = false;
            }
            self.running = true;
            self.build_out(false, true);
        }
    }

    pub fn begin_thumb_drag(&mut self, actual_scroll_top: f32, now_ms: f32) {
        self.running = false;
        self.last_frame_ms = 0.0;
        self.clear_dead_zone();
        self.thumb_dragging = true;
        self.overscroll_vel = 0.0;
        self.current_scroll = actual_scroll_top;
        self.target_scroll = actual_scroll_top;
        self.last_thumb_top = actual_scroll_top;
        self.last_thumb_ms = now_ms;
        self.thumb_velocity = 0.0;
        self.build_out(false, true);
    }

    pub fn set_thumb_drag(&mut self, next_top: f32, over_drag_px: f32, now_ms: f32) {
        if !self.thumb_dragging {
            return;
        }
        let max_s = self.max_scroll();
        let clamped = clamp(next_top, 0.0, max_s);
        let dt = ((now_ms - self.last_thumb_ms) * 0.001).max(0.004);
        let inst_vel = (clamped - self.last_thumb_top) / dt;
        self.thumb_velocity = self.thumb_velocity * 0.55 + inst_vel * 0.45;
        self.last_thumb_top = clamped;
        self.last_thumb_ms = now_ms;

        self.current_scroll = clamped;
        self.target_scroll = clamped;
        self.last_written_top = clamped;
        self.last_write_at_ms = now_ms;

        let raw = if over_drag_px.abs() < 0.08 {
            0.0
        } else {
            over_drag_px * 0.9
        };
        self.overscroll_raw = raw;
        if raw == 0.0 {
            self.overscroll_phase = OverscrollPhase::Idle;
            self.overscroll_edge = 0;
        } else {
            self.overscroll_phase = OverscrollPhase::Stretching;
            self.overscroll_edge = if raw > 0.0 { 1 } else { -1 };
        }
        self.apply_overscroll(raw);
        self.build_out(true, true);
    }

    pub fn end_thumb_drag(&mut self, now_ms: f32) {
        if !self.thumb_dragging {
            return;
        }
        self.thumb_dragging = false;
        let max_s = self.max_scroll();

        if self.overscroll_raw.abs() >= 0.25 {
            self.overscroll_edge = if self.overscroll_raw > 0.0 { 1 } else { -1 };
            self.overscroll_phase = OverscrollPhase::Rebounding;
            self.overscroll_vel = 0.0;
            self.dead_zone_on_settle = true;
            self.running = true;
            self.build_out(false, true);
        } else if (now_ms - self.last_thumb_ms) < 95.0 && self.thumb_velocity.abs() > 220.0 {
            if self.current_scroll <= 1.0 && self.thumb_velocity < 0.0 {
                self.push_stretch_impulse(1, clamp(self.thumb_velocity.abs() * 0.2, 60.0, 310.0), now_ms);
                self.running = true;
                self.build_out(false, true);
            } else if self.current_scroll >= max_s - 1.0 && self.thumb_velocity > 0.0 {
                self.push_stretch_impulse(-1, clamp(self.thumb_velocity.abs() * 0.2, 60.0, 310.0), now_ms);
                self.running = true;
                self.build_out(false, true);
            } else {
                self.reset_overscroll();
                self.build_out(false, false);
            }
        } else {
            self.reset_overscroll();
            self.build_out(false, false);
        }
    }

    /// Advances scroll & rubber-band physics by one frame. Zero DOM reads required!
    pub fn tick(&mut self, now_ms: f32) -> bool {
        if !self.in_use {
            return false;
        }
        let dt = if self.last_frame_ms > 0.0 {
            clamp((now_ms - self.last_frame_ms) * 0.001, 0.001, 0.032)
        } else {
            1.0 / 120.0
        };
        self.last_frame_ms = now_ms;

        let max_s = self.max_scroll();
        let mut scroll_active = false;
        let mut wrote_scroll = false;

        if !self.thumb_dragging {
            self.target_scroll = clamp(self.target_scroll, -VIRTUAL_RUNWAY_PX, max_s + VIRTUAL_RUNWAY_PX);
            let prev_scroll = self.current_scroll;
            let diff = self.target_scroll - self.current_scroll;
            let abs_diff = diff.abs();

            if abs_diff > 0.12 {
                let lambda = if self.is_trackpad {
                    32.0
                } else {
                    9.2 + 15.0 * (abs_diff / 115.0).min(1.0)
                };
                let alpha = 1.0 - (-lambda * dt).exp();
                self.current_scroll += diff * alpha;
            } else {
                self.current_scroll = self.target_scroll;
            }

            let mut crossed_this_frame = false;
            if self.current_scroll < 0.0 {
                let past = -self.current_scroll;
                let cross_vel = (self.current_scroll - prev_scroll).abs() / dt;
                let excess = (-self.target_scroll).max(0.0);
                self.current_scroll = 0.0;
                self.target_scroll = 0.0;
                self.last_written_top = 0.0;
                self.last_write_at_ms = now_ms;
                wrote_scroll = true;
                if max_s > 1.0 {
                    crossed_this_frame = self.enter_crossing_bounce(1, past, cross_vel, excess, now_ms);
                }
            } else if self.current_scroll > max_s {
                let past = self.current_scroll - max_s;
                let cross_vel = (self.current_scroll - prev_scroll).abs() / dt;
                let excess = (self.target_scroll - max_s).max(0.0);
                self.current_scroll = max_s;
                self.target_scroll = max_s;
                self.last_written_top = max_s;
                self.last_write_at_ms = now_ms;
                wrote_scroll = true;
                if max_s > 1.0 {
                    crossed_this_frame = self.enter_crossing_bounce(-1, past, cross_vel, excess, now_ms);
                }
            } else if (self.last_written_top - self.current_scroll).abs() >= 0.2 || abs_diff <= 0.12 {
                self.last_written_top = self.current_scroll;
                self.last_write_at_ms = now_ms;
                wrote_scroll = true;
            }

            scroll_active = (self.target_scroll - self.current_scroll).abs() > 0.12;

            if !crossed_this_frame {
                match self.overscroll_phase {
                    OverscrollPhase::Stretching => {
                        // Sub-stepped semi-implicit integration for crisp high-Hz accuracy
                        let acc = -STRETCH_K * self.overscroll_raw - STRETCH_C * self.overscroll_vel;
                        self.overscroll_vel += acc * dt;
                        self.overscroll_raw += self.overscroll_vel * dt;

                        let edge_f = self.overscroll_edge as f32;
                        if self.overscroll_edge != 0 && self.overscroll_vel * edge_f <= 0.0 {
                            if self.overscroll_raw.abs() > 0.2 {
                                self.overscroll_phase = OverscrollPhase::Rebounding;
                                self.overscroll_vel = 0.0;
                            } else {
                                self.reset_overscroll();
                            }
                        }
                        self.apply_overscroll(self.overscroll_raw);
                    }
                    OverscrollPhase::Rebounding => {
                        let k = if self.dead_zone_on_settle {
                            RETURN_K
                        } else {
                            RETURN_K * 1.35
                        };
                        let c = if self.dead_zone_on_settle {
                            RETURN_C
                        } else {
                            2.0 * k.sqrt()
                        };
                        let acc = -k * self.overscroll_raw - c * self.overscroll_vel;
                        self.overscroll_vel += acc * dt;
                        self.overscroll_raw += self.overscroll_vel * dt;

                        let edge_f = self.overscroll_edge as f32;
                        if self.overscroll_edge != 0 && self.overscroll_raw * edge_f < 0.0 {
                            self.overscroll_raw = 0.0;
                            self.overscroll_vel = 0.0;
                        }

                        let visual_mag = self.map_rubber_band(self.overscroll_raw).abs();
                        if visual_mag < 0.35 && self.overscroll_vel.abs() < 3.5 {
                            let settled_edge = self.overscroll_edge;
                            let should_dead_zone = self.dead_zone_on_settle && settled_edge != 0;
                            self.reset_overscroll();
                            if should_dead_zone {
                                self.dead_zone_edge = settled_edge;
                                self.dead_zone_until_ms = now_ms + POST_REBOUND_DEADZONE_MS;
                            }
                        } else {
                            self.apply_overscroll(self.overscroll_raw);
                        }
                    }
                    OverscrollPhase::Idle => {
                        if self.overscroll_raw != 0.0 {
                            self.reset_overscroll();
                        }
                    }
                }
            }
        }

        let bounce_active = !self.thumb_dragging && self.overscroll_phase != OverscrollPhase::Idle;
        let keep_running = scroll_active || bounce_active;
        self.running = keep_running;
        if !keep_running {
            self.last_frame_ms = 0.0;
        }
        self.build_out(wrote_scroll, scroll_active || bounce_active || self.thumb_dragging);
        keep_running
    }

    fn build_out(&mut self, write_scroll_top: bool, is_active: bool) {
        let max_s = self.max_scroll();
        let is_empty = max_s <= 1.0 || self.client_height <= 0.0;
        let overscroll_changed = (self.overscroll_visual - self.prev_overscroll_visual).abs() >= 0.005;
        self.prev_overscroll_visual = self.overscroll_visual;

        let (thumb_y, thumb_scale_y, thumb_base_h, thumb_travel, progress_pct, thumb_base_changed) =
            if is_empty {
                (TRACK_INSET_Y, 1.0, MIN_THUMB_PX, 1.0, 0.0, false)
            } else {
                let effective_track = if self.track_height > 0.0 {
                    self.track_height
                } else {
                    self.client_height
                };
                let track_h = (effective_track - TRACK_INSET_Y * 2.0).max(MIN_THUMB_PX);
                let ratio = self.client_height / self.scroll_height.max(1.0);
                let base_h = clamp((track_h * ratio).round(), MIN_THUMB_PX, (track_h - 12.0).max(MIN_THUMB_PX));
                let travel = (track_h - base_h).max(1.0);
                let progress = clamp(self.current_scroll / max_s, 0.0, 1.0);

                // GPU-only elastic thumb compression via scaleY (ZERO layout!)
                let squeeze = self.overscroll_visual.abs() * 0.55;
                let effective_h = (base_h - squeeze).max(18.0);
                let scale_y = effective_h / base_h;
                let effective_travel = (track_h - effective_h).max(1.0);
                let ty = TRACK_INSET_Y + progress * effective_travel;
                let base_changed = (base_h - self.last_thumb_base_h).abs() >= 0.5;
                if base_changed {
                    self.last_thumb_base_h = base_h;
                }
                (ty, scale_y, base_h, travel, (progress * 100.0).round(), base_changed)
            };

        self.out = ScrollFrameOut {
            scroll_top: self.current_scroll,
            write_scroll_top: if write_scroll_top { 1.0 } else { 0.0 },
            overscroll_px: self.overscroll_visual,
            overscroll_changed: if overscroll_changed { 1.0 } else { 0.0 },
            thumb_y,
            thumb_scale_y,
            thumb_base_h,
            thumb_travel,
            progress_pct,
            is_empty: if is_empty { 1.0 } else { 0.0 },
            is_active: if is_active { 1.0 } else { 0.0 },
            keep_running: if self.running { 1.0 } else { 0.0 },
            max_scroll: max_s,
            thumb_base_changed: if thumb_base_changed { 1.0 } else { 0.0 },
        };
    }
}

pub const MAX_SCROLL_ENGINES: usize = 8;

pub struct ScrollPool {
    pub engines: [ScrollEngine; MAX_SCROLL_ENGINES],
}

impl ScrollPool {
    pub fn new() -> Self {
        Self {
            engines: std::array::from_fn(|_| ScrollEngine::new()),
        }
    }

    pub fn alloc(&mut self, max_bounce: f32, scroll_top: f32, scroll_h: f32, client_h: f32, track_h: f32) -> i32 {
        for (i, eng) in self.engines.iter_mut().enumerate() {
            if !eng.in_use {
                eng.init(max_bounce, scroll_top, scroll_h, client_h, track_h);
                return i as i32;
            }
        }
        -1
    }

    #[inline]
    pub fn get_mut(&mut self, id: usize) -> Option<&mut ScrollEngine> {
        self.engines.get_mut(id)
    }

    #[inline]
    pub fn get(&self, id: usize) -> Option<&ScrollEngine> {
        self.engines.get(id)
    }
}

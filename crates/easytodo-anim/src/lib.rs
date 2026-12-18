//! `easytodo-anim` — Zero-Dependency, High-Refresh-Rate (120–240fps) Pure Rust
//! Animation, Physics, Spring, & Anti-Aliased SDF Halftone Rasterization Engine.
//!
//! Compiles BOTH:
//! - Natively (`rlib`) for Rust unit tests, benchmarks, and shared desktop logic
//! - To WebAssembly (`cdylib`, `wasm32-unknown-unknown`, `opt-level = 3`, SIMD128)
//!   with zero-copy linear memory buffers for in-process 240fps execution inside WebView2.

pub mod deck;
pub mod halftone;
pub mod math;
pub mod motion;
pub mod scroll;

use std::cell::UnsafeCell;

use deck::{
    compute_proximity_slot, deck_wave_delay_ms, resolve_wave_origin_rank, stacked_slot_geometry,
    DeckEngine, DeckMode, ProxEngine, StackedSlotGeom,
};
use halftone::{ChoreographyKind, HalftonePool};
use motion::{FlightAnim, FlipPool, SheetAnim};
use scroll::ScrollPool;

/// Single-threaded WASM engine state (WebView2 renderer thread is single-threaded).
struct EngineState {
    halftone: HalftonePool,
    scroll: ScrollPool,
    deck: DeckEngine,
    prox: ProxEngine,
    flip: FlipPool,
    flight: FlightAnim,
    history_sheet: SheetAnim,
    scratch_geom: StackedSlotGeom,
    scratch_wave: Vec<f32>,
    scratch_prox_query: Vec<f32>,
}

impl EngineState {
    fn new() -> Self {
        Self {
            halftone: HalftonePool::new(),
            scroll: ScrollPool::new(),
            deck: DeckEngine::new(),
            prox: ProxEngine::new(),
            flip: FlipPool::new(),
            flight: FlightAnim::new(),
            history_sheet: SheetAnim::new(),
            scratch_geom: StackedSlotGeom::default(),
            scratch_wave: Vec::with_capacity(64),
            scratch_prox_query: Vec::with_capacity(96),
        }
    }
}

struct GlobalEngine(UnsafeCell<Option<EngineState>>);
unsafe impl Sync for GlobalEngine {}

static ENGINE: GlobalEngine = GlobalEngine(UnsafeCell::new(None));

#[inline]
fn engine() -> &'static mut EngineState {
    unsafe {
        let slot = &mut *ENGINE.0.get();
        if slot.is_none() {
            *slot = Some(EngineState::new());
        }
        slot.as_mut().unwrap_unchecked()
    }
}

// =========================================================================
// Halftone Matrix Wave + Choreography Exports
// =========================================================================

#[no_mangle]
pub extern "C" fn halftone_alloc(
    kind: u32,
    logical_w: f32,
    logical_h: f32,
    dpr: f32,
    is_dark: u32,
    reduced: u32,
    now_ms: f32,
    path_len_override: f32,
    render_pixels: u32,
) -> i32 {
    engine().halftone.alloc(
        ChoreographyKind::from_u32(kind),
        logical_w,
        logical_h,
        dpr,
        is_dark != 0,
        reduced != 0,
        now_ms,
        path_len_override,
        render_pixels != 0,
    )
}

#[no_mangle]
pub extern "C" fn halftone_step(id: i32, now_ms: f32, render_pixels: u32) -> u32 {
    if id < 0 {
        return 0;
    }
    match engine().halftone.slot_mut(id as usize) {
        Some(slot) => u32::from(slot.step(now_ms, render_pixels != 0)),
        None => 0,
    }
}

#[no_mangle]
pub extern "C" fn halftone_release(id: i32) {
    if id >= 0 {
        if let Some(slot) = engine().halftone.slot_mut(id as usize) {
            slot.release();
        }
    }
}

#[no_mangle]
pub extern "C" fn halftone_out_ptr(id: i32) -> *const f32 {
    if id < 0 {
        return std::ptr::null();
    }
    match engine().halftone.slot(id as usize) {
        Some(slot) => &slot.out as *const halftone::HalftoneFrameOut as *const f32,
        None => std::ptr::null(),
    }
}

#[no_mangle]
pub extern "C" fn halftone_rgba_ptr(id: i32) -> *const u8 {
    if id < 0 {
        return std::ptr::null();
    }
    match engine().halftone.slot(id as usize) {
        Some(slot) => slot.rgba.as_ptr(),
        None => std::ptr::null(),
    }
}

#[no_mangle]
pub extern "C" fn halftone_rgba_len(id: i32) -> usize {
    if id < 0 {
        return 0;
    }
    match engine().halftone.slot(id as usize) {
        Some(slot) => slot.rgba.len(),
        None => 0,
    }
}

#[no_mangle]
pub extern "C" fn checkmark_total_length() -> f32 {
    math::checkmark_lut().total_length
}

// =========================================================================
// Linear Elastic Scroll & Scrollbar Physics Exports
// =========================================================================

#[no_mangle]
pub extern "C" fn scroll_alloc(
    max_bounce: f32,
    scroll_top: f32,
    scroll_h: f32,
    client_h: f32,
    track_h: f32,
) -> i32 {
    engine()
        .scroll
        .alloc(max_bounce, scroll_top, scroll_h, client_h, track_h)
}

#[no_mangle]
pub extern "C" fn scroll_release(id: i32) {
    if id >= 0 {
        if let Some(eng) = engine().scroll.get_mut(id as usize) {
            eng.release();
        }
    }
}

#[no_mangle]
pub extern "C" fn scroll_sync_metrics(
    id: i32,
    scroll_top: f32,
    scroll_h: f32,
    client_h: f32,
    track_h: f32,
) {
    if id >= 0 {
        if let Some(eng) = engine().scroll.get_mut(id as usize) {
            eng.sync_metrics(scroll_top, scroll_h, client_h, track_h);
        }
    }
}

#[no_mangle]
pub extern "C" fn scroll_on_wheel(
    id: i32,
    delta_y: f32,
    delta_mode: u32,
    actual_scroll_top: f32,
    now_ms: f32,
) -> u32 {
    if id < 0 {
        return 0;
    }
    match engine().scroll.get_mut(id as usize) {
        Some(eng) => u32::from(eng.on_wheel(delta_y, delta_mode, actual_scroll_top, now_ms)),
        None => 0,
    }
}

#[no_mangle]
pub extern "C" fn scroll_on_native(id: i32, actual_scroll_top: f32, now_ms: f32) {
    if id >= 0 {
        if let Some(eng) = engine().scroll.get_mut(id as usize) {
            eng.on_native_scroll(actual_scroll_top, now_ms);
        }
    }
}

#[no_mangle]
pub extern "C" fn scroll_to_y(
    id: i32,
    top: f32,
    actual_scroll_top: f32,
    instant: u32,
    now_ms: f32,
) {
    if id >= 0 {
        if let Some(eng) = engine().scroll.get_mut(id as usize) {
            eng.scroll_to_y(top, actual_scroll_top, instant != 0, now_ms);
        }
    }
}

#[no_mangle]
pub extern "C" fn scroll_begin_thumb(id: i32, actual_scroll_top: f32, now_ms: f32) {
    if id >= 0 {
        if let Some(eng) = engine().scroll.get_mut(id as usize) {
            eng.begin_thumb_drag(actual_scroll_top, now_ms);
        }
    }
}

#[no_mangle]
pub extern "C" fn scroll_set_thumb(id: i32, next_top: f32, over_drag_px: f32, now_ms: f32) {
    if id >= 0 {
        if let Some(eng) = engine().scroll.get_mut(id as usize) {
            eng.set_thumb_drag(next_top, over_drag_px, now_ms);
        }
    }
}

#[no_mangle]
pub extern "C" fn scroll_end_thumb(id: i32, now_ms: f32) {
    if id >= 0 {
        if let Some(eng) = engine().scroll.get_mut(id as usize) {
            eng.end_thumb_drag(now_ms);
        }
    }
}

#[no_mangle]
pub extern "C" fn scroll_tick(id: i32, now_ms: f32) -> u32 {
    if id < 0 {
        return 0;
    }
    match engine().scroll.get_mut(id as usize) {
        Some(eng) => u32::from(eng.tick(now_ms)),
        None => 0,
    }
}

#[no_mangle]
pub extern "C" fn scroll_out_ptr(id: i32) -> *const f32 {
    if id < 0 {
        return std::ptr::null();
    }
    match engine().scroll.get(id as usize) {
        Some(eng) => &eng.out as *const scroll::ScrollFrameOut as *const f32,
        None => std::ptr::null(),
    }
}

// =========================================================================
// Deck Spring Engine + Proximity Wave + Pure Layout Geometry Exports
// =========================================================================

#[no_mangle]
pub extern "C" fn deck_snap(
    mode: u32,
    card_count: u32,
    stage_h: f32,
    chrome_h: f32,
    reduced: u32,
) {
    engine().deck.snap_state(
        DeckMode::from_u32(mode),
        card_count as usize,
        stage_h,
        chrome_h,
        reduced != 0,
    );
}

#[no_mangle]
pub extern "C" fn deck_transition(
    mode: u32,
    card_count: u32,
    target_stage_h: f32,
    chrome_h: f32,
    origin_rank: f32,
    reduced: u32,
) {
    engine().deck.transition(
        DeckMode::from_u32(mode),
        card_count as usize,
        target_stage_h,
        chrome_h,
        origin_rank,
        reduced != 0,
    );
}

#[no_mangle]
pub extern "C" fn deck_set_stage_height(target_stage_h: f32, chrome_h: f32, instant: u32) {
    engine()
        .deck
        .set_target_stage_height(target_stage_h, chrome_h, instant != 0);
}

#[no_mangle]
pub extern "C" fn deck_tick(dt_sec: f32) -> u32 {
    u32::from(engine().deck.tick(dt_sec))
}

#[no_mangle]
pub extern "C" fn deck_header_ptr() -> *const f32 {
    &engine().deck.header as *const deck::DeckFrameHeader as *const f32
}

#[no_mangle]
pub extern "C" fn deck_slots_ptr() -> *const f32 {
    engine().deck.slots_out.as_ptr()
}

#[no_mangle]
pub extern "C" fn prox_set_target(count: u32, focal: f32, hovering: u32, reduced: u32) {
    engine()
        .prox
        .set_target(count as usize, focal, hovering != 0, reduced != 0);
}

#[no_mangle]
pub extern "C" fn prox_set_hovering(hovering: u32) {
    engine().prox.set_hovering(hovering != 0);
}

#[no_mangle]
pub extern "C" fn prox_clear() {
    engine().prox.clear();
}

#[no_mangle]
pub extern "C" fn prox_tick(dt_sec: f32) -> u32 {
    u32::from(engine().prox.tick(dt_sec))
}

#[no_mangle]
pub extern "C" fn prox_slots_ptr() -> *const f32 {
    engine().prox.slots_out.as_ptr()
}

// Pure geometry queries (single source of truth for popoverLayout.ts & tests)
#[no_mangle]
pub extern "C" fn query_stacked_slot_geom(index: u32, is_peeking: u32) -> *const f32 {
    let eng = engine();
    eng.scratch_geom = stacked_slot_geometry(index as usize, is_peeking != 0);
    &eng.scratch_geom as *const StackedSlotGeom as *const f32
}

#[no_mangle]
pub extern "C" fn query_wave_origin_rank(
    has_pointer: u32,
    pointer_y: f32,
    deck_top: f32,
    deck_height: f32,
    count: u32,
) -> f32 {
    resolve_wave_origin_rank(
        has_pointer != 0,
        pointer_y,
        deck_top,
        deck_height,
        count as usize,
    )
}

#[no_mangle]
pub extern "C" fn query_deck_wave_delays(
    count: u32,
    origin_rank: f32,
    is_expand: u32,
    reduced: u32,
) -> *const f32 {
    let eng = engine();
    let n = (count as usize).min(deck::MAX_DECK_CARDS);
    eng.scratch_wave.clear();
    eng.scratch_wave.reserve(n * 2);
    for i in 0..n {
        let (sd, rd) = deck_wave_delay_ms(i, n, origin_rank, is_expand != 0, reduced != 0);
        eng.scratch_wave.push(sd);
        eng.scratch_wave.push(rd);
    }
    eng.scratch_wave.as_ptr()
}

#[no_mangle]
pub extern "C" fn query_expanded_proximity(
    count: u32,
    has_focal: u32,
    focal_index: f32,
    strength: f32,
    reduced: u32,
) -> *const f32 {
    let eng = engine();
    let n = (count as usize).min(deck::MAX_DECK_CARDS);
    eng.scratch_prox_query.clear();
    eng.scratch_prox_query.reserve(n * 3);
    for i in 0..n {
        let (y, s, p) = if has_focal != 0 {
            compute_proximity_slot(i, n, focal_index, strength, reduced != 0)
        } else {
            (0.0, 1.0, 0.0)
        };
        eng.scratch_prox_query.push(y);
        eng.scratch_prox_query.push(s);
        eng.scratch_prox_query.push(p);
    }
    eng.scratch_prox_query.as_ptr()
}

// =========================================================================
// Interruptible FLIP Springs, Pure-Compositor Quick-Add Flight, & History Sheet
// =========================================================================

#[no_mangle]
pub extern "C" fn flip_trigger(slot_idx: u32, dx: f32, dy: f32, omega: f32, zeta: f32) {
    engine()
        .flip
        .trigger(slot_idx as usize, dx, dy, omega, zeta);
}

#[no_mangle]
pub extern "C" fn flip_cancel(slot_idx: u32) {
    engine().flip.cancel(slot_idx as usize);
}

#[no_mangle]
pub extern "C" fn flip_clear_all() {
    engine().flip.clear_all();
}

#[no_mangle]
pub extern "C" fn flip_tick(dt_sec: f32) -> u32 {
    u32::from(engine().flip.tick(dt_sec))
}

#[no_mangle]
pub extern "C" fn flip_out_ptr() -> *const f32 {
    engine().flip.out.as_ptr()
}

#[no_mangle]
pub extern "C" fn flight_start(
    start_x: f32,
    start_y: f32,
    start_w: f32,
    start_h: f32,
    dest_x: f32,
    dest_y: f32,
    dest_w: f32,
    dest_h: f32,
    reduced: u32,
) {
    engine().flight.start(
        start_x,
        start_y,
        start_w,
        start_h,
        dest_x,
        dest_y,
        dest_w,
        dest_h,
        reduced != 0,
    );
}

#[no_mangle]
pub extern "C" fn flight_cancel() {
    engine().flight.cancel();
}

#[no_mangle]
pub extern "C" fn flight_tick(dt_sec: f32) -> u32 {
    u32::from(engine().flight.tick(dt_sec))
}

#[no_mangle]
pub extern "C" fn flight_out_ptr() -> *const f32 {
    &engine().flight.out as *const motion::FlightFrameOut as *const f32
}

#[no_mangle]
pub extern "C" fn sheet_set_open(open: u32, instant: u32, reduced: u32) {
    engine()
        .history_sheet
        .set_open(open != 0, instant != 0, reduced != 0);
}

#[no_mangle]
pub extern "C" fn sheet_tick(dt_sec: f32) -> u32 {
    u32::from(engine().history_sheet.tick(dt_sec))
}

#[no_mangle]
pub extern "C" fn sheet_out_ptr() -> *const f32 {
    &engine().history_sheet.out as *const motion::SheetFrameOut as *const f32
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn analytical_spring_is_framerate_independent() {
        // Stepping 120 frames at 1/240s must match stepping 30 frames at 1/60s!
        let mut s_240 = math::Spring1D::new(0.0, 16.0, 0.92);
        s_240.set_target(100.0, 16.0, 0.92);
        for _ in 0..120 {
            s_240.step(1.0 / 240.0, 0.001, 0.001);
        }

        let mut s_60 = math::Spring1D::new(0.0, 16.0, 0.92);
        s_60.set_target(100.0, 16.0, 0.92);
        for _ in 0..30 {
            s_60.step(1.0 / 60.0, 0.001, 0.001);
        }

        assert!(
            (s_240.value - s_60.value).abs() < 1e-3,
            "240Hz={} vs 60Hz={}",
            s_240.value,
            s_60.value
        );
        assert!(
            (s_240.velocity - s_60.velocity).abs() < 1e-2,
            "v240={} vs v60={}",
            s_240.velocity,
            s_60.velocity
        );
    }

    #[test]
    fn checkmark_bezier_lut_endpoints_and_length() {
        let lut = math::checkmark_lut();
        assert!(lut.total_length > 40.0 && lut.total_length < 50.0);
        let (x0, y0) = lut.sample_progress(0.0);
        assert!((x0 - 4.5).abs() < 1e-3 && (y0 - 15.2).abs() < 1e-3);
        let (x1, y1) = lut.sample_progress(1.0);
        assert!((x1 - 37.5).abs() < 1e-3 && (y1 - 4.4).abs() < 1e-3);
    }

    #[test]
    fn halftone_sdf_rasterizer_produces_visible_dots_and_dirty_rect() {
        let mut slot = halftone::HalftoneSlot::new();
        slot.start(
            ChoreographyKind::TodoComplete,
            356.0,
            44.0,
            2.0,
            true,
            false,
            0.0,
            0.0,
            true,
        );
        // Mid-sweep at 720ms (sweep runs 445..1010ms)
        let running = slot.step(720.0, true);
        assert!(running);
        assert!(slot.out.dirty_w > 40.0 && slot.out.dirty_h > 20.0);
        let non_zero_alpha = slot.rgba.chunks_exact(4).filter(|px| px[3] > 0).count();
        assert!(non_zero_alpha > 200, "expected rasterized dots, got {non_zero_alpha}");
        // End of animation clears dirty region cleanly
        let running_end = slot.step(1040.0, true);
        assert!(!running_end);
        assert_eq!(slot.out.done, 1.0);
        let remaining_alpha = slot.rgba.chunks_exact(4).filter(|px| px[3] > 0).count();
        assert_eq!(remaining_alpha, 0, "final frame should clear previous dots");
    }

    #[test]
    fn halftone_rasterizer_meets_240fps_frame_budget() {
        let mut slot = halftone::HalftoneSlot::new();
        slot.start(
            ChoreographyKind::TodoComplete,
            356.0,
            44.0,
            2.0,
            true,
            false,
            0.0,
            0.0,
            true,
        );
        // Warm up LUTs
        slot.step(600.0, true);

        let frames = 120;
        let t0 = Instant::now();
        for i in 0..frames {
            let ms = 460.0 + (i as f32) * (540.0 / frames as f32);
            slot.step(ms, true);
        }
        let avg_us = t0.elapsed().as_micros() as f64 / frames as f64;
        // Budget at 240Hz is 4166us; Rust SDF rasterizer should easily stay far below 2000us even in debug!
        assert!(avg_us < 3500.0, "halftone frame too slow: {avg_us:.1} us");
    }

    #[test]
    fn scroll_engine_crosses_boundary_and_rebounds_monotonically() {
        let mut eng = scroll::ScrollEngine::new();
        eng.init(18.0, 20.0, 900.0, 300.0, 300.0);
        let accepted = eng.on_wheel(-120.0, 0, 20.0, 100.0);
        assert!(accepted);

        let mut max_overscroll = 0.0f32;
        let mut now = 104.0;
        for _ in 0..240 {
            let keep = eng.tick(now);
            max_overscroll = max_overscroll.max(eng.out.overscroll_px);
            assert!(eng.out.overscroll_px >= -0.01, "overscroll flipped sign: {}", eng.out.overscroll_px);
            if !keep {
                break;
            }
            now += 4.167; // 240Hz
        }
        assert!(max_overscroll > 2.0, "expected elastic bounce at top edge, got {max_overscroll}");
        assert_eq!(eng.out.overscroll_px, 0.0);
    }

    #[test]
    fn deck_engine_interrupts_mid_flight_smoothly() {
        let mut deck = DeckEngine::new();
        deck.snap_state(DeckMode::Stacked, 8, 87.0, 123.0, false);
        deck.transition(DeckMode::Expanded, 8, 360.0, 123.0, 2.0, false);
        // Run 60ms of expand
        for _ in 0..14 {
            deck.tick(1.0 / 240.0);
        }
        let mid_h = deck.header.stage_height;
        assert!(mid_h > 100.0 && mid_h < 350.0);
        // Interrupt mid-flight back to Stacked — must not jump!
        deck.transition(DeckMode::Stacked, 8, 87.0, 123.0, 0.0, false);
        assert!((deck.header.stage_height - mid_h).abs() < 0.01);
        for _ in 0..400 {
            if !deck.tick(1.0 / 240.0) {
                break;
            }
        }
        assert!((deck.header.stage_height - 87.0).abs() < 0.2);
        assert_eq!(deck.header.active, 0.0);
    }

    #[test]
    fn flip_and_flight_and_sheet_settle_cleanly() {
        let mut flip = FlipPool::new();
        flip.trigger(0, 0.0, -52.0, 18.0, 0.96);
        assert!(flip.any_active);
        for _ in 0..400 {
            if !flip.tick(1.0 / 240.0) {
                break;
            }
        }
        assert!(!flip.any_active);
        assert_eq!(flip.out[1], 0.0);

        let mut flight = FlightAnim::new();
        flight.start(0.0, 44.0, 380.0, 42.0, 12.0, 96.0, 356.0, 44.0, false);
        assert!(flight.active);
        for _ in 0..200 {
            if !flight.tick(1.0 / 240.0) {
                break;
            }
        }
        assert!(!flight.active);
        assert_eq!(flight.out.done, 1.0);
        assert_eq!(flight.out.slot_opacity, 1.0);

        let mut sheet = SheetAnim::new();
        sheet.set_open(true, false, false);
        for _ in 0..300 {
            if !sheet.tick(1.0 / 240.0) {
                break;
            }
        }
        assert!(!sheet.active);
        assert!((sheet.out.progress - 1.0).abs() < 0.01);
        assert_eq!(sheet.out.y_pct, 0.0);
    }
}

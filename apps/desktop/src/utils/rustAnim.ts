import { ANIM_WASM_BASE64 } from '../wasm/easytodo_anim_wasm.ts';

export interface RustAnimExports {
  memory: WebAssembly.Memory;

  // Halftone & Choreography
  halftone_alloc: (
    kind: number,
    logicalW: number,
    logicalH: number,
    dpr: number,
    isDark: number,
    reduced: number,
    nowMs: number,
    pathLenOverride: number,
    renderPixels: number,
  ) => number;
  halftone_step: (id: number, nowMs: number, renderPixels: number) => number;
  halftone_release: (id: number) => void;
  halftone_out_ptr: (id: number) => number;
  halftone_rgba_ptr: (id: number) => number;
  halftone_rgba_len: (id: number) => number;
  checkmark_total_length: () => number;

  // Scroll & Overscroll
  scroll_alloc: (
    maxBounce: number,
    scrollTop: number,
    scrollH: number,
    clientH: number,
    trackH: number,
  ) => number;
  scroll_release: (id: number) => void;
  scroll_sync_metrics: (
    id: number,
    scrollTop: number,
    scrollH: number,
    clientH: number,
    trackH: number,
  ) => void;
  scroll_on_wheel: (
    id: number,
    deltaY: number,
    deltaMode: number,
    actualScrollTop: number,
    nowMs: number,
  ) => number;
  scroll_on_native: (id: number, actualScrollTop: number, nowMs: number) => void;
  scroll_to_y: (
    id: number,
    top: number,
    actualScrollTop: number,
    instant: number,
    nowMs: number,
  ) => void;
  scroll_begin_thumb: (id: number, actualScrollTop: number, nowMs: number) => void;
  scroll_set_thumb: (id: number, nextTop: number, overDragPx: number, nowMs: number) => void;
  scroll_end_thumb: (id: number, nowMs: number) => void;
  scroll_tick: (id: number, nowMs: number) => number;
  scroll_out_ptr: (id: number) => number;

  // Deck Springs + Proximity + Pure Queries
  deck_snap: (
    mode: number,
    cardCount: number,
    stageH: number,
    chromeH: number,
    reduced: number,
  ) => void;
  deck_transition: (
    mode: number,
    cardCount: number,
    targetStageH: number,
    chromeH: number,
    originRank: number,
    reduced: number,
  ) => void;
  deck_set_stage_height: (targetStageH: number, chromeH: number, instant: number) => void;
  deck_tick: (dtSec: number) => number;
  deck_header_ptr: () => number;
  deck_slots_ptr: () => number;

  prox_set_target: (count: number, focal: number, hovering: number, reduced: number) => void;
  prox_set_hovering: (hovering: number) => void;
  prox_clear: () => void;
  prox_tick: (dtSec: number) => number;
  prox_slots_ptr: () => number;

  query_stacked_slot_geom: (index: number, isPeeking: number) => number;
  query_wave_origin_rank: (
    hasPointer: number,
    pointerY: number,
    deckTop: number,
    deckHeight: number,
    count: number,
  ) => number;
  query_deck_wave_delays: (
    count: number,
    originRank: number,
    isExpand: number,
    reduced: number,
  ) => number;
  query_expanded_proximity: (
    count: number,
    hasFocal: number,
    focalIndex: number,
    strength: number,
    reduced: number,
  ) => number;

  // FLIP, Flight Morph, History Sheet
  flip_trigger: (slotIdx: number, dx: number, dy: number, omega: number, zeta: number) => void;
  flip_cancel: (slotIdx: number) => void;
  flip_clear_all: () => void;
  flip_tick: (dtSec: number) => number;
  flip_out_ptr: () => number;

  flight_start: (
    startX: number,
    startY: number,
    startW: number,
    startH: number,
    destX: number,
    destY: number,
    destW: number,
    destH: number,
    reduced: number,
  ) => void;
  flight_cancel: () => void;
  flight_tick: (dtSec: number) => number;
  flight_out_ptr: () => number;

  sheet_set_open: (open: number, instant: number, reduced: number) => void;
  sheet_tick: (dtSec: number) => number;
  sheet_out_ptr: () => number;
}

function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const len = binary.length;
  const out = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

const wasmBytes = decodeBase64Bytes(ANIM_WASM_BASE64);
const instantiated = await WebAssembly.instantiate(wasmBytes, {});
export const rustAnim = instantiated.instance.exports as unknown as RustAnimExports;

// Cached full-memory views (refreshed ONLY when WebAssembly.Memory grows — zero per-frame allocation)
let cachedBuffer: ArrayBuffer | null = null;
let cachedF32 = new Float32Array(0);
let cachedU8Clamped = new Uint8ClampedArray(0);

function ensureMemoryViews(): ArrayBuffer {
  const buf = rustAnim.memory.buffer;
  if (buf !== cachedBuffer) {
    cachedBuffer = buf;
    cachedF32 = new Float32Array(buf);
    cachedU8Clamped = new Uint8ClampedArray(buf);
  }
  return buf;
}

/** Returns a zero-copy Float32Array view over WASM linear memory at byte pointer `ptr`. */
export function wasmF32View(ptr: number, len: number): Float32Array {
  ensureMemoryViews();
  const start = ptr >>> 2;
  return cachedF32.subarray(start, start + len);
}

/** Returns a zero-copy Uint8ClampedArray view over WASM linear memory at byte pointer `ptr`. */
export function wasmU8ClampedView(ptr: number, len: number): Uint8ClampedArray<ArrayBuffer> {
  ensureMemoryViews();
  return cachedU8Clamped.subarray(ptr, ptr + len) as Uint8ClampedArray<ArrayBuffer>;
}

/**
 * Unified single-rAF Frame Orchestrator.
 * Steps ALL active Rust animations (scroll, deck springs, proximity ripple, FLIP,
 * quick-add flight, history sheet, halftone waves) inside ONE requestAnimationFrame
 * callback per VSync — zero competing rAF loops, 0% CPU when idle.
 */
export type FrameTask = (nowMs: number, dtSec: number) => boolean;

class FrameOrchestrator {
  private tasks = new Set<FrameTask>();
  private rafId = 0;
  private lastNow = 0;

  add(task: FrameTask): void {
    this.tasks.add(task);
    this.ensureRunning();
  }

  remove(task: FrameTask): void {
    this.tasks.delete(task);
    if (this.tasks.size === 0 && this.rafId !== 0) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = 0;
      this.lastNow = 0;
    }
  }

  private ensureRunning(): void {
    if (this.rafId !== 0 || this.tasks.size === 0) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this.lastNow = 0;
    this.rafId = requestAnimationFrame(this.step);
  }

  private step = (now: number): void => {
    this.rafId = 0;
    const dt =
      this.lastNow > 0 ? Math.max(0.0005, Math.min(0.05, (now - this.lastNow) * 0.001)) : 1 / 120;
    this.lastNow = now;

    // Snapshot iteration safely handles tasks removing themselves or adding new tasks mid-tick
    for (const task of Array.from(this.tasks)) {
      if (!this.tasks.has(task)) continue;
      const keep = task(now, dt);
      if (!keep) {
        this.tasks.delete(task);
      }
    }

    if (this.tasks.size > 0) {
      this.rafId = requestAnimationFrame(this.step);
    } else {
      this.lastNow = 0;
    }
  };
}

export const frameScheduler = new FrameOrchestrator();

// Enum / Struct Layout Constants mirroring crates/easytodo-anim
export const CHOREO_TODO_COMPLETE = 0;
export const CHOREO_TODO_UNDO = 1;
export const CHOREO_TODO_DELETE = 2;
export const CHOREO_TODO_RESTORE_DELETE = 3;
export const CHOREO_TOAST_COMPLETE = 4;
export const CHOREO_TOAST_UNDO = 5;

export const MASK_HIDDEN = 0;
export const MASK_FULL = 1;
export const MASK_ACTIVE = 2;

export const DECK_MODE_STACKED = 0;
export const DECK_MODE_PEEKING = 1;
export const DECK_MODE_EXPANDED = 2;

export const DECK_HEADER_LEN = 16;
export const DECK_SLOT_STRIDE = 5;
export const PROX_SLOT_STRIDE = 3;
export const FLIP_SLOT_STRIDE = 4;
export const MAX_FLIP_SLOTS = 64;
export const FLIGHT_OUT_LEN = 16;
export const SHEET_OUT_LEN = 6;
export const HALFTONE_OUT_LEN = 24;
export const SCROLL_OUT_LEN = 14;

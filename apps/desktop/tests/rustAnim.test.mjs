import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHOREO_TODO_COMPLETE,
  DECK_HEADER_LEN,
  DECK_MODE_EXPANDED,
  DECK_MODE_STACKED,
  DECK_SLOT_STRIDE,
  FLIGHT_OUT_LEN,
  FLIP_SLOT_STRIDE,
  HALFTONE_OUT_LEN,
  MAX_FLIP_SLOTS,
  PROX_SLOT_STRIDE,
  rustAnim,
  SCROLL_OUT_LEN,
  SHEET_OUT_LEN,
  wasmF32View,
  wasmU8ClampedView,
} from '../src/utils/rustAnim.ts';

test('Rust WASM Halftone SDF rasterizer renders anti-aliased RGBA pixels and clears dirty rects cleanly', () => {
  const id = rustAnim.halftone_alloc(CHOREO_TODO_COMPLETE, 356, 44, 2, 1, 0, 0, 0, 1);
  assert.ok(id >= 0);

  const running = rustAnim.halftone_step(id, 720, 1);
  assert.equal(running, 1);

  const out = wasmF32View(rustAnim.halftone_out_ptr(id), HALFTONE_OUT_LEN);
  const dirtyW = out[17] | 0;
  const dirtyH = out[18] | 0;
  const canvasW = out[19] | 0;
  const canvasH = out[20] | 0;
  assert.ok(dirtyW > 40 && dirtyH > 20, `expected dirty rect, got ${dirtyW}x${dirtyH}`);
  assert.equal(canvasW, (356 + 28) * 2);
  assert.equal(canvasH, (44 + 24) * 2);

  const ptr = rustAnim.halftone_rgba_ptr(id);
  const len = rustAnim.halftone_rgba_len(id);
  const rgba = wasmU8ClampedView(ptr, len);
  let litPixels = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] > 0) litPixels++;
  }
  assert.ok(litPixels > 200, `expected anti-aliased halftone pixels, got ${litPixels}`);

  // Final frame must clear previous dots completely
  const still = rustAnim.halftone_step(id, 1040, 1);
  assert.equal(still, 0);
  const rgbaAfter = wasmU8ClampedView(rustAnim.halftone_rgba_ptr(id), rustAnim.halftone_rgba_len(id));
  let leftover = 0;
  for (let i = 3; i < rgbaAfter.length; i += 4) {
    if (rgbaAfter[i] > 0) leftover++;
  }
  assert.equal(leftover, 0);
  rustAnim.halftone_release(id);
});

test('Rust WASM ScrollEngine runs elastic boundary crossing and GPU scaleY thumb compression', () => {
  const id = rustAnim.scroll_alloc(18, 12, 900, 300, 300);
  assert.ok(id >= 0);

  const accepted = rustAnim.scroll_on_wheel(id, -120, 0, 12, 100);
  assert.equal(accepted, 1);

  let peakOverscroll = 0;
  let minThumbScaleY = 1;
  let now = 104.167;
  for (let i = 0; i < 300; i++) {
    const keep = rustAnim.scroll_tick(id, now);
    const out = wasmF32View(rustAnim.scroll_out_ptr(id), SCROLL_OUT_LEN);
    peakOverscroll = Math.max(peakOverscroll, out[2]);
    minThumbScaleY = Math.min(minThumbScaleY, out[5]);
    assert.ok(out[2] >= -0.01, `monotonic rebound violated: ${out[2]}`);
    if (!keep) break;
    now += 4.167;
  }

  assert.ok(peakOverscroll > 2, `expected top overscroll > 2px, got ${peakOverscroll}`);
  assert.ok(minThumbScaleY < 0.99, `expected elastic thumb scaleY compression, got ${minThumbScaleY}`);
  rustAnim.scroll_release(id);
});

test('Rust WASM DeckEngine, Proximity, FLIP, Flight, and Sheet engines settle smoothly and preserve mid-flight continuity', () => {
  // Deck expand -> mid-flight interrupt -> collapse
  rustAnim.deck_snap(DECK_MODE_STACKED, 10, 87, 123, 0);
  rustAnim.deck_transition(DECK_MODE_EXPANDED, 10, 360, 123, 2, 0);
  for (let i = 0; i < 16; i++) rustAnim.deck_tick(1 / 240);
  const midH = wasmF32View(rustAnim.deck_header_ptr(), DECK_HEADER_LEN)[0];
  assert.ok(midH > 100 && midH < 350);

  rustAnim.deck_transition(DECK_MODE_STACKED, 10, 87, 123, 0, 0);
  const afterFlipH = wasmF32View(rustAnim.deck_header_ptr(), DECK_HEADER_LEN)[0];
  assert.ok(Math.abs(afterFlipH - midH) < 0.05, 'mid-flight reversal must never jump');

  for (let i = 0; i < 400; i++) {
    if (!rustAnim.deck_tick(1 / 240)) break;
  }
  const settledHeader = wasmF32View(rustAnim.deck_header_ptr(), DECK_HEADER_LEN);
  assert.ok(Math.abs(settledHeader[0] - 87) < 0.2);
  assert.equal(settledHeader[9], 0);

  // Proximity wave
  rustAnim.prox_set_target(10, 3.0, 1, 0);
  for (let i = 0; i < 200; i++) {
    if (!rustAnim.prox_tick(1 / 240)) break;
  }
  const proxBuf = wasmF32View(rustAnim.prox_slots_ptr(), 10 * PROX_SLOT_STRIDE);
  assert.equal(proxBuf[3 * PROX_SLOT_STRIDE], 0);
  assert.ok(proxBuf[3 * PROX_SLOT_STRIDE + 1] > 1.008);
  rustAnim.prox_clear();

  // FLIP + Flight + Sheet
  rustAnim.flip_clear_all();
  rustAnim.flip_trigger(0, 0, -52, 19, 0.96);
  for (let i = 0; i < 300; i++) {
    if (!rustAnim.flip_tick(1 / 240)) break;
  }
  const flipBuf = wasmF32View(rustAnim.flip_out_ptr(), MAX_FLIP_SLOTS * FLIP_SLOT_STRIDE);
  assert.equal(flipBuf[2], 0);

  rustAnim.flight_start(0, 44, 380, 42, 12, 96, 356, 44, 0);
  for (let i = 0; i < 300; i++) {
    if (!rustAnim.flight_tick(1 / 240)) break;
  }
  const flightOut = wasmF32View(rustAnim.flight_out_ptr(), FLIGHT_OUT_LEN);
  assert.equal(flightOut[15], 1);
  assert.equal(flightOut[14], 1);

  rustAnim.sheet_set_open(1, 0, 0);
  for (let i = 0; i < 300; i++) {
    if (!rustAnim.sheet_tick(1 / 240)) break;
  }
  const sheetOut = wasmF32View(rustAnim.sheet_out_ptr(), SHEET_OUT_LEN);
  assert.equal(sheetOut[0], 0);
  assert.equal(sheetOut[2], 0);
});

test('Combined worst-case 240Hz workload (20-card deck + proximity + scroll + FLIP + 2x DPR Halftone SDF) stays well under 1ms/frame', () => {
  const halftoneId = rustAnim.halftone_alloc(CHOREO_TODO_COMPLETE, 356, 44, 2, 1, 0, 0, 0, 1);
  const scrollId = rustAnim.scroll_alloc(18, 100, 1200, 360, 360);
  rustAnim.scroll_on_wheel(scrollId, 160, 0, 100, 0);
  rustAnim.deck_snap(DECK_MODE_STACKED, 20, 87, 123, 0);
  rustAnim.deck_transition(DECK_MODE_EXPANDED, 20, 380, 123, 3, 0);
  rustAnim.prox_set_target(20, 4.5, 1, 0);
  for (let i = 0; i < 10; i++) {
    rustAnim.flip_trigger(i, 0, -52, 19, 0.96);
  }
  rustAnim.flight_start(0, 44, 380, 42, 12, 96, 356, 44, 0);
  rustAnim.sheet_set_open(1, 0, 0);

  // Warmup V8 TurboFan / Liftoff JIT
  for (let i = 0; i < 10; i++) {
    rustAnim.halftone_step(halftoneId, 500 + i * 4, 1);
    rustAnim.deck_tick(1 / 240);
    rustAnim.prox_tick(1 / 240);
    rustAnim.scroll_tick(scrollId, i * 4.167);
    rustAnim.flip_tick(1 / 240);
    rustAnim.flight_tick(1 / 240);
    rustAnim.sheet_tick(1 / 240);
  }

  const frames = 120;
  const t0 = performance.now();
  for (let i = 0; i < frames; i++) {
    const ms = 540 + i * 4.0;
    rustAnim.halftone_step(halftoneId, ms, 1);
    rustAnim.deck_tick(1 / 240);
    rustAnim.prox_tick(1 / 240);
    rustAnim.scroll_tick(scrollId, 50 + i * 4.167);
    rustAnim.flip_tick(1 / 240);
    rustAnim.flight_tick(1 / 240);
    rustAnim.sheet_tick(1 / 240);
    // Read all zero-copy views
    wasmF32View(rustAnim.deck_header_ptr(), DECK_HEADER_LEN);
    wasmF32View(rustAnim.deck_slots_ptr(), 20 * DECK_SLOT_STRIDE);
    wasmF32View(rustAnim.halftone_out_ptr(halftoneId), HALFTONE_OUT_LEN);
  }
  const avgMs = (performance.now() - t0) / frames;

  rustAnim.halftone_release(halftoneId);
  rustAnim.scroll_release(scrollId);
  rustAnim.prox_clear();
  rustAnim.flip_clear_all();
  rustAnim.flight_cancel();

  // 240Hz total frame budget is 4.167ms; combined Rust WASM engine must stay under 1.0ms/frame!
  assert.ok(avgMs < 1.0, `combined 240Hz WASM workload averaged ${avgMs.toFixed(3)}ms/frame (limit 1.0ms)`);
});

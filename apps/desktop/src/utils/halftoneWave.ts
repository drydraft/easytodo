import {
  CHOREO_TOAST_COMPLETE,
  CHOREO_TOAST_UNDO,
  CHOREO_TODO_COMPLETE,
  CHOREO_TODO_DELETE,
  CHOREO_TODO_RESTORE_DELETE,
  CHOREO_TODO_UNDO,
  frameScheduler,
  HALFTONE_OUT_LEN,
  MASK_ACTIVE,
  MASK_FULL,
  MASK_HIDDEN,
  rustAnim,
  wasmF32View,
  wasmU8ClampedView,
  type FrameTask,
} from './rustAnim.ts';

export type HalftoneDirection = 'complete' | 'undo' | 'delete';
type CardDirection = HalftoneDirection | 'restore-delete';
export type ThemeMode = 'dark' | 'light';

export const TOAST_COMPLETE_MS = 900;
export const TOAST_UNDO_MS = 680;
export const TODO_COMPLETE_MS = 1040;
export const TODO_UNDO_MS = 980;
export const TODO_DELETE_MS = 560;
export const TODO_RESTORE_DELETE_MS = 620;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function detectThemeMode(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content;
    if (meta === 'dark' || meta === 'light') return meta;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

function buildStaticMaskGradient(
  direction: CardDirection,
  modeType: 'dissolve' | 'materialize',
  p0Pct: number,
  p1Pct: number,
): string {
  const mid = ((p0Pct + p1Pct) * 0.5).toFixed(2);
  const a = p0Pct.toFixed(2);
  const b = p1Pct.toFixed(2);
  if (modeType === 'materialize') {
    if (direction === 'restore-delete') {
      // L->R reveal: left half opaque #000, right half transparent
      return `linear-gradient(102deg, #000 0%, #000 ${a}%, rgba(0,0,0,0.46) ${mid}%, transparent ${b}%, transparent 100%)`;
    }
    // R->L reveal (undo): left half transparent, right half opaque #000
    return `linear-gradient(78deg, transparent 0%, transparent ${a}%, rgba(0,0,0,0.46) ${mid}%, #000 ${b}%, #000 100%)`;
  }
  if (direction === 'undo' || direction === 'delete') {
    // R->L dissolve: left half opaque #000, right half transparent
    return `linear-gradient(78deg, #000 0%, #000 ${a}%, rgba(0,0,0,0.42) ${mid}%, transparent ${b}%, transparent 100%)`;
  }
  // L->R dissolve (complete): left half transparent, right half opaque #000
  return `linear-gradient(102deg, transparent 0%, transparent ${a}%, rgba(0,0,0,0.42) ${mid}%, #000 ${b}%, #000 100%)`;
}

interface MaskTracker {
  mode: number;
  baked: boolean;
  gradient: string;
}

function applyRustSurfaceMask(
  el: HTMLElement,
  out: Float32Array,
  direction: CardDirection,
  modeType: 'dissolve' | 'materialize',
  tracker: MaskTracker,
) {
  const maskMode = out[9];
  if (maskMode === MASK_HIDDEN) {
    if (tracker.mode !== MASK_HIDDEN) {
      tracker.mode = MASK_HIDDEN;
      el.style.opacity = '0';
      el.style.webkitMaskImage = 'none';
      el.style.maskImage = 'none';
    }
    return;
  }
  if (maskMode === MASK_FULL) {
    if (tracker.mode !== MASK_FULL) {
      tracker.mode = MASK_FULL;
      el.style.opacity = '1';
      el.style.webkitMaskImage = 'none';
      el.style.maskImage = 'none';
    }
    return;
  }
  if (maskMode === MASK_ACTIVE) {
    if (!tracker.baked) {
      tracker.baked = true;
      const maskSpan = out[11];
      const p0Pct = out[12];
      const p1Pct = out[13];
      tracker.gradient = buildStaticMaskGradient(direction, modeType, p0Pct, p1Pct);
      el.style.webkitMaskRepeat = 'no-repeat';
      el.style.maskRepeat = 'no-repeat';
      el.style.webkitMaskSize = `${maskSpan.toFixed(1)}px 100%`;
      el.style.maskSize = `${maskSpan.toFixed(1)}px 100%`;
    }
    if (tracker.mode !== MASK_ACTIVE) {
      tracker.mode = MASK_ACTIVE;
      el.style.opacity = '1';
      el.style.webkitMaskImage = tracker.gradient;
      el.style.maskImage = tracker.gradient;
    }
    const pos = `${out[10].toFixed(1)}px 0px`;
    el.style.webkitMaskPosition = pos;
    el.style.maskPosition = pos;
  }
}

function clearMaskStyles(el: HTMLElement) {
  el.style.webkitMaskImage = '';
  el.style.maskImage = '';
  el.style.webkitMaskSize = '';
  el.style.maskSize = '';
  el.style.webkitMaskPosition = '';
  el.style.maskPosition = '';
  el.style.webkitMaskRepeat = '';
  el.style.maskRepeat = '';
  el.style.opacity = '';
}

interface CanvasBlitCache {
  ctx: CanvasRenderingContext2D | null;
  imageData: ImageData | null;
  buffer: ArrayBuffer | null;
  ptr: number;
  w: number;
  h: number;
}

function blitRustHalftoneCanvas(
  canvas: HTMLCanvasElement,
  slotId: number,
  out: Float32Array,
  cache: CanvasBlitCache,
) {
  const ctx = cache.ctx;
  if (!ctx) return;
  const dw = out[17] | 0;
  const dh = out[18] | 0;
  if (dw <= 0 || dh <= 0) return;

  const cw = out[19] | 0;
  const ch = out[20] | 0;
  if (cw <= 0 || ch <= 0) return;

  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
    cache.imageData = null;
  }

  const ptr = rustAnim.halftone_rgba_ptr(slotId);
  const len = rustAnim.halftone_rgba_len(slotId);
  if (!ptr || len < cw * ch * 4) return;

  const memBuf = rustAnim.memory.buffer;
  if (
    !cache.imageData ||
    cache.buffer !== memBuf ||
    cache.ptr !== ptr ||
    cache.w !== cw ||
    cache.h !== ch
  ) {
    if (typeof ImageData === 'function') {
      const view = wasmU8ClampedView(ptr, cw * ch * 4);
      cache.imageData = new ImageData(view, cw, ch);
      cache.buffer = memBuf;
      cache.ptr = ptr;
      cache.w = cw;
      cache.h = ch;
    } else {
      return;
    }
  }

  const dx = out[15] | 0;
  const dy = out[16] | 0;
  ctx.putImageData(cache.imageData, 0, 0, dx, dy, dw, dh);
}

export interface ToastHalftoneOptions {
  stageEl: HTMLElement;
  cardEl: HTMLElement;
  canvasEl: HTMLCanvasElement;
  direction: HalftoneDirection;
  onDone: () => void;
}

/**
 * Plays the unclipped 6px Halftone Matrix Wave on a toast card.
 * 100% driven by the Rust WASM choreography & anti-aliased SDF rasterizer with
 * zero per-frame layout queries, zero string allocations, and dirty-rect blitting.
 */
export function playToastHalftoneWave({
  stageEl,
  cardEl,
  canvasEl,
  direction,
  onDone,
}: ToastHalftoneOptions): () => void {
  const reduced = prefersReducedMotion();
  const isDark = detectThemeMode() === 'dark';
  const rect = cardEl.getBoundingClientRect();
  const w = Math.max(220, Math.round(rect.width));
  const h = Math.max(46, Math.round(rect.height));
  const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
  const ctx = canvasEl.getContext('2d');
  const renderPixels = ctx !== null;

  const kind = direction === 'undo' ? CHOREO_TOAST_UNDO : CHOREO_TOAST_COMPLETE;
  const t0 = performance.now();
  const slotId = rustAnim.halftone_alloc(
    kind,
    w,
    h,
    dpr,
    isDark ? 1 : 0,
    reduced ? 1 : 0,
    t0,
    0,
    renderPixels ? 1 : 0,
  );

  const maskTracker: MaskTracker = { mode: -1, baked: false, gradient: '' };
  const blitCache: CanvasBlitCache = {
    ctx,
    imageData: null,
    buffer: null,
    ptr: 0,
    w: 0,
    h: 0,
  };

  let cancelled = false;
  let released = false;

  const releaseSlot = () => {
    if (!released) {
      released = true;
      rustAnim.halftone_release(slotId);
    }
  };

  const cleanupStyles = () => {
    stageEl.style.transform = '';
    clearMaskStyles(cardEl);
    if (ctx && canvasEl.width > 0 && canvasEl.height > 0) {
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    }
  };

  const task: FrameTask = (now: number) => {
    if (cancelled) {
      releaseSlot();
      return false;
    }

    const keep = rustAnim.halftone_step(slotId, now, renderPixels ? 1 : 0) !== 0;
    const outPtr = rustAnim.halftone_out_ptr(slotId);
    const out = wasmF32View(outPtr, HALFTONE_OUT_LEN);

    if (!reduced) {
      stageEl.style.transform = `translate3d(${out[0].toFixed(2)}px, 0, 0) scale(${out[1].toFixed(4)})`;
    } else if (stageEl.style.transform !== 'none') {
      stageEl.style.transform = 'none';
    }

    applyRustSurfaceMask(cardEl, out, direction, 'dissolve', maskTracker);
    if (renderPixels) {
      blitRustHalftoneCanvas(canvasEl, slotId, out, blitCache);
    }

    if (keep) {
      return true;
    }

    if (ctx && canvasEl.width > 0 && canvasEl.height > 0) {
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    }
    releaseSlot();
    onDone();
    return false;
  };

  frameScheduler.add(task);

  return () => {
    cancelled = true;
    frameScheduler.remove(task);
    releaseSlot();
    cleanupStyles();
  };
}

export interface TodoCardChoreographyOptions {
  cardEl: HTMLElement;
  surfaceEl: HTMLElement;
  veilEl: HTMLElement;
  checkStageEl: HTMLElement;
  pathEl: SVGPathElement;
  sparkEl: HTMLElement;
  canvasEl: HTMLCanvasElement;
  direction: CardDirection;
  onDone: () => void;
}

/**
 * Plays the Todo Card choreography via the Rust WASM engine:
 * - Complete (L->R emerald, ~1040ms): gray veil -> self-drawing checkmark -> 6px halftone dissolve
 * - Undo (R->L amber, ~980ms): 6px amber halftone materialize -> checkmark retracts -> veil clears
 * - Delete (R->L crimson, ~560ms): crimson veil + shrink pulse -> 6px crimson halftone sweep
 * - Restore delete (L->R crimson, ~620ms): rebuild row from the left as cross fades
 * Zero per-frame layout reads, zero SVG getPointAtLength() calls, zero Canvas2D roundRect calls.
 */
export function playTodoCardChoreography({
  cardEl,
  surfaceEl,
  veilEl,
  checkStageEl,
  pathEl,
  sparkEl,
  canvasEl,
  direction,
  onDone,
}: TodoCardChoreographyOptions): () => void {
  const reduced = prefersReducedMotion();
  const isDark = detectThemeMode() === 'dark';
  const rect = cardEl.getBoundingClientRect();
  const w = Math.max(200, Math.round(rect.width));
  const h = Math.max(40, Math.round(rect.height));
  const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
  const ctx = canvasEl.getContext('2d');
  const renderPixels = ctx !== null;

  const usesCheck = direction === 'complete' || direction === 'undo';
  const rustPathLen = rustAnim.checkmark_total_length();
  const pathLen = usesCheck
    ? typeof pathEl.getTotalLength === 'function'
      ? pathEl.getTotalLength() || rustPathLen
      : rustPathLen
    : 0;
  if (usesCheck) {
    pathEl.style.strokeDasharray = `${pathLen.toFixed(2)}`;
  }
  veilEl.dataset.tone = direction;

  const kindMap: Record<CardDirection, number> = {
    complete: CHOREO_TODO_COMPLETE,
    undo: CHOREO_TODO_UNDO,
    delete: CHOREO_TODO_DELETE,
    'restore-delete': CHOREO_TODO_RESTORE_DELETE,
  };
  const restoring = direction === 'undo' || direction === 'restore-delete';
  const modeType: 'dissolve' | 'materialize' = restoring ? 'materialize' : 'dissolve';

  const t0 = performance.now();
  const slotId = rustAnim.halftone_alloc(
    kindMap[direction],
    w,
    h,
    dpr,
    isDark ? 1 : 0,
    reduced ? 1 : 0,
    t0,
    pathLen,
    renderPixels ? 1 : 0,
  );

  let isSweepingSurface = false;
  const setSweepingSurface = (active: boolean) => {
    if (active === isSweepingSurface) return;
    isSweepingSurface = active;
    if (active) {
      cardEl.style.borderColor = 'transparent';
      cardEl.style.background = 'transparent';
      cardEl.style.boxShadow = 'none';
      surfaceEl.style.background = 'var(--surface-card)';
      surfaceEl.style.boxShadow = 'inset 0 0 0 1px var(--border-card)';
    } else {
      cardEl.style.borderColor = '';
      cardEl.style.background = '';
      cardEl.style.boxShadow = '';
      surfaceEl.style.background = '';
      surfaceEl.style.boxShadow = '';
    }
  };

  const resetVisuals = () => {
    clearMaskStyles(surfaceEl);
    setSweepingSurface(false);
    cardEl.style.transform = '';
    veilEl.style.opacity = '0';
    checkStageEl.style.transform = '';
    sparkEl.style.opacity = '0';
    sparkEl.style.transform = '';
    if (ctx && canvasEl.width > 0 && canvasEl.height > 0) {
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    }
  };

  if (restoring) {
    surfaceEl.style.opacity = '0';
  }
  if (direction === 'restore-delete') {
    setSweepingSurface(true);
  }

  const maskTracker: MaskTracker = {
    mode: restoring ? MASK_HIDDEN : -1,
    baked: false,
    gradient: '',
  };
  const blitCache: CanvasBlitCache = {
    ctx,
    imageData: null,
    buffer: null,
    ptr: 0,
    w: 0,
    h: 0,
  };

  let cancelled = false;
  let released = false;
  let sparkVisible = false;

  const releaseSlot = () => {
    if (!released) {
      released = true;
      rustAnim.halftone_release(slotId);
    }
  };

  const task: FrameTask = (now: number) => {
    if (cancelled) {
      releaseSlot();
      return false;
    }

    const keep = rustAnim.halftone_step(slotId, now, renderPixels ? 1 : 0) !== 0;
    const outPtr = rustAnim.halftone_out_ptr(slotId);
    const out = wasmF32View(outPtr, HALFTONE_OUT_LEN);

    veilEl.style.opacity = out[2].toFixed(3);

    if (usesCheck && out[4] >= 0) {
      pathEl.style.strokeDashoffset = out[4].toFixed(2);
    }

    if (direction === 'restore-delete' || direction === 'delete') {
      if (reduced) {
        if (cardEl.style.transform !== 'none') cardEl.style.transform = 'none';
        if (checkStageEl.style.transform !== 'none') checkStageEl.style.transform = 'none';
      } else {
        cardEl.style.transform = `translate3d(${out[0].toFixed(2)}px, 0, 0) scale(${out[1].toFixed(4)})`;
        checkStageEl.style.transform = `scale(${out[3].toFixed(4)})`;
      }
    } else if (direction === 'complete') {
      if (reduced) {
        if (checkStageEl.style.transform !== 'none') checkStageEl.style.transform = 'none';
      } else {
        checkStageEl.style.transform = `scale(${out[3].toFixed(4)})`;
      }
    } else {
      if (checkStageEl.style.transform !== 'none') checkStageEl.style.transform = 'none';
    }

    const sparkOp = out[5];
    if (sparkOp > 0.002) {
      sparkVisible = true;
      sparkEl.style.opacity = sparkOp.toFixed(3);
      sparkEl.style.transform = `translate3d(${out[6].toFixed(2)}px, ${out[7].toFixed(2)}px, 0) scale(${out[8].toFixed(2)})`;
    } else if (sparkVisible) {
      sparkVisible = false;
      sparkEl.style.opacity = '0';
    }

    setSweepingSurface(out[14] > 0.5);
    applyRustSurfaceMask(surfaceEl, out, direction, modeType, maskTracker);
    if (renderPixels) {
      blitRustHalftoneCanvas(canvasEl, slotId, out, blitCache);
    }

    if (keep) {
      return true;
    }

    if (restoring) {
      resetVisuals();
    } else if (ctx && canvasEl.width > 0 && canvasEl.height > 0) {
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    }
    releaseSlot();
    onDone();
    return false;
  };

  frameScheduler.add(task);

  return () => {
    cancelled = true;
    frameScheduler.remove(task);
    releaseSlot();
    resetVisuals();
  };
}

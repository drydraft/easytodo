import {
  frameScheduler,
  rustAnim,
  SCROLL_OUT_LEN,
  wasmF32View,
  type FrameTask,
} from './rustAnim.ts';

export interface ScrollVisualState {
  scrollTop: number;
  maxScroll: number;
  overscrollPx: number;
  thumbY: number;
  thumbScaleY: number;
  thumbBaseH: number;
  thumbBaseChanged: boolean;
  thumbTravel: number;
  progressPct: number;
  isEmpty: boolean;
  isActive: boolean;
}

export interface LinearScrollController {
  resetToTop: (instant?: boolean) => void;
  scrollToY: (top: number, instant?: boolean) => void;
  beginThumbDrag: () => void;
  setThumbDrag: (targetTop: number, overDragPx: number) => void;
  endThumbDrag: () => void;
  setTrackHeight: (heightPx: number) => void;
  releaseLayer: () => void;
  sync: () => void;
  destroy: () => void;
}

export interface LinearScrollOptions {
  /** Asymptotic maximum visual rubber-band overscroll distance in px (default 18px). */
  maxBouncePx?: number;
  /** Optional guard returning false when scrolling should be bypassed (e.g. compact deck). */
  isEnabled?: () => boolean;
  /** Invoked on every scroll/overscroll visual frame so overlay scrollbars update without React re-renders. */
  onVisualUpdate?: (state: ScrollVisualState) => void;
}

function findNestedScrollable(
  start: EventTarget | null,
  boundary: HTMLElement,
  deltaY: number,
): HTMLElement | null {
  let node = start instanceof HTMLElement ? start : null;
  while (node && node !== boundary) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      const canUp = deltaY < 0 && node.scrollTop > 0.5;
      const canDown = deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 0.5;
      if (canUp || canDown) return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * 100% Rust WASM-driven Linear elastic smooth scrolling ("快响应，慢落地") +
 * zero-hitch rubber-band overscroll + zero-layout scrollbar geometry.
 * Runs inside the unified FrameOrchestrator with ZERO DOM layout reads inside rAF.
 */
export function attachLinearElasticScroll(
  scrollEl: HTMLElement,
  contentEl: HTMLElement,
  options: LinearScrollOptions = {},
): LinearScrollController {
  const maxBounce = options.maxBouncePx ?? 18;
  const isEnabled = options.isEnabled ?? (() => true);
  const onVisualUpdate = options.onVisualUpdate;
  const LAYER_IDLE_RELEASE_MS = 650;

  let cachedTrackH = scrollEl.clientHeight;
  const engineId = rustAnim.scroll_alloc(
    maxBounce,
    scrollEl.scrollTop,
    scrollEl.scrollHeight,
    scrollEl.clientHeight,
    cachedTrackH,
  );

  let layerPromoted = false;
  let layerReleaseTimer: number | null = null;
  let running = false;
  let thumbDragging = false;
  let lastOverscrollPx = 0;
  let destroyed = false;

  const cancelLayerRelease = () => {
    if (layerReleaseTimer !== null) {
      window.clearTimeout(layerReleaseTimer);
      layerReleaseTimer = null;
    }
  };

  const warmLayer = () => {
    cancelLayerRelease();
    if (layerPromoted) return;
    layerPromoted = true;
    contentEl.style.willChange = 'transform';
  };

  const releaseLayerNow = () => {
    cancelLayerRelease();
    if (!layerPromoted) return;
    layerPromoted = false;
    contentEl.style.willChange = '';
  };

  const scheduleLayerRelease = () => {
    if (!layerPromoted || lastOverscrollPx !== 0 || thumbDragging) return;
    cancelLayerRelease();
    layerReleaseTimer = window.setTimeout(() => {
      layerReleaseTimer = null;
      if (!running && !thumbDragging && lastOverscrollPx === 0) {
        releaseLayerNow();
      }
    }, LAYER_IDLE_RELEASE_MS);
  };

  // Single reusable visual state object (zero per-frame JS object allocations!)
  const visualState: ScrollVisualState = {
    scrollTop: 0,
    maxScroll: 0,
    overscrollPx: 0,
    thumbY: 4,
    thumbScaleY: 1,
    thumbBaseH: 28,
    thumbBaseChanged: true,
    thumbTravel: 1,
    progressPct: 0,
    isEmpty: true,
    isActive: false,
  };

  const applyRustOutput = () => {
    if (engineId < 0) return;
    const outPtr = rustAnim.scroll_out_ptr(engineId);
    const out = wasmF32View(outPtr, SCROLL_OUT_LEN);

    const scrollTop = out[0];
    const writeScrollTop = out[1] > 0.5;
    const overscrollPx = out[2];
    const overscrollChanged = out[3] > 0.5;

    if (writeScrollTop) {
      scrollEl.scrollTop = scrollTop;
    }

    if (overscrollChanged || (overscrollPx === 0 && lastOverscrollPx !== 0)) {
      lastOverscrollPx = overscrollPx;
      if (overscrollPx === 0) {
        if (contentEl.style.transform) {
          contentEl.style.transform = '';
        }
      } else {
        warmLayer();
        contentEl.style.transform = `translate3d(0, ${overscrollPx.toFixed(2)}px, 0)`;
      }
    }

    if (onVisualUpdate) {
      visualState.scrollTop = scrollTop;
      visualState.overscrollPx = overscrollPx;
      visualState.thumbY = out[4];
      visualState.thumbScaleY = out[5];
      visualState.thumbBaseH = out[6];
      visualState.thumbTravel = out[7];
      visualState.progressPct = out[8];
      visualState.isEmpty = out[9] > 0.5;
      visualState.isActive = out[10] > 0.5;
      visualState.maxScroll = out[12];
      visualState.thumbBaseChanged = out[13] > 0.5;
      onVisualUpdate(visualState);
    }
  };

  const tickTask: FrameTask = (nowMs: number) => {
    if (destroyed || engineId < 0) {
      running = false;
      return false;
    }
    const keep = rustAnim.scroll_tick(engineId, nowMs) !== 0;
    applyRustOutput();
    if (!keep) {
      running = false;
      scheduleLayerRelease();
      return false;
    }
    return true;
  };

  const ensureLoop = () => {
    if (!running && !destroyed && engineId >= 0) {
      running = true;
      frameScheduler.add(tickTask);
    }
  };

  const stopLoop = () => {
    if (running) {
      running = false;
      frameScheduler.remove(tickTask);
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (destroyed || thumbDragging || engineId < 0 || !isEnabled()) return;
    if (e.ctrlKey || e.metaKey) return;
    if (Math.abs(e.deltaY) < 0.01) return;

    if (findNestedScrollable(e.target, scrollEl, e.deltaY)) return;

    // Sync metrics only if loop is idle (zero layout reads while actively scrolling!)
    if (!running) {
      rustAnim.scroll_sync_metrics(
        engineId,
        scrollEl.scrollTop,
        scrollEl.scrollHeight,
        scrollEl.clientHeight,
        cachedTrackH,
      );
    }

    const now = performance.now();
    const accepted =
      rustAnim.scroll_on_wheel(engineId, e.deltaY, e.deltaMode, scrollEl.scrollTop, now) !== 0;
    if (!accepted) return;

    e.preventDefault();
    warmLayer();
    applyRustOutput();
    ensureLoop();
  };

  const onNativeScroll = () => {
    if (destroyed || engineId < 0) return;
    rustAnim.scroll_on_native(engineId, scrollEl.scrollTop, performance.now());
    const out = wasmF32View(rustAnim.scroll_out_ptr(engineId), SCROLL_OUT_LEN);
    if (out[11] < 0.5) {
      stopLoop();
      scheduleLayerRelease();
    }
    applyRustOutput();
  };

  scrollEl.addEventListener('wheel', onWheel, { passive: false });
  scrollEl.addEventListener('scroll', onNativeScroll, { passive: true });

  return {
    resetToTop(instant = false) {
      if (destroyed || engineId < 0) return;
      thumbDragging = false;
      rustAnim.scroll_to_y(engineId, 0, scrollEl.scrollTop, instant ? 1 : 0, performance.now());
      if (instant) {
        stopLoop();
        applyRustOutput();
        releaseLayerNow();
      } else {
        warmLayer();
        applyRustOutput();
        ensureLoop();
      }
    },
    scrollToY(top: number, instant = false) {
      if (destroyed || engineId < 0) return;
      rustAnim.scroll_sync_metrics(
        engineId,
        scrollEl.scrollTop,
        scrollEl.scrollHeight,
        scrollEl.clientHeight,
        cachedTrackH,
      );
      rustAnim.scroll_to_y(engineId, top, scrollEl.scrollTop, instant ? 1 : 0, performance.now());
      if (instant) {
        stopLoop();
        applyRustOutput();
        releaseLayerNow();
      } else {
        warmLayer();
        applyRustOutput();
        ensureLoop();
      }
    },
    beginThumbDrag() {
      if (destroyed || engineId < 0) return;
      stopLoop();
      warmLayer();
      thumbDragging = true;
      rustAnim.scroll_sync_metrics(
        engineId,
        scrollEl.scrollTop,
        scrollEl.scrollHeight,
        scrollEl.clientHeight,
        cachedTrackH,
      );
      rustAnim.scroll_begin_thumb(engineId, scrollEl.scrollTop, performance.now());
      applyRustOutput();
    },
    setThumbDrag(nextTop: number, overDragPx: number) {
      if (!thumbDragging || destroyed || engineId < 0) return;
      rustAnim.scroll_set_thumb(engineId, nextTop, overDragPx, performance.now());
      applyRustOutput();
    },
    endThumbDrag() {
      if (!thumbDragging || engineId < 0) return;
      thumbDragging = false;
      rustAnim.scroll_end_thumb(engineId, performance.now());
      applyRustOutput();
      const out = wasmF32View(rustAnim.scroll_out_ptr(engineId), SCROLL_OUT_LEN);
      if (out[11] > 0.5) {
        ensureLoop();
      } else {
        scheduleLayerRelease();
      }
    },
    setTrackHeight(heightPx: number) {
      if (heightPx > 0 && Math.abs(heightPx - cachedTrackH) >= 0.5) {
        cachedTrackH = heightPx;
        if (!destroyed && engineId >= 0) {
          rustAnim.scroll_sync_metrics(
            engineId,
            scrollEl.scrollTop,
            scrollEl.scrollHeight,
            scrollEl.clientHeight,
            cachedTrackH,
          );
          applyRustOutput();
        }
      }
    },
    releaseLayer() {
      releaseLayerNow();
    },
    sync() {
      if (destroyed || engineId < 0) return;
      rustAnim.scroll_sync_metrics(
        engineId,
        scrollEl.scrollTop,
        scrollEl.scrollHeight,
        scrollEl.clientHeight,
        cachedTrackH,
      );
      applyRustOutput();
    },
    destroy() {
      destroyed = true;
      thumbDragging = false;
      stopLoop();
      if (engineId >= 0) {
        rustAnim.scroll_release(engineId);
      }
      if (contentEl.style.transform) {
        contentEl.style.transform = '';
      }
      releaseLayerNow();
      scrollEl.removeEventListener('wheel', onWheel);
      scrollEl.removeEventListener('scroll', onNativeScroll);
    },
  };
}

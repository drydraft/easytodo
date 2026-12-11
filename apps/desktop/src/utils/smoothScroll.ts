export interface ScrollVisualState {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  overscrollPx: number;
  maxBouncePx: number;
  isActive: boolean;
}

export interface LinearScrollController {
  resetToTop: (instant?: boolean) => void;
  scrollToY: (top: number, instant?: boolean) => void;
  beginThumbDrag: () => void;
  setThumbDrag: (targetTop: number, overDragPx: number) => void;
  endThumbDrag: () => void;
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

type OverscrollPhase = 'idle' | 'stretching' | 'rebounding';
type EdgeDir = 1 | -1 | 0; // +1 = top edge (content pulled down), -1 = bottom edge (content pulled up)

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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
 * Linear-grade smooth scrolling ("快响应，慢落地") + continuous zero-hitch rubber-band overscroll
 * with critically-damped return & rebound/post-rebound dead-zone.
 *
 * Key physics invariants:
 * - Continuous virtual boundary crossing: `targetScroll` carries a virtual runway past `[0, maxScroll]`
 *   while approaching an edge, so scroll momentum flows across `0` / `maxScroll` into the rubber-band
 *   on the EXACT crossing frame with ZERO premature braking crawl or pause.
 * - Pre-warmed compositor layer: `will-change: transform` is promoted as soon as scrolling starts
 *   (and released after 650ms idle or on `releaseLayer()` for drag-to-reorder), eliminating any
 *   frame-1 GPU layer-allocation hitch when hitting top/bottom.
 * - Unified direct-manipulation thumb over-drag: dragging the Linear overlay scrollbar past top/bottom
 *   drives the exact same `tanh` rubber-band curve synchronously (zero rAF lag) and releases onto the
 *   exact same critically-damped spring (K=84, C=18.33, zeta=1.00) and dead-zone.
 * - Rebound lock + post-rebound dead-zone: same-edge wheel ticks are locked out while rebounding and
 *   during a 320ms post-settle dead-zone (220ms rolling guard on continuous spin); opposite-direction
 *   scrolls escape immediately with 0ms lag.
 */
export function attachLinearElasticScroll(
  scrollEl: HTMLElement,
  contentEl: HTMLElement,
  options: LinearScrollOptions = {},
): LinearScrollController {
  const maxBounce = options.maxBouncePx ?? 18;
  const isEnabled = options.isEnabled ?? (() => true);
  const onVisualUpdate = options.onVisualUpdate;

  // Outward stretch damping (silky deceleration to weightless apex in ~105-140ms)
  const STRETCH_K = 68;
  const STRETCH_C = 16.5;
  // Critically-damped luxury return spring (omega = 9.16 rad/s, zeta = 1.00: progressive ease, zero bounce-back)
  const RETURN_K = 84;
  const RETURN_C = 18.33;

  // Virtual runway past [0, maxScroll] while approaching edge (prevents braking pause before bounce)
  const VIRTUAL_RUNWAY_PX = 180;

  // Dead-zone choreography (prevents mid-rebound jitter & immediate post-settle re-trigger)
  const STRETCH_ACCEPT_WINDOW_MS = 155;
  const POST_REBOUND_DEADZONE_MS = 320;
  const ROLLING_DEADZONE_EXTEND_MS = 220;
  const LAYER_IDLE_RELEASE_MS = 650;

  let currentScroll = scrollEl.scrollTop;
  let targetScroll = scrollEl.scrollTop;
  let lastWrittenTop = scrollEl.scrollTop;
  let lastWriteAt = 0;
  let isTrackpadGesture = false;

  // Virtual unconstrained rubber-band displacement & velocity (mapped smoothly through tanh)
  let overscrollRaw = 0;
  let overscrollVel = 0;
  let overscrollVisual = 0;
  let overscrollPhase: OverscrollPhase = 'idle';
  let overscrollEdge: EdgeDir = 0;
  let stretchStartedAt = 0;
  let deadZoneOnSettle = true;

  // Post-rebound dead-zone per boundary edge
  let deadZoneEdge: EdgeDir = 0;
  let deadZoneUntil = 0;

  let thumbDragging = false;
  let lastThumbTop = 0;
  let lastThumbAt = 0;
  let thumbVelocity = 0;

  let layerPromoted = false;
  let layerReleaseTimer: number | null = null;
  let rafId = 0;
  let lastFrameAt = 0;
  let destroyed = false;

  const mapRubberBand = (raw: number): number => {
    if (Math.abs(raw) < 0.01) return 0;
    return maxBounce * Math.tanh(raw / (maxBounce * 1.35));
  };

  const emitVisual = (active: boolean) => {
    if (!onVisualUpdate) return;
    onVisualUpdate({
      scrollTop: scrollEl.scrollTop,
      scrollHeight: scrollEl.scrollHeight,
      clientHeight: scrollEl.clientHeight,
      overscrollPx: overscrollVisual,
      maxBouncePx: maxBounce,
      isActive: active,
    });
  };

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
    if (!layerPromoted || overscrollVisual !== 0 || thumbDragging) return;
    cancelLayerRelease();
    layerReleaseTimer = window.setTimeout(() => {
      layerReleaseTimer = null;
      if (!rafId && !thumbDragging && overscrollVisual === 0) {
        releaseLayerNow();
      }
    }, LAYER_IDLE_RELEASE_MS);
  };

  const applyOverscroll = (raw: number) => {
    const px = mapRubberBand(raw);
    overscrollVisual = Math.abs(px) < 0.05 ? 0 : px;
    if (overscrollVisual === 0) {
      if (contentEl.style.transform) {
        contentEl.style.transform = '';
      }
      return;
    }
    warmLayer();
    contentEl.style.transform = `translate3d(0, ${overscrollVisual.toFixed(2)}px, 0)`;
  };

  const writeScrollTop = (value: number, now: number) => {
    scrollEl.scrollTop = value;
    lastWrittenTop = scrollEl.scrollTop;
    lastWriteAt = now;
  };

  const clearDeadZone = () => {
    deadZoneEdge = 0;
    deadZoneUntil = 0;
  };

  const resetOverscrollState = () => {
    overscrollRaw = 0;
    overscrollVel = 0;
    overscrollPhase = 'idle';
    overscrollEdge = 0;
    stretchStartedAt = 0;
    deadZoneOnSettle = true;
    applyOverscroll(0);
  };

  const isEdgeBlocked = (edge: EdgeDir, now: number): boolean => {
    if (edge === 0) return false;
    // Block same-edge wheel ticks during the entire rebound phase
    if (overscrollPhase === 'rebounding' && overscrollEdge === edge) {
      return true;
    }
    // Block same-edge wheel ticks once stretch accept window has closed (let it reach apex cleanly)
    if (
      overscrollPhase === 'stretching' &&
      overscrollEdge === edge &&
      now - stretchStartedAt > STRETCH_ACCEPT_WINDOW_MS
    ) {
      return true;
    }
    // Block same-edge wheel ticks during post-rebound dead-zone (with rolling guard on continuous spin)
    if (deadZoneEdge === edge && now < deadZoneUntil) {
      deadZoneUntil = Math.max(deadZoneUntil, now + ROLLING_DEADZONE_EXTEND_MS);
      return true;
    }
    return false;
  };

  const pushStretchImpulse = (edge: EdgeDir, impulseMag: number, now: number) => {
    if (edge === 0 || impulseMag <= 0) return;
    if (isEdgeBlocked(edge, now)) return;

    if (overscrollPhase !== 'stretching' || overscrollEdge !== edge) {
      overscrollPhase = 'stretching';
      overscrollEdge = edge;
      stretchStartedAt = now;
      deadZoneOnSettle = true;
      if (overscrollVel * edge < 0) {
        overscrollVel = 0;
      }
    }

    const tension = 1 / (1 + Math.abs(overscrollRaw) / 22);
    overscrollVel = clamp(overscrollVel + edge * impulseMag * tension, -380, 380);
  };

  const enterCrossingBounce = (
    edge: EdgeDir,
    pastPx: number,
    crossVel: number,
    remainExcess: number,
    now: number,
  ): boolean => {
    if (isEdgeBlocked(edge, now)) return false;
    overscrollPhase = 'stretching';
    overscrollEdge = edge;
    stretchStartedAt = now;
    deadZoneOnSettle = true;
    const initRaw = clamp(pastPx * 0.35, 0, 4.2);
    const initVel = clamp(crossVel * 0.22 + remainExcess * 1.15, 70, 310);
    if (edge === 1) {
      overscrollRaw = Math.max(overscrollRaw, initRaw);
      overscrollVel = Math.max(overscrollVel, initVel);
    } else {
      overscrollRaw = Math.min(overscrollRaw, -initRaw);
      overscrollVel = Math.min(overscrollVel, -initVel);
    }
    applyOverscroll(overscrollRaw);
    return true;
  };

  const stopLoop = () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastFrameAt = 0;
  };

  const tick = (now: number) => {
    rafId = 0;
    if (destroyed) return;

    const dt = lastFrameAt ? clamp((now - lastFrameAt) / 1000, 0.001, 0.032) : 1 / 60;
    lastFrameAt = now;

    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    let scrollActive = false;

    if (!thumbDragging) {
      // Keep targetScroll within virtual runway so approaching an edge NEVER slows down prematurely
      targetScroll = clamp(targetScroll, -VIRTUAL_RUNWAY_PX, maxScroll + VIRTUAL_RUNWAY_PX);
      const prevScroll = currentScroll;
      const diff = targetScroll - currentScroll;
      const absDiff = Math.abs(diff);

      if (absDiff > 0.15) {
        const lambda = isTrackpadGesture
          ? 32
          : 9.2 + 15.0 * Math.min(1, absDiff / 115);
        const alpha = 1 - Math.exp(-lambda * dt);
        currentScroll += diff * alpha;
      } else {
        currentScroll = targetScroll;
      }

      // Continuous boundary crossing: momentum transfers into rubber-band on the EXACT crossing frame!
      let crossedThisFrame = false;
      if (currentScroll < 0) {
        const past = -currentScroll;
        const crossVel = Math.abs(currentScroll - prevScroll) / dt;
        const remainExcess = Math.max(0, -targetScroll);
        currentScroll = 0;
        targetScroll = 0;
        writeScrollTop(0, now);
        if (maxScroll > 1) {
          crossedThisFrame = enterCrossingBounce(1, past, crossVel, remainExcess, now);
        }
      } else if (currentScroll > maxScroll) {
        const past = currentScroll - maxScroll;
        const crossVel = Math.abs(currentScroll - prevScroll) / dt;
        const remainExcess = Math.max(0, targetScroll - maxScroll);
        currentScroll = maxScroll;
        targetScroll = maxScroll;
        writeScrollTop(maxScroll, now);
        if (maxScroll > 1) {
          crossedThisFrame = enterCrossingBounce(-1, past, crossVel, remainExcess, now);
        }
      } else if (Math.abs(scrollEl.scrollTop - currentScroll) >= 0.25 || absDiff <= 0.15) {
        writeScrollTop(currentScroll, now);
      }

      scrollActive = Math.abs(targetScroll - currentScroll) > 0.15;

      // Two-stage spring physics: silky outward stretch -> weightless apex -> critically-damped return
      if (!crossedThisFrame) {
        if (overscrollPhase === 'stretching') {
          const acc = -STRETCH_K * overscrollRaw - STRETCH_C * overscrollVel;
          overscrollVel += acc * dt;
          overscrollRaw += overscrollVel * dt;

          // Transition into locked rebounding the exact frame outward velocity crosses 0 at apex
          if (overscrollEdge !== 0 && overscrollVel * overscrollEdge <= 0) {
            if (Math.abs(overscrollRaw) > 0.2) {
              overscrollPhase = 'rebounding';
              overscrollVel = 0; // clean weightless pause at apex before progressive return
            } else {
              resetOverscrollState();
            }
          }
          applyOverscroll(overscrollRaw);
        } else if (overscrollPhase === 'rebounding') {
          // Slightly quicker blend when user already scrolled away in opposite direction
          const k = deadZoneOnSettle ? RETURN_K : RETURN_K * 1.35;
          const c = deadZoneOnSettle ? RETURN_C : 2 * Math.sqrt(k);
          const acc = -k * overscrollRaw - c * overscrollVel;
          overscrollVel += acc * dt;
          overscrollRaw += overscrollVel * dt;

          // Clamp against numerical sign flip past 0 so return is 100% monotonic
          if (overscrollEdge !== 0 && overscrollRaw * overscrollEdge < 0) {
            overscrollRaw = 0;
            overscrollVel = 0;
          }

          // Settle cleanly at true visual rest (< 0.35px) so dead-zone timing aligns with what user sees
          const visualMag = Math.abs(mapRubberBand(overscrollRaw));
          if (visualMag < 0.35 && Math.abs(overscrollVel) < 3.5) {
            const settledEdge = overscrollEdge;
            const shouldEnterDeadZone = deadZoneOnSettle && settledEdge !== 0;
            resetOverscrollState();
            if (shouldEnterDeadZone) {
              deadZoneEdge = settledEdge;
              deadZoneUntil = now + POST_REBOUND_DEADZONE_MS;
            }
          } else {
            applyOverscroll(overscrollRaw);
          }
        } else if (overscrollRaw !== 0) {
          resetOverscrollState();
        }
      }
    }

    const bounceActive = !thumbDragging && overscrollPhase !== 'idle';
    emitVisual(scrollActive || bounceActive || thumbDragging);

    if (scrollActive || bounceActive) {
      rafId = window.requestAnimationFrame(tick);
    } else {
      lastFrameAt = 0;
      scheduleLayerRelease();
    }
  };

  const ensureLoop = () => {
    if (!rafId && !destroyed) {
      lastFrameAt = 0;
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (destroyed || thumbDragging || !isEnabled()) return;
    if (e.ctrlKey || e.metaKey) return;
    if (Math.abs(e.deltaY) < 0.01) return;

    if (findNestedScrollable(e.target, scrollEl, e.deltaY)) return;

    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    if (maxScroll <= 1 && Math.abs(overscrollRaw) < 0.1) return;

    let rawDelta = e.deltaY;
    if (e.deltaMode === 1) {
      rawDelta *= 34;
    } else if (e.deltaMode === 2) {
      rawDelta *= Math.max(140, scrollEl.clientHeight * 0.85);
    }

    const isPrecisionTrackpad = e.deltaMode === 0 && Math.abs(rawDelta) < 42;
    isTrackpadGesture = isPrecisionTrackpad;
    const scaledDelta = isPrecisionTrackpad
      ? rawDelta
      : clamp(rawDelta * 1.05, -240, 240);

    e.preventDefault();
    const now = performance.now();
    // Pre-warm GPU compositor layer early while scrolling so edge transition has ZERO hitch
    warmLayer();

    if (!rafId) {
      currentScroll = scrollEl.scrollTop;
      targetScroll = currentScroll;
    }

    // Opposite-direction scroll immediately breaks any dead-zone or edge lock (zero lag!)
    const wheelEdge: EdgeDir = scaledDelta < 0 ? 1 : -1;
    if (deadZoneEdge !== 0 && deadZoneEdge !== wheelEdge) {
      clearDeadZone();
    }

    // Direction reversal immediately cancels opposing residual scroll momentum
    const existingDir = targetScroll - currentScroll;
    if (existingDir * scaledDelta < 0) {
      targetScroll = currentScroll;
    }

    const alreadyAtTop = currentScroll <= 0.5 && scaledDelta < 0;
    const alreadyAtBottom = currentScroll >= maxScroll - 0.5 && scaledDelta > 0;

    if (alreadyAtTop || alreadyAtBottom) {
      const edge: EdgeDir = alreadyAtTop ? 1 : -1;
      targetScroll = alreadyAtTop ? 0 : maxScroll;
      const impulseMag = isPrecisionTrackpad
        ? clamp(Math.abs(scaledDelta), 0, 110) * 3.0
        : clamp(Math.abs(scaledDelta), 0, 160) * 2.5;
      pushStretchImpulse(edge, impulseMag, now);
    } else {
      // Scrolling away from a stretched edge smoothly hands residual stretch into a no-deadzone settle
      if (
        overscrollPhase !== 'idle' &&
        ((overscrollRaw > 0 && scaledDelta > 0) || (overscrollRaw < 0 && scaledDelta < 0))
      ) {
        overscrollPhase = 'rebounding';
        deadZoneOnSettle = false;
        overscrollVel = overscrollRaw > 0 ? Math.min(overscrollVel, 0) : Math.max(overscrollVel, 0);
      }

      // Allow virtual runway beyond [0, maxScroll] so scroll arrives at edge at full momentum
      targetScroll = clamp(
        targetScroll + scaledDelta,
        -VIRTUAL_RUNWAY_PX,
        maxScroll + VIRTUAL_RUNWAY_PX,
      );

      // Instant first-frame takeoff for crisp "快响应" on notched mouse wheels
      if (!isPrecisionTrackpad) {
        const kick = clamp((targetScroll - currentScroll) * 0.16, -24, 24);
        currentScroll += kick;
        if (currentScroll < 0) {
          const past = -currentScroll;
          const remainExcess = Math.max(0, -targetScroll);
          currentScroll = 0;
          targetScroll = 0;
          writeScrollTop(0, now);
          enterCrossingBounce(1, past, Math.abs(kick) * 60, remainExcess, now);
        } else if (currentScroll > maxScroll) {
          const past = currentScroll - maxScroll;
          const remainExcess = Math.max(0, targetScroll - maxScroll);
          currentScroll = maxScroll;
          targetScroll = maxScroll;
          writeScrollTop(maxScroll, now);
          enterCrossingBounce(-1, past, Math.abs(kick) * 60, remainExcess, now);
        } else {
          writeScrollTop(currentScroll, now);
        }
      }
    }

    emitVisual(true);
    ensureLoop();
  };

  const onNativeScroll = () => {
    if (destroyed) return;
    const actual = scrollEl.scrollTop;

    if (!thumbDragging) {
      const recentOwnWrite = rafId !== 0 || performance.now() - lastWriteAt < 140;
      if (recentOwnWrite && Math.abs(actual - lastWrittenTop) <= 2.5) {
        emitVisual(true);
        return;
      }
    }

    if (!thumbDragging) {
      stopLoop();
      currentScroll = actual;
      targetScroll = actual;
      lastWrittenTop = actual;
      if (overscrollRaw !== 0 || overscrollVel !== 0 || overscrollPhase !== 'idle') {
        resetOverscrollState();
      }
      scheduleLayerRelease();
    }
    emitVisual(false);
  };

  scrollEl.addEventListener('wheel', onWheel, { passive: false });
  scrollEl.addEventListener('scroll', onNativeScroll, { passive: true });

  return {
    resetToTop(instant = false) {
      thumbDragging = false;
      clearDeadZone();
      resetOverscrollState();
      if (instant) {
        stopLoop();
        currentScroll = 0;
        targetScroll = 0;
        writeScrollTop(0, performance.now());
        releaseLayerNow();
        emitVisual(false);
      } else {
        isTrackpadGesture = false;
        currentScroll = scrollEl.scrollTop;
        targetScroll = 0;
        warmLayer();
        ensureLoop();
      }
    },
    scrollToY(top: number, instant = false) {
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const clamped = clamp(top, 0, maxScroll);
      clearDeadZone();
      if (instant) {
        stopLoop();
        currentScroll = clamped;
        targetScroll = clamped;
        resetOverscrollState();
        writeScrollTop(clamped, performance.now());
        releaseLayerNow();
        emitVisual(false);
      } else {
        isTrackpadGesture = false;
        currentScroll = scrollEl.scrollTop;
        targetScroll = clamped;
        if (overscrollPhase !== 'idle') {
          overscrollPhase = 'rebounding';
          deadZoneOnSettle = false;
        }
        warmLayer();
        ensureLoop();
      }
    },
    beginThumbDrag() {
      stopLoop();
      clearDeadZone();
      // Pre-warm GPU compositor layer right on mousedown so edge over-drag has ZERO frame hitch
      warmLayer();
      thumbDragging = true;
      overscrollVel = 0;
      currentScroll = scrollEl.scrollTop;
      targetScroll = currentScroll;
      lastThumbTop = currentScroll;
      lastThumbAt = performance.now();
      thumbVelocity = 0;
      emitVisual(true);
    },
    setThumbDrag(nextTop: number, overDragPx: number) {
      if (!thumbDragging || destroyed) return;
      const now = performance.now();
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const clamped = clamp(nextTop, 0, maxScroll);

      const dt = Math.max(0.004, (now - lastThumbAt) / 1000);
      const instVel = (clamped - lastThumbTop) / dt;
      thumbVelocity = thumbVelocity * 0.55 + instVel * 0.45;
      lastThumbTop = clamped;
      lastThumbAt = now;

      currentScroll = clamped;
      targetScroll = clamped;
      writeScrollTop(clamped, now);

      // Direct 1:1 rubber-band response through tanh (zero rAF lag when crossing track ends!)
      const raw = Math.abs(overDragPx) < 0.08 ? 0 : overDragPx * 0.9;
      overscrollRaw = raw;
      if (raw === 0) {
        overscrollPhase = 'idle';
        overscrollEdge = 0;
      } else {
        overscrollPhase = 'stretching';
        overscrollEdge = raw > 0 ? 1 : -1;
      }
      applyOverscroll(overscrollRaw);
      emitVisual(true);
    },
    endThumbDrag() {
      if (!thumbDragging) return;
      thumbDragging = false;

      const now = performance.now();
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);

      if (Math.abs(overscrollRaw) >= 0.25) {
        // Release from held rubber-band over-drag directly into locked critically-damped rebound
        overscrollEdge = overscrollRaw > 0 ? 1 : -1;
        overscrollPhase = 'rebounding';
        overscrollVel = 0;
        deadZoneOnSettle = true;
        ensureLoop();
      } else if (now - lastThumbAt < 95 && Math.abs(thumbVelocity) > 220) {
        // Brisk thumb throw into top/bottom edge without over-drag -> gentle cushioned stretch & rebound
        if (currentScroll <= 1 && thumbVelocity < 0) {
          pushStretchImpulse(1, clamp(Math.abs(thumbVelocity) * 0.2, 60, 310), now);
          ensureLoop();
        } else if (currentScroll >= maxScroll - 1 && thumbVelocity > 0) {
          pushStretchImpulse(-1, clamp(Math.abs(thumbVelocity) * 0.2, 60, 310), now);
          ensureLoop();
        } else {
          resetOverscrollState();
          scheduleLayerRelease();
          emitVisual(false);
        }
      } else {
        resetOverscrollState();
        scheduleLayerRelease();
        emitVisual(false);
      }
    },
    releaseLayer() {
      releaseLayerNow();
    },
    sync() {
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      currentScroll = clamp(scrollEl.scrollTop, 0, maxScroll);
      targetScroll = rafId
        ? clamp(targetScroll, -VIRTUAL_RUNWAY_PX, maxScroll + VIRTUAL_RUNWAY_PX)
        : currentScroll;
      lastWrittenTop = scrollEl.scrollTop;
      emitVisual(false);
    },
    destroy() {
      destroyed = true;
      thumbDragging = false;
      stopLoop();
      clearDeadZone();
      resetOverscrollState();
      releaseLayerNow();
      scrollEl.removeEventListener('wheel', onWheel);
      scrollEl.removeEventListener('scroll', onNativeScroll);
    },
  };
}

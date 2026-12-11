import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { LinearScrollController, ScrollVisualState } from '../utils/smoothScroll';

export interface LinearScrollbarHandle {
  update: (state: ScrollVisualState) => void;
}

interface LinearScrollbarProps {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  controllerRef: React.RefObject<LinearScrollController | null>;
  visible: boolean;
  controlsId?: string;
  label?: string;
  onDragStateChange?: (dragging: boolean) => void;
}

const MIN_THUMB_PX = 28;
const TRACK_INSET_Y = 4;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Floating Linear-style overlay scrollbar with full pointer-captured thumb dragging,
 * elastic rubber-band over-drag past top/bottom bounds (matching mouse-wheel overscroll),
 * and macOS-like elastic thumb compression.
 * Updates DOM transforms imperatively via `update()` for zero React re-renders per frame.
 */
export const LinearScrollbar = React.forwardRef<LinearScrollbarHandle, LinearScrollbarProps>(
  function LinearScrollbar(
    { scrollRef, controllerRef, visible, controlsId, label = '滚动条', onDragStateChange },
    ref,
  ) {
    const trackRef = useRef<HTMLDivElement>(null);
    const thumbRef = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState(false);

    const dragRef = useRef<{
      pointerId: number;
      startClientY: number;
      startThumbY: number;
      thumbBaseH: number;
      trackTravel: number;
      maxScroll: number;
    } | null>(null);

    const metricsRef = useRef<{
      thumbY: number;
      thumbBaseH: number;
      trackTravel: number;
      maxScroll: number;
    }>({
      thumbY: 0,
      thumbBaseH: MIN_THUMB_PX,
      trackTravel: 1,
      maxScroll: 0,
    });

    const renderThumb = (state: ScrollVisualState) => {
      const track = trackRef.current;
      const thumb = thumbRef.current;
      if (!track || !thumb) return;

      const maxScroll = Math.max(0, state.scrollHeight - state.clientHeight);
      if (maxScroll <= 1 || state.clientHeight <= 0) {
        track.dataset.empty = '1';
        return;
      }
      delete track.dataset.empty;

      const trackH = Math.max(MIN_THUMB_PX, track.clientHeight - TRACK_INSET_Y * 2);
      const ratio = state.clientHeight / Math.max(state.scrollHeight, 1);
      const baseH = clamp(Math.round(trackH * ratio), MIN_THUMB_PX, Math.max(MIN_THUMB_PX, trackH - 12));
      const trackTravel = Math.max(1, trackH - baseH);
      const progress = clamp(state.scrollTop / maxScroll, 0, 1);

      // Continuous macOS/Linear elastic thumb compression when rubber-banding past top or bottom edge
      const squeeze = Math.abs(state.overscrollPx) * 0.55;
      const effectiveH = Math.max(18, baseH - squeeze);
      const effectiveTravel = Math.max(1, trackH - effectiveH);
      const thumbY = progress * effectiveTravel;

      metricsRef.current = {
        thumbY: progress * trackTravel,
        thumbBaseH: baseH,
        trackTravel,
        maxScroll,
      };

      thumb.style.height = `${effectiveH.toFixed(1)}px`;
      thumb.style.transform = `translate3d(0, ${(TRACK_INSET_Y + thumbY).toFixed(1)}px, 0)`;
      track.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    };

    useImperativeHandle(ref, () => ({
      update: renderThumb,
    }));

    // Keep thumb geometry pixel-accurate across container transitions & content size changes
    useLayoutEffect(() => {
      const track = trackRef.current;
      const scrollEl = scrollRef.current;
      if (track && !scrollEl) {
        track.dataset.empty = '1';
      }
      if (!scrollEl) return;

      const syncNow = () => {
        if (controllerRef.current) {
          controllerRef.current.sync();
        } else {
          renderThumb({
            scrollTop: scrollEl.scrollTop,
            scrollHeight: scrollEl.scrollHeight,
            clientHeight: scrollEl.clientHeight,
            overscrollPx: 0,
            maxBouncePx: 18,
            isActive: false,
          });
        }
      };

      syncNow();
      const raf = window.requestAnimationFrame(syncNow);

      if (typeof ResizeObserver === 'undefined') {
        return () => window.cancelAnimationFrame(raf);
      }

      const ro = new ResizeObserver(() => {
        if (!dragRef.current) {
          syncNow();
        }
      });
      if (track) ro.observe(track);
      ro.observe(scrollEl);
      if (scrollEl.firstElementChild) {
        ro.observe(scrollEl.firstElementChild);
      }
      return () => {
        window.cancelAnimationFrame(raf);
        ro.disconnect();
      };
    }, [scrollRef, controllerRef, visible]);

    // Global grabbing cursor while pointer-dragging the thumb (even if pointer drifts outside narrow track)
    useEffect(() => {
      document.documentElement.classList.toggle('is-dragging-scrollbar', dragging);
      return () => {
        document.documentElement.classList.remove('is-dragging-scrollbar');
      };
    }, [dragging]);

    const handleThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const scrollEl = scrollRef.current;
      const ctrl = controllerRef.current;
      const track = trackRef.current;
      if (!scrollEl || !ctrl || !track) return;

      e.preventDefault();
      e.stopPropagation();

      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      if (maxScroll <= 1) return;

      const trackH = Math.max(MIN_THUMB_PX, track.clientHeight - TRACK_INSET_Y * 2);
      const ratio = scrollEl.clientHeight / Math.max(scrollEl.scrollHeight, 1);
      const thumbBaseH = clamp(
        Math.round(trackH * ratio),
        MIN_THUMB_PX,
        Math.max(MIN_THUMB_PX, trackH - 12),
      );
      const trackTravel = Math.max(1, trackH - thumbBaseH);
      const startThumbY = clamp(scrollEl.scrollTop / maxScroll, 0, 1) * trackTravel;

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore capture failures
      }

      dragRef.current = {
        pointerId: e.pointerId,
        startClientY: e.clientY,
        startThumbY,
        thumbBaseH,
        trackTravel,
        maxScroll,
      };
      setDragging(true);
      onDragStateChange?.(true);
      ctrl.beginThumbDrag();
    };

    const handleThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragRef.current;
      const ctrl = controllerRef.current;
      if (!st || !ctrl || e.pointerId !== st.pointerId) return;

      e.preventDefault();
      const rawThumbY = st.startThumbY + (e.clientY - st.startClientY);

      if (rawThumbY < 0) {
        // Dragging past top edge -> positive overDragPx stretches content downward smoothly
        const overPx = -rawThumbY;
        ctrl.setThumbDrag(0, overPx);
      } else if (rawThumbY > st.trackTravel) {
        // Dragging past bottom edge -> negative overDragPx stretches content upward smoothly
        const overPx = -(rawThumbY - st.trackTravel);
        ctrl.setThumbDrag(st.maxScroll, overPx);
      } else {
        const nextTop = (rawThumbY / st.trackTravel) * st.maxScroll;
        ctrl.setThumbDrag(nextTop, 0);
      }
    };

    const finishThumbDrag = (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragRef.current;
      if (!st || e.pointerId !== st.pointerId) return;
      dragRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      setDragging(false);
      onDragStateChange?.(false);
      controllerRef.current?.endThumbDrag();
    };

    const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || e.target !== trackRef.current) return;
      const track = trackRef.current;
      const scrollEl = scrollRef.current;
      const ctrl = controllerRef.current;
      if (!track || !scrollEl || !ctrl) return;

      e.preventDefault();
      e.stopPropagation();

      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      if (maxScroll <= 1) return;

      const rect = track.getBoundingClientRect();
      const { thumbBaseH, trackTravel } = metricsRef.current;
      const localY = e.clientY - rect.top - TRACK_INSET_Y - thumbBaseH / 2;
      const progress = clamp(localY / Math.max(1, trackTravel), 0, 1);
      ctrl.scrollToY(progress * maxScroll, false);
    };

    return (
      <div
        ref={trackRef}
        className={`linear-scrollbar-track ${visible ? 'is-visible' : ''} ${
          dragging ? 'is-dragging' : ''
        }`}
        role="scrollbar"
        aria-label={label}
        aria-controls={controlsId}
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        onPointerDown={handleTrackPointerDown}
      >
        <div
          ref={thumbRef}
          className="linear-scrollbar-thumb"
          onPointerDown={handleThumbPointerDown}
          onPointerMove={handleThumbPointerMove}
          onPointerUp={finishThumbDrag}
          onPointerCancel={finishThumbDrag}
          onLostPointerCapture={finishThumbDrag}
        />
      </div>
    );
  },
);

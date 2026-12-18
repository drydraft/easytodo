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
 * Floating Linear-style overlay scrollbar powered by the Rust ScrollEngine.
 * Uses GPU-only `translate3d + scaleY` thumb compression (ZERO per-frame layout reads
 * or `style.height` writes) and throttles `aria-valuenow` attribute updates.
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
      lastAriaPct: number;
      lastEmpty: boolean | null;
      lastBaseH: number;
    }>({
      thumbY: 0,
      thumbBaseH: MIN_THUMB_PX,
      trackTravel: 1,
      maxScroll: 0,
      lastAriaPct: -1,
      lastEmpty: null,
      lastBaseH: -1,
    });

    const renderThumb = (state: ScrollVisualState) => {
      const track = trackRef.current;
      const thumb = thumbRef.current;
      if (!track || !thumb) return;

      const m = metricsRef.current;
      if (state.isEmpty) {
        if (m.lastEmpty !== true) {
          m.lastEmpty = true;
          track.dataset.empty = '1';
        }
        return;
      }
      if (m.lastEmpty !== false) {
        m.lastEmpty = false;
        delete track.dataset.empty;
      }

      m.thumbBaseH = state.thumbBaseH;
      m.trackTravel = state.thumbTravel;
      m.maxScroll = state.maxScroll;
      m.thumbY = state.thumbY - TRACK_INSET_Y;

      // Only touch layout property `height` when content/viewport size changes (never during bounce!)
      if (state.thumbBaseChanged || Math.abs(state.thumbBaseH - m.lastBaseH) >= 0.5) {
        m.lastBaseH = state.thumbBaseH;
        thumb.style.height = `${state.thumbBaseH.toFixed(1)}px`;
      }

      // GPU compositor-only position + elastic rubber-band squeeze via scaleY
      if (Math.abs(state.thumbScaleY - 1) > 0.001) {
        thumb.style.transform = `translate3d(0, ${state.thumbY.toFixed(2)}px, 0) scaleY(${state.thumbScaleY.toFixed(4)})`;
      } else {
        thumb.style.transform = `translate3d(0, ${state.thumbY.toFixed(2)}px, 0)`;
      }

      if (state.progressPct !== m.lastAriaPct) {
        m.lastAriaPct = state.progressPct;
        track.setAttribute('aria-valuenow', String(state.progressPct));
      }
    };

    useImperativeHandle(ref, () => ({
      update: renderThumb,
    }));

    // Keep track & scroll geometry synced in Rust ONLY when container/content actually resizes
    useLayoutEffect(() => {
      const track = trackRef.current;
      const scrollEl = scrollRef.current;
      if (track && !scrollEl) {
        track.dataset.empty = '1';
      }
      if (!scrollEl) return;

      const syncNow = () => {
        if (controllerRef.current) {
          if (track && track.clientHeight > 0) {
            controllerRef.current.setTrackHeight(track.clientHeight);
          }
          controllerRef.current.sync();
        }
      };

      syncNow();
      const raf = window.requestAnimationFrame(syncNow);

      if (typeof ResizeObserver === 'undefined') {
        return () => window.cancelAnimationFrame(raf);
      }

      let roRaf = 0;
      const ro = new ResizeObserver(() => {
        if (dragRef.current || roRaf) return;
        roRaf = window.requestAnimationFrame(() => {
          roRaf = 0;
          if (!dragRef.current) {
            syncNow();
          }
        });
      });
      if (track) ro.observe(track);
      ro.observe(scrollEl);
      if (scrollEl.firstElementChild) {
        ro.observe(scrollEl.firstElementChild);
      }
      return () => {
        window.cancelAnimationFrame(raf);
        if (roRaf) window.cancelAnimationFrame(roRaf);
        ro.disconnect();
      };
    }, [scrollRef, controllerRef, visible]);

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

      if (track.clientHeight > 0) {
        ctrl.setTrackHeight(track.clientHeight);
      }
      ctrl.sync();
      const m = metricsRef.current;
      if (m.maxScroll <= 1) return;

      const startThumbY = clamp(scrollEl.scrollTop / m.maxScroll, 0, 1) * m.trackTravel;

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore capture failures
      }

      dragRef.current = {
        pointerId: e.pointerId,
        startClientY: e.clientY,
        startThumbY,
        thumbBaseH: m.thumbBaseH,
        trackTravel: m.trackTravel,
        maxScroll: m.maxScroll,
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
        ctrl.setThumbDrag(0, -rawThumbY);
      } else if (rawThumbY > st.trackTravel) {
        ctrl.setThumbDrag(st.maxScroll, -(rawThumbY - st.trackTravel));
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

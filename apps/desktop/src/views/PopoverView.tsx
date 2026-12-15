import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { announceScreenReader, api, formatLocalDate, formatLocalTime } from '../api';
import {
  BrandMark,
  IconAiCheck,
  IconBell,
  IconBellOff,
  IconCheck,
  IconChevronRight,
  IconClose,
  IconGrip,
  IconPlus,
  IconReturn,
  IconSearch,
  IconSettings,
  IconUndo,
} from '../components/Icons';
import { TodoCardItem } from '../components/TodoCardItem';
import {
  LinearScrollbar,
  type LinearScrollbarHandle,
} from '../components/LinearScrollbar';
import {
  attachLinearElasticScroll,
  type LinearScrollController,
} from '../utils/smoothScroll';
import type { AppSettings, FocusPayload, Todo, TodoSnapshot } from '../types';
import {
  expandedStageHeight,
  filterOpenTodos,
  getDeckWaveDelays,
  getExpandedProximityOffsets,
  getStackedDeckHeight,
  insertTodoInSortOrder,
  projectSuggestStageFloor,
  pruneHiddenUndos,
  resolveWaveOriginRank,
  TODO_CARD_HEIGHT,
  TODO_CARD_STRIDE,
} from './popoverLayout';

const EMPTY_SNAP: TodoSnapshot = {
  open: [],
  todayDone: [],
  history: [],
  projects: [],
  unreadCount: 0,
};

const DEFAULT_MANUAL_REASONS = new Set(['手动划掉', '从任务栏划掉', '已完结', '']);
const MAX_POPOVER_SHELL_H = 540;
const DECK_SECTION_PAD_Y = 28; // 14px top + 14px bottom
const MIN_HISTORY_STAGE_H = 268;
const HOVER_INTENT_MS = 50;
const EXPAND_BASE_SETTLE_MS = 345;
const COLLAPSE_BASE_SETTLE_MS = 310;

// Feature-detect CSS sibling-index() using a literal time unit (never var())
const NEEDS_SIBLING_FALLBACK =
  typeof CSS === 'undefined' ||
  typeof CSS.supports !== 'function' ||
  !CSS.supports('transition-delay: calc(sibling-index() * 0.1s)');

type UndoAction =
  | { kind: 'complete'; id: string; title: string }
  | {
      kind: 'delete';
      title: string;
      project: string | null;
      note: string | null;
      pinned: boolean;
    };

interface PointerDragSession {
  pointerId: number;
  handleEl: HTMLButtonElement;
  id: string;
  title: string;
  fromIndex: number;
  dropIndex: number;
  startY: number;
  lastClientY: number;
  startScrollTop: number;
  active: boolean;
  autoScrollRaf: number;
  lastAutoScrollAt: number;
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function PopoverView() {
  const [snap, setSnap] = useState<TodoSnapshot>(EMPTY_SNAP);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [quickText, setQuickText] = useState('');
  const [suggestIdx, setSuggestIdx] = useState(0);
  const [filter, setFilter] = useState<string>('__all__');
  const [featuredTodoId, setFeaturedTodoId] = useState<string | null>(null);
  const [activeFocusKey, setActiveFocusKey] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number>(-1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editProject, setEditProject] = useState('');
  const [undoBar, setUndoBar] = useState<UndoAction | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  // Poised hover-intent + adaptive expand state (always opens compact downward-stacked)
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [deckPeeking, setDeckPeeking] = useState(false);
  const [deckTransitioning, setDeckTransitioning] = useState(false);
  const [waveSpec, setWaveSpec] = useState<{ mode: 'expand' | 'collapse'; originRank: number }>({
    mode: 'expand',
    originRank: 0,
  });

  // Session-locked stage height: prevents pointer drift / target loss on complete, undo, filter, or history
  const [stageHeightPx, setStageHeightPx] = useState<number | null>(null);
  const [scrollOverflowing, setScrollOverflowing] = useState(false);

  // Per-row non-blocking choreography states (Complete / Undo / Delete)
  const [completingIds, setCompletingIds] = useState<Set<string>>(() => new Set());
  const [undoingIds, setUndoingIds] = useState<Map<string, UndoAction['kind']>>(() => new Map());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());

  // Drag-to-reorder & keyboard grab-move-drop state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [kbGrabbedId, setKbGrabbedId] = useState<string | null>(null);
  const [kbHintVisible, setKbHintVisible] = useState<boolean>(false);
  const [quickCommitting, setQuickCommitting] = useState<boolean>(false);
  const [newProjectTabKey, setNewProjectTabKey] = useState<string | null>(null);
  const [quickFlight, setQuickFlight] = useState<{
    seq: number;
    key: string;
    title: string;
    project: string | null;
    showGrip: boolean;
    filterGrowDelta: number;
  } | null>(null);

  const shellRef = useRef<HTMLDivElement>(null);
  const flightGhostRef = useRef<HTMLDivElement>(null);
  const quickAddFormRef = useRef<HTMLFormElement>(null);
  const quickSuggestRef = useRef<HTMLDivElement>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const editTitleRef = useRef<HTMLInputElement>(null);
  const historySearchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollInnerRef = useRef<HTMLDivElement>(null);
  const deckRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const liveRegionRef = useRef<HTMLDivElement>(null);
  const historyScrollRef = useRef<HTMLDivElement>(null);
  const historyScrollInnerRef = useRef<HTMLDivElement>(null);

  const slotElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingFlipRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const settledCardIdRef = useRef<string | null>(null);
  const stableKeyMapRef = useRef<Map<string, string>>(new Map());
  const tempToRealIdRef = useRef<Map<string, string>>(new Map());
  const pendingCreateAnimRef = useRef<{
    seq: number;
    key: string;
    composerTop: number;
    filterGrowDelta: number;
  } | null>(null);
  const flightSeqRef = useRef<number>(0);
  const ghostAnimRef = useRef<Animation | null>(null);
  const ghostClearTimerRef = useRef<number | null>(null);
  const pendingQuickCreatesRef = useRef<number>(0);
  const optimisticSeqRef = useRef<number>(0);
  const quickCommitTimerRef = useRef<number | null>(null);
  const newProjectTimerRef = useRef<number | null>(null);
  const lastSentHitRectRef = useRef<{
    left: number;
    top: number;
    right: number;
    bottom: number;
    pointerLocked: boolean;
  } | null>(null);

  const dragSessionRef = useRef<PointerDragSession | null>(null);
  const kbGrabOriginOrderRef = useRef<Todo[] | null>(null);
  const kbGrabMovedRef = useRef<boolean>(false);
  const ignoringKbBlurRef = useRef<boolean>(false);

  const popScrollCtrlRef = useRef<LinearScrollController | null>(null);
  const historyScrollCtrlRef = useRef<LinearScrollController | null>(null);
  const popScrollbarRef = useRef<LinearScrollbarHandle>(null);
  const historyScrollbarRef = useRef<LinearScrollbarHandle>(null);
  const thumbDraggingRef = useRef<boolean>(false);

  const undoTimerRef = useRef<number | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const intentTimerRef = useRef<number | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const proxRafRef = useRef<number>(0);

  const openedAtRef = useRef<number>(0);
  const shellHoveredRef = useRef<boolean>(false);
  const closeDeadZoneActiveRef = useRef<boolean>(false);
  const keyboardPinnedRef = useRef<boolean>(false);
  const lastPointerClientYRef = useRef<number | null>(null);
  const panelExpandedRef = useRef<boolean>(panelExpanded);
  panelExpandedRef.current = panelExpanded;
  const scrollOverflowingRef = useRef<boolean>(scrollOverflowing);
  scrollOverflowingRef.current = scrollOverflowing;

  // Imperative 120fps expanded-list proximity wave state (zero React re-renders during pointer scrub)
  const proxActiveRef = useRef<boolean>(false);
  const proxVisibleIdsRef = useRef<string[]>([]);
  const proxHoveringRef = useRef<boolean>(false);
  const proxTargetFRef = useRef<number>(0);
  const proxCurrentFRef = useRef<number>(0);
  const proxStrengthRef = useRef<number>(0);
  const proxLastPosRef = useRef<{ x: number; y: number } | null>(null);
  const proxLastTickRef = useRef<number>(0);
  const reducedMotionRef = useRef<boolean>(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  // Monotonic session-locked expanded base height (excludes temporary overlay floors like History / #suggest / inline edit)
  const lockedExpandedHRef = useRef<number | null>(null);
  const allowGrowOnNextLayoutRef = useRef<boolean>(false);
  const allowShrinkOnNextLayoutRef = useRef<boolean>(false);
  const prevVisibleOpenLenRef = useRef<number>(0);
  const prevTotalOpenLenRef = useRef<number>(0);
  const prevTodayDoneLenRef = useRef<number>(0);
  const prevFilterRef = useRef<string>('__all__');
  const prevMaxStageHRef = useRef<number>(0);
  const suggestFloorRef = useRef<number>(0);
  const autoFollowEditIdRef = useRef<string | null>(null);

  const completingRef = useRef<Set<string>>(new Set());
  const deletingRef = useRef<Set<string>>(new Set());
  const undoingRef = useRef(undoingIds);
  undoingRef.current = undoingIds;
  const restoringDeleteRef = useRef(false);
  const editingIdRef = useRef<string | null>(editingId);
  editingIdRef.current = editingId;
  const historyOpenRef = useRef<boolean>(historyOpen);
  historyOpenRef.current = historyOpen;
  const quickTextRef = useRef<string>(quickText);
  quickTextRef.current = quickText;
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const draggingIdRef = useRef<string | null>(draggingId);
  draggingIdRef.current = draggingId;
  const kbGrabbedIdRef = useRef<string | null>(kbGrabbedId);
  kbGrabbedIdRef.current = kbGrabbedId;

  const selectedIdxRef = useRef<number>(selectedIdx);
  selectedIdxRef.current = selectedIdx;

  const registerSlotEl = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) {
      slotElsRef.current.set(id, el);
    } else {
      slotElsRef.current.delete(id);
    }
  }, []);

  const clearHoverTimers = useCallback(() => {
    if (intentTimerRef.current) {
      window.clearTimeout(intentTimerRef.current);
      intentTimerRef.current = null;
    }
    if (leaveTimerRef.current) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const cancelPendingHoverIntent = useCallback(() => {
    if (intentTimerRef.current) {
      window.clearTimeout(intentTimerRef.current);
      intentTimerRef.current = null;
    }
    setDeckPeeking(false);
  }, []);

  const hasInteractionLock = useCallback(() => {
    return (
      editingIdRef.current !== null ||
      historyOpenRef.current ||
      quickTextRef.current.trim().length > 0 ||
      completingRef.current.size > 0 ||
      deletingRef.current.size > 0 ||
      undoingRef.current.size > 0 ||
      draggingIdRef.current !== null ||
      kbGrabbedIdRef.current !== null ||
      thumbDraggingRef.current
    );
  }, []);

  const stopProxLoop = useCallback(() => {
    if (proxRafRef.current) {
      window.cancelAnimationFrame(proxRafRef.current);
      proxRafRef.current = 0;
    }
    proxLastTickRef.current = 0;
  }, []);

  const applyProxStyles = useCallback((focalValue: number, strength: number) => {
    const ids = proxVisibleIdsRef.current;
    const count = ids.length;
    if (!proxActiveRef.current || count <= 1) return;
    const slots = getExpandedProximityOffsets(
      count,
      focalValue,
      strength,
      reducedMotionRef.current,
    );
    for (let i = 0; i < count; i++) {
      const slotEl = slotElsRef.current.get(ids[i]);
      const geom = slots[i];
      if (!slotEl || !geom) continue;
      slotEl.style.setProperty('--prox-y', `${geom.y.toFixed(2)}px`);
      slotEl.style.setProperty('--prox-scale', geom.scale.toFixed(4));
    }
  }, []);

  const clearProxStyles = useCallback(() => {
    stopProxLoop();
    proxStrengthRef.current = 0;
    for (const slotEl of slotElsRef.current.values()) {
      slotEl.style.removeProperty('--prox-y');
      slotEl.style.removeProperty('--prox-scale');
    }
  }, [stopProxLoop]);

  const startProxLoop = useCallback(() => {
    if (proxRafRef.current || !proxActiveRef.current) return;
    proxLastTickRef.current = 0;
    const step = (now: number) => {
      if (!proxActiveRef.current) {
        proxRafRef.current = 0;
        proxLastTickRef.current = 0;
        return;
      }
      const dt = proxLastTickRef.current
        ? clamp((now - proxLastTickRef.current) / 1000, 0.001, 0.05)
        : 1 / 60;
      proxLastTickRef.current = now;

      const maxIdx = Math.max(0, proxVisibleIdsRef.current.length - 1);
      const targetF = clamp(proxTargetFRef.current, 0, maxIdx);
      const currentF = clamp(proxCurrentFRef.current, 0, maxIdx);
      const targetS = proxHoveringRef.current ? 1 : 0;
      const currentS = proxStrengthRef.current;

      const nextF = currentF + (targetF - currentF) * (1 - Math.exp(-dt * 24));
      const sRate = targetS > currentS ? 18 : 13;
      const nextS = currentS + (targetS - currentS) * (1 - Math.exp(-dt * sRate));

      proxCurrentFRef.current = nextF;
      proxStrengthRef.current = nextS;

      if (Math.abs(targetF - nextF) < 0.0015 && Math.abs(targetS - nextS) < 0.002) {
        proxCurrentFRef.current = targetF;
        proxStrengthRef.current = targetS;
        if (targetS === 0) {
          clearProxStyles();
        } else {
          applyProxStyles(targetF, targetS);
        }
        proxRafRef.current = 0;
        proxLastTickRef.current = 0;
        return;
      }

      applyProxStyles(nextF, nextS);
      proxRafRef.current = window.requestAnimationFrame(step);
    };
    proxRafRef.current = window.requestAnimationFrame(step);
  }, [applyProxStyles, clearProxStyles]);

  const markTransitionWindow = useCallback((ms: number) => {
    setDeckTransitioning(true);
    if (transitionTimerRef.current) window.clearTimeout(transitionTimerRef.current);
    transitionTimerRef.current = window.setTimeout(() => {
      transitionTimerRef.current = null;
      setDeckTransitioning(false);
    }, ms);
  }, []);

  // Capture current viewport rects of every card slot for smooth FLIP animations on reorder/pin
  const captureFlipRects = useCallback((raisedId: string | null = null) => {
    const rects = new Map<string, DOMRect>();
    for (const [id, el] of slotElsRef.current.entries()) {
      if (typeof el.getAnimations === 'function') {
        el.getAnimations().forEach((a) => a.finish());
      }
      rects.set(id, el.getBoundingClientRect());
    }
    pendingFlipRectsRef.current = rects;
    settledCardIdRef.current = raisedId;
  }, []);

  const expandPanel = useCallback(
    (pinForKeyboard = false, withMotion = true) => {
      clearHoverTimers();
      closeDeadZoneActiveRef.current = false;
      setDeckPeeking(false);
      if (pinForKeyboard) {
        keyboardPinnedRef.current = true;
      }
      if (panelExpandedRef.current) return;
      const count = visibleOpenRef.current.length;
      const originRank = pinForKeyboard
        ? 0
        : resolveWaveOriginRank(
            lastPointerClientYRef.current,
            deckRef.current?.getBoundingClientRect() ?? null,
            count,
          );
      setWaveSpec({ mode: 'expand', originRank });
      panelExpandedRef.current = true;
      setPanelExpanded(true);
      if (withMotion) {
        const delays = getDeckWaveDelays(count, originRank, 'expand', reducedMotionRef.current);
        const maxD = delays.reduce((m, d) => Math.max(m, d.slotDelayMs), 0);
        markTransitionWindow(maxD + EXPAND_BASE_SETTLE_MS);
      } else {
        if (transitionTimerRef.current) {
          window.clearTimeout(transitionTimerRef.current);
          transitionTimerRef.current = null;
        }
        setDeckTransitioning(false);
      }
    },
    [clearHoverTimers, markTransitionWindow],
  );

  const collapsePanel = useCallback(
    (instant = false) => {
      clearHoverTimers();
      clearProxStyles();
      proxLastPosRef.current = null;
      closeDeadZoneActiveRef.current = false;
      setDeckPeeking(false);
      keyboardPinnedRef.current = false;
      setQuickFlight(null);
      if (ghostClearTimerRef.current) {
        window.clearTimeout(ghostClearTimerRef.current);
        ghostClearTimerRef.current = null;
      }
      ghostAnimRef.current?.cancel();
      ghostAnimRef.current = null;
      lockedExpandedHRef.current = null;
      allowGrowOnNextLayoutRef.current = false;
      allowShrinkOnNextLayoutRef.current = false;
      suggestFloorRef.current = 0;
      autoFollowEditIdRef.current = null;
      setSelectedIdx(-1);
      setEditingId(null);
      setHistoryOpen(false);
      setKbGrabbedId(null);
      setKbHintVisible(false);
      popScrollCtrlRef.current?.resetToTop(instant);
      if (!panelExpandedRef.current) return;
      const count = visibleOpenRef.current.length;
      setWaveSpec({ mode: 'collapse', originRank: 0 });
      panelExpandedRef.current = false;
      setPanelExpanded(false);
      if (instant) {
        if (transitionTimerRef.current) {
          window.clearTimeout(transitionTimerRef.current);
          transitionTimerRef.current = null;
        }
        setDeckTransitioning(false);
      } else {
        const delays = getDeckWaveDelays(count, 0, 'collapse', reducedMotionRef.current);
        const maxD = delays.reduce((m, d) => Math.max(m, d.slotDelayMs), 0);
        markTransitionWindow(maxD + COLLAPSE_BASE_SETTLE_MS);
      }
    },
    [clearHoverTimers, clearProxStyles, markTransitionWindow],
  );

  const scheduleHoverCollapse = useCallback(() => {
    if (leaveTimerRef.current) window.clearTimeout(leaveTimerRef.current);
    const scrolled = (scrollRef.current?.scrollTop ?? 0) > 8;
    const delayMs = scrolled ? 160 : 100;
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      if (shellHoveredRef.current || keyboardPinnedRef.current || hasInteractionLock()) {
        return;
      }
      collapsePanel(false);
    }, delayMs);
  }, [collapsePanel, hasInteractionLock]);

  const showUndoBar = useCallback((action: UndoAction) => {
    setUndoBar(action);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setUndoBar(null);
    }, 4400);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await api.getSnapshot();
      const openIds = new Set(next.open.map((t) => t.id));
      for (const [id, temp] of stableKeyMapRef.current.entries()) {
        if (!openIds.has(id)) {
          stableKeyMapRef.current.delete(id);
          tempToRealIdRef.current.delete(temp);
        }
      }
      setSnap(next);
    } catch {
      // ignore transient errors
    }
  }, []);

  const reportHitRect = useCallback((force = false) => {
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    let left = rect.left;
    let top = rect.top;
    let right = rect.right;
    let bottom = rect.bottom;
    const suggestEl = quickSuggestRef.current;
    if (suggestEl) {
      const sr = suggestEl.getBoundingClientRect();
      if (sr.width > 0 && sr.height > 0) {
        left = Math.min(left, sr.left);
        top = Math.min(top, sr.top);
        right = Math.max(right, sr.right);
        bottom = Math.max(bottom, sr.bottom);
      }
    }

    const next = {
      left: Math.round(left - 1),
      top: Math.round(top - 1),
      right: Math.round(right + 1),
      bottom: Math.round(bottom + 1),
      pointerLocked: draggingIdRef.current !== null || thumbDraggingRef.current,
    };
    const prev = lastSentHitRectRef.current;
    if (
      !force &&
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.right === next.right &&
      prev.bottom === next.bottom &&
      prev.pointerLocked === next.pointerLocked
    ) {
      return;
    }
    lastSentHitRectRef.current = next;
    api.updatePopoverHitRect(next).catch(() => {});
  }, []);

  const scrollAndFocus = useCallback((id: string, isDone: boolean) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const sel = isDone
          ? `.done-item[data-done-id="${CSS.escape(id)}"]`
          : `.todo-item[data-id="${CSS.escape(id)}"]`;
        const el = document.querySelector<HTMLElement>(sel);
        const scroller = scrollRef.current;
        if (el && scroller) {
          const elRect = el.getBoundingClientRect();
          const scRect = scroller.getBoundingClientRect();
          const nextTop =
            scroller.scrollTop +
            (elRect.top - scRect.top) -
            (scroller.clientHeight / 2 - elRect.height / 2);
          if (popScrollCtrlRef.current) {
            popScrollCtrlRef.current.scrollToY(Math.max(0, nextTop), false);
          } else {
            scroller.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
          }
          el.focus({ preventScroll: true });
        }
      });
    });
  }, []);

  // Attach Linear smooth + elastic scroll engines to main list and history sheet
  useEffect(() => {
    const scrollEl = scrollRef.current;
    const innerEl = scrollInnerRef.current;
    if (!scrollEl || !innerEl) return;
    const ctrl = attachLinearElasticScroll(scrollEl, innerEl, {
      maxBouncePx: 18,
      isEnabled: () =>
        !historyOpenRef.current &&
        draggingIdRef.current === null &&
        (panelExpandedRef.current || scrollOverflowingRef.current),
      onVisualUpdate: (st) => {
        popScrollbarRef.current?.update(st);
      },
    });
    popScrollCtrlRef.current = ctrl;
    return () => {
      ctrl.destroy();
      popScrollCtrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    const hScroll = historyScrollRef.current;
    const hInner = historyScrollInnerRef.current;
    if (!hScroll || !hInner) return;
    const ctrl = attachLinearElasticScroll(hScroll, hInner, {
      maxBouncePx: 14,
      isEnabled: () => historyOpenRef.current,
      onVisualUpdate: (st) => {
        historyScrollbarRef.current?.update(st);
      },
    });
    historyScrollCtrlRef.current = ctrl;
    return () => {
      ctrl.destroy();
      historyScrollCtrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    refresh();
    api.getSettings().then(setSettings).catch(() => {});

    const unlisteners = [
      listen('todos-changed', () => {
        // add_todo emits before returning its new id. Mark the restored/created row
        // before the first snapshot paints it, then refresh cleanly on settle.
        if (!restoringDeleteRef.current && pendingQuickCreatesRef.current === 0) {
          refresh();
        }
      }),
      listen('popover-cursor-outside', () => {
        if (proxHoveringRef.current) {
          proxHoveringRef.current = false;
          proxLastPosRef.current = null;
          if (proxActiveRef.current) {
            startProxLoop();
          }
        }
        if (shellHoveredRef.current) {
          shellHoveredRef.current = false;
          closeDeadZoneActiveRef.current = false;
          cancelPendingHoverIntent();
          if (!keyboardPinnedRef.current && !hasInteractionLock()) {
            scheduleHoverCollapse();
          }
        }
      }),
      listen<AppSettings>('settings-changed', (ev) => {
        setSettings(ev.payload);
      }),
      listen('popover-opened', () => {
        openedAtRef.current = performance.now();
        shellHoveredRef.current = false;
        closeDeadZoneActiveRef.current = false;
        keyboardPinnedRef.current = false;
        proxHoveringRef.current = false;
        proxLastPosRef.current = null;
        lastPointerClientYRef.current = null;
        setFeaturedTodoId(null);
        setActiveFocusKey(null);
        collapsePanel(true);
        refresh();
        setTimeout(() => quickInputRef.current?.focus(), 30);
        setTimeout(() => {
          api.clearUnread().catch(() => {});
        }, 1800);
      }),
      listen<FocusPayload>('popover-focus-todo', async (ev) => {
        const { id, isDone } = ev.payload;
        openedAtRef.current = performance.now();
        setActiveFocusKey(`${isDone ? 'done' : 'open'}:${id}`);

        if (!isDone) {
          // Promote clicked taskbar/toast open todo to Card #1 immediately (zero flash)
          setFeaturedTodoId(id);
          setEditingId(null);
          setHistoryOpen(false);
          popScrollCtrlRef.current?.resetToTop(true);
        } else {
          setFeaturedTodoId(null);
          setEditingId(null);
          setHistoryOpen(false);
          expandPanel(true, true);
        }

        let currentSnap = snapRef.current;
        try {
          currentSnap = await api.getSnapshot();
          allowGrowOnNextLayoutRef.current = true;
          setSnap(currentSnap);
        } catch {
          // use cached snap
        }

        if (!isDone) {
          const target = currentSnap.open.find((t) => t.id === id);
          if (target) {
            const curF = filterRef.current;
            const hiddenByFilter =
              (curF === '__none__' && !!target.project) ||
              (curF !== '__all__' && curF !== '__none__' && target.project !== curF);
            if (hiddenByFilter) {
              setFilter('__all__');
            }
          }
        } else {
          scrollAndFocus(id, true);
        }
        api.clearUnread().catch(() => {});
      }),
      listen('popover-clear-focus', () => {
        shellHoveredRef.current = false;
        closeDeadZoneActiveRef.current = false;
        keyboardPinnedRef.current = false;
        proxHoveringRef.current = false;
        proxLastPosRef.current = null;
        lastPointerClientYRef.current = null;
        setActiveFocusKey(null);
        setFeaturedTodoId(null);
        setConfirmClearHistory(false);
        setUndoBar(null);
        collapsePanel(true);
      }),
    ];

    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const onMqChange = (ev: MediaQueryListEvent) => {
      reducedMotionRef.current = ev.matches;
      if (proxActiveRef.current && proxHoveringRef.current) {
        applyProxStyles(proxCurrentFRef.current, proxStrengthRef.current);
      }
    };
    mq?.addEventListener?.('change', onMqChange);

    return () => {
      mq?.removeEventListener?.('change', onMqChange);
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      if (transitionTimerRef.current) window.clearTimeout(transitionTimerRef.current);
      if (quickCommitTimerRef.current) window.clearTimeout(quickCommitTimerRef.current);
      if (newProjectTimerRef.current) window.clearTimeout(newProjectTimerRef.current);
      if (ghostClearTimerRef.current) window.clearTimeout(ghostClearTimerRef.current);
      ghostAnimRef.current?.cancel();
      clearHoverTimers();
      stopProxLoop();
      document.documentElement.classList.remove('is-dragging-card');
      unlisteners.forEach((p) => p.then((u) => u()));
    };
  }, [
    refresh,
    scrollAndFocus,
    expandPanel,
    collapsePanel,
    clearHoverTimers,
    cancelPendingHoverIntent,
    hasInteractionLock,
    scheduleHoverCollapse,
    clearProxStyles,
    stopProxLoop,
    startProxLoop,
  ]);

  // All known project names (from open + todayDone + history) for fast # autocomplete
  const knownProjects = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of snap.open) {
      if (t.project) counts.set(t.project, (counts.get(t.project) ?? 0) + 1);
    }
    for (const t of snap.todayDone) {
      if (t.project && !counts.has(t.project)) counts.set(t.project, 0);
    }
    for (const t of snap.history) {
      if (t.project && !counts.has(t.project)) counts.set(t.project, 0);
    }
    return Array.from(counts.entries()).map(([name, openCount]) => ({ name, openCount }));
  }, [snap.open, snap.todayDone, snap.history]);

  // Detect active trailing #project fragment in Quick-Add
  const hashMatch = useMemo(() => quickText.match(/(?:^|\s)#([^\s#]*)$/), [quickText]);
  const projectSuggestions = useMemo(() => {
    if (!hashMatch) return [];
    const query = hashMatch[1].toLowerCase();
    return knownProjects
      .filter((p) => p.name.toLowerCase().includes(query) && p.name.toLowerCase() !== query)
      .slice(0, 5);
  }, [hashMatch, knownProjects]);

  useEffect(() => {
    setSuggestIdx(0);
  }, [hashMatch?.[1]]);

  // Resume hover collapse once transient locks release while cursor is outside
  useEffect(() => {
    if (
      panelExpanded &&
      !shellHoveredRef.current &&
      !keyboardPinnedRef.current &&
      !hasInteractionLock()
    ) {
      scheduleHoverCollapse();
    }
  }, [
    panelExpanded,
    editingId,
    historyOpen,
    quickText,
    completingIds,
    deletingIds,
    undoingIds,
    draggingId,
    kbGrabbedId,
    hasInteractionLock,
    scheduleHoverCollapse,
  ]);

  // Keep expanded cursor-proximity wave aligned if user scrolls while hovering the deck
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = () => {
      if (!proxActiveRef.current || !proxHoveringRef.current) return;
      const clientY = lastPointerClientYRef.current;
      const deckEl = deckRef.current;
      const count = proxVisibleIdsRef.current.length;
      if (clientY === null || !deckEl || count <= 1) return;
      const yInDeck = clientY - deckEl.getBoundingClientRect().top;
      proxTargetFRef.current = clamp(
        (yInDeck - TODO_CARD_HEIGHT / 2) / TODO_CARD_STRIDE,
        0,
        count - 1,
      );
      startProxLoop();
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [startProxLoop]);

  const applyProjectSuggestion = useCallback((projName: string) => {
    setQuickText((prev) => prev.replace(/#[^\s#]*$/, `#${projName} `));
    quickInputRef.current?.focus();
  }, []);

  const filterTabs = useMemo(() => {
    const counts: Record<string, number> = { __all__: snap.open.length, __none__: 0 };
    const order: string[] = [];
    for (const t of snap.open) {
      if (t.project) {
        if (!counts[t.project]) {
          counts[t.project] = 0;
          order.push(t.project);
        }
        counts[t.project]++;
      } else {
        counts.__none__++;
      }
    }
    if (order.length === 0) return [];
    const tabs = [{ key: '__all__', label: '全部', cnt: counts.__all__ }].concat(
      order.map((p) => ({ key: p, label: p, cnt: counts[p] })),
    );
    if (counts.__none__ > 0) {
      tabs.push({ key: '__none__', label: '未分类', cnt: counts.__none__ });
    }
    return tabs;
  }, [snap.open]);

  useEffect(() => {
    if (filter !== '__all__' && filter !== '__none__') {
      const exists = snap.open.some((t) => t.project === filter);
      if (!exists) setFilter('__all__');
    }
  }, [filter, snap.open]);

  // Live shell hit-rect tracking for OS-level transparent click-through
  useEffect(() => {
    reportHitRect();
    const shell = shellRef.current;
    if (!shell || typeof ResizeObserver === 'undefined') return;
    let lastTransitionSyncAt = 0;
    const ro = new ResizeObserver(() => {
      if (deckTransitioning && draggingIdRef.current === null) {
        const now = performance.now();
        if (now - lastTransitionSyncAt < 48) return;
        lastTransitionSyncAt = now;
      }
      reportHitRect();
    });
    ro.observe(shell);
    return () => ro.disconnect();
  }, [deckTransitioning, reportHitRect]);

  useEffect(() => {
    reportHitRect();
    if (draggingId === null) return;
    let raf = 0;
    const step = () => {
      reportHitRect();
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, [draggingId, reportHitRect]);

  // Promote taskbar-clicked todo (`featuredTodoId`) to Card #1 while keeping relative order for the rest
  const visibleOpen = useMemo(
    () => filterOpenTodos(snap.open, filter, featuredTodoId),
    [snap.open, filter, featuredTodoId],
  );

  const visibleOpenRef = useRef(visibleOpen);
  visibleOpenRef.current = visibleOpen;

  useEffect(() => {
    if (editingId !== null && !visibleOpen.some((t) => t.id === editingId)) {
      setEditingId(null);
    }
  }, [editingId, visibleOpen]);

  useEffect(() => {
    if (undoingIds.size && visibleOpen.length < snap.open.length) {
      setUndoingIds((prev) => pruneHiddenUndos(prev, snap.open, visibleOpen));
    }
  }, [undoingIds, snap.open, visibleOpen]);

  const isStackable = visibleOpen.length > 1;
  const isDeckStacked = isStackable && !panelExpanded;
  const stackedDeckH = getStackedDeckHeight(visibleOpen.length);
  const hasExpandableContent = isStackable || (visibleOpen.length > 0 && snap.todayDone.length > 0);
  const canReorder = visibleOpen.length > 1 && !isDeckStacked;
  const isProximityActive =
    panelExpanded &&
    !deckTransitioning &&
    editingId === null &&
    draggingId === null &&
    kbGrabbedId === null &&
    !historyOpen &&
    visibleOpen.length > 1;
  const waveDelays = useMemo(
    () =>
      deckTransitioning && isStackable
        ? getDeckWaveDelays(
            visibleOpen.length,
            waveSpec.originRank,
            waveSpec.mode,
            reducedMotionRef.current,
          )
        : null,
    [deckTransitioning, isStackable, visibleOpen.length, waveSpec],
  );

  proxActiveRef.current = isProximityActive;
  proxVisibleIdsRef.current = visibleOpen.map((t) => t.id);

  // Engage or clear expanded-list cursor-proximity wave cleanly around deck transitions
  useEffect(() => {
    if (!isProximityActive) {
      clearProxStyles();
      return;
    }
    if (
      proxHoveringRef.current &&
      lastPointerClientYRef.current !== null &&
      deckRef.current
    ) {
      const yInDeck = lastPointerClientYRef.current - deckRef.current.getBoundingClientRect().top;
      const targetF = clamp(
        (yInDeck - TODO_CARD_HEIGHT / 2) / TODO_CARD_STRIDE,
        0,
        Math.max(0, proxVisibleIdsRef.current.length - 1),
      );
      proxTargetFRef.current = targetF;
      if (proxStrengthRef.current < 0.02) {
        proxCurrentFRef.current = targetF;
      }
      startProxLoop();
    }
  }, [isProximityActive, clearProxStyles, startProxLoop]);

  // Execute smooth FLIP displacement + composer Flight-to-Slot entrance animations
  useLayoutEffect(() => {
    const prevRects = pendingFlipRectsRef.current;
    const createAnim = pendingCreateAnimRef.current;
    if (!prevRects && !createAnim) return;
    pendingFlipRectsRef.current = null;
    pendingCreateAnimRef.current = null;
    const raisedId = settledCardIdRef.current;
    settledCardIdRef.current = null;

    const reduced = reducedMotionRef.current;
    const flipDur = createAnim ? (reduced ? 400 : 460) : reduced ? 160 : 300;
    const flipEase = createAnim ? 'cubic-bezier(0.22, 0.72, 0.30, 1)' : 'cubic-bezier(0.22, 1, 0.36, 1)';

    let destScrolledVisible = true;
    if (createAnim) {
      const resolvedKey = tempToRealIdRef.current.get(createAnim.key) ?? createAnim.key;
      const targetEl =
        slotElsRef.current.get(createAnim.key) ?? slotElsRef.current.get(resolvedKey);
      const scroller = scrollRef.current;
      if (targetEl && scroller && panelExpandedRef.current) {
        const elTop = targetEl.offsetTop;
        const elBottom = elTop + targetEl.offsetHeight;
        if (elTop <= 16) {
          if (scroller.scrollTop > 0) {
            popScrollCtrlRef.current?.scrollToY(0, true);
          }
        } else if (
          elTop < scroller.scrollTop + 10 ||
          elBottom > scroller.scrollTop + scroller.clientHeight - 10
        ) {
          popScrollCtrlRef.current?.scrollToY(Math.max(0, elTop - 14), false);
          destScrolledVisible = false;
        }
      }
    }

    if (prevRects) {
      for (const [id, prevRect] of prevRects.entries()) {
        const resolvedId = tempToRealIdRef.current.get(id) ?? id;
        const el = slotElsRef.current.get(id) ?? slotElsRef.current.get(resolvedId);
        if (!el || typeof el.animate !== 'function') continue;
        el.getAnimations().forEach((a) => a.finish());
        const nextRect = el.getBoundingClientRect();
        const dx = prevRect.left - nextRect.left;
        const dy = prevRect.top - nextRect.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;

        if (id === raisedId) {
          el.classList.add('is-settling');
        }
        const anim = el.animate(
          [
            { translate: `${dx.toFixed(1)}px ${dy.toFixed(1)}px` },
            { translate: '0px 0px' },
          ],
          {
            duration: flipDur,
            easing: flipEase,
          },
        );
        if (id === raisedId) {
          anim.finished
            .catch(() => {})
            .finally(() => {
              if (dragSessionRef.current?.id !== id) {
                el.classList.remove('is-settling');
              }
            });
        }
      }
    }

    if (createAnim) {
      const resolvedKey = tempToRealIdRef.current.get(createAnim.key) ?? createAnim.key;
      const el = slotElsRef.current.get(createAnim.key) ?? slotElsRef.current.get(resolvedKey);
      const ghostEl = flightGhostRef.current;
      const shellEl = shellRef.current;
      const composerEl = quickAddFormRef.current;
      if (el && typeof el.animate === 'function') {
        el.getAnimations().forEach((a) => a.finish());
        const cardEl = el.querySelector<HTMLElement>('.todo-item') ?? el;
        const destRect = cardEl.getBoundingClientRect();
        const canMorphGhost =
          destScrolledVisible &&
          ghostEl &&
          shellEl &&
          composerEl &&
          typeof ghostEl.animate === 'function' &&
          destRect.width > 0 &&
          destRect.height > 0;

        el.classList.add('is-entering-flight');

        if (canMorphGhost) {
          const shellRect = shellEl.getBoundingClientRect();
          const compRect = composerEl.getBoundingClientRect();
          const originLeft = shellRect.left + shellEl.clientLeft;
          const originTop = shellRect.top + shellEl.clientTop;
          const startX = compRect.left - originLeft;
          const startY = compRect.top - originTop;
          const startW = compRect.width;
          const startH = compRect.height;
          const destX = destRect.left - originLeft;
          const destY = destRect.top - originTop + createAnim.filterGrowDelta;
          const destW = destRect.width;
          const destH = destRect.height;

          ghostAnimRef.current?.cancel();
          const morphDur = reduced ? 400 : 460;
          const seq = createAnim.seq;
          const gAnim = ghostEl.animate(
            [
              {
                transform: `translate3d(${startX.toFixed(1)}px, ${startY.toFixed(1)}px, 0)`,
                inlineSize: `${startW.toFixed(1)}px`,
                blockSize: `${startH.toFixed(1)}px`,
                borderRadius: '0px',
                backgroundColor: 'var(--surface-chrome)',
                borderColor: 'var(--border-subtle)',
                backdropFilter: 'blur(0px) saturate(1)',
                boxShadow: '0 2px 8px rgba(8, 14, 12, 0.08)',
                opacity: 1,
                easing: 'cubic-bezier(0.22, 0.72, 0.30, 1)',
              },
              {
                offset: 0.28,
                transform: `translate3d(${(startX + (destX - startX) * 0.42).toFixed(1)}px, ${(startY + (destY - startY) * 0.34).toFixed(1)}px, 0)`,
                inlineSize: `${(startW + (destW - startW) * 0.65).toFixed(1)}px`,
                blockSize: `${destH.toFixed(1)}px`,
                borderRadius: 'var(--radius-card)',
                backgroundColor: 'var(--surface-card)',
                borderColor: 'var(--brand-soft-border)',
                backdropFilter: 'var(--glass-blur-card)',
                boxShadow:
                  '0 10px 24px rgba(8, 14, 12, 0.16), 0 0 0 1px var(--brand-soft), var(--card-rim)',
                opacity: 1,
                easing: 'cubic-bezier(0.22, 0.72, 0.30, 1)',
              },
              {
                offset: 0.88,
                transform: `translate3d(${destX.toFixed(1)}px, ${destY.toFixed(1)}px, 0)`,
                inlineSize: `${destW.toFixed(1)}px`,
                blockSize: `${destH.toFixed(1)}px`,
                borderRadius: 'var(--radius-card)',
                backgroundColor: 'var(--card-glass-bg)',
                borderColor: 'var(--brand-soft-border)',
                backdropFilter: 'var(--glass-blur-card)',
                boxShadow:
                  '0 10px 26px rgba(8, 14, 12, 0.16), 0 0 0 1px var(--brand-soft), var(--card-rim)',
                opacity: 1,
                easing: 'linear',
              },
              {
                offset: 0.92,
                transform: `translate3d(${destX.toFixed(1)}px, ${destY.toFixed(1)}px, 0)`,
                inlineSize: `${destW.toFixed(1)}px`,
                blockSize: `${destH.toFixed(1)}px`,
                borderRadius: 'var(--radius-card)',
                backgroundColor: 'var(--card-glass-bg)',
                borderColor: 'var(--brand-soft-border)',
                backdropFilter: 'var(--glass-blur-card)',
                boxShadow:
                  '0 10px 26px rgba(8, 14, 12, 0.16), 0 0 0 1px var(--brand-soft), var(--card-rim)',
                opacity: 0,
              },
              {
                offset: 1,
                transform: `translate3d(${destX.toFixed(1)}px, ${destY.toFixed(1)}px, 0)`,
                inlineSize: `${destW.toFixed(1)}px`,
                blockSize: `${destH.toFixed(1)}px`,
                borderRadius: 'var(--radius-card)',
                backgroundColor: 'var(--card-glass-bg)',
                borderColor: 'var(--brand-soft-border)',
                backdropFilter: 'var(--glass-blur-card)',
                boxShadow:
                  '0 10px 26px rgba(8, 14, 12, 0.16), 0 0 0 1px var(--brand-soft), var(--card-rim)',
                opacity: 0,
              },
            ],
            {
              duration: morphDur,
              fill: 'forwards',
            },
          );
          ghostAnimRef.current = gAnim;

          if (ghostClearTimerRef.current) window.clearTimeout(ghostClearTimerRef.current);
          const finishGhost = () => {
            if (ghostClearTimerRef.current) {
              window.clearTimeout(ghostClearTimerRef.current);
              ghostClearTimerRef.current = null;
            }
            if (ghostAnimRef.current === gAnim) {
              ghostAnimRef.current = null;
            }
            if (flightSeqRef.current === seq) {
              setQuickFlight(null);
            }
          };
          ghostClearTimerRef.current = window.setTimeout(finishGhost, morphDur + 80);
          gAnim.finished.then(finishGhost).catch(finishGhost);

          const slotAnim = el.animate(
            [
              { opacity: 0 },
              { opacity: 0, offset: 0.89 },
              { opacity: 1, offset: 0.90 },
              { opacity: 1, offset: 1 },
            ],
            {
              duration: morphDur,
            },
          );
          const clearSlotTimer = window.setTimeout(() => {
            el.classList.remove('is-entering-flight');
          }, morphDur + 140);
          slotAnim.finished.catch(() => {
            window.clearTimeout(clearSlotTimer);
            el.classList.remove('is-entering-flight');
          });
        } else {
          if (flightSeqRef.current === createAnim.seq) {
            setQuickFlight(null);
          }
          const startDy = clamp(createAnim.composerTop - destRect.top, -240, -18);
          const keyframes = reduced
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                {
                  translate: `0px ${startDy.toFixed(1)}px`,
                  scale: 0.965,
                  opacity: 0.16,
                },
                {
                  translate: '0px 0px',
                  scale: 1,
                  opacity: 1,
                },
              ];
          const flightAnim = el.animate(keyframes, {
            duration: reduced ? 160 : 420,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          });
          const clearTimer = window.setTimeout(() => {
            el.classList.remove('is-entering-flight');
          }, reduced ? 200 : 640);
          flightAnim.finished.catch(() => {
            window.clearTimeout(clearTimer);
            el.classList.remove('is-entering-flight');
          });
        }
      }
    }
  }, [visibleOpen]);

  // Deterministic, session-locked height calculation (ZERO ResizeObserver transition restarts & ZERO pointer drift!)
  useLayoutEffect(() => {
    const hasUndoBar = Boolean(undoBar && !historyOpen);
    const filterBarH = filterTabs.length > 0 ? 34 : 0;
    const footerH = (hasUndoBar ? 66 : 34) + 1;
    const chromeH = 44 + 42 + filterBarH + footerH + 2;
    const maxStageH = Math.max(92, MAX_POPOVER_SHELL_H - chromeH);
    const prevMaxStageH = prevMaxStageHRef.current;
    prevMaxStageHRef.current = maxStageH;
    const inner = scrollInnerRef.current;
    const prevOpenLen = prevVisibleOpenLenRef.current;
    prevVisibleOpenLenRef.current = visibleOpen.length;
    const prevTotalOpenLen = prevTotalOpenLenRef.current;
    prevTotalOpenLenRef.current = snap.open.length;
    const prevDoneLen = prevTodayDoneLenRef.current;
    prevTodayDoneLenRef.current = snap.todayDone.length;
    const prevFilter = prevFilterRef.current;
    prevFilterRef.current = filter;

    const suggestFloor = projectSuggestStageFloor(projectSuggestions.length, filterBarH);
    if (projectSuggestions.length === 0) {
      suggestFloorRef.current = 0;
    } else {
      suggestFloorRef.current = Math.max(suggestFloorRef.current, suggestFloor);
    }

    if (!panelExpanded) {
      lockedExpandedHRef.current = null;
      allowGrowOnNextLayoutRef.current = false;
      allowShrinkOnNextLayoutRef.current = false;

      if (visibleOpen.length > 0) {
        const compactH = Math.min(stackedDeckH + DECK_SECTION_PAD_Y, maxStageH);
        const nextH = Math.min(maxStageH, Math.max(compactH, suggestFloorRef.current));
        setStageHeightPx(nextH);
        setScrollOverflowing(false);
      } else {
        const emptyNaturalH = Math.ceil(inner?.offsetHeight ?? inner?.scrollHeight ?? 148);
        const nextH = Math.min(maxStageH, Math.max(emptyNaturalH, suggestFloorRef.current));
        setStageHeightPx(nextH);
        setScrollOverflowing(emptyNaturalH > nextH + 1);
      }
      popScrollCtrlRef.current?.sync();
      reportHitRect();
      requestAnimationFrame(() => {
        popScrollCtrlRef.current?.sync();
        reportHitRect();
      });
      return;
    }

    // Exclude transient inline-editor and keyboard-grab hint heights from lockedExpandedHRef
    // so collapsing details or dropping a grabbed card smoothly returns to base height.
    let sumEditorOuterH = 0;
    let activeEditorTargetH = 0;
    if (inner) {
      for (const editorEl of inner.querySelectorAll<HTMLElement>('.inline-editor')) {
        sumEditorOuterH += editorEl.offsetHeight;
      }
      if (editingId !== null) {
        const activeInner = inner.querySelector<HTMLElement>(
          `.todo-item[data-id="${CSS.escape(editingId)}"] .inline-editor-inner`,
        );
        if (activeInner) {
          activeEditorTargetH = Math.ceil(activeInner.offsetHeight);
        }
      }
    }
    const rawInnerH = Math.ceil(inner?.offsetHeight ?? 0);
    const baseNaturalH = Math.max(0, rawInnerH - sumEditorOuterH);
    const targetNaturalH = baseNaturalH + activeEditorTargetH;
    let kbHintH = 0;
    if (inner) {
      for (const hintEl of inner.querySelectorAll<HTMLElement>('.reorder-kb-hint')) {
        kbHintH += Math.ceil(hintEl.offsetHeight);
      }
    }
    const lockableNaturalH = Math.max(0, baseNaturalH - kbHintH);

    const externalDeleteShrank =
      filter === prevFilter &&
      snap.open.length < prevTotalOpenLen &&
      snap.todayDone.length <= prevDoneLen &&
      deletingRef.current.size === 0 &&
      completingRef.current.size === 0;
    const allowShrink = allowShrinkOnNextLayoutRef.current || externalDeleteShrank;

    const stage = expandedStageHeight({
      locked: lockedExpandedHRef.current,
      natural: lockableNaturalH,
      max: maxStageH,
      openCount: visibleOpen.length,
      allowGrow:
        allowGrowOnNextLayoutRef.current ||
        visibleOpen.length > prevOpenLen ||
        (prevMaxStageH > 0 && maxStageH > prevMaxStageH),
      allowShrink,
    });
    lockedExpandedHRef.current = stage.locked;
    allowGrowOnNextLayoutRef.current = false;
    allowShrinkOnNextLayoutRef.current = false;

    // Temporary overlay floors (inline editor, kb grab hint, History sheet, #project suggestions)
    // expand the stage while active without polluting lockedExpandedHRef.
    let nextH = stage.height;
    if (activeEditorTargetH > 0 || kbHintH > 0) {
      nextH = Math.max(nextH, Math.min(maxStageH, targetNaturalH));
    }
    if (historyOpen) {
      nextH = Math.max(nextH, Math.min(MIN_HISTORY_STAGE_H, maxStageH));
    }
    if (suggestFloorRef.current > 0) {
      nextH = Math.max(nextH, Math.min(maxStageH, suggestFloorRef.current));
    }

    setStageHeightPx(nextH);
    setScrollOverflowing(targetNaturalH > nextH + 1);
    popScrollCtrlRef.current?.sync();
    reportHitRect();
    requestAnimationFrame(() => {
      popScrollCtrlRef.current?.sync();
      if (historyOpenRef.current) {
        historyScrollCtrlRef.current?.sync();
      }
      reportHitRect();
    });
  }, [
    panelExpanded,
    visibleOpen.length,
    snap.open.length,
    stackedDeckH,
    snap.todayDone.length,
    filterTabs.length,
    editingId,
    kbGrabbedId,
    kbHintVisible,
    historyOpen,
    undoBar,
    projectSuggestions.length,
    filter,
    reportHitRect,
  ]);

  useEffect(() => {
    if (selectedIdx >= visibleOpen.length) {
      setSelectedIdx(visibleOpen.length - 1);
    }
  }, [selectedIdx, visibleOpen.length]);

  // Keep keyboard-selected card scrolled smoothly into view
  useEffect(() => {
    if (selectedIdx < 0 || !panelExpanded || historyOpen) return;
    const todo = visibleOpen[selectedIdx];
    if (!todo) return;
    const scroller = scrollRef.current;
    const el = document.querySelector<HTMLElement>(`.todo-item[data-id="${CSS.escape(todo.id)}"]`);
    if (!scroller || !el) return;
    const scRect = scroller.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (elRect.top < scRect.top + 8) {
      const nextTop = scroller.scrollTop - (scRect.top + 10 - elRect.top);
      popScrollCtrlRef.current?.scrollToY(Math.max(0, nextTop), false);
    } else if (elRect.bottom > scRect.bottom - 8) {
      const nextTop = scroller.scrollTop + (elRect.bottom - (scRect.bottom - 10));
      popScrollCtrlRef.current?.scrollToY(nextTop, false);
    }
  }, [selectedIdx, panelExpanded, historyOpen, visibleOpen]);

  useEffect(() => {
    if (!confirmClearHistory) return;
    const t = window.setTimeout(() => setConfirmClearHistory(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirmClearHistory]);

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return snap.history;
    return snap.history.filter(
      (h) =>
        h.title.toLowerCase().includes(q) ||
        (h.completedReason || '').toLowerCase().includes(q) ||
        (h.project || '').toLowerCase().includes(q),
    );
  }, [snap.history, historyQuery]);

  // Commit a reorder cleanly (optimistic update + cross-pin-boundary harmony + SQLite persistence)
  const commitReorder = useCallback(
    (fromIndex: number, toIndex: number, announce = true) => {
      const list = visibleOpenRef.current;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= list.length ||
        toIndex >= list.length
      ) {
        return;
      }

      const nextVisible = [...list];
      const [moved] = nextVisible.splice(fromIndex, 1);
      nextVisible.splice(toIndex, 0, moved);

      // Keep the card right where the user dropped it when crossing the pinned/unpinned boundary
      const prevItem = toIndex > 0 ? nextVisible[toIndex - 1] : null;
      const nextItem = toIndex < nextVisible.length - 1 ? nextVisible[toIndex + 1] : null;
      let nextPinned = moved.pinned;
      if (nextItem?.pinned) {
        nextPinned = true;
      } else if (prevItem && !prevItem.pinned) {
        nextPinned = false;
      }
      const pinChanged = nextPinned !== moved.pinned;
      if (pinChanged) {
        nextVisible[toIndex] = { ...moved, pinned: nextPinned };
      }

      const orderedIds = nextVisible.map((t) => t.id);
      const visibleIdSet = new Set(orderedIds);
      const orderedQueue = [...nextVisible];

      setFeaturedTodoId(null);
      setSnap((prev) => {
        let qIdx = 0;
        const mergedOpen = prev.open.map((item) =>
          visibleIdSet.has(item.id) ? orderedQueue[qIdx++] : item,
        );
        return { ...prev, open: mergedOpen };
      });

      if (announce) {
        announceScreenReader(
          `已将「${moved.title}」移至第 ${toIndex + 1} 位${pinChanged ? (nextPinned ? '并置顶' : '并取消置顶') : ''}`,
          liveRegionRef.current,
        );
      }

      api
        .reorderTodos({
          orderedIds,
          pinnedId: pinChanged ? moved.id : null,
          pinnedValue: pinChanged ? nextPinned : null,
        })
        .catch(() => {
          refresh();
        });
    },
    [refresh],
  );

  // =========================================================================
  // Pointer Drag-to-Reorder Engine (Pointer Capture + Midpoints + Drop Marker + Auto-Scroll)
  // =========================================================================
  const clearDropMarker = useCallback(() => {
    const deckEl = deckRef.current;
    if (!deckEl) return;
    delete deckEl.dataset.drop;
    deckEl.style.removeProperty('--drop-x');
    deckEl.style.removeProperty('--drop-y');
    deckEl.style.removeProperty('--drop-w');
  }, []);

  const updateDragVisualsAndDropSpot = useCallback(
    (session: PointerDragSession) => {
      const scrollEl = scrollRef.current;
      const deckEl = deckRef.current;
      const dragSlotEl = slotElsRef.current.get(session.id);
      if (!scrollEl || !deckEl || !dragSlotEl) return;

      const dy =
        session.lastClientY - session.startY + (scrollEl.scrollTop - session.startScrollTop);
      dragSlotEl.style.setProperty('--drag-y', `${dy.toFixed(1)}px`);

      const scRect = scrollEl.getBoundingClientRect();
      const deckRect = deckEl.getBoundingClientRect();
      const clampedY = clamp(session.lastClientY, scRect.top, scRect.bottom);
      const pointerInDeck = clampedY - deckRect.top;

      const list = visibleOpenRef.current;
      let insertIndex = list.length;
      for (let i = 0; i < list.length; i++) {
        const slot = slotElsRef.current.get(list[i].id);
        if (!slot) continue;
        // Layout midpoints ignore in-flight translate animations for rock-solid drop targeting
        const mid = slot.offsetTop + slot.offsetHeight / 2;
        if (pointerInDeck < mid) {
          insertIndex = i;
          break;
        }
      }

      // Skip no-op drops (dropping back into the item's own slot)
      if (insertIndex === session.fromIndex || insertIndex === session.fromIndex + 1) {
        session.dropIndex = session.fromIndex;
        clearDropMarker();
        return;
      }

      const targetIndex = insertIndex > session.fromIndex ? insertIndex - 1 : insertIndex;
      session.dropIndex = targetIndex;

      // Center drop marker cleanly in the 8px gap between stationary neighbor rects
      let gapY = deckRect.top;
      if (insertIndex === 0) {
        const firstEl = slotElsRef.current.get(list[0].id);
        gapY = firstEl ? firstEl.getBoundingClientRect().top - 4 : deckRect.top;
      } else if (insertIndex >= list.length) {
        const lastEl = slotElsRef.current.get(list[list.length - 1].id);
        gapY = lastEl ? lastEl.getBoundingClientRect().bottom + 4 : deckRect.bottom;
      } else {
        const prevEl = slotElsRef.current.get(list[insertIndex - 1].id);
        const nextEl = slotElsRef.current.get(list[insertIndex].id);
        if (prevEl && nextEl) {
          gapY = (prevEl.getBoundingClientRect().bottom + nextEl.getBoundingClientRect().top) / 2;
        }
      }

      const safeGapY = clamp(gapY, scRect.top + 3, scRect.bottom - 3);
      deckEl.dataset.drop = '1';
      deckEl.style.setProperty('--drop-x', `${deckRect.left.toFixed(1)}px`);
      deckEl.style.setProperty('--drop-y', `${safeGapY.toFixed(1)}px`);
      deckEl.style.setProperty('--drop-w', `${deckRect.width.toFixed(1)}px`);
    },
    [clearDropMarker],
  );

  const finishPointerDrag = useCallback(
    (commit: boolean) => {
      const session = dragSessionRef.current;
      if (!session) return;
      dragSessionRef.current = null;

      if (session.autoScrollRaf) {
        window.cancelAnimationFrame(session.autoScrollRaf);
      }

      const dragSlotEl = slotElsRef.current.get(session.id);
      const draggedRectBeforeClear =
        session.active && dragSlotEl ? dragSlotEl.getBoundingClientRect() : null;

      try {
        if (session.handleEl.hasPointerCapture(session.pointerId)) {
          session.handleEl.releasePointerCapture(session.pointerId);
        }
      } catch {
        // ignore
      }

      document.documentElement.classList.remove('is-dragging-card');
      clearDropMarker();

      if (session.active) {
        const shouldMove = commit && session.dropIndex !== session.fromIndex;
        if (shouldMove) {
          // Capture sibling rects + lifted card's current visual rect before clearing --drag-y
          captureFlipRects(session.id);
          if (dragSlotEl) {
            dragSlotEl.style.removeProperty('--drag-y');
          }
          setDraggingId(null);
          commitReorder(session.fromIndex, session.dropIndex, true);
          requestAnimationFrame(() => {
            const settled = slotElsRef.current.get(session.id);
            settled?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          });
        } else {
          // Return smoothly to original slot via FLIP (cancel or no-op drop)
          if (dragSlotEl) {
            dragSlotEl.style.removeProperty('--drag-y');
          }
          setDraggingId(null);
          if (
            draggedRectBeforeClear &&
            dragSlotEl &&
            typeof dragSlotEl.animate === 'function'
          ) {
            dragSlotEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const destRect = dragSlotEl.getBoundingClientRect();
            const dy = draggedRectBeforeClear.top - destRect.top;
            if (Math.abs(dy) > 1) {
              dragSlotEl.classList.add('is-settling');
              dragSlotEl
                .animate(
                  [{ translate: `0px ${dy.toFixed(1)}px` }, { translate: '0px 0px' }],
                  { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
                )
                .finished.catch(() => {})
                .finally(() => {
                  if (dragSessionRef.current?.id !== session.id) {
                    dragSlotEl.classList.remove('is-settling');
                  }
                });
            }
          }
          if (!commit) {
            announceScreenReader(`已取消调整「${session.title}」顺序`, liveRegionRef.current);
          }
        }
      } else {
        setDraggingId(null);
      }
    },
    [captureFlipRects, clearDropMarker, commitReorder],
  );

  // Global document pointer listeners so pointer capture & fast drags outside popover stay 100% responsive
  useEffect(() => {
    const stepAutoScroll = (now: number) => {
      const session = dragSessionRef.current;
      if (!session || !session.active) return;
      const scrollEl = scrollRef.current;
      if (scrollEl) {
        const dt = session.lastAutoScrollAt
          ? clamp((now - session.lastAutoScrollAt) / 1000, 0.001, 0.032)
          : 1 / 60;
        session.lastAutoScrollAt = now;

        const scRect = scrollEl.getBoundingClientRect();
        const edgeZone = Math.min(44, scRect.height / 3);
        const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
        let speed = 0;

        if (session.lastClientY < scRect.top + edgeZone && scrollEl.scrollTop > 0) {
          const depth = (scRect.top + edgeZone - session.lastClientY) / edgeZone;
          speed = -clamp(depth * 320, 60, 520);
        } else if (session.lastClientY > scRect.bottom - edgeZone && scrollEl.scrollTop < maxScroll) {
          const depth = (session.lastClientY - (scRect.bottom - edgeZone)) / edgeZone;
          speed = clamp(depth * 320, 60, 520);
        }

        if (speed !== 0) {
          scrollEl.scrollTop = clamp(scrollEl.scrollTop + speed * dt, 0, maxScroll);
          popScrollCtrlRef.current?.sync();
          updateDragVisualsAndDropSpot(session);
        }
      }
      session.autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
    };

    const onDocPointerMove = (e: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      session.lastClientY = e.clientY;

      if (!session.active) {
        if (Math.abs(e.clientY - session.startY) < 3) return;
        session.active = true;
        setDraggingId(session.id);
        document.documentElement.classList.add('is-dragging-card');
        session.lastAutoScrollAt = 0;
        session.autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
        return;
      }

      updateDragVisualsAndDropSpot(session);
    };

    const onDocPointerUp = (e: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      finishPointerDrag(true);
    };

    const onDocPointerCancel = (e: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      finishPointerDrag(false);
    };

    document.addEventListener('pointermove', onDocPointerMove);
    document.addEventListener('pointerup', onDocPointerUp);
    document.addEventListener('pointercancel', onDocPointerCancel);
    return () => {
      document.removeEventListener('pointermove', onDocPointerMove);
      document.removeEventListener('pointerup', onDocPointerUp);
      document.removeEventListener('pointercancel', onDocPointerCancel);
    };
  }, [finishPointerDrag, updateDragVisualsAndDropSpot]);

  const handleDragHandlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, todo: Todo, index: number) => {
      if (e.button !== 0 || todo.id.startsWith('__optimistic_')) return;
      if (dragSessionRef.current) return;
      if (isDeckStacked || editingIdRef.current !== null || visibleOpenRef.current.length <= 1) {
        return;
      }
      if (
        completingRef.current.has(todo.id) ||
        deletingRef.current.has(todo.id) ||
        undoingRef.current.has(todo.id)
      ) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      setKbGrabbedId(null);
      // Clear pre-warmed scroll transform layer before pointer drag so fixed drop indicator stays 1:1 aligned
      popScrollCtrlRef.current?.releaseLayer();

      const handleEl = e.currentTarget;
      try {
        handleEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore capture errors
      }

      const onLostCapture = () => {
        handleEl.removeEventListener('lostpointercapture', onLostCapture);
        if (dragSessionRef.current?.pointerId === e.pointerId) {
          finishPointerDrag(true);
        }
      };
      handleEl.addEventListener('lostpointercapture', onLostCapture);

      dragSessionRef.current = {
        pointerId: e.pointerId,
        handleEl,
        id: todo.id,
        title: todo.title,
        fromIndex: index,
        dropIndex: index,
        startY: e.clientY,
        lastClientY: e.clientY,
        startScrollTop: scrollRef.current?.scrollTop ?? 0,
        active: false,
        autoScrollRaf: 0,
        lastAutoScrollAt: 0,
      };
    },
    [isDeckStacked, finishPointerDrag],
  );

  // Keyboard Grab-Move-Drop on drag handle (Space/Enter grab/drop, ArrowUp/ArrowDown move, Esc cancel)
  const handleDragHandleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, todo: Todo, index: number) => {
      const handleEl = e.currentTarget;

      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (kbGrabbedIdRef.current === todo.id) {
          setKbGrabbedId(null);
          kbGrabOriginOrderRef.current = null;
          kbGrabMovedRef.current = false;
          announceScreenReader(`已放下「${todo.title}」在第 ${index + 1} 位`, liveRegionRef.current);
        } else {
          kbGrabOriginOrderRef.current = [...snapRef.current.open];
          kbGrabMovedRef.current = false;
          setKbGrabbedId(todo.id);
          announceScreenReader(
            `已抓取「${todo.title}」，按上下方向键调整顺序，按空格放下，按 Esc 取消`,
            liveRegionRef.current,
          );
        }
        return;
      }

      if (kbGrabbedIdRef.current !== todo.id) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const origin = kbGrabOriginOrderRef.current;
        const didMove = kbGrabMovedRef.current;
        setKbGrabbedId(null);
        kbGrabOriginOrderRef.current = null;
        kbGrabMovedRef.current = false;
        if (didMove && origin) {
          captureFlipRects(todo.id);
          setSnap((prev) => ({ ...prev, open: origin }));
          api
            .reorderTodos({ orderedIds: origin.map((t) => t.id) })
            .catch(() => refresh());
        }
        announceScreenReader(`已取消调整「${todo.title}」顺序`, liveRegionRef.current);
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const delta = e.key === 'ArrowUp' ? -1 : 1;
        const nextIdx = index + delta;
        if (nextIdx < 0 || nextIdx >= visibleOpenRef.current.length) return;
        kbGrabMovedRef.current = true;
        ignoringKbBlurRef.current = true;
        captureFlipRects(todo.id);
        commitReorder(index, nextIdx, true);
        requestAnimationFrame(() => {
          const slot = slotElsRef.current.get(todo.id);
          slot?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          handleEl.focus({ preventScroll: true });
          ignoringKbBlurRef.current = false;
        });
      }
    },
    [captureFlipRects, commitReorder, refresh],
  );

  const handleDragHandleBlur = useCallback((_e: React.FocusEvent<HTMLButtonElement>, id: string) => {
    if (ignoringKbBlurRef.current) return;
    if (kbGrabbedIdRef.current === id) {
      setKbGrabbedId(null);
      kbGrabOriginOrderRef.current = null;
      kbGrabMovedRef.current = false;
    }
  }, []);

  // =========================================================================
  // Todo CRUD, Pinning, Complete / Delete / Undo Choreographies
  // =========================================================================
  const scrollEditingCardIntoView = useCallback((id: string) => {
    const scroller = scrollRef.current;
    const slot = slotElsRef.current.get(id);
    if (!scroller || !slot) return;
    const editorInner = slot.querySelector<HTMLElement>('.inline-editor-inner');
    const targetCardH = 44 + (editorInner ? Math.ceil(editorInner.offsetHeight) : 0);
    const slotTop = slot.offsetTop;
    const slotBottom = slotTop + targetCardH + 10;
    const viewTop = scroller.scrollTop;
    const viewH = scroller.clientHeight;
    if (slotTop < viewTop + 10) {
      popScrollCtrlRef.current?.scrollToY(Math.max(0, slotTop - 10), false);
    } else if (slotBottom > viewTop + viewH) {
      popScrollCtrlRef.current?.scrollToY(Math.max(0, slotBottom - viewH), false);
    }
  }, []);

  useEffect(() => {
    if (!editingId) {
      autoFollowEditIdRef.current = null;
      return;
    }
    autoFollowEditIdRef.current = editingId;
    const inner = scrollInnerRef.current;
    const scroller = scrollRef.current;
    if (!inner || !scroller || typeof ResizeObserver === 'undefined') return;
    const cancelFollow = () => {
      autoFollowEditIdRef.current = null;
    };
    scroller.addEventListener('wheel', cancelFollow, { passive: true, once: true });
    scroller.addEventListener('pointerdown', cancelFollow, { passive: true, once: true });
    const ro = new ResizeObserver(() => {
      if (autoFollowEditIdRef.current === editingId) {
        popScrollCtrlRef.current?.sync();
        scrollEditingCardIntoView(editingId);
      }
    });
    ro.observe(inner);
    const stopTimer = window.setTimeout(() => {
      autoFollowEditIdRef.current = null;
    }, 560);
    return () => {
      window.clearTimeout(stopTimer);
      ro.disconnect();
      scroller.removeEventListener('wheel', cancelFollow);
      scroller.removeEventListener('pointerdown', cancelFollow);
    };
  }, [editingId, scrollEditingCardIntoView]);

  const persistEdit = useCallback(
    (id: string, title: string, project: string, note: string) => {
      const cleanTitle = title.trim();
      if (!cleanTitle) return Promise.resolve();
      return api
        .updateTodo({
          id,
          title: cleanTitle,
          project: project.trim(),
          note: note.trim(),
        })
        .catch(() => {});
    },
    [],
  );

  const saveEdit = useCallback(async () => {
    if (!editingId) return;
    const id = editingId;
    setEditingId(null);
    await persistEdit(id, editTitle, editProject, editNote);
  }, [editingId, editTitle, editNote, editProject, persistEdit]);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
  }, []);

  const startEdit = useCallback(
    async (todo: Todo) => {
      if (todo.id.startsWith('__optimistic_')) return;
      if (completingRef.current.has(todo.id) || deletingRef.current.has(todo.id)) return;
      if (editingId === todo.id) {
        await saveEdit();
        return;
      }
      if (editingId) {
        void persistEdit(editingId, editTitle, editProject, editNote);
      }
      if (!panelExpandedRef.current) {
        expandPanel(false, true);
      }
      setEditingId(todo.id);
      setEditTitle(todo.title);
      setEditNote(todo.note || '');
      setEditProject(todo.project || '');
      requestAnimationFrame(() => {
        editTitleRef.current?.focus({ preventScroll: true });
        scrollEditingCardIntoView(todo.id);
      });
    },
    [
      editingId,
      editTitle,
      editNote,
      editProject,
      persistEdit,
      saveEdit,
      expandPanel,
      scrollEditingCardIntoView,
    ],
  );

  // Pin / Unpin with immediate featured-slot release, optimistic FLIP glide & scroll-to-top
  const handleTogglePin = useCallback(
    (todo: Todo) => {
      if (
        todo.id.startsWith('__optimistic_') ||
        completingRef.current.has(todo.id) ||
        deletingRef.current.has(todo.id) ||
        undoingRef.current.has(todo.id)
      ) {
        return;
      }
      const nextPinned = !todo.pinned;
      captureFlipRects(todo.id);
      setFeaturedTodoId(null);
      setSnap((prev) => {
        const updated = { ...todo, pinned: nextPinned };
        const rest = prev.open.filter((t) => t.id !== todo.id);
        let nextOpen: Todo[];
        if (nextPinned) {
          nextOpen = [updated, ...rest];
        } else {
          const firstUnpinnedIdx = rest.findIndex((t) => !t.pinned);
          if (firstUnpinnedIdx === -1) {
            nextOpen = [...rest, updated];
          } else {
            nextOpen = [
              ...rest.slice(0, firstUnpinnedIdx),
              updated,
              ...rest.slice(firstUnpinnedIdx),
            ];
          }
        }
        return { ...prev, open: nextOpen };
      });
      if (nextPinned) {
        popScrollCtrlRef.current?.resetToTop(false);
      }
      api
        .updateTodo({ id: todo.id, pinned: nextPinned })
        .catch(() => {
          refresh();
        });
    },
    [captureFlipRects, refresh],
  );

  // Trigger non-blocking 3-act completion animation; commit to backend when dissolve wave finishes
  const handleCompleteTodo = useCallback(
    (todo: Todo) => {
      if (
        todo.id.startsWith('__optimistic_') ||
        completingRef.current.has(todo.id) ||
        deletingRef.current.has(todo.id) ||
        undoingRef.current.has(todo.id)
      ) return;
      if (activeFocusKey === `open:${todo.id}`) setActiveFocusKey(null);
      if (editingId === todo.id) setEditingId(null);
      completingRef.current.add(todo.id);
      setCompletingIds(new Set(completingRef.current));
    },
    [activeFocusKey, editingId],
  );

  const handleCompleteAnimDone = useCallback(
    (todo: Todo) => {
      captureFlipRects(null);
      api
        .completeTodo(todo.id, '手动划掉')
        .then(() => {
          showUndoBar({ kind: 'complete', id: todo.id, title: todo.title });
          return refresh();
        })
        .catch(() => {})
        .finally(() => {
          completingRef.current.delete(todo.id);
          setCompletingIds(new Set(completingRef.current));
        });
    },
    [captureFlipRects, refresh, showUndoBar],
  );

  // Trigger non-blocking crimson delete animation; commit to backend when crimson wave finishes
  const handleDeleteTodo = useCallback(
    (todo: Todo) => {
      if (
        todo.id.startsWith('__optimistic_') ||
        completingRef.current.has(todo.id) ||
        deletingRef.current.has(todo.id) ||
        undoingRef.current.has(todo.id)
      ) return;
      if (activeFocusKey === `open:${todo.id}`) setActiveFocusKey(null);
      if (editingId === todo.id) setEditingId(null);
      deletingRef.current.add(todo.id);
      setDeletingIds(new Set(deletingRef.current));
    },
    [activeFocusKey, editingId],
  );

  const handleDeleteAnimDone = useCallback(
    (todo: Todo) => {
      captureFlipRects(null);
      allowShrinkOnNextLayoutRef.current = true;
      setSnap((prev) => ({
        ...prev,
        open: prev.open.filter((t) => t.id !== todo.id),
      }));
      api
        .deleteTodo(todo.id)
        .then(() => {
          allowShrinkOnNextLayoutRef.current = true;
          showUndoBar({
            kind: 'delete',
            title: todo.title,
            project: todo.project,
            note: todo.note,
            pinned: todo.pinned,
          });
          return refresh();
        })
        .catch(() => {
          refresh();
        })
        .finally(() => {
          deletingRef.current.delete(todo.id);
          setDeletingIds(new Set(deletingRef.current));
        });
    },
    [captureFlipRects, refresh, showUndoBar],
  );

  const handleReopenWithUndoFx = useCallback(
    (id: string, fromHistory = false) => {
      if (fromHistory) {
        setHistoryOpen(false);
        setConfirmClearHistory(false);
      }
      setUndoingIds((prev) => new Map(prev).set(id, 'complete'));
      api
        .reopenTodo(id)
        .then(async () => {
          const nextSnap = await api.getSnapshot().catch(() => null);
          if (nextSnap) {
            setSnap(nextSnap);
            const pos = nextSnap.open.findIndex((t) => t.id === id);
            if (pos > 0 && !panelExpandedRef.current) {
              expandPanel(false, true);
            }
          }
        })
        .catch(() => {
          setUndoingIds((prev) => {
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
        });
    },
    [expandPanel],
  );

  const handleUndoAnimDone = useCallback((id: string) => {
    setUndoingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const executeUndo = useCallback(() => {
    if (!undoBar) return;
    const action = undoBar;
    setUndoBar(null);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    if (action.kind === 'complete') {
      handleReopenWithUndoFx(action.id, false);
    } else {
      restoringDeleteRef.current = true;
      api
        .addTodo({
          title: action.title,
          project: action.project,
          note: action.note,
          pinned: action.pinned,
        })
        .then((restored) => {
          allowGrowOnNextLayoutRef.current = true;
          setUndoingIds((prev) => new Map(prev).set(restored.id, 'delete'));
        })
        .catch(() => {})
        .finally(() => {
          restoringDeleteRef.current = false;
          refresh();
        });
    }
  }, [undoBar, handleReopenWithUndoFx, refresh]);

  // Linear-style keyboard navigation + Esc cascade + Ctrl+Z undo + Escape drag cancel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragSessionRef.current) {
        e.preventDefault();
        finishPointerDrag(false);
        return;
      }

      const target = e.target as HTMLElement | null;
      const inField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (editingId) {
          cancelEdit();
        } else if (historyOpen) {
          setHistoryOpen(false);
          setConfirmClearHistory(false);
        } else if (projectSuggestions.length > 0 && target === quickInputRef.current) {
          setQuickText((prev) => prev.replace(/(?:^|\s)#[^\s#]*$/, ''));
        } else if (selectedIdx >= 0) {
          setSelectedIdx(-1);
        } else if (filter !== '__all__') {
          setFilter('__all__');
        } else if (keyboardPinnedRef.current && !shellHoveredRef.current && panelExpandedRef.current) {
          collapsePanel(false);
        } else {
          api.hidePopover();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inField) {
        if (undoBar) {
          e.preventDefault();
          executeUndo();
          return;
        }
        const latest = snapRef.current.todayDone[0];
        if (latest) {
          e.preventDefault();
          handleReopenWithUndoFx(latest.id, false);
        }
        return;
      }

      if (editingId || historyOpen || kbGrabbedIdRef.current) return;

      // Alt+ArrowUp / Alt+ArrowDown quick reorder on selected row
      if (
        e.altKey &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
        !inField &&
        selectedIdx >= 0 &&
        visibleOpen.length > 1
      ) {
        e.preventDefault();
        const delta = e.key === 'ArrowUp' ? -1 : 1;
        const nextIdx = selectedIdx + delta;
        if (nextIdx >= 0 && nextIdx < visibleOpen.length) {
          captureFlipRects(visibleOpen[selectedIdx].id);
          commitReorder(selectedIdx, nextIdx, true);
          setSelectedIdx(nextIdx);
        }
        return;
      }

      // ArrowDown from empty quick-add smoothly enters list navigation & expands stack
      if (e.key === 'ArrowDown' && visibleOpen.length > 0) {
        if (!inField || (target === quickInputRef.current && quickText.length === 0)) {
          e.preventDefault();
          if (target === quickInputRef.current) quickInputRef.current?.blur();
          expandPanel(true, true);
          setSelectedIdx((i) => (i < visibleOpen.length - 1 ? i + 1 : 0));
        }
        return;
      }

      if (e.key === 'ArrowUp' && !inField && visibleOpen.length > 0) {
        e.preventDefault();
        if (selectedIdx <= 0) {
          setSelectedIdx(-1);
          quickInputRef.current?.focus();
        } else {
          setSelectedIdx((i) => i - 1);
        }
        return;
      }

      if (inField) return;

      if (e.key === '/' || e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setSelectedIdx(-1);
        quickInputRef.current?.focus();
        return;
      }

      if (e.key.toLowerCase() === 'j' && visibleOpen.length > 0) {
        e.preventDefault();
        expandPanel(true, true);
        setSelectedIdx((i) => (i < visibleOpen.length - 1 ? i + 1 : 0));
        return;
      }

      if (e.key.toLowerCase() === 'k' && visibleOpen.length > 0) {
        e.preventDefault();
        expandPanel(true, true);
        setSelectedIdx((i) => (i > 0 ? i - 1 : visibleOpen.length - 1));
        return;
      }

      const selectedTodo = selectedIdx >= 0 ? visibleOpen[selectedIdx] : null;
      if (!selectedTodo) return;

      if (e.key === ' ' || e.key.toLowerCase() === 'x') {
        e.preventDefault();
        handleCompleteTodo(selectedTodo);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        startEdit(selectedTodo);
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        handleTogglePin(selectedTodo);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        handleDeleteTodo(selectedTodo);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    editingId,
    historyOpen,
    filter,
    cancelEdit,
    selectedIdx,
    visibleOpen,
    quickText,
    projectSuggestions.length,
    undoBar,
    executeUndo,
    handleReopenWithUndoFx,
    handleCompleteTodo,
    handleDeleteTodo,
    handleTogglePin,
    startEdit,
    expandPanel,
    collapsePanel,
    finishPointerDrag,
    captureFlipRects,
    commitReorder,
  ]);

  const submitQuickAdd = useCallback(async () => {
    const raw = quickText.trim();
    if (!raw) return;
    let project: string | null =
      filter !== '__all__' && filter !== '__none__' ? filter : null;
    const match = raw.match(/(?:^|\s)#([^\s#]+)/);
    let title = raw;
    if (match) {
      project = match[1];
      title = raw.replace(match[0], '').trim();
    }
    if (!title) return;

    const composerRect = quickAddFormRef.current?.getBoundingClientRect();
    const tempId = `__optimistic_${Date.now()}_${++optimisticSeqRef.current}`;
    const nowIso = new Date().toISOString();
    const optimisticTodo: Todo = {
      id: tempId,
      title,
      project,
      note: null,
      pinned: false,
      status: 'open',
      createdBy: 'manual',
      createdSource: 'desktop',
      completedBy: null,
      completedReason: null,
      completedSource: null,
      unreadEvent: 'none',
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };

    const nextFilter =
      match && project && filter !== '__all__' && filter !== project
        ? project
        : filter;
    const isBrandNewProject =
      !!project && !snapRef.current.open.some((t) => t.project === project);

    const nextOpenAll = insertTodoInSortOrder(snapRef.current.open, optimisticTodo);
    const nextVisible = filterOpenTodos(nextOpenAll, nextFilter, null);
    const hadFilterBar = snapRef.current.open.some((t) => Boolean(t.project));
    const willHaveFilterBar = nextOpenAll.some((t) => Boolean(t.project));
    const filterGrowDelta = !hadFilterBar && willHaveFilterBar ? 34 : 0;
    const flightSeq = ++flightSeqRef.current;

    setQuickText('');
    setFeaturedTodoId(null);
    setQuickCommitting(true);
    if (quickCommitTimerRef.current) window.clearTimeout(quickCommitTimerRef.current);
    quickCommitTimerRef.current = window.setTimeout(() => {
      quickCommitTimerRef.current = null;
      setQuickCommitting(false);
    }, 300);

    if (isBrandNewProject && project) {
      setNewProjectTabKey(project);
      if (newProjectTimerRef.current) window.clearTimeout(newProjectTimerRef.current);
      newProjectTimerRef.current = window.setTimeout(() => {
        newProjectTimerRef.current = null;
        setNewProjectTabKey(null);
      }, 720);
    }

    // Always expand and pin when submitting from Quick-Add so rapid multi-task entry never auto-collapses
    expandPanel(true, true);
    if (nextFilter !== filter) {
      setFilter(nextFilter);
    }

    captureFlipRects(null);
    pendingCreateAnimRef.current = {
      seq: flightSeq,
      key: tempId,
      composerTop: composerRect?.top ?? 44,
      filterGrowDelta,
    };
    setQuickFlight({
      seq: flightSeq,
      key: tempId,
      title,
      project: nextFilter === '__all__' ? project : null,
      showGrip: nextVisible.length > 1,
      filterGrowDelta,
    });
    allowGrowOnNextLayoutRef.current = true;
    pendingQuickCreatesRef.current += 1;

    setSnap((prev) => ({
      ...prev,
      open: insertTodoInSortOrder(prev.open, optimisticTodo),
    }));
    quickInputRef.current?.focus();

    try {
      const created = await api.addTodo({ title, project });
      stableKeyMapRef.current.set(created.id, tempId);
      tempToRealIdRef.current.set(tempId, created.id);
      setSnap((prev) => ({
        ...prev,
        open: prev.open.map((t) => (t.id === tempId ? created : t)),
      }));
    } catch {
      setSnap((prev) => ({
        ...prev,
        open: prev.open.filter((t) => t.id !== tempId),
      }));
    } finally {
      pendingQuickCreatesRef.current = Math.max(0, pendingQuickCreatesRef.current - 1);
      if (pendingQuickCreatesRef.current === 0) {
        refresh();
      }
    }
  }, [quickText, filter, captureFlipRects, expandPanel, refresh]);

  const handleQuickAddForm = (e: React.FormEvent) => {
    e.preventDefault();
    submitQuickAdd();
  };

  const handleFilterSelect = (nextKey: string) => {
    const next = filter === nextKey && nextKey !== '__all__' ? '__all__' : nextKey;
    if (editingId) {
      void saveEdit();
    }
    setFilter(next);
    setSelectedIdx(-1);
    popScrollCtrlRef.current?.resetToTop(true);
    if (activeFocusKey && activeFocusKey.startsWith('open:')) {
      const fid = activeFocusKey.slice(5);
      const target = snap.open.find((t) => t.id === fid);
      if (target) {
        const hidden =
          (next === '__none__' && !!target.project) ||
          (next !== '__all__' && next !== '__none__' && target.project !== next);
        if (hidden) {
          setActiveFocusKey(null);
          api.syncActiveFocusKey(null).catch(() => {});
        }
      }
    }
  };

  const handleToggleMute = async () => {
    if (!settings) return;
    const next = { ...settings, muted: !settings.muted };
    setSettings(next);
    await api.updateSettings(next).catch(() => {});
  };

  const toggleHistorySheet = () => {
    setConfirmClearHistory(false);
    if (!historyOpen) {
      if (editingId) {
        void saveEdit();
      }
      if (!panelExpandedRef.current) {
        expandPanel(false, true);
      }
      setHistoryOpen(true);
      historyScrollCtrlRef.current?.resetToTop(true);
      window.setTimeout(() => {
        historyScrollCtrlRef.current?.sync();
        historySearchRef.current?.focus();
      }, 240);
    } else {
      setHistoryOpen(false);
    }
  };

  // Close button (×) acts as a first-expand dead-zone when approaching from outside in compact mode,
  // including the outer top/right header rim leading directly onto ×. Once expanded, hovering × never collapses.
  const isInCloseDeadZone = useCallback((e: React.PointerEvent<HTMLElement>): boolean => {
    const closeBtn = closeBtnRef.current;
    if (!closeBtn) return false;
    if (e.target instanceof Node && closeBtn.contains(e.target)) {
      return true;
    }
    const rect = closeBtn.getBoundingClientRect();
    return e.clientX >= rect.left - 3 && e.clientY <= rect.bottom + 5;
  }, []);

  // Poised hover-intent flow: instant tactile stack lift (0ms) -> pointer-origin wave bloom (50ms)
  const beginHoverIntent = useCallback(() => {
    if (leaveTimerRef.current) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    if (panelExpandedRef.current || closeDeadZoneActiveRef.current) return;

    if (hasExpandableContent) {
      setDeckPeeking(true);
    }
    if (intentTimerRef.current) return;
    intentTimerRef.current = window.setTimeout(() => {
      intentTimerRef.current = null;
      if (shellHoveredRef.current && !closeDeadZoneActiveRef.current) {
        expandPanel(false, hasExpandableContent);
      } else {
        setDeckPeeking(false);
      }
    }, HOVER_INTENT_MS);
  }, [expandPanel, hasExpandableContent]);

  const handleShellPointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    if (leaveTimerRef.current) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    shellHoveredRef.current = true;
    lastPointerClientYRef.current = e.clientY;
    if (panelExpandedRef.current) {
      closeDeadZoneActiveRef.current = false;
      return;
    }
    if (isInCloseDeadZone(e)) {
      closeDeadZoneActiveRef.current = true;
      cancelPendingHoverIntent();
      return;
    }
    closeDeadZoneActiveRef.current = false;
    const justOpened = performance.now() - openedAtRef.current < 120;
    const stationary = e.movementX === 0 && e.movementY === 0;
    if (justOpened && stationary) {
      return;
    }
    beginHoverIntent();
  };

  const handleShellPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (leaveTimerRef.current) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    shellHoveredRef.current = true;
    lastPointerClientYRef.current = e.clientY;
    if (panelExpandedRef.current) {
      closeDeadZoneActiveRef.current = false;
      return;
    }
    if (isInCloseDeadZone(e)) {
      closeDeadZoneActiveRef.current = true;
      cancelPendingHoverIntent();
      return;
    }
    closeDeadZoneActiveRef.current = false;
    if (
      performance.now() - openedAtRef.current >= 70 ||
      Math.abs(e.movementX) > 0 ||
      Math.abs(e.movementY) > 0
    ) {
      beginHoverIntent();
    }
  };

  const handleShellPointerLeave = () => {
    shellHoveredRef.current = false;
    closeDeadZoneActiveRef.current = false;
    cancelPendingHoverIntent();
    if (proxHoveringRef.current) {
      proxHoveringRef.current = false;
      proxLastPosRef.current = null;
      if (proxActiveRef.current) {
        startProxLoop();
      }
    }
    if (keyboardPinnedRef.current || hasInteractionLock()) return;
    scheduleHoverCollapse();
  };

  // Gentle 120fps vertical proximity wave while gliding across the expanded card list
  const handleDeckSectionPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      proxHoveringRef.current = true;
      lastPointerClientYRef.current = e.clientY;
      if (!proxActiveRef.current) return;

      const prevPos = proxLastPosRef.current;
      const dx = prevPos ? e.clientX - prevPos.x : 0;
      const dy = prevPos ? e.clientY - prevPos.y : 0;
      proxLastPosRef.current = { x: e.clientX, y: e.clientY };

      // Stabilize focus when moving horizontally onto a card's checkbox/actions/drag-handle
      const ctrlEl = (e.target as HTMLElement | null)?.closest?.(
        '.cb-slot, .todo-hover-actions, .drag-handle',
      );
      if (ctrlEl && Math.abs(dx) > Math.abs(dy) * 1.25 && Math.abs(dy) < 4) {
        const slotEl = ctrlEl.closest<HTMLElement>('.todo-card-slot');
        if (slotEl?.dataset.rank !== undefined) {
          const rank = Number(slotEl.dataset.rank);
          if (Number.isFinite(rank)) {
            proxTargetFRef.current = rank;
            startProxLoop();
            return;
          }
        }
      }

      const deckEl = deckRef.current;
      const count = proxVisibleIdsRef.current.length;
      if (!deckEl || count <= 1) return;
      const yInDeck = e.clientY - deckEl.getBoundingClientRect().top;
      const nextF = clamp(
        (yInDeck - TODO_CARD_HEIGHT / 2) / TODO_CARD_STRIDE,
        0,
        count - 1,
      );
      if (proxStrengthRef.current < 0.02) {
        proxCurrentFRef.current = nextF;
      }
      proxTargetFRef.current = nextF;
      startProxLoop();
    },
    [startProxLoop],
  );

  const handleDeckSectionPointerLeave = useCallback(() => {
    proxHoveringRef.current = false;
    proxLastPosRef.current = null;
    if (proxActiveRef.current) {
      startProxLoop();
    }
  }, [startProxLoop]);

  const activeScopeProject = filter !== '__all__' && filter !== '__none__' ? filter : null;
  const hasQuickInput = quickText.trim().length > 0;
  const showTodayDone =
    snap.todayDone.length > 0 && (panelExpanded || visibleOpen.length === 0);
  const utilityToolsVisible = panelExpanded;
  const enableScrollHints =
    scrollOverflowing && !deckTransitioning && !historyOpen && draggingId === null;

  return (
    <div
      className="popover-host"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          api.hidePopover();
        }
      }}
    >
      <div
        ref={shellRef}
        className={`popover-shell ${panelExpanded ? 'is-expanded' : 'is-compact'} ${
          deckPeeking ? 'is-peeking' : ''
        } ${deckTransitioning ? 'is-transitioning' : ''} ${
          draggingId ? 'is-reordering' : ''
        }`}
        role="dialog"
        aria-label="EasyTodo 托盘面板"
        onPointerEnter={handleShellPointerEnter}
        onPointerMove={handleShellPointerMove}
        onPointerLeave={handleShellPointerLeave}
      >
        <div className="sr-only" ref={liveRegionRef} aria-live="polite" />

        <header className="pop-header">
          <div className="pop-brand">
            <span className="pop-icon-slot">
              <BrandMark size={18} />
            </span>
            <span className="pop-title">EasyTodo</span>
            {snap.open.length > 0 &&
              (isStackable ? (
                <button
                  className="pop-count pop-count-btn"
                  type="button"
                  aria-expanded={panelExpanded}
                  title={panelExpanded ? '展开中 · 移出自动收起' : '移入窗口自动展开全部待办'}
                  onClick={() => {
                    if (panelExpanded) {
                      collapsePanel(false);
                    } else {
                      expandPanel(true, true);
                    }
                  }}
                >
                  {snap.open.length}
                </button>
              ) : (
                <span className="pop-count">{snap.open.length}</span>
              ))}
          </div>
          <div className="pop-tools">
            <button
              className={`icon-btn pop-tool-reveal ${utilityToolsVisible ? 'is-revealed' : ''} ${
                settings?.muted ? 'is-active' : ''
              }`}
              style={{ ['--tool-order' as string]: 0 }}
              type="button"
              tabIndex={utilityToolsVisible ? 0 : -1}
              aria-hidden={!utilityToolsVisible}
              onClick={handleToggleMute}
              aria-pressed={settings?.muted ?? false}
              title={settings?.muted ? '通知已静音（点击恢复）' : '静音后台通知'}
              aria-label={settings?.muted ? '恢复后台通知' : '静音后台通知'}
            >
              {settings?.muted ? <IconBellOff size={14} /> : <IconBell size={14} />}
            </button>
            <button
              className={`icon-btn pop-tool-reveal ${utilityToolsVisible ? 'is-revealed' : ''}`}
              style={{ ['--tool-order' as string]: 1 }}
              type="button"
              tabIndex={utilityToolsVisible ? 0 : -1}
              aria-hidden={!utilityToolsVisible}
              onClick={() => api.openWizard()}
              title="设置与 AI 工具接入"
              aria-label="设置与 AI 工具接入"
            >
              <IconSettings size={14} />
            </button>
            <button
              ref={closeBtnRef}
              className="icon-btn pop-close-btn"
              type="button"
              onPointerEnter={() => {
                if (!panelExpandedRef.current) {
                  closeDeadZoneActiveRef.current = true;
                  cancelPendingHoverIntent();
                }
              }}
              onClick={() => api.hidePopover()}
              title="收起 (Esc)"
              aria-label="收起面板"
            >
              <IconClose size={13} />
            </button>
          </div>
        </header>

        <div className="quick-add-wrap">
          <form
            ref={quickAddFormRef}
            className={`quick-add ${quickCommitting ? 'is-committing' : ''} ${
              quickCommitting && quickText.length === 0 ? 'is-morph-reset' : ''
            }`}
            onSubmit={handleQuickAddForm}
          >
            <label htmlFor="quick-add-field" className="sr-only">
              新建待办
            </label>
            <span className="pop-icon-slot quick-add-icon">
              <IconPlus size={14} />
            </span>
            <input
              id="quick-add-field"
              ref={quickInputRef}
              className="quick-add-input"
              type="text"
              value={quickText}
              onPointerDown={() => {
                if (panelExpandedRef.current) {
                  keyboardPinnedRef.current = true;
                }
              }}
              onChange={(e) => setQuickText(e.target.value)}
              onKeyDown={(e) => {
                if (projectSuggestions.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSuggestIdx((i) => (i + 1) % projectSuggestions.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSuggestIdx(
                      (i) => (i - 1 + projectSuggestions.length) % projectSuggestions.length,
                    );
                    return;
                  }
                  if (e.key === 'Tab' || (e.key === 'Enter' && !isImeComposing(e))) {
                    e.preventDefault();
                    const chosen = projectSuggestions[suggestIdx] ?? projectSuggestions[0];
                    if (chosen) applyProjectSuggestion(chosen.name);
                    return;
                  }
                }
                if (e.key === 'Enter') {
                  if (isImeComposing(e)) return;
                  e.preventDefault();
                  submitQuickAdd();
                }
              }}
              placeholder="新建待办… 输入 # 自动匹配项目"
              autoComplete="off"
            />
            {activeScopeProject && <span className="quick-add-scope">#{activeScopeProject}</span>}
            <button
              className={`quick-add-submit ${hasQuickInput ? 'is-ready' : ''}`}
              type="submit"
              disabled={!hasQuickInput}
              title="回车添加 (Enter)"
              aria-label="添加待办"
            >
              <IconReturn size={11} />
            </button>
          </form>

          {projectSuggestions.length > 0 && (
            <div ref={quickSuggestRef} className="quick-suggest" role="listbox" aria-label="匹配已有项目">
              <div className="quick-suggest-head">选择已有项目（Tab / Enter）</div>
              {projectSuggestions.map((p, i) => (
                <button
                  key={p.name}
                  type="button"
                  role="option"
                  aria-selected={i === suggestIdx}
                  className={`quick-suggest-item ${i === suggestIdx ? 'active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyProjectSuggestion(p.name);
                  }}
                >
                  <span>
                    <span className="hash">#</span>
                    {p.name}
                  </span>
                  {p.openCount > 0 && <span className="cnt">{p.openCount}</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        {filterTabs.length > 0 && (
          <div className="filter-bar-row">
            <div className="filter-bar" role="tablist" aria-label="项目筛选">
              {filterTabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === t.key}
                  className={`filter-tab ${filter === t.key ? 'active' : ''} ${
                    newProjectTabKey === t.key ? 'is-new-project' : ''
                  }`}
                  onClick={() => handleFilterSelect(t.key)}
                >
                  <span>{t.label}</span>
                  <span className="cnt">{t.cnt}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div
          className={`popover-body-stage ${panelExpanded ? 'is-expanded' : 'is-compact'} ${
            quickFlight ? 'is-quick-creating' : ''
          }`}
          style={stageHeightPx !== null ? { blockSize: `${stageHeightPx}px` } : undefined}
          onTransitionEnd={(e) => {
            const target = e.target as HTMLElement;
            if (
              e.propertyName === 'block-size' &&
              (target === e.currentTarget || target.classList.contains('inline-editor'))
            ) {
              popScrollCtrlRef.current?.sync();
              reportHitRect();
              if (editingIdRef.current && autoFollowEditIdRef.current === editingIdRef.current) {
                scrollEditingCardIntoView(editingIdRef.current);
              }
              if (historyOpenRef.current) {
                historyScrollCtrlRef.current?.sync();
              }
            }
          }}
        >
          <div
            id="popTodoScroll"
            className={`pop-scroll has-linear-scrollbar ${
              enableScrollHints ? 'scroll-hints' : ''
            } ${scrollOverflowing ? 'is-scrollable' : 'is-non-scrollable'} ${
              isDeckStacked ? 'is-deck-compact' : ''
            }`}
            ref={scrollRef}
            aria-hidden={historyOpen}
            onFocus={(e) => {
              const targetEl = e.target as HTMLElement;
              if (targetEl.classList.contains('drag-handle')) {
                setKbHintVisible(targetEl.matches?.(':focus-visible') ?? false);
              }
              // Ensure full item + focus ring scroll into view on keyboard Tab navigation
              const slot = targetEl.closest<HTMLElement>('.todo-card-slot');
              if (
                slot &&
                targetEl.matches?.(':focus-visible') &&
                slot.getAnimations().length === 0
              ) {
                slot.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }
            }}
            onBlur={(e) => {
              if ((e.target as HTMLElement).classList.contains('drag-handle')) {
                setKbHintVisible(false);
              }
            }}
          >
            <div className="pop-scroll-inner" ref={scrollInnerRef}>
              {visibleOpen.length === 0 ? (
                filter !== '__all__' ? (
                  <div className="empty-hero">
                    <div className="empty-hero-title">当前分类下暂无未完成待办</div>
                    <button
                      className="btn btn-sm"
                      type="button"
                      style={{ marginTop: 4 }}
                      onClick={() => setFilter('__all__')}
                    >
                      查看全部待办
                    </button>
                  </div>
                ) : snap.todayDone.length > 0 ? (
                  <div className="empty-hero">
                    <span className="empty-hero-icon">
                      <IconCheck size={14} />
                    </span>
                    <div className="empty-hero-title">待办已全部清空</div>
                    <div className="empty-hero-sub">
                      今日已完成 {snap.todayDone.length} 项 · 快捷键{' '}
                      {settings?.hotkey || 'Alt+Shift+T'} 随时呼出
                    </div>
                  </div>
                ) : (
                  <div className="empty-hero">
                    <div className="empty-hero-title">随时记录下一件事</div>
                    <div className="empty-hero-sub">
                      上方输入后按回车即建，支持 #项目名 归类
                      <br />
                      也可以直接在 AI 对话中口头记待办或甩聊天截图
                    </div>
                  </div>
                )
              ) : (
                <div
                  className="todo-deck-section"
                  onPointerEnter={handleDeckSectionPointerMove}
                  onPointerMove={handleDeckSectionPointerMove}
                  onPointerLeave={handleDeckSectionPointerLeave}
                >
                  <div
                    ref={deckRef}
                    className={`todo-deck ${isDeckStacked ? 'is-stacked' : 'is-expanded'} ${
                      deckPeeking ? 'is-peeking' : ''
                    } ${deckTransitioning ? 'is-staggering' : ''} ${
                      draggingId ? 'is-reordering' : ''
                    }`}
                    style={{ ['--deck-stacked-h' as string]: `${stackedDeckH}px` }}
                  >
                    {visibleOpen.map((t, idx) => (
                      <TodoCardItem
                        key={stableKeyMapRef.current.get(t.id) ?? t.id}
                        todo={t}
                        index={idx}
                        totalCount={visibleOpen.length}
                        isDeckStacked={isDeckStacked}
                        isDeckPeeking={deckPeeking}
                        waveSlotDelayMs={waveDelays?.[idx]?.slotDelayMs}
                        waveRowDelayMs={waveDelays?.[idx]?.rowDelayMs}
                        isEditing={editingId === t.id}
                        isFocused={activeFocusKey === `open:${t.id}`}
                        isSelected={selectedIdx === idx}
                        isUnread={t.unreadEvent !== 'none'}
                        isCompleting={completingIds.has(t.id)}
                        undoKind={undoingIds.get(t.id)}
                        isDeleting={deletingIds.has(t.id)}
                        isDragging={draggingId === t.id}
                        isKeyboardGrabbed={kbGrabbedId === t.id}
                        canReorder={canReorder}
                        showProjectChip={filter === '__all__'}
                        useSiblingFallback={NEEDS_SIBLING_FALLBACK}
                        editTitle={editTitle}
                        editNote={editNote}
                        editProject={editProject}
                        knownProjects={knownProjects}
                        editTitleRef={editTitleRef}
                        registerSlotEl={registerSlotEl}
                        onEditTitleChange={setEditTitle}
                        onEditNoteChange={setEditNote}
                        onEditProjectChange={setEditProject}
                        onSaveEdit={saveEdit}
                        onCancelEdit={cancelEdit}
                        onStartEdit={startEdit}
                        onComplete={handleCompleteTodo}
                        onCompleteAnimDone={handleCompleteAnimDone}
                        onUndoAnimDone={handleUndoAnimDone}
                        onDelete={handleDeleteTodo}
                        onDeleteAnimDone={handleDeleteAnimDone}
                        onTogglePin={handleTogglePin}
                        onExpandDeck={() => expandPanel(true, true)}
                        onDragHandlePointerDown={handleDragHandlePointerDown}
                        onDragHandleKeyDown={handleDragHandleKeyDown}
                        onDragHandleBlur={handleDragHandleBlur}
                      />
                    ))}
                  </div>
                </div>
              )}

              {snap.todayDone.length > 0 && (
                <div
                  className={`today-done-section ${showTodayDone ? '' : 'is-compact-hidden'}`}
                  aria-hidden={!showTodayDone}
                >
                  <div className="section-head">
                    <span>今日完成 · {snap.todayDone.length}</span>
                  </div>
                  {snap.todayDone.map((d) => {
                    const isFocused = activeFocusKey === `done:${d.id}`;
                    const isAi = d.completedBy === 'ai';
                    const cleanReason = (d.completedReason || '').trim();
                    const showReasonLine = isAi || !DEFAULT_MANUAL_REASONS.has(cleanReason);
                    return (
                      <div
                        key={d.id}
                        data-done-id={d.id}
                        tabIndex={-1}
                        className={`done-item ${isFocused ? 'is-focused' : ''}`}
                      >
                        <span className={`done-icon-slot ${isAi ? 'is-ai' : ''}`}>
                          {isAi ? <IconAiCheck size={14} /> : <IconCheck size={13} />}
                        </span>
                        <div className="done-body">
                          <div className="done-title">{d.title}</div>
                          {showReasonLine && (
                            <div className="done-reason" title={cleanReason}>
                              {isAi && <span className="ai-tag">AI</span>}
                              {isAi && cleanReason ? ' · ' : ''}
                              {cleanReason || 'AI 已自动完成'}
                            </div>
                          )}
                        </div>
                        <div className="done-right">
                          <span className="done-time">{formatLocalTime(d.completedAt)}</span>
                          <button
                            className="btn btn-ghost btn-sm done-undo"
                            type="button"
                            title="恢复为未完成 (Ctrl+Z)"
                            onClick={() => {
                              if (isFocused) setActiveFocusKey(null);
                              handleReopenWithUndoFx(d.id, false);
                            }}
                          >
                            <IconUndo size={12} />
                            撤销
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Floating Linear Overlay Scrollbar (unified elastic over-drag on thumb drag) */}
          <LinearScrollbar
            ref={popScrollbarRef}
            scrollRef={scrollRef}
            controllerRef={popScrollCtrlRef}
            visible={scrollOverflowing && !historyOpen && !deckTransitioning}
            controlsId="popTodoScroll"
            label="待办列表滚动条"
            onDragStateChange={(d) => {
              thumbDraggingRef.current = d;
              if (!d && !shellHoveredRef.current && !keyboardPinnedRef.current && !hasInteractionLock()) {
                scheduleHoverCollapse();
              }
            }}
          />

          {/* In-Place Overlay History Sheet (Slides up smoothly without moving footer button!) */}
          <div
            id="historySheet"
            className={`history-sheet ${historyOpen ? 'is-open' : ''}`}
            aria-hidden={!historyOpen}
          >
            <div className="history-tools">
              <div className="history-search">
                <IconSearch size={12} />
                <input
                  ref={historySearchRef}
                  type="text"
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder="搜索历史…"
                  aria-label="搜索历史已完成待办"
                  tabIndex={historyOpen ? 0 : -1}
                />
              </div>
              {snap.history.length > 0 && (
                <button
                  className={`btn btn-ghost btn-sm ${confirmClearHistory ? 'danger' : ''}`}
                  type="button"
                  tabIndex={historyOpen ? 0 : -1}
                  onClick={() => {
                    if (!confirmClearHistory) {
                      setConfirmClearHistory(true);
                      return;
                    }
                    setConfirmClearHistory(false);
                    api.clearHistory().catch(() => {});
                  }}
                >
                  {confirmClearHistory ? '确认清空' : '清空'}
                </button>
              )}
            </div>
            <div className="history-scroll-stage">
              <div
                id="historyScrollArea"
                className="history-scroll has-linear-scrollbar"
                ref={historyScrollRef}
              >
                <div className="history-scroll-inner" ref={historyScrollInnerRef}>
                  {filteredHistory.length === 0 ? (
                    <div className="empty-state" style={{ padding: '28px 18px' }}>
                      暂无历史记录
                    </div>
                  ) : (
                    filteredHistory.map((h) => {
                      const isAi = h.completedBy === 'ai';
                      const cleanReason = (h.completedReason || '').trim();
                      const showReason = isAi || !DEFAULT_MANUAL_REASONS.has(cleanReason);
                      return (
                        <div key={h.id} className="done-item">
                          <span className={`done-icon-slot ${isAi ? 'is-ai' : ''}`}>
                            {isAi ? <IconAiCheck size={13} /> : <IconCheck size={12} />}
                          </span>
                          <div className="done-body">
                            <div className="done-title">{h.title}</div>
                            {showReason && (
                              <div className="done-reason">
                                {isAi && <span className="ai-tag">AI</span>}
                                {isAi && cleanReason ? ' · ' : ''}
                                {cleanReason || 'AI 已自动完成'}
                              </div>
                            )}
                          </div>
                          <div className="done-right">
                            <span className="done-time">{formatLocalDate(h.completedAt)}</span>
                            <button
                              className="btn btn-ghost btn-sm done-undo"
                              type="button"
                              tabIndex={historyOpen ? 0 : -1}
                              onClick={() => handleReopenWithUndoFx(h.id, true)}
                            >
                              恢复
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
              <LinearScrollbar
                ref={historyScrollbarRef}
                scrollRef={historyScrollRef}
                controllerRef={historyScrollCtrlRef}
                visible={historyOpen && filteredHistory.length > 0}
                controlsId="historyScrollArea"
                label="历史记录滚动条"
                onDragStateChange={(d) => {
                  thumbDraggingRef.current = d;
                }}
              />
            </div>
          </div>
        </div>

        <footer className="pop-footer">
          <div className="history-bar">
            <button
              className={`history-trigger ${historyOpen ? 'is-active' : ''}`}
              type="button"
              aria-expanded={historyOpen}
              aria-controls="historySheet"
              onClick={toggleHistorySheet}
            >
              <span className="pop-icon-slot">
                <IconChevronRight size={12} className="chev-ico" />
              </span>
              <span>{historyOpen ? '返回待办列表' : '历史记录'}</span>
              {!historyOpen && snap.history.length > 0 && (
                <span className="history-count">{snap.history.length}</span>
              )}
            </button>
            <div className="pop-footer-right">
              {!panelExpanded && snap.todayDone.length > 0 && visibleOpen.length > 0 && (
                <span className="footer-compact-hint">今日完成 {snap.todayDone.length}</span>
              )}
              <span
                className="mcp-indicator"
                title="MCP 本地同步就绪 · 拖拽左侧圆点排序 · ↑/↓ 选行 · Space 完成 · Enter 编辑 · P 置顶 · / 新建 · Ctrl+Z 撤销"
              >
                <span className="status-dot brand" />
              </span>
            </div>
          </div>

          {undoBar && !historyOpen && (
            <div className="pop-undo-bar" data-kind={undoBar.kind} role="status" aria-live="polite">
              <span className="pop-undo-text">
                {undoBar.kind === 'delete' ? '已删除 ' : '已完成 '}
                <strong>{undoBar.title}</strong>
              </span>
              <button className="btn btn-sm" type="button" onClick={executeUndo}>
                <IconUndo size={11} />
                撤销
              </button>
            </div>
          )}
        </footer>

        {quickFlight && (
          <div
            key={quickFlight.seq}
            ref={flightGhostRef}
            className="quick-flight-ghost"
            aria-hidden="true"
          >
            <div className="qfg-row">
              <span className={`qfg-leading ${quickFlight.showGrip ? 'has-grip' : ''}`}>
                <span className="qfg-plus">
                  <IconPlus size={14} />
                </span>
                <span className="qfg-card-icons">
                  {quickFlight.showGrip && (
                    <span className="qfg-grip">
                      <IconGrip size={12} />
                    </span>
                  )}
                  <span className="qfg-cb" />
                </span>
              </span>
              <span className="qfg-title">{quickFlight.title}</span>
              {quickFlight.project && <span className="qfg-proj">{quickFlight.project}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

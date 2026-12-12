import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { api } from '../api';
import {
  BrandMark,
  IconAiCheck,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
} from '../components/Icons';
import type { IpcEvent, Todo } from '../types';

const DEFAULT_STRIP_WIDTH = 188;
const MIN_STRIP_WIDTH = 112;
const MAX_STRIP_WIDTH = 420;

interface FlashState {
  kind: 'complete' | 'create';
  title: string;
  todoId: string | null;
}

export function TaskbarStripView() {
  const [openTodos, setOpenTodos] = useState<Todo[]>([]);
  const [index, setIndex] = useState(0);
  const [isLight, setIsLight] = useState(false);
  const [isFloating, setIsFloating] = useState(false);
  const [flash, setFlash] = useState<FlashState | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [overflowPx, setOverflowPx] = useState(0);

  const hoverRef = useRef(false);
  const flashTimerRef = useRef<number | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const titleOuterRef = useRef<HTMLSpanElement>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startScreenX: number;
    startWidth: number;
    lastWidth: number;
    moved: boolean;
    rafId: number | null;
    pendingWidth: number | null;
  } | null>(null);
  const lastHandleTapAtRef = useRef(0);
  const suppressClickUntilRef = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const snap = await api.getSnapshot();
      setOpenTodos(snap.open);
    } catch {
      // ignore
    }
  }, []);

  const scheduleFlashClear = useCallback((ms: number) => {
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      if (!hoverRef.current) {
        setFlash(null);
      }
    }, ms);
  }, []);

  useEffect(() => {
    refresh();
    api.getTaskbarTheme().then(setIsLight).catch(() => {});

    // Register first. An intervening move takes priority over the startup snapshot.
    let ignoreInitialPosition = false;
    const floatingListener = listen<boolean>('taskbar-floating', (ev) => {
      ignoreInitialPosition = true;
      setIsFloating(ev.payload);
    });
    floatingListener
      .then(() => api.getTaskbarFloating())
      .then((floating) => {
        if (!ignoreInitialPosition) setIsFloating(floating);
      })
      .catch(() => {});

    const unlisteners = [
      floatingListener,
      listen('todos-changed', () => {
        refresh();
      }),
      listen<boolean>('taskbar-theme', (ev) => {
        setIsLight(ev.payload);
      }),
      listen<IpcEvent>('ai-taskbar-flash', (ev) => {
        const p = ev.payload;
        if (p.type === 'todo_completed') {
          setFlash({
            kind: 'complete',
            title: p.summary,
            todoId: p.todoIds[0] ?? null,
          });
          scheduleFlashClear(3400);
        } else if (p.type === 'todo_created') {
          setFlash({
            kind: 'create',
            title: p.summary,
            todoId: p.todoIds[0] ?? null,
          });
          scheduleFlashClear(3400);
        }
      }),
    ];

    return () => {
      ignoreInitialPosition = true;
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      unlisteners.forEach((p) => p.then((u) => u()));
    };
  }, [refresh, scheduleFlashClear]);

  const safeIndex =
    openTodos.length > 0 ? ((index % openTodos.length) + openTodos.length) % openTodos.length : 0;
  const current = openTodos[safeIndex] ?? null;
  const displayTitle = flash ? flash.title : current ? current.title : '今日待办已清空';

  const measureOverflow = useCallback(() => {
    const outer = titleOuterRef.current;
    if (!outer) {
      setOverflowPx(0);
      return;
    }
    const hidden = Math.max(0, Math.ceil(outer.scrollWidth - outer.clientWidth));
    setOverflowPx(hidden > 2 ? hidden : 0);
  }, []);

  useEffect(() => {
    const outer = titleOuterRef.current;
    if (!outer) return;
    measureOverflow();
    const ro = new ResizeObserver(() => {
      measureOverflow();
    });
    ro.observe(outer);
    return () => ro.disconnect();
  }, [measureOverflow, displayTitle, isHovered, openTodos.length, flash]);

  const handleActivate = () => {
    if (Date.now() < suppressClickUntilRef.current) return;
    if (flash) {
      if (flash.kind === 'complete' && flash.todoId) {
        api.activateTaskbarStrip(`done:${flash.todoId}`, flash.todoId, true).catch(() => {});
        return;
      }
      if (flash.kind === 'create' && flash.todoId) {
        api.activateTaskbarStrip(`open:${flash.todoId}`, flash.todoId, false).catch(() => {});
        return;
      }
    }
    if (current) {
      api.activateTaskbarStrip(`open:${current.id}`, current.id, false).catch(() => {});
    } else {
      api.activateTaskbarStrip(null, null, false).catch(() => {});
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (flash || openTodos.length <= 1 || isResizing) return;
    e.preventDefault();
    setIndex((i) => i + (e.deltaY > 0 ? 1 : -1));
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const now = Date.now();
    if (now - lastHandleTapAtRef.current < 380) {
      lastHandleTapAtRef.current = 0;
      suppressClickUntilRef.current = now + 260;
      api.commitTaskbarStripWidth(DEFAULT_STRIP_WIDTH).catch(() => {});
      return;
    }
    lastHandleTapAtRef.current = now;
    const startWidth = Math.round(window.innerWidth || DEFAULT_STRIP_WIDTH);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startScreenX: e.screenX,
      startWidth,
      lastWidth: startWidth,
      moved: false,
      rafId: null,
      pendingWidth: null,
    };
    setIsResizing(true);
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    if (Math.abs(st.startScreenX - e.screenX) < 2 && !st.moved) return;
    st.moved = true;
    lastHandleTapAtRef.current = 0;
    // Strip is anchored on its right edge next to TrayNotifyWnd: dragging left expands width.
    const nextWidth = Math.max(
      MIN_STRIP_WIDTH,
      Math.min(MAX_STRIP_WIDTH, Math.round(st.startWidth + (st.startScreenX - e.screenX))),
    );
    if (nextWidth === st.lastWidth) return;
    st.lastWidth = nextWidth;
    st.pendingWidth = nextWidth;
    if (st.rafId === null) {
      st.rafId = window.requestAnimationFrame(() => {
        const cur = dragStateRef.current;
        if (!cur) return;
        cur.rafId = null;
        if (cur.pendingWidth !== null) {
          const w = cur.pendingWidth;
          cur.pendingWidth = null;
          api.previewTaskbarStripWidth(w).catch(() => {});
        }
      });
    }
  };

  const finishResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    if (st.rafId !== null) {
      window.cancelAnimationFrame(st.rafId);
    }
    const finalWidth = st.lastWidth;
    const didMove = st.moved;
    dragStateRef.current = null;
    suppressClickUntilRef.current = Date.now() + 220;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    setIsResizing(false);
    if (didMove) {
      api.commitTaskbarStripWidth(finalWidth).catch(() => {});
    }
  };

  const titleStyle =
    overflowPx > 0
      ? ({ '--scroll-width': String(overflowPx) } as React.CSSProperties)
      : undefined;

  const isTruncated = overflowPx > 0;
  const fullTooltip =
    overflowPx > 0
      ? `${displayTitle}\n左边缘拖拽调宽（双击还原）· 左键聚焦或收起 · 右键菜单`
      : '左边缘拖拽调宽（双击还原）· 滚轮切换 · 左键聚焦或收起 · 右键菜单';

  return (
    <div className={`tb-root ${isLight ? 'is-light' : ''} ${isFloating ? 'is-floating' : ''}`}>
      <div
        ref={stripRef}
        className={`tb-strip ${
          flash?.kind === 'complete'
            ? 'state-ai-done'
            : !flash && !current
              ? 'state-empty'
              : ''
        } ${isResizing ? 'is-resizing' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={displayTitle}
        title={fullTooltip}
        onClick={handleActivate}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          api.showTaskbarContextMenu().catch(() => {});
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleActivate();
          }
        }}
        onWheel={handleWheel}
        onMouseEnter={() => {
          hoverRef.current = true;
          setIsHovered(true);
          if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        }}
        onMouseLeave={() => {
          hoverRef.current = false;
          setIsHovered(false);
          if (flash) scheduleFlashClear(1400);
        }}
      >
        <span className="tb-compact" title={displayTitle} aria-hidden="true">
          <BrandMark size={22} />
        </span>
        <div
          className="tb-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调节待办条宽度"
          title="拖拽调节宽度 · 双击还原默认"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            suppressClickUntilRef.current = Date.now() + 200;
            api.commitTaskbarStripWidth(DEFAULT_STRIP_WIDTH).catch(() => {});
          }}
        />
        {flash ? (
          flash.kind === 'complete' ? (
            <>
              <span className="tb-check-btn" aria-hidden="true">
                <IconAiCheck size={14} />
              </span>
              <span className="tb-text-wrap">
                <span className="tb-ai-badge">AI 已划掉</span>
                <span
                  ref={titleOuterRef}
                  className={`tb-title ${isTruncated ? 'is-truncated' : ''}`}
                  style={titleStyle}
                >
                  <span className="tb-title-inner">
                    {flash.title}
                  </span>
                </span>
              </span>
              {flash.todoId && (
                <button
                  className="tb-undo-btn"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const id = flash.todoId!;
                    setFlash(null);
                    api.reopenTodo(id).catch(() => {});
                  }}
                >
                  撤销
                </button>
              )}
            </>
          ) : (
            <>
              <span
                className="tb-check-btn"
                style={{ borderColor: '#10B276' }}
                aria-hidden="true"
              />
              <span className="tb-text-wrap">
                <span className="tb-ai-badge">AI 新建</span>
                <span
                  ref={titleOuterRef}
                  className={`tb-title ${isTruncated ? 'is-truncated' : ''}`}
                  style={titleStyle}
                >
                  <span className="tb-title-inner">
                    {flash.title}
                  </span>
                </span>
              </span>
            </>
          )
        ) : current ? (
          <>
            <button
              className="tb-check-btn"
              type="button"
              title="划掉此待办"
              aria-label={`划掉：${current.title}`}
              onClick={(e) => {
                e.stopPropagation();
                api.completeTodo(current.id, '从任务栏划掉').catch(() => {});
              }}
            />
            <span className="tb-text-wrap">
              <span
                ref={titleOuterRef}
                className={`tb-title ${isTruncated ? 'is-truncated' : ''}`}
                style={titleStyle}
              >
                <span className="tb-title-inner">
                  {current.title}
                </span>
              </span>
            </span>
            {openTodos.length > 1 && (
              <>
                <span className="tb-counter">
                  {safeIndex + 1}/{openTodos.length}
                </span>
                <span className="tb-step-controls">
                  <button
                    className="tb-mini-btn"
                    type="button"
                    title="上一条"
                    aria-label="上一条"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIndex((i) => i - 1);
                    }}
                  >
                    <IconChevronLeft size={11} />
                  </button>
                  <button
                    className="tb-mini-btn"
                    type="button"
                    title="下一条"
                    aria-label="下一条"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIndex((i) => i + 1);
                    }}
                  >
                    <IconChevronRight size={11} />
                  </button>
                </span>
              </>
            )}
          </>
        ) : (
          <>
            <span className="tb-check-btn" aria-hidden="true">
              <IconCheck size={13} />
            </span>
            <span className="tb-text-wrap">
              <span
                ref={titleOuterRef}
                className={`tb-title ${isTruncated ? 'is-truncated' : ''}`}
                style={titleStyle}
              >
                <span className="tb-title-inner">
                  今日待办已清空
                </span>
              </span>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { api } from '../api';
import type { IpcEvent, Todo } from '../types';

interface FlashState {
  kind: 'complete' | 'create';
  title: string;
  todoId: string | null;
}

export function TaskbarStripView() {
  const [openTodos, setOpenTodos] = useState<Todo[]>([]);
  const [index, setIndex] = useState(0);
  const [isLight, setIsLight] = useState(false);
  const [flash, setFlash] = useState<FlashState | null>(null);

  const hoverRef = useRef(false);
  const flashTimerRef = useRef<number | null>(null);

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

    const unlisteners = [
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
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      unlisteners.forEach((p) => p.then((u) => u()));
    };
  }, [refresh, scheduleFlashClear]);

  const safeIndex =
    openTodos.length > 0 ? ((index % openTodos.length) + openTodos.length) % openTodos.length : 0;
  const current = openTodos[safeIndex] ?? null;

  const handleActivate = () => {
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
    if (flash || openTodos.length <= 1) return;
    e.preventDefault();
    setIndex((i) => i + (e.deltaY > 0 ? 1 : -1));
  };

  return (
    <div className={`tb-root ${isLight ? 'is-light' : ''}`}>
      <div
        className={`tb-strip ${
          flash?.kind === 'complete'
            ? 'state-ai-done'
            : !flash && !current
              ? 'state-empty'
              : ''
        }`}
        role="button"
        tabIndex={0}
        title="滚轮切条 · 单击聚焦该条 · 再点当前条收起"
        onClick={handleActivate}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleActivate();
          }
        }}
        onWheel={handleWheel}
        onMouseEnter={() => {
          hoverRef.current = true;
          if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        }}
        onMouseLeave={() => {
          hoverRef.current = false;
          if (flash) scheduleFlashClear(1400);
        }}
      >
        {flash ? (
          flash.kind === 'complete' ? (
            <>
              <span className="tb-check-btn" aria-hidden="true">
                <img
                  src="/assets/icons/ai-done.png"
                  alt=""
                  style={{ width: 14, height: 14, display: 'block' }}
                />
              </span>
              <span className="tb-text-wrap">
                <span className="tb-ai-badge">AI 已划掉</span>
                <span className="tb-title">{flash.title}</span>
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
                style={{ borderColor: 'var(--accent)' }}
                aria-hidden="true"
              />
              <span className="tb-text-wrap">
                <span className="tb-ai-badge">AI 新建</span>
                <span className="tb-title">{flash.title}</span>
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
              <span className="tb-title">{current.title}</span>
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
                    ‹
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
                    ›
                  </button>
                </span>
              </>
            )}
          </>
        ) : (
          <>
            <span className="tb-check-btn" aria-hidden="true">
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="#10B276"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="3.2 8.4 6.5 11.7 12.8 4.6" />
              </svg>
            </span>
            <span className="tb-text-wrap">
              <span className="tb-title">今日待办已清空</span>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

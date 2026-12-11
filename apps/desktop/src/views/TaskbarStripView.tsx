import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { api } from '../api';
import {
  IconAiCheck,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
} from '../components/Icons';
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
        title="滚轮切换 · 左键聚焦或收起 · 右键菜单"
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
                <IconAiCheck size={14} />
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
                style={{ borderColor: '#10B276' }}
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
              <span className="tb-title">今日待办已清空</span>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

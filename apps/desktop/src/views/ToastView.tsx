import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { announceScreenReader, api } from '../api';
import type { IpcEvent } from '../types';

export function ToastView() {
  const [event, setEvent] = useState<IpcEvent | null>(null);
  const [exiting, setExiting] = useState(false);

  const timerRef = useRef<number | null>(null);
  const hoveredRef = useRef(false);
  const liveRef = useRef<HTMLDivElement>(null);

  const dismiss = useCallback(() => {
    setExiting(true);
    window.setTimeout(() => {
      setEvent(null);
      setExiting(false);
      api.hideToast().catch(() => {});
    }, 180);
  }, []);

  const arm = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      if (!hoveredRef.current) {
        dismiss();
      }
    }, 3400);
  }, [dismiss]);

  useEffect(() => {
    const unlistenPromise = listen<IpcEvent>('ai-toast', (ev) => {
      const p = ev.payload;
      setExiting(false);
      setEvent(p);
      const label =
        p.type === 'app_update'
          ? '发现新版本'
          : p.type === 'todo_created'
            ? 'AI 已记录待办'
            : 'AI 已自动划掉';
      const hasUndo = p.type === 'todo_completed' && p.todoIds.length > 0;
      announceScreenReader(
        `${label}：${p.summary}${p.reason ? `。${p.reason}` : ''}${hasUndo ? '。可执行撤销。' : ''}`,
        liveRef.current,
      );
      arm();
    });

    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      unlistenPromise.then((u) => u());
    };
  }, [arm]);

  if (!event) {
    return (
      <div className="toast-root" role="region" aria-label="EasyTodo 后台通知">
        <div className="sr-only" ref={liveRef} aria-live="polite" />
      </div>
    );
  }

  const isCreate = event.type === 'todo_created';
  const isUpdate = event.type === 'app_update';
  const primaryId = event.todoIds[0] ?? null;

  return (
    <div className="toast-root" role="region" aria-label="EasyTodo 后台通知">
      <div className="sr-only" ref={liveRef} aria-live="polite" />
      <div
        className={`toast-card ${isCreate ? 'kind-create' : ''} ${exiting ? 'is-exiting' : ''}`}
        onMouseEnter={() => {
          hoveredRef.current = true;
          if (timerRef.current) window.clearTimeout(timerRef.current);
        }}
        onMouseLeave={() => {
          hoveredRef.current = false;
          arm();
        }}
        onFocus={() => {
          hoveredRef.current = true;
          if (timerRef.current) window.clearTimeout(timerRef.current);
        }}
        onBlur={() => {
          hoveredRef.current = false;
          arm();
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          if (isUpdate) {
            api.openWizard().catch(() => {});
          } else if (primaryId) {
            api.focusTodoFromToast(primaryId, !isCreate).catch(() => {});
          }
          dismiss();
        }}
      >
        <div className="toast-top">
          <span className="toast-kicker">
            {!isCreate && <img src="/assets/icons/ai-done.png" alt="" />}
            {isUpdate ? '发现新版本' : isCreate ? 'AI 已记录待办' : 'AI 已自动划掉'}
            {event.project && <span className="toast-proj">· {event.project}</span>}
          </span>
          <button
            className="icon-btn"
            type="button"
            style={{ width: 20, height: 20 }}
            aria-label="关闭通知"
            onClick={(e) => {
              e.stopPropagation();
              dismiss();
            }}
          >
            <svg
              width="10"
              height="10"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            >
              <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
              <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
            </svg>
          </button>
        </div>
        <div className="toast-title">{event.summary}</div>
        <div className="toast-bottom">
          <span className="toast-reason">
            {event.reason || (isCreate ? '点击定位查看' : '已自动划掉')}
          </span>
          {!isCreate && !isUpdate && primaryId && (
            <button
              className="ghost-text-btn"
              type="button"
              style={{ color: 'var(--text-primary)' }}
              onClick={(e) => {
                e.stopPropagation();
                api.reopenTodo(primaryId).catch(() => {});
                dismiss();
              }}
            >
              撤销
            </button>
          )}
          {isUpdate && (
            <button
              className="ghost-text-btn"
              type="button"
              style={{ color: 'var(--accent-text)', fontWeight: 500 }}
              onClick={(e) => {
                e.stopPropagation();
                api.openWizard().catch(() => {});
                dismiss();
              }}
            >
              去更新
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

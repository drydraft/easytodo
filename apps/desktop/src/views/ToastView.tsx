import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { announceScreenReader, api } from '../api';
import type { IpcEvent } from '../types';

function ToastStatusGlyph({ kind }: { kind: 'done' | 'create' | 'update' }) {
  if (kind === 'create') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="var(--text-secondary)" strokeWidth="1.5" />
        <path
          d="M8 5.2V10.8M5.2 8H10.8"
          stroke="var(--text-primary)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === 'update') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="7" fill="var(--brand)" />
        <path
          d="M8 11V5.2M5.5 7.4L8 4.9L10.5 7.4"
          stroke="#FFFFFF"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="7" fill="var(--brand)" />
      <path
        d="M5 8.2L7.1 10.3L11.2 6"
        stroke="#FFFFFF"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ToastView() {
  const [event, setEvent] = useState<IpcEvent | null>(null);
  const [exiting, setExiting] = useState(false);

  const timerRef = useRef<number | null>(null);
  const dismissTimerRef = useRef<number | null>(null);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const liveRef = useRef<HTMLDivElement>(null);

  const dismiss = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
    setExiting(true);
    dismissTimerRef.current = window.setTimeout(() => {
      setEvent(null);
      setExiting(false);
      api.hideToast().catch(() => {});
    }, 160);
  }, []);

  const arm = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      if (!hoveredRef.current && !focusedRef.current) {
        dismiss();
      }
    }, 3400);
  }, [dismiss]);

  const presentToast = useCallback(
    (p: IpcEvent) => {
      if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
      setExiting(false);
      setEvent(p);
      const label =
        p.type === 'app_update'
          ? '发现新版本'
          : p.type === 'todo_created'
            ? 'AI 已记录待办'
            : 'AI 已划掉';
      const hasAction =
        p.type === 'app_update' ||
        p.type === 'todo_created' ||
        (p.type === 'todo_completed' && p.todoIds.length > 0);
      announceScreenReader(
        `${label}：${p.summary}${p.reason ? `。${p.reason}` : ''}${hasAction ? '。Actions available。' : ''}`,
        liveRef.current,
      );
      arm();
    },
    [arm],
  );

  useEffect(() => {
    let mounted = true;
    const unlistenPromise = listen<IpcEvent>('ai-toast', (ev) => {
      if (mounted) {
        presentToast(ev.payload);
      }
    });

    api
      .takePendingToast()
      .then((pending) => {
        if (!mounted) return;
        if (pending) {
          presentToast(pending);
        } else {
          api.hideToast().catch(() => {});
        }
      })
      .catch(() => {});

    return () => {
      mounted = false;
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
      unlistenPromise.then((u) => u());
    };
  }, [presentToast]);

  if (!event) {
    return (
      <div className="toast-root" role="region" aria-label="EasyTodo 后台通知">
        <p className="sr-only">后台通知播报</p>
        <div className="sr-only" ref={liveRef} aria-live="polite" />
      </div>
    );
  }

  const isCreate = event.type === 'todo_created';
  const isUpdate = event.type === 'app_update';
  const kind: 'done' | 'create' | 'update' = isUpdate ? 'update' : isCreate ? 'create' : 'done';
  const primaryId = event.todoIds[0] ?? null;

  const prefix = isUpdate ? '发现新版本' : isCreate ? 'AI 已记录' : 'AI 已划掉';
  const detail = event.reason || (event.project ? `#${event.project}` : '');
  const subText = detail ? `${prefix} · ${detail}` : prefix;

  const handleOpen = () => {
    if (isUpdate) {
      api.openWizard().catch(() => {});
    } else if (primaryId) {
      api.focusTodoFromToast(primaryId, !isCreate).catch(() => {});
    }
    dismiss();
  };

  return (
    <div className="toast-root" role="region" aria-label="EasyTodo 后台通知">
      <p className="sr-only">后台通知播报</p>
      <div className="sr-only" ref={liveRef} aria-live="polite" />
      <div
        className={`toast-card ${exiting ? 'is-exiting' : ''}`}
        title="点击定位查看 · 右键关闭"
        onMouseEnter={() => {
          hoveredRef.current = true;
          if (timerRef.current) window.clearTimeout(timerRef.current);
        }}
        onMouseLeave={() => {
          hoveredRef.current = false;
          if (!focusedRef.current) arm();
        }}
        onFocus={() => {
          focusedRef.current = true;
          if (timerRef.current) window.clearTimeout(timerRef.current);
        }}
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          focusedRef.current = false;
          if (!hoveredRef.current) arm();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          dismiss();
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          handleOpen();
        }}
      >
        <div className="toast-body">
          <div className="toast-row-primary">
            <span className="toast-glyph">
              <ToastStatusGlyph kind={kind} />
            </span>
            <span className="toast-title">{event.summary}</span>
          </div>
          <div className="toast-sub">{subText}</div>
        </div>

        {!isCreate && !isUpdate && primaryId && (
          <button
            className="toast-split-btn"
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              api.reopenTodo(primaryId).catch(() => {});
              dismiss();
            }}
          >
            撤销
          </button>
        )}

        {isCreate && (
          <button
            className="toast-split-btn"
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleOpen();
            }}
          >
            查看
          </button>
        )}

        {isUpdate && (
          <button
            className="toast-split-btn is-brand"
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              api.openWizard().catch(() => {});
              dismiss();
            }}
          >
            更新
          </button>
        )}
      </div>
    </div>
  );
}

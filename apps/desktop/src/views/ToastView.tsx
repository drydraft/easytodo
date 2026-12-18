import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { announceScreenReader, api } from '../api';
import { IconCheckDouble } from '../components/Icons';
import type { IpcEvent } from '../types';
import { playToastHalftoneWave, type HalftoneDirection } from '../utils/halftoneWave';

type DismissMode = null | 'fade' | 'ack' | 'undo';

const FADE_DISMISS_MS = 160;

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
  const [dismissMode, setDismissMode] = useState<DismissMode>(null);
  const [toastSeq, setToastSeq] = useState(0);

  const timerRef = useRef<number | null>(null);
  const dismissTimerRef = useRef<number | null>(null);
  const cancelWaveRef = useRef<(() => void) | null>(null);
  const dismissModeRef = useRef<DismissMode>(null);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const liveRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const clearActiveWave = useCallback(() => {
    if (cancelWaveRef.current) {
      cancelWaveRef.current();
      cancelWaveRef.current = null;
    }
  }, []);

  const finishHide = useCallback(() => {
    dismissModeRef.current = null;
    const canvasEl = canvasRef.current;
    if (canvasEl && (canvasEl.width !== 0 || canvasEl.height !== 0)) {
      canvasEl.width = 0;
      canvasEl.height = 0;
    }
    setEvent(null);
    setDismissMode(null);
    api.hideToast().catch(() => {});
  }, []);

  const dismiss = useCallback(
    (mode: 'fade' | 'ack' | 'undo' = 'fade') => {
      if (dismissModeRef.current !== null) return;
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
      clearActiveWave();

      dismissModeRef.current = mode;
      setDismissMode(mode);

      if (mode === 'ack' || mode === 'undo') {
        const direction: HalftoneDirection = mode === 'undo' ? 'undo' : 'complete';
        const stageEl = stageRef.current;
        const cardEl = cardRef.current;
        const canvasEl = canvasRef.current;
        if (stageEl && cardEl && canvasEl) {
          cancelWaveRef.current = playToastHalftoneWave({
            stageEl,
            cardEl,
            canvasEl,
            direction,
            onDone: () => {
              cancelWaveRef.current = null;
              finishHide();
            },
          });
          return;
        }
      }

      dismissTimerRef.current = window.setTimeout(finishHide, FADE_DISMISS_MS);
    },
    [clearActiveWave, finishHide],
  );

  const arm = useCallback(() => {
    if (dismissModeRef.current !== null) return;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      if (!hoveredRef.current && !focusedRef.current && dismissModeRef.current === null) {
        dismiss('fade');
      }
    }, 3400);
  }, [dismiss]);

  const presentToast = useCallback(
    (p: IpcEvent) => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
      clearActiveWave();
      dismissModeRef.current = null;
      setDismissMode(null);
      setToastSeq((n) => n + 1);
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
    [arm, clearActiveWave],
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
      clearActiveWave();
      unlistenPromise.then((u) => u());
    };
  }, [presentToast, clearActiveWave]);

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
  const isDismissing = dismissMode !== null;

  const handleOpen = () => {
    if (dismissModeRef.current !== null) return;
    if (isUpdate) {
      api.openWizard().catch(() => {});
    } else if (primaryId) {
      api.focusTodoFromToast(primaryId, !isCreate).catch(() => {});
    }
    dismiss('fade');
  };

  const handleAckDismiss = () => {
    if (dismissModeRef.current !== null) return;
    api.clearUnread().catch(() => {});
    dismiss('ack');
  };

  const handleUndoDismiss = () => {
    if (dismissModeRef.current !== null || !primaryId) return;
    api.reopenTodo(primaryId).catch(() => {});
    dismiss('undo');
  };

  return (
    <div className="toast-root" role="region" aria-label="EasyTodo 后台通知">
      <p className="sr-only">后台通知播报</p>
      <div className="sr-only" ref={liveRef} aria-live="polite" />
      <div
        key={toastSeq}
        ref={stageRef}
        className={`toast-stage ${dismissMode === 'fade' ? 'is-exiting' : ''}`}
        onMouseEnter={() => {
          hoveredRef.current = true;
          if (timerRef.current) window.clearTimeout(timerRef.current);
        }}
        onMouseLeave={() => {
          hoveredRef.current = false;
          if (!focusedRef.current && dismissModeRef.current === null) arm();
        }}
        onFocus={() => {
          focusedRef.current = true;
          if (timerRef.current) window.clearTimeout(timerRef.current);
        }}
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          focusedRef.current = false;
          if (!hoveredRef.current && dismissModeRef.current === null) arm();
        }}
      >
        <div
          ref={cardRef}
          className="toast-card"
          title="点击定位查看 · 点 ✓✓ 确认关闭 · 右键关闭"
          onContextMenu={(e) => {
            e.preventDefault();
            if (dismissModeRef.current !== null) return;
            dismiss('fade');
          }}
          onClick={(e) => {
            if (dismissModeRef.current !== null) return;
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

          <button
            className={`toast-ack-btn ${dismissMode === 'ack' ? 'is-acked' : ''}`}
            type="button"
            aria-label="确认并关闭通知"
            title="已阅并关闭"
            disabled={isDismissing}
            onClick={(e) => {
              e.stopPropagation();
              handleAckDismiss();
            }}
          >
            <span className="toast-ack-ico" aria-hidden="true">
              <IconCheckDouble size={15} />
            </span>
          </button>

          <div className="toast-actions">
            {!isCreate && !isUpdate && primaryId && (
              <button
                className={`toast-split-btn is-undo ${dismissMode === 'undo' ? 'is-undoing' : ''}`}
                type="button"
                disabled={isDismissing}
                onClick={(e) => {
                  e.stopPropagation();
                  handleUndoDismiss();
                }}
              >
                撤销
              </button>
            )}

            {isCreate && (
              <button
                className="toast-split-btn"
                type="button"
                disabled={isDismissing}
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
                disabled={isDismissing}
                onClick={(e) => {
                  e.stopPropagation();
                  if (dismissModeRef.current !== null) return;
                  api.openWizard().catch(() => {});
                  dismiss('fade');
                }}
              >
                更新
              </button>
            )}
          </div>
        </div>

        <canvas ref={canvasRef} className="toast-fx-canvas" aria-hidden="true" />
      </div>
    </div>
  );
}

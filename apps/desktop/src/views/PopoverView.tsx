import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { api, formatLocalDate, formatLocalTime } from '../api';
import type { AppSettings, FocusPayload, Todo, TodoSnapshot } from '../types';

const EMPTY_SNAP: TodoSnapshot = {
  open: [],
  todayDone: [],
  history: [],
  projects: [],
  unreadCount: 0,
};

export function PopoverView() {
  const [snap, setSnap] = useState<TodoSnapshot>(EMPTY_SNAP);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [quickText, setQuickText] = useState('');
  const [filter, setFilter] = useState<string>('__all__');
  const [activeFocusKey, setActiveFocusKey] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editProject, setEditProject] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyHidden, setHistoryHidden] = useState(true);
  const [historyQuery, setHistoryQuery] = useState('');

  const quickInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const historyBodyRef = useRef<HTMLDivElement>(null);
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const refresh = useCallback(async () => {
    try {
      const next = await api.getSnapshot();
      setSnap(next);
    } catch {
      // ignore transient errors
    }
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
          scroller.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
          el.focus({ preventScroll: true });
        }
      });
    });
  }, []);

  useEffect(() => {
    refresh();
    api.getSettings().then(setSettings).catch(() => {});

    const unlisteners = [
      listen('todos-changed', () => {
        refresh();
      }),
      listen<AppSettings>('settings-changed', (ev) => {
        setSettings(ev.payload);
      }),
      listen('popover-opened', () => {
        refresh();
        setTimeout(() => quickInputRef.current?.focus(), 30);
        setTimeout(() => {
          api.clearUnread().catch(() => {});
        }, 1800);
      }),
      listen<FocusPayload>('popover-focus-todo', async (ev) => {
        const { id, isDone } = ev.payload;
        let currentSnap = snapRef.current;
        try {
          currentSnap = await api.getSnapshot();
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
        }
        setActiveFocusKey(`${isDone ? 'done' : 'open'}:${id}`);
        scrollAndFocus(id, isDone);
        api.clearUnread().catch(() => {});
      }),
      listen('popover-clear-focus', () => {
        setActiveFocusKey(null);
      }),
    ];

    return () => {
      unlisteners.forEach((p) => p.then((u) => u()));
    };
  }, [refresh, scrollAndFocus]);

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

  // Reset filter automatically if selected project disappears
  useEffect(() => {
    if (filter !== '__all__' && filter !== '__none__') {
      const exists = snap.open.some((t) => t.project === filter);
      if (!exists) setFilter('__all__');
    }
  }, [filter, snap.open]);

  const visibleOpen = useMemo(() => {
    return snap.open.filter((t) => {
      if (filter === '__all__') return true;
      if (filter === '__none__') return !t.project;
      return t.project === filter;
    });
  }, [snap.open, filter]);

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

  const saveEdit = useCallback(async () => {
    if (!editingId) return;
    const id = editingId;
    const title = editTitle.trim();
    if (title) {
      await api
        .updateTodo({
          id,
          title,
          project: editProject.trim() || null,
          note: editNote.trim() || null,
        })
        .catch(() => {});
    }
    setEditingId(null);
  }, [editingId, editTitle, editNote, editProject]);

  const startEdit = useCallback(
    async (todo: Todo) => {
      if (editingId === todo.id) {
        await saveEdit();
        return;
      }
      if (editingId) {
        await saveEdit();
      }
      setEditingId(todo.id);
      setEditTitle(todo.title);
      setEditNote(todo.note || '');
      setEditProject(todo.project || '');
    },
    [editingId, saveEdit],
  );

  // Esc cascade & Ctrl+Z quick undo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (editingId) {
          saveEdit();
        } else if (filter !== '__all__') {
          setFilter('__all__');
        } else {
          api.hidePopover();
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'z' &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        const latest = snapRef.current.todayDone[0];
        if (latest) {
          e.preventDefault();
          api.reopenTodo(latest.id).catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingId, filter, saveEdit]);

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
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
    setQuickText('');
    await api.addTodo({ title, project }).catch(() => {});
    quickInputRef.current?.focus();
  };

  const handleFilterSelect = (nextKey: string) => {
    const next = filter === nextKey && nextKey !== '__all__' ? '__all__' : nextKey;
    setFilter(next);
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

  const toggleHistoryDrawer = () => {
    if (!historyOpen) {
      setHistoryHidden(false);
      requestAnimationFrame(() => setHistoryOpen(true));
    } else {
      setHistoryOpen(false);
      const body = historyBodyRef.current;
      if (body && typeof body.getAnimations === 'function') {
        const transitions = body
          .getAnimations()
          .filter((a) => a instanceof CSSTransition);
        Promise.allSettled(transitions.map((t) => t.finished)).then(() => {
          setHistoryHidden(true);
        });
      } else {
        setHistoryHidden(true);
      }
    }
  };

  return (
    <div className="popover-shell" role="dialog" aria-label="EasyTodo 托盘面板">
      <header className="pop-header">
        <div className="pop-brand">
          <img className="pop-logo" src="/assets/logo-symbol.png" alt="EasyTodo" />
          <span className="pop-title">EasyTodo</span>
          <span className="pop-count">{snap.open.length}</span>
        </div>
        <div className="pop-tools">
          <button
            className="icon-btn"
            type="button"
            onClick={handleToggleMute}
            aria-pressed={settings?.muted ?? false}
            title={settings?.muted ? '已静音通知（点击恢复）' : '静音后台通知提示'}
          >
            <img
              className="ui-icon"
              src={settings?.muted ? '/assets/icons/bell-muted.png' : '/assets/icons/bell.png'}
              alt="通知开关"
            />
          </button>
          <button
            className="icon-btn"
            type="button"
            onClick={() => api.openWizard()}
            title="AI 接入向导与设置"
          >
            <img className="ui-icon" src="/assets/icons/settings.png" alt="设置" />
          </button>
          <button
            className="icon-btn"
            type="button"
            onClick={() => api.hidePopover()}
            title="收起面板 (Esc)"
            aria-label="收起面板"
          >
            <svg
              width="12"
              height="12"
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
      </header>

      <form className="quick-add" onSubmit={handleQuickAdd}>
        <img className="ui-icon sm muted" src="/assets/icons/plus.png" alt="" />
        <input
          ref={quickInputRef}
          type="text"
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          placeholder="记录待办，输入 #项目名 归类…"
          autoComplete="off"
          aria-label="极速新建待办"
        />
        <span className="enter-hint">Enter</span>
      </form>

      {filterTabs.length > 0 && (
        <div className="filter-bar">
          <div className="filter-tabs" role="tablist" aria-label="项目筛选">
            {filterTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={filter === t.key}
                className={`filter-tab ${filter === t.key ? 'active' : ''}`}
                onClick={() => handleFilterSelect(t.key)}
              >
                {t.label} <span className="cnt">{t.cnt}</span>
              </button>
            ))}
          </div>
          {filter !== '__all__' && (
            <button
              className="reset-filter-btn"
              type="button"
              onClick={() => handleFilterSelect('__all__')}
            >
              全部
            </button>
          )}
        </div>
      )}

      <div className="pop-scroll" ref={scrollRef}>
        {visibleOpen.length === 0 ? (
          <div className="empty-state">当前没有未完成待办</div>
        ) : (
          visibleOpen.map((t) => {
            const isEditing = editingId === t.id;
            const isFocused = activeFocusKey === `open:${t.id}`;
            const isUnread = t.unreadEvent !== 'none';
            return (
              <div
                key={t.id}
                data-id={t.id}
                tabIndex={-1}
                className={`todo-item ${isEditing ? 'is-editing' : ''} ${
                  isFocused ? 'is-focused' : ''
                } ${isUnread ? 'is-unread' : ''}`}
              >
                <div className="todo-row">
                  <label className="cb-wrap" aria-label={`完成待办：${t.title}`}>
                    <input
                      className="cb-input"
                      type="checkbox"
                      checked={false}
                      onChange={() => {
                        if (isFocused) setActiveFocusKey(null);
                        api.completeTodo(t.id, '手动划掉').catch(() => {});
                      }}
                    />
                  </label>
                  <div className="todo-main" onClick={() => startEdit(t)}>
                    <span className="todo-title">{t.title}</span>
                    {t.note && <span className="note-dot" title={t.note} />}
                  </div>
                  <div className="todo-meta-right">
                    {filter === '__all__' && t.project && (
                      <span className="proj-label">{t.project}</span>
                    )}
                    {t.pinned && (
                      <img
                        className="pin-mark"
                        src="/assets/icons/pin.png"
                        alt="已置顶"
                        title="已置顶"
                      />
                    )}
                    <div className="row-hover-actions">
                      <button
                        className="icon-btn"
                        type="button"
                        title={t.pinned ? '取消置顶' : '置顶'}
                        onClick={() =>
                          api.updateTodo({ id: t.id, pinned: !t.pinned }).catch(() => {})
                        }
                      >
                        <img className="ui-icon sm" src="/assets/icons/pin.png" alt="置顶" />
                      </button>
                      <button
                        className="icon-btn danger"
                        type="button"
                        title="删除"
                        onClick={() => {
                          if (isFocused) setActiveFocusKey(null);
                          if (isEditing) setEditingId(null);
                          api.deleteTodo(t.id).catch(() => {});
                        }}
                      >
                        <img className="ui-icon sm" src="/assets/icons/trash.png" alt="删除" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="inline-editor" hidden={!isEditing}>
                  <div
                    className="inline-editor-inner"
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                        e.preventDefault();
                        saveEdit();
                      }
                    }}
                  >
                    <input
                      className="inline-input"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="待办标题"
                    />
                    <textarea
                      className="inline-textarea"
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      placeholder="简短备注（截图来源或细节，可留空）"
                    />
                    <div className="inline-editor-foot">
                      <input
                        className="inline-proj-input"
                        value={editProject}
                        onChange={(e) => setEditProject(e.target.value)}
                        placeholder="项目标签"
                      />
                      <button
                        className="ghost-text-btn"
                        type="button"
                        style={{ color: 'var(--text-primary)', fontWeight: 500 }}
                        onClick={saveEdit}
                      >
                        完成编辑
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}

        {snap.todayDone.length > 0 && (
          <div>
            <div className="section-divider">
              <span>今日已完结 · {snap.todayDone.length}</span>
            </div>
            {snap.todayDone.map((d) => {
              const isFocused = activeFocusKey === `done:${d.id}`;
              const isAi = d.completedBy === 'ai';
              return (
                <div
                  key={d.id}
                  data-done-id={d.id}
                  tabIndex={-1}
                  className={`done-item ${isFocused ? 'is-focused' : ''}`}
                >
                  <div className="done-icon-box">
                    {isAi ? (
                      <img src="/assets/icons/ai-done.png" alt="AI 划掉" title="AI 自动划掉" />
                    ) : (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="#10B276"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="3.2 8.4 6.5 11.7 12.8 4.6" />
                      </svg>
                    )}
                  </div>
                  <div className="done-body">
                    <div className="done-title">{d.title}</div>
                    <div className="done-reason">
                      {isAi && (
                        <>
                          <span className="ai-tag">AI</span> ·{' '}
                        </>
                      )}
                      {d.completedReason || '已完结'}{' '}
                      <span className="time">· {formatLocalTime(d.completedAt)}</span>
                    </div>
                  </div>
                  <button
                    className="ghost-text-btn"
                    type="button"
                    title="撤销恢复为未完成"
                    onClick={() => {
                      if (isFocused) setActiveFocusKey(null);
                      api.reopenTodo(d.id).catch(() => {});
                    }}
                  >
                    <img className="ui-icon sm" src="/assets/icons/undo.png" alt="" />
                    撤销
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <footer className="pop-footer">
        <div className="history-trigger-bar">
          <button
            className="history-trigger"
            type="button"
            aria-expanded={historyOpen}
            aria-controls="historyBody"
            onClick={toggleHistoryDrawer}
          >
            <svg
              className="chev"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="4 2.5 8 6 4 9.5" />
            </svg>
            <span>历史已完结 ({snap.history.length})</span>
          </button>
          <span className="mcp-status" title="easytodo-mcp.exe 通过本地 Named Pipe 实时同步">
            <span className="mcp-dot" />
            MCP 就绪
          </span>
        </div>

        <div
          id="historyBody"
          ref={historyBodyRef}
          className={`history-body ${historyOpen ? 'is-open' : ''}`}
          hidden={historyHidden}
        >
          <div className="history-tools">
            <div className="history-search">
              <img className="ui-icon sm muted" src="/assets/icons/search.png" alt="" />
              <input
                type="text"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="搜索历史记录…"
                aria-label="搜索历史已完成待办"
              />
            </div>
            <button
              className="ghost-text-btn"
              type="button"
              onClick={() => api.clearHistory().catch(() => {})}
            >
              清理
            </button>
          </div>
          <div className="history-scroll">
            {filteredHistory.length === 0 ? (
              <div className="empty-state" style={{ padding: '16px' }}>
                暂无匹配历史记录
              </div>
            ) : (
              filteredHistory.map((h) => (
                <div key={h.id} className="done-item">
                  <div className="done-icon-box">
                    {h.completedBy === 'ai' ? (
                      <img src="/assets/icons/ai-done.png" alt="" />
                    ) : (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="#8E96A3"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="3.2 8.4 6.5 11.7 12.8 4.6" />
                      </svg>
                    )}
                  </div>
                  <div className="done-body">
                    <div className="done-title">{h.title}</div>
                    <div className="done-reason">
                      {h.completedBy === 'ai' && (
                        <>
                          <span className="ai-tag">AI</span> ·{' '}
                        </>
                      )}
                      {h.completedReason || '已完结'}{' '}
                      <span className="time">· {formatLocalDate(h.completedAt)}</span>
                    </div>
                  </div>
                  <button
                    className="ghost-text-btn"
                    type="button"
                    onClick={() => api.reopenTodo(h.id).catch(() => {})}
                  >
                    恢复
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}

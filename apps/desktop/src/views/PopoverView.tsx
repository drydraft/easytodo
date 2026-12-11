import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { api, formatLocalDate, formatLocalTime } from '../api';
import {
  BrandMark,
  IconAiCheck,
  IconBell,
  IconBellOff,
  IconCheck,
  IconChevronRight,
  IconClose,
  IconNote,
  IconPin,
  IconPlus,
  IconReturn,
  IconSearch,
  IconSettings,
  IconTrash,
  IconUndo,
} from '../components/Icons';
import type { AppSettings, FocusPayload, Todo, TodoSnapshot } from '../types';

const EMPTY_SNAP: TodoSnapshot = {
  open: [],
  todayDone: [],
  history: [],
  projects: [],
  unreadCount: 0,
};

const DEFAULT_MANUAL_REASONS = new Set(['手动划掉', '从任务栏划掉', '已完结', '']);

type UndoAction =
  | { kind: 'complete'; id: string; title: string }
  | {
      kind: 'delete';
      title: string;
      project: string | null;
      note: string | null;
      pinned: boolean;
    };

function isImeComposing(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

export function PopoverView() {
  const [snap, setSnap] = useState<TodoSnapshot>(EMPTY_SNAP);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [quickText, setQuickText] = useState('');
  const [suggestIdx, setSuggestIdx] = useState(0);
  const [filter, setFilter] = useState<string>('__all__');
  const [activeFocusKey, setActiveFocusKey] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number>(-1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editProject, setEditProject] = useState('');
  const [undoBar, setUndoBar] = useState<UndoAction | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyHidden, setHistoryHidden] = useState(true);
  const [historyQuery, setHistoryQuery] = useState('');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const quickInputRef = useRef<HTMLInputElement>(null);
  const editTitleRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const historyBodyRef = useRef<HTMLDivElement>(null);
  const undoTimerRef = useRef<number | null>(null);
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const showUndoBar = useCallback((action: UndoAction) => {
    setUndoBar(action);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setUndoBar(null);
    }, 4200);
  }, []);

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
        setSelectedIdx(-1);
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
        setSelectedIdx(-1);
      }),
    ];

    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      unlisteners.forEach((p) => p.then((u) => u()));
    };
  }, [refresh, scrollAndFocus]);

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

  const applyProjectSuggestion = useCallback(
    (projName: string) => {
      setQuickText((prev) => prev.replace(/#[^\s#]*$/, `#${projName} `));
      quickInputRef.current?.focus();
    },
    [],
  );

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

  const visibleOpen = useMemo(() => {
    return snap.open.filter((t) => {
      if (filter === '__all__') return true;
      if (filter === '__none__') return !t.project;
      return t.project === filter;
    });
  }, [snap.open, filter]);

  useEffect(() => {
    if (selectedIdx >= visibleOpen.length) {
      setSelectedIdx(visibleOpen.length - 1);
    }
  }, [selectedIdx, visibleOpen.length]);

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

  const cancelEdit = useCallback(() => {
    setEditingId(null);
  }, []);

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
      requestAnimationFrame(() => editTitleRef.current?.focus());
    },
    [editingId, saveEdit],
  );

  const handleCompleteTodo = useCallback(
    (todo: Todo) => {
      if (activeFocusKey === `open:${todo.id}`) setActiveFocusKey(null);
      if (editingId === todo.id) setEditingId(null);
      api
        .completeTodo(todo.id, '手动划掉')
        .then(() => showUndoBar({ kind: 'complete', id: todo.id, title: todo.title }))
        .catch(() => {});
    },
    [activeFocusKey, editingId, showUndoBar],
  );

  const handleDeleteTodo = useCallback(
    (todo: Todo) => {
      if (activeFocusKey === `open:${todo.id}`) setActiveFocusKey(null);
      if (editingId === todo.id) setEditingId(null);
      api
        .deleteTodo(todo.id)
        .then(() =>
          showUndoBar({
            kind: 'delete',
            title: todo.title,
            project: todo.project,
            note: todo.note,
            pinned: todo.pinned,
          }),
        )
        .catch(() => {});
    },
    [activeFocusKey, editingId, showUndoBar],
  );

  const executeUndo = useCallback(() => {
    if (!undoBar) return;
    const action = undoBar;
    setUndoBar(null);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    if (action.kind === 'complete') {
      api.reopenTodo(action.id).catch(() => {});
    } else {
      api
        .addTodo({
          title: action.title,
          project: action.project,
          note: action.note,
          pinned: action.pinned,
        })
        .catch(() => {});
    }
  }, [undoBar]);

  // Linear-style keyboard navigation + Esc cascade + Ctrl+Z undo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (editingId) {
          cancelEdit();
        } else if (projectSuggestions.length > 0 && target === quickInputRef.current) {
          setQuickText((prev) => prev.replace(/(?:^|\s)#[^\s#]*$/, ''));
        } else if (selectedIdx >= 0) {
          setSelectedIdx(-1);
        } else if (filter !== '__all__') {
          setFilter('__all__');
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
          api.reopenTodo(latest.id).catch(() => {});
        }
        return;
      }

      if (editingId) return;

      // ArrowDown from empty quick-add smoothly enters list navigation
      if (e.key === 'ArrowDown' && visibleOpen.length > 0) {
        if (!inField || (target === quickInputRef.current && quickText.length === 0)) {
          e.preventDefault();
          if (target === quickInputRef.current) quickInputRef.current?.blur();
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
        setSelectedIdx((i) => (i < visibleOpen.length - 1 ? i + 1 : 0));
        return;
      }

      if (e.key.toLowerCase() === 'k' && visibleOpen.length > 0) {
        e.preventDefault();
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
        api.updateTodo({ id: selectedTodo.id, pinned: !selectedTodo.pinned }).catch(() => {});
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        handleDeleteTodo(selectedTodo);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    editingId,
    filter,
    cancelEdit,
    selectedIdx,
    visibleOpen,
    quickText,
    projectSuggestions.length,
    undoBar,
    executeUndo,
    handleCompleteTodo,
    handleDeleteTodo,
    startEdit,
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
    setQuickText('');
    await api.addTodo({ title, project }).catch(() => {});
    quickInputRef.current?.focus();
  }, [quickText, filter]);

  const handleQuickAddForm = (e: React.FormEvent) => {
    e.preventDefault();
    submitQuickAdd();
  };

  const handleFilterSelect = (nextKey: string) => {
    const next = filter === nextKey && nextKey !== '__all__' ? '__all__' : nextKey;
    setFilter(next);
    setSelectedIdx(-1);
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
    setConfirmClearHistory(false);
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

  const activeScopeProject = filter !== '__all__' && filter !== '__none__' ? filter : null;
  const hasQuickInput = quickText.trim().length > 0;

  return (
    <div className="popover-shell" role="dialog" aria-label="EasyTodo 托盘面板">
      <header className="pop-header">
        <div className="pop-brand">
          <span className="pop-icon-slot">
            <BrandMark size={18} />
          </span>
          <span className="pop-title">EasyTodo</span>
          {snap.open.length > 0 && <span className="pop-count">{snap.open.length}</span>}
        </div>
        <div className="pop-tools">
          <button
            className={`icon-btn ${settings?.muted ? 'is-active' : ''}`}
            type="button"
            onClick={handleToggleMute}
            aria-pressed={settings?.muted ?? false}
            title={settings?.muted ? '通知已静音（点击恢复）' : '静音后台通知'}
            aria-label={settings?.muted ? '恢复后台通知' : '静音后台通知'}
          >
            {settings?.muted ? <IconBellOff size={14} /> : <IconBell size={14} />}
          </button>
          <button
            className="icon-btn"
            type="button"
            onClick={() => api.openWizard()}
            title="设置与 AI 工具接入"
            aria-label="设置与 AI 工具接入"
          >
            <IconSettings size={14} />
          </button>
          <button
            className="icon-btn"
            type="button"
            onClick={() => api.hidePopover()}
            title="收起 (Esc)"
            aria-label="收起面板"
          >
            <IconClose size={13} />
          </button>
        </div>
      </header>

      <div className="quick-add-wrap">
        <form className="quick-add" onSubmit={handleQuickAddForm}>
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
                  setSuggestIdx((i) => (i - 1 + projectSuggestions.length) % projectSuggestions.length);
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
          <div className="quick-suggest" role="listbox" aria-label="匹配已有项目">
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
        <div className="filter-bar" role="tablist" aria-label="项目筛选">
          {filterTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={filter === t.key}
              className={`filter-tab ${filter === t.key ? 'active' : ''}`}
              onClick={() => handleFilterSelect(t.key)}
            >
              <span>{t.label}</span>
              <span className="cnt">{t.cnt}</span>
            </button>
          ))}
        </div>
      )}

      <div className="pop-scroll linear-scroll" ref={scrollRef}>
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
                今日已完成 {snap.todayDone.length} 项 · 快捷键 {settings?.hotkey || 'Alt+Shift+T'} 随时呼出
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
          <div>
            {visibleOpen.map((t, idx) => {
              const isEditing = editingId === t.id;
              const isFocused = activeFocusKey === `open:${t.id}`;
              const isSelected = selectedIdx === idx;
              const isUnread = t.unreadEvent !== 'none';
              return (
                <div
                  key={t.id}
                  data-id={t.id}
                  tabIndex={-1}
                  className={`todo-item ${isEditing ? 'is-editing' : ''} ${
                    isFocused ? 'is-focused' : ''
                  } ${isSelected ? 'is-selected' : ''} ${isUnread ? 'is-unread' : ''}`}
                >
                  <div className="todo-row">
                    <label className="cb-slot" aria-label={`完成：${t.title}`}>
                      <input
                        className="cb-input"
                        type="checkbox"
                        checked={false}
                        onChange={() => handleCompleteTodo(t)}
                      />
                    </label>
                    <div className="todo-main" onClick={() => startEdit(t)}>
                      <span className="todo-title">{t.title}</span>
                      {t.note && (
                        <span className="todo-note-ico" title={t.note}>
                          <IconNote size={12} />
                        </span>
                      )}
                    </div>
                    <div className="todo-right">
                      <div className="todo-passive-meta">
                        {filter === '__all__' && t.project && (
                          <span className="proj-chip">{t.project}</span>
                        )}
                        {t.pinned && (
                          <span className="pin-static" title="已置顶">
                            <IconPin size={12} filled />
                          </span>
                        )}
                      </div>
                      <div className="todo-hover-actions">
                        <button
                          className={`icon-btn ${t.pinned ? 'is-active' : ''}`}
                          type="button"
                          title={t.pinned ? '取消置顶 (P)' : '置顶 (P)'}
                          aria-label={t.pinned ? '取消置顶' : '置顶'}
                          onClick={() =>
                            api.updateTodo({ id: t.id, pinned: !t.pinned }).catch(() => {})
                          }
                        >
                          <IconPin size={13} filled={t.pinned} />
                        </button>
                        <button
                          className="icon-btn danger"
                          type="button"
                          title="删除"
                          aria-label="删除"
                          onClick={() => handleDeleteTodo(t)}
                        >
                          <IconTrash size={13} />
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
                      <div className="inline-card">
                        <input
                          ref={isEditing ? editTitleRef : undefined}
                          className="inline-input"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !isImeComposing(e)) {
                              e.preventDefault();
                              saveEdit();
                            }
                          }}
                          placeholder="待办标题"
                          aria-label="编辑标题"
                        />
                        <textarea
                          className="inline-textarea"
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          placeholder="补充备注…"
                          aria-label="编辑备注"
                        />
                        {knownProjects.length > 0 && (
                          <div className="inline-proj-chips">
                            {knownProjects.slice(0, 5).map((p) => (
                              <button
                                key={p.name}
                                type="button"
                                className={`proj-pick-chip ${editProject === p.name ? 'active' : ''}`}
                                onClick={() =>
                                  setEditProject((cur) => (cur === p.name ? '' : p.name))
                                }
                              >
                                #{p.name}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="inline-foot">
                          <label className="inline-proj-wrap">
                            <span>#</span>
                            <input
                              className="inline-proj-input"
                              value={editProject}
                              onChange={(e) => setEditProject(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !isImeComposing(e)) {
                                  e.preventDefault();
                                  saveEdit();
                                }
                              }}
                              placeholder="项目归类"
                              aria-label="项目标签"
                            />
                          </label>
                          <div className="inline-foot-actions">
                            <button
                              className="btn btn-ghost btn-sm"
                              type="button"
                              onClick={cancelEdit}
                            >
                              取消
                            </button>
                            <button
                              className="btn btn-brand btn-sm"
                              type="button"
                              onClick={saveEdit}
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {snap.todayDone.length > 0 && (
          <div>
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
                        api.reopenTodo(d.id).catch(() => {});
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

      {undoBar && (
        <div className="pop-undo-bar" role="status" aria-live="polite">
          <span className="pop-undo-text">
            {undoBar.kind === 'delete' ? '已删除 ' : '已完成 '}
            <strong>{undoBar.title}</strong>
          </span>
          <button
            className="btn btn-sm"
            type="button"
            onClick={executeUndo}
          >
            <IconUndo size={11} />
            撤销
          </button>
        </div>
      )}

      <footer className="pop-footer">
        <div className="history-bar">
          <button
            className="history-trigger"
            type="button"
            aria-expanded={historyOpen}
            aria-controls="historyBody"
            onClick={toggleHistoryDrawer}
          >
            <span className="pop-icon-slot">
              <IconChevronRight size={12} className="chev-ico" />
            </span>
            <span>历史记录</span>
            {snap.history.length > 0 && (
              <span className="history-count">{snap.history.length}</span>
            )}
          </button>
          <span
            className="mcp-indicator"
            title="MCP 本地同步就绪 · 快捷键：↑/↓ 选行 · Space 完成 · Enter 编辑 · P 置顶 · / 新建 · Ctrl+Z 撤销"
          >
            <span className="status-dot brand" />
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
              <IconSearch size={12} />
              <input
                type="text"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="搜索历史…"
                aria-label="搜索历史已完成待办"
              />
            </div>
            {snap.history.length > 0 && (
              <button
                className={`btn btn-ghost btn-sm ${confirmClearHistory ? 'danger' : ''}`}
                type="button"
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
          <div className="history-scroll linear-scroll">
            {filteredHistory.length === 0 ? (
              <div className="empty-state" style={{ padding: '18px' }}>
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
                        onClick={() => api.reopenTodo(h.id).catch(() => {})}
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
      </footer>
    </div>
  );
}

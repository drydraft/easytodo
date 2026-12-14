import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { IconGrip, IconNote, IconPin, IconTrash } from './Icons';
import type { Todo } from '../types';
import { playTodoCardChoreography } from '../utils/halftoneWave';

const BIG_CHECK_PATH = 'M 4.5 15.2 L 15.2 24.8 Q 24.6 14.2 37.5 4.4';

// Upward stack geometry matching the reference silhouette:
// rank 0 sits at the front/bottom of the stack, rank 1 peeks 8px above it, rank 2 peeks 15px above it.
export const TODO_CARD_HEIGHT = 44;
export const TODO_CARD_GAP = 8;
export const TODO_CARD_STRIDE = TODO_CARD_HEIGHT + TODO_CARD_GAP;
const UPWARD_PEEK_OFFSETS = [0, 8, 15] as const;
const UPWARD_ANTICIPATION_OFFSETS = [0, 11, 20] as const;

export function getUpwardStackTopPeek(count: number): number {
  if (count <= 1) return 0;
  const depth = Math.min(count, 3);
  return UPWARD_PEEK_OFFSETS[depth - 1];
}

export function getUpwardStackDeckHeight(count: number): number {
  if (count <= 0) return 0;
  return TODO_CARD_HEIGHT + getUpwardStackTopPeek(count);
}

interface TodoCardItemProps {
  todo: Todo;
  index: number;
  totalCount: number;
  isDeckStacked: boolean;
  isDeckPeeking: boolean;
  isDeckTransitioning: boolean;
  isEditing: boolean;
  isFocused: boolean;
  isSelected: boolean;
  isUnread: boolean;
  isCompleting: boolean;
  undoKind?: 'complete' | 'delete';
  isDeleting: boolean;
  isDragging: boolean;
  isAnyDragging: boolean;
  isKeyboardGrabbed: boolean;
  canReorder: boolean;
  showProjectChip: boolean;
  useSiblingFallback: boolean;
  editTitle: string;
  editNote: string;
  editProject: string;
  knownProjects: { name: string; openCount: number }[];
  editTitleRef: React.RefObject<HTMLInputElement | null>;
  registerSlotEl: (id: string, el: HTMLDivElement | null) => void;
  onEditTitleChange: (v: string) => void;
  onEditNoteChange: (v: string) => void;
  onEditProjectChange: (v: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onStartEdit: (todo: Todo) => void;
  onComplete: (todo: Todo) => void;
  onCompleteAnimDone: (todo: Todo) => void;
  onUndoAnimDone: (id: string) => void;
  onDelete: (todo: Todo) => void;
  onDeleteAnimDone: (todo: Todo) => void;
  onTogglePin: (todo: Todo) => void;
  onExpandDeck: () => void;
  onDragHandlePointerDown: (
    e: React.PointerEvent<HTMLButtonElement>,
    todo: Todo,
    index: number,
  ) => void;
  onDragHandleKeyDown: (
    e: React.KeyboardEvent<HTMLButtonElement>,
    todo: Todo,
    index: number,
  ) => void;
  onDragHandleBlur: (e: React.FocusEvent<HTMLButtonElement>, id: string) => void;
}

function isImeComposing(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function TodoCardItem({
  todo,
  index,
  totalCount,
  isDeckStacked,
  isDeckPeeking,
  isDeckTransitioning,
  isEditing,
  isFocused,
  isSelected,
  isUnread,
  isCompleting,
  undoKind,
  isDeleting,
  isDragging,
  isAnyDragging,
  isKeyboardGrabbed,
  canReorder,
  showProjectChip,
  useSiblingFallback,
  editTitle,
  editNote,
  editProject,
  knownProjects,
  editTitleRef,
  registerSlotEl,
  onEditTitleChange,
  onEditNoteChange,
  onEditProjectChange,
  onSaveEdit,
  onCancelEdit,
  onStartEdit,
  onComplete,
  onCompleteAnimDone,
  onUndoAnimDone,
  onDelete,
  onDeleteAnimDone,
  onTogglePin,
  onExpandDeck,
  onDragHandlePointerDown,
  onDragHandleKeyDown,
  onDragHandleBlur,
}: TodoCardItemProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const veilRef = useRef<HTMLDivElement>(null);
  const checkStageRef = useRef<HTMLDivElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const sparkRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Cached rect + rAF coalescing eliminate synchronous layout thrashing during pointermove
  const cachedRectRef = useRef<DOMRect | null>(null);
  const pointerRafRef = useRef<number>(0);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);

  const onCompleteDoneRef = useRef(onCompleteAnimDone);
  onCompleteDoneRef.current = onCompleteAnimDone;
  const onUndoDoneRef = useRef(onUndoAnimDone);
  onUndoDoneRef.current = onUndoAnimDone;
  const onDeleteDoneRef = useRef(onDeleteAnimDone);
  onDeleteDoneRef.current = onDeleteAnimDone;
  const todoRef = useRef(todo);
  todoRef.current = todo;
  const isUndoing = undoKind !== undefined;
  const undoDirection = undoKind === 'delete' ? 'restore-delete' : 'undo';

  useEffect(() => {
    return () => {
      if (pointerRafRef.current) {
        window.cancelAnimationFrame(pointerRafRef.current);
      }
    };
  }, []);

  // Trigger 3-act Complete Choreography (light gray veil -> self-drawing emerald checkmark -> 6px halftone L->R dissolve)
  useEffect(() => {
    if (!isCompleting) return;
    const cardEl = cardRef.current;
    const surfaceEl = surfaceRef.current;
    const veilEl = veilRef.current;
    const checkStageEl = checkStageRef.current;
    const pathEl = pathRef.current;
    const sparkEl = sparkRef.current;
    const canvasEl = canvasRef.current;
    if (!cardEl || !surfaceEl || !veilEl || !checkStageEl || !pathEl || !sparkEl || !canvasEl) {
      onCompleteDoneRef.current(todoRef.current);
      return;
    }
    const cancel = playTodoCardChoreography({
      cardEl,
      surfaceEl,
      veilEl,
      checkStageEl,
      pathEl,
      sparkEl,
      canvasEl,
      direction: 'complete',
      onDone: () => onCompleteDoneRef.current(todoRef.current),
    });
    return cancel;
  }, [isCompleting]);

  // Start the appropriate reveal before the restored card's first paint.
  useLayoutEffect(() => {
    if (!isUndoing) return;
    const cardEl = cardRef.current;
    const surfaceEl = surfaceRef.current;
    const veilEl = veilRef.current;
    const checkStageEl = checkStageRef.current;
    const pathEl = pathRef.current;
    const sparkEl = sparkRef.current;
    const canvasEl = canvasRef.current;
    if (!cardEl || !surfaceEl || !veilEl || !checkStageEl || !pathEl || !sparkEl || !canvasEl) {
      onUndoDoneRef.current(todoRef.current.id);
      return;
    }
    const cancel = playTodoCardChoreography({
      cardEl,
      surfaceEl,
      veilEl,
      checkStageEl,
      pathEl,
      sparkEl,
      canvasEl,
      direction: undoDirection,
      onDone: () => onUndoDoneRef.current(todoRef.current.id),
    });
    return cancel;
  }, [isUndoing, undoDirection]);

  // Trigger Crimson Delete Choreography (crimson veil + crisp shrink pulse -> 6px crimson halftone R->L wave)
  useEffect(() => {
    if (!isDeleting) return;
    const cardEl = cardRef.current;
    const surfaceEl = surfaceRef.current;
    const veilEl = veilRef.current;
    const checkStageEl = checkStageRef.current;
    const pathEl = pathRef.current;
    const sparkEl = sparkRef.current;
    const canvasEl = canvasRef.current;
    if (!cardEl || !surfaceEl || !veilEl || !checkStageEl || !pathEl || !sparkEl || !canvasEl) {
      onDeleteDoneRef.current(todoRef.current);
      return;
    }
    const cancel = playTodoCardChoreography({
      cardEl,
      surfaceEl,
      veilEl,
      checkStageEl,
      pathEl,
      sparkEl,
      canvasEl,
      direction: 'delete',
      onDone: () => onDeleteDoneRef.current(todoRef.current),
    });
    return cancel;
  }, [isDeleting]);

  const isBusy = isCompleting || isUndoing || isDeleting;
  const isTopCard = index === 0;

  // Upward-stacked transforms (with gentle hover-intent anticipation lift when peeking)
  const topPeek = getUpwardStackTopPeek(totalCount);
  const stackDepth = Math.min(index, 2);
  const peekUp = isDeckPeeking
    ? UPWARD_ANTICIPATION_OFFSETS[stackDepth]
    : UPWARD_PEEK_OFFSETS[stackDepth];
  const targetStackedTop = topPeek - peekUp;
  const stackTranslateY = targetStackedTop - index * TODO_CARD_STRIDE;
  const baseScale =
    index === 0 ? 1 : index === 1 ? 0.945 : index === 2 ? 0.89 : 0.85;
  const stackScale =
    isDeckPeeking && index > 0 && index <= 2 ? Number((baseScale + 0.012).toFixed(3)) : baseScale;
  const stackOpacity = index === 0 ? 1 : index === 1 ? 0.96 : index === 2 ? 0.84 : 0;

  const slotStyle: React.CSSProperties = {
    zIndex: isDragging ? 80 : isKeyboardGrabbed ? 70 : Math.max(1, totalCount - index),
    ['--stack-y' as string]: `${stackTranslateY}px`,
    ['--stack-scale' as string]: stackScale,
    ['--stack-opacity' as string]: stackOpacity,
    ...(useSiblingFallback
      ? {
          ['--sibling-index' as string]: Math.min(index, 6) + 1,
          ['--sibling-rev-index' as string]:
            Math.min(Math.max(0, Math.min(totalCount, 7) - 1 - index), 5) + 1,
        }
      : {}),
  };

  const resetPointerResponse = () => {
    cachedRectRef.current = null;
    pendingPointerRef.current = null;
    if (pointerRafRef.current) {
      window.cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = 0;
    }
    const el = cardRef.current;
    if (!el) return;
    el.style.removeProperty('--hover-tx');
    el.style.removeProperty('--hover-ty');
  };

  const handlePointerEnter = () => {
    if (isDeckStacked || isDeckTransitioning || isEditing || isBusy || isAnyDragging) {
      cachedRectRef.current = null;
      return;
    }
    const el = cardRef.current;
    if (el) {
      cachedRectRef.current = el.getBoundingClientRect();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDeckStacked || isDeckTransitioning || isEditing || isBusy || isAnyDragging) return;
    const el = cardRef.current;
    if (!el) return;
    let rect = cachedRectRef.current;
    if (!rect || rect.width <= 0) {
      rect = el.getBoundingClientRect();
      cachedRectRef.current = rect;
    }
    if (rect.width <= 0 || rect.height <= 0) return;

    pendingPointerRef.current = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };

    if (!pointerRafRef.current) {
      pointerRafRef.current = window.requestAnimationFrame(() => {
        pointerRafRef.current = 0;
        const pt = pendingPointerRef.current;
        const curRect = cachedRectRef.current;
        const cardEl = cardRef.current;
        if (!pt || !curRect || !cardEl) return;
        const nx = clamp((pt.x / curRect.width - 0.5) * 2, -1, 1);
        const ny = clamp((pt.y / curRect.height - 0.5) * 2, -1, 1);
        cardEl.style.setProperty('--mx', `${pt.x.toFixed(1)}px`);
        cardEl.style.setProperty('--my', `${pt.y.toFixed(1)}px`);
        cardEl.style.setProperty('--hover-tx', `${(nx * 0.45).toFixed(2)}px`);
        cardEl.style.setProperty('--hover-ty', `${(-0.8 + ny * 0.25).toFixed(2)}px`);
      });
    }
  };

  const handleCardBodyClick = () => {
    if (isBusy || isDragging) return;
    if (isDeckStacked) {
      onExpandDeck();
      return;
    }
    // Clicking an already-expanded editing card's title row saves & smoothly collapses details
    onStartEdit(todo);
  };

  return (
    <div
      ref={(el) => registerSlotEl(todo.id, el)}
      className={`todo-card-slot ${index >= 3 ? 'is-stack-overflow' : ''} ${
        isDragging ? 'is-dragging' : ''
      } ${isKeyboardGrabbed ? 'is-kb-grabbed' : ''}`}
      data-rank={index}
      data-slot-id={todo.id}
      style={slotStyle}
    >
      <div
        ref={cardRef}
        data-id={todo.id}
        tabIndex={-1}
        className={`todo-item ${isEditing ? 'is-editing' : ''} ${
          todo.pinned ? 'is-pinned' : ''
        } ${isFocused ? 'is-focused' : ''} ${isSelected ? 'is-selected' : ''} ${
          isUnread ? 'is-unread' : ''
        } ${isCompleting ? 'is-completing' : ''} ${isUndoing ? 'is-undoing' : ''} ${
          isDeleting ? 'is-deleting' : ''
        } ${isDragging ? 'is-dragging' : ''} ${isKeyboardGrabbed ? 'is-kb-grabbed' : ''}`}
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
        onPointerLeave={resetPointerResponse}
        onClick={(e) => {
          if (isDeckStacked && !(e.target as HTMLElement).closest('button, input, label')) {
            onExpandDeck();
          }
        }}
      >
        <div ref={surfaceRef} className="todo-wipe-surface">
          <div className="todo-row">
            {canReorder && (
              <button
                className={`drag-handle ${isKeyboardGrabbed ? 'is-grabbed' : ''}`}
                type="button"
                aria-label={`拖拽调整「${todo.title}」顺序`}
                aria-pressed={isKeyboardGrabbed}
                title="按住拖动排序 · 键盘 Space 抓取后 ↑/↓ 调整"
                disabled={isBusy || isDeckStacked || isEditing}
                tabIndex={isDeckStacked || isEditing ? -1 : 0}
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => onDragHandlePointerDown(e, todo, index)}
                onKeyDown={(e) => onDragHandleKeyDown(e, todo, index)}
                onBlur={(e) => onDragHandleBlur(e, todo.id)}
              >
                <IconGrip size={12} />
              </button>
            )}

            <label
              className="cb-slot"
              aria-label={`完成：${todo.title}`}
              onClick={(e) => e.stopPropagation()}
            >
              <input
                className="cb-input"
                type="checkbox"
                checked={isCompleting}
                disabled={isBusy || (isDeckStacked && !isTopCard)}
                onChange={() => {
                  if (!isBusy) onComplete(todo);
                }}
              />
            </label>

            <div
              className="todo-main"
              title={
                isDeckStacked
                  ? '移入或点击展开待办列表'
                  : isEditing
                    ? '再次点击保存并收起详情'
                    : '点击展开编辑与备注'
              }
              onClick={(e) => {
                e.stopPropagation();
                handleCardBodyClick();
              }}
            >
              <span className="todo-title">{todo.title}</span>
              {todo.note && (
                <span className="todo-note-ico" title={todo.note}>
                  <IconNote size={12} />
                </span>
              )}
            </div>

            <div className="todo-right" onClick={(e) => e.stopPropagation()}>
              <div className="todo-passive-meta">
                {showProjectChip && todo.project && (
                  <span className="proj-chip">{todo.project}</span>
                )}
                {todo.pinned && (
                  <span className="pin-static" title="已置顶">
                    <IconPin size={12} filled />
                  </span>
                )}
              </div>
              <div className="todo-hover-actions">
                <button
                  className={`icon-btn pin-btn ${todo.pinned ? 'is-active' : ''}`}
                  type="button"
                  title={todo.pinned ? '取消置顶 (P)' : '置顶到最前 (P)'}
                  aria-label={todo.pinned ? '取消置顶' : '置顶'}
                  aria-pressed={todo.pinned}
                  disabled={isBusy}
                  onClick={() => onTogglePin(todo)}
                >
                  <IconPin size={13} filled={todo.pinned} />
                </button>
                <button
                  className="icon-btn danger"
                  type="button"
                  title="删除"
                  aria-label="删除"
                  disabled={isBusy}
                  onClick={() => onDelete(todo)}
                >
                  <IconTrash size={13} />
                </button>
              </div>
            </div>
          </div>

          {canReorder && (
            <div className="reorder-kb-hint" aria-hidden="true">
              {isKeyboardGrabbed ? '↑/↓ 调整位置 · Space 放下 · Esc 取消' : 'Space 抓取排序'}
            </div>
          )}

          <div className="inline-editor" aria-hidden={!isEditing} inert={!isEditing}>
            <div
              className="inline-editor-inner"
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  onSaveEdit();
                }
              }}
            >
              <div className="inline-card">
                <input
                  ref={isEditing ? editTitleRef : undefined}
                  className="inline-input"
                  value={editTitle}
                  onChange={(e) => onEditTitleChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isImeComposing(e)) {
                      e.preventDefault();
                      onSaveEdit();
                    }
                  }}
                  placeholder="待办标题"
                  aria-label="编辑标题"
                />
                <textarea
                  className="inline-textarea"
                  value={editNote}
                  onChange={(e) => onEditNoteChange(e.target.value)}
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
                          onEditProjectChange(editProject === p.name ? '' : p.name)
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
                      onChange={(e) => onEditProjectChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !isImeComposing(e)) {
                          e.preventDefault();
                          onSaveEdit();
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
                      onClick={onCancelEdit}
                    >
                      取消
                    </button>
                    <button
                      className="btn btn-brand btn-sm"
                      type="button"
                      onClick={onSaveEdit}
                    >
                      保存
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            ref={veilRef}
            className="todo-gray-veil"
            data-tone={isDeleting ? 'delete' : isUndoing ? undoDirection : 'complete'}
            aria-hidden="true"
          >
            <div ref={checkStageRef} className="todo-check-stage">
              <svg className="todo-big-check" viewBox="0 0 42 30">
                <path ref={pathRef} className="todo-big-check-path" d={BIG_CHECK_PATH} />
              </svg>
              <svg className="todo-delete-mark" viewBox="0 0 28 28">
                <path d="M8 8L20 20M20 8L8 20" />
              </svg>
              <span ref={sparkRef} className="todo-ink-spark" />
            </div>
          </div>
        </div>

        <canvas ref={canvasRef} className="todo-fx-canvas" aria-hidden="true" />
      </div>
    </div>
  );
}

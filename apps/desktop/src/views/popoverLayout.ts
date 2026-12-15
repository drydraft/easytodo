export const TODO_CARD_HEIGHT = 44;
export const TODO_CARD_GAP = 8;
export const TODO_CARD_STRIDE = TODO_CARD_HEIGHT + TODO_CARD_GAP;
export const STACK_PEEK_OFFSETS = [0, 8, 15] as const;
export const STACK_ANTICIPATION_OFFSETS = [0, 11, 20] as const;

export function getStackedBottomPeek(count: number): number {
  if (count <= 1) return 0;
  const depth = Math.min(count, 3);
  return STACK_PEEK_OFFSETS[depth - 1];
}

export function getStackedDeckHeight(count: number): number {
  if (count <= 0) return 0;
  return TODO_CARD_HEIGHT + getStackedBottomPeek(count);
}

/**
 * Compute downward-tucked card stack geometry with `transform-origin: top center`.
 * Rank 0 stays anchored at Row 1 (`y = 0`, `scale = 1`) right beneath Quick-Add/Filter,
 * while subsequent cards peek smoothly beneath Card 0's bottom edge (`+8px`, `+15px`)
 * so expanding and collapsing always move monotonically along the same vertical axis.
 */
export function getStackedSlotGeometry(index: number, isPeeking: boolean) {
  const stackDepth = Math.min(index, 2);
  const scale = index === 0 ? 1 : index === 1 ? 0.945 : index === 2 ? 0.89 : 0.85;
  const stackScale =
    isPeeking && index > 0 && index <= 2 ? Number((scale + 0.012).toFixed(3)) : scale;
  const peekDown =
    index === 0
      ? 0
      : isPeeking
        ? STACK_ANTICIPATION_OFFSETS[stackDepth]
        : STACK_PEEK_OFFSETS[stackDepth];
  const visualBottom = TODO_CARD_HEIGHT + peekDown;
  const visualTop = visualBottom - TODO_CARD_HEIGHT * stackScale;
  const translateY = Number((visualTop - index * TODO_CARD_STRIDE).toFixed(2));
  const stackOpacity = index === 0 ? 1 : index === 1 ? 0.96 : index === 2 ? 0.84 : 0;
  return {
    visualTop: Number(visualTop.toFixed(2)),
    visualBottom: Number(visualBottom.toFixed(2)),
    translateY,
    scale: stackScale,
    opacity: stackOpacity,
  };
}

interface ExpandedStage {
  locked: number | null;
  natural: number;
  max: number;
  openCount: number;
  allowGrow: boolean;
  allowShrink?: boolean;
}

export function pruneHiddenUndos<T>(
  undos: Map<string, T>,
  open: { id: string }[],
  visible: { id: string }[],
) {
  // A filtered-out card cannot finish its animation. Keep ids still waiting
  // for their first post-restore snapshot.
  let next = undos;
  for (const id of undos.keys()) {
    if (open.some((t) => t.id === id) && !visible.some((t) => t.id === id)) {
      if (next === undos) next = new Map(undos);
      next.delete(id);
    }
  }
  return next;
}

export function expandedStageHeight({
  locked,
  natural,
  max,
  openCount,
  allowGrow,
  allowShrink = false,
}: ExpandedStage) {
  // The empty message can be taller than a single card. Keep that extra
  // height temporary so restoring the card returns to the previous size.
  if (openCount === 0) {
    const cappedLocked =
      allowShrink && locked !== null ? Math.min(locked, natural) : (locked ?? 0);
    return {
      height: Math.min(max, allowShrink ? natural : Math.max(cappedLocked, natural)),
      locked: allowShrink && locked !== null ? Math.min(locked, Math.min(max, natural)) : locked,
    };
  }
  const height = Math.min(
    max,
    allowShrink
      ? allowGrow
        ? Math.max(locked ?? 0, natural)
        : natural
      : allowGrow
        ? Math.max(locked ?? 0, natural)
        : (locked ?? natural),
  );
  return { height, locked: height };
}

export function projectSuggestStageFloor(count: number, filterBarHeight: number): number {
  if (count <= 0) return 0;
  // 4px gap below quick-add + 10px container padding/border + 22px header + 29px per row + 7px clearance
  const needed = 43 + count * 29;
  return Math.max(0, needed - filterBarHeight);
}

/**
 * Insert a newly created todo at its exact SQLite sort position:
 * `ORDER BY pinned DESC, sort_order ASC, created_at DESC` puts unpinned creations
 * right after any pinned items (and pinned creations at index 0).
 */
export function insertTodoInSortOrder<T extends { pinned: boolean }>(list: readonly T[], todo: T): T[] {
  if (todo.pinned) {
    return [todo, ...list];
  }
  const firstUnpinned = list.findIndex((item) => !item.pinned);
  if (firstUnpinned === -1) {
    return [...list, todo];
  }
  return [...list.slice(0, firstUnpinned), todo, ...list.slice(firstUnpinned)];
}

export function filterOpenTodos<T extends { id: string; project: string | null }>(
  open: readonly T[],
  filter: string,
  featuredTodoId: string | null,
): T[] {
  const filtered = open.filter((t) => {
    if (filter === '__all__') return true;
    if (filter === '__none__') return !t.project;
    return t.project === filter;
  });
  if (!featuredTodoId) return filtered;
  const idx = filtered.findIndex((t) => t.id === featuredTodoId);
  if (idx <= 0) return filtered;
  return [filtered[idx], ...filtered.slice(0, idx), ...filtered.slice(idx + 1)];
}

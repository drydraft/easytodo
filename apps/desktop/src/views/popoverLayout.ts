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

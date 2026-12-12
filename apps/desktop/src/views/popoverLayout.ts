interface ExpandedStage {
  locked: number | null;
  natural: number;
  max: number;
  openCount: number;
  allowGrow: boolean;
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

export function expandedStageHeight({ locked, natural, max, openCount, allowGrow }: ExpandedStage) {
  // The empty message can be taller than a single card. Keep that extra
  // height temporary so restoring the card returns to the previous size.
  if (openCount === 0) {
    return { height: Math.min(max, Math.max(locked ?? 0, natural)), locked };
  }
  const height = Math.min(max, allowGrow ? Math.max(locked ?? 0, natural) : locked ?? natural);
  return { height, locked: height };
}

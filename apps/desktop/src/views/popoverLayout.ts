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

export interface DeckWaveDelay {
  slotDelayMs: number;
  rowDelayMs: number;
}

export interface ExpandedProximitySlot {
  y: number;
  scale: number;
  proximity: number;
}

/**
 * Resolve the continuous card-index origin (`[0, min(count - 1, 4)]`) from the pointer's
 * vertical position over the compact deck so expand waves radiate smoothly up and down
 * from where the user's mouse entered.
 */
export function resolveWaveOriginRank(
  pointerClientY: number | null,
  deckRect: { top: number; height: number } | null,
  count: number,
): number {
  if (count <= 1 || pointerClientY === null || !deckRect || deckRect.height <= 0) {
    return 0;
  }
  const norm = Math.max(0, Math.min(1, (pointerClientY - deckRect.top) / deckRect.height));
  return Number((norm * Math.min(count - 1, 4)).toFixed(3));
}

/**
 * Compute staggered per-card CSS transition delays for pointer-origin expand waves
 * and clean bottom-to-top fan-folding collapse waves.
 */
export function getDeckWaveDelays(
  count: number,
  originRank: number,
  mode: 'expand' | 'collapse',
  reducedMotion = false,
): DeckWaveDelay[] {
  if (count <= 0) return [];
  if (count === 1) {
    return [{ slotDelayMs: 0, rowDelayMs: 0 }];
  }

  const maxOrigin = Math.max(0, count - 1);
  const clampedOrigin = Math.max(0, Math.min(maxOrigin, originRank));

  if (mode === 'expand') {
    const maxCap = reducedMotion ? 80 : 115;
    const rowLag = reducedMotion ? 16 : 24;
    return Array.from({ length: count }, (_, i) => {
      const dist = Math.abs(i - clampedOrigin);
      const slotDelayMs = Math.round(maxCap * (1 - Math.exp(-dist * 0.36)));
      return {
        slotDelayMs,
        rowDelayMs: slotDelayMs + rowLag,
      };
    });
  }

  // Collapse tucks lower-zIndex cards from bottom upward so cards never cross in front
  const maxCollapseCap = reducedMotion ? 56 : 84;
  return Array.from({ length: count }, (_, i) => {
    const fromBottom = maxOrigin - i;
    const slotDelayMs = Math.round(maxCollapseCap * (1 - Math.exp(-fromBottom * 0.38)));
    return {
      slotDelayMs,
      rowDelayMs: 0,
    };
  });
}

/**
 * Compute gentle compositor-only cursor-proximity offsets for the fully expanded card list:
 * the hovered card holds `y = 0` with subtle forward scale (`1.011`), while cards immediately
 * above and below part smoothly (`±2px`) without changing total deck height or clipping text.
 * Under `reducedMotion`, motion amplitude is softened cleanly without disappearing on Windows.
 */
export function getExpandedProximityOffsets(
  count: number,
  focalIndex: number | null,
  strength = 1,
  reducedMotion = false,
): ExpandedProximitySlot[] {
  if (count <= 0) return [];
  const k = Math.max(0, Math.min(1, strength));
  if (focalIndex === null || k <= 0.001) {
    return Array.from({ length: count }, () => ({ y: 0, scale: 1, proximity: 0 }));
  }

  const f = Math.max(0, Math.min(count - 1, focalIndex));
  const sigma = 1.35;
  const amp = reducedMotion ? 0.52 : 1;

  return Array.from({ length: count }, (_, i) => {
    const signed = i - f;
    const absDist = Math.abs(signed);
    const focus = Math.exp(-0.5 * (absDist / sigma) ** 2);
    const scaleDelta = (-0.005 + 0.016 * focus) * k * amp;
    const scale = Number((1 + scaleDelta).toFixed(4));

    let y = 0;
    if (absDist > 0.001) {
      const dir = signed > 0 ? 1 : -1;
      const ramp = Math.sin(Math.min(1, absDist / 1.05) * (Math.PI / 2));
      const tail = Math.exp(-0.5 * (Math.max(0, absDist - 0.85) / 1.25) ** 2);
      y = Number((dir * 2.1 * ramp * tail * k * amp).toFixed(2));
    }

    return {
      y,
      scale,
      proximity: Number((focus * k).toFixed(4)),
    };
  });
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

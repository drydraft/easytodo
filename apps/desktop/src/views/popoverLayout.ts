import { rustAnim, wasmF32View } from '../utils/rustAnim.ts';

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
 * Compute downward-tucked card stack geometry via Rust WASM (`crates/easytodo-anim`).
 */
export function getStackedSlotGeometry(index: number, isPeeking: boolean) {
  const ptr = rustAnim.query_stacked_slot_geom(index, isPeeking ? 1 : 0);
  const v = wasmF32View(ptr, 5);
  return {
    visualTop: Number(v[0].toFixed(2)),
    visualBottom: Number(v[1].toFixed(2)),
    translateY: Number(v[2].toFixed(2)),
    scale: Number(v[3].toFixed(3)),
    opacity: Number(v[4].toFixed(2)),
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
 * Resolve continuous card-index origin via Rust WASM (`crates/easytodo-anim`).
 */
export function resolveWaveOriginRank(
  pointerClientY: number | null,
  deckRect: { top: number; height: number } | null,
  count: number,
): number {
  const hasPtr = pointerClientY !== null && deckRect !== null && deckRect.height > 0;
  const rank = rustAnim.query_wave_origin_rank(
    hasPtr ? 1 : 0,
    pointerClientY ?? 0,
    deckRect?.top ?? 0,
    deckRect?.height ?? 0,
    count,
  );
  return Number(rank.toFixed(3));
}

/**
 * Compute staggered per-card wave delays via Rust WASM (`crates/easytodo-anim`).
 */
export function getDeckWaveDelays(
  count: number,
  originRank: number,
  mode: 'expand' | 'collapse',
  reducedMotion = false,
): DeckWaveDelay[] {
  if (count <= 0) return [];
  const ptr = rustAnim.query_deck_wave_delays(
    count,
    originRank,
    mode === 'expand' ? 1 : 0,
    reducedMotion ? 1 : 0,
  );
  const buf = wasmF32View(ptr, count * 2);
  const out: DeckWaveDelay[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = {
      slotDelayMs: Math.round(buf[i * 2]),
      rowDelayMs: Math.round(buf[i * 2 + 1]),
    };
  }
  return out;
}

/**
 * Compute expanded cursor-proximity offsets via Rust WASM (`crates/easytodo-anim`).
 */
export function getExpandedProximityOffsets(
  count: number,
  focalIndex: number | null,
  strength = 1,
  reducedMotion = false,
): ExpandedProximitySlot[] {
  if (count <= 0) return [];
  const ptr = rustAnim.query_expanded_proximity(
    count,
    focalIndex !== null ? 1 : 0,
    focalIndex ?? 0,
    strength,
    reducedMotion ? 1 : 0,
  );
  const buf = wasmF32View(ptr, count * 3);
  const out: ExpandedProximitySlot[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = {
      y: Number(buf[i * 3].toFixed(2)),
      scale: Number(buf[i * 3 + 1].toFixed(4)),
      proximity: Number(buf[i * 3 + 2].toFixed(4)),
    };
  }
  return out;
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
  const needed = 43 + count * 29;
  return Math.max(0, needed - filterBarHeight);
}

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

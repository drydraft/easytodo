import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expandedStageHeight,
  filterOpenTodos,
  getDeckWaveDelays,
  getExpandedProximityOffsets,
  getStackedDeckHeight,
  getStackedSlotGeometry,
  insertTodoInSortOrder,
  projectSuggestStageFloor,
  pruneHiddenUndos,
  resolveWaveOriginRank,
} from '../src/views/popoverLayout.ts';
import { playTodoCardChoreography } from '../src/utils/halftoneWave.ts';

const single = { locked: 76, natural: 139, max: 418, openCount: 0, allowGrow: false };

test('filtered-out restores release the hover lock without cancelling visible or pending restores', () => {
  const open = [{ id: 'first' }, { id: 'second' }];
  for (const kind of ['delete', 'complete']) {
    const undos = new Map([['first', kind], ['second', kind], ['pending', kind]]);
    const remaining = pruneHiddenUndos(undos, open, [open[1]]);
    assert.deepEqual([...remaining.keys()], ['second', 'pending']);
    assert.equal(pruneHiddenUndos(remaining, open, [open[1]]), remaining);
  }
});

test('removing the last task grows a locked one-card stage to the measured empty state', () => {
  assert.equal(expandedStageHeight(single).height, 139);
  assert.equal(expandedStageHeight({ ...single, natural: 245 }).height, 245);
  assert.equal(expandedStageHeight({ ...single, natural: 520 }).height, 418);
});

test('undo returns to the one-card height without inheriting the temporary empty height', () => {
  const empty = expandedStageHeight(single);
  const restored = expandedStageHeight({
    ...single, locked: empty.locked, openCount: 1, natural: 76, allowGrow: true,
  });
  assert.equal(empty.locked, 76);
  assert.equal(restored.height, 76);
});

test('the expanded stage still holds the pointer target when tasks remain or content shrinks', () => {
  assert.equal(expandedStageHeight({ ...single, openCount: 2 }).height, 76);
  assert.equal(expandedStageHeight({ ...single, locked: 260 }).height, 260);
  assert.equal(expandedStageHeight({ ...single, openCount: 2, allowGrow: true }).height, 139);
});

test('deleting items shrinks locked height to fit remaining cards cleanly', () => {
  const fourCards = expandedStageHeight({ locked: null, natural: 232, max: 383, openCount: 4, allowGrow: false });
  assert.equal(fourCards.locked, 232);
  const afterDelete = expandedStageHeight({
    locked: fourCards.locked,
    natural: 180,
    max: 383,
    openCount: 3,
    allowGrow: false,
    allowShrink: true,
  });
  assert.equal(afterDelete.height, 180);
  assert.equal(afterDelete.locked, 180);
  // Deleting down to 0 fits empty hero cleanly without retaining old 4-card height
  const emptyAfterDeletes = expandedStageHeight({
    locked: fourCards.locked,
    natural: 148,
    max: 383,
    openCount: 0,
    allowGrow: false,
    allowShrink: true,
  });
  assert.equal(emptyAfterDeletes.height, 148);
  assert.equal(emptyAfterDeletes.locked, 148);
});

test('inline editing and filtered empty states never pollute the locked base height', () => {
  const base = expandedStageHeight({ locked: null, natural: 128, max: 383, openCount: 2, allowGrow: false });
  assert.equal(base.locked, 128);
  // Collapsing inline details returns to 128 because baseNaturalH excludes the open editor
  const afterClose = expandedStageHeight({ locked: base.locked, natural: 128, max: 383, openCount: 2, allowGrow: false });
  assert.equal(afterClose.height, 128);
  // Empty filtered tab grows temporarily without overwriting locked base height
  const filteredEmpty = expandedStageHeight({ locked: base.locked, natural: 133, max: 383, openCount: 0, allowGrow: false });
  assert.equal(filteredEmpty.height, 133);
  assert.equal(filteredEmpty.locked, 128);
});

test('projectSuggestStageFloor sizes #project dropdown cleanly without inflating 1-2 project panels', () => {
  assert.equal(projectSuggestStageFloor(0, 34), 0);
  assert.equal(projectSuggestStageFloor(1, 34), 38);
  assert.equal(projectSuggestStageFloor(2, 34), 67);
  assert.equal(projectSuggestStageFloor(5, 34), 154);
  assert.equal(projectSuggestStageFloor(5, 0), 188);
});

test('insertTodoInSortOrder lands unpinned new items directly after pinned cards', () => {
  const open = [
    { id: 'p1', pinned: true, project: 'a' },
    { id: 'p2', pinned: true, project: 'b' },
    { id: 'u1', pinned: false, project: 'a' },
  ];
  const created = { id: 'new', pinned: false, project: 'b' };
  const next = insertTodoInSortOrder(open, created);
  assert.deepEqual(next.map((t) => t.id), ['p1', 'p2', 'new', 'u1']);
  // Filtered view reflects exact visible target index after pinned items in that project
  assert.deepEqual(filterOpenTodos(next, 'b', null).map((t) => t.id), ['p2', 'new']);
  assert.deepEqual(filterOpenTodos(next, '__all__', null).map((t) => t.id), ['p1', 'p2', 'new', 'u1']);
});

function playCard(t, direction, reduced = false) {
  let frame;
  let finished = 0;
  globalThis.window = { matchMedia: () => ({ matches: reduced }) };
  globalThis.requestAnimationFrame = (step) => { frame = step; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = undefined; };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const cardEl = { style: {}, getBoundingClientRect: () => ({ width: 350, height: 44 }) };
  const surfaceEl = { style: {} };
  const veilEl = { style: {}, dataset: {} };
  const pathEl = {
    style: {}, getTotalLength: () => 50,
    getPointAtLength: () => ({ x: 15, y: 12 }),
  };
  const cancel = playTodoCardChoreography({
    cardEl, surfaceEl, veilEl, pathEl, direction,
    checkStageEl: { style: {} }, sparkEl: { style: {} },
    canvasEl: { getContext: () => null },
    onDone: () => { finished++; },
  });
  const start = performance.now();
  return {
    card: cardEl.style, surface: surfaceEl.style, path: pathEl.style, veil: veilEl.style, cancel,
    tick: (ms) => { frame(start + ms); return finished; },
  };
}

test('downward stack keeps card 0 anchored at top and preserves monotonic downward order', () => {
  assert.equal(getStackedDeckHeight(0), 0);
  assert.equal(getStackedDeckHeight(1), 44);
  assert.equal(getStackedDeckHeight(2), 52);
  assert.equal(getStackedDeckHeight(3), 59);
  assert.equal(getStackedDeckHeight(6), 59);

  for (const peeking of [false, true]) {
    const s0 = getStackedSlotGeometry(0, peeking);
    const s1 = getStackedSlotGeometry(1, peeking);
    const s2 = getStackedSlotGeometry(2, peeking);
    const s3 = getStackedSlotGeometry(3, peeking);
    assert.equal(s0.translateY, 0);
    assert.equal(s0.scale, 1);
    assert.equal(s0.visualTop, 0);
    assert.ok(s0.visualTop < s1.visualTop && s1.visualTop < s2.visualTop);
    assert.ok(s0.visualBottom < s1.visualBottom && s1.visualBottom < s2.visualBottom);
    assert.equal(s3.opacity, 0);
    assert.equal(s3.visualBottom, s2.visualBottom);
  }
});

test('pointer-origin wave delays radiate symmetrically up and down on expand and tuck bottom-up on collapse', () => {
  assert.equal(resolveWaveOriginRank(null, { top: 100, height: 59 }, 6), 0);
  assert.equal(resolveWaveOriginRank(100, { top: 100, height: 59 }, 6), 0);
  assert.equal(resolveWaveOriginRank(159, { top: 100, height: 59 }, 6), 4);
  const midOrigin = resolveWaveOriginRank(129.5, { top: 100, height: 59 }, 6);
  assert.equal(midOrigin, 2);

  // Bidirectional expand wave radiates outward from origin index 2
  const expandMid = getDeckWaveDelays(6, midOrigin, 'expand');
  assert.equal(expandMid[2].slotDelayMs, 0);
  assert.equal(expandMid[1].slotDelayMs, expandMid[3].slotDelayMs);
  assert.ok(expandMid[1].slotDelayMs > 0);
  assert.ok(expandMid[0].slotDelayMs > expandMid[1].slotDelayMs);
  assert.ok(expandMid[4].slotDelayMs > expandMid[3].slotDelayMs);
  assert.ok(expandMid[5].slotDelayMs > expandMid[4].slotDelayMs);
  assert.ok(expandMid[2].rowDelayMs > expandMid[2].slotDelayMs);

  // Collapse folds monotonically from bottom card up so trailing cards never cross front cards
  const collapse = getDeckWaveDelays(5, 0, 'collapse');
  assert.equal(collapse[4].slotDelayMs, 0);
  assert.ok(collapse[3].slotDelayMs > collapse[4].slotDelayMs);
  assert.ok(collapse[0].slotDelayMs > collapse[1].slotDelayMs);
  for (const row of collapse) assert.equal(row.rowDelayMs, 0);

  // Reduced motion dampens wave delays gently without zeroing the directional wave
  const reduced = getDeckWaveDelays(6, 2, 'expand', true);
  assert.equal(reduced[2].slotDelayMs, 0);
  assert.ok(reduced[0].slotDelayMs > 0 && reduced[0].slotDelayMs < expandMid[0].slotDelayMs);
  assert.ok(reduced[2].rowDelayMs > reduced[2].slotDelayMs);
});

test('expanded proximity wave anchors hovered row at y=0 and gently parts neighbors above and below', () => {
  const slots = getExpandedProximityOffsets(5, 2, 1, false);
  assert.equal(slots.length, 5);
  assert.equal(slots[2].y, 0);
  assert.ok(slots[2].scale > 1.008 && slots[2].scale <= 1.015);
  assert.ok(slots[0].y < 0 && slots[1].y < 0);
  assert.ok(slots[3].y > 0 && slots[4].y > 0);
  assert.ok(Math.abs(slots[1].y + slots[3].y) < 0.01);

  const reduced = getExpandedProximityOffsets(5, 2, 1, true);
  assert.equal(reduced[2].y, 0);
  assert.ok(reduced[2].scale > 1 && reduced[2].scale < slots[2].scale);
  assert.ok(Math.abs(reduced[1].y) > 0 && Math.abs(reduced[1].y) < Math.abs(slots[1].y));
});

test('undo delete reveals the card from the left, without drawing a completion check', (t) => {
  const fx = playCard(t, 'restore-delete');
  assert.equal(fx.surface.opacity, '0');
  assert.equal(fx.tick(190), 0);
  assert.match(fx.surface.maskImage, /#000.*transparent/);
  assert.equal(fx.path.strokeDashoffset, undefined);
  assert.equal(fx.tick(650), 1);
  assert.equal(fx.surface.maskImage, '');
  assert.equal(fx.card.transform, '');
});

test('reduced motion keeps the restore wipe stationary and cancellation clears it', (t) => {
  const fx = playCard(t, 'restore-delete', true);
  fx.tick(190);
  assert.equal(fx.card.transform, 'none');
  assert.match(fx.surface.maskImage, /#000.*transparent/);
  fx.cancel();
  assert.equal(fx.surface.opacity, '');
  assert.equal(fx.surface.maskImage, '');
  assert.equal(fx.veil.opacity, '0');
});

test('undo completion still reveals from the right and retracts the check', (t) => {
  const fx = playCard(t, 'undo');
  fx.tick(190);
  assert.match(fx.surface.maskImage, /transparent.*#000/);
  assert.equal(fx.tick(650), 0);
  assert.ok(Number(fx.path.strokeDashoffset) > 0);
  assert.equal(fx.tick(1000), 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { expandedStageHeight, pruneHiddenUndos } from '../src/views/popoverLayout.ts';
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

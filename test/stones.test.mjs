// The stones every cairn in Cairn is drawn with (hub/ui/lib/stones.mjs): seeded, rounded, stacked upwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cairn, stone, seeded, groundShadow } from '../hub/ui/lib/stones.mjs';

test('a stone is a rounded closed outline with a lit face and a shaded lip, the same for the same seed', () => {
  const a = stone(seeded('day-1'), { cx: 50, cy: 40, w: 48, h: 14 });
  assert.match(a.body, /^M[\d. C-]+Z$/, 'curves only: no corners');
  assert.ok(a.face.startsWith('M') && a.edge.startsWith('M'));
  assert.ok(a.top < 40 && a.bottom > 40, 'the outline spans its centre');
  assert.deepEqual(a, stone(seeded('day-1'), { cx: 50, cy: 40, w: 48, h: 14 }));
  assert.notDeepEqual(a.body, stone(seeded('day-2'), { cx: 50, cy: 40, w: 48, h: 14 }).body);
});

test('a cairn stacks its stones upwards from the ground, and a tall pile stays within its height', () => {
  const pile = cairn('2026-12-15', 5, { cx: 40, base: 100, w: 48, h: 16 });
  assert.equal(pile.length, 5);
  for (let k = 1; k < pile.length; k += 1) assert.ok(pile[k].top < pile[k - 1].top, `stone ${k} sits above stone ${k - 1}`);
  assert.ok(pile[0].bottom <= 101, 'the base stone stands on the ground');
  const tall = cairn('busy-day', 8, { cx: 40, base: 200, w: 48, h: 17, maxHeight: 112 });
  assert.ok(200 - Math.min(...tall.map((s) => s.top)) <= 112 * 1.15, 'eight stones fit the height they are given');
  assert.deepEqual(cairn('x', 0), []);
  assert.match(groundShadow(40, 100, 48), /^M.*Z$/);
});

// Two world-class touches from the night critique: the team map lights a stone's trail on hover/focus,
// and Improvements sets a stone on your cairn for each accepted improvement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('team map: trailPath runs from the coordinator to the stone and gives the halfway point for the label', async () => {
  const { trailPath, graphLayout } = await import('../hub/ui/components/team-graph.mjs');
  const [n] = graphLayout([{ name: 'qa', label: 'QA', tier: 'standard', usage: { dispatches: 3 } }]);
  const { d, mid } = trailPath(n);
  assert.match(d, /^M480 88 C /);
  assert.ok(d.endsWith(`${n.x} ${n.y - n.r * 0.8}`));
  assert.ok(mid[1] > 88 && mid[1] < n.y, 'the label sits between the coordinator and the stone');
});

test('team map: hover and focus light one trail and dim the rest (CSS keyed by classes, no inline style)', () => {
  const src = readFileSync(new URL('../hub/ui/components/team-graph.mjs', import.meta.url), 'utf8');
  for (const h of ['onPointerEnter', 'onPointerLeave', 'onFocus', 'onBlur']) assert.ok(src.includes(h), h);
  assert.ok(!/style=/.test(src));
  const css = readFileSync(new URL('../hub/ui/styles/screens/team.css', import.meta.url), 'utf8');
  assert.match(css, /\.tg\.has-hot \.tg-trail:not\(\.is-hot\)/);
  assert.match(css, /\.tg-trail\.is-hot \{ stroke: var\(--accent\)/);
});

test('improvements: cairnTally caps the cairn at four stones and words the count', async () => {
  const { cairnTally } = await import('../hub/ui/components/im-cairn.mjs');
  assert.deepEqual(cairnTally(0), { stones: 0, label: 'None accepted yet' });
  assert.deepEqual(cairnTally(1), { stones: 1, label: '1 improvement accepted' });
  assert.equal(cairnTally(9).stones, 4);
  assert.equal(cairnTally(9).label, '9 improvements accepted');
});

test('improvements: the dropped stone uses the settle curve and stays still under reduced motion', () => {
  const css = readFileSync(new URL('../hub/ui/styles/screens/improvements.css', import.meta.url), 'utf8');
  assert.match(css, /\.im-stone\.is-dropping \{ animation: im-stone-drop var\(--dur-settle\) var\(--ease-settle\)/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.im-stone\.is-dropping \{ animation: none; \}/);
});

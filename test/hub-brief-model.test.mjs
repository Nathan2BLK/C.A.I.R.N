// Today brief and "What your brain saved" view models (hub/ui/lib/model-brief.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { briefModel, briefText, savingsModel, savedReadout, BRIEF_ORDER, BRIEF_ROUTE } from '../hub/ui/lib/model-brief.mjs';

const mock = (p) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${p}`, import.meta.url), 'utf8').replace(/"@[a-z]+\([^)]*\)"/g, '"2026-12-14T08:00:00.000Z"'));

test('briefModel: nine rows in the server order, glyph per status, a screen for each', () => {
  const b = briefModel(mock('brief.json').data);
  assert.deepEqual(b.rows.map((r) => r.id), BRIEF_ORDER);
  assert.equal(b.status, 'attention');
  assert.deepEqual(b.counts, { ok: 5, attention: 3, none: 1 });
  for (const r of b.rows) {
    assert.ok(BRIEF_ROUTE[r.id], r.id);
    assert.equal(r.kind, { ok: 'ok', attention: 'needs', none: 'pending' }[r.status]);
    assert.ok(r.command.startsWith('cairn '));
  }
  assert.equal(b.rows.find((r) => r.id === 'proposals').route, 'improvements');
  assert.equal(b.rows.find((r) => r.id === 'maintenance').routeId, 'background');
  assert.match(b.headline, /^Setup, Proposals and Checks need a look\.$/);
});

test('briefModel: first run reads as no data, with the reason and no "No data:" prefix', () => {
  const b = briefModel(mock('firstrun/brief.json').data);
  assert.equal(b.rows.length, 9);
  const base = b.rows.find((r) => r.id === 'baseline');
  assert.equal(base.kind, 'pending');
  assert.equal(base.text, 'No baseline report saved yet.');
  assert.equal(b.status, 'attention');
});

test('briefModel: old "jobs" id, unknown status, all ok, missing data', () => {
  assert.equal(briefModel(null), null);
  assert.equal(briefModel({}), null);
  const b = briefModel({ sections: [{ id: 'jobs', title: 'Background jobs', status: 'weird', text: 'x' }, { id: 'setup', status: 'ok', text: 'Healthy.' }] });
  assert.deepEqual(b.rows.map((r) => r.id), ['setup', 'maintenance']);
  assert.equal(b.rows[1].status, 'none');
  assert.equal(b.status, 'ok');
  assert.equal(b.headline, '1 source on track, 1 without data yet.');
  assert.equal(briefText('No data: '), 'No data yet.');
});

test('savingsModel: an estimate in brain tokens, with method and the unmeasured part', () => {
  const s = savingsModel(mock('usage-savings.json').data, { requestedDays: 30 });
  assert.equal(s.state, 'ok');
  assert.equal(s.avoided, 175000);
  assert.equal(s.ratio, 5.8);
  assert.equal(s.notMeasurable, 12);
  assert.ok(s.share > 0.17 && s.share < 0.18);
  assert.match(s.method, /^Estimate:/);
  assert.equal(savedReadout(s), '≈175k tokens saved in 30 days');
});

test('savingsModel: no ledger, quiet window, nothing measurable', () => {
  const none = savingsModel(mock('firstrun/usage-savings.json').data);
  assert.equal(none.state, 'none');
  assert.equal(savedReadout(none), null);
  assert.equal(savingsModel(null).state, 'none');
  assert.equal(savingsModel({ exists: true, days: 7, questions: 0 }).state, 'quiet');
  const un = savingsModel({ exists: true, days: 7, questions: 4, measured: { questions: 0 }, notMeasurable: { questions: 4, reason: 'old rows' } });
  assert.equal(un.state, 'unmeasured');
  assert.match(un.line, /old rows/);
  assert.equal(savedReadout(un), null);
});

test('Home and Usage wire the brief and the savings; presets lead with the brief band', () => {
  const home = readFileSync(new URL('../hub/ui/screens/home.mjs', import.meta.url), 'utf8');
  assert.match(home, /useResource\('\/api\/brief'/);
  assert.match(home, /showCommands && r\.command/);
  const usage = readFileSync(new URL('../hub/ui/screens/usage.mjs', import.meta.url), 'utf8');
  assert.match(usage, /\/api\/usage\/savings\?days=\$\{days\}/);
  const settings = readFileSync(new URL('../hub/ui/lib/settings.mjs', import.meta.url), 'utf8');
  assert.match(settings, /brief: \{ title: 'Today’s brief', defaultSize: 'l', band: true \}/);
});

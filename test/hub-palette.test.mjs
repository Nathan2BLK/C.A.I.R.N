// Command palette logic (hub/ui/lib/model-palette.mjs) and the shortcuts registry (lib/shortcuts.mjs).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  parseQuery, fuzzyMatch, highlightParts, termParts, rankItems, groupItems, pushRecent, readRecent, searchAllModel, noteId, RECENT_MAX,
} from '../hub/ui/lib/model-palette.mjs';
import { SHORTCUTS, keyCaps, shortcutRows } from '../hub/ui/lib/shortcuts.mjs';
import { ROUTES } from '../hub/ui/lib/router.mjs';

const ui = join(import.meta.dirname, '..', 'hub', 'ui');

test('parseQuery: plain text jumps, ">" runs actions, "?" is help, in:<brain> filters notes', () => {
  assert.deepEqual(parseQuery('usage'), { mode: 'jump', text: 'usage', brain: null });
  assert.deepEqual(parseQuery('>  collect '), { mode: 'action', text: 'collect', brain: null });
  assert.deepEqual(parseQuery('>'), { mode: 'action', text: '', brain: null });
  assert.deepEqual(parseQuery('?go'), { mode: 'help', text: 'go', brain: null });
  assert.deepEqual(parseQuery('  ? '), { mode: 'help', text: '', brain: null });
  assert.deepEqual(parseQuery('in:Life bike'), { mode: 'jump', text: 'bike', brain: 'life' });
  assert.deepEqual(parseQuery('retry in:own budget'), { mode: 'jump', text: 'retry budget', brain: 'own' });
  assert.deepEqual(parseQuery(''), { mode: 'jump', text: '', brain: null });
  assert.equal(parseQuery('what is 2>1').mode, 'jump', 'only a leading > switches mode');
});

test('fuzzyMatch: letters in order with gaps, every word, case-insensitive; scattered letters do not match', () => {
  assert.deepEqual(fuzzyMatch('Quality', 'qlty').indices, [0, 3, 5, 6]);
  assert.deepEqual(fuzzyMatch('Developer', 'DEV').indices, [0, 1, 2]);
  assert.deepEqual(fuzzyMatch('Run the behaviour checks', 'beh chk').indices, [8, 9, 10, 18, 19, 22]);
  assert.ok(fuzzyMatch('Check my setup again', 'setup check'), 'words in any order');
  assert.equal(fuzzyMatch('Usage', 'usx'), null);
  assert.equal(fuzzyMatch('Routines today routines jobs schedule today', 'release'), null, 'too scattered');
  assert.deepEqual(fuzzyMatch('anything', ''), { score: 0, indices: [] });
  // Word starts and runs rank higher than the same letters mid-word.
  assert.ok(fuzzyMatch('Brain', 'br').score > fuzzyMatch('Library', 'br').score);
  assert.ok(fuzzyMatch('Usage', 'usage').score > fuzzyMatch('Usage records', 'usage').score, 'shorter text wins a tie');
});

test('highlightParts and termParts split text into marked runs', () => {
  assert.deepEqual(highlightParts('Quality', [0, 3, 5, 6]), [
    { text: 'Q', hit: true }, { text: 'ua', hit: false }, { text: 'l', hit: true }, { text: 'i', hit: false }, { text: 'ty', hit: true },
  ]);
  assert.deepEqual(highlightParts('Home', []), [{ text: 'Home', hit: false }]);
  assert.deepEqual(termParts('Freeze a Release branch; release on Thursday', 'release'), [
    { text: 'Freeze a ', hit: false }, { text: 'Release', hit: true }, { text: ' branch; ', hit: false }, { text: 'release', hit: true }, { text: ' on Thursday', hit: false },
  ]);
  assert.deepEqual(termParts('a (b) c', '(b'), [{ text: 'a ', hit: false }, { text: '(b', hit: true }, { text: ') c', hit: false }], 'regex characters are escaped');
  assert.deepEqual(termParts('text', 'x'), [{ text: 'text', hit: false }], 'one-letter words are not marked');
});

test('rankItems: label matches win and carry the highlight; keywords only help an item be found', () => {
  const items = [
    { id: 'a', label: 'Usage records', group: 'Sections' },
    { id: 'b', label: 'Usage', group: 'Screens' },
    { id: 'c', label: 'Collect usage…', group: 'Run' },
    { id: 'd', label: 'Check my setup again', keywords: 'doctor', group: 'Run' },
  ];
  const r = rankItems(items, 'usage');
  assert.deepEqual(r.map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(r[0].indices, [0, 1, 2, 3, 4]);
  const k = rankItems(items, 'doctor');
  assert.deepEqual(k.map((x) => x.id), ['d']);
  assert.deepEqual(k[0].indices, [], 'no highlight from a keyword');
  assert.equal(rankItems(items, '').length, 4, 'an empty query keeps every item, in order');
  assert.deepEqual(groupItems(r).map((g) => g.group), ['Screens', 'Sections', 'Run']);
});

test('recent items: newest first, one per id, capped; bad storage reads as empty', () => {
  let list = [];
  for (let i = 0; i < RECENT_MAX + 2; i += 1) list = pushRecent(list, { id: `c${i}`, kind: 'command' });
  assert.equal(list.length, RECENT_MAX);
  assert.equal(list[0].id, `c${RECENT_MAX + 1}`);
  list = pushRecent(list, { id: 'c3', kind: 'command' });
  assert.equal(list[0].id, 'c3');
  assert.equal(list.filter((x) => x.id === 'c3').length, 1);
  assert.deepEqual(readRecent('not json'), []);
  assert.deepEqual(readRecent('{"id":"x"}'), []);
  assert.deepEqual(readRecent('[{"id":"x"},null,{"nope":1}]'), [{ id: 'x' }]);
});

test('searchAllModel: hits keep their brain, name it, know if it is the active one; in: filters', () => {
  const env = JSON.parse(readFileSync(join(ui, 'mock', 'brain-search-all.json'), 'utf8'));
  const names = { own: 'Main vault', life: 'Life', 'team-docs': 'Team docs' };
  const m = searchAllModel(env, { brainNames: names });
  assert.equal(m.hits.length, env.data.results.length);
  const own = m.hits.find((h) => h.brain === null);
  assert.equal(own.brainName, 'Main vault');
  assert.equal(own.active, true);
  assert.equal(own.id, noteId({ brain: null, path: own.path }));
  const life = m.hits.find((h) => h.brain === 'life');
  assert.equal(life.brainName, 'Life');
  assert.equal(life.active, false);
  assert.equal(life.brainKey, 'life');
  assert.deepEqual(m.skipped.map((s) => s.id), ['data-pod']);
  assert.equal(m.hidden, 1);
  const only = searchAllModel(env, { brainNames: names, only: 'team' });
  assert.ok(only.hits.length > 0 && only.hits.every((h) => h.brain === 'team-docs'), 'matches a display name prefix');
  assert.equal(searchAllModel(env, { brainNames: names, only: 'own' }).hits.every((h) => h.brain === null), true);
  assert.equal(searchAllModel(null).hits.length, 0);
});

test('shortcuts: one registry lists every go-to key, the palette keys and the modes', () => {
  const rows = shortcutRows();
  for (const r of ROUTES) assert.ok(rows.some((x) => x.keys === `g ${r.key}` && x.what.includes(r.label)), `g ${r.key}`);
  for (const keys of ['Ctrl K', '/', '?', '>', 'in:', 'Ctrl Enter']) assert.ok(rows.some((x) => x.keys === keys), keys);
  assert.ok(SHORTCUTS.every((g) => g.group && g.rows.length));
  assert.deepEqual(keyCaps('Ctrl K', true), ['⌘', 'K']);
  assert.deepEqual(keyCaps('Ctrl K', false), ['Ctrl', 'K']);
  const shell = readFileSync(join(ui, 'components', 'shell.mjs'), 'utf8');
  assert.match(shell, /from '\.\.\/lib\/shortcuts\.mjs'/, 'the shortcuts sheet reads the registry');
  assert.doesNotMatch(shell, /\['g h', 'Go to Home'\]/, 'no second hand-written list');
});

test('palette wiring: own stylesheet linked, "/" opens it, global search endpoint used', () => {
  const index = readFileSync(join(ui, 'index.html'), 'utf8');
  assert.match(index, /styles\/screens\/palette\.css/);
  const app = readFileSync(join(ui, 'app.mjs'), 'utf8');
  assert.match(app, /e\.key === '\/'/);
  const palette = readFileSync(join(ui, 'components', 'palette.mjs'), 'utf8');
  assert.match(palette, /\/api\/brain\/search\/all/);
  const css = readFileSync(join(ui, 'styles', 'screens', 'palette.css'), 'utf8');
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(palette, /style=/, 'no inline styles (CSP)');
});

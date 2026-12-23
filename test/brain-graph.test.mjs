// The brain explorer (Map tab): core/brain/graph.mjs (links, wanted notes, privacy), GET /api/brain/graph,
// the view models of hub/ui/lib/model-graph.mjs and the force layout of hub/ui/lib/graph-layout.mjs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { brainGraph, noteLinks } from '../core/brain/graph.mjs';
import { unlinkedMentions } from '../core/brain/unlinked.mjs';
import { createHub } from '../core/hub/server.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import {
  ageBucket, colorModel, filterGraph, graphBase, linkRequest, listRows, monthSteps, notePanel, shortestPath, wikiLink,
} from '../hub/ui/lib/model-graph.mjs';
import { markParts, searchMap } from '../hub/ui/lib/map-search.mjs';
import { nameBudget, noteScale } from '../hub/ui/lib/map-draw.mjs';
import { ForceLayout } from '../hub/ui/lib/graph-layout.mjs';
import { adoptGraph, newMapState } from '../hub/ui/lib/map-state.mjs';
import { BRAIN_TABS } from '../hub/ui/lib/model-brain.mjs';

// These tests exercise features that ship switched off (core/features.mjs): run them switched on.
process.env.CAIRN_FEATURES = 'all';

function note(vault, path, props, body = '') {
  const file = join(vault, path);
  mkdirSync(dirname(file), { recursive: true });
  const front = Object.entries(props).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v)}`).join('\n');
  writeFileSync(file, `---\n${front}\n---\n${body}\n`);
}

function sampleVault(t) {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-graph-'));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  const base = { privacy: 'green', classification: 'internal', summary: 's' };
  note(vault, 'topics/Delivery.md', { ...base, type: 'topic', title: 'Delivery' }, '# Delivery\nSee [[Release train]].');
  note(vault, 'decisions/Release train.md', { ...base, type: 'decision', title: 'Release train', topics: ['[[Delivery]]'], related: '[[Canary]]' },
    'Mentions [[Canary|the canary]] and [[Load shedding]] (not written).\n```\n[[Inside code]]\n```\nInline `[[Also code]]`. A picture ![[diagram.png]]. A path [cut](../procedures/Cut%20a%20release.md).');
  note(vault, 'decisions/Canary.md', { ...base, type: 'decision', title: 'Canary' }, 'Back to [[Release train]]. Private: [[Health plan]].');
  note(vault, 'procedures/Cut a release.md', { ...base, type: 'procedure', title: 'Cut a release' }, 'Steps.');
  note(vault, 'gotchas/Lonely.md', { ...base, type: 'gotcha', title: 'Lonely' }, 'No links.');
  note(vault, 'life/Health plan.md', { ...base, type: 'note', title: 'Health plan', privacy: 'red' }, 'Private.');
  note(vault, 'life/Odd label.md', { ...base, type: 'note', title: 'Odd label', privacy: ' RED ' }, 'Private too.');
  note(vault, 'team/Secret.md', { ...base, type: 'note', title: 'Secret', classification: 'confidential' }, 'See [[Delivery]].');
  note(vault, 'templates/Decision.md', { type: 'decision', title: 'Template' }, '[[Delivery]]');
  return vault;
}

test('noteLinks: typed properties, mentions, Markdown paths; code and web links are not links', () => {
  const links = noteLinks({ topics: ['[[A]]'], up: '[[B|b]]', id: '[[skip]]' }, 'x [[C#part]] [[D\\|alias]] `[[E]]`\n```\n[[F]]\n```\n[g](g.md) [web](https://x.y/z.md)');
  assert.deepEqual(links.map((l) => `${l.rel}:${l.target}`), ['topics:A', 'up:B', 'mentions:C', 'mentions:D', 'mentions:g.md']);
});

test('brainGraph: notes, typed and mentioned links, wanted notes; private notes and their names stay out', (t) => {
  const vault = sampleVault(t);
  const g = brainGraph(vault);
  assert.equal(g.schema, 'cairn.brain-graph/1');
  const titles = g.nodes.map((n) => n.title).sort();
  assert.deepEqual(titles, ['Canary', 'Cut a release', 'Delivery', 'Lonely', 'Release train', 'Secret']);
  const rel = (a, b) => g.links.find((l) => l.source.includes(a) && l.target.includes(b));
  assert.deepEqual(rel('Release train', 'Delivery').rels, ['topics']);
  assert.deepEqual(rel('Release train', 'Canary').rels, ['mentions', 'related']);
  assert.ok(rel('Release train', 'Cut a release'), 'a relative Markdown link resolves');
  assert.ok(rel('Delivery', 'Release train'));
  assert.deepEqual(g.wanted.map((w) => w.title), ['Load shedding'], 'code, attachments and private notes are never wanted notes');
  assert.equal(g.hidden.notes, 2, 'a label written oddly still counts as red');
  assert.equal(g.hidden.links, 1, 'the link to the private note is counted, not shown');
  assert.ok(!JSON.stringify(g).includes('Health plan'), 'a private note name never leaves');
  assert.equal(g.skipped.attachments, 1);
  assert.ok(g.groups.some((x) => x.name === 'decisions'));

  const shown = brainGraph(vault, { showRestricted: true });
  assert.ok(shown.nodes.some((n) => n.title === 'Health plan'));
  assert.equal(shown.nodes.find((n) => n.title === 'Odd label').privacy, 'red');
  assert.equal(shown.hidden.notes, 0);

  const shared = brainGraph(vault, { audience: 'internal', showRestricted: true });
  assert.ok(!shared.nodes.some((n) => n.title === 'Secret' || n.title === 'Health plan'), 'a shared brain keeps its ceiling, whatever showRestricted says');

  const small = brainGraph(vault, { max: 2 });
  assert.equal(small.nodes.length, 2);
  assert.equal(small.cut.notes, 4);
  assert.equal(small.nodes.some((n) => n.type === 'topic'), true, 'topics are kept first');
  assert.throws(() => brainGraph(vault, { max: 0 }));
});

test('GET /api/brain/graph answers for the own brain and refuses an unknown one', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-graph-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = join(sandbox, 'main');
  materializeTemplate(composeTemplate('base'), vault, { owner: 'tester' });
  note(vault, 'decisions/One.md', { type: 'decision', title: 'One', summary: 's', privacy: 'green', classification: 'internal' }, '[[Two]]');
  note(vault, 'decisions/Two.md', { type: 'decision', title: 'Two', summary: 's', privacy: 'green', classification: 'internal' }, '');
  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const hub = createHub({ home, vault, roots: { copilot: join(sandbox, 'x'), kiro: join(sandbox, 'y'), vscode: join(sandbox, 'z') }, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const get = (path) => new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, 'x-cairn-token': hub.token } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end();
  });
  const ok = await get('/api/brain/graph?brain=own');
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.data.schema, 'cairn.brain-graph/1');
  assert.ok(ok.json.data.links.some((l) => l.source === 'decisions/One.md' && l.target === 'decisions/Two.md'));
  // The map searches the text of the brain it shows, by id; the token is asked like for every search.
  const found = await get('/api/brain/search?q=two&brain=own');
  assert.equal(found.status, 200, JSON.stringify(found.json));
  assert.ok(found.json.data.results.some((r) => r.path === 'decisions/Two.md'));
  assert.equal((await get('/api/brain/search?q=two&brain=nope')).status, 404);
  const again = await get('/api/brain/graph');
  assert.equal(again.status, 200);
  const missing = await get('/api/brain/graph?brain=nope');
  assert.equal(missing.status, 404);
});

function sampleBase() {
  return graphBase({
    nodes: [
      { id: 'a.md', title: 'Alpha', type: 'topic', group: 'topics', updated: '2026-12-10' },
      { id: 'b.md', title: 'Beta', type: 'decision', group: 'decisions', updated: '2026-11-02' },
      { id: 'c.md', title: 'Gamma', type: 'decision', group: 'decisions', updated: '2026-06-01' },
      { id: 'd.md', title: 'Délta', type: 'gotcha', group: 'gotchas', updated: '2025-01-01' },
      { id: 'e.md', title: 'Orphan', type: 'note', group: 'inbox', updated: '2026-12-15' },
    ],
    links: [
      { source: 'b.md', target: 'a.md', rels: ['topics'], weight: 2 },
      { source: 'a.md', target: 'b.md', rels: ['mentions'], weight: 1 },
      { source: 'c.md', target: 'a.md', rels: ['topics'], weight: 2 },
      { source: 'd.md', target: 'c.md', rels: ['mentions'], weight: 1 },
    ],
    wanted: [{ id: '?ghost', title: 'Ghost', refs: 2, from: ['d.md'] }],
    groups: [],
  }, { now: new Date('2026-12-16T00:00:00Z') });
}

test('graph model: degrees, friends/parents/children, insights, filters, local graph, paths', () => {
  const base = sampleBase();
  const at = (title) => base.nodes.findIndex((n) => n.title === title);
  assert.equal(base.nodes.length, 6);
  assert.equal(base.edges.length, 4, 'one edge per pair');
  const ab = base.edges.find((e) => base.nodes[e.s].title === 'Alpha' && base.nodes[e.t].title === 'Beta');
  assert.equal(ab.both, true);
  assert.equal(ab.typed, true);

  const p = notePanel(base, at('Alpha'));
  assert.deepEqual(p.friends.map((x) => x.title), ['Beta']);
  assert.deepEqual(p.parents.map((x) => x.title), ['Gamma']);
  assert.deepEqual(p.linkedFrom.map((g) => g.rel), ['topics']);
  const d = notePanel(base, at('Délta'));
  assert.deepEqual(d.children.map((x) => x.title).sort(), ['Gamma', 'Ghost']);

  assert.deepEqual(base.insights.orphans.map((i) => base.nodes[i].title), ['Orphan']);
  assert.deepEqual(base.insights.wanted.map((i) => base.nodes[i].title), ['Ghost']);
  assert.equal(base.nodes[base.insights.hubs[0]].title, 'Alpha');

  const all = filterGraph(base, {});
  assert.equal(all.shown, 5);
  assert.equal(all.wantedShown, 1);
  const noOrphans = filterGraph(base, { showOrphans: false, showWanted: false });
  assert.equal(noOrphans.visible[at('Orphan')], 0);
  assert.equal(noOrphans.visible[at('Ghost')], 0);
  const typed = filterGraph(base, { links: 'typed', showOrphans: false });
  assert.equal(typed.visible[at('Délta')], 0, 'with typed links only, a note held by mentions alone goes');
  const found = filterGraph(base, { query: 'delta' });
  assert.equal(found.matches, 1, 'search folds accents');
  const local = filterGraph(base, { focus: at('Alpha'), depth: 1 });
  assert.deepEqual([...local.visible].map((v, i) => (v ? base.nodes[i].title : null)).filter(Boolean).sort(), ['Alpha', 'Beta', 'Gamma']);
  const deeper = filterGraph(base, { focus: at('Alpha'), depth: 2 });
  assert.equal(deeper.visible[at('Délta')], 1);
  const before = filterGraph(base, { until: '2026-07-01' });
  assert.equal(before.visible[at('Beta')], 0, 'the time-lapse hides notes updated later');

  assert.deepEqual(shortestPath(base, at('Beta'), at('Délta')).map((i) => base.nodes[i].title), ['Beta', 'Alpha', 'Gamma', 'Délta']);
  assert.equal(shortestPath(base, at('Beta'), at('Orphan')), null);

  const byType = colorModel(base, 'type');
  assert.equal(byType.slotOf(base.nodes[at('Ghost')]), -1);
  assert.ok(byType.legend.length >= 4);
  const byAge = colorModel(base, 'age');
  assert.equal(byAge.slotOf(base.nodes[at('Orphan')]), 0);
  assert.equal(ageBucket(null), 4);
  assert.deepEqual(monthSteps({ from: '2026-10-05', to: '2026-12-15' }), ['2026-10-31', '2026-11-30', '2026-12-31']);
  assert.equal(listRows(base, all).rows[0].title, 'Alpha');
});

test('force layout: deterministic, settles, linked notes end closer than the rest', () => {
  const base = sampleBase();
  const run = () => { const sim = new ForceLayout(base); sim.run(600); return sim; };
  const a = run();
  const b = run();
  assert.ok(a.settled);
  assert.deepEqual([...a.x], [...b.x]);
  for (let i = 0; i < base.nodes.length; i++) assert.ok(Number.isFinite(a.x[i]) && Number.isFinite(a.y[i]));
  const dist = (i, j) => Math.hypot(a.x[i] - a.x[j], a.y[i] - a.y[j]);
  const at = (title) => base.nodes.findIndex((n) => n.title === title);
  assert.ok(dist(at('Alpha'), at('Beta')) < dist(at('Beta'), at('Délta')));
  const zones = new ForceLayout(base);
  zones.setMode('zones');
  zones.run(600);
  assert.ok(zones.settled);
  assert.ok(zones.nearest(zones.x[0], zones.y[0], 5) === 0);
});

test('map canvas state: a reloaded graph is adopted in place, so the closures of the canvas never draw a stale layout', () => {
  const base = sampleBase();
  const state = newMapState(base, new ForceLayout(base));
  const frame = 42;
  Object.assign(state, { w: 1000, h: 700, dpr: 2, raf: frame, k: 0.4, tx: 50, ty: 60, hover: 3, drag: { i: 3 } });
  assert.equal(adoptGraph(state, base, new ForceLayout(base)), false, 'the same graph changes nothing');
  assert.equal(state.k, 0.4);
  const fresh = sampleBase();
  const sim = new ForceLayout(fresh);
  const same = state;
  assert.equal(adoptGraph(state, fresh, sim), true);
  assert.equal(state, same, 'the state object stays: effects and frames that closed over it must see the new graph');
  assert.equal(state.base, fresh);
  assert.equal(state.sim, sim);
  assert.deepEqual([state.w, state.h, state.dpr, state.raf], [1000, 700, 2, frame], 'the canvas keeps its own size and frame request');
  assert.deepEqual([state.k, state.tx, state.ty, state.hover, state.drag, state.autoFit], [1, 0, 0, -1, null, true]);
});

test('the Map canvas never replaces its state object (that drew the same map twice after a reload)', () => {
  const source = readFileSync(new URL('../hub/ui/components/brain-map.mjs', import.meta.url), 'utf8');
  assert.match(source, /adoptGraph\(st\.current, base,/);
  assert.equal(source.match(/st\.current = /g).length, 1, 'st.current is assigned once, when the canvas mounts');
});

test('the Map tab sits on every brain page, after Notes', () => {
  const ids = BRAIN_TABS.map((t) => t.id);
  assert.equal(ids[ids.indexOf('notes') + 1], 'map');
});

test('missing links: a note named without a link, once per pair, never a linked or private one', (t) => {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-unlinked-'));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  const base = { privacy: 'green', classification: 'internal', summary: 's', type: 'note' };
  note(vault, 'a/Release train.md', { ...base, title: 'Release train' }, 'Runs on Tuesdays.');
  note(vault, 'a/Release train schedule.md', { ...base, title: 'Release train schedule' }, 'Dates.');
  note(vault, 'a/PoseidonDB.md', { ...base, title: 'PoseidonDB', aliases: ['Réseau de données'] }, 'A database.');
  note(vault, 'a/Budget.md', { ...base, title: 'Budget' }, 'Money.');
  note(vault, 'a/Health plan.md', { ...base, title: 'Health plan', privacy: 'red' }, 'Private: the release train.');
  note(vault, 'b/One.md', { ...base, title: 'One' },
    'The release TRAIN left. A release\n- train is not a name across two items, a release\ntrain on a wrapped line is. See the release train schedule, and poseidondb, and the Health plan.\n`release train` [[Budget]] and budget.');
  note(vault, 'b/Two.md', { ...base, title: 'Two' }, '[[Release train]] is linked, so the release train is not missing. PoseidonDB, twice: PoseidonDB. Le reseau de donnees.');
  note(vault, 'b/Three.md', { ...base, title: 'Three' }, 'Budget first in a sentence is a word. In a sentence, the Budget note is a name.');
  const g = brainGraph(vault);
  assert.deepEqual(g.unlinked.map((u) => `${u.source} > ${u.name} x${u.count}`), [
    'b/Two.md > PoseidonDB x3', 'b/One.md > Release train x2', 'b/One.md > Release train schedule x1', 'b/Three.md > Budget x1',
  ]);
  assert.equal(g.total.unlinked, 4);
  assert.ok(!JSON.stringify(g).includes('Health plan'), 'the name of a private note stays out');
  const map = graphBase(g);
  const two = map.index.get('b/Two.md');
  assert.deepEqual(notePanel(map, two).names.map((x) => x.title), ['PoseidonDB']);
  assert.deepEqual(notePanel(map, map.index.get('a/PoseidonDB.md')).namedBy.map((x) => x.title), ['Two']);
  assert.match(linkRequest(map, map.unlinked), /- b\/Two\.md: “PoseidonDB” -> \[\[PoseidonDB\]\]/);
});

test('missing links: a name two notes share, or a word most notes use, is not proposed', () => {
  const n = (path, title, body = '') => ({ path, title, body, props: {} });
  const none = () => false;
  assert.equal(unlinkedMentions([n('a/Data map.md', 'Data map'), n('b/Data map.md', 'Data map'), n('c.md', 'Note c', 'the data map')], none).total, 0);
  const many = Array.from({ length: 40 }, (_, i) => n(`m/${i}.md`, `Number ${i} x`, 'We use Kubernetes here.'));
  assert.equal(unlinkedMentions([n('Kubernetes.md', 'Kubernetes'), ...many], none).total, 0);
  assert.equal(unlinkedMentions([n('Kubernetes.md', 'Kubernetes'), ...many.slice(0, 5)], none).total, 5);
  assert.equal(unlinkedMentions([n('Kubernetes.md', 'Kubernetes'), ...many.slice(0, 5)], none, { max: 2 }).pairs.length, 2);
});

test('finding a note: names before text, every word counts, accents aside, what is off the map is said', () => {
  const nodes = [['a/Release train.md', 'Release train', ''], ['a/Cut a release.md', 'Cut a release', 'For the train'], ['a/Réseau.md', 'Réseau', ''], ['a/Other.md', 'Other', '']]
    .map(([id, title, summary]) => ({ id, title, summary, type: 'note', group: 'a', updated: null, topics: [] }));
  const map = graphBase({ nodes, links: [], wanted: [] });
  const titles = (r) => r.hits.map((h) => `${map.nodes[h.i].title}:${h.where}`);
  assert.deepEqual(titles(searchMap(map, 'release train')), ['Release train:title', 'Cut a release:summary']);
  assert.deepEqual(titles(searchMap(map, 'RESEAU')), ['Réseau:title']);
  const withText = searchMap(map, 'release', [{ path: 'a/Other.md', title: 'Other' }, { path: 'a/Release train.md', title: 'Release train' }, { path: 'z/Far.md', title: 'Far' }]);
  assert.deepEqual(titles(withText).at(-1), 'Other:text');
  assert.equal(withText.hits.length, 3, 'a note found twice is listed once');
  assert.deepEqual(withText.off.map((r) => r.path), ['z/Far.md']);
  assert.deepEqual(searchMap(map, '   ').hits, []);
  assert.deepEqual(markParts('Le Réseau', ['reseau']), [{ text: 'Le ', hit: false }, { text: 'Réseau', hit: true }]);
  const view = filterGraph(map, { hits: withText.hits });
  assert.equal(view.matches, 3);
  assert.equal(listRows(map, view).rows.at(-1).title, 'Réseau', 'the list shows what was found first');
});

test('a link to copy resolves in Obsidian: by file name, with the title kept', () => {
  assert.equal(wikiLink({ id: 'a/Cut a release.md', title: 'Cut a release' }), '[[Cut a release]]');
  assert.equal(wikiLink({ id: 'a/Idea - docs.md', title: 'Idea: docs' }), '[[Idea - docs|Idea: docs]]');
});

test('the map names fewer notes from far than from close, and draws smaller stones when there are thousands', () => {
  const frame = { w: 900, h: 600, labels: 'auto' };
  assert.ok(nameBudget({ ...frame, k: 0.3 }) < nameBudget({ ...frame, k: 1.2 }));
  assert.equal(nameBudget({ ...frame, k: 1, labels: 'none' }), 0);
  assert.ok(noteScale(0.1, 4000) < noteScale(0.1, 70));
  assert.equal(noteScale(3, 4000), noteScale(3, 70));
});

test('force layout: thousands of notes settle, notes on the very same spot come apart', () => {
  const n = 3000;
  const nodes = Array.from({ length: n }, (_, i) => ({ group: `g${i % 7}`, degree: 2 }));
  const sim = new ForceLayout({ nodes, edges: Array.from({ length: n }, (_, i) => ({ s: i, t: (i * 7 + 1) % n })).filter((e) => e.s !== e.t) });
  for (let i = 0; i < 50; i++) { sim.x[i] = 10; sim.y[i] = 10; }
  for (let i = 0; i < 12; i++) sim.tick();
  assert.ok([...sim.x].every(Number.isFinite) && [...sim.y].every(Number.isFinite));
  assert.ok(new Set(Array.from({ length: 50 }, (_, i) => `${sim.x[i].toFixed(2)},${sim.y[i].toFixed(2)}`)).size > 45);
});

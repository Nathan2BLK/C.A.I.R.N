// Diagrams for presentations: `cairn team graph` and `cairn brain map`. The contract: valid Mermaid
// (safe ids, escaped labels, balanced subgraphs) and DOT, the same team the adapters render, and a
// map that says what it leaves out (over --max, above the classification ceiling, unresolved links).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { teamDiagram, teamGraph } from '../core/agents/graph.mjs';
import { brainDiagram, brainMap, mapOmissions } from '../core/brain/map.mjs';
import { idMaker, mermaidText, toDot, toMermaid } from '../core/diagram/render.mjs';
import { mergeModelsPatch, readModelsConfig, writeModelsConfig } from '../core/config/models.mjs';
import { selectedPackAgents } from '../core/packs.mjs';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const ID = '[A-Za-z][A-Za-z0-9_]*';
// A quoted label holds no raw quote, bracket, angle bracket or pipe: only entity codes and <br/>.
const LABEL = '"(?:[^"<>|\\[\\]{}`]|<br/>)*"';
const LINE_PATTERNS = [
  new RegExp(`^flowchart (LR|TB)$`),
  new RegExp(`^ {2}subgraph ${ID}\\[${LABEL}\\]$`),
  /^ {2}end$/,
  new RegExp(`^ +${ID}(\\[${LABEL}\\]|\\(\\[${LABEL}\\]\\)|\\{\\{${LABEL}\\}\\}|\\[/${LABEL}/\\])$`),
  new RegExp(`^ {2}${ID} (-->|==>|---|===|-\\.->)(\\|${LABEL}\\|)? ${ID}$`),
];

/** Fails unless `text` has the shape of a Mermaid flowchart this module writes. */
function assertMermaid(text) {
  const lines = text.trimEnd().split('\n');
  let body = lines;
  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    assert.ok(close > 0, 'front matter is closed');
    assert.match(lines[1], /^title: "[^"]*"$/);
    body = lines.slice(close + 1);
  }
  assert.match(body[0], /^flowchart (LR|TB)$/);
  let depth = 0;
  const declared = new Set();
  for (const line of body) {
    assert.ok(LINE_PATTERNS.some((pattern) => pattern.test(line)), `not valid Mermaid: ${line}`);
    if (/^ {2}subgraph /.test(line)) depth += 1;
    if (line === '  end') depth -= 1;
    assert.ok(depth >= 0 && depth <= 1, 'subgraphs are balanced and not nested');
    const node = new RegExp(`^ +(${ID})[\\[({]`).exec(line);
    if (node && !/^ {2}subgraph /.test(line)) declared.add(node[1]);
    const edge = new RegExp(`^ {2}(${ID}) \\S+ (${ID})$`).exec(line.replace(/\|"[^"]*"\|/, ''));
    if (edge) for (const id of [edge[1], edge[2]]) assert.ok(declared.has(id), `edge to an undeclared node ${id}`);
  }
  assert.equal(depth, 0);
}

function assertDot(text) {
  assert.match(text, /^digraph cairn \{\n/);
  assert.match(text, /\}\n$/);
  const opened = (text.match(/\{\n/g) ?? []).length;
  const closed = (text.match(/^\s*\}$/gm) ?? []).length;
  assert.equal(opened, closed, 'braces balance');
  for (const literal of text.match(/"(?:[^"\\]|\\.)*"/g) ?? []) assert.doesNotMatch(literal.slice(1, -1), /(^|[^\\])"/);
}

test('diagram: labels are escaped and ids sanitized, unique and never a Mermaid keyword', () => {
  assert.equal(mermaidText('a "b" <c> | [d] {e} `f` #g & h'), 'a #quot;b#quot; #lt;c#gt; #124; #91;d#93; #123;e#125; #96;f#96; #35;g #amp; h');
  assert.equal(mermaidText('one\ntwo\u0007'), 'one<br/>two');
  const id = idMaker();
  assert.equal(id('end'), 'n_end');
  assert.equal(id('Notes/Décision 1.md'), 'n_Notes_De_cision_1_md');
  assert.equal(id('a b'), 'n_a_b');
  assert.equal(id('a-b'), 'n_a_b_2', 'two keys that fold alike get distinct ids');
  assert.equal(id('a b'), 'n_a_b', 'the same key keeps its id');
  assert.equal(id('***'), 'n_x');
  const hostile = {
    title: 'T "x"',
    groups: [{ id: 'g_a', label: 'zone "]; end; click' }],
    nodes: [{ id: 'n_1', label: '"]; end\nclick n_1 call alert()', group: 'g_a' }, { id: 'n_2', label: '<script>', shape: 'hub' }],
    edges: [{ from: 'n_1', to: 'n_2', label: 'a|b', weight: 4, undirected: true }],
  };
  assertMermaid(toMermaid(hostile));
  assertDot(toDot(hostile));
  assert.throws(() => toMermaid({ ...hostile, nodes: [{ id: 'bad id', label: 'x' }] }), /not safe/);
});

test('team graph: the coordinator dispatches to every role the adapters render, with tier, models per tool and pack', (t) => {
  const home = join(temporary(t, 'graph-home'), '.cairn');
  mkdirSync(home, { recursive: true });
  writeModelsConfig(mergeModelsPatch(readModelsConfig({ home }), {
    tierOverrides: { qa: 'deep' }, modelMappings: { copilot: { deep: 'example-deep-model' } },
  }), { home });
  const graph = teamGraph({ home });
  assert.equal(graph.schema, 'cairn.team-graph/1');
  assert.equal(graph.coordinator.name, 'coordinator');
  assert.equal(graph.coordinator.pack, 'core');
  const rendered = selectedPackAgents(graph.packs.loaded).map(({ name }) => name).filter((name) => name !== 'coordinator');
  assert.deepEqual(graph.roles.map(({ name }) => name).sort(), rendered.sort(), 'every rendered role is in the graph');
  assert.deepEqual(graph.edges.filter(({ kind }) => kind === 'dispatch').map(({ to }) => to).sort(), rendered.sort());
  const qa = graph.roles.find(({ name }) => name === 'qa');
  assert.equal(qa.tier, 'deep', 'the user tier override applies');
  assert.equal(qa.pack, 'dev');
  assert.deepEqual(Object.keys(qa.models).sort(), ['claude-code', 'codex', 'copilot', 'kiro']);
  assert.equal(qa.models.copilot, 'example-deep-model');
  assert.equal(qa.sources.copilot, 'tier');
  assert.equal(qa.models.kiro, null, 'no mapping: the tool default, said as such');
  assert.equal(qa.sources.kiro, 'tool-default');
  const diagram = teamDiagram(graph);
  const mermaid = toMermaid(diagram);
  assertMermaid(mermaid);
  assert.match(mermaid, /subgraph g_dev\["pack dev"\]/);
  assert.match(mermaid, /n_qa\["qa<br\/>tier: deep<br\/>Copilot: example-deep-model, Kiro: default, Claude: /);
  assertDot(toDot(diagram));
});

test('CLI: team graph formats, and refuses an unknown format or option', (t) => {
  const home = join(temporary(t, 'graph-cli'), '.cairn');
  mkdirSync(home, { recursive: true });
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, CAIRN_HOME: home } });
  const mermaid = run('team', 'graph');
  assert.equal(mermaid.status, 0, mermaid.stderr);
  assertMermaid(mermaid.stdout);
  assert.equal(JSON.parse(run('team', 'graph', '--format', 'json').stdout).coordinator.name, 'coordinator');
  assertDot(run('team', 'graph', '--format', 'dot').stdout);
  assert.equal(run('team', 'graph', '--format', 'png').status, 1);
  assert.equal(run('team', 'graph', '--wide').status, 1);
});

// A small brain: two zones, a topic hub, a confidential note, a broken link and a hostile title.
function brain(t) {
  const vault = temporary(t, 'map-vault');
  const note = (path, props, body = '') => {
    mkdirSync(join(vault, path, '..'), { recursive: true });
    const front = Object.entries({ classification: 'internal', ...props }).map(([key, value]) => `${key}: ${Array.isArray(value) ? `[${value.map((item) => `"${item}"`).join(', ')}]` : JSON.stringify(value)}`).join('\n');
    writeFileSync(join(vault, path), `---\n${front}\n---\n\n${body}\n`);
  };
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, zones: [{ folder: 'Work' }, { folder: 'Home' }] }));
  note('Work/Azure.md', { type: 'topic', title: 'Azure' });
  note('Work/Pick region.md', { type: 'decision', title: 'Pick region', topics: ['[[Azure]]'] }, 'See [[Quota gotcha]] and [[Missing note]].');
  note('Work/Quota gotcha.md', { type: 'gotcha', title: 'Quota gotcha', topics: ['[[Azure]]'] }, 'Back to [[Pick region]].');
  note('Work/Deploy.md', { type: 'procedure', title: 'Deploy "prod"]; end; click' }, 'Uses [[Azure]].');
  note('Home/Garden.md', { type: 'concept', title: 'Garden' }, 'Nothing linked.');
  note('Home/Salary.md', { type: 'reference', title: 'Salary', classification: 'confidential' }, 'About [[Azure]].');
  note('Templates/topic.md', { type: 'topic', title: '{{title}}' });
  writeFileSync(join(vault, 'loose.md'), '# Not typed\n');
  return vault;
}

test('brain map: zones, topic hubs, the strongest links; cuts, withheld notes and broken links are counted', (t) => {
  const vault = brain(t);
  const map = brainMap(vault, { id: 'demo' });
  assert.equal(map.schema, 'cairn.brain-map/1');
  assert.deepEqual(map.nodes.map(({ title }) => title).sort(), ['Azure', 'Deploy "prod"]; end; click', 'Garden', 'Pick region', 'Quota gotcha']);
  assert.equal(map.nodes[0].title, 'Azure', 'topic hubs first');
  assert.deepEqual(map.groups.map(({ name, zone }) => [name, zone]), [['Home', true], ['Work', true]]);
  assert.deepEqual(map.withheld, { notes: 1, ceiling: 'internal' }, 'the confidential note never reaches a map');
  assert.equal(map.skipped.untyped, 2, 'the untyped note and the template are out of scope');
  assert.equal(map.unresolved.links, 1);
  const edge = (a, b) => map.edges.find(({ from, to }) => from === a && to === b);
  assert.deepEqual(edge('Work/Pick region.md', 'Work/Quota gotcha.md'), { from: 'Work/Pick region.md', to: 'Work/Quota gotcha.md', weight: 2, rels: ['mentions'] }, 'a mention each way adds up');
  assert.deepEqual(edge('Work/Azure.md', 'Work/Pick region.md').rels, ['topics'], 'a typed link counts double');
  assert.ok(map.edges.every((item, index) => index === 0 || map.edges[index - 1].weight >= item.weight), 'strongest first');
  assert.deepEqual(map.cut, { notes: 0, edges: 0 });

  const small = brainMap(vault, { max: 2 });
  assert.equal(small.nodes.length, 2);
  assert.equal(small.cut.notes, 3);
  assert.equal(small.total.notes, 5);
  assert.match(mapOmissions(small), /3 of 5 notes cut by --max 2/);
  assert.throws(() => brainMap(vault, { max: 0 }), /--max/);

  const mermaid = toMermaid(brainDiagram(map));
  assertMermaid(mermaid);
  assert.match(mermaid, /subgraph g_Work\["zone Work"\]/);
  assert.match(mermaid, /n_Work_Azure_md\(\["Azure<br\/>topic"\]\)/);
  assert.match(mermaid, /Deploy #quot;prod#quot;#93;; end; click/);
  assert.doesNotMatch(mermaid, /Salary/);
  assertDot(toDot(brainDiagram(small)));
});

test('CLI: brain map prints Mermaid, DOT or JSON for the brain and says on stderr what it cut', (t) => {
  const vault = brain(t);
  const home = temporary(t, 'map-home');
  const run = (...args) => spawnSync(process.execPath, [CLI, 'brain', 'map', ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home } });
  const mermaid = run('--max', '3');
  assert.equal(mermaid.status, 0, mermaid.stderr);
  assertMermaid(mermaid.stdout);
  assert.match(mermaid.stderr, /2 of 5 notes cut by --max 3/);
  const json = JSON.parse(run('--format', 'json').stdout);
  assert.equal(json.nodes.length, 5);
  assertDot(run('--format', 'dot').stdout);
  assert.equal(run('--max', 'lots').status, 1);
  assert.equal(run('--format', 'svg').status, 1);
  assert.equal(run('--zoom').status, 1);
});

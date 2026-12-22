// The adaptation card of a foreign brain: measured without a model, applied by every reader, never written into
// the brain, never a way to lower privacy, and never a crash, whatever the folder holds.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { formatAdaptation, measureAdaptation } from '../core/brain/adaptation.mjs';
import { loadBrains, upsertBrain } from '../core/brain/brains.mjs';
import { foreignProfile, foreignProps, normalizeAdaptation } from '../core/brain/foreign.mjs';
import { parseNote } from '../core/brain/frontmatter.mjs';
import { FEATURES } from '../core/features.mjs';
import { applyBrainAdd, brainAddPlan } from '../core/hub/brains.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const vaultFixture = fileURLToPath(new URL('./fixtures/eval-vault-multilingual', import.meta.url));

function folder(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-adaptation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const french = (extra = () => '') => Object.fromEntries(Array.from({ length: 6 }, (_, i) => [
  `fiches/f${i}.md`,
  `---\ntitre: Fiche ${i}\nresume: Le deploiement canari numero ${i}\nkind: ${i % 2 ? 'guide' : 'decision'}\nmots-cles: [canari, equipe]\nlast_modified: 2026-01-0${i + 1}\n${extra(i)}---\nTexte libre, voir [[Fiche 1]].\n`,
]));
const snapshot = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => [join(e.parentPath, e.name), readFileSync(join(e.parentPath, e.name), 'utf8')]).sort();

function world(t, files) {
  const sandbox = folder(t);
  const vault = join(sandbox, 'own');
  cpSync(vaultFixture, vault, { recursive: true });
  const wiki = folder(t, files);
  const home = join(sandbox, '.cairn');
  mkdirSync(home);
  const run = (args, features = 'brain-adaptation') => spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home, CAIRN_USAGE_DIR: join(home, 'usage'), CAIRN_FEATURES: features },
  });
  return { vault, wiki, home, run, entry: () => loadBrains(vault).brains.find(({ id }) => id === 'wiki') };
}

test('adaptation: fields in another language are found, and the same folder gives the same card', (t) => {
  const dir = folder(t, french());
  const card = measureAdaptation(dir);
  assert.equal(card.schema, 'cairn.brain-adaptation/1');
  assert.deepEqual(card.stored.fields, { title: 'titre', summary: 'resume', type: 'kind', tags: 'mots-cles', updated: 'last_modified' });
  assert.deepEqual(card.read, { title: 6, summary: 6, type: 6, tags: 6, updated: 6 });
  assert.equal(card.level, 'good');
  assert.equal(card.links, 'wiki');
  assert.deepEqual(measureAdaptation(dir), card);
});

test('adaptation: usual names need no map, and a field that does not look right is not proposed', (t) => {
  const usual = measureAdaptation(folder(t, Object.fromEntries([1, 2, 3, 4].map((i) => [`${i}.md`, `---\ntitle: T${i}\ntype: guide\nname: person${i}\nkind: x\n---\nText\n`]))));
  assert.deepEqual(usual.stored.fields, {}, 'title and type are already there');
  const wrong = measureAdaptation(folder(t, Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [
    `${i}.md`, `---\nname: same everywhere\nkind: a long and different sentence number ${i} that is no type at all\ndate: next week\n---\n# Page ${i}\n`,
  ]))));
  assert.deepEqual(wrong.stored.fields, {}, 'a title repeats on no page, a type is short and repeats, a date is a date');
});

test('adaptation: the tool a brain comes from is recognised by the marks it leaves', (t) => {
  const page = { 'a.md': '# A\n' };
  for (const [format, files] of Object.entries({
    obsidian: { '.obsidian/app.json': '{}' }, logseq: { 'logseq/config.edn': '{}' }, mkdocs: { 'mkdocs.yml': 'site_name: x' },
    gitbook: { 'SUMMARY.md': '# Summary\n' }, okf: { 'index.md': '---\nokf_version: "0.2"\n---\n# Bundle\n' },
    notion: { [`Plan ${'a1'.repeat(16)}.md`]: '# Plan\n', [`Notes ${'b2'.repeat(16)}.md`]: '# Notes\n' }, markdown: {},
  })) assert.equal(measureAdaptation(folder(t, { ...page, ...files })).format, format);
});

test('adaptation: what Cairn does not read is said', (t) => {
  const card = measureAdaptation(folder(t, {
    ...french(() => 'confidentiality: secret\n'),
    'hugo.md': '+++\ntitle = "x"\n+++\nText\n', 'nested.md': '---\nauthor:\n  name: X\nrésumé: y\n---\n# N\n',
    'log.md': '# L\n\nowner:: Sam\n', 'report.docx': 'x', 'page.html': '<p>',
  }));
  const ids = card.limits.map(({ id }) => id);
  for (const id of ['other-files', 'toml', 'front-matter', 'inline-properties', 'labels']) assert.ok(ids.includes(id), `${id} in ${ids}`);
  assert.equal(card.level, 'partial');
  assert.match(formatAdaptation(card).join('\n'), /set the privacy of the whole brain for its most private page/);
});

test('adaptation: any folder gives a card, never an error', (t) => {
  const odd = folder(t, {
    'empty.md': '', 'open.md': '---\ntitle: never closed\n', 'bom.md': '\uFEFF---\r\ntitle: B\r\n---\r\ntext', 'nul.md': 'a\u0000b',
    'proto.md': '---\n__proto__: x\nconstructor: y\nhasOwnProperty: z\n---\n', 'links.md': '['.repeat(50000), 'blank.md': '\n'.repeat(50000),
    'many.md': `---\n${Array.from({ length: 3000 }, (_, i) => `k${i}: v`).join('\n')}\n---\n`, 'deep/a/b/c/d.md': '# D\n',
  });
  writeFileSync(join(odd, 'latin1.md'), Buffer.from([0x23, 0x20, 0xe9, 0xff, 0xfe, 0x0a]));
  try { symlinkSync(odd, join(odd, 'loop')); } catch { /* no links on this machine */ }
  try { chmodSync(join(odd, 'nul.md'), 0o000); } catch { /* not on Windows */ }
  const started = Date.now();
  const card = measureAdaptation(odd);
  assert.ok(Date.now() - started < 5000, 'no input makes it slow');
  assert.equal(card.pages.total, 10);
  assert.ok(formatAdaptation(card).length);
  for (const dir of [folder(t), join(odd, 'nowhere'), join(odd, 'empty.md')]) {
    const none = measureAdaptation(dir);
    assert.equal(none.level, 'poor');
    assert.deepEqual(none.stored.fields, {});
    assert.ok(none.limits.some(({ id }) => id === 'no-pages'));
  }
});

test('adaptation: a big brain is sampled evenly', (t) => {
  const dir = folder(t, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${i < 30 ? 'a' : 'b'}/${i}.md`, i < 30 ? '# A\n' : `---\ntitre: T${i}\n---\n`])));
  const card = measureAdaptation(dir, { sample: 20 });
  assert.deepEqual(card.pages, { total: 60, measured: 20, withFrontMatter: 10 });
  assert.equal(card.stored.fields.title, 'titre', 'the second folder is in the sample too');
});

test('adaptation: a stored map is cleaned, and can never touch a privacy label', () => {
  const clean = normalizeAdaptation({
    schema: 'cairn.brain-adaptation/1', format: 'Bad Format', level: 3, owner: ['title', 'nope'],
    fields: { title: 'titre', summary: 'privacy', type: 'classification', tags: 'a b', updated: 7, privacy: 'x' },
  });
  assert.deepEqual(clean, { schema: 'cairn.brain-adaptation/1', format: 'markdown', level: 'partial', fields: { title: 'titre' }, owner: ['title'] });
  assert.equal(normalizeAdaptation({ schema: 'cairn.brain-adaptation/2', fields: { title: 'x' } }), null, 'a newer version is not guessed');
  const profile = foreignProfile({ format: 'foreign', adaptation: { schema: 'cairn.brain-adaptation/1', fields: { type: 'kind', privacy: 'niveau' } } });
  const props = foreignProps('a.md', parseNote('---\nkind: guide\nniveau: green\nprivacy: green\n---\nx'), profile);
  assert.equal(props.type, 'guide');
  assert.equal(props.privacy, 'red');
  assert.equal(props.classification, 'confidential');
});

test('adaptation: adding a brain keeps its map in the registry, search uses it, the brain is not touched', (t) => {
  const { wiki, run, entry } = world(t, french());
  const before = snapshot(wiki);
  const added = run(['add', 'wiki', '--path', wiki, '--privacy-ceiling', 'orange', '--classification', 'internal']);
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /title from titre/);
  assert.equal(entry().adaptation.fields.title, 'titre');
  const [hit] = JSON.parse(run(['search', 'deploiement canari', '--brain', 'wiki', '--json']).stdout);
  assert.match(hit.title, /^Fiche \d$/);
  assert.match(hit.type, /^(guide|decision)$/);
  // The switch only decides who sees the command: a map already kept goes on being used.
  assert.match(JSON.parse(run(['search', 'deploiement canari', '--brain', 'wiki', '--json'], 'none').stdout)[0].title, /^Fiche/);
  assert.deepEqual(snapshot(wiki), before);
});

test('adaptation: the owner\'s choice wins, survives a new measure and can be taken back', (t) => {
  const { vault, wiki, run, entry } = world(t, french(() => 'code: Z\n'));
  run(['add', 'wiki', '--path', wiki]);
  const preview = run(['adaptation', 'wiki', '--map', 'type=code']);
  assert.match(preview.stdout, /its field code \(your choice\)[\s\S]*Not used yet/);
  assert.equal(entry().adaptation.fields.type, 'kind', 'a preview writes nothing');
  assert.match(run(['adaptation', 'wiki', '--map', 'type=code', '--write']).stdout, /Nothing was written into the brain/);
  assert.equal(entry().adaptation.fields.type, 'code');
  assert.match(run(['adaptation', 'wiki', '--write']).stdout, /Already in use/);
  // A card the owner edited is kept.
  upsertBrain({ ...entry(), card: { ...entry().card, scope: 'My own words.' } }, vault);
  assert.match(run(['adaptation', 'wiki', '--map', 'type=', '--write']).stdout, /Its card was kept/);
  assert.equal(entry().adaptation.fields.type, 'kind');
  assert.equal(entry().card.scope, 'My own words.');
  assert.notEqual(run(['adaptation', 'wiki', '--map', 'title=privacy']).status, 0);
  assert.notEqual(run(['adaptation', wiki, '--write']).status, 0, 'a folder is only previewed');
  assert.equal(JSON.parse(run(['adaptation', wiki, '--json']).stdout).schema, 'cairn.brain-adaptation/1');
});

test('adaptation: a brain adopted in place keeps its field map', (t) => {
  const { wiki, run, entry } = world(t, french());
  run(['add', 'wiki', '--path', wiki, '--privacy-ceiling', 'orange', '--classification', 'internal']);
  const adopted = run(['brains', 'adopt', 'wiki', '--privacy-ceiling', 'orange', '--classification', 'internal', '--apply']);
  assert.equal(adopted.status, 0, adopted.stderr);
  assert.equal(entry().format, undefined);
  assert.equal(entry().adaptation, undefined);
  assert.match(JSON.parse(run(['search', 'deploiement canari', '--brain', 'wiki', '--json']).stdout)[0].title, /^Fiche/);
});

test('adaptation: switched off, adding a brain works as before', (t) => {
  assert.equal(FEATURES['brain-adaptation'].target, '1.2.0');
  const { wiki, run, entry } = world(t, french());
  assert.equal(run(['add', 'wiki', '--path', wiki], 'none').status, 0);
  assert.equal(entry().adaptation, undefined);
  const refused = run(['adaptation', 'wiki'], 'none');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /1\.2\.0/);
});

test('adaptation: the hub says it in the preview and keeps it on add', async (t) => {
  const { vault, wiki, home, entry } = world(t, french());
  process.env.CAIRN_FEATURES = 'brain-adaptation';
  t.after(() => { delete process.env.CAIRN_FEATURES; });
  const plan = brainAddPlan({ id: 'wiki', source: 'folder', path: wiki }, { vault, home });
  assert.ok(plan.notes.some((note) => /title from titre/.test(note)), plan.notes.join('\n'));
  await applyBrainAdd(plan, { vault, home });
  assert.equal(entry().adaptation.fields.title, 'titre');
});

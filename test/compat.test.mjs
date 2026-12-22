// Packs and brains across versions: `cairn compat` says what becomes of each, `cairn pack migrate` brings a pack's
// files up to date, and nothing writes into a brain a newer Cairn made.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { loadBrains, upsertBrain } from '../core/brain/brains.mjs';
import { readCard, writeCard } from '../core/brain/cards.mjs';
import { brainDoctor } from '../core/brain/doctor.mjs';
import { createBrainNote, logBrainMessage } from '../core/brain/write.mjs';
import { compatReport, formatCompat } from '../core/compat.mjs';
import { scanBrain } from '../core/hub/brain.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';
import { addPack } from '../core/pack-source/add.mjs';
import { migratePack } from '../core/pack-source/migrate.mjs';
import { currentVersion } from '../core/version.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const vaultFixture = fileURLToPath(new URL('./fixtures/eval-vault-multilingual', import.meta.url));

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-compat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const write = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const skill = (id) => `---\nname: ${id}-skill\ndescription: Use when checking a fixture pack.\n---\n\n# Fixture\n`;
function pack(dir, id, extra = {}) {
  write(join(dir, id, 'skills', `${id}-skill`, 'SKILL.md'), skill(id));
  write(join(dir, id, 'pack.json'), { schema: 'cairn.pack/2', name: id, title: id, description: 'A fixture pack.', version: '1.0.0', cairn: '>=0.8 <2', contributes: { skills: 'skills/' }, ...extra });
  return join(dir, id);
}
function world(t) {
  const dir = temporary(t);
  const vault = join(dir, 'own');
  cpSync(vaultFixture, vault, { recursive: true });
  const home = join(dir, '.cairn');
  mkdirSync(home);
  const layout = (path, version) => {
    const file = join(path, '_brain', 'config.json');
    const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { vault_id: 'x', owner: 'me' };
    write(file, { ...config, schema_version: version });
  };
  return { dir, vault, home, layout };
}
const snapshot = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => [join(e.parentPath, e.name), readFileSync(join(e.parentPath, e.name), 'utf8')]).sort();

test('compat: each pack gets one status, for this Cairn and for a later one', (t) => {
  const { dir, home } = world(t);
  addPack({ home, source: pack(dir, 'fits') });
  addPack({ home, source: pack(dir, 'short', { cairn: '>=0.8 <1.9' }) });
  addPack({ home, source: pack(dir, 'old-major', { cairn: '>=0.8 <1' }) });
  const status = (target) => Object.fromEntries(compatReport({ home, ...(target ? { target } : {}) }).packs.map((item) => [item.id, item.status]));
  assert.deepEqual(status(), { fits: 'ok', 'old-major': 'converted', short: 'ok' });
  assert.deepEqual(status('1.9.0'), { fits: 'ok', 'old-major': 'converted', short: 'blocked' });
  assert.deepEqual(status('2.0.0'), { fits: 'converted', 'old-major': 'converted', short: 'converted' }, 'a new major never blocks a pack on its own');
  const text = formatCompat(compatReport({ home, target: '1.9.0' })).join('\n');
  assert.match(text, /blocked {4}short 1\.0\.0.*would not load it\.\n\s+cairn pack update short/);
  assert.match(text, /only the versions your packs declare are checked/);
  assert.throws(() => compatReport({ home, target: 'latest' }), /not a Cairn version/);
});

test('compat: each brain gets one status, and looking changes nothing', (t) => {
  const { dir, vault, home, layout } = world(t);
  for (const [id, version] of [['older', 1], ['newer', 3]]) {
    const path = join(dir, id);
    cpSync(vaultFixture, path, { recursive: true });
    layout(path, version);
    upsertBrain({ id, kind: 'own', access: 'write', path }, vault);
  }
  write(join(dir, 'broken', '_brain', 'config.json'), '{ nope');
  upsertBrain({ id: 'broken', kind: 'own', access: 'read', path: join(dir, 'broken') }, vault);
  upsertBrain({ id: 'gone', kind: 'own', access: 'read', path: join(dir, 'nowhere') }, vault);
  write(join(dir, 'wiki', 'a.md'), '# A\n');
  upsertBrain({ id: 'wiki', kind: 'team', access: 'read', path: join(dir, 'wiki'), format: 'foreign' }, vault);
  const before = snapshot(dir);
  const report = compatReport({ home, vault });
  assert.deepEqual(Object.fromEntries(report.brains.map((item) => [item.id, item.status])), {
    own: 'ok', older: 'converted', newer: 'blocked', broken: 'unknown', gone: 'unknown', wiki: 'ok',
  });
  assert.deepEqual(snapshot(dir), before);
  const run = spawnSync(process.execPath, [cli, 'compat', '--home', home], { cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home } });
  assert.equal(run.status, 1, 'something blocked is a finding');
  assert.match(run.stdout, /1 needs you before it works fully/);
});

test('newer brain: it can be read, and every way of writing refuses without a trace', async (t) => {
  const { dir, vault, layout } = world(t);
  const newer = join(dir, 'newer');
  cpSync(vaultFixture, newer, { recursive: true });
  layout(newer, 3);
  upsertBrain({ id: 'newer', kind: 'own', access: 'write', path: newer }, vault);
  const before = snapshot(newer);
  const refused = /written by a newer Cairn[\s\S]*Update Cairn/;
  const note = { title: 'A new thing', type: 'concept', summary: 'A sentence long enough to be the summary of a new note here.' };
  assert.throws(() => createBrainNote(newer, note), refused);
  assert.throws(() => logBrainMessage(newer, 'hello'), refused);
  assert.throws(() => writeCard(newer, readCard(newer).card ?? { scope: 'x' }), refused);
  await assert.rejects(callBrainTool(vault, 'brain_new', { brain: 'newer', ...note }), refused);
  await assert.rejects(callBrainTool(newer, 'brain_log', { message: 'hello' }), refused);
  assert.deepEqual(snapshot(newer), before);
  assert.ok((await callBrainTool(newer, 'brain_context', {})), 'reading works');
  const codes = scanBrain(newer).lint.findings.map(({ code }) => code);
  assert.ok(codes.includes('VAULT_NEWER') && !codes.includes('VAULT_NOT_V2'), 'never told to migrate it down');
  assert.ok((await brainDoctor(vault)).findings.some(({ rule, brain }) => rule === 'brain-newer' && brain === 'newer'));
});

test('newer list of brains: refused by name, kept as it is', (t) => {
  const { vault } = world(t);
  const file = join(vault, '_brain', 'brains.json');
  write(file, { schemaVersion: 2, brains: [] });
  const text = readFileSync(file, 'utf8');
  assert.throws(() => loadBrains(vault), /newer Cairn \(schemaVersion 2[\s\S]*Update Cairn/);
  assert.throws(() => upsertBrain({ id: 'x', kind: 'own', access: 'read', path: vault }, vault), /newer Cairn/);
  assert.equal(readFileSync(file, 'utf8'), text);
  write(file, { schemaVersion: 0, brains: [] });
  assert.throws(() => loadBrains(vault), /Unsupported brains registry/);
});

test('pack migrate: shows, writes with a copy of each file, and is done once', (t) => {
  const dir = pack(temporary(t), 'mine', { schema: undefined, schemaVersion: 1, contributes: { skills: 'skills/', presets: 'presets/' } });
  write(join(dir, 'presets', 'a.json'), { schemaVersion: 1, id: 'a' });
  const before = snapshot(dir);
  const preview = migratePack(dir);
  assert.deepEqual(preview.files.map(({ file }) => file), ['pack.json', 'presets/a.json']);
  assert.equal(preview.written, false);
  assert.deepEqual(snapshot(dir), before);
  const done = migratePack(dir, { write: true });
  assert.equal(done.written, true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')).schema, 'cairn.pack/2');
  assert.equal(JSON.parse(readFileSync(join(dir, 'presets', 'a.json'), 'utf8')).schema, 'cairn.preset/1');
  for (const { file, backup } of done.files) assert.equal(readFileSync(join(dir, backup), 'utf8'), new Map(before).get(join(dir, file)));
  assert.deepEqual(migratePack(dir).files, []);
});

test('pack migrate: one file from a newer Cairn stops everything, and a path never leaves the pack', (t) => {
  const base = temporary(t);
  const dir = pack(base, 'mine', { schema: undefined, contributes: { agents: '../outside.json', presets: 'p.json' } });
  write(join(base, 'outside.json'), { schemaVersion: 1, agents: [] });
  write(join(dir, 'p.json'), { schema: 'cairn.preset/9' });
  const before = snapshot(base);
  const preview = migratePack(dir);
  assert.deepEqual(preview.problems.map(({ file, rule }) => [file, rule]), [['p.json', 'schema-unsupported']]);
  assert.throws(() => migratePack(dir, { write: true }), /Nothing was written/);
  assert.deepEqual(snapshot(base), before);
  assert.throws(() => migratePack(base), /No pack\.json/);
});

test('the commands docs/STABILITY.md tells people to run exist', () => {
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }).stdout;
  const text = readFileSync(join(root, 'docs', 'STABILITY.md'), 'utf8');
  const packs = new Set([...text.matchAll(/`cairn pack ([a-z]+)/g)].map(([, name]) => name));
  assert.ok(packs.has('migrate'));
  for (const name of packs) assert.match(help, new RegExp(`cairn pack [^\\n]*\\b${name}\\b`), `cairn pack ${name}`);
  assert.match(currentVersion(), /^\d/);
});

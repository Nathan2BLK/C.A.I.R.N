// Cairn 1.0 guardrail: what ships must keep loading when Cairn becomes 1.0.0. Every shipped `cairn`
// range must accept the running version and 1.0.0, and the real CLI, run at 1.0.0 through the
// CAIRN_TEST_VERSION seam (core/version.mjs), must load every pack and pass `cairn check --strict`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cairnRangeFor } from '../core/pack-source/scaffold.mjs';
import { LEGACY_PERSONAL_RANGES, PERSONAL_CAIRN_RANGE, defaultPersonalManifest } from '../core/personal/pack.mjs';
import { satisfies } from '../core/spec/semver.mjs';
import { currentVersion } from '../core/version.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'cli', 'bin', 'cairn.mjs');
const NEXT = '1.0.0';
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const run = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('next version: every shipped cairn range accepts the running version and 1.0.0', () => {
  const ranges = [];
  for (const id of readdirSync(join(ROOT, 'packs'))) {
    let manifest;
    try { manifest = readJson(join(ROOT, 'packs', id, 'pack.json')); } catch { continue; }
    if (manifest.cairn !== undefined) ranges.push([`packs/${id}/pack.json`, manifest.cairn]);
  }
  for (const entry of readJson(join(ROOT, 'docs', 'pack-index.json')).packs) ranges.push([`docs/pack-index.json ${entry.id}`, entry.cairn]);
  ranges.push(['personal pack default', defaultPersonalManifest(temporary({ after() {} }, 'np')).cairn]);
  assert.ok(ranges.length >= 7, 'the shipped packs were found');
  for (const [where, range] of ranges) {
    assert.ok(satisfies(currentVersion(), range), `${where}: "${range}" refuses the running Cairn ${currentVersion()}`);
    assert.ok(satisfies(NEXT, range), `${where}: "${range}" refuses Cairn ${NEXT}`);
  }
  // A pack made now asks for the version it was made on (so a 1.1 pack refuses 1.0): it must accept the running one.
  assert.ok(satisfies(currentVersion(), cairnRangeFor()), `cairn pack new: "${cairnRangeFor()}" refuses the running Cairn ${currentVersion()}`);
  assert.ok(satisfies(NEXT, cairnRangeFor(NEXT)) && satisfies('1.9.0', cairnRangeFor(NEXT)) && !satisfies('2.0.0', cairnRangeFor(NEXT)), 'a pack made on 1.x accepts 1.x only');
});

test('next version: the CAIRN_TEST_VERSION seam is honoured only for a well-formed version', () => {
  const read = (value) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { currentVersion } from ${JSON.stringify(new URL('../core/version.mjs', import.meta.url).href)}; process.stdout.write(currentVersion());`], { encoding: 'utf8', env: { ...process.env, CAIRN_TEST_VERSION: value } }).stdout;
  assert.equal(read('1.0.0'), '1.0.0');
  assert.equal(read('1.0.0-rc.1'), '1.0.0-rc.1');
  assert.equal(read('not a version; rm -rf'), readJson(join(ROOT, 'package.json')).version);
});

test('next version: at 1.0.0 every pack loads and cairn check --strict passes', { timeout: 120_000 }, (t) => {
  const home = join(temporary(t, 'next-home'), '.cairn');
  mkdirSync(home, { recursive: true });
  const env = { CAIRN_TEST_VERSION: NEXT };
  const version = run(['--version'], env);
  assert.match(version.stdout, /1\.0\.0/);
  // Every shipped pack, loaded together by the pack resolver in a process that runs as 1.0.0.
  const packs = new URL('../core/packs.mjs', import.meta.url).href;
  const script = `import { listPackDefinitions, resolvePackSet } from ${JSON.stringify(packs)};
const names = listPackDefinitions({ home: ${JSON.stringify(home)} }).map(({ name }) => name);
const set = resolvePackSet(names, { home: ${JSON.stringify(home)} });
process.stdout.write(JSON.stringify({ names, loaded: set.loaded, findings: [...set.records.values()].flatMap((record) => record.findings ?? []).filter(({ severity }) => severity === 'error') }));`;
  const loaded = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(loaded.status, 0, loaded.stderr);
  const result = JSON.parse(loaded.stdout);
  assert.ok(result.names.length >= 7, `shipped packs found: ${result.names}`);
  assert.deepEqual(result.findings, []);
  assert.deepEqual([...result.loaded].sort(), [...result.names].sort());
  const check = run(['check', '--strict', '--home', home], env);
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
  assert.doesNotMatch(check.stdout, /cairn-version-unsatisfied|pack-skipped/);
});

test('next version: a personal pack.json written with the old "<1" range is upgraded by install and keeps loading at 1.0.0', { timeout: 120_000 }, (t) => {
  const home = join(temporary(t, 'next-personal'), '.cairn');
  const personal = join(home, 'packs', 'personal');
  mkdirSync(join(personal, 'skills', 'my-skill'), { recursive: true });
  writeFileSync(join(personal, 'instructions.md'), 'Answer in short sentences.\n');
  writeFileSync(join(personal, 'skills', 'my-skill', 'SKILL.md'), '---\nname: my-skill\ndescription: Does my own thing.\n---\nBody.\n');
  const legacy = { schema: 'cairn.pack/2', name: 'personal', version: '0.1.0', cairn: LEGACY_PERSONAL_RANGES[0], layer: 'personal', title: 'Personal pack', description: 'Mine.', contributes: { instructions: 'instructions.md', skills: 'skills/' } };
  writeFileSync(join(personal, 'pack.json'), `${JSON.stringify(legacy, null, 2)}\n`);
  const env = { CAIRN_TEST_VERSION: NEXT };
  const preview = run(['install', '--dry-run', '--home', home], env);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /personal-manifest-upgraded/);
  assert.doesNotMatch(preview.stdout, /cairn-version-unsatisfied/);
  assert.equal(readJson(join(personal, 'pack.json')).cairn, LEGACY_PERSONAL_RANGES[0], 'a dry run writes nothing');
  const applied = run(['install', '--apply', '--home', home], env);
  assert.equal(applied.status, 0, applied.stderr);
  const after = readJson(join(personal, 'pack.json'));
  assert.equal(after.cairn, PERSONAL_CAIRN_RANGE);
  assert.deepEqual({ ...after, cairn: legacy.cairn }, legacy, 'only the range changed');
  const lock = readJson(join(home, 'packs.lock.json'));
  assert.ok(lock.packs.some(({ id }) => id === 'personal'), 'the personal pack is locked again');
  const check = run(['check', '--strict', '--home', home], env);
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
});

test('next version: a range the user wrote in the personal pack is kept as it is', (t) => {
  const home = join(temporary(t, 'next-own'), '.cairn');
  const personal = join(home, 'packs', 'personal');
  mkdirSync(personal, { recursive: true });
  writeFileSync(join(personal, 'instructions.md'), 'Mine.\n');
  const own = { schema: 'cairn.pack/2', name: 'personal', version: '0.1.0', cairn: '>=0.10', layer: 'personal', title: 'Personal pack', description: 'Mine.', contributes: { instructions: 'instructions.md' } };
  writeFileSync(join(personal, 'pack.json'), `${JSON.stringify(own, null, 2)}\n`);
  const preview = run(['install', '--dry-run', '--home', home]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.doesNotMatch(preview.stdout, /personal-manifest-upgraded/);
});

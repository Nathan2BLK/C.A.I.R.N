// Pack compatibility with Cairn versions (docs/SPEC.md, "Versioning"): the `cairn` range of pack.json
// decides whether add, update, enable and validate accept a pack; list and doctor flag an enabled
// pack outside it; `pack enable --force` is the one override, pinned to that pack version.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../cli/bin/cairn.mjs';
import { loadConfig } from '../core/config.mjs';
import { doctorReport } from '../core/doctor.mjs';
import { PackSourceError, addPack, updatePack } from '../core/pack-source/add.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';
import { COMPAT_KEY, PackError, packStatus, packToggle, resolvePackSet, setPackEnabled, usePacksRoot } from '../core/packs.mjs';
import { isValidRange, satisfies } from '../core/spec/semver.mjs';
import { currentVersion } from '../core/version.mjs';

const REAL_PACKS = fileURLToPath(new URL('../packs/', import.meta.url));
const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const write = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};

// A packs/ folder with the shipped core pack and two fixtures: one in range, one made for Cairn 99.
function fixture(t) {
  const root = temporary(t, 'compat-packs');
  cpSync(join(REAL_PACKS, 'core'), join(root, 'core'), { recursive: true });
  for (const [id, range] of [['fits-pack', '>=0.1'], ['future-pack', '>=99 <100']]) {
    write(join(root, id, 'skills', `${id}-skill`, 'SKILL.md'), `---\nname: ${id}-skill\ndescription: Fixture.\n---\n\n# Fixture\n`);
    write(join(root, id, 'pack.json'), { schema: 'cairn.pack/2', name: id, version: '1.2.0', cairn: range, defaultEnabled: false, contributes: { skills: 'skills/' } });
  }
  const restore = usePacksRoot(root);
  t.after(restore);
  const home = join(temporary(t, 'compat-home'), '.cairn');
  mkdirSync(home, { recursive: true });
  return { root, home };
}

async function quiet(args) {
  const out = [];
  const err = [];
  const { log, error } = console;
  console.log = (text) => out.push(String(text));
  console.error = (text) => err.push(String(text));
  try { return { code: await main(args), out: out.join('\n'), err: err.join('\n') }; } finally { console.log = log; console.error = error; }
}

test('semver: the ranges packs declare for Cairn (">=0.11 <0.13", ^, ~, ||, partial, prerelease)', () => {
  assert.equal(satisfies('0.11.0', '>=0.11 <0.13'), true);
  assert.equal(satisfies('0.12.9', '>=0.11 <0.13'), true);
  assert.equal(satisfies('0.13.0', '>=0.11 <0.13'), false);
  assert.equal(satisfies('0.10.9', '>=0.11 <0.13'), false);
  assert.equal(satisfies('0.11.3', '^0.11'), true);
  assert.equal(satisfies('0.12.0', '^0.11'), false, '^0.x stays within the minor');
  assert.equal(satisfies('0.11.9', '~0.11.2'), true);
  assert.equal(satisfies('1.4.0', '<0.5 || >=1.2'), true);
  assert.equal(satisfies('0.7.0', '<0.5 || >=1.2'), false);
  assert.equal(satisfies('0.12.0-beta.1', '>=0.12'), false, 'a prerelease sorts before its release');
  assert.equal(satisfies('5.0.0', '*'), true);
  for (const bad of ['', 'latest', '>=0.11 <', '0.x', '>>1']) assert.equal(isValidRange(bad), false, bad);
  assert.throws(() => satisfies('0.11', '>=0.11'), /Invalid version/);
});

test('enable: refused outside the range with what to do; --force enables that version and it loads with a warning', (t) => {
  const { home } = fixture(t);
  assert.throws(() => setPackEnabled({ home, name: 'future-pack', enabled: true }), (error) => error instanceof PackError
    && error.code === 'pack-refused' && /Needs Cairn >=99 <100/.test(error.message) && /--force/.test(error.message));
  assert.equal(packStatus({ home }).find(({ name }) => name === 'future-pack').enabled, false, 'nothing was written');

  // A dry run plans the override without writing it.
  const plan = packToggle({ home, name: 'future-pack', enabled: true, force: true });
  assert.deepEqual(plan.config[COMPAT_KEY], { 'future-pack': '1.2.0' });
  assert.deepEqual(plan.forced, { pack: 'future-pack', version: '1.2.0', cairn: '>=99 <100', running: currentVersion() });

  const result = setPackEnabled({ home, name: 'future-pack', enabled: true, force: true });
  assert.equal(result.forced.version, '1.2.0');
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  assert.ok(config.packs.includes('future-pack'));
  assert.deepEqual(config[COMPAT_KEY], { 'future-pack': '1.2.0' });
  assert.deepEqual(loadConfig({ home })[COMPAT_KEY], { 'future-pack': '1.2.0' }, 'the config stays readable by every command');
  const resolved = resolvePackSet(config.packs, { home });
  assert.ok(resolved.loaded.includes('future-pack'), 'the forced pack loads');
  assert.ok(resolved.findings.some(({ rule, severity, pack }) => rule === 'cairn-version-forced' && severity === 'warn' && pack === 'future-pack'));
  const status = packStatus({ home }).find(({ name }) => name === 'future-pack');
  assert.equal(status.incompatible, true);
  assert.equal(status.forced, true);
  assert.equal(status.loaded, true);

  // Disabling removes the override: enabling again needs --force again.
  setPackEnabled({ home, name: 'future-pack', enabled: false });
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), COMPAT_KEY), false);
  assert.throws(() => setPackEnabled({ home, name: 'future-pack', enabled: true }), /--force/);
  assert.throws(() => packToggle({ home, name: 'future-pack', enabled: false, force: true }), /enable only/);
  // A compatible pack ignores --force and records nothing.
  setPackEnabled({ home, name: 'fits-pack', enabled: true, force: true });
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), COMPAT_KEY), false);
});

test('override: holds for the pinned pack version only, and never for another reason to skip', (t) => {
  const { root, home } = fixture(t);
  setPackEnabled({ home, name: 'future-pack', enabled: true, force: true });
  // The pack changes version: the override no longer applies and the pack is skipped again (fail closed).
  const manifest = JSON.parse(readFileSync(join(root, 'future-pack', 'pack.json'), 'utf8'));
  write(join(root, 'future-pack', 'pack.json'), { ...manifest, version: '1.3.0' });
  const names = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).packs;
  const after = resolvePackSet(names, { home });
  assert.deepEqual(after.skipped.find(({ pack }) => pack === 'future-pack')?.rules, ['cairn-version-unsatisfied']);
  // A pack skipped for something else as well (a refused kind) cannot be forced.
  write(join(root, 'future-pack', 'pack.json'), { ...manifest, contributes: { skills: 'skills/', hooks: 'hooks/' } });
  assert.throws(() => setPackEnabled({ home, name: 'future-pack', enabled: true, force: true }), (error) => error.code === 'pack-refused');
});

test('list and doctor flag an enabled pack outside its range; doctor says how to fix it', async (t) => {
  const { home } = fixture(t);
  // An enabled pack that became incompatible (a hand-edited config, or Cairn moved on).
  write(join(home, 'config.json'), { packs: ['core', 'future-pack'] });
  const list = await quiet(['pack', 'list', '--home', home]);
  assert.equal(list.code, 0);
  const row = JSON.parse(list.out).find(({ name }) => name === 'future-pack');
  assert.equal(row.incompatible, true);
  assert.equal(row.loaded, false);
  assert.match(list.err, /warning: future-pack 1\.2\.0 needs Cairn >=99 <100; this is .*not loaded/);
  assert.ok(!JSON.parse(list.out).find(({ name }) => name === 'fits-pack').incompatible);

  const report = doctorReport({ home, env: { PATH: '' } });
  const finding = report.findings.find(({ rule, pack }) => rule === 'cairn-version-unsatisfied' && pack === 'future-pack');
  assert.ok(finding, 'doctor reports it');
  assert.match(finding.fix, /cairn pack update future-pack/);
  assert.match(finding.fix, /--force/);
  assert.ok(report.findings.some(({ rule, pack }) => rule === 'pack-skipped' && pack === 'future-pack'));

  // CLI: --force only on enable.
  const refused = await quiet(['pack', 'enable', 'future-pack', '--home', home]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /Refused: cannot enable future-pack: Needs Cairn >=99 <100.*--force/);
  assert.equal((await quiet(['pack', 'disable', 'fits-pack', '--force', '--home', home])).code, 1);
  assert.match((await quiet(['pack', 'list', '--force', '--home', home])).err, /--force does not apply to pack list/);
  const forced = await quiet(['pack', 'enable', 'future-pack', '--force', '--home', home]);
  assert.equal(forced.code, 0, forced.err);
  assert.match(forced.err, /Forced: future-pack 1\.2\.0 declares Cairn >=99 <100/);
  assert.match((await quiet(['pack', 'list', '--home', home])).err, /Loaded anyway/);
});

test('validate and add refuse a pack made for another Cairn, with what to do; the scaffold declares its range', (t) => {
  const dir = scaffoldPack({ id: 'river-tools', dir: join(temporary(t, 'compat-scaffold'), 'river-tools'), kinds: ['skills'] }).path;
  const manifest = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8'));
  assert.equal(isValidRange(manifest.cairn), true);
  assert.equal(satisfies(currentVersion(), manifest.cairn), true, 'a new pack fits the Cairn that made it');
  assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /## Compatibility/);
  write(join(dir, 'pack.json'), { ...manifest, cairn: '>=0.1 <0.2' });
  const report = validatePack(dir);
  assert.equal(report.ok, false);
  const finding = report.findings.find(({ rule }) => rule === 'cairn-version-unsatisfied');
  assert.match(finding.message, /Needs Cairn >=0\.1 <0\.2; this is .*another --ref/);

  const home = join(temporary(t, 'compat-add'), '.cairn');
  mkdirSync(home, { recursive: true });
  assert.throws(() => addPack({ home, source: dir }), (error) => error instanceof PackSourceError && /^Refused: /.test(error.message)
    && error.report.findings.some(({ rule }) => rule === 'cairn-version-unsatisfied'));
  assert.throws(() => readFileSync(join(home, 'packs', 'river-tools', 'pack.json')), /ENOENT/, 'nothing was installed');

  // update: the installed version stays when the new one is made for another Cairn.
  write(join(dir, 'pack.json'), manifest);
  addPack({ home, source: dir });
  write(join(dir, 'pack.json'), { ...manifest, version: '0.2.0', cairn: '>=99' });
  assert.throws(() => updatePack({ home, id: 'river-tools', source: dir }), (error) => error instanceof PackSourceError
    && error.report.findings.some(({ rule }) => rule === 'cairn-version-unsatisfied'));
  assert.equal(JSON.parse(readFileSync(join(home, 'packs', 'river-tools', 'pack.json'), 'utf8')).version, '0.1.0');
});

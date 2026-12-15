// What an older Cairn does with files a newer one wrote (docs/STABILITY.md): config.json and its
// schema id, hub settings keys it does not know, and install and backup manifests of a newer format.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONFIG_SCHEMA, configSchemaNumber, configSchemaWarning } from '../core/config/schema.mjs';
import { loadConfig, saveConfig, updateConfig } from '../core/config.mjs';
import { updateUserConfig } from '../core/config/user-config.mjs';
import { doctorReport } from '../core/doctor.mjs';
import { readSettings, writeSettings } from '../core/hub/settings.mjs';
import { INSTALL_MANIFEST_VERSION, backupAndApply, manifestVersionWarning, rollback } from '../core/install/install.mjs';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const cli = (home, args, env = {}) => spawnSync(process.execPath, [CLI, ...args, '--home', home], {
  encoding: 'utf8', input: '', env: { ...process.env, HOME: join(home, '..'), USERPROFILE: join(home, '..'), ...env },
});

/* ---------- config.json ---------- */

test('config: every save writes the schema id first; a config without one reads as cairn.config/1', (t) => {
  const home = join(temporary(t, 'config-schema'), '.cairn');
  assert.equal(configSchemaNumber({}), 1);
  saveConfig({ vault: null, preferences: { a: 1 } }, { home });
  const saved = readJson(join(home, 'config.json'));
  assert.equal(Object.keys(saved)[0], 'schema');
  assert.equal(saved.schema, CONFIG_SCHEMA);
  updateUserConfig((config) => ({ ...config, activeBrain: 'work' }), { home });
  assert.equal(readJson(join(home, 'config.json')).schema, CONFIG_SCHEMA, 'the schema-free writer stamps it too');
  assert.equal(loadConfig({ home }).activeBrain, 'work');
  assert.equal(configSchemaWarning(readJson(join(home, 'config.json'))), null);
});

test('config: a config written by a newer Cairn is read, kept on save, and doctor warns (never fatal)', (t) => {
  const home = join(temporary(t, 'config-newer'), '.cairn');
  writeJson(join(home, 'config.json'), { schema: 'cairn.config/2', vault: null, futureKey: { on: true }, preferences: {} });
  // Read: no error, unknown key kept.
  assert.equal(loadConfig({ home }).futureKey.on, true);
  // CLI: get and set work; the newer schema id and key survive the save.
  assert.equal(cli(home, ['config', 'get', 'vault']).status, 0);
  const set = cli(home, ['config', 'set', 'preferences.color', 'blue']);
  assert.equal(set.status, 0, set.stderr);
  const after = readJson(join(home, 'config.json'));
  assert.equal(after.schema, 'cairn.config/2', 'never rewritten down');
  assert.deepEqual(after.futureKey, { on: true });
  assert.equal(after.preferences.color, 'blue');
  updateConfig((config) => ({ ...config, activeBrain: 'x' }), { home });
  assert.equal(readJson(join(home, 'config.json')).schema, 'cairn.config/2');

  const report = doctorReport({ home, env: { PATH: '' } });
  const finding = report.findings.find(({ rule }) => rule === 'config-newer');
  assert.ok(finding, 'doctor says so');
  assert.equal(finding.severity, 'warn');
  assert.match(finding.message, /written by a newer Cairn \(cairn\.config\/2/);
  assert.match(finding.fix, /Update Cairn/);
  assert.ok(!report.findings.some(({ rule, severity }) => rule.startsWith('config') && severity === 'error'));
  const doctor = cli(home, ['doctor', '--json']);
  assert.ok(JSON.parse(doctor.stdout).findings.some(({ rule }) => rule === 'config-newer'));
});

test('config: an unreadable schema id is a warning, the rest of the config still works', (t) => {
  const home = join(temporary(t, 'config-odd'), '.cairn');
  writeJson(join(home, 'config.json'), { schema: 42, vault: null });
  assert.equal(loadConfig({ home }).vault, null);
  const finding = doctorReport({ home, env: { PATH: '' } }).findings.find(({ rule }) => rule === 'config-schema-unknown');
  assert.equal(finding?.severity, 'warn');
  assert.equal(cli(home, ['config', 'set', 'schema', 'cairn.config/9']).status, 1, 'schema is not a settable key');
});

/* ---------- hub settings ---------- */

test('hub settings: keys a newer Cairn wrote are kept on save and named in notes; a client cannot send them', (t) => {
  const home = join(temporary(t, 'settings-newer'), '.cairn');
  const path = join(home, 'hub', 'settings.json');
  writeJson(path, {
    schema: 'hub-settings/1', theme: 'dark', density: 'compact', accent: null, layoutPreset: 'ops', layout: [{ card: 'health', size: 'M' }],
    showRestricted: false, sidebar: { pinned: ['usage'] },
    usage: { copilot: { entitlement: 300 }, kiro: { rate: null }, claude: { plan: 'max' } },
  });
  const read = readSettings(home);
  assert.equal(read.stored, true);
  assert.equal(read.settings.theme, 'dark', 'the known settings are used, not the defaults');
  assert.equal(read.settings.layoutPreset, 'ops');
  assert.ok(!('sidebar' in read.settings), 'not sent to the UI');
  assert.match(read.notes.join(' '), /newer Cairn wrote \(sidebar, usage\.claude\)/);

  writeSettings(home, { theme: 'light' });
  const saved = readJson(path);
  assert.equal(saved.theme, 'light');
  assert.equal(saved.layoutPreset, 'ops');
  assert.equal(saved.usage.copilot.entitlement, 300);
  assert.deepEqual(saved.sidebar, { pinned: ['usage'] }, 'kept on save');
  assert.deepEqual(saved.usage.claude, { plan: 'max' });
  assert.equal(Object.keys(saved)[0], 'schema');
  assert.equal(readdirSync(join(home, 'hub')).filter((name) => name.includes('broken')).length, 0, 'nothing had to be set aside');

  // PUT keeps its own-key check: an unknown key from a client is refused, a stored one is untouched.
  assert.throws(() => writeSettings(home, { sidebar: { pinned: [] } }), /unknown settings key: sidebar/);
  assert.throws(() => writeSettings(home, { usage: { claude: { plan: 'pro' } } }), /usage has an unknown key: claude/);
  assert.throws(() => writeSettings(home, JSON.parse('{"__proto__": {"x": 1}}')), /unknown settings key/);
  assert.deepEqual(readJson(path).sidebar, { pinned: ['usage'] });
});

test('hub settings: a newer schema id falls back to the defaults, says so, and is kept as a copy before a save', (t) => {
  const home = join(temporary(t, 'settings-schema'), '.cairn');
  const path = join(home, 'hub', 'settings.json');
  writeJson(path, { schema: 'hub-settings/2', theme: 'dark', panes: [] });
  const read = readSettings(home);
  assert.equal(read.stored, false);
  assert.match(read.notes[0], /are invalid for this Cairn: they use hub-settings\/2 .*newer Cairn/);
  const kept = [];
  writeSettings(home, { theme: 'light' }, { kept });
  assert.equal(kept.length, 1);
  assert.equal(readJson(kept[0]).schema, 'hub-settings/2', 'the newer file is kept as it was');
});

/* ---------- install and backup manifests ---------- */

test('install manifest: carries its format and the Cairn version; a newer one is read with a warning', async (t) => {
  const root = temporary(t, 'manifest');
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  const env = { CAIRN_HOME: home };
  const apply = cli(home, ['install', '--apply', '--json'], env);
  assert.equal(apply.status, 0, apply.stderr);
  const manifestPath = join(home, 'rendered', 'install', 'manifest.json');
  const manifest = readJson(manifestPath);
  assert.equal(manifest.schemaVersion, INSTALL_MANIFEST_VERSION);
  assert.match(manifest.cairnVersion, /^\d+\.\d+\.\d+/);
  const backups = readdirSync(join(home, 'backups'));
  assert.equal(readJson(join(home, 'backups', backups[0], 'manifest.json')).cairnVersion, manifest.cairnVersion);

  // A newer Cairn wrote it: install still plans, warns, and replaces it only through a backup.
  writeJson(manifestPath, { ...manifest, schemaVersion: 2, cairnVersion: '9.0.0', extra: { kept: true } });
  const dry = JSON.parse(cli(home, ['install', '--dry-run', '--json'], env).stdout);
  const warning = dry.warnings.find(({ rule }) => rule === 'install-manifest-newer');
  assert.match(warning?.message ?? '', /written by Cairn 9\.0\.0 in a newer format \(schemaVersion 2.*keeps the newer one in its backup/);
  const doctor = doctorReport({ home, env: { PATH: '' } });
  assert.equal(doctor.findings.find(({ rule }) => rule === 'install-manifest-newer')?.severity, 'warn');
  const again = JSON.parse(cli(home, ['install', '--apply', '--json'], env).stdout);
  assert.ok(again.changed.includes(manifestPath));
  assert.equal(readJson(manifestPath).schemaVersion, INSTALL_MANIFEST_VERSION);
  const backup = join(home, 'backups', again.backup);
  const record = readJson(join(backup, 'manifest.json')).files.find(({ path }) => path === manifestPath);
  assert.equal(readJson(join(backup, 'files', record.file)).schemaVersion, 2, 'the newer manifest is in the backup');
  const back = JSON.parse(cli(home, ['rollback', '--json'], env).stdout);
  assert.ok(back.restored.includes(manifestPath));
  assert.equal(readJson(manifestPath).schemaVersion, 2, 'rollback puts the newer one back');
});

test('backup manifest: a newer backup is restored when its records read, refused when they do not', (t) => {
  const root = temporary(t, 'backup-newer');
  const home = join(root, '.cairn');
  const target = join(home, 'rendered', 'install', 'probe.txt');
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, 'before');
  const name = backupAndApply(home, [{ path: target, previousExists: true, previous: Buffer.from('before'), next: Buffer.from('after') }]);
  assert.equal(readFileSync(target, 'utf8'), 'after');
  const manifestFile = join(home, 'backups', name, 'manifest.json');
  const manifest = readJson(manifestFile);
  writeJson(manifestFile, { ...manifest, schemaVersion: 3, cairnVersion: '4.0.0' });
  const restored = rollback({ home, to: name });
  assert.equal(readFileSync(target, 'utf8'), 'before');
  assert.match(restored.warnings[0].message, /Backup .* written by Cairn 4\.0\.0 in a newer format/);

  const second = backupAndApply(home, [{ path: target, previousExists: true, previous: Buffer.from('before'), next: Buffer.from('after') }]);
  const file = join(home, 'backups', second, 'manifest.json');
  writeJson(file, { schemaVersion: 3, files: [{ location: target, blob: 'x' }] });
  assert.throws(() => rollback({ home, to: second }), /written by a newer Cairn in a format this one cannot restore; nothing was changed/);
  assert.equal(readFileSync(target, 'utf8'), 'after', 'nothing was changed');
  assert.ok(existsSync(file), 'the backup is kept');
  assert.equal(manifestVersionWarning({ schemaVersion: 1 }, 'x'), null);
  assert.equal(manifestVersionWarning({}, 'x'), null);
});

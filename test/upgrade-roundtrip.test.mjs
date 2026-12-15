// Upgrade and downgrade round trip (docs/STABILITY.md): a Cairn home made by this version is used by
// the next one (CAIRN_TEST_VERSION, core/version.mjs), which reads and writes it, and then by this
// version again. Every JSON file still parses for each, and no key one of them wrote is lost.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSettings, writeSettings } from '../core/hub/settings.mjs';
import { parseVersion } from '../core/spec/semver.mjs';
import { currentVersion } from '../core/version.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'cli', 'bin', 'cairn.mjs');
const THIS = currentVersion();
// The first 1.x; run at 1.0.0 already (CAIRN_TEST_VERSION=1.0.0 npm test), the next minor.
const NEXT = THIS === '1.0.0' ? `1.${parseVersion(THIS).minor + 1}.0` : '1.0.0';

// Every JSON file of the home, outside the backups (copies of what was there) and caches.
function jsonFiles(home) {
  const out = {};
  const visit = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const rel = relative(home, path).replaceAll('\\', '/');
      if (/^(backups|cache|logs)(\/|$)/.test(rel)) continue;
      if (statSync(path).isDirectory()) visit(path);
      else if (name.endsWith('.json')) out[rel] = JSON.parse(readFileSync(path, 'utf8'));
    }
  };
  visit(home);
  return out;
}

// Dotted paths of every object key, so a lost nested key shows up (arrays are leaves).
function keyPaths(value, prefix = '') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([key, item]) => [`${prefix}${key}`, ...keyPaths(item, `${prefix}${key}.`)]);
}

test(`round trip: a home made by ${THIS} is used by ${NEXT}, then by ${THIS} again, and no key is lost`, { timeout: 240_000 }, (t) => {
  const user = mkdtempSync(join(tmpdir(), 'cairn-roundtrip-'));
  t.after(() => rmSync(user, { recursive: true, force: true }));
  const home = join(user, '.cairn');
  const brain = join(user, 'brain');
  mkdirSync(home, { recursive: true });
  const base = { ...process.env, HOME: user, USERPROFILE: user, CAIRN_HOME: home, CAIRN_TEST_VERSION: '' };
  delete base.CAIRN_BRAIN;
  const cairn = (version, args) => {
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd: user, encoding: 'utf8', input: '', timeout: 120_000, env: { ...base, CAIRN_TEST_VERSION: version === THIS ? (process.env.CAIRN_TEST_VERSION ?? '') : version },
    });
    assert.equal(result.status, 0, `${version} cairn ${args.join(' ')}: ${result.stderr}${result.stdout.slice(0, 400)}`);
    return result;
  };
  const versionOf = (version) => JSON.parse(cairn(version, ['doctor', '--json']).stdout);

  // 1. This version makes the home: a brain, config, an install, hub settings.
  cairn(THIS, ['init', '--vault', brain, '--owner', 'Sam']);
  cairn(THIS, ['config', 'set', 'vault', brain]);
  cairn(THIS, ['config', 'set', 'preferences.editor', 'vim']);
  cairn(THIS, ['config', 'set', 'ignoredTools', 'kiro']);
  cairn(THIS, ['install', '--apply', '--json']);
  writeSettings(home, { theme: 'dark', layoutPreset: 'ops', displayName: 'Sam' });
  const made = jsonFiles(home);
  assert.ok(made['config.json'] && made['hub/settings.json'] && made['rendered/install/manifest.json'], Object.keys(made).join(', '));
  assert.equal(made['rendered/install/manifest.json'].cairnVersion, THIS);
  assert.equal(made['config.json'].schema, 'cairn.config/1');

  // 2. The next version reads it (doctor, config get, check) and writes it (config set, install).
  const doctor = versionOf(NEXT);
  assert.equal(doctor.schema, 'cairn.doctor/1');
  const errors = doctor.findings.filter(({ severity, check }) => severity === 'error' && ['config', 'packs', 'install'].includes(check));
  assert.deepEqual(errors, [], `${NEXT} doctor finds no config, pack or install error`);
  assert.equal(cairn(NEXT, ['config', 'get', 'vault']).stdout.trim(), brain);
  assert.equal(cairn(NEXT, ['config', 'get', 'preferences.editor']).stdout.trim(), 'vim');
  const check = JSON.parse(cairn(NEXT, ['check', '--json']).stdout);
  assert.equal(check.ok, true, JSON.stringify(check.findings?.filter(({ severity }) => severity === 'error')));
  cairn(NEXT, ['config', 'set', 'preferences.theme', 'dark']);
  cairn(NEXT, ['install', '--apply', '--json']);
  const upgraded = jsonFiles(home);
  assert.equal(upgraded['rendered/install/manifest.json'].cairnVersion, NEXT);

  // 3. This version again: every file parses, nothing either version wrote is gone.
  const back = versionOf(THIS);
  assert.deepEqual(back.findings.filter(({ severity, check }) => severity === 'error' && ['config', 'packs', 'install'].includes(check)), []);
  assert.ok(!back.findings.some(({ rule }) => rule === 'install-manifest-newer'), 'same manifest format');
  assert.equal(cairn(THIS, ['config', 'get', 'preferences.theme']).stdout.trim(), 'dark');
  cairn(THIS, ['config', 'set', 'preferences.editor', 'nano']);
  const read = readSettings(home);
  assert.equal(read.stored, true);
  assert.equal(read.settings.layoutPreset, 'ops');
  const after = jsonFiles(home);
  for (const [file, value] of Object.entries(made)) {
    assert.ok(after[file], `${file} is still there`);
    const lost = keyPaths(value).filter((path) => !keyPaths(after[file]).includes(path));
    assert.deepEqual(lost, [], `${file} lost keys`);
  }
  for (const [file, value] of Object.entries(upgraded)) {
    const lost = keyPaths(value).filter((path) => !keyPaths(after[file] ?? {}).includes(path));
    assert.deepEqual(lost, [], `${file}: keys ${NEXT} wrote are kept by ${THIS}`);
  }
  assert.ok(existsSync(join(brain, '_brain', 'config.json')), 'the brain is untouched');
});

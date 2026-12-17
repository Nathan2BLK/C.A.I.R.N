// Feature switches (core/features.mjs): the rules of the list, the defaults a release ships, turning one on
// early, and what a switched-off feature answers in the CLI and the hub.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { EARLY_FEATURES_KEY, FEATURES, FEATURE_NAMES, featureOffMessage, featureOn, featureStates, parseFeatureList, setEarlyFeature } from '../core/features.mjs';
import { loadConfig } from '../core/config.mjs';
import { createHub } from '../core/hub/server.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(repo, 'cli', 'bin', 'cairn.mjs');
const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;

// 1.1.0-rc.1 counts as 1.1.0: a release candidate already presents the features of its version.
const triple = (v) => v.split('-')[0].split('.').map(Number);
const atOrBelow = (a, b) => { const [x, y] = [triple(a), triple(b)]; for (let i = 0; i < 3; i += 1) { if (x[i] !== y[i]) return x[i] < y[i]; } return true; };

const tempHome = (t) => { const home = mkdtempSync(join(tmpdir(), 'cairn-features-')); t.after(() => rmSync(home, { recursive: true, force: true })); return home; };

test('features: every switch names its release, and none outlives it', () => {
  for (const name of FEATURE_NAMES) {
    const feature = FEATURES[name];
    assert.match(name, /^[a-z][a-z0-9-]*$/, name);
    assert.match(feature.target, /^\d+\.\d+\.0$/, `${name}: the target is a minor or major release, a patch never adds a feature`);
    assert.equal(typeof feature.on, 'boolean');
    assert.ok(feature.title && feature.summary, `${name}: a title and a summary for Settings › Early features`);
    if (!feature.on) {
      assert.equal(atOrBelow(feature.target, version), false, `${name} targets ${feature.target} but Cairn is ${version}: turn it on in this release (on: true), or move its target`);
    } else {
      assert.equal(atOrBelow(feature.target, version), true, `${name} is on before its release ${feature.target}`);
      const [major, minor] = triple(feature.target);
      const [nowMajor, nowMinor] = triple(version);
      assert.ok(nowMajor === major && nowMinor === minor, `${name} was turned on in ${feature.target}: delete its switch and its featureOn calls`);
    }
  }
});

test('features: every featureOn, useFeature and requireFeature call names a switch of the list', () => {
  const names = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'vendor' || entry.name === 'mock') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (path.endsWith('.mjs')) for (const match of readFileSync(path, 'utf8').matchAll(/(?:featureOn|useFeature|requireFeature|featureOffMessage)\('([a-z0-9-]+)'|featureIsOn\([a-z.()]+, '([a-z0-9-]+)'/g)) names.add(match[1] ?? match[2]);
    }
  };
  for (const dir of ['core', 'cli', 'hub', 'adapters']) walk(join(repo, dir));
  for (const name of names) assert.ok(FEATURE_NAMES.includes(name), `${name} is read but is not in core/features.mjs`);
  for (const name of FEATURE_NAMES.filter((n) => !FEATURES[n].on)) assert.ok(names.has(name), `${name} is in the list but nothing reads it`);
});

test('features: off by default, on early from the config, and CAIRN_FEATURES wins', (t) => {
  const home = tempHome(t);
  const off = FEATURE_NAMES.filter((name) => !FEATURES[name].on);
  for (const name of off) assert.equal(featureOn(name, { home, env: {} }), false, name);
  assert.deepEqual(parseFeatureList('create, nope ,brain-map'), ['create', 'brain-map']);
  assert.deepEqual(parseFeatureList(['all']), FEATURE_NAMES);
  assert.deepEqual(parseFeatureList(7), []);
  assert.throws(() => featureOn('nope', { home, env: {} }), /Unknown feature switch/);
  if (!off.length) return;
  const [first] = off;
  assert.deepEqual(setEarlyFeature(first, true, { home, env: {} }), [first]);
  assert.equal(loadConfig({ home, env: {} }).preferences[EARLY_FEATURES_KEY], first);
  assert.equal(featureOn(first, { home, env: {} }), true);
  const state = featureStates({ home, env: {} }).find((s) => s.name === first);
  assert.deepEqual({ default: state.default, early: state.early, on: state.on }, { default: false, early: true, on: true });
  assert.equal(featureOn(first, { home, env: { CAIRN_FEATURES: 'none' } }), false, 'none ignores the config');
  assert.deepEqual(setEarlyFeature(first, false, { home, env: {} }), []);
  assert.equal(EARLY_FEATURES_KEY in loadConfig({ home, env: {} }).preferences, false, 'the key goes when nothing is on early');
  assert.equal(featureOn(first, { home, env: { CAIRN_FEATURES: 'all' } }), true);
  assert.match(featureOffMessage(first), new RegExp(`arrives in Cairn ${FEATURES[first].target.replaceAll('.', '\\.')}.*preferences\\.earlyFeatures ${first}`));
});

test('features: a config that cannot be read turns nothing on', (t) => {
  const home = tempHome(t);
  spawnSync(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(join(home, 'config.json'))}, '{ not json')`]);
  for (const name of FEATURE_NAMES) assert.equal(featureOn(name, { home, env: {} }), FEATURES[name].on);
});

test('features: `cairn new` waits for its release, and runs once turned on', { skip: FEATURES.create?.on !== false }, (t) => {
  const home = tempHome(t);
  const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, CAIRN_FEATURES: '', ...env } });
  const refused = run(['new', 'list']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Create arrives in Cairn 1\.1\.0/);
  assert.equal(refused.stdout, '');
  assert.equal(run(['config', 'set', `preferences.${EARLY_FEATURES_KEY}`, 'create']).status, 0);
  const allowed = run(['new', 'list']);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(run(['new', 'list'], { CAIRN_FEATURES: 'none' }).status, 1);
});

test('features: the hub lists the switches, refuses a switched-off feature and turns one on with the token', async (t) => {
  const off = FEATURE_NAMES.filter((name) => !FEATURES[name].on);
  if (!off.includes('create')) return t.skip('Create is on: nothing to refuse');
  const saved = process.env.CAIRN_FEATURES;
  delete process.env.CAIRN_FEATURES;
  const home = tempHome(t);
  const hub = createHub({ home, vault: null, roots: { copilot: join(home, 'no-copilot'), kiro: join(home, 'no-kiro'), vscode: join(home, 'no-vscode') } });
  const { port } = await hub.listen(0);
  t.after(async () => { if (saved === undefined) delete process.env.CAIRN_FEATURES; else process.env.CAIRN_FEATURES = saved; await hub.close(); });
  const call = (method, path, body, headers = {}) => new Promise((resolvePromise, reject) => {
    const text = body === undefined ? null : JSON.stringify(body);
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { ...(text ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (text) req.write(text);
    req.end();
  });
  const auth = { 'X-Cairn-Token': hub.token };

  const list = await call('GET', '/api/features');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.data.features.map((f) => f.name), FEATURE_NAMES);
  assert.equal(list.json.data.features.find((f) => f.name === 'create').on, false);

  const author = await call('GET', '/api/author');
  assert.equal(author.status, 404);
  assert.equal(author.json.error.code, 'feature_off');
  assert.match(author.json.error.message, /Create arrives in Cairn/);
  const check = await call('POST', '/api/actions/author-check', { kind: 'skill', draft: {} }, auth);
  assert.equal(check.status, 404);
  assert.equal(check.json.error.code, 'feature_off');
  if (off.includes('brain-map')) assert.equal((await call('GET', '/api/brain/graph')).json.error.code, 'feature_off');

  assert.equal((await call('POST', '/api/actions/feature-set', { feature: 'create', on: true })).status, 403, 'no token, no change');
  assert.equal((await call('POST', '/api/actions/feature-set', { feature: 'nope', on: true }, auth)).status, 400);
  assert.equal((await call('POST', '/api/actions/feature-set', { feature: 'create', on: 'yes' }, auth)).status, 400);
  const preview = await call('POST', '/api/actions/feature-set', { feature: 'create', on: true, preview: true }, auth);
  assert.equal(preview.json.data.command, 'cairn config set preferences.earlyFeatures create');
  assert.equal((await call('GET', '/api/author')).status, 404, 'a preview changes nothing');
  const set = await call('POST', '/api/actions/feature-set', { feature: 'create', on: true }, auth);
  assert.equal(set.status, 200, JSON.stringify(set.json));
  assert.equal(set.json.data.result.features.find((f) => f.name === 'create').early, true);
  assert.equal((await call('GET', '/api/author')).status, 200);
  const back = await call('POST', '/api/actions/feature-set', { feature: 'create', on: false }, auth);
  assert.equal(back.json.data.command, 'cairn config set preferences.earlyFeatures null');
  assert.equal((await call('GET', '/api/author')).status, 404);
});

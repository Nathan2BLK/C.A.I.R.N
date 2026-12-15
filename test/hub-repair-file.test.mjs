// Hub 1.0: Repair… for an unreadable ~/.cairn/config.json, hub settings or maintenance.json (action repair-file).
// Server parts run a real hub on a throwaway home; UI parts call the real client modules with small browser stubs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { DEFAULT_SETTINGS } from '../core/hub/settings.mjs';
import { applyRepair, brokenName, repairPlan, repairState } from '../core/hub/repair.mjs';

globalThis.location ??= { search: '', hash: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.document ??= { documentElement: { dataset: {} }, querySelector: () => null, getElementById: () => null, addEventListener() {}, hidden: false };

const { repairPreview, repairToast, repairableFinding, REPAIR_META } = await import('../hub/ui/lib/model-repair.mjs');
const { previewModel, resultToast } = await import('../hub/ui/lib/model.mjs');
const { healthChecks } = await import('../hub/ui/lib/model-setup.mjs');
const { settingsNotices } = await import('../hub/ui/lib/settings.mjs');
const { maintenanceNotices } = await import('../hub/ui/lib/model-maintenance.mjs');

const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');

/* ---------- a throwaway Cairn home and a hub on it ---------- */

function world({ config = '{"packs":["core"]}' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-firstrun-'));
  const home = join(root, '.cairn');
  mkdirSync(join(home, 'usage'), { recursive: true });
  mkdirSync(join(home, 'hub'), { recursive: true });
  if (config !== null) writeFileSync(join(home, 'config.json'), config);
  return { root, home, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolvePromise({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function withHub(w, fn) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CAIRN_BRAIN: process.env.CAIRN_BRAIN, CAIRN_HOME: process.env.CAIRN_HOME };
  process.env.HOME = w.root;
  process.env.USERPROFILE = w.root;
  delete process.env.CAIRN_BRAIN;
  delete process.env.CAIRN_HOME;
  const roots = { copilot: join(w.root, 'none-copilot'), kiro: join(w.root, 'none-kiro'), vscode: join(w.root, 'none-vscode') };
  const hub = createHub({ home: w.home, vault: null, roots });
  try {
    await hub.warm();
    const { port } = await hub.listen(0);
    const json = { 'content-type': 'application/json', 'x-cairn-token': hub.token };
    await fn({
      hub,
      get: (path) => request(port, { path }),
      post: (path, body, headers = json) => request(port, { method: 'POST', path, body, headers }),
      put: (path, body) => request(port, { method: 'PUT', path, body, headers: json }),
    });
  } finally {
    await hub.close?.();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const brokenCopies = (dir, name) => readdirSync(dir).filter((file) => file.startsWith(`${name}.broken-`));

/* ---------- a. Repair… for an unreadable config.json, settings.json or maintenance.json ---------- */

test('repair-file: an unreadable config.json is previewed (nothing moves), then moved aside; doctor no longer reports it', async () => {
  const w = world({ config: '{"vault": "/x",\n oops}' });
  try {
    await withHub(w, async ({ get, post }) => {
      const before = await get('/api/install');
      assert.ok(JSON.stringify(before.json).includes('config-invalid'), 'doctor reports the unreadable config first');
      const preview = await post('/api/actions/repair-file', { file: 'config', preview: true });
      assert.equal(preview.status, 200);
      const plan = preview.json.data.plan;
      assert.equal(plan.file, 'config');
      assert.equal(plan.broken, true);
      assert.match(plan.reason, /not valid JSON/);
      assert.match(plan.moveTo, /config\.json\.broken-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/);
      assert.match(plan.after, /defaults/);
      assert.deepEqual(preview.json.data.writes.length, 2);
      assert.equal(readFileSync(join(w.home, 'config.json'), 'utf8'), '{"vault": "/x",\n oops}', 'the preview moved nothing');
      assert.equal(brokenCopies(w.home, 'config.json').length, 0);

      const applied = await post('/api/actions/repair-file', { file: 'config' });
      assert.equal(applied.status, 200);
      assert.equal(applied.json.data.result.file, 'config');
      assert.equal(existsSync(join(w.home, 'config.json')), false, 'the unreadable file is gone from its place');
      const [copy] = brokenCopies(w.home, 'config.json');
      assert.ok(copy, 'and kept next to it');
      assert.equal(readFileSync(join(w.home, copy), 'utf8'), '{"vault": "/x",\n oops}', 'byte for byte');
      assert.match(applied.json.notes[0], /was moved to/);

      const after = await get('/api/install');
      assert.ok(!JSON.stringify(after.json).includes('config-invalid'), 'the doctor was read again: the finding is gone');
      const again = await post('/api/actions/repair-file', { file: 'config', preview: true });
      assert.equal(again.status, 409);
      assert.equal(again.json.error.code, 'nothing_to_repair');
    });
  } finally { w.cleanup(); }
});

test('repair-file: invalid hub settings and maintenance.json are moved aside and the defaults read again', async () => {
  const w = world();
  try {
    writeFileSync(join(w.home, 'hub', 'settings.json'), 'garbage{');
    writeFileSync(join(w.home, 'hub', 'maintenance.json'), '[1,2');
    await withHub(w, async ({ get, post }) => {
      const s1 = await get('/api/settings');
      assert.ok(s1.json.notes.some((n) => /are invalid/.test(n)));
      const ok = await post('/api/actions/repair-file', { file: 'settings' });
      assert.equal(ok.status, 200, ok.text);
      const s2 = await get('/api/settings');
      assert.deepEqual(s2.json.notes, [], 'no warning any more');
      assert.equal(s2.json.data.theme, DEFAULT_SETTINGS.theme);
      assert.equal(brokenCopies(join(w.home, 'hub'), 'settings.json').length, 1);

      const m1 = await get('/api/maintenance');
      assert.ok(m1.json.notes.some((n) => /maintenance\.json is not valid JSON/.test(n)));
      const preview = await post('/api/actions/repair-file', { file: 'maintenance', preview: true });
      assert.match(preview.json.data.plan.after, /background job stays off/);
      assert.equal((await post('/api/actions/repair-file', { file: 'maintenance' })).status, 200);
      const m2 = await get('/api/maintenance');
      assert.ok(!m2.json.notes.some((n) => /not valid JSON/.test(n)));
      assert.equal(brokenCopies(join(w.home, 'hub'), 'maintenance.json').length, 1);
    });
  } finally { w.cleanup(); }
});

test('repair-file refuses: a readable or missing file (409), a wrong file name or extra key (400), no token (403)', async () => {
  const w = world({ config: '{"packs":["core"],"futureKey":{"a":1}}' });
  try {
    await withHub(w, async ({ post }) => {
      const healthy = await post('/api/actions/repair-file', { file: 'config', preview: true });
      assert.equal(healthy.status, 409, 'a config with a key this version does not know reads fine: never moved');
      assert.equal(healthy.json.error.code, 'nothing_to_repair');
      const missing = await post('/api/actions/repair-file', { file: 'settings', preview: true });
      assert.equal(missing.status, 409);
      assert.match(missing.json.error.message, /does not exist/);
      for (const body of [{ file: 'ledger' }, { file: '../config' }, {}, { file: 'config', path: '/etc/passwd' }]) {
        const res = await post('/api/actions/repair-file', { ...body, preview: true });
        assert.equal(res.status, 400, JSON.stringify(body));
      }
      const noToken = await post('/api/actions/repair-file', { file: 'config' }, { 'content-type': 'application/json' });
      assert.equal(noToken.status, 403);
      assert.ok(existsSync(join(w.home, 'config.json')), 'nothing moved');
    });
  } finally { w.cleanup(); }
});

test('repair-file core: what counts as unreadable, a fixed-meanwhile file is left alone, copies never collide', () => {
  const w = world({ config: '[1,2]' });
  try {
    assert.equal(repairState(w.home, 'config').broken, true, 'an array is not a config');
    assert.match(repairState(w.home, 'config').reason, /JSON object/);
    writeFileSync(join(w.home, 'config.json'), '');
    assert.equal(repairState(w.home, 'config').broken, false, 'an empty config counts as no settings');
    writeFileSync(join(w.home, 'config.json'), '﻿{"packs":["core"]}');
    assert.equal(repairState(w.home, 'config').broken, false, 'a BOM is fine');

    writeFileSync(join(w.home, 'hub', 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, layout: [], theme: 'neon' }));
    const state = repairState(w.home, 'settings');
    assert.equal(state.broken, true, 'hub settings with a refused value are not read at all: repairable');
    assert.match(state.reason, /refused/);

    writeFileSync(join(w.home, 'hub', 'maintenance.json'), 'null');
    assert.equal(repairState(w.home, 'maintenance').broken, true);
    assert.throws(() => repairState(w.home, 'nope'), /file must be one of/);

    // Fixed by hand between the preview and the apply: refused, the file stays.
    writeFileSync(join(w.home, 'config.json'), '{oops');
    const plan = repairPlan(w.home, 'config');
    writeFileSync(join(w.home, 'config.json'), '{}');
    assert.throws(() => applyRepair(w.home, 'config'), (error) => error.code === 'nothing_to_repair');
    assert.equal(plan.broken, true);

    // Two repairs in the same second: -1, never an overwrite.
    const now = new Date('2026-12-15T10:00:00Z');
    writeFileSync(join(w.home, 'config.json'), '{oops');
    const first = applyRepair(w.home, 'config', { now });
    writeFileSync(join(w.home, 'config.json'), '{oops again');
    const second = applyRepair(w.home, 'config', { now });
    assert.notEqual(first.movedTo, second.movedTo);
    assert.match(second.movedTo, /-1$/);
    assert.equal(readFileSync(first.movedTo, 'utf8'), '{oops');
    assert.equal(brokenName(join(w.home, 'config.json'), now).endsWith('-2'), true);
  } finally { w.cleanup(); }
});

test('repair-file in the hub: preview words, the toast, Setup › Health row, Settings and Background jobs notices', () => {
  const data = { plan: { file: 'config', path: '/h/.cairn/config.json', moveTo: '/h/.cairn/config.json.broken-2026-12-15T10-00-00Z', reason: 'it is not valid JSON (x)', after: 'Cairn starts from its defaults.' } };
  const p = previewModel('repair-file', data);
  assert.match(p.summary, /Cairn config \(config\.json\) cannot be read: it is not valid JSON \(x\)\. Cairn moves it to config\.json\.broken-2026-12-15T10-00-00Z and starts from the defaults for this file; nothing else changes\./);
  assert.equal(p.changes[0].op, 'move');
  assert.deepEqual(p.changes[0].lines.map((l) => l.type), ['del', 'add']);
  assert.match(p.undo, /rename it to config\.json/);
  assert.equal(p.followUp.note, 'Cairn starts from its defaults.');
  assert.deepEqual(repairPreview(data), p);
  const t = resultToast('repair-file', { result: { file: 'settings', movedTo: '/h/.cairn/hub/settings.json.broken-x' } });
  assert.equal(t.title, 'Hub settings repaired');
  assert.match(t.body, /settings\.json\.broken-x/);
  assert.deepEqual(repairToast({ file: 'maintenance' }).title, 'Background jobs file repaired');
  assert.ok(REPAIR_META.config.title);

  // Setup › Health: an unreadable config gets Repair…; a config with one wrong value is fixed by hand.
  const unreadable = { rule: 'config-invalid', severity: 'error', message: '/h/.cairn/config.json is not valid JSON (x)', fix: 'Fix or delete it' };
  const wrongValue = { rule: 'config-invalid', severity: 'error', message: '/h/.cairn/config.json: packs must be a list', fix: 'Fix or delete it' };
  assert.equal(repairableFinding(unreadable), 'config');
  assert.equal(repairableFinding(wrongValue), null);
  assert.equal(repairableFinding({ rule: 'install-manifest-invalid', message: 'not valid JSON' }), null);
  const row = healthChecks({ findings: [unreadable], node: { supported: true, version: '24' } })[0];
  assert.equal(row.action, 'repair-file');
  assert.equal(row.actionLabel, 'Repair…');
  assert.equal(row.repair, 'config');
  const manual = healthChecks({ findings: [wrongValue], node: { supported: true } })[0];
  assert.equal(manual.action, undefined);
  assert.match(ui('screens/setup.mjs'), /c\.action === 'repair-file' \? repairFile\(c\.repair\)/);

  const [sn] = settingsNotices(['hub settings at ~/.cairn/hub/settings.json are invalid (bad); defaults are used until they are saved again']).items;
  assert.equal(sn.repair, 'settings');
  const [mn] = maintenanceNotices(['~/.cairn/hub/maintenance.json is not valid JSON; every background job is off until it is saved again']);
  assert.equal(mn.repair, 'maintenance');
  assert.match(ui('screens/settings.mjs'), /repairFile\(n\.repair, \{ after: \(\) => loadSettings\(\) \}\)/);
  assert.match(ui('components/background.mjs'), /repairFile\(n\.repair/);
  assert.ok(existsSync(new URL('../hub/ui/mock/actions/repair-file.json', import.meta.url)), 'sample mode has a preview too');
});

// GET /api/brain/search/all (palette global search) and GET /api/brain/note?brain=: one search across
// every readable brain, each brain under exactly the privacy rules of its own search.
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { upsertBrain } from '../core/brain/brains.mjs';

// Search excerpts and note text need the hub token (the UI sends it with every call).
let hubToken = '';
function call(port, path) {
  return new Promise((done, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path, headers: { host: `127.0.0.1:${port}`, 'x-cairn-token': hubToken } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end();
  });
}

const note = (title, { classification = 'internal', privacy = null } = {}) => `---\ntype: concept\ntitle: ${title}\nsummary: ${title} about lantern routes.\nclassification: ${classification}\n${privacy ? `privacy: ${privacy}\n` : ''}updated: 2026-12-02\n---\n\n# ${title}\n\nLantern routes and more lantern words.\n`;

function brainDir(root, id, notes) {
  mkdirSync(join(root, 'Knowledge'), { recursive: true });
  mkdirSync(join(root, '_brain'), { recursive: true });
  writeFileSync(join(root, '_brain', 'config.json'), JSON.stringify({ vault_id: id, owner: `${id}-owner`, schema_version: 2 }));
  for (const [title, opts] of notes) writeFileSync(join(root, 'Knowledge', `${title}.md`), note(title, opts));
}

async function startHub(t, { showRestricted }) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-search-all-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(join(home, 'hub'), { recursive: true });
  writeFileSync(join(home, 'hub', 'settings.json'), JSON.stringify({ schema: 'hub-settings/1', theme: 'dark', density: 'comfortable', accent: null, layoutPreset: 'overview', layout: [], showRestricted }));
  const vault = join(sandbox, 'vault');
  brainDir(vault, 'v', [['Own lantern', {}], ['Own red lantern', { privacy: 'red' }]]);
  const pod = join(sandbox, 'pod');
  brainDir(pod, 'pod', [['Pod lantern', {}], ['Pod confidential lantern', { classification: 'confidential' }]]);
  const life = join(sandbox, 'life');
  brainDir(life, 'life', [['Life lantern', { classification: 'confidential' }], ['Life red lantern', { privacy: 'red' }]]);
  upsertBrain({ id: 'data-pod', kind: 'pod', access: 'read', path: pod }, vault);
  upsertBrain({ id: 'life', kind: 'own', access: 'write', path: life }, vault);
  upsertBrain({ id: 'remote', kind: 'provider', access: 'read', url: 'https://example.test/brain' }, vault);
  upsertBrain({ id: 'gone', kind: 'pod', access: 'read', path: join(sandbox, 'missing') }, vault);
  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const hub = createHub({
    home, vault, roots: { copilot: join(sandbox, 'x1'), kiro: join(sandbox, 'x2'), vscode: join(sandbox, 'x3') }, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'),
  });
  hubToken = hub.token;
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  return { port, pod };
}

test('search/all merges every readable brain and keeps each brain\'s privacy rules', async (t) => {
  const { port, pod } = await startHub(t, { showRestricted: false });
  const res = await call(port, '/api/brain/search/all?q=lantern');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const { data } = res.json;
  const titles = data.results.map((r) => r.title).sort();
  assert.deepEqual(titles, ['Life lantern', 'Own lantern', 'Pod lantern']);
  const byTitle = Object.fromEntries(data.results.map((r) => [r.title, r]));
  assert.equal(byTitle['Own lantern'].brain, null);
  assert.equal(byTitle['Own lantern'].activeBrain, true);
  assert.equal(byTitle['Pod lantern'].brain, 'data-pod');
  assert.equal(byTitle['Life lantern'].brain, 'life', 'a brain of your own keeps every classification');
  assert.ok(data.results.every((r) => typeof r.path === 'string' && typeof r.summary === 'string'));
  assert.deepEqual(data.skipped.map((s) => s.id).sort(), ['gone', 'remote']);
  assert.ok(res.json.notes.some((n) => /restricted result/.test(n)), JSON.stringify(res.json.notes));
  assert.equal(existsSync(join(pod, '_brain', 'cache')), false, 'a shared brain never gets a cache');
  const results = data.results.slice().map((r) => r.score);
  assert.deepEqual(results, results.slice().sort((a, b) => b - a), 'merged by score');
});

test('search/all with showRestricted shows red notes of your own brains only, never above a shared ceiling', async (t) => {
  const { port } = await startHub(t, { showRestricted: true });
  const res = await call(port, '/api/brain/search/all?q=lantern&limit=50');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const titles = res.json.data.results.map((r) => r.title);
  assert.ok(titles.includes('Own red lantern'));
  assert.ok(titles.includes('Life red lantern'));
  assert.ok(!titles.includes('Pod confidential lantern'));
});

test('search/all validates q; note?brain= reads another brain without switching, with its ceiling', async (t) => {
  const { port } = await startHub(t, { showRestricted: false });
  assert.equal((await call(port, '/api/brain/search/all?q=')).status, 400);
  assert.equal((await call(port, `/api/brain/search/all?q=${'x'.repeat(201)}`)).status, 400);
  const ok = await call(port, '/api/brain/note?brain=data-pod&mode=summary&path=Knowledge%2FPod%20lantern.md');
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.data.brain, 'data-pod');
  const secret = await call(port, '/api/brain/note?brain=data-pod&mode=summary&path=Knowledge%2FPod%20confidential%20lantern.md');
  assert.equal(secret.status, 404);
  assert.equal((await call(port, '/api/brain/note?brain=nope&mode=summary&path=x.md')).status, 404);
  assert.equal((await call(port, '/api/brain/note?brain=remote&mode=summary&path=x.md')).status, 409);
  const own = await call(port, '/api/brain/note?brain=own&mode=summary&path=Knowledge%2FOwn%20lantern.md');
  assert.equal(own.status, 200);
  assert.equal(own.json.data.brain, null);
  const red = await call(port, '/api/brain/note?brain=life&mode=summary&path=Knowledge%2FLife%20red%20lantern.md');
  assert.equal(red.status, 403, 'red stays behind showRestricted in a brain of your own');
  const context = await call(port, '/api/brain/context');
  assert.equal(context.json.data.activeBrain.id, null, 'reading another brain never switches the active one');
});

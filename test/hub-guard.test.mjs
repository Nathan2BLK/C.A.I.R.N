// One request guard for the whole hub (core/hub/server.mjs guardRequest + its route table), and the
// run token kept away from every child process (core/security/child-env.mjs).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { runHub } from '../cli/commands/hub.mjs';
import { createHub } from '../core/hub/server.mjs';
import { childEnv, INTERNAL_SECRETS, takeSecret } from '../core/security/child-env.mjs';
import { runSupervisor } from '../core/service/supervisor.mjs';
import { spawnLaunch } from '../core/workspace/launch.mjs';

function call(port, { method = 'GET', path, headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolvePromise({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

let root;
let hub;
let port;
before(async () => {
  root = mkdtempSync(join(tmpdir(), 'cairn-guard-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: [] }));
  hub = createHub({ home, roots: { copilot: join(root, 'none'), kiro: join(root, 'none'), claudeCode: join(root, 'none'), vscode: join(root, 'none') }, ledgerPath: join(root, 'ledger.jsonl') });
  ({ port } = await hub.listen(0));
});
after(async () => {
  await hub?.close();
  rmSync(root, { recursive: true, force: true });
});

// A concrete request path for each row of the route table.
const SAMPLE = { '^\\/api\\/proposals\\/(.+)$': '/api/proposals/p-1', '^\\/api\\/jobs\\/(.+)$': '/api/jobs/j-1', '^\\/api\\/actions\\/(.+)$': '/api/actions/doctor', '^\\/api\\/workspace(\\/.*)?$': '/api/workspace' };
const concrete = (row) => (row.path.startsWith('/') ? row.path : SAMPLE[row.path]);

test('guard table: every write and every workspace route needs the token; every row has a decision', () => {
  assert.ok(hub.routes.length > 25);
  for (const row of hub.routes) {
    assert.ok(['open', 'token'].includes(row.auth), `${row.method} ${row.path} has a guard decision`);
    assert.ok(concrete(row), `test sample for ${row.path}`);
    if (row.method !== 'GET') assert.equal(row.auth, 'token', `${row.method} ${row.path} needs the token`);
    if (/workspace/.test(row.path)) assert.equal(row.auth, 'token', `${row.method} ${row.path} needs the token`);
  }
});

test('guard: each token route refuses a request without the token, before doing anything', async () => {
  for (const row of hub.routes.filter((r) => r.auth === 'token')) {
    const path = concrete(row);
    const answer = await call(port, { method: row.method, path, headers: { 'content-type': 'application/json' }, ...(row.method === 'GET' ? {} : { body: { preview: true } }) });
    assert.equal(answer.status, 403, `${row.method} ${path}`);
    assert.equal(answer.json.error.code, 'bad_token');
  }
});

test('guard: a cross-site or same-site browser request is refused, reads and static files included', async () => {
  for (const site of ['cross-site', 'same-site']) {
    for (const path of ['/api/overview', '/api/health', '/api/brain/search/all?q=x', '/app.mjs', '/docs/']) {
      const answer = await call(port, { path, headers: { 'sec-fetch-site': site, 'sec-fetch-mode': 'no-cors' } });
      assert.equal(answer.status, 403, `${site} ${path}`);
      assert.equal(answer.json.error.code, 'bad_origin');
    }
  }
  // A token does not make a cross-site write acceptable.
  const write = await call(port, { method: 'POST', path: '/api/actions/doctor', headers: { 'sec-fetch-site': 'cross-site', 'x-cairn-token': hub.token, 'content-type': 'application/json' }, body: { preview: true } });
  assert.equal(write.status, 403);
  // Navigating to the hub from elsewhere still opens the page, never the API.
  assert.equal((await call(port, { path: '/', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } })).status, 200);
  assert.equal((await call(port, { path: '/api/overview', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } })).status, 403);
  // The hub's own page, a typed address, curl (no header) and the desktop app still read.
  for (const headers of [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, {}]) {
    assert.equal((await call(port, { path: '/api/health', headers })).status, 200, JSON.stringify(headers));
  }
  // An Origin other than the hub's is refused on reads too.
  assert.equal((await call(port, { path: '/api/overview', headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await call(port, { path: '/api/health', headers: { origin: `http://127.0.0.1:${port}` } })).status, 200);
});

test('guard: unknown routes and methods answer 404 and 405, HEAD on the API is 405', async () => {
  assert.equal((await call(port, { path: '/api/nothing' })).status, 404);
  assert.equal((await call(port, { method: 'HEAD', path: '/api/overview' })).status, 405);
  assert.equal((await call(port, { method: 'DELETE', path: '/api/settings' })).status, 405);
  const unknown = await call(port, { method: 'POST', path: '/api/actions/nope', headers: { 'x-cairn-token': hub.token, 'content-type': 'application/json' }, body: {} });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error.code, 'unknown_action');
});

test('childEnv: drops the hub token whatever its case, keeps the rest, returns a new object', () => {
  assert.deepEqual(INTERNAL_SECRETS, ['CAIRN_HUB_TOKEN']);
  const env = { PATH: '/bin', CAIRN_HOME: '/h', CAIRN_HUB_TOKEN: 'secret', cairn_hub_token: 'secret2', HOME: '/u', EMPTY: undefined };
  const out = childEnv(env);
  assert.deepEqual(out, { PATH: '/bin', CAIRN_HOME: '/h', HOME: '/u' });
  assert.notEqual(out, env);
  assert.equal(env.CAIRN_HUB_TOKEN, 'secret', 'the input is not changed');
  const taken = { Cairn_Hub_Token: 'abc', OTHER: '1' };
  assert.equal(takeSecret('CAIRN_HUB_TOKEN', taken), 'abc');
  assert.deepEqual(taken, { OTHER: '1' });
  assert.equal(takeSecret('CAIRN_HUB_TOKEN', taken), undefined);
});

test('childEnv: workspace sessions and every spawnLaunch child get no hub token, even from an explicit env', () => {
  const seen = [];
  spawnLaunch({ file: '/bin/tool', prefix: [] }, ['x'], { cwd: root, env: { PATH: '/bin', CAIRN_HUB_TOKEN: 'leak' }, spawnImpl: (file, args, options) => { seen.push(options.env); return {}; } });
  assert.equal(seen[0].CAIRN_HUB_TOKEN, undefined);
  assert.equal(seen[0].PATH, '/bin');
});

test('the supervised hub reads its token, then removes it from its own environment', async () => {
  const home = join(root, 'supervised');
  mkdirSync(home, { recursive: true });
  const given = 'g'.repeat(43);
  process.env.CAIRN_HUB_TOKEN = given;
  let token = null;
  let left = 'unset';
  const code = await runHub(['--supervised', '--no-open', '--port', '0', '--home', home], {
    log: () => {}, roots: { copilot: join(root, 'none'), kiro: join(root, 'none'), claudeCode: join(root, 'none'), vscode: join(root, 'none') },
    waitForStop: async (h) => { token = h.token; left = process.env.CAIRN_HUB_TOKEN; },
  });
  assert.equal(code, 0);
  assert.equal(token, given, 'the hub uses the supervisor token');
  assert.equal(left, undefined, 'process.env no longer holds it while the hub runs');
});

test('the supervisor gives the hub its token but does not pass on one from its own environment', async () => {
  const home = join(root, 'svc');
  mkdirSync(home, { recursive: true });
  process.env.CAIRN_HUB_TOKEN = 'outer';
  const seen = [];
  try {
    await runSupervisor({
      home, token: 'inner', log: () => {}, signals: { on() {}, off() {} },
      spawnChild: (node, args, options) => {
        seen.push(options.env);
        const listeners = {};
        const child = { pid: 1, once: (event, fn) => { listeners[event] = fn; if (event === 'exit') setImmediate(() => fn(0, null)); }, kill() {} };
        return child;
      },
    });
  } finally {
    delete process.env.CAIRN_HUB_TOKEN;
  }
  assert.equal(seen[0].CAIRN_HUB_TOKEN, 'inner');
  assert.equal(Object.keys(seen[0]).filter((key) => key.toUpperCase() === 'CAIRN_HUB_TOKEN').length, 1);
});

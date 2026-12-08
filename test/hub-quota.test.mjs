import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createHub } from '../core/hub/server.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

// Loopback sockets work (the hub itself); any other host is recorded and refused at once.
const outbound = [];
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' && options !== null ? String(options.host ?? 'localhost') : String(args[1] ?? 'localhost');
  if (['127.0.0.1', 'localhost', '::1'].includes(host) || (typeof options === 'object' && options?.path)) return originalConnect.apply(this, args);
  outbound.push(host);
  process.nextTick(() => this.destroy(Object.assign(new Error('blocked by test'), { code: 'ECONNREFUSED' })));
  return this;
};
const originalFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('fetch is not used by the hub'); };

const TOKEN = `gho_${'HUBFAKETOK'.repeat(3)}`;
const ANSWER = { copilot_plan: 'business', quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
  quota_snapshots: { premium_interactions: { entitlement: 50000, quota_remaining: 32478, unlimited: false } } };
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();

function world() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-quota-'));
  const home = join(root, '.cairn');
  mkdirSync(join(home, 'usage'), { recursive: true });
  const ledgerPath = join(home, 'usage', 'ledger.jsonl');
  writeFileSync(ledgerPath, [
    { tool: 'copilot', session_id: 'a', ts: iso(2), model: 'm', input_tokens: 0, output_tokens: 0, cached: 0, cost_native: 2.42e9, unit: 'nano_aiu', source: 'session-store', call_id: '1' },
    { tool: 'kiro', session_id: 'k', ts: iso(1), model: 'claude-haiku-4.5', input_tokens: 0, output_tokens: 0, cached: 0, cost_native: 0.021549, unit: 'credit' },
  ].map((row) => JSON.stringify(row)).join('\n'));
  const kiroState = join(root, 'Kiro', 'state.vscdb');
  mkdirSync(join(root, 'Kiro'));
  const db = new DatabaseSync(kiroState);
  db.exec('CREATE TABLE ItemTable (key TEXT, value BLOB)');
  db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('kiro.kiroAgent', JSON.stringify({ 'kiro.resourceNotifications.usageState': {
    timestamp: Date.now() - 3 * 3600000, usageBreakdowns: [{ type: 'CREDIT', currentUsage: 0.91, usageLimit: 50, resetDate: '2027-01-01T00:00:00.000Z', overageRate: 0.04, currency: { code: 'USD' } }] } }));
  db.close();
  const roots = { copilot: join(root, 'no-sessions'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode'), kiroState };
  return { root, home, ledgerPath, roots, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function call(port, { method = 'GET', path, body, token }) {
  return new Promise((resolvePromise, reject) => {
    const headers = { host: `127.0.0.1:${port}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { 'x-cairn-token': token } : {}) };
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolvePromise({ status: res.statusCode, text, json: JSON.parse(text) });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

let w;
let hub;
let port;
const transportCalls = [];
let tokenReads = 0;
before(async () => {
  w = world();
  hub = createHub({
    home: w.home, roots: w.roots, ledgerPath: w.ledgerPath, uiDir: join(w.root, 'no-ui'),
    githubQuota: { getToken: async () => { tokenReads += 1; return TOKEN; }, transport: async (request) => { transportCalls.push(request); return { status: 200, body: JSON.stringify(ANSWER) }; } },
  });
  ({ port } = await hub.listen(0));
});
after(async () => {
  await hub?.close();
  w?.cleanup();
  net.Socket.prototype.connect = originalConnect;
  globalThis.fetch = originalFetch;
});

const get = (path) => call(port, { path });
const put = (body) => call(port, { method: 'PUT', path: '/api/settings', body, token: hub.token });
const post = (name, body) => call(port, { method: 'POST', path: `/api/actions/${name}`, body, token: hub.token });

test('GET /api/usage has a quota per tool; GitHub access is off by default and nothing is called', async () => {
  const usage = await get('/api/usage?days=7');
  assert.equal(usage.status, 200, usage.text);
  const { copilot, kiro, note } = usage.json.data.quota;
  assert.equal(copilot.used, 2.42);
  assert.equal(copilot.limit, null);
  assert.equal(copilot.needsQuota, true);
  assert.equal(copilot.github.enabled, false);
  assert.equal(copilot.github.undocumented, true);
  assert.equal(kiro.limit, 50);
  assert.equal(kiro.usedReported, 0.91);
  assert.equal(kiro.source.limit, 'kiro');
  assert.match(note, /never added together/);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(tokenReads, 0, 'the gh token is not read');
  assert.equal(transportCalls.length, 0, 'GitHub is not called');
  assert.deepEqual(outbound, []);
  assert.equal((await post('usage-quota-refresh', {})).status, 409, 'refresh is refused while access is off');
});

test('the Copilot quota entered by hand is validated, merged and used; the GitHub opt-in cannot be set by PUT', async () => {
  for (const body of [{ usage: { copilot: { entitlement: 0 } } }, { usage: { copilot: { resetDay: 40 } } }, { usage: { copilot: { rate: { amount: 0.01, currency: 'euro' } } } }, { usage: { copilot: { password: 'x' } } }]) {
    const response = await put(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.json.error.code, 'invalid_settings');
  }
  const refused = await put({ usage: { copilot: { github: { enabled: true, grantedAt: new Date().toISOString() } } } });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error.message, /usage-quota-access/);

  assert.equal((await put({ usage: { kiro: { rate: { amount: 0.04, currency: 'usd' } } } })).status, 200);
  const saved = await put({ usage: { copilot: { entitlement: 50000, resetDate: '2027-01-01', rate: { amount: 0.01, currency: 'EUR' } } } });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.data.usage.copilot.resetDay, 1);
  assert.deepEqual(saved.json.data.usage.kiro.rate, { amount: 0.04, currency: 'USD' }, 'a Copilot patch keeps the Kiro rate');
  // The UI's own settings save (no usage key) keeps the quota.
  assert.equal((await put({ theme: 'dark' })).json.data.usage.copilot.entitlement, 50000);

  const { copilot } = (await get('/api/usage?days=7')).json.data.quota;
  assert.equal(copilot.limit, 50000);
  assert.equal(copilot.source.limit, 'user-entered');
  assert.equal(copilot.money.currency, 'EUR');
  assert.equal(transportCalls.length, 0);
});

test('a settings file written before quotas existed still loads', async () => {
  const other = world();
  try {
    mkdirSync(join(other.home, 'hub'), { recursive: true });
    writeFileSync(join(other.home, 'hub', 'settings.json'), JSON.stringify({ schema: 'hub-settings/1', theme: 'light', density: 'compact', accent: null, layoutPreset: 'focus', layout: [], showRestricted: false }));
    const local = createHub({ home: other.home, roots: other.roots, ledgerPath: other.ledgerPath, uiDir: join(other.root, 'no-ui') });
    const { port: otherPort } = await local.listen(0);
    try {
      const settings = await call(otherPort, { path: '/api/settings' });
      assert.equal(settings.json.data.theme, 'light');
      assert.deepEqual(settings.json.notes, []);
      assert.equal(settings.json.data.usage.copilot.github.enabled, false);
    } finally {
      await local.close();
    }
  } finally {
    other.cleanup();
  }
});

test('granting GitHub access: the preview explains and changes nothing; the grant fetches from api.github.com only; revoke removes it', async () => {
  const preview = await post('usage-quota-access', { grant: true, preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.match(preview.json.data.plan.undocumented, /not documented/);
  assert.match(preview.json.data.plan.token, /never stored, never logged/);
  assert.match(preview.json.data.plan.frequency, /15 minutes/);
  assert.equal(preview.json.data.command, 'GET https://api.github.com/copilot_internal/user');
  assert.equal(tokenReads, 0, 'a preview reads no token');
  assert.equal((await get('/api/settings')).json.data.usage.copilot.github.enabled, false);
  assert.equal((await post('usage-quota-access', { grant: 'yes' })).status, 400);

  const granted = await post('usage-quota-access', { grant: true });
  assert.equal(granted.status, 200, granted.text);
  assert.equal(granted.json.data.result.github.enabled, true);
  assert.equal(transportCalls.length, 1);
  assert.equal(transportCalls[0].host, 'api.github.com');
  assert.equal(transportCalls[0].path, '/copilot_internal/user');

  const { copilot } = (await get('/api/usage?days=7')).json.data.quota;
  assert.equal(copilot.source.limit, 'github');
  assert.equal(copilot.limit, 50000);
  assert.equal(copilot.usedReported, 17522);
  assert.equal(copilot.github.lastSuccessAt !== null, true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(transportCalls.length, 1, 'no second call within 15 minutes');

  const refreshed = await post('usage-quota-refresh', {});
  assert.equal(refreshed.status, 200);
  assert.equal(transportCalls.length, 2, 'an explicit refresh calls at once');

  const files = [join(w.home, 'usage', 'github-quota.json'), join(w.home, 'hub', 'settings.json')].map((path) => readFileSync(path, 'utf8'));
  for (const text of [...files, granted.text, refreshed.text, (await get('/api/usage?days=7')).text]) assert.equal(text.includes(TOKEN), false, 'the token is never written or returned');

  const revoked = await post('usage-quota-access', { grant: false });
  assert.equal(revoked.status, 200);
  assert.equal(existsSync(join(w.home, 'usage', 'github-quota.json')), false, 'cached numbers are deleted');
  const after = (await get('/api/usage?days=7')).json.data.quota.copilot;
  assert.equal(after.source.limit, 'user-entered');
  assert.equal(after.github.enabled, false);
  assert.deepEqual(outbound, [], 'the fake transport made no real connection');
});

test('with the real transport, an opted-in hub dials api.github.com and nothing else, and falls back with the reason', async () => {
  const other = world();
  outbound.length = 0;
  const local = createHub({ home: other.home, roots: other.roots, ledgerPath: other.ledgerPath, uiDir: join(other.root, 'no-ui'), githubQuota: { getToken: async () => TOKEN, env: {} } });
  const { port: otherPort } = await local.listen(0);
  try {
    const before = await call(otherPort, { path: '/api/usage?days=7' });
    assert.equal(before.status, 200);
    assert.deepEqual(outbound, [], 'off: no outbound connection');
    await call(otherPort, { method: 'PUT', path: '/api/settings', body: { usage: { copilot: { entitlement: 30000 } } }, token: local.token });
    const granted = await call(otherPort, { method: 'POST', path: '/api/actions/usage-quota-access', body: { grant: true }, token: local.token });
    assert.equal(granted.status, 200, granted.text);
    assert.match(granted.json.notes[0], /first fetch failed \(network error/);
    assert.deepEqual([...new Set(outbound)], ['api.github.com']);
    const { copilot } = (await call(otherPort, { path: '/api/usage?days=7' })).json.data.quota;
    assert.equal(copilot.source.limit, 'user-entered');
    assert.equal(copilot.limit, 30000);
    assert.ok(copilot.notes.some((note) => /GitHub quota not available \(network error/.test(note)));
    assert.equal(granted.text.includes(TOKEN), false);
  } finally {
    await local.close();
    other.cleanup();
  }
});

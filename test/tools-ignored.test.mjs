import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { request as httpRequest } from 'node:http';
import { createHub } from '../core/hub/server.mjs';
import { INSTALL_ADAPTERS } from '../adapters/index.mjs';
import { loadConfig, setConfigValue, validateConfig } from '../core/config.mjs';
import { runInstall } from '../core/install/install.mjs';
import { readIgnoredTools, setToolIgnored, withoutIgnoredRows } from '../core/tools/ignored.mjs';
import { creditSources, toolsFacts } from '../hub/ui/lib/model-tools.mjs';

const adapters = [...INSTALL_ADAPTERS];

function fakeHome(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-ignored-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.copilot'), { recursive: true });
  mkdirSync(join(root, '.claude'), { recursive: true });
  mkdirSync(join(root, '.cairn'), { recursive: true });
  writeFileSync(join(root, '.cairn', 'config.json'), '{}\n');
  return { root, home: join(root, '.cairn') };
}

test('ignoredTools: config set takes a comma list and refuses unknown tools, a stored unknown id is kept, null clears', () => {
  const next = setConfigValue(loadConfig({ home: '/nonexistent-cairn-home' }), 'ignoredTools', 'claude-code,kiro');
  assert.deepEqual(next.ignoredTools, ['claude-code', 'kiro']);
  assert.throws(() => setConfigValue(next, 'ignoredTools', 'emacs'), /ignoredTools must list tools/);
  // A tool id a newer Cairn knows: read and kept, not fatal (forward-compatible config).
  assert.equal(validateConfig({ ignoredTools: ['emacs'] }), true);
  assert.throws(() => validateConfig({ ignoredTools: [42] }), /ignoredTools must list tools/);
  assert.deepEqual(setConfigValue(next, 'ignoredTools', 'null').ignoredTools, []);
});

test('an ignored tool gets nothing from install, and what Cairn wrote there before is taken back', async (t) => {
  const { root, home } = fakeHome(t);
  const plugin = join(root, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json');
  await runInstall({ home, adapters, apply: true });
  assert.ok(existsSync(plugin), 'installed into Claude Code first');

  assert.deepEqual(setToolIgnored('claude-code', true, { home }), ['claude-code']);
  assert.deepEqual(readIgnoredTools({ home }), ['claude-code']);
  const result = await runInstall({ home, adapters, apply: true });
  assert.ok(result.skipped.some((s) => s.adapter === 'claude-code' && s.action === 'ignored'));
  assert.equal(existsSync(plugin), false, 'the Claude Code plugin is taken back (with the install backup)');
  assert.ok(existsSync(join(root, '.copilot', 'agents', 'coordinator.agent.md')), 'other tools keep their files');
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  assert.deepEqual(config.ignoredTools, ['claude-code']);

  assert.deepEqual(setToolIgnored('claude-code', false, { home }), []);
  assert.equal('ignoredTools' in JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), false, 'an empty list leaves no key');
  await runInstall({ home, adapters, apply: true });
  assert.ok(existsSync(plugin), 'used again: installed again');
});

test('hub: an ignored tool is absent, never a leftover, and its usage card is left out', () => {
  const doctor = { tools: [
    { id: 'claude-code', name: 'Claude Code', present: false, detected: false, ignored: true, found: true, configured: true },
    { id: 'kiro', name: 'Kiro', present: true, detected: true, configured: true },
  ] };
  const facts = toolsFacts(doctor);
  assert.deepEqual(facts.present, ['kiro']);
  assert.deepEqual(facts.ignored, ['claude-code']);
  assert.deepEqual(facts.leftover, []);
  const cards = creditSources(facts, { 'claude-code': { sessions: 3, unit: 'token', units: { token: { total: 10 } } }, kiro: { sessions: 1, unit: 'credit', units: { credit: { total: 1 } } } });
  assert.deepEqual(cards.map((c) => c.source), ['kiro']);
});

test('usage by agent: a recorded hand-off cost moves from the caller to the agent called', async () => {
  const { usageModel } = await import('../hub/ui/lib/model-usage.mjs');
  const d = {
    days: 7, units: { nano_aiu: { total: 10e9, exact: true } }, byTool: [{ key: 'copilot', rows: 2, cost: { nano_aiu: 10e9 } }],
    sessions: [
      { id: 'a', harness: 'copilot', agent: 'coordinator', rows: 2, dispatches: 2, cost: { nano_aiu: 10e9 },
        calls: [{ order: 1, agent: 'developer', aiuNano: 6e9 }, { order: 2, agent: 'qa', aiuNano: null }] },
    ],
  };
  const m = usageModel(d, { now: new Date('2026-12-15T10:00:00Z') });
  const rows = m.byAgent.flatMap((g) => g.rows ?? g.items ?? []);
  const value = (key) => { const r = rows.find((x) => x.key === key); return r ? (r.value ?? r.values?.[0]?.value) : undefined; };
  assert.equal(value('coordinator'), 4e9, 'the coordinator keeps only its own share');
  assert.equal(value('developer'), 6e9, 'the developer gets its recorded hand-off cost');
});

test('usage by agent: no agent picked and no session log read are two different rows', async () => {
  const { usageModel } = await import('../hub/ui/lib/model-usage.mjs');
  const d = {
    days: 7, units: { nano_aiu: { total: 6e9, exact: true } }, byTool: [{ key: 'copilot', rows: 2, cost: { nano_aiu: 6e9 } }],
    sessions: [
      { id: 'a', harness: 'copilot', agent: null, transcript: true, rows: 1, cost: { nano_aiu: 4e9 } },
      { id: 'b', harness: 'copilot', agent: null, transcript: false, rows: 1, cost: { nano_aiu: 2e9 } },
    ],
  };
  const m = usageModel(d, { now: new Date('2026-12-15T10:00:00Z') });
  const rows = m.byAgent.flatMap((g) => g.rows ?? g.items ?? []);
  assert.equal(rows.find((r) => r.key === '(default)')?.label, 'Default chat, no agent picked');
  assert.equal(rows.find((r) => r.key === '(unknown)')?.label, 'No session log on this computer (1 session)');
});

test('usage rows of a tool switched off are left out everywhere; VS Code and the Copilot app are told apart', () => {
  const rows = [
    { tool: 'claude-code', ts: '2026-12-15T09:00:00Z' },
    { tool: 'copilot', surface: 'vscode', ts: '2026-12-15T09:00:00Z' },
    { tool: 'copilot', surface: 'copilot-cli', ts: '2026-12-15T09:00:00Z' },
    { tool: 'kiro', ts: '2026-12-15T09:00:00Z' },
  ];
  assert.equal(withoutIgnoredRows(rows, []), rows);
  assert.deepEqual(withoutIgnoredRows(rows, ['claude-code']).map((r) => r.tool), ['copilot', 'copilot', 'kiro']);
  assert.deepEqual(withoutIgnoredRows(rows, ['vscode']).map((r) => r.surface ?? r.tool), ['claude-code', 'copilot-cli', 'kiro']);
});

function call(port, method, path, body, token) {
  return new Promise((done, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('hub: switching a tool off takes its files out at once and hides its usage', async (t) => {
  const { root, home } = fakeHome(t);
  const plugin = join(root, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json');
  await runInstall({ home, adapters, apply: true });
  assert.ok(existsSync(plugin));
  const ledgerPath = join(home, 'usage', 'ledger.jsonl');
  mkdirSync(join(home, 'usage'), { recursive: true });
  const ts = new Date(Date.now() - 3_600_000).toISOString();
  writeFileSync(ledgerPath, [
    { tool: 'claude-code', session_id: 'c1', ts, model: 'sonnet', unit: 'token', cost_native: 1000 },
    { tool: 'kiro', session_id: 'k1', ts, model: 'auto', unit: 'credit', cost_native: 2 },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  const ui = join(root, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') };
  const hub = createHub({ home, roots, uiDir: ui, ledgerPath });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const tools = async () => (await call(port, 'GET', '/api/usage?days=7')).json.data.sessions.map((s) => s.harness).sort();
  assert.deepEqual(await tools(), ['claude-code', 'kiro']);
  const preview = await call(port, 'POST', '/api/actions/tool-ignore', { tool: 'claude-code', ignore: true, preview: true }, hub.token);
  assert.equal(preview.status, 200);
  assert.ok(preview.json.data.remove.length > 0, 'the preview lists the files taken out');
  assert.ok(existsSync(plugin), 'a preview changes nothing');
  const applied = await call(port, 'POST', '/api/actions/tool-ignore', { tool: 'claude-code', ignore: true }, hub.token);
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  assert.equal(existsSync(plugin), false, 'the files Cairn wrote leave Claude Code at once');
  assert.deepEqual(await tools(), ['kiro'], 'its usage is hidden');
});

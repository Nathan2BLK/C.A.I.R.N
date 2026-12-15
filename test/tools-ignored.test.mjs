import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { INSTALL_ADAPTERS } from '../adapters/index.mjs';
import { loadConfig, setConfigValue, validateConfig } from '../core/config.mjs';
import { runInstall } from '../core/install/install.mjs';
import { readIgnoredTools, setToolIgnored } from '../core/tools/ignored.mjs';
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

test('ignoredTools: config set takes a comma list, validation refuses unknown tools, null clears', () => {
  const next = setConfigValue(loadConfig({ home: '/nonexistent-cairn-home' }), 'ignoredTools', 'claude-code,kiro');
  assert.deepEqual(next.ignoredTools, ['claude-code', 'kiro']);
  assert.throws(() => validateConfig({ ignoredTools: ['emacs'] }), /ignoredTools must list tools/);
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
  assert.equal(rows.find((r) => r.key === '(unknown)')?.label, 'Not known (no session log)');
});

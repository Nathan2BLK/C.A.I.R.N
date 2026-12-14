import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { collectCopilot } from '../core/usage/copilot.mjs';
import { collectKiro } from '../core/usage/kiro.mjs';
import { aggregateUsage, appendLedger, readLedger } from '../core/usage/ledger.mjs';

const root = fileURLToPath(new URL('./fixtures/usage', import.meta.url));
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const epoch = new Date(0);

test('collectors parse synthetic Copilot and Kiro usage and tolerate malformed lines', () => {
  const copilot = collectCopilot({ root: join(root, 'copilot'), since: epoch });
  const kiro = collectKiro({ root: join(root, 'kiro'), since: epoch });

  assert.deepEqual(copilot, [
    {
      tool: 'copilot',
      session_id: 'session-copilot',
      ts: '2026-12-01T10:00:00Z',
      model: 'claude-test',
      input_tokens: 100,
      output_tokens: 25,
      cached: 65,
      cost_native: 42,
      unit: 'nano_aiu',
    },
    {
      tool: 'copilot',
      session_id: 'session-copilot',
      ts: '2026-12-01T11:00:00Z',
      model: 'gpt-test',
      input_tokens: 20,
      output_tokens: 10,
      cached: 0,
      cost_native: 7,
      unit: 'nano_aiu',
    },
  ]);
  assert.deepEqual(kiro, [{
    tool: 'kiro',
    session_id: 'sess-kiro',
    ts: '2026-12-01T12:00:00Z',
    model: 'kiro-test',
    input_tokens: 12,
    output_tokens: 3,
    cached: 0,
    cost_native: 1.25,
    unit: 'credit',
  }]);
  assert.deepEqual(collectCopilot({
    root: join(root, 'copilot-checkpoint'),
    since: epoch,
  }).map(({ ts, cost_native }) => ({ ts, cost_native })), [
    { ts: '2026-12-01T08:00:00Z', cost_native: 100 },
    { ts: '2026-12-01T09:00:00Z', cost_native: 60 },
  ]);
});

test('ledger appends idempotently and ignores malformed lines', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-usage-ledger-'));
  const ledger = join(sandbox, 'ledger.jsonl');
  const row = collectCopilot({ root: join(root, 'copilot'), since: epoch })[0];
  writeFileSync(ledger, `malformed\n${JSON.stringify({ ts: 'bad' })}\n`);

  assert.equal(appendLedger(ledger, [row, row]).added.length, 1);
  assert.equal(appendLedger(ledger, [row]).added.length, 0);
  assert.deepEqual(readLedger(ledger), [row]);
  rmSync(sandbox, { recursive: true, force: true });
});

test('report aggregation keeps native cost units separate', () => {
  const rows = [
    ...collectCopilot({ root: join(root, 'copilot'), since: epoch }),
    ...collectKiro({ root: join(root, 'kiro'), since: epoch }),
  ];
  assert.deepEqual(aggregateUsage(rows, 'day'), [{
    key: '2026-12-01',
    rows: 3,
    input_tokens: 132,
    output_tokens: 38,
    cached: 65,
    cost: { nano_aiu: 49, credit: 1.25 },
  }]);
  assert.deepEqual(aggregateUsage(rows, 'tool').map(({ key, cost }) => ({ key, cost })), [
    { key: 'copilot', cost: { nano_aiu: 49 } },
    { key: 'kiro', cost: { credit: 1.25 } },
  ]);
});

test('usage CLI collects twice without duplicates and reports JSON', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-usage-cli-'));
  const ledger = join(sandbox, 'usage', 'ledger.jsonl');
  const env = {
    ...process.env,
    CAIRN_COPILOT_SESSIONS: join(root, 'copilot'),
    CAIRN_KIRO_SESSIONS: join(root, 'kiro'),
    CAIRN_USAGE_LEDGER: ledger,
  };
  const first = spawnSync(process.execPath, [cli, 'usage', 'collect', '--json'], { env, encoding: 'utf8' });
  const second = spawnSync(process.execPath, [cli, 'usage', 'collect', '--json'], { env, encoding: 'utf8' });
  const report = spawnSync(process.execPath, [cli, 'usage', 'report', '--by', 'model', '--json'], {
    env,
    encoding: 'utf8',
  });

  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(first.stdout).added, 3);
  assert.equal(JSON.parse(second.stdout).added, 0);
  assert.equal(report.status, 0, report.stderr);
  const body = JSON.parse(report.stdout);
  assert.equal(body.by, 'model');
  assert.deepEqual(body.groups.map(({ key }) => key), ['claude-test', 'gpt-test', 'kiro-test']);
  assert.equal(readFileSync(ledger, 'utf8').trim().split(/\r?\n/).length, 3);
  rmSync(sandbox, { recursive: true, force: true });
});

test('usage CLI rejects invalid options', () => {
  const result = spawnSync(process.execPath, [cli, 'usage', 'report', '--by', 'session'], {
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown report group: session/);
});

test('report aggregation gives a prompt-cache hit rate only where reads and writes are told apart', () => {
  const claude = (cached, write, input) => ({
    tool: 'claude-code', session_id: 's', ts: '2026-12-02T10:00:00.000Z', model: 'm',
    input_tokens: input, output_tokens: 1, cached, cache_write_tokens: write, cost_native: input + write + 1, unit: 'claude_tokens',
  });
  const groups = aggregateUsage([
    claude(900, 50, 50), claude(700, 200, 100),
    { tool: 'kiro', session_id: 'k', ts: '2026-12-02T11:00:00.000Z', model: 'm', input_tokens: 0, output_tokens: 0, cached: 0, cost_native: 1, unit: 'credit' },
  ], 'tool');
  assert.equal(groups.find(({ key }) => key === 'claude-code').cache_hit_rate, 0.8);
  assert.equal('cache_hit_rate' in groups.find(({ key }) => key === 'kiro'), false);
});

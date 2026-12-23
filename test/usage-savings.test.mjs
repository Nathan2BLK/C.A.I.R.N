import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordRetrieval, retrievalSavings, SAVINGS_SCHEMA, sourceSizes, useKey } from '../core/brain/retrieval-usage.mjs';
import { estimateTokens } from '../core/brain/text.mjs';
import { createHub } from '../core/hub/server.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const fixtureVault = fileURLToPath(new URL('./fixtures/vault-v2', import.meta.url));
const NOW = new Date('2026-12-14T12:00:00Z');
const line = (row) => JSON.stringify(row);

function ledger(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-savings-'));
  const path = join(dir, 'retrieval.jsonl');
  writeFileSync(path, `${rows.map((row) => (typeof row === 'string' ? row : line(row))).join('\n')}\n`);
  return { dir, path };
}

const ROWS = [
  // Written before source sizes existed: counted, never estimated.
  { ts: '2026-12-10T10:00:00Z', op: 'ask', surface: 'mcp', brain: 'own', tokens: 900, results: 3 },
  // Measured.
  { ts: '2026-12-11T10:00:00Z', op: 'ask', surface: 'mcp', brain: 'own', tokens: 1000, results: 4, source_tokens: 6000, source_notes: 4 },
  { ts: '2026-12-12T10:00:00Z', op: 'search', surface: 'cli', brain: 'own', tokens: 300, results: 2, source_tokens: 1500, source_notes: 2, source_missing: 1 },
  // Sources smaller than the answer: avoided never goes below 0.
  { ts: '2026-12-12T11:00:00Z', op: 'ask', surface: 'cli', brain: 'own', tokens: 200, results: 0, source_tokens: 0, source_notes: 0 },
  { ts: '2026-12-13T10:00:00Z', op: 'query', surface: 'cli', brain: 'own', tokens: 50, results: 1 },
  // Outside a 7-day window.
  { ts: '2026-11-01T10:00:00Z', op: 'ask', surface: 'cli', brain: 'own', tokens: 10, results: 1, source_tokens: 99, source_notes: 1 },
  '{ broken',
];

test('usage savings: measured rows compared with their sources, old rows not measurable, labelled an estimate', () => {
  const { path } = ledger(ROWS);
  const result = retrievalSavings({ days: 7, path, now: NOW });
  assert.equal(result.schema, SAVINGS_SCHEMA);
  assert.equal(result.estimate, true);
  assert.match(result.method, /^Estimate: /);
  assert.equal(result.questions, 4);
  assert.equal(result.answered, 3);
  assert.deepEqual(result.measured, {
    questions: 3, tokensServed: 1500, tokensOfSources: 7500, tokensAvoided: 5000 + 1200 + 0, ratio: 5, sourceNotes: 6, sourcesUnreadable: 1,
  });
  assert.equal(result.notMeasurable.questions, 1);
  assert.equal(result.notMeasurable.tokensServed, 900);
  assert.equal(result.notMeasurable.reason, 'rows written before Cairn recorded source note sizes');
  // Rows without sizes still arriving lately: the tools run an older Cairn, and the reason says what to do.
  const recent = ledger([{ ts: new Date(NOW.getTime() - 3_600_000).toISOString(), op: 'search', surface: 'mcp', brain: 'own', tokens: 200, results: 2 }]);
  const stale = retrievalSavings({ days: 7, path: recent.path, now: NOW });
  assert.equal(stale.notMeasurable.stillWritten, true);
  assert.deepEqual(stale.notMeasurable.surfaces, { mcp: 1 });
  assert.match(stale.notMeasurable.reason, /the Cairn your tools start is older than this one: restart them/);
  assert.deepEqual(result.otherOperations, { query: 1 });
  assert.equal(result.invalidRows, 1);
  const empty = retrievalSavings({ days: 7, path: join(tmpdir(), 'cairn-no-such-ledger.jsonl'), now: NOW });
  assert.equal(empty.exists, false);
  assert.equal(empty.measured.ratio, null);
  assert.equal(empty.questions, 0);
});

test('usage savings: source sizes count each note once, whole file, and never leave the brain folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-savings-vault-'));
  mkdirSync(join(root, 'Knowledge'));
  const a = '---\ntitle: A\n---\n# A\n' + 'alpha '.repeat(200);
  writeFileSync(join(root, 'Knowledge', 'a.md'), a);
  const sizes = sourceSizes([
    { path: 'Knowledge/a.md' }, { path: 'Knowledge/a.md' }, { path: 'Knowledge/gone.md' }, { path: '../outside.md' }, { title: 'no path' },
  ], () => root);
  assert.deepEqual(sizes, { notes: 1, tokens: estimateTokens(a), missing: 3, keys: [useKey('Knowledge/a.md')] });
  const env = { CAIRN_RETRIEVAL_LEDGER: join(root, 'r.jsonl') };
  const written = recordRetrieval({ op: 'ask', surface: 'cli', answer: 12, results: 1, sources: sizes }, { env, now: NOW });
  assert.equal(written.status, 'written');
  assert.deepEqual(JSON.parse(readFileSync(env.CAIRN_RETRIEVAL_LEDGER, 'utf8')), {
    ts: NOW.toISOString(), op: 'ask', surface: 'cli', brain: 'own', tokens: 12, results: 1, source_tokens: estimateTokens(a), source_notes: 1, source_missing: 3, notes: [useKey('Knowledge/a.md')],
  });
});

test('usage savings: brain ask records its sources, and the CLI reports them (text and --json)', () => {
  const vault = join(mkdtempSync(join(tmpdir(), 'cairn-savings-cli-')), 'vault');
  cpSync(fixtureVault, vault, { recursive: true });
  const usageDir = mkdtempSync(join(tmpdir(), 'cairn-savings-usage-'));
  const env = { ...process.env, CAIRN_BRAIN: vault, CAIRN_USAGE_DIR: usageDir };
  delete env.CAIRN_RETRIEVAL_LEDGER;
  const ask = spawnSync(process.execPath, [cli, 'brain', 'ask', 'descriptive summary', '--json'], { cwd: vault, env, encoding: 'utf8' });
  assert.equal(ask.status, 0, ask.stderr);
  const pack = JSON.parse(ask.stdout);
  assert.ok(pack.results.length > 0, 'the fixture answers the question');
  const [row] = readFileSync(join(usageDir, 'retrieval.jsonl'), 'utf8').trim().split('\n').map((text) => JSON.parse(text));
  const expected = [...new Set(pack.results.map(({ path }) => path))].reduce((sum, path) => sum + estimateTokens(readFileSync(join(vault, path), 'utf8')), 0);
  assert.equal(row.source_tokens, expected);
  assert.equal(row.source_notes, new Set(pack.results.map(({ path }) => path)).size);
  const json = spawnSync(process.execPath, [cli, 'usage', 'savings', '--days', '7', '--json'], { env, encoding: 'utf8' });
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.questions, 1);
  assert.equal(report.measured.tokensOfSources, expected);
  assert.equal(report.measured.tokensServed, row.tokens);
  const text = spawnSync(process.execPath, [cli, 'usage', 'savings'], { env, encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /estimate: 1 question\(s\) to the brain, 1 answered from it/);
  assert.match(text.stdout, /Method: Estimate: /);
  const bad = spawnSync(process.execPath, [cli, 'usage', 'savings', '--days', '0'], { env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
});

test('usage savings: MCP brain_search and brain_ask record their sources too', async () => {
  const vault = join(mkdtempSync(join(tmpdir(), 'cairn-savings-mcp-')), 'vault');
  cpSync(fixtureVault, vault, { recursive: true });
  const ledgerPath = join(mkdtempSync(join(tmpdir(), 'cairn-savings-mcp-usage-')), 'retrieval.jsonl');
  const previous = process.env.CAIRN_RETRIEVAL_LEDGER;
  process.env.CAIRN_RETRIEVAL_LEDGER = ledgerPath;
  try {
    await callBrainTool(vault, 'brain_search', { query: 'descriptive summary' });
    await callBrainTool(vault, 'brain_ask', { query: 'descriptive summary' });
  } finally {
    if (previous === undefined) delete process.env.CAIRN_RETRIEVAL_LEDGER;
    else process.env.CAIRN_RETRIEVAL_LEDGER = previous;
  }
  const size = estimateTokens(readFileSync(join(vault, 'Knowledge', 'Valid.md'), 'utf8'));
  const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((text) => JSON.parse(text));
  assert.deepEqual(rows.map(({ op, surface, source_tokens: tokens, source_notes: notes }) => [op, surface, tokens, notes]), [
    ['search', 'mcp', size, 1], ['ask', 'mcp', size, 1],
  ]);
});

function get(port, path) {
  return new Promise((resolvePromise, reject) => {
    httpRequest({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    }).on('error', reject).end();
  });
}

test('usage savings: GET /api/usage/savings reads the retrieval ledger next to the usage ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-savings-hub-'));
  const home = join(root, '.cairn');
  mkdirSync(join(home, 'usage'), { recursive: true });
  writeFileSync(join(home, 'usage', 'retrieval.jsonl'), `${ROWS.filter((row) => typeof row !== 'string').map(line).join('\n')}\n`);
  const previous = process.env.CAIRN_RETRIEVAL_LEDGER;
  delete process.env.CAIRN_RETRIEVAL_LEDGER;
  const roots = { copilot: join(root, 'none'), kiro: join(root, 'none'), vscode: join(root, 'none'), kiroState: join(root, 'none.vscdb') };
  const hub = createHub({ home, roots, ledgerPath: join(home, 'usage', 'ledger.jsonl'), uiDir: join(root, 'no-ui'), adapters: [], now: () => NOW });
  try {
    const { port } = await hub.listen(0);
    const ok = await get(port, '/api/usage/savings?days=7');
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.measured.tokensAvoided, 6200);
    assert.equal(ok.json.data.notMeasurable.questions, 1);
    assert.ok(ok.json.notes.some((note) => note.startsWith('Estimate: ')));
    assert.ok(ok.json.notes.some((note) => /not measurable/.test(note)));
    assert.equal((await get(port, '/api/usage/savings?days=0')).status, 400);
  } finally {
    await hub.close();
    if (previous !== undefined) process.env.CAIRN_RETRIEVAL_LEDGER = previous;
  }
});

// `cairn usage whatif`: Claude Code tokens priced with the model that ran and with another, from a
// fixture catalogue's price blocks. The contract: per-kind arithmetic, "no price" when a model has none,
// an estimate label and method line, other tools counted apart and never priced, the price block
// validated in pack catalogues, and no shipped catalogue carrying a price.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readModelsContribution } from '../core/config/pack-models.mjs';
import { findPrice, priceTokens, usageWhatif, WHATIF_METHOD } from '../core/usage/whatif.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'cli', 'bin', 'cairn.mjs');
const NOW = new Date();
const ts = (hoursAgo) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
// Fixture prices, made up for the test: round numbers so the arithmetic is checkable by hand.
const SMALL = { currency: 'USD', input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 };
const BIG = { currency: 'USD', input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };
const CATALOGUE = [{ id: 'fixture-small', price: SMALL }, { id: 'fixture-big', price: BIG }, { id: 'fixture-free-note', cost: '1x' }];
const claudeRow = (model, extra = {}) => ({
  tool: 'claude-code', session_id: 's1', ts: ts(1), model, input_tokens: 1_000_000, output_tokens: 200_000,
  cached: 2_000_000, cache_write_tokens: 100_000, cost_native: 1_300_000, unit: 'token', ...extra,
});
const ROWS = [
  claudeRow('fixture-small-20260101'),
  claudeRow('fixture-small', { session_id: 's2', input_tokens: 0, output_tokens: 0, cached: 0, cache_write_tokens: 0 }),
  { tool: 'copilot', session_id: 'c1', ts: ts(2), model: 'x', input_tokens: 5, output_tokens: 5, cached: 0, cost_native: 2e9, unit: 'nano_aiu' },
  claudeRow('fixture-small', { session_id: 'old', ts: new Date(NOW.getTime() - 40 * 86_400_000).toISOString() }),
];

test('whatif prices every token kind per million and compares with the model that ran', () => {
  // 1M input x 1 + 0.2M output x 5 + 2M cache reads x 0.1 + 0.1M cache writes x 1.25 = 2.325 USD
  assert.equal(priceTokens({ input: 1_000_000, output: 200_000, cacheRead: 2_000_000, cacheWrite: 100_000 }, SMALL), 2.325);
  const result = usageWhatif({ rows: ROWS, catalogue: CATALOGUE, target: { model: 'fixture-big', source: 'model' }, days: 30, now: NOW });
  assert.equal(result.estimate, true);
  assert.equal(result.method, WHATIF_METHOD);
  assert.equal(result.rows, 2, 'only Claude Code rows of the window');
  assert.deepEqual(result.tokens, { input: 1_000_000, output: 200_000, cacheRead: 2_000_000, cacheWrite: 100_000 });
  assert.deepEqual(result.current.cost, { USD: 2.325 });
  assert.equal(result.current.byModel.find(({ model }) => model === 'fixture-small-20260101').priceOf, 'fixture-small', 'a dated id takes its base price');
  const [big] = result.scenarios;
  assert.equal(big.cost, 23.25);
  assert.equal(big.difference, 20.925);
  assert.deepEqual(result.excluded.otherTools, { copilot: 1 }, 'Copilot rows are counted apart, never priced');
});

test('whatif says no price for a model without a price block and shows no difference then', () => {
  const unknown = usageWhatif({ rows: ROWS, catalogue: CATALOGUE, target: { model: 'fixture-free-note', source: 'model' }, now: NOW });
  assert.equal(unknown.scenarios[0].cost, null);
  assert.equal(unknown.scenarios[0].note, 'no price');
  const unpricedRun = usageWhatif({ rows: [claudeRow('somewhere-else')], catalogue: CATALOGUE, target: { model: 'fixture-big', source: 'model' }, now: NOW });
  assert.equal(unpricedRun.current.unpriced.rows, 1);
  assert.equal(unpricedRun.scenarios[0].difference, null);
  assert.match(unpricedRun.scenarios[0].differenceNote, /without a price/);
  const all = usageWhatif({ rows: ROWS, catalogue: CATALOGUE, now: NOW });
  assert.deepEqual(all.scenarios.map(({ model }) => model), ['fixture-small', 'fixture-big'], 'no target: every priced model is compared');
  assert.equal(findPrice('fixture-small-extra', CATALOGUE), null, 'only an 8-digit date suffix inherits a price');
  assert.deepEqual(usageWhatif({ rows: ROWS, catalogue: [], now: NOW }).scenarios, []);
});

test('the price block is validated in pack catalogues', () => {
  const ok = readModelsContribution({ schema: 'cairn.models/1', catalogs: { 'claude-code': [{ id: 'm', price: { ...SMALL, asOf: '2026-12-01' } }] } });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.models.catalogs['claude-code'], [{ id: 'm', price: { ...SMALL, asOf: '2026-12-01' } }]);
  for (const [price, message] of [
    [{ ...SMALL, currency: 'dollars' }, /currency must be a three-letter/],
    [{ ...SMALL, output: -1 }, /output must be a number of 0 or more/],
    [{ currency: 'USD', input: 1, output: 1, cacheRead: 1 }, /cacheWrite must be a number/],
    [{ ...SMALL, discount: 0.5 }, /unknown key "discount"/],
    [{ ...SMALL, asOf: 'yesterday' }, /asOf must be a date/],
  ]) {
    const { problems } = readModelsContribution({ schema: 'cairn.models/1', catalogs: { 'claude-code': [{ id: 'm', price }] } });
    assert.match(problems.join('\n'), message);
  }
});

test('no catalogue shipped with Cairn carries a price: prices come from the organisation that pays them', () => {
  for (const file of globSync('packs/*/pack.json', { cwd: ROOT })) {
    const manifest = JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
    const models = manifest.contributes?.models;
    if (!models) continue;
    const path = join(ROOT, file, '..', models);
    if (!existsSync(path)) continue;
    assert.ok(!/"price"\s*:/.test(readFileSync(path, 'utf8')), `${file}: a shipped catalogue has no price block`);
  }
});

test('cairn usage whatif reads the ledger and the catalogue of a --home, labels the estimate, refuses both --tier and --model', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-whatif-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'usage'));
  writeFileSync(join(home, 'usage', 'ledger.jsonl'), `${ROWS.map((row) => JSON.stringify(row)).join('\n')}\n`);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { available: { 'claude-code': CATALOGUE }, modelMappings: { 'claude-code': { deep: 'fixture-big' } } } }));
  const env = { ...process.env };
  for (const key of ['CAIRN_HOME', 'CAIRN_USAGE_DIR', 'CAIRN_USAGE_LEDGER']) delete env[key];
  const run = (...args) => spawnSync(process.execPath, [CLI, 'usage', 'whatif', '--home', home, ...args], { encoding: 'utf8', env });

  const json = run('--tier', 'deep', '--json');
  assert.equal(json.status, 0, json.stderr);
  const result = JSON.parse(json.stdout);
  assert.deepEqual(result.target, { model: 'fixture-big', source: 'tier', tier: 'deep' }, 'the tier resolves through the mappings');
  assert.equal(result.scenarios[0].cost, 23.25);

  const text = run('--model', 'nobody-priced');
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /\(estimate\)/);
  assert.match(text.stdout, /Same tokens on nobody-priced: no price\./);
  assert.match(text.stdout, /Not priced, never mixed in: copilot 1 row\(s\)/);
  assert.match(text.stdout, /Method: Estimate:/);
  assert.doesNotMatch(text.stdout, /AIU/);

  assert.equal(run('--tier', 'deep', '--model', 'x').status, 1);
  assert.equal(run('--tier', 'huge').status, 1);
  assert.equal(run('--days', '0').status, 1);
});

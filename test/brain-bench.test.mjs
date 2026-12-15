import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEFAULT_PACK_BUDGET } from '../core/brain/pack.mjs';
import { formatBench, generateBrain, percentile, runBench } from '../scripts/brain-bench.mjs';

// Budgets for the CI-sized brain (2 000 notes), about 10x what a shared CI runner takes, so only a real
// regression (an index that rescans everything per note, a search that reads every note) trips them.
// docs/BENCHMARK.md keeps the measured numbers at 10 000 and 50 000 notes.
const BUDGET = { buildMs: 30_000, incrementalMs: 10_000, askP95Ms: 5_000, routeP95Ms: 500, foundTarget: 0.7 };

test('brain bench: a 2 000-note multilingual brain stays within its time budgets and every pack within its token budget', async () => {
  const result = await runBench({ notes: 2_000, queries: 15, pods: 2, podNotes: 100, otherBrainQueries: 2 });
  assert.equal(result.brain.notes, 2_000);
  assert.equal(result.index.indexed, 2_000, 'every generated note is indexed');
  assert.equal(result.index.skipped, 0);
  assert.equal(result.index.incrementalStatus, 'updated');
  assert.ok(result.index.buildMs < BUDGET.buildMs, `index build ${result.index.buildMs} ms`);
  assert.ok(result.index.incrementalMs < BUDGET.incrementalMs, `incremental index ${result.index.incrementalMs} ms`);
  assert.ok(result.ask.p95 < BUDGET.askP95Ms, `brain ask p95 ${result.ask.p95} ms`);
  assert.ok(result.askWatched.p95 < BUDGET.askP95Ms, `watched ask p95 ${result.askWatched.p95} ms`);
  assert.ok(result.route.p95 < BUDGET.routeP95Ms, `route p95 ${result.route.p95} ms`);
  assert.ok(result.ask.foundTarget >= BUDGET.foundTarget, `source note in the pack for ${result.ask.foundTarget * 100} % of questions`);
  assert.equal(result.tokens.budget, DEFAULT_PACK_BUDGET);
  assert.ok(result.tokens.max <= result.tokens.budget, `pack of ${result.tokens.max} tokens over the ${result.tokens.budget} budget`);
  assert.equal(result.tokens.overBudget, 0);
  assert.match(formatBench(result), /Pack tokens: .* of a 2000 budget; over budget: 0/);
});

test('brain bench: the synthetic brain is the same for the same seed, and multilingual', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-bench-seed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = generateBrain(join(dir, 'a'), { notes: 200, seed: 3 });
  const second = generateBrain(join(dir, 'b'), { notes: 200, seed: 3 });
  assert.deepEqual(first.languages, second.languages);
  for (const folder of readdirSync(join(dir, 'a')).filter((name) => !name.startsWith('_'))) {
    for (const file of readdirSync(join(dir, 'a', folder))) {
      assert.equal(readFileSync(join(dir, 'a', folder, file), 'utf8'), readFileSync(join(dir, 'b', folder, file), 'utf8'));
    }
  }
  assert.deepEqual(Object.keys(first.languages).sort(), ['en', 'fr', 'ja', 'zh']);
  assert.equal(percentile([5, 1, 3, 2, 4], 0.5), 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 0.95), 5);
});

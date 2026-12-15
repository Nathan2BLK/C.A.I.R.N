// `cairn showcase`: the contract. On a `cairn demo` sandbox it writes the five files, every README
// number is the value the core function behind its source command gives, usage stays per tool in its
// own unit, missing data says "no data", brain content above internal never shows, and a non-empty
// folder is refused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brainMap } from '../core/brain/map.mjs';
import { retrievalSavings } from '../core/brain/retrieval-usage.mjs';
import { createDemo } from '../core/demo/demo.mjs';
import { SHOWCASE_FILES, buildShowcase, formatNumber } from '../core/showcase/showcase.mjs';
import { claudeTotals, summarizeClaudeSessions } from '../core/usage/claude-code.mjs';
import { readLedger } from '../core/usage/ledger.mjs';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const NOW = new Date('2026-12-14T12:00:00Z');
const temporary = (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-showcase-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// A clean environment: no variable of the person running the tests points at a real home or brain.
function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of ['CAIRN_BRAIN', 'CAIRN_HOME', 'CAIRN_USAGE_DIR', 'CAIRN_USAGE_LEDGER', 'CAIRN_RETRIEVAL_LEDGER']) if (!(key in extra)) delete env[key];
  return env;
}
const run = (args, cwd, env) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(env), encoding: 'utf8' });
const row = (readme, label) => readme.split('\n').find((line) => line.startsWith(`| ${label}`));

test('showcase on a cairn demo writes every file and the README numbers match the core functions', (t) => {
  const dir = temporary(t);
  const demo = createDemo({ dir: join(dir, 'demo'), now: new Date() });
  // A retrieval ledger with one measured and one old row, so the savings line has data.
  const ts = new Date().toISOString();
  writeFileSync(join(demo.home, 'usage', 'retrieval.jsonl'), `${JSON.stringify({ ts, op: 'ask', surface: 'cli', tokens: 100, results: 2, source_tokens: 900, source_notes: 2 })}\n${JSON.stringify({ ts, op: 'search', surface: 'cli', tokens: 50, results: 0 })}\n`);
  const out = join(dir, 'out');
  const result = run(['showcase', '--home', demo.home, '--out', out, '--json'], dir);
  assert.equal(result.status, 0, result.stderr);
  const json = JSON.parse(result.stdout);
  for (const name of SHOWCASE_FILES) assert.ok(existsSync(join(out, name)), `${name} written`);
  assert.equal(realpathSync.native(json.vault), realpathSync.native(demo.vault), 'the vault of the demo home config is used');

  const readme = readFileSync(join(out, 'README.md'), 'utf8');
  const numbers = JSON.parse(readFileSync(join(out, 'numbers.json'), 'utf8'));
  assert.equal(numbers.schema, 'cairn.showcase/1');
  for (const item of numbers.numbers) {
    assert.ok(item.source.startsWith('cairn '), `${item.id} names its source command`);
    assert.match(item.date, /^\d{4}-\d{2}-\d{2}$/, `${item.id} has a date`);
    assert.ok(item.value !== null || item.reason, `${item.id} says why it has no data`);
  }
  const byId = Object.fromEntries(numbers.numbers.map((item) => [item.id, item]));

  // Usage: the same session summary as `cairn usage report`, per tool, never mixed.
  const rows = readLedger(demo.ledger);
  const claude = claudeTotals(summarizeClaudeSessions(rows));
  assert.equal(byId['usage.claude-code.tokens'].value, claude.tokens.total);
  assert.equal(byId['usage.claude-code.sessions'].value, claude.sessions);
  assert.ok(row(readme, 'claude-code tokens').includes(`| ${formatNumber(claude.tokens.total)} | tokens |`));
  const aiu = rows.filter((r) => r.tool === 'copilot').reduce((sum, r) => sum + r.cost_native, 0) / 1e9;
  assert.equal(byId['usage.copilot.AIU'].value, aiu);
  assert.ok(row(readme, 'copilot AIU').includes(`| ${formatNumber(aiu)} | AIU |`));
  assert.equal(byId['usage.kiro.credits'].unit, 'credits');
  for (const item of numbers.numbers.filter(({ id }) => id.startsWith('usage.'))) assert.equal(item.id.split('.').length, 3, 'usage numbers are per tool');
  assert.ok(!numbers.numbers.some((item) => /total/i.test(item.id)), 'no total across tools');
  assert.match(readme, /sample data from cairn demo/, 'sample rows are called out');

  // Brain: the notes brain map counts (public and internal only).
  const map = brainMap(demo.vault, { id: 'own' });
  assert.equal(byId['brain.notes'].value, map.total.notes);
  assert.ok(row(readme, 'Brain notes').includes(`| ${formatNumber(map.total.notes)} | notes |`));

  // Savings: the same function as `cairn usage savings`, labelled an estimate, with its method line.
  const savings = retrievalSavings({ days: 30, path: join(demo.home, 'usage', 'retrieval.jsonl') });
  assert.equal(byId['brain.questions'].value, savings.questions);
  assert.equal(byId['brain.answered'].value, savings.answered);
  assert.equal(byId['savings.tokensAvoided'].value, savings.measured.tokensAvoided);
  assert.equal(savings.measured.tokensAvoided, 800);
  assert.ok(row(readme, 'Tokens the brain avoided (estimate)').includes('| 800 | tokens |'));
  assert.ok(readme.includes(`Savings method: ${savings.method}`));

  // No baseline in a demo: the gates say no data, with the reason.
  assert.equal(byId['gates.g1'].value, null);
  assert.match(row(readme, 'Quality gate G1'), /no data \(no baseline report saved yet\)/);

  assert.match(readFileSync(join(out, 'team.mmd'), 'utf8'), /^---\ntitle: "Cairn team"/);
  assert.match(readFileSync(join(out, 'brain-map.mmd'), 'utf8'), /flowchart LR/);
  assert.match(readFileSync(join(out, 'timeline.mmd'), 'utf8'), /^timeline\n/);
});

test('showcase reads the latest baseline verdicts and keeps confidential notes out', (t) => {
  const dir = temporary(t);
  const demo = createDemo({ dir: join(dir, 'demo'), now: NOW });
  mkdirSync(join(demo.home, 'evals', 'results'), { recursive: true });
  writeFileSync(join(demo.home, 'evals', 'results', 'baseline-2026-12-01.json'), JSON.stringify({ generated: '2026-12-01T10:00:00Z', gates: { g1: { verdict: 'met' }, g2: { verdict: 'not met' } } }));
  writeFileSync(join(demo.vault, 'Knowledge', 'Secret plan.md'), '---\nid: 01938000-0000-7000-8000-000000000099\ntype: decision\nsummary: A confidential decision that must never reach a slide.\nowner: demo\nclassification: confidential\nprivacy: green\nstatus: active\ncreated: 2026-02-01\nupdated: 2026-02-01\n---\n# Secret plan\n\nHidden [[Upload service]].\n');
  const showcase = buildShowcase({ home: demo.home, vault: demo.vault, now: NOW, env: cleanEnv() });
  const byId = Object.fromEntries(showcase.numbers.map((item) => [item.id, item]));
  assert.equal(byId['gates.g1'].value, 'met');
  assert.equal(byId['gates.g2'].value, 'not met');
  assert.equal(byId['gates.g1'].date, '2026-12-01', 'a verdict carries the date of its report');
  assert.equal(byId['brain.withheld'].value, 1);
  for (const name of SHOWCASE_FILES) assert.ok(!showcase.files[name].includes('Secret plan'), `${name} shows no confidential note`);
  assert.match(showcase.files['README.md'], /\| Quality gate G2, behaviour \| not met \| verdict \| `cairn eval baseline` \| 2026-12-01 \|/);
});

test('showcase says no data without a ledger or a brain, and refuses a non-empty folder', (t) => {
  const dir = temporary(t);
  const home = join(dir, 'home');
  mkdirSync(home);
  const showcase = buildShowcase({ home, now: NOW, env: cleanEnv() });
  const nulls = showcase.numbers.filter(({ value }) => value === null).map(({ id }) => id);
  for (const id of ['usage', 'brain.answered', 'savings.tokensAvoided', 'gates.g1']) assert.ok(nulls.includes(id), `${id} has no data`);
  assert.match(showcase.files['README.md'], /no data \(no usage ledger at /);

  const out = join(dir, 'full');
  mkdirSync(out);
  writeFileSync(join(out, 'keep.txt'), 'mine');
  const result = run(['showcase', '--home', home, '--out', out], dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Refused: .* is not empty/);
  assert.equal(readFileSync(join(out, 'keep.txt'), 'utf8'), 'mine');
  assert.equal(run(['showcase', '--days', '0', '--home', home, '--out', join(dir, 'x')], dir).status, 1);
});

test('showcase defaults to ./cairn-showcase-<date> in the current folder', (t) => {
  const dir = temporary(t);
  const home = join(dir, 'home');
  mkdirSync(home);
  const result = run(['showcase', '--home', home, '--json'], dir);
  assert.equal(result.status, 0, result.stderr);
  const { out, day } = JSON.parse(result.stdout);
  assert.equal(realpathSync.native(out), join(dir, `cairn-showcase-${day}`));
  // Run again the same day: the next free folder, not a refusal (finding 28).
  const again = run(['showcase', '--home', home, '--json'], dir);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(realpathSync.native(JSON.parse(again.stdout).out), join(dir, `cairn-showcase-${day}-2`));
});

test('showcase says why --days is refused (finding 29)', (t) => {
  const dir = temporary(t);
  for (const days of ['0', 'abc', '99999']) {
    const result = run(['showcase', '--days', days, '--home', join(dir, 'home'), '--out', join(dir, 'x')], dir);
    assert.equal(result.status, 1, days);
    assert.match(result.stderr, /--days must be an integer from 1 to 3650/, days);
  }
});

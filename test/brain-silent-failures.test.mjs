import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Brain commands never fail silently: a config that cannot be read is named, a search without a hit says so.
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const run = (args, env) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: '', ...env } });

test('brain commands name an unreadable config instead of a bare "No vault found"; an empty search says so', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-silent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  mkdirSync(home);
  const vault = join(root, 'brain');
  assert.equal(run(['init', '--vault', vault], { CAIRN_HOME: home }).status, 0);
  writeFileSync(join(home, 'config.json'), '{"vault": ');
  const broken = run(['brain', 'info'], { CAIRN_HOME: home });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /No vault found: Cannot read .*config\.json.*Fix or delete it/);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault }));
  const empty = run(['brain', 'search', 'zzqqxxnothing'], { CAIRN_HOME: home });
  assert.equal(empty.status, 0);
  assert.equal(empty.stdout, '');
  assert.match(empty.stderr, /No results for "zzqqxxnothing"/);
});

test('a privacy ceiling that is not green, orange or red names the refused value and what it likely meant', async () => {
  const { ceilingProblem, normalizeCard } = await import('../core/brain/cards.mjs');
  assert.equal(ceilingProblem('restricted'), 'privacyCeiling "restricted" is not green, orange or red. "restricted" is a note classification, not a privacy level. The most private level is red. Set it to green, orange or red (for "restricted": red); until then orange is used.');
  assert.match(ceilingProblem('confidential'), /note classification, not a privacy level[\s\S]*\(for "confidential": red\)/);
  assert.match(ceilingProblem('Red'), /Write it in lower case: "red"/);
  assert.equal(ceilingProblem('banana'), 'privacyCeiling "banana" is not green, orange or red. The most private level is red. Set it to green, orange or red; until then orange is used.');
  assert.doesNotMatch(ceilingProblem('banana'), /classification/, 'only a classification word is called one');
  if (typeof normalizeCard === 'function') assert.match(normalizeCard({ privacyCeiling: 'public' }).problems.join(' '), /"public".*\(for "public": green\)/);
});

test('cardFix says where to fix a card; problemSentence ends a problem with one full stop', async () => {
  const { cardFix, problemSentence } = await import('../core/brain/cards.mjs');
  assert.match(cardFix({ own: true }), /^edit _brain\/card\.json in your vault, then run cairn brain doctor/);
  assert.match(cardFix({ own: false }), /^edit _brain\/card\.json in the brain, then run cairn brain card sync/);
  assert.equal(problemSentence('scope must be a sentence'), 'scope must be a sentence.');
  assert.equal(problemSentence('It ends here.'), 'It ends here.');
});

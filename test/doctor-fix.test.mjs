import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { applyDoctorFixes, collectFindings, FIX_STEP_TIMEOUT_MS, FIX_STEPS, fixStepFor, planDoctorFixes } from '../core/doctor-fix.mjs';
import { GIT_TIMEOUT_MS, gitOptions } from '../core/install/backup.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function cairn(args, env = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: '', ...env } });
}

function brain(root, name, card) {
  const vault = join(root, name);
  mkdirSync(join(vault, '_brain'), { recursive: true });
  mkdirSync(join(vault, 'Knowledge'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: name, owner: 'test-owner' }));
  if (card) writeFileSync(join(vault, '_brain', 'card.json'), JSON.stringify({ schema: 'cairn.brain-card/1', scope: `${name} brain`, ...card }));
  return vault;
}

const note = (title, body) => `---\ntype: concept\nsummary: ${title}\nprivacy: green\nclassification: internal\n---\n# ${title}\n\n${body}\n`;

// A fake home with something for every kind of step: an installed file deleted (drift), a brain with no
// search index, a registered brain whose card changed since the registry copied it, and two near-duplicate
// notes (a finding with a fix hint that is not on the allowlist).
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-doctor-fix-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const installed = cairn(['install', '--apply', '--home', home]);
  assert.equal(installed.status, 0, installed.stderr);
  const steering = join(home, '.kiro', 'steering', 'cairn.md');
  assert.ok(existsSync(steering));
  rmSync(steering);
  const vault = brain(root, 'vault', { topics: ['work'], vocabulary: ['deploy', 'release', 'gateway'] });
  const text = 'The release train leaves every second Tuesday after the gateway checks pass and the owner signs off on the changelog entries for every service.';
  writeFileSync(join(vault, 'Knowledge', 'Release train.md'), note('Release train', text));
  writeFileSync(join(vault, 'Knowledge', 'Release train copy.md'), note('Release train copy', text));
  const pod = brain(root, 'pod', { topics: ['money'], vocabulary: ['invoice', 'budget', 'tax'] });
  const added = cairn(['brain', 'add', 'money', '--kind', 'pod', '--path', pod, '--access', 'read'], { CAIRN_HOME: home, CAIRN_BRAIN: vault });
  assert.equal(added.status, 0, added.stderr);
  const synced = cairn(['brain', 'card', 'sync'], { CAIRN_HOME: home, CAIRN_BRAIN: vault });
  assert.equal(synced.status, 0, synced.stderr);
  writeFileSync(join(pod, '_brain', 'card.json'), JSON.stringify({ schema: 'cairn.brain-card/1', scope: 'pod brain', topics: ['money'], vocabulary: ['invoice', 'budget', 'tax', 'pension'] }));
  return { home, vault, steering, pod };
}

const doctorFix = (home, vault, ...extra) => cairn(['doctor', '--fix', ...extra, '--json', '--home', home, '--vault', vault], { CAIRN_HOME: home });

test('doctor --fix shows the plan and changes nothing; --apply runs only the allowlisted steps and clears what they fix', (t) => {
  const { home, vault, steering } = fixture(t);

  const dry = doctorFix(home, vault);
  assert.equal(dry.status, 0, dry.stderr);
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.steps.map(({ id }) => id), ['install-apply', 'brain-card-sync', 'brain-index']);
  assert.deepEqual(plan.steps.find(({ id }) => id === 'install-apply').fixes.map(({ rule }) => rule), ['installed-drift']);
  assert.deepEqual(plan.steps.find(({ id }) => id === 'brain-card-sync').fixes.map(({ rule }) => rule), ['card-copy-stale']);
  assert.deepEqual(plan.steps.find(({ id }) => id === 'brain-index').fixes.map(({ rule }) => rule), ['index-missing']);
  for (const step of plan.steps) {
    assert.equal(step.network, false);
    assert.ok(step.writes.length > 0, `${step.id} says what it writes`);
  }
  const duplicate = plan.manual.find(({ rule }) => rule === 'near-duplicate');
  assert.ok(duplicate, 'a finding with a fix outside the allowlist is listed as manual');
  assert.match(duplicate.why, /not on the safe allowlist/);
  assert.equal(plan.results, undefined);
  assert.equal(existsSync(steering), false, 'a dry run writes nothing');
  assert.equal(existsSync(join(vault, '_brain', 'cache')), false, 'a dry run builds no index');

  const applied = doctorFix(home, vault, '--apply');
  assert.equal(applied.status, 0, applied.stderr);
  const done = JSON.parse(applied.stdout);
  assert.equal(done.dryRun, false);
  assert.deepEqual(done.results.map(({ id, status }) => [id, status]), [['install-apply', 'ok'], ['brain-card-sync', 'ok'], ['brain-index', 'ok']]);
  assert.ok(existsSync(steering), 'install re-rendered the deleted file');
  const registry = JSON.parse(readFileSync(join(vault, '_brain', 'brains.json'), 'utf8'));
  assert.ok(registry.brains.find(({ id }) => id === 'money').card.vocabulary.includes('pension'), 'card copy refreshed');
  assert.ok(existsSync(join(vault, '_brain', 'cache')), 'index built');
  assert.equal(done.after.fixable, 0, `still fixable after --apply: ${done.after.steps.join(', ')}`);
  assert.ok(done.after.findings >= 1, 'the manual finding is still there');

  const text = cairn(['doctor', '--fix', '--home', home, '--vault', vault], { CAIRN_HOME: home });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /No finding has a safe automatic fix\./);
  assert.match(text.stdout, /Manual \(\d+\): Cairn does not run these for you\.\n.*near-duplicate/);
});

test('doctor --apply without --fix is refused', () => {
  const refused = cairn(['doctor', '--apply']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /doctor --apply goes with --fix/);
});

test('fix allowlist: only Cairn rebuild commands, the rest is manual with the reason, a failing step is reported and the next one runs', () => {
  assert.deepEqual(Object.keys(FIX_STEPS), ['install-apply', 'pack-sync', 'brain-card-sync', 'brain-index']);
  assert.equal(FIX_STEPS['pack-sync'].network, true, 'a step that downloads says so');
  assert.match(FIX_STEPS['pack-sync'].networkNote, /no paid service/);
  assert.equal(fixStepFor({ rule: 'mcp-missing', fix: 'Run `cairn install --apply`.' }), 'install-apply');
  assert.equal(fixStepFor({ rule: 'mcp-missing', fix: 'Add the server to your tool by hand.' }), null, 'an MCP server Cairn does not manage is manual');
  assert.equal(fixStepFor({ rule: 'pack-skipped', message: 'Pack x is not rendered: pack-pin-mismatch.' }), 'pack-sync');
  assert.equal(fixStepFor({ rule: 'pack-skipped', message: 'Pack x is not rendered: requires-missing.' }), null);
  for (const rule of ['lock-invalid', 'privacy-above-ceiling', 'red-unencrypted', 'brain-unreachable', 'near-duplicate', 'card-missing', 'foreign-closed']) {
    assert.equal(fixStepFor({ rule, fix: 'something' }), null, `${rule} is never fixed automatically`);
  }

  const findings = collectFindings({
    findings: [{ rule: 'pack-unlocked', severity: 'info', message: 'Pack a is enabled but not in the lock.', fix: 'Run `cairn install --apply` to record it.' },
      { rule: 'brain-on-path', severity: 'info', message: 'Other brain commands found.' }],
    drift: { count: 0, files: [] },
    installedBlocks: { manifest: true, intact: false },
  }, { findings: [{ rule: 'index-outdated', severity: 'info', message: 'rebuilt at next search' }] });
  const plan = planDoctorFixes(findings, { brainAvailable: false });
  assert.deepEqual(plan.steps.map(({ id, fixes }) => [id, fixes.map(({ rule }) => rule)]), [['install-apply', ['pack-unlocked', 'installed-blocks-changed']]]);
  assert.deepEqual(plan.manual.map(({ rule, why }) => [rule, why.split(':')[0]]), [['brain-on-path', 'no automatic fix'], ['index-outdated', 'needs a brain']]);

  const calls = [];
  const results = applyDoctorFixes({ steps: [{ id: 'install-apply', command: 'cairn install --apply' }, { id: 'brain-index', command: 'cairn brain index' }] }, {
    home: '/h', vault: '/v',
    run: (_node, args, options) => {
      calls.push([args.slice(1), options.env.CAIRN_BRAIN]);
      return calls.length === 1 ? { status: 2, stdout: '', stderr: 'conflict: unowned existing file' } : { status: 0, stdout: 'Indexed 3 notes.\n', stderr: '' };
    },
  });
  assert.deepEqual(calls, [[['install', '--apply', '--home', '/h'], '/v'], [['brain', 'index'], '/v']]);
  assert.deepEqual(results.map(({ status, exitCode }) => [status, exitCode]), [['failed', 2], ['ok', 0]]);
  assert.match(results[0].output, /unowned existing file/);

  // Progress seams (the hub's doctor-fix job logs one line per step from them).
  const seen = [];
  applyDoctorFixes({ steps: [{ id: 'brain-index', command: 'cairn brain index' }] }, {
    home: '/h', run: () => ({ status: 0, stdout: '', stderr: '' }),
    onStep: (step, index) => seen.push(`step ${index} ${step.id}`), onResult: (result) => seen.push(`result ${result.status}`),
  });
  assert.deepEqual(seen, ['step 0 brain-index', 'result ok']);
});

test('doctor --fix --apply bounds every step and never waits on a git prompt; a step that times out is a failed step (CLI audit finding 36)', () => {
  const options = [];
  const results = applyDoctorFixes({ steps: [{ id: 'brain-index', command: 'cairn brain index' }] }, {
    home: '/h',
    run: (_node, _args, given) => {
      options.push(given);
      return { status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    },
  });
  assert.equal(options[0].timeout, FIX_STEP_TIMEOUT_MS);
  assert.ok(FIX_STEP_TIMEOUT_MS > 0 && FIX_STEP_TIMEOUT_MS <= 30 * 60_000);
  assert.equal(options[0].env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(results[0].status, 'failed');
  assert.match(results[0].output, /ETIMEDOUT/);
});

test('backup git calls are bounded and never prompt for a login (CLI audit finding 36)', () => {
  const options = gitOptions('/somewhere', { PATH: '/bin' });
  assert.equal(options.timeout, GIT_TIMEOUT_MS);
  assert.ok(GIT_TIMEOUT_MS > 0);
  assert.equal(options.env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(options.env.GCM_INTERACTIVE, 'never');
  assert.equal(options.env.PATH, '/bin');
  assert.equal(options.windowsHide, true);
});

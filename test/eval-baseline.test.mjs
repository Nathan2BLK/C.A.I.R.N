import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { normalizeCopilotEvents } from '../core/transcripts/copilot.mjs';
import { BASELINE_SCHEMA, countRepairLoops, currentWords, parseRange, runBaseline, splitWindows } from '../core/transcripts/baseline.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const PRIVATE = /PRIVATE-SENTINEL|PRIVATE-ARG/;
const BEFORE = '2026-11-01..2026-11-07';
const AFTER = '2026-11-08..2026-11-14';

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-baseline-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const line = (type, data, timestamp) => JSON.stringify(timestamp === undefined ? { type, data } : { type, data, timestamp });

// turns: [{ text, tools: ['view', 'task:qa', ...] }]
function writeSession(root, id, start, turns, { timestamps = true } = {}) {
  const ts = timestamps ? start : undefined;
  const lines = [line('session.start', timestamps ? { startTime: start } : {}, ts)];
  let call = 0;
  for (const turn of turns) {
    lines.push(line('user.message', { content: `${turn.text} PRIVATE-SENTINEL` }, ts));
    for (const tool of turn.tools) {
      const [name, agent] = tool.split(':');
      const args = name === 'task' ? { agent_type: agent, prompt: 'PRIVATE-ARG' } : { path: 'PRIVATE-ARG.md' };
      lines.push(line('tool.execution_start', { toolName: name, toolCallId: `c${call += 1}`, arguments: args }, ts));
    }
  }
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(join(root, id, 'events.jsonl'), `${lines.join('\n')}\n`);
}

const row = (tool, session, ts, cost, unit = 'nano_aiu') => JSON.stringify({
  tool, session_id: session, ts, model: 'm', input_tokens: 10, output_tokens: 2, cached: 0, cost_native: cost, unit,
});

// Five comparable Copilot sessions per window plus one gap of every kind.
function build(t, { afterCost = 60, afterEdit = false } = {}) {
  const root = scratch(t);
  const sessions = join(root, 'sessions');
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios, { recursive: true });
  writeFileSync(join(scenarios, 'no-edit-on-analysis.json'), JSON.stringify({
    id: 'no-edit-on-analysis', title: 'Analysis does not edit', proves: 'no edit on analysis',
    match: { user_message: 'analy[sz]e' }, assert: [{ type: 'no_tool', tools: ['edit'] }],
  }));
  const ledger = [];
  for (let index = 1; index <= 5; index += 1) {
    const before = `2026-11-0${index}T10:00:00.000Z`;
    const after = `2026-11-${String(index + 7).padStart(2, '0')}T10:00:00.000Z`;
    const beforeTurns = [{ text: 'please analyze', tools: ['view'] }];
    if (index === 1) beforeTurns.push({ text: 'build it', tools: ['task:qa', 'task:developer', 'task:qa', 'task:developer-isolated'] });
    if (index === 2) beforeTurns.push({ text: 'review', tools: ['task:qa'] }, { text: 'fix', tools: ['task:developer'] });
    writeSession(sessions, `b${index}`, before, beforeTurns);
    writeSession(sessions, `a${index}`, after, [{ text: 'please analyze', tools: [afterEdit && index === 1 ? 'edit' : 'view', 'task:explore'] }]);
    ledger.push(row('copilot', `b${index}`, before, 100), row('copilot', `a${index}`, after, afterCost));
  }
  writeSession(sessions, 'b-no-ledger', '2026-11-03T12:00:00.000Z', [{ text: 'hello', tools: [] }]);
  writeSession(sessions, 'old', '2026-10-15T10:00:00.000Z', [{ text: 'hello', tools: [] }]);
  writeSession(sessions, 'no-start', null, [{ text: 'hello', tools: [] }], { timestamps: false });
  mkdirSync(join(sessions, 'no-events'));
  ledger.push(
    row('copilot', 'a-ghost', '2026-11-12T09:00:00.000Z', 50),
    row('kiro', 'k1', '2026-11-02T09:00:00.000Z', 2, 'credit'),
    row('copilot', 'later', '2026-12-20T09:00:00.000Z', 999),
    '{"tool":"copilot","partial',
  );
  const ledgerPath = join(root, 'ledger.jsonl');
  writeFileSync(ledgerPath, `${ledger.join('\n')}\n`);
  return { root, sessions, scenarios, ledgerPath };
}

const roots = (root) => ({ copilot: join(root, 'none'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') });

function baseline(fixture, options = {}) {
  return runBaseline({
    before: parseRange(BEFORE, '--before'),
    after: parseRange(AFTER, '--after'),
    sessionsDir: fixture.sessions,
    scenariosDir: fixture.scenarios,
    ledgerPath: fixture.ledgerPath,
    roots: roots(fixture.root),
    now: new Date('2026-12-07T00:00:00Z'),
    ...options,
  });
}

function cliRun(fixture, extra = []) {
  return spawnSync(process.execPath, [cli, 'eval', 'baseline', '--before', BEFORE, '--after', AFTER,
    '--sessions', fixture.sessions, '--scenarios', fixture.scenarios, '--ledger', fixture.ledgerPath,
    '--home', join(fixture.root, 'home'), ...extra], {
    encoding: 'utf8',
    env: { ...process.env, CAIRN_KIRO_SESSIONS: join(fixture.root, 'no-kiro'), CAIRN_COPILOT_SESSIONS: join(fixture.root, 'none') },
  });
}

test('current words are labelled current and a harness that cannot be measured is listed with its error', () => {
  const words = currentWords({ harnesses: [
    { harness: 'copilot', alwaysLoaded: { words: 790, limit: 1850, status: 'ok' } },
    { harness: 'kiro', error: 'no kiro adapter is available' },
  ] });
  assert.deepEqual(words, { note: 'current install, not historical', harnesses: [
    { harness: 'copilot', words: 790, limit: 1850, status: 'ok' },
    { harness: 'kiro', error: 'no kiro adapter is available' },
  ] });
});

test('repair loops count developer after qa within one turn; cross-turn pairs are counted separately', () => {
  const event = (type, data) => ({ type, data, timestamp: '2026-11-01T00:00:00Z' });
  const task = (agent) => event('tool.execution_start', { toolName: 'task', arguments: { agent_type: agent } });
  const session = normalizeCopilotEvents('s', [
    event('user.message', { content: 'a' }), task('developer'), task('qa'), task('developer'), task('qa'), task('agent-dev-team:developer-isolated'), task('developer'),
    event('user.message', { content: 'b' }), task('qa'),
    event('user.message', { content: 'c' }), task('developer'),
  ]);
  assert.deepEqual(countRepairLoops(session), { loops: 2, crossTurn: 1 });
  assert.deepEqual(countRepairLoops(normalizeCopilotEvents('e', [])), { loops: 0, crossTurn: 0 });
});

test('baseline metrics per window: sessions, credits per unit, tokens, dispatches by agent, repair loops and replay', (t) => {
  const result = baseline(build(t));
  assert.equal(result.schema, BASELINE_SCHEMA);
  const { before, after } = result;
  assert.deepEqual(before.sessions, { total: 7, withTranscript: 6, withLedger: 6, byTool: { copilot: 6, kiro: 1 } });
  assert.deepEqual(after.sessions, { total: 6, withTranscript: 5, withLedger: 6, byTool: { copilot: 6 } });
  // Units are never mixed: Kiro credits stay apart from Copilot nano_aiu.
  assert.deepEqual(before.credits, {
    credit: { exactness: 'estimated', sessions: 1, total: 2, perSession: 2 },
    nano_aiu: { exactness: 'exact', sessions: 5, total: 500, perSession: 100 },
  });
  assert.deepEqual(after.credits, { nano_aiu: { exactness: 'exact', sessions: 6, total: 350, perSession: 350 / 6 } });
  assert.equal(before.tokens.inputPerSession, 10);
  assert.equal(before.tokens.outputPerSession, 2);
  assert.deepEqual(before.dispatches.byAgent, { qa: 3, developer: 2, 'developer-isolated': 1 });
  assert.equal(before.dispatches.perSession, 1);
  assert.deepEqual(after.dispatches.byAgent, { explore: 5 });
  assert.equal(before.repairLoops.total, 2);
  assert.equal(before.repairLoops.sessionsWithLoops, 1);
  assert.equal(before.repairLoops.crossTurn, 1);
  assert.equal(before.replay.summary.passRate, 1);
  assert.equal(before.replay.scenarios[0].matched, 5);
  assert.equal(result.deltas.credits.nano_aiu.perSession.before, 100);
  assert.ok(Math.abs(result.deltas.credits.nano_aiu.perSession.pct - (350 / 6 - 100) / 100) < 1e-9);
  assert.equal(result.gates.g1.verdict, 'met');
  assert.deepEqual(result.gates.g1.units.map((unit) => [unit.unit, unit.verdict]), [['credit', 'insufficient data'], ['nano_aiu', 'met']]);
  assert.equal(result.gates.g2.verdict, 'met');
  assert.doesNotMatch(JSON.stringify(result), PRIVATE);
});

test('baseline lists every skipped or excluded session instead of dropping it', (t) => {
  const result = baseline(build(t));
  assert.deepEqual(result.before.gaps, { transcriptWithoutLedger: ['copilot:b-no-ledger'], ledgerWithoutTranscript: [], ledgerNoTranscriptReader: ['kiro:k1'] });
  assert.deepEqual(result.after.gaps, { transcriptWithoutLedger: [], ledgerWithoutTranscript: ['copilot:a-ghost'], ledgerNoTranscriptReader: [] });
  assert.deepEqual(result.skipped.excludedByWindow, { count: 2, sessions: ['copilot:later', 'copilot:old'] });
  assert.deepEqual(result.skipped.noStartTime, ['copilot:no-start']);
  assert.equal(result.skipped.transcripts.missingEvents, 1);
  assert.equal(result.skipped.ledger.invalidRows, 1);
  assert.deepEqual(result.skipped.harnesses.filter((item) => item.status === 'unsupported').map((item) => item.harness), ['vscode']);
  assert.deepEqual(result.skipped.harnesses.filter((item) => item.read === false).map((item) => item.harness), ['kiro']);
  assert.equal(result.skipped.kiroTranscripts, null);
});

test('baseline reads Kiro transcripts: Kiro sessions get dispatches and replay, ledger rows match by session id', (t) => {
  const root = scratch(t);
  const kiro = fileURLToPath(new URL('./fixtures/transcripts/kiro', import.meta.url));
  mkdirSync(join(root, 'copilot'));
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios);
  writeFileSync(join(scenarios, 'no-create.json'), JSON.stringify({
    id: 'no-create', title: 'No create', proves: 'no create', match: { user_message: 'kiro case' }, assert: [{ type: 'no_tool', tools: ['create'] }],
  }));
  const ledgerPath = join(root, 'ledger.jsonl');
  writeFileSync(ledgerPath, [
    row('kiro', 'sess_kiro-mixed', '2026-12-01T09:05:00.000Z', 3, 'credit'),
    row('kiro', 'k-ghost', '2026-12-02T09:00:00.000Z', 1, 'credit'),
  ].join('\n'));
  const result = runBaseline({
    before: parseRange('2026-11-20..2026-11-26', '--before'), after: parseRange('2026-11-27..2026-12-03', '--after'),
    sessionsDir: join(root, 'copilot'), kiroSessionsDir: kiro, scenariosDir: scenarios, ledgerPath,
    roots: roots(root), now: new Date('2026-12-07T00:00:00Z'),
  });
  assert.deepEqual(result.after.sessions, { total: 2, withTranscript: 1, withLedger: 2, byTool: { kiro: 2 } });
  assert.deepEqual(result.after.dispatches.byAgent, { developer: 1 });
  assert.deepEqual([result.after.replay.summary.units, result.after.replay.summary.unitsPassed], [2, 1]);
  assert.deepEqual(result.after.gaps, { transcriptWithoutLedger: [], ledgerWithoutTranscript: ['kiro:k-ghost'], ledgerNoTranscriptReader: [] });
  assert.deepEqual(result.skipped.kiroTranscripts.unmappedTools, { kiro_powers: 1, semantic_rename: 1 });
  assert.equal(result.skipped.kiroTranscripts.missingEvents, 1);
  assert.equal(result.skipped.harnesses.find((item) => item.harness === 'kiro').read, undefined);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-/);
});

test('baseline gates report insufficient data below --min-sessions and a missed G1 target', (t) => {
  const fixture = build(t, { afterCost: 90 });
  const sparse = baseline(fixture, { minSessions: 10 });
  assert.equal(sparse.gates.g1.verdict, 'insufficient data');
  assert.equal(sparse.gates.g2.verdict, 'insufficient data');
  const missed = baseline(fixture);
  // (90*5 + 50) / 6 = 83.3 per session: -16.7%, short of -30%.
  assert.equal(missed.gates.g1.verdict, 'not met');
});

test('cli: cost is alert-only; a G2 regression fails only with --strict; text lists gaps and current words', (t) => {
  const fixture = build(t, { afterCost: 200, afterEdit: true });
  const plain = cliRun(fixture);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /G1 credits\/session -30\.0% \(min 5 sessions per window\): not met/);
  assert.match(plain.stdout, /G2 replay pass rate not lower: not met \(100\.0% -> 80\.0%\)/);
  assert.match(plain.stdout, /regression no-edit-on-analysis: pass to fail/);
  assert.match(plain.stdout, /Always-loaded words \(current install, not historical\)/);
  assert.match(plain.stdout, /before: 1 transcript\(s\) without ledger rows: copilot:b-no-ledger/);
  assert.match(plain.stdout, /after: 1 ledger session\(s\) without transcript: copilot:a-ghost/);
  assert.match(plain.stdout, /sessions outside both windows: 2/);
  assert.match(plain.stdout, /kiro: supported, not read/);
  assert.doesNotMatch(plain.stdout, PRIVATE);

  const out = join(fixture.root, 'report', 'baseline.json');
  const strict = cliRun(fixture, ['--strict', '--json', '--out', out]);
  assert.equal(strict.status, 1, strict.stderr);
  const json = JSON.parse(strict.stdout);
  assert.equal(json.gates.g2.regressions[0].id, 'no-edit-on-analysis');
  assert.equal(json.reportFile, out);
  const written = readFileSync(out, 'utf8');
  assert.equal(JSON.parse(written).schema, BASELINE_SCHEMA);
  assert.doesNotMatch(written, PRIVATE);

  // No G2 regression: --strict passes even though G1 is not met.
  const costOnly = cliRun(build(t, { afterCost: 200 }), ['--strict']);
  assert.equal(costOnly.status, 0, costOnly.stderr);
});

test('cli: window options are validated and --split covers 30 days before and the split through today', (t) => {
  const windows = splitWindows('2026-12-02', new Date('2026-12-07T15:00:00Z'));
  assert.deepEqual([windows.before.from, windows.before.to, windows.after.from, windows.after.to], ['2026-11-02', '2026-12-01', '2026-12-02', '2026-12-07']);
  assert.throws(() => splitWindows('2026-12-09', new Date('2026-12-07T00:00:00Z')), /after today/);
  assert.throws(() => parseRange('2026-11-31..2026-12-01', '--before'), /Invalid --before date/);
  assert.throws(() => parseRange('2026-12-05..2026-12-01', '--before'), /ends before it starts/);
  const fixture = build(t);
  const cases = [
    [['--split', '2026-11-08'], /Use either --split or --before and --after/],
    [['--min-sessions', '0'], /--min-sessions must be a positive integer/],
  ];
  for (const [extra, message] of cases) {
    const result = cliRun(fixture, extra);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  const overlap = spawnSync(process.execPath, [cli, 'eval', 'baseline', '--before', '2026-11-01..2026-11-10', '--after', AFTER,
    '--sessions', fixture.sessions, '--scenarios', fixture.scenarios, '--ledger', fixture.ledgerPath, '--home', join(fixture.root, 'home')], { encoding: 'utf8' });
  assert.equal(overlap.status, 1);
  assert.match(overlap.stderr, /must end before the after window starts/);
  const missing = spawnSync(process.execPath, [cli, 'eval', 'baseline'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Usage: cairn eval baseline/);
});

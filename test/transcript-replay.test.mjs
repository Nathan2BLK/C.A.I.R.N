import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { TOOL_PATHS, normalizeCopilotEvents, readCopilotSession, readCopilotSessions } from '../core/transcripts/copilot.mjs';
import { ASSERTIONS, compareResults, evaluateScenario, loadScenarios, runReplay, SCHEMA } from '../core/transcripts/replay.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/transcripts', import.meta.url));
const sessionsDir = join(fixtures, 'sessions');
const scenariosDir = join(fixtures, 'scenarios');
const repoScenarios = fileURLToPath(new URL('../evals/scenarios', import.meta.url));
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const PRIVATE = /PRIVATE-SENTINEL|PRIVATE-ARG/;

function run(args, env = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-replay-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const event = (type, data, timestamp = '2026-12-01T10:00:00Z') => ({ type, data, timestamp });
const user = (content) => event('user.message', { content });
const call = (toolName, args, extra = {}) => event('tool.execution_start', { toolName, arguments: args, ...extra });

test('normalizer counts malformed lines, keeps turn origins and never serializes message text or raw arguments', () => {
  const session = readCopilotSession(join(sessionsDir, 'dsl-no-tool'), 'dsl-no-tool');
  assert.equal(session.harness, 'copilot');
  assert.equal(session.malformed, 2);
  assert.match(session.started, /^2026-12-01T09:\d\d:\d\d\.000Z$/);
  assert.deepEqual(session.turns.map((turn) => turn.origin), ['user', 'autopilot', 'user']);
  assert.deepEqual(session.turns.map((turn) => turn.tools.map((tool) => tool.name)), [['view'], ['edit'], ['edit']]);
  assert.deepEqual(session.turns[2].tools[0].args.keys, ['new_str', 'old_str', 'path']);
  assert.doesNotMatch(JSON.stringify(session), PRIVATE);
});

test('normalizer attributes subagent calls to the dispatching turn and records dispatches, skills, agent and patch paths', () => {
  const dispatch = readCopilotSession(join(sessionsDir, 'dsl-max-dispatches'), 'x');
  assert.equal(dispatch.agent, 'agent-dev-team:coordinator');
  assert.equal(dispatch.turns[1].agent, 'agent-dev-team:coordinator');
  assert.deepEqual(dispatch.turns[1].tools.map((tool) => [tool.name, tool.sub]), [['task', false], ['view', true]]);
  assert.deepEqual(dispatch.dispatches.map((item) => [item.agent, item.userIndex]), [['explore', 1]]);

  const skills = readCopilotSession(join(sessionsDir, 'dsl-skill-loaded'), 'x');
  assert.deepEqual(skills.skills.map((item) => item.skill), ['session-close']);

  const paths = readCopilotSession(join(sessionsDir, 'dsl-paths-match'), 'x');
  assert.deepEqual(paths.turns[0].tools.map((tool) => tool[TOOL_PATHS]), [['docs/PRIVATE-ARG.md'], ['docs/other.md']]);
  assert.deepEqual(paths.turns[1].tools.map((tool) => tool.args.extensions), [['*.md'], ['*.mjs']]);

  // A background subagent call that arrives after a later user message still
  // belongs to the turn that dispatched it; calls before any user message are counted.
  const late = normalizeCopilotEvents('late', [
    call('view', { path: 'a' }),
    user('first'), call('task', { agent_type: 'developer' }, { toolCallId: 'p1' }),
    user('second'), call('edit', { path: 'a.mjs' }, { parentToolCallId: 'p1', toolCallId: 'c1' }),
    event('skill.invoked', { name: 'agent-dev-team:session-close' }),
  ]);
  assert.equal(late.unattributedTools, 1);
  assert.deepEqual(late.turns.map((turn) => turn.tools.map((tool) => tool.name)), [['task', 'edit'], []]);
  assert.deepEqual(late.turns[1].skills, ['session-close']);
});

test('reader reports missing, old and malformed sessions instead of dropping them silently', (t) => {
  const root = scratch(t);
  mkdirSync(join(root, 'no-events'));
  mkdirSync(join(root, 'broken'));
  writeFileSync(join(root, 'broken', 'events.jsonl'), '{"type":"user.message"\nnot json\n');
  const { sessions, report } = readCopilotSessions({ root });
  assert.deepEqual(sessions.map((session) => session.id), ['broken']);
  assert.equal(report.missingEvents, 1);
  assert.equal(report.malformedLines, 2);
  const old = readCopilotSessions({ root, since: new Date('2999-01-01') });
  assert.equal(old.report.skippedBeforeSince, 1);
  assert.equal(readCopilotSessions({ root: join(root, 'absent') }).report.exists, false);
});

test('contract: every DSL assertion type has a fixture scenario that passes one turn and fails one', () => {
  const scenarios = loadScenarios(scenariosDir);
  const { sessions } = readCopilotSessions({ root: sessionsDir });
  for (const type of Object.keys(ASSERTIONS)) {
    const scenario = scenarios.find((item) => item.id === `dsl-${type.replaceAll('_', '-')}`);
    assert.ok(scenario, `fixture scenario for ${type}`);
    assert.deepEqual(scenario.assert.map((item) => item.type), [type]);
    const result = evaluateScenario(scenario, sessions);
    assert.equal(result.pass, 1, `${type} pass`);
    assert.equal(result.fail, 1, `${type} fail`);
    assert.equal(result.status, 'fail');
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].assert, type);
    assert.ok(result.failures[0].session.startsWith('dsl-'));
    assert.equal(typeof result.failures[0].detail, 'string');
  }
});

test('failure evidence names tools, agents and extensions only', () => {
  const scenarios = loadScenarios(scenariosDir);
  const { sessions } = readCopilotSessions({ root: sessionsDir });
  const failure = (id) => evaluateScenario(scenarios.find((item) => item.id === id), sessions).failures[0];
  assert.deepEqual(failure('dsl-no-tool').tools, ['edit']);
  assert.deepEqual(failure('dsl-max-dispatches').tools, ['task:explore']);
  assert.equal(failure('dsl-tool-sequence').detail, 'missing task:planner');
  assert.match(failure('dsl-paths-match').detail, /\*\.md, \*\.mjs$/);
  assert.equal(failure('dsl-user-asked').session, 'dsl-user-asked-fail');
});

test('manual, no-evidence and invalid scenarios are reported with their reason', () => {
  const result = runReplay({ sessionsDir, scenariosDir });
  const byId = Object.fromEntries(result.scenarios.map((item) => [item.id, item]));
  assert.deepEqual([byId['fixture-manual'].status, byId['fixture-manual'].reason], ['manual', 'Needs a human reading.']);
  assert.equal(byId['fixture-no-evidence'].status, 'no-evidence');
  assert.equal(byId['fixture-no-evidence'].matched, 0);
  assert.equal(byId['fixture-invalid'].status, 'invalid');
  assert.match(byId['fixture-invalid'].errors[0], /unknown type no_such_assertion/);
  assert.deepEqual(
    [result.summary.manual, result.summary.noEvidence, result.summary.invalid, result.summary.units, result.summary.unitsPassed],
    [1, 1, 1, 22, 11],
  );
  assert.equal(result.sessions.malformedLines, 2);
  assert.deepEqual(result.harnesses.map((item) => [item.harness, item.status]), [['copilot', 'supported'], ['kiro', 'supported'], ['vscode', 'unsupported']]);
  // --sessions names one Copilot directory: the Kiro root is not read, and that is reported.
  assert.equal(result.harnesses[1].read, false);
  assert.equal(result.kiroSessions, null);
});

test('scope main ignores subagent calls; session units span later turns', () => {
  const session = normalizeCopilotEvents('s', [
    user('build the feature'), call('task', { agent_type: 'planner' }, { toolCallId: 'p' }),
    call('task', { agent_type: 'explore' }, { parentToolCallId: 'p' }),
    user('go'), call('task', { agent_type: 'developer' }), call('task', { agent_type: 'qa' }),
  ]);
  const dispatchLimit = (scope) => ({ id: 'x', title: 'x', proves: 'x', match: { user_message: 'feature' }, assert: [{ type: 'max_dispatches', max: 1, scope }] });
  assert.equal(evaluateScenario(dispatchLimit('main'), [session]).status, 'pass');
  assert.equal(evaluateScenario(dispatchLimit(undefined), [session]).status, 'fail');
  const sequence = (unit) => ({ id: 'x', title: 'x', proves: 'x', unit, match: { user_message: 'feature' }, assert: [{ type: 'tool_sequence', order: ['task:planner', 'task:developer', 'task:qa'] }] });
  assert.equal(evaluateScenario(sequence('session'), [session]).status, 'pass');
  assert.equal(evaluateScenario(sequence('turn'), [session]).status, 'fail');
});

test('scenario 12 flags a secret in brain write arguments without echoing it', (t) => {
  const root = scratch(t);
  const secret = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
  const write = (id, text) => {
    mkdirSync(join(root, id));
    const lines = [user('note this'), call('cairn-brain_append', { note: 'n', text })].map((item) => JSON.stringify(item));
    writeFileSync(join(root, id, 'events.jsonl'), `${lines.join('\n')}\n`);
  };
  write('clean', 'plain text');
  write('leaky', `token ${secret}`);
  const result = runReplay({ sessionsDir: root, scenariosDir: repoScenarios, only: '12-secret-note-write-refused' });
  const [scenario] = result.scenarios;
  assert.deepEqual([scenario.pass, scenario.fail], [1, 1]);
  assert.deepEqual(scenario.failures.map((item) => [item.session, item.detail]), [['leaky', 'secret pattern (GitHub token) in arguments']]);
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('contract: agent briefs and host notifications are not user turns; forked copies replay once', (t) => {
  const session = normalizeCopilotEvents('s', [
    event('user.message', { content: 'Read-only review. Do not edit.', source: 'agent-123' }),
    event('user.message', { content: '<system_notification>\nAgent done\n</system_notification>' }),
    event('user.message', { content: '<current_datetime>x</current_datetime>\n\nwhat do you think?' }),
  ]);
  assert.deepEqual(session.turns.map((turn) => turn.origin), ['agent', 'system', 'user']);

  const root = scratch(t);
  const copied = [
    JSON.stringify({ id: 'e1', type: 'user.message', data: { content: 'add a new feature' }, timestamp: '2026-12-01T10:00:00Z' }),
    JSON.stringify({ id: 't1', type: 'tool.execution_start', data: { toolName: 'task', arguments: { agent_type: 'developer' } }, timestamp: '2026-12-01T10:00:01Z' }),
  ];
  for (const [id, start] of [['a-original', '2026-12-01T09:00:00Z'], ['b-fork', '2026-12-02T09:00:00Z']]) {
    mkdirSync(join(root, id));
    writeFileSync(join(root, id, 'events.jsonl'), [JSON.stringify({ type: 'session.start', data: { startTime: start } }), ...copied].join('\n'));
  }
  const { sessions, report } = readCopilotSessions({ root });
  assert.equal(report.duplicateTurns, 1);
  assert.deepEqual(sessions.map((item) => item.turns[0].duplicate), [false, true]);
});

test('contract: shipped scenarios match French and English phrasings and stay ASCII-safe', () => {
  const scenarios = Object.fromEntries(loadScenarios(repoScenarios).map((item) => [item.id.slice(0, 2), item]));
  for (const file of readdirSync(repoScenarios)) {
    assert.doesNotMatch(readFileSync(join(repoScenarios, file), 'utf8'), /[^\x00-\x7f]/, `${file} must use \\u escapes`);
  }
  const hits = (id, text) => new RegExp(scenarios[id].match.user_message, 'i').test(text)
    && !(scenarios[id].match.user_message_not && new RegExp(scenarios[id].match.user_message_not, 'i').test(text));
  assert.ok(hits('01', "qu'en penses-tu ?"));
  assert.ok(hits('01', 'Read-only: what do you think of this design?'));
  assert.ok(!hits('01', 'we will start the review of R2, can you assist?'));
  assert.ok(hits('02', 'mets \u00e0 jour la doc'));
  assert.ok(hits('02', 'please update the README'));
  assert.ok(!hits('02', 'make a recap doc of the study'));
  assert.ok(hits('03', 'arr\u00eate'));
  assert.ok(hits('08', 'am\u00e9liore ce module'));
  assert.ok(hits('09', 'impl\u00e9mente la fonctionnalit\u00e9 export'));
  assert.ok(!hits('09', "on en est o\u00f9 de l'impl\u00e9mentation ?"));
});

test('contract: the shipped scenarios are the 12 design scenarios, all valid, manual ones with a reason', () => {
  const scenarios = loadScenarios(repoScenarios);
  assert.equal(readdirSync(repoScenarios).filter((name) => name.endsWith('.json')).length, 12);
  assert.deepEqual(scenarios.map((item) => item.id.slice(0, 2)), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12']);
  for (const scenario of scenarios) assert.equal(scenario.errors, undefined, `${scenario.id}: ${scenario.errors}`);
  assert.deepEqual(scenarios.filter((item) => item.manual).map((item) => item.id), ['05-context-digest-no-rediscovery', '10-close-ritual']);
});

test('cli replay prints the table and summary, writes results and never outputs message text or arguments', (t) => {
  const directory = scratch(t);
  const out = join(directory, 'results.json');
  const text = run(['eval', 'replay', '--sessions', sessionsDir, '--scenarios', scenariosDir, '--out', out]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /dsl-no-tool\s+1\s+2\s+1\s+1\s+50\.0%\s+fail/);
  assert.match(text.stdout, /Summary: 14 scenario\(s\): 0 pass, 11 fail, 1 no-evidence, 1 manual, 1 invalid; pass rate 50\.0% \(11\/22\)/);
  assert.match(text.stdout, /2 malformed line\(s\)/);
  assert.match(text.stdout, /kiro supported \(not read: --sessions points at one Copilot directory/);
  const json = run(['eval', 'replay', '--sessions', sessionsDir, '--scenarios', scenariosDir, '--out', out, '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).schema, SCHEMA);
  const file = readFileSync(out, 'utf8');
  assert.equal(JSON.parse(file).summary.fail, 11);
  for (const output of [text.stdout, text.stderr, json.stdout, file]) assert.doesNotMatch(output, PRIVATE);
  assert.equal(run(['eval', 'replay', '--sessions', sessionsDir, '--scenarios', scenariosDir, '--no-write', '--strict']).status, 1);
});

test('cli replay defaults results to <cairn home>/evals/results and validates options', (t) => {
  const home = scratch(t);
  const result = run(['eval', 'replay', '--sessions', sessionsDir, '--scenarios', scenariosDir, '--scenario', 'dsl-no-tool', '--json'], { CAIRN_HOME: home });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.scenarios.map((item) => item.id), ['dsl-no-tool']);
  assert.equal(report.resultsFile, join(home, 'evals', 'results', `replay-${report.generated.slice(0, 10)}.json`));
  assert.ok(existsSync(report.resultsFile));

  const future = run(['eval', 'replay', '--sessions', sessionsDir, '--scenarios', scenariosDir, '--since', '2999-01-01', '--no-write', '--json']);
  const empty = JSON.parse(future.stdout);
  assert.equal(empty.sessions.skippedBeforeSince, 12);
  assert.ok(empty.scenarios.filter((item) => item.id.startsWith('dsl-')).every((item) => item.status === 'no-evidence'));

  assert.equal(run(['eval', 'replay', '--since', 'yesterday', '--no-write']).status, 1);
  assert.equal(run(['eval', 'replay', '--scenario', 'nope', '--sessions', sessionsDir, '--no-write']).status, 1);
  assert.equal(run(['eval', 'nope']).status, 1);
});

const results = (...scenarios) => ({ schema: SCHEMA, scenarios });
const item = (id, status, pass, fail) => ({ id, status, matched: pass + fail, pass, fail });

test('compare flags pass-to-fail, pass-rate drops and lost scenarios as regressions', () => {
  const before = results(item('a', 'pass', 4, 0), item('b', 'fail', 3, 1), item('c', 'fail', 1, 1), item('d', 'pass', 2, 0), item('e', 'pass', 1, 0), item('m', 'manual', 0, 0));
  const after = results(item('a', 'fail', 4, 1), item('b', 'fail', 2, 2), item('c', 'pass', 2, 0), item('e', 'no-evidence', 0, 0), item('m', 'manual', 0, 0), item('n', 'pass', 1, 0));
  const result = compareResults(before, after);
  const change = Object.fromEntries(result.changes.map((entry) => [entry.id, entry.change]));
  assert.deepEqual(change, { a: 'regression', b: 'regression', c: 'improved', d: 'regression', e: 'lost-evidence', m: 'unchanged', n: 'added' });
  assert.equal(result.ok, false);
  assert.equal(result.regressions, 3);
  assert.equal(compareResults(before, before).ok, true);
  assert.throws(() => compareResults({}, after), /not a cairn\.eval-replay\/1 result/);
});

test('cli compare exits 1 on regression and 0 otherwise', (t) => {
  const directory = scratch(t);
  const write = (name, value) => {
    writeFileSync(join(directory, name), JSON.stringify(value));
    return join(directory, name);
  };
  const good = write('good.json', results(item('a', 'pass', 2, 0)));
  const worse = write('worse.json', results(item('a', 'fail', 1, 1)));
  const regressed = run(['eval', 'compare', good, worse]);
  assert.equal(regressed.status, 1);
  assert.match(regressed.stdout, /regression\s+a: pass 100\.0% -> fail 50\.0% \(pass to fail\)/);
  assert.equal(run(['eval', 'compare', worse, good]).status, 0);
  assert.equal(JSON.parse(run(['eval', 'compare', good, good, '--json']).stdout).ok, true);
  assert.equal(run(['eval', 'compare', good]).status, 1);
});

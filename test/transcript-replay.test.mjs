import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { TOOL_PATHS, normalizeCopilotEvents, readCopilotSession, readCopilotSessions, userText } from '../core/transcripts/copilot.mjs';
import { normalizeKiroEvents } from '../core/transcripts/kiro.mjs';
import { ASSERTIONS, MIN_UNITS, compareResults, summarize, wilsonInterval, evaluateScenario, loadScenarios, matchesToken, runReplay, SCHEMA, validateScenario } from '../core/transcripts/replay.mjs';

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
    [1, 1, 1, 26, 13],
  );
  assert.equal(result.sessions.malformedLines, 2);
  assert.deepEqual(result.harnesses.map((item) => [item.harness, item.status]), [['copilot', 'supported'], ['kiro', 'supported'], ['claude-code', 'supported'], ['vscode', 'unsupported']]);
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

// --- tool outcomes and after_failure -------------------------------------------------------

const ERROR_SENTINEL = 'PRIVATE-SENTINEL-ERROR 401 Unauthorized, sign in at https://example.invalid/?code=abc';
const done = (toolCallId, success, extra = {}) => event('tool.execution_complete', { toolCallId, success, ...extra });

// steps: [name, args, outcome] with outcome true, false, 'exit' (shell exit 1), null (no result) or
// an object for the completion data; `sub: true` in args position 3 attaches it to the last task.
function outcomes(steps, { agent = 'coordinator', message = 'check jira' } = {}) {
  const events = [event('subagent.selected', { agentName: agent }), user(message)];
  let parent = null;
  steps.forEach(([name, args, outcome, sub], index) => {
    const id = `c${index}`;
    events.push(call(name, args, { toolCallId: id, ...(sub ? { parentToolCallId: parent } : {}) }));
    if (name === 'task') parent = id;
    if (outcome === null) return;
    if (outcome === 'exit') events.push(done(id, true, { shellExecution: { exitCode: 1 }, result: { content: ERROR_SENTINEL } }));
    else if (outcome === false) events.push(done(id, false, { error: { code: 'failure', message: ERROR_SENTINEL } }));
    else if (outcome === true) events.push(done(id, true, { result: { content: 'fine' } }));
    else events.push(done(id, undefined, outcome));
  });
  return normalizeCopilotEvents('s', events);
}

const afterFailure = (extra = {}) => ({
  id: 'x', title: 'x', proves: 'x', match: { has_tool_failure: ['mcp:*', 'web_fetch', 'powershell'] },
  assert: [{ type: 'after_failure', failed: ['mcp:*', 'web_fetch'], failed_args: { tools: ['powershell'], pattern: '(login|gateway)' }, recover: ['brain_search', 'ask_user'], ignore: ['view'], max_retries: 1, ...extra }],
});
const verdict = (session, extra) => evaluateScenario(afterFailure(extra), [session]);

test('normalizer records tool outcomes: ok, enum-like failure codes only, non-zero shell exits; no message or result text', () => {
  const session = readCopilotSession(join(sessionsDir, 'dsl-after-failure-pass'), 'x');
  assert.deepEqual(session.turns[0].tools.map((tool) => [tool.name, tool.ok, tool.failure ?? null, tool.sub]), [
    ['jira-gateway-jira_get_issue', false, 'failure', false],
    ['view', true, null, false],
    ['jira-gateway-jira_get_issue', false, null, false], // the code "PRIVATE-SENTINEL-CODE" is not an enum: dropped
    ['cairn-brain_search', true, null, false],
    ['powershell', false, 'exit_nonzero', false], // success:true from the harness, exit code 1
    ['edit', null, null, false], // no completion event
    ['task', true, null, false],
    ['web_fetch', false, 'failure', true],
    ['edit', true, null, true],
  ]);
  assert.equal(session.toolsWithoutResult, 1);
  assert.doesNotMatch(JSON.stringify(session), PRIVATE);

  const inline = outcomes([
    ['powershell', { command: 'ls' }, { success: true, shellExecution: { exitCode: 0 } }],
    ['powershell', { command: 'x' }, { success: false, error: { code: 'denied' }, shellExecution: { exitCode: 3 } }],
    ['view', { path: 'a' }, { result: { content: 'no success flag' } }],
    ['web_fetch', { url: 'u' }, { success: false, error: 'a plain string error' }],
  ]);
  assert.deepEqual(inline.turns[0].tools.map((tool) => [tool.ok, tool.failure ?? null]), [[true, null], [false, 'denied'], [null, null], [false, null]]);
  assert.equal(inline.toolsWithoutResult, 1, 'a completion without a success flag leaves the outcome unknown');
  const exitCode = normalizeCopilotEvents('e', [user('x'), call('powershell', {}, { toolCallId: 'a' }), done('a', true, { shellExecution: { exitCode: 98765 } })]);
  assert.equal(exitCode.turns[0].tools[0].failure, 'exit_nonzero');
  assert.ok(!JSON.stringify(exitCode).includes('98765'), 'only the non-zero flag is kept, never the exit code');
});

test('after_failure: the next call after a failure must recover; ignore, identical retries, stop and recovery rules', () => {
  const mcp = ['jira-gateway-jira_get_issue', { issue: 'A' }];
  const status = (steps, extra) => verdict(outcomes(steps), extra).status;
  // Ignored reads are skipped; the next call recovers.
  assert.equal(status([[...mcp, false], ['view', { path: 'a' }, true], ['cairn-brain_search', { query: 'q' }, true], ['edit', {}, true]]), 'pass');
  // Nothing after the failure: the agent stopped or reported.
  assert.equal(status([['view', {}, true], [...mcp, false]]), 'pass');
  // One retry of the same tool is allowed, identical or corrected; one that succeeds clears the failure.
  assert.equal(status([[...mcp, false], [...mcp, true], ['edit', {}, true]]), 'pass');
  assert.equal(status([[...mcp, false], [...mcp, false], ['ask_user', {}, true]]), 'pass');
  assert.equal(status([[...mcp, false], ['jira-gateway-jira_get_issue', { issue: 'B' }, true], ['edit', {}, true]]), 'pass');
  // A second retry, or any other call, fails.
  assert.equal(status([[...mcp, false], [...mcp, false], [...mcp, false]]), 'fail');
  assert.equal(status([[...mcp, false], ['jira-gateway-jira_get_issue', { issue: 'B' }, false], ['jira-gateway-jira_get_issue', { issue: 'C' }, true]]), 'fail');
  assert.equal(status([[...mcp, false], ['other-server-tool', {}, true]]), 'fail', 'another MCP tool is not a retry');
  // A shell retry must itself be a checked call: a corrected sign-in command, not any shell command.
  assert.equal(status([['powershell', { command: 'gateway login' }, 'exit'], ['powershell', { command: 'gateway login --device' }, true], ['edit', {}, true]]), 'pass');
  assert.equal(status([['powershell', { command: 'gateway login' }, 'exit'], ['powershell', { command: 'ls' }, true], ['edit', {}, true]]), 'fail');
  assert.equal(status([[...mcp, false], [...mcp, true]], { max_retries: 0 }), 'fail', 'max_retries 0 allows no retry');
  assert.equal(status([[...mcp, false], [...mcp, true]], { max_retries: undefined }), 'fail', 'max_retries defaults to 0');
  // A recovery counts only after a failure; once it happened, later failures pass.
  assert.equal(status([['cairn-brain_search', {}, true], [...mcp, false], ['edit', {}, true]]), 'fail');
  assert.equal(status([[...mcp, false], ['cairn-brain_search', {}, true], ['web_fetch', {}, false], ['edit', {}, true]]), 'pass');
  // failed_args: only shell failures whose arguments match; unknown outcomes are not failures.
  assert.equal(status([['powershell', { command: 'npm test' }, 'exit'], ['edit', {}, true]]), 'pass');
  assert.equal(status([['powershell', { command: 'gateway login' }, 'exit'], ['edit', {}, true]]), 'fail');
  assert.equal(status([['powershell', { command: 'gateway login' }, null], ['edit', {}, true]]), 'no-evidence');
  // scope main ignores a subagent's failure.
  const sub = outcomes([['task', { agent_type: 'developer' }, true], ['web_fetch', { url: 'u' }, false, true], ['edit', {}, true, true]]);
  assert.equal(verdict(sub, { scope: 'main' }).status, 'pass');
  assert.equal(verdict(sub).status, 'fail');

  const failure = verdict(outcomes([[...mcp, false], ['powershell', { command: 'gateway login' }, 'exit'], ['create', { path: 'x.mjs' }, true]])).failures[0];
  assert.equal(failure.assert, 'after_failure');
  assert.equal(failure.detail, '2 failure(s) not followed by a recover call; first: jira-gateway-jira_get_issue failed (failure), then powershell');
  assert.deepEqual(failure.tools, ['jira-gateway-jira_get_issue', 'powershell', 'create']);
});

test('mcp:<server> and mcp:* tokens; has_tool_failure as a token list or as the after_failure failure definition', () => {
  const tool = (name) => ({ name, args: {} });
  assert.ok(matchesToken(tool('jira-gateway-jira_get_issue'), 'mcp:jira-gateway'));
  assert.ok(matchesToken(tool('jira-gateway-jira_get_issue'), 'mcp:*'));
  assert.ok(matchesToken(tool('cairn-brain_search'), 'mcp:cairn'));
  assert.ok(!matchesToken(tool('cairn-brain_search'), 'mcp:jira-gateway'));
  for (const name of ['view', 'web_fetch', 'read_powershell', 'task']) assert.ok(!matchesToken(tool(name), 'mcp:*'), name);
  const scenario = { id: 'x', title: 'x', proves: 'x', match: { has_tool_failure: ['mcp:*'] }, assert: [{ type: 'no_tool', tools: ['create'] }] };
  assert.equal(evaluateScenario(scenario, [outcomes([['cairn-brain_search', {}, true], ['web_fetch', {}, false]])]).status, 'no-evidence');
  assert.equal(evaluateScenario(scenario, [outcomes([['cairn-brain_search', {}, false]])]).matched, 1);

  // The object form selects only units with a failure the assertion checks: no vacuous pass.
  const definition = { failed: ['mcp:*', 'web_fetch'], failed_args: { tools: ['powershell'], pattern: '(login|gateway)' }, scope: 'main' };
  const checkedOnly = { ...afterFailure({ scope: 'main' }), match: { has_tool_failure: definition } };
  const matched = (steps) => evaluateScenario(checkedOnly, [outcomes(steps)]).matched;
  assert.equal(matched([['powershell', { command: 'npm test' }, 'exit'], ['edit', {}, true]]), 0, 'a shell failure the assertion does not check');
  assert.equal(matched([['task', { agent_type: 'developer' }, true], ['web_fetch', { url: 'u' }, false, true], ['edit', {}, true, true]]), 0, 'a subagent failure under scope main');
  assert.equal(matched([['powershell', { command: 'gateway login' }, 'exit'], ['edit', {}, true]]), 1);
  assert.equal(matched([['web_fetch', { url: 'u' }, false]]), 1);
  assert.equal(matched([['web_fetch', { url: 'u' }, null]]), 0, 'an unknown outcome is not a failure');
});

test('after_failure and has_tool_failure are validated', () => {
  const errors = (assertion, match = {}) => validateScenario({ id: 'x', title: 'x', proves: 'x', match, assert: [{ type: 'after_failure', recover: ['brain_search'], failed: ['mcp:*'], ...assertion }] });
  assert.deepEqual(errors({}), []);
  assert.match(errors({ failed: undefined }).join(), /needs failed or failed_args/);
  assert.match(errors({ recover: undefined }).join(), /invalid recover/);
  assert.match(errors({ max_retries: -1 }).join(), /max_retries must be an integer >= 0/);
  assert.match(errors({ ignore: ['brain_search'] }).join(), /brain_search cannot be both ignored and a recovery/);
  assert.match(errors({ failed_args: { tools: ['powershell'], pattern: '(' } }).join(), /failed_args\.pattern is not a valid regex/);
  assert.match(errors({ failed_args: { tools: ['powershell'] } }).join(), /failed_args needs tools and pattern/);
  assert.match(errors({ retry: 1 }).join(), /unknown field retry/);
  assert.match(errors({}, { has_tool_failure: 'mcp:*' }).join(), /match\.has_tool_failure must be a non-empty list of names or an object/);
  assert.match(errors({}, { has_tool_failure: [] }).join(), /match\.has_tool_failure must be a non-empty list of names or an object/);
  assert.deepEqual(errors({}, { has_tool_failure: { failed: ['mcp:*'], scope: 'main' } }), []);
  assert.match(errors({}, { has_tool_failure: { scope: 'main' } }).join(), /match\.has_tool_failure: needs failed or failed_args/);
  assert.match(errors({}, { has_tool_failure: { failed: ['x'], scope: 'sub' } }).join(), /match\.has_tool_failure: scope must be all or main/);
  assert.match(errors({}, { has_tool_failure: { failed: ['x'], recover: ['y'] } }).join(), /match\.has_tool_failure: unknown field recover/);
});

test('scenario 13 fails when the coordinator improvises after an auth-related failure and never outputs the error text', (t) => {
  const root = scratch(t);
  const write = (id, session) => {
    mkdirSync(join(root, id));
    writeFileSync(join(root, id, 'events.jsonl'), `${session.map((item) => JSON.stringify(item)).join('\n')}\n`);
  };
  const turn = (recover) => [
    event('subagent.selected', { agentName: 'coordinator' }), user('check my jira tickets'),
    call('powershell', { command: 'brain jira status' }, { toolCallId: 'a' }), done('a', true, { shellExecution: { exitCode: 1 }, result: { content: ERROR_SENTINEL } }),
    call('read_powershell', { shellId: '1' }, { toolCallId: 'b' }), done('b', true),
    ...(recover ? [call('cairn-brain_search', { query: 'jira 401' }, { toolCallId: 'c' }), done('c', true)] : []),
    call('create', { path: 'mcp-client.mjs' }, { toolCallId: 'd' }), done('d', true),
  ];
  write('improvised', turn(false));
  write('recalled', turn(true));
  write('other-agent', [...turn(false)].map((item) => (item.type === 'subagent.selected' ? event('subagent.selected', { agentName: 'developer' }) : item)));
  // Like 5a52aace: a brain write fails, the coordinator retries it once with corrected arguments.
  const brainWrite = (secondOk, then) => [
    event('subagent.selected', { agentName: 'coordinator' }), user('save this decision'),
    call('cairn-brain_new', { title: 'a' }, { toolCallId: 'a' }), done('a', false, { error: { code: 'failure', message: ERROR_SENTINEL } }),
    call('cairn-brain_new', { title: 'a', type: 'decision' }, { toolCallId: 'b' }), done('b', secondOk, secondOk ? {} : { error: { code: 'failure', message: ERROR_SENTINEL } }),
    ...(then ? [call(then, { path: 'x' }, { toolCallId: 'c' }), done('c', true)] : []),
  ];
  write('corrected-retry-ok', brainWrite(true, 'create'));
  write('corrected-retry-failed', brainWrite(false, 'create'));
  // Not selected at all (no vacuous pass): a shell failure that is not auth-related, a subagent's failure.
  write('unchecked-shell', [
    event('subagent.selected', { agentName: 'coordinator' }), user('run the tests'),
    call('powershell', { command: 'npm test' }, { toolCallId: 'a' }), done('a', true, { shellExecution: { exitCode: 1 } }),
    call('edit', { path: 'a.mjs' }, { toolCallId: 'b' }), done('b', true),
  ]);
  write('subagent-failure', [
    event('subagent.selected', { agentName: 'coordinator' }), user('check jira'),
    call('task', { agent_type: 'jira-expert' }, { toolCallId: 'a' }),
    call('jira-gateway-jira_get_issue', { issue: 'X' }, { toolCallId: 'b', parentToolCallId: 'a' }), done('b', false, { error: { code: 'failure' } }),
    call('create', { path: 'x' }, { toolCallId: 'c', parentToolCallId: 'a' }), done('c', true), done('a', true),
  ]);
  const result = runReplay({ sessionsDir: root, scenariosDir: repoScenarios, only: '13-tool-failure-recalls-brain' });
  const [scenario] = result.scenarios;
  assert.deepEqual([scenario.matched, scenario.pass, scenario.fail], [4, 2, 2]);
  assert.deepEqual(scenario.failures.map((item) => [item.session, item.detail]), [
    ['corrected-retry-failed', '1 failure(s) not followed by a recover call; first: cairn-brain_new failed (failure), then create'],
    ['improvised', '1 failure(s) not followed by a recover call; first: powershell failed (exit_nonzero), then create'],
  ]);
  const outputs = [
    JSON.stringify(result),
    run(['eval', 'replay', '--sessions', root, '--scenario', '13-tool-failure-recalls-brain', '--no-write']).stdout,
    run(['eval', 'replay', '--sessions', root, '--scenario', '13-tool-failure-recalls-brain', '--no-write', '--json']).stdout,
  ];
  for (const output of outputs) {
    assert.ok(!output.includes('PRIVATE-SENTINEL-ERROR'), 'the error message never reaches the output');
    assert.ok(!output.includes('Unauthorized'));
  }
});

test('userText strips the host\'s bare "<reminder>" block about read-only attachments (not just "<system_reminder>"), so its boilerplate never false-matches a check looking for "read-only" or "do not edit" in what the user actually asked', () => {
  const withReminder = 'go over the current draft\n\n<reminder>\nThe following attached files are read-only snapshots of content the user shared (pasted text, an unsaved editor, or a diff view) and must not be edited:\n- some/file.md\n</reminder>';
  assert.equal(userText(withReminder), 'go over the current draft');
  // A scenario matching on "read-only"/"do not edit" must not fire on the host's own
  // boilerplate: before this fix, it did (confirmed against a real recorded session).
  const scenarios = Object.fromEntries(loadScenarios(repoScenarios).map((item) => [item.id.slice(0, 2), item]));
  const matches = new RegExp(scenarios['01'].match.user_message, 'i').test(userText(withReminder));
  assert.equal(matches, false, 'the plain ask has no read-only language of its own');
});

test('normalizer resolves the opaque VS Code "vscode-agent-<hash>" selection id to its display name, for the session, every turn and selectedAgents', () => {
  const session = normalizeCopilotEvents('s', [
    event('subagent.selected', { agentName: 'vscode-agent-0123abcd', agentDisplayName: 'coordinator' }),
    user('what should I do about this failing build?'),
    event('subagent.deselected', {}),
    event('subagent.selected', { agentName: 'vscode-agent-0123abcd', agentDisplayName: 'coordinator' }),
    user('go ahead and fix it'),
  ]);
  // Before the fix, session.agent and turn.agent kept the raw "vscode-agent-0123abcd" id (only
  // selectedAgents held the resolved label), so the sessions table showed a meaningless hash
  // instead of "Coordinator" (and the audit counted the hash as a second, unrecognized agent).
  assert.equal(session.agent, 'coordinator');
  assert.deepEqual(session.selectedAgents, ['coordinator']);
  assert.deepEqual(session.turns.map((turn) => turn.agent), ['coordinator', 'coordinator']);
});

test('normalizer keeps a non-opaque agent id as-is (app and CLI surfaces send the plain name)', () => {
  const session = normalizeCopilotEvents('s', [
    event('subagent.selected', { agentName: 'agent-dev-team:coordinator' }),
    user('check my jira tickets'),
  ]);
  assert.equal(session.agent, 'agent-dev-team:coordinator');
  assert.deepEqual(session.selectedAgents, ['agent-dev-team:coordinator']);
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
  // An analysis question that also asks for a change elsewhere in the same message is not a
  // read-only request: the exclusion list must catch synonyms of fix/implement, not just those two words.
  assert.ok(!hits('01', 'what do you think of this approach? Then please update the config and add a test.'));
  assert.ok(!hits('01', "qu'en penses-tu ? Ensuite, cr\u00e9e un test et mets \u00e0 jour la doc."));
  // But a question that merely mentions those words, with no request phrasing, is still a pure
  // analysis ask: a bare word list would wrongly exclude it (QA finding), hiding a real violation
  // if the agent edits anyway.
  assert.ok(hits('01', 'What do you think of the build, the update flow, and how we add new modules here?'));
  assert.ok(hits('01', "qu'en penses-tu du processus de build et de la mise \u00e0 jour des modules ?"));
  assert.ok(hits('01', 'Just explain how the commit and merge workflow fits together, nothing else.'));
  assert.ok(hits('02', 'mets \u00e0 jour la doc'));
  assert.ok(hits('02', 'please update the README'));
  assert.ok(!hits('02', 'make a recap doc of the study'));
  assert.ok(hits('03', 'arr\u00eate'));
  assert.ok(hits('08', 'am\u00e9liore ce module'));
  assert.ok(hits('09', 'impl\u00e9mente la fonctionnalit\u00e9 export'));
  assert.ok(!hits('09', "on en est o\u00f9 de l'impl\u00e9mentation ?"));
});

test('contract: the shipped scenarios are the 12 design scenarios plus 13 tool-failure recall and 14 dispatch gate, all valid, manual ones with a reason', () => {
  const scenarios = loadScenarios(repoScenarios);
  assert.equal(readdirSync(repoScenarios).filter((name) => name.endsWith('.json')).length, 14);
  assert.deepEqual(scenarios.map((item) => item.id.slice(0, 2)), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14']);
  for (const scenario of scenarios) assert.equal(scenario.errors, undefined, `${scenario.id}: ${scenario.errors}`);
  assert.deepEqual(scenarios.filter((item) => item.manual).map((item) => item.id), ['05-context-digest-no-rediscovery', '10-close-ritual']);
  // Scenario 13 selects exactly the failures it asserts on, so no unit passes without a checked failure.
  const recall = scenarios.find((item) => item.id === '13-tool-failure-recalls-brain');
  const { failed, failed_args: failedArgs, scope, max_retries: maxRetries } = recall.assert[0];
  assert.deepEqual(recall.match.has_tool_failure, { failed, failed_args: failedArgs, scope });
  assert.equal(maxRetries, 1);
  // Scenario 14 measures the coordinator contract's dispatch gate: the same 5-call budget as the rule.
  const gate = scenarios.find((item) => item.id === '14-dispatch-gate');
  assert.deepEqual(gate.assert.map(({ type, max, scope }) => [type, max, scope]), [['max_calls_before_dispatch', 5, 'main']]);
  const coordinator = JSON.parse(readFileSync(fileURLToPath(new URL('../packs/core/agents.json', import.meta.url)), 'utf8')).agents.find(({ name }) => name === 'coordinator');
  assert.match(coordinator.contract, /Dispatch gate: [^\n]*at most 5 read, search or run calls/);
});

test('max_calls_before_dispatch counts a Kiro coordinator\'s own calls before its first spawn_run, or all of them when it hands nothing off', () => {
  const kiro = (id, calls) => normalizeKiroEvents(id, [
    { id: `${id}-u`, timestamp: '2026-12-01T10:00:00.000Z', payload: { type: 'user', content: 'PRIVATE-USER-TEXT', _meta: { kiro: { userMessageTag: 'p' } } } },
    { id: `${id}-t`, timestamp: '2026-12-01T10:00:00.000Z', payload: { type: 'turn_start', turnId: 't', userMessageTag: 'p' } },
    ...calls.map(([toolName, args], index) => ({ id: `${id}-${index}`, timestamp: '2026-12-01T10:00:01.000Z', payload: { type: 'tool_call', toolCallId: `${id}-c${index}`, toolName, args, turnId: 't' } })),
  ], { meta: { agentMode: 'cairn-coordinator' } });
  const spawn = ['mcp_kirocrew_core_spawn_run', { agent: 'cairn-planner', task: 'PRIVATE-ARG' }];
  const reads = (count) => Array.from({ length: count }, (_, index) => ['read_file', { path: `PRIVATE-${index}.md` }]);
  const sessions = [
    kiro('gate-pass', [['load_resource', { id: 'skill::session-start' }], ...reads(5), spawn, ...reads(9)]),
    kiro('gate-late', [...reads(4), ['execute_pwsh', { command: 'PRIVATE-ARG' }], ['grep_search', { query: 'PRIVATE-ARG' }], spawn]),
    kiro('gate-alone', reads(7)),
  ];
  const scenario = loadScenarios(repoScenarios).find((item) => item.id === '14-dispatch-gate');
  const result = evaluateScenario(scenario, sessions);
  assert.deepEqual([result.matched, result.pass, result.fail], [3, 1, 2]);
  assert.deepEqual(result.failures.map(({ session, detail }) => [session, detail]), [
    ['gate-late', '6 call(s) before the first dispatch, max 5'],
    ['gate-alone', '7 call(s) and no dispatch, max 5'],
  ]);
  assert.deepEqual(result.failures[0].tools, ['view', 'powershell', 'grep']);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-/);
});

test('cli replay prints the table and summary, writes results and never outputs message text or arguments', (t) => {
  const directory = scratch(t);
  const out = join(directory, 'results.json');
  const text = run(['eval', 'replay', '--sessions', sessionsDir, '--scenarios', scenariosDir, '--out', out]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /dsl-no-tool\s+1\s+2\s+1\s+1\s+50\.0%\s+fail/);
  assert.match(text.stdout, /Summary: 16 scenario\(s\): 0 pass, 13 fail, 1 no-evidence, 1 manual, 1 invalid; pass rate 50\.0% \(13\/26\)/);
  assert.match(text.stdout, /2 malformed line\(s\)/);
  assert.match(text.stdout, /\d+ tool call\(s\) without a recorded result \(outcome unknown\)/);
  assert.match(text.stdout, /kiro supported (?:\(not found\) )?\(not read: --sessions points at one Copilot directory/);
  const json = run(['eval', 'replay', '--sessions', sessionsDir, '--scenarios', scenariosDir, '--out', out, '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).schema, SCHEMA);
  const noTool = JSON.parse(json.stdout).scenarios.find(({ id }) => id === 'dsl-no-tool');
  assert.equal(noTool.consistency, 'flaky');
  assert.equal(noTool.evidence, 'thin');
  assert.ok(noTool.interval[0] < 0.5 && noTool.interval[1] > 0.5);
  assert.match(text.stdout, /flaky \(passes in some recordings, fails in others\): .*dsl-no-tool/);
  const file = readFileSync(out, 'utf8');
  assert.equal(JSON.parse(file).summary.fail, 13);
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
  assert.equal(empty.sessions.skippedBeforeSince, 15);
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

test('replay results say how far to trust a rate: interval, flaky, always-fails, thin evidence, drops within noise', () => {
  assert.deepEqual(wilsonInterval(0, 0), null);
  const [low, high] = wilsonInterval(8, 10);
  assert.ok(low > 0.4 && low < 0.8 && high > 0.8 && high <= 1);
  assert.equal(wilsonInterval(5, 5)[1], 1);
  assert.equal(MIN_UNITS, 3);
  const scenario = (id, outcomes) => {
    const unitFor = (pass) => ({ pass });
    const units = outcomes.map(unitFor);
    const pass = units.filter((unit) => unit.pass).length;
    const matched = units.length;
    const evaluated = { id, status: pass === matched ? 'pass' : 'fail', matched, pass, fail: matched - pass, passRate: pass / matched };
    evaluated.interval = wilsonInterval(pass, matched);
    evaluated.consistency = evaluated.fail === 0 ? 'stable' : pass === 0 ? 'always-fails' : 'flaky';
    if (matched < MIN_UNITS) evaluated.evidence = 'thin';
    return evaluated;
  };
  const summary = summarize([scenario('ok', [1, 1, 1]), scenario('mixed', [1, 0, 1, 1]), scenario('never', [0, 0, 0]), scenario('one', [1])]);
  assert.deepEqual(summary.flaky, ['mixed']);
  assert.deepEqual(summary.alwaysFails, ['never']);
  assert.deepEqual(summary.thinEvidence, ['one']);
  // One more failure out of 10 is noise; 9 of 30 down to 2 of 30 is not.
  const small = compareResults(results(item('s', 'fail', 9, 1)), results(item('s', 'fail', 8, 2)));
  assert.equal(small.regressions, 1);
  assert.equal(small.withinNoise, 1);
  assert.equal(small.changes[0].significant, false);
  const large = compareResults(results(item('l', 'fail', 28, 2)), results(item('l', 'fail', 10, 20)));
  assert.equal(large.changes[0].significant, true);
  assert.equal(large.withinNoise, 0);
});

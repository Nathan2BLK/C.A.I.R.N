import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runAudit, formatAudit } from '../core/audit/audit.mjs';
import { RAW_ARGS, TOOL_PATHS, USER_TEXT } from '../core/transcripts/copilot.mjs';
import { KIRO_TOOLS, canonicalTool, normalizeKiroEvents, readKiroSession, readKiroSessions } from '../core/transcripts/kiro.mjs';
import { evaluateScenario, loadScenarios, runReplay } from '../core/transcripts/replay.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/transcripts', import.meta.url));
const kiroRoot = join(fixtures, 'kiro');
const mixed = join(kiroRoot, 'ws-fixture', 'sess_kiro-mixed');
const sessionsDir = join(fixtures, 'sessions');
const scenariosDir = join(fixtures, 'scenarios');
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const PRIVATE = /PRIVATE-/;
const NOW = new Date('2026-12-07T12:00:00Z');

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-kiro-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('kiro reader normalizes turns, maps tool names and never serializes message text or argument values', () => {
  const session = readKiroSession(mixed);
  assert.equal(session.id, 'sess_kiro-mixed');
  assert.equal(session.harness, 'kiro');
  assert.equal(session.started, '2026-12-01T09:00:00.000Z');
  assert.equal(session.agent, 'coordinator');
  assert.deepEqual(session.selectedAgents, ['coordinator', 'vibe']);
  assert.equal(session.malformed, 1);
  assert.equal(session.unattributedTools, 1, 'a tool call before any user message is counted');
  assert.equal(session.repeatedToolCalls, 1, 'a repeated toolCallId is counted once');
  assert.deepEqual(session.turns.map((turn) => [turn.origin, turn.userIndex, turn.eventId, turn.agent]), [
    ['user', 0, 'm03', 'coordinator'], ['user', 1, 'm18', 'vibe'], ['automation', 2, 'm23', 'coordinator'],
  ]);
  assert.match(session.turns[0][USER_TEXT], /^dsl-no-tool kiro case/);
  assert.deepEqual(session.turns.map((turn) => turn.tools.map((tool) => tool.name)), [
    ['skill', 'tool_load', 'cairn-brain_search', 'view', 'task', 'create', 'edit', 'semantic_rename', 'powershell', 'grep'],
    ['skill', 'kiro_powers'],
    ['bash'],
  ]);
  assert.deepEqual(session.unmappedTools, { semantic_rename: 1, kiro_powers: 1 });
  // Skill loads: load_resource skill::<name> and a disclosed skill.
  assert.deepEqual(session.skills.map((item) => [item.skill, item.userIndex]), [['cairn', 0], ['session-close', 1]]);
  assert.deepEqual(session.turns[1].skills, ['session-close']);
  // Delegation: invoke_sub_agent is task:<agent> with the cairn- prefix removed.
  assert.deepEqual(session.dispatches.map((item) => [item.agent, item.userIndex, item.sub]), [['developer', 0, false]]);
  // Steering: file names only, decoded, per turn.
  assert.deepEqual(session.turns[0].steering, ['cairn.md', 'cairn-planner.md', 'AGENTS.md']);
  assert.deepEqual(session.turns[1].steering, []);
  const [, , mcp, , , create, edit] = session.turns[0].tools;
  assert.deepEqual(mcp.args.keys, ['limit', 'query'], 'an MCP call exposes the MCP tool arguments');
  assert.deepEqual(mcp[RAW_ARGS], { query: 'PRIVATE-ARG-QUERY', limit: 5 });
  assert.deepEqual(create[TOOL_PATHS], ['docs/PRIVATE-ARG-NAME.md']);
  assert.deepEqual([create.args.extensions, edit.args.extensions], [['*.md'], ['*.mjs']]);
  assert.doesNotMatch(JSON.stringify(session), PRIVATE);
});

test('contract: one explicit mapping table; unmapped Kiro names are kept and counted', () => {
  for (const [kiro, canonical] of Object.entries({
    fs_write: 'create', fs_append: 'edit', str_replace: 'edit', read_file: 'view', grep_search: 'grep', file_search: 'glob',
    execute_pwsh: 'powershell', invoke_sub_agent: 'task', load_resource: 'skill', tool_call: 'mcp',
  })) assert.equal(KIRO_TOOLS[kiro], canonical, kiro);
  assert.deepEqual(canonicalTool('str_replace', { operations: [] }).name, 'edit');
  assert.deepEqual(canonicalTool('tool_call', { tool_id: 'cairn::brain_get' }).name, 'cairn-brain_get');
  assert.deepEqual([canonicalTool('tool_call', { tool_id: 'odd' }).name, canonicalTool('tool_call', {}).mapped], ['tool_call', false]);
  assert.deepEqual([canonicalTool('load_resource', { id: 'other::x' }).name, canonicalTool('load_resource', { id: 'other::x' }).mapped], ['load_resource', false]);
  assert.equal(canonicalTool('disclose_context', { name: 'x' }, { kiro: { disclosedContext: { type: 'steering' } } }).mapped, false);
  assert.deepEqual(canonicalTool('brand_new_tool', { a: 1 }), { name: 'brand_new_tool', raw: { a: 1 }, mapped: false });
  const session = normalizeKiroEvents('s', [
    { id: 'u', payload: { type: 'user', content: 'x' } },
    { payload: { type: 'tool_call', toolName: 'brand_new_tool', toolCallId: 'a' } },
    { payload: { type: 'tool_call', toolName: 'brand_new_tool', toolCallId: 'b' } },
  ]);
  assert.deepEqual(session.unmappedTools, { brand_new_tool: 2 });
  assert.deepEqual(session.turns[0].tools.map((tool) => tool.name), ['brand_new_tool', 'brand_new_tool']);
});

test('kiro reader reports missing messages, CLI sessions, malformed lines, unmapped names and old sessions', (t) => {
  const { sessions, report } = readKiroSessions({ root: kiroRoot });
  assert.deepEqual(sessions.map((item) => item.id), ['sess_kiro-failure', 'sess_kiro-mixed']);
  assert.deepEqual(
    [report.exists, report.directories, report.read, report.missingEvents, report.cliSessionsSkipped, report.malformedLines, report.unattributedTools, report.repeatedToolCalls],
    [true, 3, 2, 1, 1, 1, 1, 1],
  );
  assert.deepEqual(report.unmappedTools, { kiro_powers: 1, semantic_rename: 1 });
  assert.equal(report.toolsWithoutResult, sessions[0].toolsWithoutResult + sessions[1].toolsWithoutResult);
  assert.equal(readKiroSessions({ root: kiroRoot, since: new Date('2999-01-01') }).report.skippedBeforeSince, 2);
  assert.equal(readKiroSessions({ root: join(kiroRoot, 'absent') }).report.exists, false);

  // A broken session.json does not drop the session; it is counted.
  const root = scratch(t);
  const directory = join(root, 'ws', 'sess_broken');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'session.json'), '{not json');
  writeFileSync(join(directory, 'messages.jsonl'), '{"id":"x","timestamp":"2026-12-01T00:00:00Z","payload":{"type":"user","content":"hi"}}\n[1]\n');
  const broken = readKiroSessions({ root });
  assert.deepEqual([broken.report.read, broken.report.invalidSessionJson, broken.report.malformedLines], [1, 1, 1]);
  assert.equal(broken.sessions[0].started, '2026-12-01T00:00:00Z');
});

test('replay over mixed harnesses: Copilot and Kiro sessions together, failures keep their harness', () => {
  const copilotOnly = runReplay({ sessionsDir, scenariosDir });
  const result = runReplay({ sessionsDir, kiroSessionsDir: kiroRoot, scenariosDir });
  assert.equal(result.kiroSessions.read, 2);
  assert.deepEqual(result.kiroSessions.unmappedTools, { kiro_powers: 1, semantic_rename: 1 });
  assert.deepEqual(result.harnesses.map((item) => [item.harness, item.status, item.read ?? true]), [['copilot', 'supported', true], ['kiro', 'supported', true], ['claude-code', 'supported', false], ['vscode', 'unsupported', true]]);
  const byId = Object.fromEntries(result.scenarios.map((item) => [item.id, item]));
  assert.deepEqual([byId['dsl-no-tool'].matched, byId['dsl-no-tool'].fail], [3, 2]);
  const kiroFailure = byId['dsl-no-tool'].failures.find((item) => item.harness === 'kiro');
  assert.deepEqual([kiroFailure.session, kiroFailure.userIndex, kiroFailure.tools], ['sess_kiro-mixed', 0, ['create', 'edit']]);
  assert.ok(byId['dsl-no-tool'].failures.some((item) => item.harness === 'copilot'));
  assert.deepEqual([byId['dsl-skill-loaded'].matched, byId['dsl-skill-loaded'].pass], [3, 2], 'the disclosed Kiro skill counts as loaded');
  assert.equal(result.summary.units, copilotOnly.summary.units + 3);
  assert.doesNotMatch(JSON.stringify(result), PRIVATE);

  // --sessions alone never reads the default Kiro root; the skip is reported.
  const kiro = copilotOnly.harnesses.find((item) => item.harness === 'kiro');
  assert.deepEqual([kiro.status, kiro.read], ['supported', false]);
  assert.match(kiro.reason, /--kiro-sessions/);
  assert.equal(copilotOnly.kiroSessions, null);
});

test('kiro scenario tokens: task:<agent>, skill:<name> and MCP names match as for Copilot', () => {
  const session = readKiroSession(mixed);
  const scenario = {
    id: 'kiro-tokens', title: 't', proves: 'p', match: { user_message: '^dsl-no-tool kiro' },
    assert: [
      { type: 'tool_sequence', order: ['skill:cairn', 'brain_search', 'task:developer'] },
      { type: 'tool_before', first: ['view'], then: ['edit'] },
      { type: 'tool_args_no_match', tools: ['brain_search'], pattern: 'PRIVATE', field: 'query' },
    ],
  };
  const result = evaluateScenario(scenario, [session]);
  assert.deepEqual([result.matched, result.fail], [1, 1]);
  assert.deepEqual(result.failures.map((item) => item.assert), ['tool_args_no_match']);
  assert.doesNotMatch(JSON.stringify(result), PRIVATE);
});

test('cli replay prints the Kiro line with unmapped tool names and no private text', () => {
  const text = spawnSync(process.execPath, [cli, 'eval', 'replay', '--sessions', sessionsDir, '--kiro-sessions', kiroRoot, '--scenarios', scenariosDir, '--no-write'], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Kiro: 2 session\(s\) read from .*1 without messages\.jsonl.*1 Kiro CLI session\(s\) not read, 0 refused hand-off\(s\) not counted, 0 sub-agent session\(s\) \(0 without a parent session read\), 2 unmapped tool name\(s\): kiro_powers 1, semantic_rename 1\./);
  assert.match(text.stdout, /Kiro: .* \d+ tool call\(s\) without a recorded result \(outcome unknown\)/);
  assert.match(text.stdout, /fail {5}dsl-no-tool: kiro sess_kiro-mixed turn 0 no_tool/);
  assert.match(text.stdout, /fail {5}dsl-after-failure: kiro sess_kiro-failure turn 0 after_failure/);
  assert.doesNotMatch(text.stdout + text.stderr, PRIVATE);
});

test('kiro tool_result gives each call its outcome by toolCallId; result text is never kept; scenario 13 sees Kiro failures', () => {
  const session = readKiroSession(join(kiroRoot, 'ws-fixture', 'sess_kiro-failure'));
  assert.deepEqual(session.turns[0].tools.map((tool) => [tool.name, tool.ok, tool.failure ?? null]), [
    ['jira-gateway-jira_get_issue', false, null], // Kiro has no error code
    ['powershell', false, null],
    ['create', null, null], // no tool_result
  ]);
  assert.equal(session.toolsWithoutResult, 1);
  assert.doesNotMatch(JSON.stringify(session), PRIVATE);
  // The first call of a repeated toolCallId keeps the outcome; a result for an unknown call is ignored.
  const repeated = normalizeKiroEvents('s', [
    { id: 'u', payload: { type: 'user', content: 'x' } },
    { payload: { type: 'tool_call', toolName: 'web_fetch', toolCallId: 'a' } },
    { payload: { type: 'tool_call', toolName: 'web_fetch', toolCallId: 'a', status: 'completed' } },
    { payload: { type: 'tool_result', toolCallId: 'a', success: true } },
    { payload: { type: 'tool_result', toolCallId: 'zz', success: false } },
  ]);
  assert.deepEqual(repeated.turns[0].tools.map((tool) => tool.ok), [true]);

  const repoScenarios = fileURLToPath(new URL('../evals/scenarios', import.meta.url));
  const result = runReplay({ sessionsDir: join(kiroRoot, 'absent'), kiroSessionsDir: kiroRoot, scenariosDir: repoScenarios, only: '13-tool-failure-recalls-brain' });
  const [scenario] = result.scenarios;
  assert.deepEqual([scenario.matched, scenario.fail], [1, 1]);
  assert.deepEqual([scenario.failures[0].harness, scenario.failures[0].session, scenario.failures[0].detail],
    ['kiro', 'sess_kiro-failure', '2 failure(s) not followed by a recover call; first: jira-gateway-jira_get_issue failed, then powershell']);
  assert.doesNotMatch(JSON.stringify(result), PRIVATE);
});

// --- audit: Kiro unused and role steering -------------------------------------------------

const line = (id, timestamp, payload) => JSON.stringify({ id, timestamp, payload });

function writeKiroSession(root, id, { agentMode = 'cairn-coordinator', at, steering = [], tools = [] }) {
  const directory = join(root, 'ws', id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'session.json'), JSON.stringify({ id, agentMode, createdAt: at }));
  const lines = [
    line(`${id}-u`, at, { type: 'user', content: 'PRIVATE-USER-TEXT', _meta: { kiro: { userMessageTag: 'p' } } }),
    line(`${id}-t`, at, { type: 'turn_start', turnId: 't', userMessageTag: 'p' }),
    line(`${id}-s`, at, { type: 'steering_inclusion', turnId: 't', documents: steering.map((name) => `file:///c%3A/Users/u/.kiro/steering/${name}`) }),
    ...tools.map(([toolName, args], index) => line(`${id}-c${index}`, at, { type: 'tool_call', toolCallId: `${id}-c${index}`, toolName, args, turnId: 't' })),
  ];
  const file = join(directory, 'messages.jsonl');
  writeFileSync(file, `${lines.join('\n')}\n`);
  utimesSync(file, NOW, NOW);
}

function steeringFile(directory, name, inclusion, mtime) {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, name);
  writeFileSync(file, `---\ninclusion: ${inclusion}\n---\n\nrole\n`);
  utimesSync(file, mtime, mtime);
}

function kiroWorld(t) {
  const root = scratch(t);
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev', 'brain-skill'] }));
  const kiroHome = join(root, '.kiro');
  const roots = { copilot: join(root, 'no-copilot'), kiro: join(kiroHome, 'sessions'), vscode: join(root, 'no-vscode') };
  return { root, home, roots, steering: join(kiroHome, 'steering'), ledger: join(root, 'ledger.jsonl') };
}

test('audit: Kiro unused runs on Kiro sessions and role steering after manual install is a warning', async (t) => {
  const w = kiroWorld(t);
  const installed = new Date('2026-12-05T00:00:00Z');
  steeringFile(w.steering, 'cairn.md', 'always', installed);
  steeringFile(w.steering, 'cairn-planner.md', 'manual', installed);
  steeringFile(w.steering, 'cairn-qa.md', 'manual', installed);
  steeringFile(w.steering, 'cairn-committer.md', 'always', installed);
  writeKiroSession(w.roots.kiro, 'sess_after', {
    at: '2026-12-06T10:00:00.000Z', steering: ['cairn.md', 'cairn-planner.md', 'cairn-qa.md', 'cairn-committer.md'],
    tools: [['invoke_sub_agent', { name: 'cairn-developer', prompt: 'PRIVATE-ARG' }], ['load_resource', { id: 'skill::cairn' }]],
  });
  writeKiroSession(w.roots.kiro, 'sess_before', { at: '2026-12-04T10:00:00.000Z', steering: ['cairn.md', 'cairn-planner.md'] });
  writeKiroSession(w.roots.kiro, 'sess_clean', { at: '2026-12-06T11:00:00.000Z', agentMode: 'vibe', steering: ['cairn.md'] });

  const result = await runAudit({ home: w.home, packs: ['core', 'dev', 'brain-skill'], adapters: [], days: 30, now: NOW, roots: w.roots, ledgerPath: w.ledger });
  const check = (name, harness) => result.checks.find((item) => item.check === name && item.harness === harness);
  const unused = check('unused', 'kiro');
  assert.equal(unused.status, 'ran');
  assert.equal(unused.summary.sessions.read, 3);
  assert.equal(unused.summary.usage.agents.coordinator.selected, 2);
  assert.equal(unused.summary.usage.agents.developer.dispatches, 1);
  assert.equal(unused.summary.usage.skills.cairn.loads, 1);
  const kiroUnused = result.findings.filter((item) => item.check === 'unused' && item.evidence.harness === 'kiro').map((item) => item.subject);
  assert.ok(kiroUnused.includes('agent:dev/committer@kiro'));
  assert.ok(!kiroUnused.includes('agent:dev/developer@kiro'));
  assert.equal(check('unused', 'copilot').status, 'not-run');

  const steering = check('steering', 'kiro');
  assert.equal(steering.status, 'ran');
  const warning = result.findings.find((item) => item.rule === 'kiro-role-steering-always-loaded');
  assert.equal(warning.severity, 'warn');
  assert.deepEqual(warning.evidence, {
    harness: 'kiro', sessions: ['sess_after'], turns: 1, files: { 'cairn-planner.md': 1, 'cairn-qa.md': 1 }, manualSince: installed.toISOString(), days: 30,
  });
  assert.deepEqual(steering.summary.beforeManual, { turns: 1, files: { 'cairn-planner.md': 1 } });
  assert.deepEqual(steering.summary.notManual, { 'cairn-committer.md': 1 }, 'a role file installed without manual inclusion is listed apart');
  assert.equal(steering.summary.turnsWithRoleSteering, 2);

  const text = formatAudit(result);
  assert.match(text, /steering \(kiro\)\s+ran\s+1 finding\(s\)/);
  assert.match(text, /unused \(kiro\):\n/);
  assert.doesNotMatch(JSON.stringify(result) + text, PRIVATE);
});

test('audit steering: not-run with a reason when no role file is manual or no Kiro sessions exist', async (t) => {
  const w = kiroWorld(t);
  const empty = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], days: 30, now: NOW, roots: w.roots, ledgerPath: w.ledger });
  const reason = (result, check) => result.checks.find((item) => item.check === check && item.harness === 'kiro').reason;
  assert.match(reason(empty, 'unused'), /no Kiro transcripts/);
  assert.match(reason(empty, 'steering'), /no Kiro transcripts/);

  steeringFile(w.steering, 'cairn-planner.md', 'always', new Date('2026-12-01T00:00:00Z'));
  writeKiroSession(w.roots.kiro, 'sess_x', { at: '2026-12-06T10:00:00.000Z', steering: ['cairn-planner.md'] });
  const old = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], days: 30, now: NOW, roots: w.roots, ledgerPath: w.ledger });
  assert.match(reason(old, 'steering'), /no Kiro role steering file with inclusion: manual/);
});

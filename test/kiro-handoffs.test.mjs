// Kiro Crew hand-offs: a coordinator's spawn_run / spawn_sub_agents / subagent_<agent> calls are hand-offs, a
// specialist's own Kiro session is linked to the session that started it, and the Hub counts both under it.
// Every fixture is built here from the shape of a real install, with synthetic names and ids; the task
// and label text is a marker (PRIVATE-) that must never reach a report.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { agentCostRows } from '../hub/ui/lib/agent-cost.mjs';
import { ownerSession, summarizeSessions, usageView, weekView } from '../core/hub/usage.mjs';
import { normalizeCopilotEvents } from '../core/transcripts/copilot.mjs';
import { parseRange, runBaseline } from '../core/transcripts/baseline.mjs';
import { canonicalTool, normalizeKiroEvents, readKiroSessions } from '../core/transcripts/kiro.mjs';
import { handoffTargets, parseHandoffResult, subagentRunId } from '../core/transcripts/kiro-handoffs.mjs';
import { collectKiro } from '../core/usage/kiro.mjs';

const repoScenarios = fileURLToPath(new URL('../evals/scenarios', import.meta.url));
const AT = '2026-12-01T10:00:00.000Z';
const RUN = { planner: 'aaaaaaaaaaaaaaaa', developerOne: 'bbbbbbbbbbbbbbbb', developerTwo: 'cccccccccccccccc', qa: 'dddddddddddddddd', orphan: 'eeeeeeeeeeeeeeee' };

const line = (id, payload, ts = AT) => JSON.stringify({ id, timestamp: ts, payload });
const call = (toolCallId, toolName, args) => line(`${toolCallId}-call`, { type: 'tool_call', toolCallId, toolName, args, turnId: 't' });
const result = (toolCallId, content) => line(`${toolCallId}-result`, { type: 'tool_result', toolCallId, content, success: true, turnId: 't' });
const spawned = (...runs) => `Spawned ${runs.length} subagent(s). Results will arrive as completion events:\n${runs.map(([id, agent]) => `  ${id} (${agent}): PRIVATE-LABEL`).join('\n')}`;

function writeSession(root, id, { agentMode, workspace, credits, events = [] }) {
  const directory = join(root, 'ws', id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'session.json'), JSON.stringify({ id, agentMode, createdAt: AT, workspacePaths: [workspace], modelId: 'm' }));
  const lines = [
    line(`${id}-u`, { type: 'user', content: 'PRIVATE-USER-TEXT', _meta: { kiro: { userMessageTag: 'p' } } }),
    line(`${id}-t`, { type: 'turn_start', turnId: 't', userMessageTag: 'p' }),
    ...events,
    line(`${id}-usage`, { type: 'usage_summary', credits }, '2026-12-01T10:30:00.000Z'),
  ];
  writeFileSync(join(directory, 'messages.jsonl'), `${lines.join('\n')}\n`);
}

// One coordinator session, three specialists it started and that exist on disk, one it started whose session
// is gone, a refused spawn, and one specialist session whose parent is not on disk.
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-kiro-handoffs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const child = (name, agentMode, run, credits) => writeSession(root, name, { agentMode, workspace: `C:\\Users\\someone\\work\\subagent_${run}`, credits });
  child('sess_child_planner', 'cairn-planner', RUN.planner, 1);
  child('sess_child_dev1', 'cairn-developer', RUN.developerOne, 3);
  child('sess_child_dev2', 'cairn-developer', RUN.developerTwo, 5);
  child('sess_orphan', 'cairn-developer', RUN.orphan, 4);
  writeSession(root, 'sess_parent', {
    agentMode: 'cairn-coordinator', workspace: 'C:\\Users\\someone\\.kiro\\crew\\workspace', credits: 2,
    events: [
      // Three tasks in one call: the agents come from the call's `agents` list.
      call('c1', 'mcp_kirocrew_core_spawn_run', { tasks: [{ task: 'PRIVATE-1' }, { task: 'PRIVATE-2' }, { task: 'PRIVATE-3' }], agents: ['cairn-planner', 'cairn-developer', 'cairn-developer'] }),
      result('c1', spawned([RUN.planner, 'cairn-planner'], [RUN.developerOne, 'cairn-developer'], [RUN.developerTwo, 'cairn-developer'])),
      // Kiro Crew refused the spawn (and still marks the result successful): no specialist ran.
      call('c2', 'mcp_kirocrew_core_spawn_run', { tasks: [{ task: 'PRIVATE-4', agent: 'cairn-qa' }] }),
      result('c2', "Error: tasks[0].agent: unknown field for tool 'spawn_run.tasks[]'; accepted fields: task, model"),
      // One task, the agent in `agent`; the specialist's session is not on disk.
      call('c3', 'mcp_kirocrew_core_spawn_run', { agent: 'cairn-qa', task: 'PRIVATE-5' }),
      result('c3', spawned([RUN.qa, 'cairn-qa'])),
      // Through the deferred-tool executor, and a per-agent tool: no result recorded yet.
      call('c4', 'tool_call', { tool_id: 'kirocrew-core::spawn_sub_agents', arguments: { agents: [{ agent_or_mode: 'cairn-researcher', prompt: 'PRIVATE-6' }] } }),
      call('c5', 'subagent_cairn-coach', { prompt: 'PRIVATE-7' }),
      // Talking to a specialist that already runs is not a new hand-off.
      call('c6', 'mcp_kirocrew_core_spawn_continue', { agent_id: RUN.planner, message: 'PRIVATE-8' }),
    ],
  });
  return root;
}

test('handoffTargets: spawn_run, spawn_sub_agents and subagent_<agent> are hand-offs under every spelling; anything else is not', () => {
  const agents = (name, args) => handoffTargets(name, args)?.map((target) => target.agent);
  assert.deepEqual(agents('spawn_run', { task: 'x', agent: 'cairn-qa' }), ['cairn-qa']);
  assert.deepEqual(agents('mcp_kirocrew_core_spawn_run', { tasks: ['a', 'b', 'c'], agents: ['p', 'q'], agent: 'd' }), ['p', 'q', 'd'], 'agents[i] for tasks[i], agent for the rest');
  assert.deepEqual(agents('mcp_kirocrew_core_spawn_run', { tasks: [{ task: 'a', agent: 'own' }], agents: ['listed'] }), ['own']);
  assert.deepEqual(agents('mcp_kirocrew_core_spawn_run', { tasks: [{ task: 'a' }] }), [null], 'a task with no agent named: the result names it');
  assert.deepEqual(agents('kirocrew-core-spawn_sub_agents', { agents: [{ agent_or_mode: 'x', prompt: 'p' }, { prompt: 'q' }] }), ['x', null]);
  assert.deepEqual(agents('subagent_cairn-qa', { prompt: 'p' }), ['cairn-qa']);
  assert.deepEqual(agents('mcp_kirocrew_core_subagent_cairn-qa', {}), ['cairn-qa']);
  assert.deepEqual(agents('spawn_run', {}), [], 'a spawn call that lists no task starts nothing');
  for (const name of ['spawn_continue', 'mcp_kirocrew_core_spawn_status', 'invoke_sub_agent', 'read_file', 'spawn_runner']) assert.equal(handoffTargets(name, {}), null, name);
});

test('parseHandoffResult reads the run ids and agents of a spawn result, flags a refusal, and keeps no label', () => {
  const ok = parseHandoffResult(spawned([RUN.planner, 'cairn-developer'], [RUN.qa, 'cairn-qa']));
  assert.deepEqual(ok, { refused: false, runs: [{ runId: RUN.planner, agent: 'cairn-developer' }, { runId: RUN.qa, agent: 'cairn-qa' }] });
  assert.equal(parseHandoffResult('Error: 5 task(s) failed to start').refused, true);
  assert.deepEqual(parseHandoffResult('something else entirely'), { refused: false, runs: [] });
  assert.deepEqual(parseHandoffResult(undefined), { refused: false, runs: [] });
  assert.ok(!JSON.stringify(ok).includes('PRIVATE-'));
});

test('subagentRunId reads the run from a specialist workspace folder only', () => {
  assert.equal(subagentRunId([`C:\\Users\\x\\work\\subagent_${RUN.planner}`]), RUN.planner);
  assert.equal(subagentRunId(`/home/x/work/subagent_${RUN.planner}/`), RUN.planner);
  assert.equal(subagentRunId(['C:\\Users\\x\\.kiro\\crew\\workspace']), null);
  assert.equal(subagentRunId([`C:\\x\\subagent_${RUN.planner}\\sub`]), null);
  assert.equal(subagentRunId(undefined), null);
});

test('canonicalTool maps the hand-off tools to task, one target per specialist', () => {
  const direct = canonicalTool('mcp_kirocrew_core_spawn_run', { tasks: ['a', 'b'], agent: 'cairn-qa' });
  assert.deepEqual([direct.name, direct.mapped, direct.targets.length], ['task', true, 2]);
  const viaExecutor = canonicalTool('tool_call', { tool_id: 'kirocrew-core::spawn_run', arguments: { task: 'a', agent: 'cairn-qa' } });
  assert.deepEqual([viaExecutor.name, viaExecutor.mapped, viaExecutor.targets.length], ['task', true, 1]);
  assert.equal(canonicalTool('tool_call', { tool_id: 'cairn::brain_search', arguments: {} }).targets, undefined, 'an ordinary MCP call is unchanged');
});

test('a coordinator session counts one hand-off per specialist started, with the right agents, and never a refused spawn', (t) => {
  const { sessions, report } = readKiroSessions({ root: world(t) });
  const parent = sessions.find((session) => session.id === 'sess_parent');
  assert.deepEqual(parent.dispatches.map((dispatch) => dispatch.agent), ['planner', 'developer', 'developer', 'qa', 'researcher', 'coach']);
  assert.equal(parent.refusedHandoffs, 1);
  const tasks = parent.turns.flatMap((turn) => turn.tools).filter((tool) => tool.name === 'task');
  assert.deepEqual(tasks.map((tool) => tool.args.agent), ['planner', 'developer', 'developer', 'qa', 'researcher', 'coach'], 'replay scenarios (task:<agent>) see them');
  assert.deepEqual(parent.unmappedTools, { mcp_kirocrew_core_spawn_continue: 1 }, 'the hand-off tools are no longer unmapped; spawn_continue is not a hand-off');
  assert.deepEqual(parent.dispatches.map((dispatch) => dispatch.ok), [true, true, true, true, null, null]);
  assert.ok(parent.dispatches.every((dispatch) => dispatch.doneTs === null), 'a spawn returns when the specialist starts, not when it finishes');
  assert.equal(report.refusedHandoffs, 1);
  assert.ok(!JSON.stringify({ sessions, report }).includes('PRIVATE-'), 'no task, label or message text in a report');
});

test('a result that names the agent fills in a hand-off whose call named none', () => {
  const events = [
    { id: 'u', timestamp: AT, payload: { type: 'user', content: 'PRIVATE', _meta: { kiro: { userMessageTag: 'p' } } } },
    { id: 't', timestamp: AT, payload: { type: 'turn_start', turnId: 't', userMessageTag: 'p' } },
    { id: 'c', timestamp: AT, payload: { type: 'tool_call', toolCallId: 'c', toolName: 'spawn_run', args: { task: 'PRIVATE' }, turnId: 't' } },
    { id: 'r', timestamp: AT, payload: { type: 'tool_result', toolCallId: 'c', content: spawned([RUN.planner, 'cairn-brain-keeper']), success: true, turnId: 't' } },
  ];
  const session = normalizeKiroEvents('s', events);
  assert.deepEqual(session.dispatches.map((dispatch) => dispatch.agent), ['brain-keeper']);
});

test('specialist sessions are flagged and linked to the session that started them; the one without a parent says so', (t) => {
  const { sessions, report } = readKiroSessions({ root: world(t) });
  const byId = Object.fromEntries(sessions.map((session) => [session.id, session]));
  for (const id of ['sess_child_planner', 'sess_child_dev1', 'sess_child_dev2']) {
    assert.equal(byId[id].subagent, true, id);
    assert.equal(byId[id].parentSession, 'sess_parent', id);
  }
  assert.equal(byId.sess_orphan.subagent, true);
  assert.equal(byId.sess_orphan.parentSession, undefined, 'a link is never guessed');
  assert.equal(byId.sess_parent.subagent, undefined);
  assert.deepEqual(byId.sess_parent.dispatches.map((dispatch) => dispatch.child ?? null), ['sess_child_planner', 'sess_child_dev1', 'sess_child_dev2', null, null, null]);
  assert.equal(report.subagentSessions, 4);
  assert.equal(report.subagentSessionsUnlinked, 1);
});

test('the Hub lists the coordinator once, with its hand-offs and its specialists\' credits; the specialists are not sessions', (t) => {
  const root = world(t);
  const { sessions } = readKiroSessions({ root });
  const summary = summarizeSessions(sessions, new Date('2026-12-07T12:00:00Z'), 90);
  assert.equal(summary.sessions['kiro:sess_parent'].dispatches, 6);
  assert.equal(summary.sessions['kiro:sess_child_dev1'].parent, 'sess_parent');
  assert.equal(summary.sessions['kiro:sess_orphan'].subagent, true);
  assert.equal(summary.sessions['kiro:sess_orphan'].parent, undefined);

  const rows = collectKiro({ root, since: new Date(0) });
  assert.equal(rows.length, 5);
  const ledger = { exists: true, invalid: 0, rows, path: 'ledger' };
  const { data } = usageView({ ledger, days: 90, now: new Date('2026-12-07T12:00:00Z'), summary });
  assert.equal(data.sessionCount, 2, 'the coordinator and the specialist whose parent was not found');
  const parent = data.sessions.find((session) => session.session === 'sess_parent');
  assert.equal(parent.dispatches, 6);
  assert.deepEqual(parent.cost, { credit: 2 + 1 + 3 + 5 }, 'its own credits plus its specialists\'');
  assert.equal(parent.rows, 4);
  assert.deepEqual(parent.calls.map((callRow) => callRow.cost?.credit ?? null), [1, 3, 5, null, null, null]);
  const orphan = data.sessions.find((session) => session.session === 'sess_orphan');
  assert.equal(orphan.subagent, true);
  assert.deepEqual(orphan.cost, { credit: 4 });

  // Credits by agent: each specialist's work goes to its agent, the coordinator keeps its own; nothing is lost.
  const byAgent = Object.fromEntries(data.byAgent.map((entry) => [entry.key, entry]));
  assert.equal(byAgent.coordinator.cost.credit, 2);
  assert.equal(byAgent.planner.cost.credit, 1);
  assert.equal(byAgent.developer.cost.credit, 3 + 5 + 4);
  assert.equal(byAgent.coordinator.dispatches, 6);
  assert.equal(data.byAgent.reduce((sum, entry) => sum + (entry.cost.credit ?? 0), 0), 15);
  assert.equal(agentCostRows(data.sessions).find((entry) => entry.key === 'planner').called, 1);

  const week = weekView({ ledger, now: new Date('2026-12-07T12:00:00Z'), summary });
  assert.equal(week.week.sessions, 2);
  assert.equal(week.week.tools.kiro.sessions, 2);
});

test('without a session summary (an older collect), rows keep their own session: nothing is folded on a guess', (t) => {
  const rows = collectKiro({ root: world(t), since: new Date(0) });
  const { data } = usageView({ ledger: { exists: true, invalid: 0, rows, path: 'ledger' }, days: 90, now: new Date('2026-12-07T12:00:00Z'), summary: null });
  assert.equal(data.sessionCount, 5);
});

test('per-session averages: the baseline counts the coordinator once and puts its specialists\' credits and hand-offs under it', (t) => {
  const root = world(t);
  const ledgerPath = join(root, 'ledger.jsonl');
  writeFileSync(ledgerPath, `${collectKiro({ root, since: new Date(0) }).map((row) => JSON.stringify({ cached: 0, input_tokens: 0, output_tokens: 0, ...row })).join('\n')}\n`);
  const run = runBaseline({
    before: parseRange('2026-11-20..2026-11-26', '--before'), after: parseRange('2026-11-27..2026-12-03', '--after'),
    sessionsDir: join(root, 'none'), kiroSessionsDir: root, scenariosDir: repoScenarios, ledgerPath,
    roots: { copilot: join(root, 'none'), kiro: root, vscode: join(root, 'none') }, now: new Date('2026-12-07T00:00:00Z'),
  });
  const after = run.after;
  assert.deepEqual(after.sessions.byTool, { kiro: 2 }, 'the coordinator and the specialist without a parent');
  assert.equal(after.credits.credit.sessions, 2);
  assert.equal(after.credits.credit.total, 15);
  assert.equal(after.credits.credit.perSession, 7.5);
  assert.equal(after.dispatches.total, 6);
  assert.equal(after.dispatches.perSession, 3, '6 hand-offs over 2 sessions, not over 5');
  assert.deepEqual(after.dispatches.byAgent, { planner: 1, developer: 2, qa: 1, researcher: 1, coach: 1 });
  assert.equal(run.skipped.kiroTranscripts.subagentSessions, 4);
  assert.equal(run.skipped.kiroTranscripts.subagentSessionsUnlinked, 1);
  assert.equal(run.skipped.kiroTranscripts.refusedHandoffs, 1);
});

test('Copilot and Claude Code are unchanged: no sub-agent fields, and a row counts under its own session unless it names a parent', () => {
  const copilot = normalizeCopilotEvents('s1', [
    { type: 'user.message', data: { content: 'x' }, timestamp: AT },
    { type: 'tool.execution_start', data: { toolName: 'task', toolCallId: 'c1', arguments: { agent_type: 'qa' } }, timestamp: AT },
  ]);
  const summary = summarizeSessions([copilot], new Date('2026-12-07T12:00:00Z'), 90);
  const entry = summary.sessions['copilot:s1'];
  assert.equal(entry.dispatches, 1);
  for (const field of ['subagent', 'parent']) assert.ok(!(field in entry), field);
  assert.ok(!('child' in entry.calls[0]));
  assert.equal(ownerSession({ tool: 'copilot', session_id: 's1' }, summary), 's1');
  assert.equal(ownerSession({ tool: 'claude-code', session_id: 'agent-1', parent_session_id: 'main' }, summary), 'main');
});

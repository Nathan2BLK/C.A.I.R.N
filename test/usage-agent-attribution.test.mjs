// Which agent a session ran as, on every tool, from the shapes the tools really write (the issues cited
// in core/transcripts/copilot.mjs and docs/USER-GUIDE.md "Which agent a session ran as"): the hub's
// "Cost by agent" must not put a coordinator session in "Default chat", nor credit a delegated agent
// or an agent the tool dropped.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { instructedAgent, isZeroUsage, leadAgent, normalizeCopilotEvents, readCopilotSessions } from '../core/transcripts/copilot.mjs';
import { readClaudeSessions } from '../core/transcripts/claude-code.mjs';
import { summarizeSessions, usageView } from '../core/hub/usage.mjs';
import { agentCostRows } from '../hub/ui/lib/agent-cost.mjs';
import { usageModel } from '../hub/ui/lib/model-usage.mjs';
import { unitReason, unreadTools, goalsModel } from '../hub/ui/lib/model-quality.mjs';
import { agentsReport, formatAgentsReport } from '../core/usage/agents-report.mjs';

const ev = (type, data = {}, timestamp = '2026-12-10T10:00:00Z', agentId) => ({ type, data, timestamp, ...(agentId ? { agentId } : {}) });
const typed = (content, ts, extra = {}) => ev('user.message', { content, ...extra }, ts);
const task = (agent, id, ts) => ev('tool.execution_start', { toolName: 'task', toolCallId: id, arguments: { agent_type: agent } }, ts);
const done = (id, ts) => ev('tool.execution_complete', { toolCallId: id, success: true }, ts);
const cairnBlock = (name) => `<agent_instructions>\n<!-- cairn:managed-file -->\n\n# ${name}\n\nYou lead the team.\n</agent_instructions>\n\n`;

/* ---------- Copilot ---------- */

test('copilot: an agent picked at start and kept is the session agent', () => {
  const s = normalizeCopilotEvents('a', [
    ev('session.start', { startTime: '2026-12-10T10:00:00Z' }),
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T10:00:00.5Z'),
    typed('plan the release', '2026-12-10T10:00:01Z'),
    typed('go on', '2026-12-10T10:01:00Z'),
  ]);
  assert.equal(s.agent, 'coordinator');
  assert.equal(s.droppedAgent, undefined);
  assert.equal(s.agentEvidence.selected, 1);
});

test('copilot: an agent dropped before the first message (start-up race, untrusted folder) is the default chat, named apart', () => {
  // github/copilot-cli#5124: selected two or three times, then deselected about a second later.
  const s = normalizeCopilotEvents('b', [
    ev('session.start', {}),
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T10:00:00.6Z'),
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T10:00:00.7Z'),
    ev('subagent.deselected', {}, '2026-12-10T10:00:01.4Z'),
    typed('fix the bug', '2026-12-10T10:00:05Z'),
  ]);
  assert.equal(s.agent, null);
  assert.equal(s.droppedAgent, 'coordinator');
  const summary = summarizeSessions([s]).sessions['copilot:b'];
  assert.equal(summary.agent, null);
  assert.equal(summary.droppedAgent, 'coordinator');
});

test('copilot: an agent selected while a hand-off runs is the agent called, not the session agent (VS Code Chat panel)', () => {
  // microsoft/vscode#343405: the picker's agent is not applied; deselected before each message,
  // selected only while the default agent delegates through `task`.
  const s = normalizeCopilotEvents('c', [
    ev('subagent.deselected', {}, '2026-12-10T10:00:00Z'),
    typed('review this', '2026-12-10T10:00:01Z'),
    task('reviewer', 't1', '2026-12-10T10:00:02Z'),
    ev('subagent.selected', { agentName: 'reviewer' }, '2026-12-10T10:00:02.1Z'),
    ev('subagent.deselected', {}, '2026-12-10T10:00:09Z'),
    done('t1', '2026-12-10T10:00:10Z'),
    ev('subagent.deselected', {}, '2026-12-10T10:01:00Z'),
    typed('thanks', '2026-12-10T10:01:01Z'),
  ]);
  assert.equal(s.agent, null, 'the delegated reviewer must not become the session agent');
  assert.equal(s.droppedAgent, undefined);
  assert.equal(s.agentEvidence.delegated, 1);
  assert.deepEqual(s.dispatches.map((d) => d.agent), ['reviewer']);
});

test('copilot: a selection written by a sub-agent (top-level agentId) is ignored for the session agent', () => {
  const s = normalizeCopilotEvents('d', [
    ev('subagent.selected', { agentName: 'coordinator' }),
    typed('hello', '2026-12-10T10:00:01Z'),
    ev('subagent.selected', { agentName: 'planner' }, '2026-12-10T10:00:02Z', 'agent-x'),
    ev('subagent.deselected', {}, '2026-12-10T10:00:03Z', 'agent-x'),
    typed('next', '2026-12-10T10:00:04Z'),
  ]);
  assert.equal(s.agent, 'coordinator');
  assert.deepEqual(s.turns.map((t) => t.agent), ['coordinator', 'coordinator']);
});

test('copilot: a hand-off that never logged its end (interrupted) no longer hides the agent picked later', () => {
  const s = normalizeCopilotEvents('i', [
    ev('session.start', { startTime: '2026-12-10T10:00:00Z' }),
    typed('look into it', '2026-12-10T10:00:01Z'),
    task('researcher', 't9', '2026-12-10T10:00:02Z'),
    // Ctrl+C: no tool.execution_complete for t9.
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T10:05:00Z'),
    typed('plan the release', '2026-12-10T10:05:01Z'),
    typed('go on', '2026-12-10T10:06:01Z'),
  ]);
  assert.equal(s.agent, 'coordinator');
  assert.equal(s.agentEvidence.selected, 1);
  assert.equal(s.agentEvidence.delegated, 0);
  const pick = s.agentTrace.find((entry) => entry.type === 'subagent.selected');
  assert.deepEqual(pick, { type: 'subagent.selected', name: 'coordinator', agentId: false, openTasks: 1, delegated: false, beforeFirstMessage: false });
});

// Work-PC trace (2026-12-17): "selected coordinator > selected <agent> [agentId, delegated] > deselected
// [after a message]": the delegated agent's end comes after its task completed, with no agentId and no
// name. It was read as the person leaving the coordinator, so the rest of the session was "default chat".
test('copilot: the end of a delegated agent logged after its task completed does not drop the session agent', () => {
  const s = normalizeCopilotEvents('d', [
    ev('session.start', { startTime: '2026-12-10T10:00:00Z' }),
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T10:00:00.5Z'),
    typed('look into it', '2026-12-10T10:00:01Z'),
    task('researcher', 't1', '2026-12-10T10:00:02Z'),
    ev('subagent.selected', { agentName: 'researcher' }, '2026-12-10T10:00:03Z', 'agent-1'),
    done('t1', '2026-12-10T10:01:00Z'),
    ev('subagent.deselected', {}, '2026-12-10T10:01:01Z'),
    typed('now plan', '2026-12-10T10:02:00Z'),
    typed('go on', '2026-12-10T10:03:00Z'),
    typed('and ship', '2026-12-10T10:04:00Z'),
  ]);
  assert.equal(s.agent, 'coordinator');
  assert.equal(s.agentEvidence.deselected, 0);
  // With no delegated selection open, a deselection is still the person (or Copilot) leaving the agent.
  const left = normalizeCopilotEvents('l', [
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T10:00:00.5Z'),
    typed('one', '2026-12-10T10:00:01Z'),
    ev('subagent.deselected', {}, '2026-12-10T10:01:01Z'),
    typed('two', '2026-12-10T10:02:00Z'),
    typed('three', '2026-12-10T10:03:00Z'),
  ]);
  assert.equal(left.agent, null);
  assert.equal(left.agentEvidence.deselected, 1);
  assert.equal(left.agentEvidence.removedMidSession, 1, 'counted, so the report can say Copilot removed the agent mid-session');
});

test('copilot: a resumed session forgets hand-offs left open before it stopped', () => {
  const s = normalizeCopilotEvents('r', [
    typed('start', '2026-12-10T10:00:01Z'),
    task('coordinator', 't1', '2026-12-10T10:00:02Z'),
    ev('session.resume', {}, '2026-12-10T11:00:00Z'),
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T11:00:01Z'),
    typed('again', '2026-12-10T11:00:02Z'),
    typed('and again', '2026-12-10T11:00:03Z'),
  ]);
  assert.equal(s.agent, 'coordinator');
});

test('copilot: /agent typed during a session (no event, only the instructions in transformedContent) sets the agent', () => {
  // github/copilot-cli#2838: no dedicated event; the agent's instructions precede the next message.
  const s = normalizeCopilotEvents('e', [
    typed('first, a plain question', '2026-12-10T10:00:00Z'),
    typed('/agent coordinator', '2026-12-10T10:01:00Z', { transformedContent: `${cairnBlock('coordinator')}plan it` }),
    typed('and the tests', '2026-12-10T10:02:00Z'),
    typed('ship it', '2026-12-10T10:03:00Z'),
  ]);
  assert.deepEqual(s.turns.map((t) => t.agent), [null, 'coordinator', 'coordinator', 'coordinator']);
  assert.equal(s.agent, 'coordinator', 'most typed messages ran under the coordinator');
  assert.equal(s.agentEvidence.instructed, 1);
  assert.ok(!JSON.stringify(s).includes('You lead the team'), 'the instructions text is never kept');
});

test('copilot: instructedAgent reads a name attribute, a Cairn heading, a one-word heading, else "(custom agent)"', () => {
  assert.equal(instructedAgent('<agent_instructions name="planner">x</agent_instructions>'), 'planner');
  assert.equal(instructedAgent("<agent_instructions agent='agent-dev-team:coordinator'>x</agent_instructions>"), 'coordinator');
  assert.equal(instructedAgent(cairnBlock('docs-keeper')), 'docs-keeper');
  assert.equal(instructedAgent('<agent_instructions>\n---\nname: grooming\n---\n# Grooming\nrules</agent_instructions>'), 'Grooming');
  assert.equal(instructedAgent('<agent_instructions>You are a careful reviewer. Never post.</agent_instructions>'), '(custom agent)');
  assert.equal(instructedAgent('<agent_instructions>\n# A long title with words\n</agent_instructions>'), '(custom agent)');
  assert.equal(instructedAgent('plain text'), null);
  assert.equal(instructedAgent(undefined), null);
  // An unclosed block (cut line) still gives the name.
  assert.equal(instructedAgent('<agent_instructions name="qa">cut'), 'qa');
});

test('copilot: an agent named by the start event is used when nothing else names one', () => {
  const s = normalizeCopilotEvents('f', [ev('session.start', { selectedAgent: 'coordinator' }), typed('hi', '2026-12-10T10:00:01Z')]);
  assert.equal(s.agent, 'coordinator');
  assert.equal(s.agentEvidence.startEvent, 1);
});

test('copilot: a switch after the first message counts the agent most typed messages ran under', () => {
  const s = normalizeCopilotEvents('g', [
    typed('one', '2026-12-10T10:00:00Z'),
    ev('subagent.selected', { agentName: 'coordinator' }, '2026-12-10T10:00:30Z'),
    typed('two', '2026-12-10T10:01:00Z'),
    typed('three', '2026-12-10T10:02:00Z'),
  ]);
  assert.equal(s.agent, 'coordinator');
  assert.deepEqual(summarizeSessions([s]).sessions['copilot:g'].agents, ['coordinator']);
});

test('leadAgent: ties keep the first, briefs from other agents count only without typed messages', () => {
  assert.equal(leadAgent([{ origin: 'user', agent: 'a' }, { origin: 'user', agent: 'b' }]), 'a');
  assert.equal(leadAgent([{ origin: 'agent', agent: 'x' }, { origin: 'user', agent: null }]), null);
  assert.equal(leadAgent([{ origin: 'agent', agent: 'x' }]), 'x');
  assert.equal(leadAgent([], 'fallback'), 'fallback');
  assert.equal(leadAgent([{ origin: 'user', agent: 'a', duplicate: true }, { origin: 'user', agent: null }]), null);
});

test('copilot: VS Code opaque agent ids resolve to the display name', () => {
  const s = normalizeCopilotEvents('h', [ev('subagent.selected', { agentName: 'vscode-agent-1f2e', agentDisplayName: 'Coordinator' }), typed('x', '2026-12-10T10:00:01Z')]);
  assert.equal(s.agent, 'Coordinator');
});

/* ---------- Claude Code ---------- */

function claudeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-agents-'));
  const line = (o) => JSON.stringify(o);
  const reply = (id, ts) => line({ type: 'assistant', timestamp: ts, sessionId: 's-coord', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: 'ok' }] } });
  const coord = [
    line({ type: 'user', timestamp: '2026-12-10T10:00:00Z', uuid: 'u1', message: { content: 'plan' } }),
    reply('m1', '2026-12-10T10:00:01Z'), reply('m1', '2026-12-10T10:00:01Z'),
    line({ type: 'agent-setting', agentSetting: 'cairn:coordinator', sessionId: 's-coord' }),
  ].join('\n');
  const plain = [
    line({ type: 'user', timestamp: '2026-12-10T11:00:00Z', uuid: 'u2', message: { content: 'hello' } }),
    line({ type: 'assistant', timestamp: '2026-12-10T11:00:01Z', message: { id: 'm2', model: 'claude-sonnet-5-5', usage: { input_tokens: 3, output_tokens: 1 }, content: [] } }),
  ].join('\n');
  const empty = [
    line({ type: 'user', timestamp: '2026-12-10T12:00:00Z', uuid: 'u3', message: { content: 'hi' } }),
    line({ type: 'assistant', timestamp: '2026-12-10T12:00:01Z', message: { id: 'm3', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 }, content: [] } }),
  ].join('\n');
  for (const project of ['E--Code-cairn', 'E--Code-cairn-old']) mkdirSync(join(root, project), { recursive: true });
  writeFileSync(join(root, 'E--Code-cairn', 's-coord.jsonl'), coord);
  // The same session file in a second project folder (folder renamed or copied): one session.
  writeFileSync(join(root, 'E--Code-cairn-old', 's-coord.jsonl'), coord);
  writeFileSync(join(root, 'E--Code-cairn', 's-plain.jsonl'), plain);
  writeFileSync(join(root, 'E--Code-cairn', 's-empty.jsonl'), empty);
  return root;
}

test('claude code: agent-setting anywhere in the file names the session agent; a copy in another project folder counts once', () => {
  const root = claudeFixture();
  try {
    const { sessions, report } = readClaudeSessions({ root });
    assert.equal(sessions.length, 3);
    assert.equal(report.duplicateFiles, 1);
    assert.equal(report.read, 3);
    const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
    assert.equal(byId['s-coord'].agent, 'coordinator');
    assert.equal(byId['s-plain'].agent, null);
    assert.equal(byId['s-coord'].modelReplies, 1, 'one reply written as two lines counts once');
    assert.equal(isZeroUsage(byId['s-empty']), true, 'only a <synthetic> placeholder: no model call');
    assert.equal(isZeroUsage(byId['s-plain']), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cairn usage agents: counts, evidence and hints, no message text', () => {
  const root = claudeFixture();
  const copilot = mkdtempSync(join(tmpdir(), 'cairn-agents-cp-'));
  try {
    const write = (id, events) => { mkdirSync(join(copilot, id)); writeFileSync(join(copilot, id, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n')); };
    write('kept', [ev('subagent.selected', { agentName: 'coordinator' }), typed('secret plan A', '2026-12-10T10:00:01Z')]);
    write('dropped', [ev('subagent.selected', { agentName: 'coordinator' }), ev('subagent.deselected', {}), typed('secret plan B', '2026-12-10T10:00:01Z')]);
    write('slash', [typed('/agent coordinator', '2026-12-10T10:00:01Z', { transformedContent: `${cairnBlock('coordinator')}secret plan C` })]);
    const report = agentsReport({ roots: { copilot, claudeCode: root, kiro: null }, since: new Date('2026-01-01') });
    assert.deepEqual(report.harnesses.copilot.byAgent, { coordinator: 2, '(default: agent dropped)': 1 });
    assert.deepEqual(report.harnesses.copilot.dropped, { coordinator: 1 });
    assert.equal(report.harnesses['claude-code'].byAgent.coordinator, 1);
    assert.equal(report.harnesses['claude-code'].duplicateFiles, 1);
    assert.equal(report.harnesses['claude-code'].zeroUsage, 1);
    assert.ok(report.hints.some((h) => /dropped the agent/.test(h)));
    const text = formatAgentsReport(report) + JSON.stringify(report);
    assert.ok(!/secret plan|You lead the team|E--Code/.test(text), 'no message text, instructions or project folders');
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(copilot, { recursive: true, force: true }); }
});

test('cairn usage agents --explain: shapes per group, Copilot field names, common tags only, never text', () => {
  const copilot = mkdtempSync(join(tmpdir(), 'cairn-agents-explain-'));
  try {
    const shutdown = ev('session.shutdown', { totalNanoAiu: 5, totalPremiumRequests: 1, totalApiDurationMs: 10 });
    const write = (id, events) => { mkdirSync(join(copilot, id)); writeFileSync(join(copilot, id, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n')); };
    for (const n of [1, 2, 3]) {
      write(`plain${n}`, [
        ev('session.start', { startTime: '2026-12-10T10:00:00Z', producer: 'copilot-agent', copilotVersion: '1.0.78', context: { cwd: 'C:/secret/folder', gitRoot: 'C:/secret' }, 'my secret key': 1 }),
        typed('secret plan', '2026-12-10T10:00:01Z', { transformedContent: `<current_datetime>x</current_datetime><mytypedtag${n}>secret plan` }),
        task('brain-keeper', `t${n}`, '2026-12-10T10:00:02Z'),
        ev('subagent.selected', { agentName: 'brain-keeper' }, '2026-12-10T10:00:02.1Z'),
        done(`t${n}`, '2026-12-10T10:00:05Z'),
        ev('system.message', { role: 'system', content: 'secret prompt\n<!-- cairn:managed-file -->\n\n# coordinator\n\nsecret body' }),
        ev('system.message', { content: '<!-- cairn:managed-file -->\n# researcher\n' }, '2026-12-10T10:00:03Z', 'agent-9'),
        ev('assistant.turn_start', { agentMode: 'autopilot' }),
        ev('session.mode_changed', { newMode: 'secret value', nested: { agentSlug: 'secret value' }, 'secret key agent': 1 }),
        shutdown,
      ]);
      writeFileSync(join(copilot, `plain${n}`, 'workspace.yaml'), 'id: secret\nagent_name: secret\n  nested: secret\nclient_name: copilot-desktop\nhost_type: "secret value with, punctuation!"\n');
      writeFileSync(join(copilot, `plain${n}`, 'state.json'), JSON.stringify({ selectedAgent: 'secret', title: 'secret plan' }));
      writeFileSync(join(copilot, `plain${n}`, `secret-note-${n}.md`), 'secret');
    }
    write('coord', [ev('session.start', {}), ev('subagent.selected', { agentName: 'coordinator' }), typed('secret plan', '2026-12-10T10:00:01Z'), shutdown]);
    const report = agentsReport({ roots: { copilot, claudeCode: null, kiro: null }, since: new Date('2026-01-01'), explain: true });
    const plain = report.harnesses.copilot.explain['(default chat)'];
    assert.equal(plain.sessions, 3);
    assert.deepEqual(plain.traces, { 'start > selected brain-keeper [task open, delegated, after a message]': 3 });
    assert.deepEqual(plain.startKeys, { 'context,copilotVersion,producer,startTime,context.cwd,context.gitRoot': 3 });
    assert.deepEqual(plain.startValues, { 'copilotVersion=1.0.78': 3, 'producer=copilot-agent': 3 });
    assert.deepEqual(plain.tags, { current_datetime: 3 }, 'a tag found in fewer than 3 sessions is not shown');
    assert.equal(plain.eventTypes['session.mode_changed'], 3);
    assert.deepEqual(plain.agentFields, { 'assistant.turn_start.agentMode': 3, 'session.mode_changed.nested.agentSlug': 3, 'session.mode_changed.newMode': 3, 'subagent.selected.agentName': 3, 'system.message:agentId': 3, 'tool.execution_start.arguments.agent_type': 3 });
    assert.deepEqual(plain.folder, { 'state.json': 3, 'state.json:selectedAgent': 3, 'state.json:title': 3, 'workspace.yaml': 3, 'workspace.yaml:agent_name': 3, 'workspace.yaml:client_name': 3, 'workspace.yaml:client_name=copilot-desktop': 3, 'workspace.yaml:host_type': 3, 'workspace.yaml:id': 3 }, 'file and field names only; a file found in one session is not shown');
    assert.deepEqual(plain.modes, { 'assistant.turn_start.agentMode=autopilot': 3 });
    assert.deepEqual(plain.instructionFields, { 'system.message.content': 3, 'system.message.role': 3 });
    assert.deepEqual(plain.instructionAgents, { coordinator: 3 }, "a sub-agent's own instructions do not count");
    assert.equal(report.harnesses.copilot.explain.coordinator.sessions, 1);
    const text = formatAgentsReport(report) + JSON.stringify(report);
    assert.match(text, /agent events \(sessions, then the messages you typed/);
    assert.match(text, /\(typed 3, under an agent 0, 0 AIU\)/);
    assert.ok(!/secret|mytypedtag/.test(text), 'no text, paths, odd keys or one-off tags');
  } finally { rmSync(copilot, { recursive: true, force: true }); }
});

test('readCopilotSessions keeps the session agent across the real reader', () => {
  const copilot = mkdtempSync(join(tmpdir(), 'cairn-agents-cp2-'));
  try {
    mkdirSync(join(copilot, 's1'));
    writeFileSync(join(copilot, 's1', 'events.jsonl'), [ev('subagent.selected', { agentName: 'coordinator' }), typed('x', '2026-12-10T10:00:01Z')].map((e) => JSON.stringify(e)).join('\n'));
    const { sessions } = readCopilotSessions({ root: copilot });
    assert.equal(sessions[0].agent, 'coordinator');
  } finally { rmSync(copilot, { recursive: true, force: true }); }
});

/* ---------- Hub: cost by agent ---------- */

test('cost by agent covers every session of the window, not only the 50 listed', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const rows = [];
  const summary = { generated: now.toISOString(), sessions: {} };
  for (let i = 0; i < 80; i += 1) {
    const id = `s${String(i).padStart(3, '0')}`;
    const ts = new Date(now.getTime() - (i + 1) * 3600000).toISOString();
    rows.push({ tool: 'copilot', session_id: id, ts, model: 'm', cost_native: 1e9, unit: 'nano_aiu' });
    summary.sessions[`copilot:${id}`] = { harness: 'copilot', id, started: ts, agent: i < 60 ? 'coordinator' : null, dispatches: 0, calls: [], turns: 1 };
  }
  const view = usageView({ ledger: { exists: true, rows, invalid: 0, path: 'x' }, days: 7, now, summary });
  assert.equal(view.data.sessions.length, 50);
  const coord = view.data.byAgent.find((r) => r.key === 'coordinator');
  assert.equal(coord.sessions, 60, 'all 60 coordinator sessions, though only 50 sessions are listed');
  const m = usageModel(view.data, { requestedDays: 7, now, notes: view.notes });
  const items = m.byAgent[0].items;
  assert.equal(items.find((r) => r.key === 'coordinator').value, 60e9);
  assert.equal(items.find((r) => r.key === '(default)').value, 20e9);
});

test('cost by agent: dropped, default and unknown are three buckets, with plain labels', () => {
  const sessions = [
    { agent: null, droppedAgent: 'coordinator', transcript: true, harness: 'copilot', rows: 1, cost: { nano_aiu: 5 }, calls: [] },
    { agent: null, transcript: true, harness: 'claude-code', rows: 1, cost: { token: 7 }, calls: [] },
    { agent: null, transcript: false, harness: 'copilot', rows: 1, cost: { nano_aiu: 2 }, calls: [] },
  ];
  const rows = agentCostRows(sessions);
  assert.deepEqual(rows.map((r) => r.key).sort(), ['(default)', '(dropped)', '(unknown)']);
  const m = usageModel({ days: 7, units: { nano_aiu: { total: 7, exact: true }, token: { total: 7, exact: true } }, byTool: [], sessions: sessions.map((s, i) => ({ ...s, session: `x${i}`, start: '2026-12-15T10:00:00Z' })), sessionCount: 3, byAgent: rows }, { requestedDays: 7, now: new Date('2026-12-15T12:00:00Z') });
  const labels = m.byAgent.flatMap((g) => g.items.map((i) => i.label));
  assert.ok(labels.includes('Default chat: Copilot dropped the agent picked (Coordinator)'), labels.join(' | '));
  assert.ok(labels.includes('Default chat (Claude Code started without --agent)'));
  assert.ok(labels.includes('No session log on this computer (1 session)'), labels.join(' | '));
  assert.ok(!labels.some((l) => /Not known/.test(l)), 'the old wording is gone');
});

test('cost by agent: the row for sessions without a log counts them and says what happened and what to do', async () => {
  const { unknownAgentLabel, UNKNOWN_AGENT_HELP } = await import('../hub/ui/lib/model-usage.mjs');
  assert.equal(unknownAgentLabel(1), 'No session log on this computer (1 session)');
  assert.equal(unknownAgentLabel(7), 'No session log on this computer (7 sessions)');
  assert.equal(unknownAgentLabel(undefined), 'No session log on this computer', 'no count, no invented one');
  assert.match(UNKNOWN_AGENT_HELP, /no longer on this computer/);
  assert.match(UNKNOWN_AGENT_HELP, /before this version of Cairn could read that tool's sessions/);
  assert.match(UNKNOWN_AGENT_HELP, /Update Cairn, then run Collect usage/);

  const mk = (id, transcript, agent = null) => ({ id, session: id, harness: 'kiro', agent, transcript, rows: 1, cost: { credit: 2 }, calls: [], start: '2026-12-15T10:00:00Z' });
  const sessions = [mk('a', false), mk('b', false), mk('c', true, 'coordinator')];
  const data = { days: 7, units: { credit: { total: 6, exact: false } }, byTool: [], sessions, sessionCount: 3 };
  const m = usageModel(data, { requestedDays: 7, now: new Date('2026-12-15T12:00:00Z') });
  assert.deepEqual(m.unknownAgent, { sessions: 2, label: 'No session log on this computer (2 sessions)', help: UNKNOWN_AGENT_HELP });
  const item = m.byAgent.flatMap((g) => g.items).find((i) => i.key === '(unknown)');
  assert.equal(item.label, m.unknownAgent.label);
  assert.equal(item.sessions, 2);
  assert.equal(item.value, 4, 'the data logic is unchanged: the two sessions keep their cost');

  const none = usageModel({ ...data, sessions: [mk('c', true, 'coordinator')], sessionCount: 1 }, { requestedDays: 7, now: new Date('2026-12-15T12:00:00Z') });
  assert.equal(none.unknownAgent, null, 'no such session, no explanation');
});

/* ---------- Quality ---------- */

test('quality: a tool on this laptop that the latest results did not read is named (older Cairn)', () => {
  const q = { replay: { harnesses: [{ harness: 'copilot' }, { harness: 'kiro' }, { harness: 'vscode', status: 'unsupported' }] },
    baseline: { harnesses: [{ harness: 'claude-code', read: false }, { harness: 'copilot' }] } };
  assert.deepEqual(unreadTools(q, ['claude-code', 'vscode']), [{ tool: 'claude-code', in: ['checks', 'comparison'] }]);
  assert.deepEqual(unreadTools(q, ['copilot']), []);
  assert.deepEqual(unreadTools({ replay: null, baseline: null }, ['claude-code']), []);
  assert.deepEqual(unreadTools({ replay: { harnesses: [{ harness: 'claude-code', read: true }] } }, ['claude-code']), []);
});

test('quality: each tool of the cost goal says why it is not measured', () => {
  assert.match(unitReason({ unit: 'token', verdict: 'insufficient data', beforeSessions: 0, afterSessions: 9 }), /No session of this tool before Cairn.*30 days/);
  assert.match(unitReason({ unit: 'nano_aiu', verdict: 'insufficient data', beforeSessions: 12, afterSessions: 2 }), /since Cairn; has 2 sessions/);
  assert.match(unitReason({ unit: 'credit', verdict: 'insufficient data', beforeSessions: 1, afterSessions: 1 }), /before Cairn and 5 after/);
  assert.equal(unitReason({ unit: 'token', verdict: 'met', beforeSessions: 9, afterSessions: 9, pct: -0.4 }), null);
  const g = goalsModel({ baseline: { gates: { g1: { verdict: 'met', minSessions: 5, units: [
    { unit: 'nano_aiu', verdict: 'met', beforeSessions: 8, afterSessions: 8, pct: -0.4 },
    { unit: 'token', verdict: 'insufficient data', beforeSessions: 0, afterSessions: 8, pct: null } ] } } } });
  assert.equal(g.g1.units.find((u) => u.unit === 'token').why.startsWith('No session of this tool before Cairn'), true);
});

/* ---------- Kiro CLI sessions ---------- */

// Nate (2026-12-17): "some Kiro sessions still show nothing as agent". Kiro CLI sessions have usage rows
// in the ledger but no transcript Cairn replays, so the hub had no agent for them.
test('kiro: a CLI session file gives its agent to the report and to the hub summary, never its text', async () => {
  const { readKiroCliSessions } = await import('../core/transcripts/kiro.mjs');
  const kiro = mkdtempSync(join(tmpdir(), 'cairn-agents-kirocli-'));
  try {
    mkdirSync(join(kiro, 'cli'));
    const file = (id, state) => writeFileSync(join(kiro, 'cli', `${id}.json`), JSON.stringify({ session_id: id, created_at: '2026-12-10T10:00:00Z', session_state: { id, conversation_metadata: { user_turn_metadatas: [{}, {}] }, ...state } }));
    file('c1', { agent_name: 'cairn-coordinator', history: [{ agent: 'secret-in-history', text: 'secret plan' }] });
    file('c2', { rts_model_state: { agent: { name: 'cairn-developer', prompt: 'secret prompt' } } });
    file('c3', { agent_name: 'a secret sentence, not a name' });
    writeFileSync(join(kiro, 'cli', 'broken.json'), '{');
    const { sessions, read, withAgent } = readKiroCliSessions({ root: kiro });
    assert.equal(read, 3);
    assert.equal(withAgent, 2);
    assert.deepEqual(sessions.map((s) => [s.id, s.agent, s.cliTurns]).sort(), [['c1', 'coordinator', 2], ['c2', 'developer', 2], ['c3', null, 2]]);
    const summary = summarizeSessions(sessions, new Date('2026-12-11T00:00:00Z'));
    assert.equal(summary.sessions['kiro:c1'].agent, 'coordinator');
    assert.equal(summary.sessions['kiro:c1'].turns, 2);
    assert.equal(summary.sessions['kiro:c1'].cli, true);
    const report = agentsReport({ roots: { copilot: null, claudeCode: null, kiro }, since: new Date('2026-01-01'), explain: true });
    assert.deepEqual(report.harnesses.kiro.byAgent, { '(default chat)': 1, coordinator: 1, developer: 1 });
    assert.deepEqual(report.harnesses.kiro.cli.read, 3);
    assert.equal(report.harnesses.kiro.cli.fields['session_state.agent_name'], 2);
    const text = formatAgentsReport(report) + JSON.stringify(report) + JSON.stringify(summary);
    assert.match(text, /Kiro CLI sessions: 3, agent named in 2/);
    assert.ok(!/secret/.test(text), 'no value but a short agent name leaves the file');
  } finally { rmSync(kiro, { recursive: true, force: true }); }
});

// Team › Work: the work trace of a session (core/transcripts/flow.mjs), the overview and session views
// (core/hub/work.mjs), the on-demand messages (core/transcripts/messages.mjs), their API routes and the
// UI view models (hub/ui/lib/model-work.mjs).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeCopilotEvents } from '../core/transcripts/copilot.mjs';
import { readClaudeSessions } from '../core/transcripts/claude-code.mjs';
import { sessionFlow, toolKind } from '../core/transcripts/flow.mjs';
import { sessionMessages, textOf, validSessionId } from '../core/transcripts/messages.mjs';
import { summarizeSessions, sessionsSummaryPath, writeSessionsSummary } from '../core/hub/usage.mjs';
import { sessionRoutes, workSession, workView } from '../core/hub/work.mjs';
import { createHub } from '../core/hub/server.mjs';

const CLAUDE_ROOT = join(import.meta.dirname, 'fixtures', 'transcripts', 'claude-code');
const NOW = new Date('2026-12-01T12:00:00Z');
const ev = (type, data, timestamp) => ({ type, data, timestamp });
// Built at run time so the repository's own secret scan does not flag the test.
const FAKE_TOKEN = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('');

// A Copilot session: you ask, the coordinator hands work to developer, developer hands a search to
// explore (parentToolCallId), then qa comes back failed and developer is sent again in the same turn.
function copilotEvents() {
  return [
    ev('subagent.selected', { agentName: 'cairn:coordinator' }, '2026-12-01T10:00:00Z'),
    ev('user.message', { content: 'Add the export' }, '2026-12-01T10:00:01Z'),
    ev('tool.execution_start', { toolName: 'view', toolCallId: 'm1', arguments: { path: 'a.md' } }, '2026-12-01T10:00:02Z'),
    ev('tool.execution_complete', { toolCallId: 'm1', success: true }, '2026-12-01T10:00:03Z'),
    ev('tool.execution_start', { toolName: 'task', toolCallId: 'd1', arguments: { agent_type: 'cairn:developer', prompt: `build it, token ${FAKE_TOKEN}` } }, '2026-12-01T10:01:00Z'),
    ev('tool.execution_start', { toolName: 'edit', toolCallId: 'e1', parentToolCallId: 'd1', arguments: { path: 'x.ts' } }, '2026-12-01T10:01:10Z'),
    ev('tool.execution_complete', { toolCallId: 'e1', success: true }, '2026-12-01T10:01:11Z'),
    ev('tool.execution_start', { toolName: 'task', toolCallId: 'd2', parentToolCallId: 'd1', arguments: { agent_type: 'explore', prompt: 'find the callers' } }, '2026-12-01T10:01:20Z'),
    ev('tool.execution_start', { toolName: 'grep', toolCallId: 'g1', parentToolCallId: 'd2', arguments: { pattern: 'x' } }, '2026-12-01T10:01:21Z'),
    ev('tool.execution_complete', { toolCallId: 'g1', success: true }, '2026-12-01T10:01:22Z'),
    ev('tool.execution_complete', { toolCallId: 'd2', success: true, result: { content: 'two callers' } }, '2026-12-01T10:01:40Z'),
    ev('tool.execution_start', { toolName: 'powershell', toolCallId: 'p1', parentToolCallId: 'd1', arguments: { command: 'npm test' } }, '2026-12-01T10:02:00Z'),
    ev('tool.execution_complete', { toolCallId: 'p1', success: true }, '2026-12-01T10:02:30Z'),
    ev('tool.execution_complete', { toolCallId: 'd1', success: true, result: { content: 'done' } }, '2026-12-01T10:03:00Z'),
    ev('tool.execution_start', { toolName: 'task', toolCallId: 'd3', arguments: { agent_type: 'cairn:qa', prompt: 'review' } }, '2026-12-01T10:03:10Z'),
    ev('tool.execution_complete', { toolCallId: 'd3', success: false, error: { message: 'tests fail' } }, '2026-12-01T10:04:00Z'),
    ev('tool.execution_start', { toolName: 'task', toolCallId: 'd4', arguments: { agent_type: 'cairn:developer', prompt: 'fix' } }, '2026-12-01T10:04:10Z'),
    ev('tool.execution_complete', { toolCallId: 'd4', success: true }, '2026-12-01T10:05:00Z'),
    ev('assistant.message', { content: 'All done.' }, '2026-12-01T10:05:05Z'),
  ];
}

test('toolKind sorts canonical tool names into a few kinds of work', () => {
  assert.equal(toolKind('view'), 'read');
  assert.equal(toolKind('edit'), 'edit');
  assert.equal(toolKind('powershell'), 'run');
  assert.equal(toolKind('cairn-brain_search'), 'brain');
  assert.equal(toolKind('jira-search'), 'mcp');
  assert.equal(toolKind('task'), null, 'a hand-off is not counted as work');
  assert.equal(toolKind('report_intent'), 'other');
});

test('sessionFlow places nested hand-offs under the agent that made them and counts each agent own work', () => {
  const flow = sessionFlow(normalizeCopilotEvents('s1', copilotEvents()));
  assert.equal(flow.lead, 'coordinator');
  assert.deepEqual(flow.runs.map((r) => [r.n, r.agent, r.parent, r.ok]), [[1, 'developer', null, true], [2, 'explore', 1, true], [3, 'qa', null, false], [4, 'developer', null, true]]);
  assert.deepEqual(flow.runs[0].kinds, { edit: 1, run: 1 }, 'developer edited and ran; the nested grep is explore work');
  assert.deepEqual(flow.runs[1].kinds, { read: 1 });
  assert.deepEqual(flow.mainKinds, { read: 1 });
  assert.equal(flow.turns.length, 1);
  assert.equal(flow.ended, '2026-12-01T10:05:00Z');
});

test('sessionFlow reads Claude Code sub-agent runs from the fixture', () => {
  const { sessions } = readClaudeSessions({ root: CLAUDE_ROOT });
  const flow = sessionFlow(sessions.find((s) => s.id === 'sess-cc-main'));
  assert.equal(flow.lead, 'coordinator');
  assert.deepEqual(flow.runs.map((r) => r.agent), ['planner', 'developer', 'qa']);
  assert.ok(flow.runs.every((r) => r.parent === null));
  assert.deepEqual(flow.runs[0].kinds, { read: 1, brain: 1 });
});

test('summarizeSessions keeps the trace (parent, turn, kinds, return time) and never any text', () => {
  const summary = summarizeSessions([normalizeCopilotEvents('s1', copilotEvents())], NOW, 90);
  const s = summary.sessions['copilot:s1'];
  assert.equal(s.lead, 'coordinator');
  assert.equal(s.calls[1].parent, 1);
  assert.equal(s.calls[0].turn, 0);
  assert.equal(s.calls[0].doneTs, '2026-12-01T10:03:00Z');
  assert.deepEqual(s.flow.turns.map((t) => t.origin), ['user']);
  const text = JSON.stringify(summary);
  for (const secret of ['Add the export', 'build it', 'ghp_', 'two callers', 'All done']) assert.ok(!text.includes(secret), `no "${secret}" in sessions.json`);
});

test('workView: routes per request, review loops, nested hand-offs, filters by tool and period', () => {
  const summary = summarizeSessions([normalizeCopilotEvents('s1', copilotEvents()), ...readClaudeSessions({ root: CLAUDE_ROOT }).sessions], NOW, 90);
  const view = workView({ summary, days: 30, now: NOW });
  assert.equal(view.data.stats.withHandoffs, 2);
  assert.equal(view.data.stats.handoffs, 7);
  assert.equal(view.data.stats.nested, 1);
  assert.equal(view.data.stats.failed, 1);
  assert.equal(view.data.stats.loops, 1, 'qa then developer in the same request: the review sent work back');
  const nested = view.data.edges.find((e) => e.nested);
  assert.deepEqual([nested.from, nested.to], ['developer', 'explore']);
  assert.ok(view.data.routes.some((r) => r.steps.map((x) => x.agent).join('>') === 'planner>developer>qa'));
  assert.equal(workView({ summary, days: 30, now: NOW, tool: 'copilot' }).data.sessions.length, 1);
  assert.equal(workView({ summary, days: 1, now: new Date('2026-12-20T12:00:00Z') }).data.stats.withHandoffs, 0);
  assert.equal(workView({ summary: null, now: NOW }).data.stats.withHandoffs, 0);
});

test('sessionRoutes folds repeats and leaves nested hand-offs out', () => {
  const routes = sessionRoutes([{ order: 1, agent: 'developer', turn: 0, parent: null }, { order: 2, agent: 'explore', turn: 0, parent: 1 }, { order: 3, agent: 'developer', turn: 0, parent: null }, { order: 4, agent: 'qa', turn: 0, parent: null }]);
  assert.deepEqual(routes, [[{ agent: 'developer', times: 2 }, { agent: 'qa', times: 1 }]]);
});

test('workSession returns one trace and null for an unknown session', () => {
  const summary = summarizeSessions([normalizeCopilotEvents('s1', copilotEvents())], NOW, 90);
  const view = workSession({ summary, tool: 'copilot', id: 's1' });
  assert.equal(view.data.calls.length, 4);
  assert.equal(view.data.calls[0].ms, 120000);
  assert.equal(view.data.messages, true);
  assert.equal(workSession({ summary, tool: 'copilot', id: 'nope' }), null);
});

test('sessionMessages reads briefs and answers on demand, masks secrets, refuses odd ids', () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-work-msg-'));
  try {
    mkdirSync(join(root, 's1'));
    writeFileSync(join(root, 's1', 'events.jsonl'), copilotEvents().map((e) => JSON.stringify(e)).join('\n'));
    const out = sessionMessages({ harness: 'copilot', id: 's1', roots: { copilot: root } });
    assert.equal(out.available, true);
    const kinds = out.messages.map((m) => `${m.kind}:${m.from}>${m.to}${m.n ? `#${m.n}` : ''}`);
    assert.deepEqual(kinds, ['ask:you>coordinator', 'brief:coordinator>developer#1', 'brief:developer>explore#2', 'result:explore>developer#2', 'result:developer>coordinator#1', 'brief:coordinator>qa#3', 'result:qa>coordinator#3', 'brief:coordinator>developer#4', 'reply:coordinator>you']);
    const brief = out.messages[1];
    assert.ok(!brief.text.includes('ghp_'), 'the token is masked');
    assert.equal(brief.masked, 1);
    assert.equal(out.messages.find((m) => m.kind === 'result' && m.n === 3).ok, false);
    assert.equal(sessionMessages({ harness: 'copilot', id: '../etc', roots: { copilot: root } }).reason, 'invalid-id');
    assert.equal(sessionMessages({ harness: 'kiro', id: 's1', roots: {} }).reason, 'not-supported');
    assert.equal(sessionMessages({ harness: 'copilot', id: 'gone', roots: { copilot: root } }).reason, 'not-found');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('sessionMessages reads a Claude Code session with its sub-agent runs', () => {
  const out = sessionMessages({ harness: 'claude-code', id: 'sess-cc-main', roots: { claudeCode: CLAUDE_ROOT } });
  assert.equal(out.available, true);
  assert.deepEqual(out.messages.filter((m) => m.kind === 'brief').map((m) => [m.n, m.to]), [[1, 'planner'], [2, 'developer'], [3, 'qa']]);
  assert.ok(out.messages.some((m) => m.kind === 'result' && m.n === 1 && m.from === 'planner'));
  assert.ok(out.messages.some((m) => m.kind === 'ask' && m.from === 'you'));
});

test('textOf and validSessionId', () => {
  assert.equal(textOf([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb');
  assert.equal(textOf({ content: [{ type: 'text', text: 'x' }] }), 'x');
  assert.ok(validSessionId('3f1c-abc_d.e'));
  assert.ok(!validSessionId('a/b'));
  assert.ok(!validSessionId('..'));
});

// Session traces and messages need the hub token (the UI sends it with every call).
let hubToken = '';
function request(port, path) {
  return new Promise((resolvePromise, reject) => {
    httpRequest({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, 'x-cairn-token': hubToken } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* not json */ } resolvePromise({ status: res.statusCode, json, text }); });
    }).on('error', reject).end();
  });
}

test('GET /api/agents/work, /session and /messages; ignored tools stay hidden', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-work-api-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const ui = join(root, 'ui'); mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><title>UI</title>');
  const { sessions } = readClaudeSessions({ root: CLAUDE_ROOT });
  const recent = new Date();
  writeSessionsSummary(home, summarizeSessions(sessions.map((s) => ({ ...s, started: recent.toISOString(), dispatches: s.dispatches.map((d) => Object.assign(d, { ts: recent.toISOString() })) })), recent, 90));
  assert.ok(sessionsSummaryPath(home));
  const hub = createHub({ home, vault: null, roots: { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), claudeCode: CLAUDE_ROOT }, uiDir: ui });
  hubToken = hub.token;
  const { port } = await hub.listen(0);
  try {
    const work = await request(port, '/api/agents/work?days=7');
    assert.equal(work.status, 200, work.text);
    assert.equal(work.json.data.stats.withHandoffs, 1);
    const one = await request(port, '/api/agents/work/session?tool=claude-code&id=sess-cc-main');
    assert.equal(one.status, 200, one.text);
    assert.equal(one.json.data.calls.length, 3);
    const msgs = await request(port, '/api/agents/work/messages?tool=claude-code&id=sess-cc-main');
    assert.equal(msgs.status, 200, msgs.text);
    assert.equal(msgs.json.data.available, true);
    assert.equal((await request(port, '/api/agents/work?tool=vscode')).status, 400);
    assert.equal((await request(port, '/api/agents/work/session?tool=claude-code&id=..%2Fx')).status, 400);
    assert.equal((await request(port, '/api/agents/work/session?tool=claude-code&id=missing')).status, 404);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ignoredTools: ['claude-code'] }));
    assert.equal((await request(port, '/api/agents/work')).json.data.stats.withHandoffs, 0, 'a tool switched off shows nowhere');
    assert.equal((await request(port, '/api/agents/work/messages?tool=claude-code&id=sess-cc-main')).status, 404);
  } finally {
    await hub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('UI model: lanes, folded quiet time, addresses and messages', async () => {
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  const { traceLayout, workHref, parseSessionKey, messagesModel, workModel, spanText } = await import('../hub/ui/lib/model-work.mjs');
  const detail = {
    lead: 'coordinator', ended: '2026-12-01T13:05:00Z',
    turnsAt: [{ ts: '2026-12-01T10:00:00Z', origin: 'user' }, { ts: '2026-12-01T13:00:00Z', origin: 'user' }],
    calls: [
      { order: 1, agent: 'developer', parent: null, turn: 0, ts: '2026-12-01T10:01:00Z', doneTs: '2026-12-01T10:10:00Z', ok: true },
      { order: 2, agent: 'explore', parent: 1, turn: 0, ts: '2026-12-01T10:02:00Z', doneTs: '2026-12-01T10:03:00Z', ok: true },
      { order: 3, agent: 'qa', parent: null, turn: 1, ts: '2026-12-01T13:01:00Z', doneTs: null, ok: null },
    ],
  };
  const L = traceLayout(detail, { width: 960 });
  assert.deepEqual(L.lanes.map((l) => l.name), ['you', 'coordinator', 'developer', 'explore', 'qa']);
  assert.equal(L.folds.length, 1, 'the 3-hour pause is folded');
  const [dev, exp, qa] = L.runs;
  assert.equal(exp.from, 'developer', 'nested run hangs from its parent lane');
  assert.ok(exp.x0 > dev.x0 && exp.x1 < dev.x1);
  assert.equal(qa.open, true);
  assert.ok(qa.x0 > dev.x1 + 20, 'after the fold');
  assert.ok(L.runs.every((r) => r.x1 <= 960));
  assert.equal(L.links.filter((k) => k.kind === 'handoff').length, 3);
  assert.equal(L.links.filter((k) => k.kind === 'answer').length, 2, 'no answer drawn for an open run');
  assert.equal(traceLayout({ calls: [], turnsAt: [] }).empty, true);
  assert.equal(workHref('claude-code', 'abc'), '#/team?view=work&session=claude-code%3Aabc');
  assert.deepEqual(parseSessionKey('copilot:s-1'), { tool: 'copilot', id: 's-1' });
  assert.equal(parseSessionKey('copilot:../x'), null);
  assert.equal(spanText(125 * 60000), '2 h 05 min');
  const mm = messagesModel({ data: { available: true, messages: [{ kind: 'brief', from: 'coordinator', to: 'qa', n: 3, text: 'x' }, { kind: 'result', from: 'qa', to: 'coordinator', n: 3, ok: false, text: 'y' }] } });
  assert.equal(mm.messages[0].verb, 'handed work to');
  assert.equal(mm.messages[1].failed, true);
  assert.match(messagesModel({ data: { available: false, reason: 'not-supported' } }).reason, /Kiro/);
  const m = workModel({ data: { days: 30, stats: { withHandoffs: 0 }, agents: [], routes: [], edges: [], sessions: [] } });
  assert.equal(m.empty, true);
  assert.equal(m.noSummary, true);
});

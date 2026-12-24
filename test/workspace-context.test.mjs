// Workspace: what fills a session's context, what the next message costs, the advice, and a fresh start.
// The CLIs are the scripted fakes of test/fixtures/workspace; the sizes are those of a real Claude Code answer.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { contextAdvice, contextFromClaude, contextSummary, contextView, kiroContextPercent, neighbourModel } from '../hub/ui/lib/context-model.mjs';
import { costModel, costSignal } from '../hub/ui/lib/model-cost.mjs';
import { applyEvent, emptySession, sessionSummary } from '../hub/ui/lib/workspace-events.mjs';

const FIXTURES = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'workspace');
const fakes = (extra = []) => (name) => { const path = join(FIXTURES, name === 'claude' ? 'fake-claude.mjs' : 'fake-acp.mjs'); return { ok: true, file: process.execPath, prefix: [path, '--cairn-fake', ...extra], path, via: 'exe' }; };

async function until(read, check, label) {
  const end = Date.now() + 8000;
  for (;;) {
    const value = read();
    if (check(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value).slice(0, 400)}`);
    await new Promise((done) => { setTimeout(done, 25); });
  }
}

function box(t, extra) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-context-'));
  const userHome = join(root, 'home');
  const project = join(userHome, 'project');
  mkdirSync(join(userHome, '.cairn'), { recursive: true });
  mkdirSync(project);
  const m = new WorkspaceManager({ cairnHome: join(userHome, '.cairn'), userHome, resolve: fakes(extra) });
  t.after(async () => { await m.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  return { m, project };
}

const NOW = Date.parse('2026-12-23T20:00:00Z');
const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString();
/** A session folded from short descriptions of its turns. */
function session({ tool = 'claude-code', turns = [], options = [], size = 200_000, limit = null, parts = [], model = 'claude-opus-5-6' }) {
  const state = emptySession({ id: 'ws-x-1', tool, cwd: '/p', startedAt: at(-600) });
  let seq = 0;
  const say = (event) => { seq += 1; applyEvent(state, { seq, at: at(event.min ?? -1), ...event }); };
  if (options.length) say({ type: 'session.options', options });
  for (const [i, turn] of turns.entries()) {
    say({ type: 'turn.started', turn: i + 1, text: turn.text ?? 'go on', min: turn.min });
    for (const [k, step] of (turn.steps ?? []).entries()) { say({ type: 'tool.call', id: `t${i}-${k}`, kind: step.kind ?? 'read', title: 'x', status: 'pending', min: turn.min }); say({ type: 'tool.update', id: `t${i}-${k}`, status: step.failed ? 'failed' : 'completed', output: step.output ?? 'ok', min: turn.min }); }
    if (tool === 'claude-code') say({ type: 'usage', step: `s${i}`, model, inputTokens: 10, cacheReadTokens: turn.used - 10, cacheWriteTokens: 0, outputTokens: 0, cacheTtl: 3600, min: turn.min });
    else say({ type: 'usage', contextUsed: turn.used, contextSize: size, min: turn.min });
    if (turn.cost) say({ type: 'usage', costUsd: turn.cost, min: turn.min });
    say({ type: 'turn.ended', turn: i + 1, stop: 'end_turn', min: turn.min });
    if (tool === 'claude-code') say({ type: 'context', used: turn.used, size, limit, exact: true, model, parts, min: turn.min });
  }
  return state;
}
const MODELS = [{ id: 'model', name: 'Model', category: 'model', value: 'default', live: true, choices: ['default', 'haiku', 'sonnet', 'opus', 'fable'].map((value) => ({ value, name: value === 'default' ? 'Default' : value[0].toUpperCase() + value.slice(1) })) }];

test('context: Claude Code gives the total, the point where it summarises and the size of every part, without a model call', async (t) => {
  const { m, project } = box(t);
  const s = m.start({ tool: 'claude-code', cwd: project, text: 'hello' });
  const { state } = await until(() => m.get(s.id), (g) => g.state.context.parts.length > 0, 'the breakdown');
  const view = contextView(state);
  assert.equal(view.used, 35_000);
  assert.equal(view.room, 167_000, 'full means the point where the tool summarises by itself');
  assert.equal(view.exact, true);
  assert.equal(view.partsFrom, 'tool');
  assert.deepEqual(Object.fromEntries(view.parts.map((part) => [part.id, part.tokens])), { tool: 15_000, memory: 1500, agents: 2000, skills: 6500, messages: 10_000 }, 'deferred tools are not in the context');
  assert.equal(view.parts.reduce((sum, part) => sum + part.tokens, 0), view.used);
  assert.deepEqual(view.parts.find((part) => part.id === 'skills').items.map((item) => item.name), ['big', 'cairn']);
  assert.deepEqual(view.parts.find((part) => part.id === 'agents').items, [{ name: 'cairn', tokens: 2000 }]);
  assert.equal(state.context.cacheTtl, 3600);
  assert.ok(state.context.calledAt);

  const row = JSON.stringify(sessionSummary(state).context);
  assert.doesNotMatch(row, /CLAUDE\.md|big/, 'the list keeps numbers, not names');
  assert.equal(contextView({ tool: 'claude-code', context: JSON.parse(row) }).percent, view.percent, 'a row draws the same meter');

  m.prompt(s.id, '/compact');
  const after = await until(() => m.get(s.id), (g) => g.state.context.summaries === 1 && g.summary.status === 'ready', 'the summary');
  assert.match(after.state.items.find((item) => item.kind === 'notice' && /summarised/.test(item.text)).text, /when asked: 90k tokens became 6k/);
});

test('context: a Claude Code that does not know the question is not asked again, and what is missing is said', async (t) => {
  const { m, project } = box(t, ['no-context']);
  const s = m.start({ tool: 'claude-code', cwd: project, text: 'hello' });
  await until(() => m.get(s.id), (g) => g.summary.status === 'ready', 'the answer');
  m.prompt(s.id, 'again');
  const { state } = await until(() => m.get(s.id), (g) => g.state.turn === 2 && g.summary.status === 'ready', 'the second answer');
  assert.ok(state.context.used > 0, 'the total still comes from the usage of each call');
  assert.equal(state.items.some((item) => item.kind === 'notice' && item.level === 'error'), false);
  const view = contextView(state);
  assert.equal(view.percent, null, 'no size of the window: no percentage is made up');
  const none = contextView(emptySession({ id: 'ws-x-2', tool: 'kiro' }));
  assert.equal(none.known, false);
  assert.match(none.why, /Kiro has not sent/);
});

test('context: Kiro gives a percentage only, in the shapes of its versions 2 and 3', async (t) => {
  const { m, project } = box(t);
  for (const [words, percent] of [['kiro v2', 41.5], ['kiro v3', 63]]) {
    const s = m.start({ tool: 'kiro', cwd: project, text: words });
    const { state } = await until(() => m.get(s.id), (g) => g.summary.status === 'ready', words);
    const view = contextView(state);
    assert.equal(view.percent, percent);
    assert.equal(view.used, null);
    assert.deepEqual(view.parts, []);
  }
  assert.equal(kiroContextPercent({ method: 'session/update', params: { update: { sessionUpdate: 'plan' } } }), null);
  assert.equal(kiroContextPercent({ method: '_kiro.dev/metadata', params: { contextUsagePercentage: 'x' } }), null);
});

test('context: a tool that gives only the total gets parts worked out by Cairn, marked as such', () => {
  const state = session({ tool: 'copilot', turns: [{ used: 20_000, text: 'a'.repeat(400) }, { used: 32_000, steps: [{ output: 'x'.repeat(4000) }] }] });
  const view = contextView(state);
  assert.equal(view.partsFrom, 'cairn');
  assert.equal(view.room, 160_000, 'Copilot CLI documents that it summarises near 80 %');
  assert.equal(view.documented, true);
  const parts = Object.fromEntries(view.parts.map((part) => [part.id, part.tokens]));
  assert.equal(parts.startup, 19_900);
  assert.equal(parts.outputs, 1000);
  assert.equal(Object.values(parts).reduce((a, b) => a + b, 0), 32_000);
});

test('context: a large fall is a summary the tool made; growth starts again from there', () => {
  const state = session({ tool: 'copilot', turns: [{ used: 60_000 }, { used: 100_000 }, { used: 140_000 }, { used: 30_000 }] });
  assert.equal(state.context.summaries, 1);
  assert.match(state.items.find((item) => item.kind === 'notice').text, /by itself to make room: 140k tokens became 30k/);
  assert.equal(contextView(state).left, null, 'one reading since then says nothing about growth');
});

test('context: what each turn cost comes from the running total, also after a session is reopened', () => {
  const state = session({ turns: [{ used: 20_000, cost: 0.1 }, { used: 30_000, cost: 0.25 }, { used: 40_000, cost: 0.05 }] });
  assert.deepEqual(contextView(state).cost.turns.map((turn) => Number(turn.costUsd.toFixed(2))), [0.1, 0.15, 0.05]);
});

test('context: reading it is not activity: it never keeps a session from going to sleep', () => {
  const state = session({ turns: [{ used: 20_000 }] });
  const before = state.updatedAt;
  applyEvent(state, { seq: 99, at: at(500), type: 'context', used: 21_000, parts: [] });
  assert.equal(state.context.used, 21_000);
  assert.equal(state.updatedAt, before);
});

test('advice: nothing is said about a small conversation', () => {
  assert.deepEqual(contextAdvice(session({ turns: [{ used: 20_000 }, { used: 24_000 }] }), { now: NOW }), []);
});

test('advice: warns before the tool summarises by itself, with the messages left and two ways out', () => {
  const state = session({ limit: 167_000, turns: [{ used: 90_000 }, { used: 115_000 }, { used: 140_000 }], parts: [{ id: 'tool', tokens: 20_000 }, { id: 'messages', tokens: 120_000 }] });
  const [advice] = contextAdvice(state, { now: NOW, toolName: 'Claude Code' });
  assert.equal(advice.id, 'full');
  assert.match(advice.title, /84% full: about 1 more message like/);
  assert.match(advice.body, /starts at about 24k tokens instead of 140k/);
  assert.deepEqual(advice.actions.map((action) => action.id), ['fresh', 'compact']);
  assert.deepEqual(contextAdvice({ ...state, tool: 'codex' }, { now: NOW }).find((a) => a.id === 'full').actions.map((action) => action.id), ['fresh'], 'no summary command is offered where none is known');
  assert.deepEqual(contextAdvice({ ...state, to: { id: 'x' } }, { now: NOW }), [], 'not on a conversation that went on elsewhere');
});

test('advice: warns before a message is sent on an expired cache, never while the agent works', () => {
  const state = session({ size: 1_000_000, turns: [{ used: 120_000, min: -95 }] });
  const cold = contextAdvice(state, { now: NOW }).find((a) => a.id === 'cold');
  assert.match(cold.title, /120k tokens again/);
  assert.match(cold.body, /for 2 h|for 95 min/);
  assert.equal(contextAdvice(state, { now: NOW - 60 * 60_000 }).some((a) => a.id === 'cold'), false, 'within the hour it is still kept');
  assert.equal(contextAdvice({ ...state, turnOpen: true }, { now: NOW }).some((a) => a.id === 'cold'), false);
  assert.equal(contextAdvice(session({ tool: 'copilot', turns: [{ used: 120_000, min: -300 }] }), { now: NOW }).some((a) => a.id === 'cold'), false, 'a tool that does not say how long it is kept is not guessed at');
});

test('advice: a stronger model after steps that keep failing, a lighter one for short questions; only what the session offers', () => {
  const failing = session({ model: 'claude-sonnet-5-6', options: MODELS, turns: [{ used: 30_000, steps: Array.from({ length: 5 }, () => ({ kind: 'execute', failed: true })) }] });
  const up = contextAdvice(failing, { now: NOW }).find((a) => a.id === 'stronger');
  assert.deepEqual(up.actions.map((action) => [action.id, action.value]), [['fresh', 'opus'], ['model', 'opus']]);
  assert.equal(up.actions[0].pass, 'requests', 'a stronger model gets the requests, not the reasoning that failed');
  const small = session({ options: MODELS, turns: [{ used: 20_000 }, { used: 21_000 }, { used: 22_000 }] });
  const down = contextAdvice(small, { now: NOW });
  assert.deepEqual(down.map((a) => [a.id, a.where, a.actions[0].value]), [['lighter', 'panel', 'sonnet']]);
  const real = session({ options: MODELS, turns: [{ used: 20_000 }, { used: 21_000, steps: [{ kind: 'edit' }] }, { used: 22_000 }] });
  assert.deepEqual(contextAdvice(real, { now: NOW }), [], 'work that edits keeps its model');
  assert.equal(neighbourModel(session({ model: 'gpt-x', options: MODELS, turns: [{ used: 1 }] }), 1), null, 'a model Cairn cannot place gets no advice');
});

test('advice: names what goes with every message when it is heavy', () => {
  const state = session({ size: 1_000_000, turns: [{ used: 80_000 }], parts: [{ id: 'tool', tokens: 15_000 }, { id: 'skills', tokens: 40_000, items: [{ name: 'big', tokens: 35_000 }] }, { id: 'messages', tokens: 25_000 }] });
  const heavy = contextAdvice(state, { now: NOW, toolName: 'Claude Code' }).find((a) => a.id === 'heavy');
  assert.match(heavy.title, /^40k tokens go with every message/);
  assert.match(heavy.body, /big \(skills, 35k\)/);
});

test('contextFromClaude: an answer without numbers gives nothing, and one from before `kind` existed is read by name', () => {
  assert.equal(contextFromClaude(null), null);
  assert.equal(contextFromClaude({ categories: [] }), null);
  const old = contextFromClaude({ categories: [{ name: 'System prompt', tokens: 3000 }, { name: 'Messages', tokens: 500 }, { name: 'Free space', tokens: 9 }], totalTokens: 3500, maxTokens: 200_000 });
  assert.deepEqual(old.parts.map((part) => [part.id, part.tokens]), [['tool', 3000], ['messages', 500]]);
  assert.equal(old.limit, null);
});

test('fresh start: the same tool, agent and settings with an empty context, told what was said', async (t) => {
  const { m, project } = box(t);
  const s = m.start({ tool: 'claude-code', cwd: project, text: 'the key word is walnut', level: 'edits', options: { model: 'opus' }, maxBudgetUsd: 3 });
  await until(() => m.get(s.id), (g) => g.summary.status === 'ready', 'the first answer');
  assert.throws(() => m.switchTool(s.id, { tool: 'kiro', fresh: true, text: 'x' }), (e) => e.code === 'not_fresh');
  assert.throws(() => m.switchTool(s.id, { fresh: true, text: 'x', option: { id: 'model', value: 'not-offered' } }), (e) => e.code === 'invalid_option');
  assert.throws(() => m.switchTool(s.id, { tool: 'kiro', text: 'x', option: { id: 'model', value: 'opus' } }), (e) => e.code === 'invalid_option');
  const count = m.list().length;
  const preview = m.switchTool(s.id, { fresh: true, preview: true });
  assert.match(preview.brief, /restarted to keep it short[\s\S]*walnut/);
  assert.equal(m.list().length, count, 'a preview starts nothing');

  const next = m.switchTool(s.id, { fresh: true, text: 'hello' });
  const done = await until(() => m.get(next.id), (g) => g.summary.status === 'ready', 'the fresh session');
  assert.equal(done.state.tool, 'claude-code');
  assert.equal(done.state.mode, 'edits');
  assert.equal(done.state.from.fresh, true);
  assert.equal(done.state.brief, preview.brief, 'it is told exactly what was shown');
  assert.match(done.state.command, /--model opus/);
  assert.match(done.state.command, /--max-budget-usd 3/);
  const changed = m.switchTool(next.id, { fresh: true, text: 'hello', option: { id: 'model', value: 'sonnet' } });
  const last = await until(() => m.get(changed.id), (g) => g.summary.status === 'ready', 'the fresh session on another model');
  assert.match(last.state.command, /--model sonnet/);
  await until(() => m.get(s.id), (g) => ['stopped', 'ended'].includes(g.summary.status), 'the earlier session stops');
});

test('fresh start: Full trust never carries over', async (t) => {
  const { m, project } = box(t);
  const s = m.start({ tool: 'claude-code', cwd: project, text: 'hello', level: 'full', confirm: true });
  await until(() => m.get(s.id), (g) => g.summary.status === 'ready', 'the first answer');
  const next = m.switchTool(s.id, { fresh: true, text: 'hello' });
  assert.equal(m.get(next.id).state.mode, 'ask');
});

test('cost panel: the fullest open conversation first, amounts only from the tool that gives them, and one line when a decision is due', () => {
  const parts = [{ id: 'tool', tokens: 15_000 }, { id: 'skills', tokens: 5000, items: [{ name: 'big', tokens: 5000 }] }, { id: 'messages', tokens: 120_000 }];
  const near = { ...sessionSummary(session({ limit: 167_000, turns: [{ used: 100_000, cost: 0.4 }, { used: 120_000, cost: 0.7 }, { used: 140_000, cost: 1 }], parts })), id: 'near', live: true, title: 'Search' };
  const small = { ...sessionSummary(session({ limit: 167_000, turns: [{ used: 20_000, cost: 0.5 }] })), id: 'small', live: true, title: 'Small' };
  const kiro = { id: 'k', tool: 'kiro', status: 'working', live: true, title: 'Chart', usage: {}, context: { ...emptySession({ id: 'k', tool: 'kiro' }).context, percent: 41 } };
  const ended = { ...near, id: 'old', status: 'ended', live: false };
  const moved = { ...near, id: 'moved', to: { id: 'near' } };
  const m = costModel({ sessions: [small, ended, kiro, moved, near] }, { now: NOW });
  assert.deepEqual(m.rows.map((r) => [r.id, Math.round(r.percent)]), [['near', 84], ['k', 41], ['small', 12]]);
  assert.equal(m.costUsd, 1.5);
  assert.equal(m.rows[0].lastUsd.toFixed(2), '0.30');
  assert.deepEqual([m.load.tokens, m.load.parts.map((part) => part.id)], [20_000, ['tool', 'skills']]);
  assert.deepEqual(costSignal({ sessions: [small, near] }, { now: NOW }), { tone: 'attention', text: '"Search" is 84% full: start fresh before Claude Code cuts it short', href: '#/workspace/near' });
  assert.equal(costSignal({ sessions: [small, kiro] }, { now: NOW + 9 * 3600_000 }), null, 'an expired cache is said in the conversation, not here');
  assert.deepEqual([costModel(null).open, costModel(null).fullest, costSignal(null)], [0, null, null]);
});

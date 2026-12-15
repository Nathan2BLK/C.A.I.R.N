import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { claudeTotals, collectClaudeCode, isCairnAgent, summarizeClaudeSessions } from '../core/usage/claude-code.mjs';
import { collectUsage } from '../core/usage/collect.mjs';
import { usageView, weekView } from '../core/hub/usage.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const line = (o) => JSON.stringify(o);
const reply = ({ id, request, ts, model = 'claude-sonnet-5-5', usage, session, extra = {} }) => line({
  type: 'assistant', sessionId: session, timestamp: ts, requestId: request, uuid: `${id}-${ts}`, ...extra,
  message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'PRIVATE ANSWER' }], usage },
});

// Synthetic transcripts in the layout Claude Code 2.x writes (no real data).
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-claude-sessions-'));
  const project = join(root, '-work-repo');
  const subagents = join(project, 'main-1', 'subagents');
  mkdirSync(subagents, { recursive: true });
  const usage = { input_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000, output_tokens: 50 };
  writeFileSync(join(project, 'main-1.jsonl'), [
    line({ type: 'agent-setting', agentSetting: 'cairn:coordinator', sessionId: 'main-1' }),
    line({ type: 'user', sessionId: 'main-1', timestamp: '2026-12-10T09:00:00Z', message: { role: 'user', content: 'PRIVATE QUESTION' } }),
    // One reply, three content blocks: three lines, one id, counted once.
    reply({ id: 'm1', request: 'r1', ts: '2026-12-10T09:00:01Z', usage, session: 'main-1' }),
    reply({ id: 'm1', request: 'r1', ts: '2026-12-10T09:00:02Z', usage, session: 'main-1' }),
    reply({ id: 'm1', request: 'r1', ts: '2026-12-10T09:00:03Z', usage, session: 'main-1' }),
  ].join('\n'));
  // Sub-agent with a manifest naming a Cairn role, lines with their own session id.
  writeFileSync(join(subagents, 'agent-a1.meta.json'), line({ agentType: 'cairn:researcher', description: 'PRIVATE TASK', toolUseId: 't1' }));
  writeFileSync(join(subagents, 'agent-a1.jsonl'), [
    reply({ id: 's1', request: 'r2', ts: '2026-12-10T09:01:00Z', model: 'claude-haiku-5-5', usage: { input_tokens: 30, output_tokens: 10 }, session: 'sub-a1', extra: { isSidechain: true, agentId: 'a1' } }),
    reply({ id: 's2', request: 'r3', ts: '2026-12-10T09:01:30Z', model: 'claude-haiku-5-5', usage: { input_tokens: 20, output_tokens: 5 }, session: 'sub-a1', extra: { isSidechain: true, agentId: 'a1' } }),
  ].join('\n'));
  // Sub-agent without a manifest: the line's attributionAgent names it (not a Cairn agent).
  writeFileSync(join(subagents, 'agent-b2.jsonl'),
    reply({ id: 's3', request: 'r4', ts: '2026-12-10T09:02:00Z', usage: { input_tokens: 7, output_tokens: 3 }, session: 'main-1', extra: { isSidechain: true, agentId: 'b2', attributionAgent: 'Explore' } }));
  // Another session, no agent at all.
  writeFileSync(join(project, 'plain-2.jsonl'),
    reply({ id: 'p1', request: 'r5', ts: '2026-12-11T10:00:00Z', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 9 }, session: 'plain-2' }));
  return root;
}

test('claude code sessions: dedupe, tokens by kind, sub-agents under their parent, Cairn agents', () => {
  const rows = collectClaudeCode({ root: fixture() });
  assert.equal(rows.length, 5, 'one row per reply: the 3 lines of m1 count once');
  const sessions = summarizeClaudeSessions(rows);
  assert.deepEqual(sessions.map((s) => s.session_id), ['main-1', 'plain-2']);
  const [main, plain] = sessions;
  assert.deepEqual(main.models, ['claude-haiku-5-5', 'claude-sonnet-5-5']);
  assert.deepEqual(main.tokens, { input: 4 + 30 + 20 + 7, output: 50 + 10 + 5 + 3, cache_write: 100, cache_read: 2000, total: 154 + 40 + 25 + 10 });
  assert.equal(main.replies, 4);
  assert.equal(main.subagents, 2);
  assert.equal(main.subagents_unattributed, 0);
  assert.deepEqual(main.agents, ['Explore', 'cairn:coordinator', 'cairn:researcher']);
  assert.deepEqual(main.cairn_agents, ['cairn:coordinator', 'cairn:researcher']);
  assert.equal(main.cairn, true);
  assert.equal(plain.cairn, false);
  assert.equal(plain.subagents, 0);
  assert.deepEqual(claudeTotals(sessions), {
    sessions: 2, replies: 5, subagents: 2, subagents_unattributed: 0, cairn_sessions: 1,
    tokens: { input: 62, output: 77, cache_write: 100, cache_read: 2000, total: 239 },
  });
  const text = JSON.stringify(rows);
  for (const secret of ['PRIVATE ANSWER', 'PRIVATE QUESTION', 'PRIVATE TASK']) assert.equal(text.includes(secret), false);
  assert.equal(isCairnAgent('cairn:coordinator'), true);
  assert.equal(isCairnAgent('cairn-coordinator'), false);
  assert.equal(isCairnAgent('Explore'), false);
});

test('claude code sessions: old ledger rows without sub-agent ids are reported, not guessed', () => {
  const sessions = summarizeClaudeSessions([
    { tool: 'claude-code', session_id: 'old', ts: '2026-12-01T00:00:00Z', model: 'm', unit: 'token', cost_native: 5, sidechain: true },
    { tool: 'copilot', session_id: 'c', ts: '2026-12-01T00:00:00Z', model: 'm', unit: 'aiu', cost_native: 9 },
  ]);
  assert.equal(sessions.length, 1, 'only Claude Code rows');
  assert.equal(sessions[0].subagents, 0);
  assert.equal(sessions[0].subagents_unattributed, 1);
});

test('claude code sessions: usage report --json carries them, in tokens apart from other units', () => {
  const root = fixture();
  const dir = mkdtempSync(join(tmpdir(), 'cairn-claude-report-'));
  const ledgerPath = join(dir, 'ledger.jsonl');
  collectUsage({ copilotRoot: null, kiroRoot: null, claudeRoot: root, ledgerPath });
  writeFileSync(ledgerPath, `${line({ tool: 'copilot', session_id: 'c1', ts: '2026-12-10T08:00:00Z', model: 'gpt', unit: 'aiu', cost_native: 3 })}\n`, { flag: 'a' });
  const env = { ...process.env, CAIRN_USAGE_LEDGER: ledgerPath, CAIRN_USAGE_DIR: dir };
  const run = spawnSync(process.execPath, [cli, 'usage', 'report', '--by', 'tool', '--json'], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.claudeCode.unit, 'token');
  assert.equal(report.claudeCode.totals.tokens.total, 239);
  assert.equal(report.claudeCode.totals.cairn_sessions, 1);
  assert.deepEqual(report.groups.find((g) => g.key === 'claude-code').cost, { token: 239 });
  assert.deepEqual(report.groups.find((g) => g.key === 'copilot').cost, { aiu: 3 });
  const textRun = spawnSync(process.execPath, [cli, 'usage', 'report', '--by', 'tool'], { env, encoding: 'utf8' });
  assert.equal(textRun.status, 0, textRun.stderr);
  assert.match(textRun.stdout, /Claude Code \(tokens, exact\): 2 session\(s\), 239 tokens/);
  assert.match(textRun.stdout, /main-1 .*2 sub-agent\(s\), Cairn: cairn:coordinator, cairn:researcher/);
});

test('claude code sessions: the hub counts a sub-agent under its parent session', () => {
  const rows = collectClaudeCode({ root: fixture() });
  const ledger = { rows, exists: true, invalid: 0, path: 'ledger.jsonl' };
  const view = usageView({ ledger, days: 30, now: new Date('2026-12-12T00:00:00Z') });
  assert.deepEqual(view.data.sessions.map((s) => s.session).sort(), ['main-1', 'plain-2']);
  assert.equal(weekView({ ledger, now: new Date('2026-12-12T00:00:00Z') }).week.tools['claude-code'].sessions, 2);
});

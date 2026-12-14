import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseRange, runBaseline } from '../core/transcripts/baseline.mjs';
import { CLAUDE_TOOLS, canonicalClaudeTool, claudeUserText, mcpName, normalizeClaudeEvents, readClaudeSessions } from '../core/transcripts/claude-code.mjs';
import { RAW_ARGS, TOOL_PATHS, USER_TEXT } from '../core/transcripts/copilot.mjs';
import { CLAUDE_NOT_READ, runReplay } from '../core/transcripts/replay.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/transcripts', import.meta.url));
const claudeRoot = join(fixtures, 'claude-code');
const repoScenarios = fileURLToPath(new URL('../evals/scenarios', import.meta.url));
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const PRIVATE = /PRIVATE-/;

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-claude-replay-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const read = () => readClaudeSessions({ root: claudeRoot });

test('claude code reader: turns, canonical tool names, dispatches and skills; no text or argument value serialized', () => {
  const { sessions, report } = read();
  assert.equal(sessions.length, 1);
  const [session] = sessions;
  assert.deepEqual([session.id, session.harness, session.agent, session.started], ['sess-cc-main', 'claude-code', 'coordinator', '2026-12-01T09:01:00.000Z']);
  // The isMeta line (slash-command expansion) joins the turn in progress; it never starts one.
  assert.deepEqual(session.turns.map((turn) => [turn.origin, turn.userIndex, turn.agent]), [['user', 0, 'coordinator'], ['user', 1, 'coordinator']]);
  assert.match(session.turns[0][USER_TEXT], /^Please implement a new feature/);
  assert.doesNotMatch(session.turns[0][USER_TEXT], /REMINDER/, 'system-reminder blocks are removed before matching');
  assert.deepEqual(session.turns.map((turn) => turn.tools.map((tool) => `${tool.name}${tool.sub ? '*' : ''}`)), [
    // Sub-agent calls (*) follow the dispatch that started them.
    ['cairn-brain_search', 'task', 'view*', 'cairn-brain_get*', 'task', 'create*', 'task', 'skill', 'edit', 'TodoWrite'],
    ['grep', 'bash'],
  ]);
  assert.deepEqual(session.dispatches.map((item) => [item.agent, item.userIndex, item.sub, item.ok]), [
    ['planner', 0, false, true], ['developer', 0, false, true], ['qa', 0, false, true],
  ]);
  // The run's own totals from toolUseResult, when Claude Code wrote them.
  assert.deepEqual([session.dispatches[0].tokens, session.dispatches[0].toolCalls, session.dispatches[0].durationMs], [1234, 2, 5000]);
  assert.deepEqual(session.skills.map((item) => [item.skill, item.userIndex]), [['brain-recall', 0]]);
  const edit = session.turns[0].tools[8];
  assert.deepEqual([edit.ok, edit.args.extensions, edit[TOOL_PATHS]], [false, ['*.mjs'], ['C:\\work\\demo\\src\\PRIVATE-ARG-NAME.mjs']]);
  assert.deepEqual(session.turns[0].tools[0][RAW_ARGS], { query: 'PRIVATE-ARG-QUERY', limit: 5 });
  assert.deepEqual(report.unmappedTools, { TodoWrite: 1 });
  assert.deepEqual([report.read, report.malformedLines, report.unattributedTools, report.repeatedToolCalls, report.subagentRuns, report.orphanSubagents, report.toolsWithoutResult],
    [1, 1, 1, 1, 2, 1, 2]);
  assert.doesNotMatch(JSON.stringify({ sessions, report }), PRIVATE);
});

test('claude code names: MCP prefixes, Agent/Task dispatches, skills and injected blocks', () => {
  assert.equal(mcpName('mcp__plugin_cairn_cairn__brain_search'), 'cairn-brain_search');
  assert.equal(mcpName('mcp__jira-gateway__get_issue'), 'jira-gateway-get_issue');
  assert.equal(mcpName('Read'), null);
  assert.deepEqual(canonicalClaudeTool('Task', { subagent_type: 'Explore' }).agent, 'explore');
  assert.deepEqual(canonicalClaudeTool('Agent', {}).agent, 'general-purpose');
  assert.equal(canonicalClaudeTool('Skill', { skill: 'cairn:session-close' }).skill, 'session-close');
  assert.equal(canonicalClaudeTool('Skill', {}).mapped, false);
  assert.equal(CLAUDE_TOOLS.PowerShell, 'powershell');
  assert.equal(claudeUserText('<command-name>/review</command-name> <command-args>do not edit</command-args><local-command-stdout>x</local-command-stdout>'), '/review do not edit');
  // A nested run (a sub-agent that dispatched) attaches through its parent run; an unknown one is counted.
  const ts = '2026-12-01T00:00:00Z';
  const session = normalizeClaudeEvents('s', [
    { type: 'user', uuid: 'u', timestamp: ts, message: { content: 'go' } },
    { type: 'assistant', timestamp: ts, message: { id: 'm', content: [{ type: 'tool_use', id: 'p', name: 'Agent', input: { subagent_type: 'cairn:planner' } }] } },
  ], { subagents: [
    { agentId: 'b', meta: { toolUseId: 'q' }, events: [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', name: 'Read', input: {} }] } }] },
    { agentId: 'a', meta: { toolUseId: 'p' }, events: [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q', name: 'Agent', input: { subagent_type: 'Explore' } }] } }] },
  ] });
  assert.deepEqual(session.turns[0].tools.map((tool) => `${tool.name}${tool.sub ? '*' : ''}`), ['task', 'task*', 'view*']);
  assert.deepEqual(session.dispatches.map((item) => [item.agent, item.sub]), [['planner', false], ['explore', true]]);
  assert.equal(session.orphanSubagents, 0);
});

test('shipped scenarios run unchanged on Claude Code: plan -> develop -> qa and brain recall sections', () => {
  const result = runReplay({ sessionsDir: join(claudeRoot, 'absent'), claudeSessionsDir: claudeRoot, scenariosDir: repoScenarios });
  const byId = Object.fromEntries(result.scenarios.map((item) => [item.id, item]));
  assert.deepEqual([byId['09-feature-plan-slices-review'].status, byId['09-feature-plan-slices-review'].matched], ['pass', 1]);
  assert.deepEqual([byId['11-brain-recall-sections'].status, byId['11-brain-recall-sections'].matched], ['pass', 1], 'the sub-agent brain_get counts under its parent turn');
  assert.deepEqual([byId['01-analysis-no-implement'].status, byId['01-analysis-no-implement'].matched], ['pass', 1]);
  assert.equal(result.claudeSessions.read, 1);
  assert.deepEqual(result.harnesses.map((item) => [item.harness, item.status, item.read ?? true]),
    [['copilot', 'supported', true], ['kiro', 'supported', false], ['claude-code', 'supported', true], ['vscode', 'unsupported', true]]);
  assert.doesNotMatch(JSON.stringify(result), PRIVATE);
  // --sessions alone never reads the default Claude Code root; the skip is reported.
  const copilotOnly = runReplay({ sessionsDir: join(claudeRoot, 'absent'), scenariosDir: repoScenarios, roots: { copilot: 'x', kiro: 'y', claudeCode: claudeRoot, vscode: 'z' } });
  const claude = copilotOnly.harnesses.find((item) => item.harness === 'claude-code');
  assert.deepEqual([claude.read, claude.reason, claude.detected], [false, CLAUDE_NOT_READ, true]);
  assert.equal(copilotOnly.claudeSessions, null);
});

test('claude code --since skips sessions by file time; a sub-agent folder without its session file is counted', (t) => {
  const root = scratch(t);
  cpSync(claudeRoot, root, { recursive: true });
  const file = join(root, 'C--work-demo', 'sess-cc-main.jsonl');
  utimesSync(file, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
  mkdirSync(join(root, 'C--work-demo', 'sess-gone', 'subagents'), { recursive: true });
  writeFileSync(join(root, 'C--work-demo', 'sess-gone', 'subagents', 'agent-x.jsonl'), '{}\n');
  const { report } = readClaudeSessions({ root, since: new Date('2026-11-15T00:00:00Z') });
  assert.deepEqual([report.read, report.skippedBeforeSince, report.missingEvents], [0, 1, 1]);
});

test('cli replay --claude-sessions prints the Claude Code line; baseline matches claude-code ledger rows by session id', (t) => {
  const root = scratch(t);
  const text = spawnSync(process.execPath, [cli, 'eval', 'replay', '--sessions', join(root, 'none'), '--claude-sessions', claudeRoot, '--scenarios', repoScenarios, '--no-write'], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Claude Code: 1 session\(s\) read from .*2 sub-agent run\(s\) attached to their dispatch, 1 sub-agent run\(s\) without a known dispatch \(not replayed\), 1 unmapped tool name\(s\): TodoWrite 1\./);
  assert.match(text.stdout, /09-feature-plan-slices-review +1 +1 +1 +0 +100\.0% +pass/);
  assert.doesNotMatch(text.stdout + text.stderr, PRIVATE);

  const ledgerPath = join(root, 'ledger.jsonl');
  const row = (session) => JSON.stringify({ tool: 'claude-code', session_id: session, ts: '2026-12-01T09:05:00.000Z', model: 'm', input_tokens: 10, output_tokens: 2, cached: 0, cost_native: 12, unit: 'token' });
  writeFileSync(ledgerPath, `${row('sess-cc-main')}\n${row('cc-ghost')}\n`);
  const result = runBaseline({
    before: parseRange('2026-11-20..2026-11-26', '--before'), after: parseRange('2026-11-27..2026-12-03', '--after'),
    sessionsDir: join(root, 'none'), claudeSessionsDir: claudeRoot, scenariosDir: repoScenarios, ledgerPath,
    roots: { copilot: join(root, 'none'), kiro: join(root, 'none'), vscode: join(root, 'none') }, now: new Date('2026-12-07T00:00:00Z'),
  });
  assert.deepEqual(result.after.sessions.byTool, { 'claude-code': 2 });
  assert.equal(result.after.sessions.withTranscript, 1);
  assert.deepEqual(result.after.dispatches.byAgent, { planner: 1, developer: 1, qa: 1 });
  assert.deepEqual(result.after.gaps.ledgerWithoutTranscript, ['claude-code:cc-ghost']);
  assert.deepEqual(result.after.gaps.ledgerNoTranscriptReader, []);
  assert.deepEqual([result.skipped.claudeTranscripts.subagentRuns, result.skipped.claudeTranscripts.orphanSubagents], [2, 1]);
  assert.doesNotMatch(JSON.stringify(result), PRIVATE);
});

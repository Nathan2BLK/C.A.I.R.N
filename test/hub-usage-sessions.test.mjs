import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCopilotEvents } from '../core/transcripts/copilot.mjs';
import { MAX_DISPATCH_DETAIL, summarizeSessions } from '../core/hub/usage.mjs';

const event = (type, data, timestamp, agentId) => ({ type, data, timestamp, ...(agentId ? { agentId } : {}) });
const user = (content, ts) => event('user.message', { content }, ts);
const task = (agent, id, ts, extra = {}) => event('tool.execution_start', { toolName: 'task', toolCallId: id, arguments: { agent_type: agent }, ...extra }, ts);
const done = (id, success, ts) => event('tool.execution_complete', { toolCallId: id, success }, ts);
// The shapes confirmed on a live install's ~/.copilot/session-state/*/events.jsonl: subagent.started
// and subagent.completed carry the dispatching "task" call's toolCallId plus the subagent's own
// agentId; session.usage_record events for that subagent's own model calls carry that same agentId
// at the top level (never inside `data`), alongside the call's own exact nano_aiu.
const started = (toolCallId, agentId, model, ts) => event('subagent.started', { toolCallId, model }, ts, agentId);
const completed = (agentId, extra, ts) => event('subagent.completed', extra, ts, agentId);
const usageRecord = (agentId, nano, ts, aiCreditsStatus = 'complete') => event('session.usage_record', { usage: { copilotUsage: { totalNanoAiu: nano }, aiCreditsStatus } }, ts, agentId);

test('summarizeSessions carries exact per-call model, tokens, duration and nano_aiu when Copilot recorded them (joined by agentId)', () => {
  const session = normalizeCopilotEvents('s1', [
    event('subagent.selected', { agentName: 'agent-dev-team:coordinator' }, '2026-12-01T10:00:00Z'),
    user('read the Confluence space', '2026-12-01T10:00:01Z'),
    task('confluence-expert', 'c1', '2026-12-01T10:00:02Z'),
    started('c1', 'agent-abc', 'claude-sonnet-5.5', '2026-12-01T10:00:02.100Z'),
    usageRecord('agent-abc', 1699480000, '2026-12-01T10:00:05Z'),
    usageRecord('agent-abc', 202700000, '2026-12-01T10:00:08Z'),
    completed('agent-abc', { toolCallId: 'c1', model: 'claude-sonnet-5.5', totalTokens: 24031, totalToolCalls: 2, durationMs: 10961 }, '2026-12-01T10:00:13Z'),
    done('c1', true, '2026-12-01T10:00:13Z'),
  ]);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  const call = summary.sessions['copilot:s1'].calls[0];
  assert.equal(call.model, 'claude-sonnet-5.5');
  assert.equal(call.tokens, 24031, 'exact, from subagent.completed');
  assert.equal(call.toolCalls, 2);
  assert.equal(call.durationMs, 10961, "Copilot's own duration, not the transcript event-timestamp delta");
  assert.equal(call.durationExact, true);
  assert.equal(call.aiuNano, 1699480000 + 202700000, "summed from the usage_record rows sharing this call's agentId");
  assert.equal(call.ok, true);
});

test('summarizeSessions leaves model, tokens, duration and aiu null (never guessed) when Copilot never wrote subagent lifecycle events for a call', () => {
  const session = normalizeCopilotEvents('s2', [
    user('quick question', '2026-12-01T10:00:00Z'),
    task('developer', 'c1', '2026-12-01T10:00:01Z'),
    done('c1', true, '2026-12-01T10:00:30Z'),
  ]);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  const call = summary.sessions['copilot:s2'].calls[0];
  assert.equal(call.model, null);
  assert.equal(call.tokens, null);
  assert.equal(call.aiuNano, null);
  // ok still comes from the plain tool.execution_complete event; duration falls back to the
  // transcript's own timestamps (not exact in Copilot's own accounting sense, but not invented either).
  assert.equal(call.ok, true);
  assert.equal(call.durationMs, 29000);
  assert.equal(call.durationExact, false);
});

test('summarizeSessions does not attribute a usage_record to the wrong call: only rows whose own agentId matches', () => {
  const session = normalizeCopilotEvents('s3', [
    user('first', '2026-12-01T09:59:00Z'),
    task('developer', 'c1', '2026-12-01T10:00:00Z'),
    started('c1', 'agent-a', 'model-a', '2026-12-01T10:00:00.100Z'),
    usageRecord('agent-a', 1000, '2026-12-01T10:00:01Z'),
    completed('agent-a', { toolCallId: 'c1', totalTokens: 10 }, '2026-12-01T10:00:02Z'),
    task('qa', 'c2', '2026-12-01T10:01:00Z'),
    started('c2', 'agent-b', 'model-b', '2026-12-01T10:01:00.100Z'),
    usageRecord('agent-b', 5000, '2026-12-01T10:01:01Z'),
    completed('agent-b', { toolCallId: 'c2', totalTokens: 50 }, '2026-12-01T10:01:02Z'),
  ]);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  const [first, second] = summary.sessions['copilot:s3'].calls;
  assert.equal(first.aiuNano, 1000); assert.equal(first.tokens, 10);
  assert.equal(second.aiuNano, 5000); assert.equal(second.tokens, 50);
});

test('a dispatch whose own tool call failed stays failed, even though it also got a subagent.completed event', () => {
  // Confirmed on this machine's real sessions: of 8 real failed "task" calls, 0 had a matching
  // subagent.completed. This covers the case anyway, so a future or different surface that does
  // emit both for a failed call can never be read backwards as success.
  const session = normalizeCopilotEvents('s5', [
    user('try the risky migration', '2026-12-01T10:00:00Z'),
    task('developer', 'c1', '2026-12-01T10:00:01Z'),
    started('c1', 'agent-x', 'model-x', '2026-12-01T10:00:01.100Z'),
    completed('agent-x', { toolCallId: 'c1', totalTokens: 10 }, '2026-12-01T10:00:05Z'),
    done('c1', false, '2026-12-01T10:00:05Z'),
  ]);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  assert.equal(summary.sessions['copilot:s5'].calls[0].ok, false, "the call's own outcome wins over subagent.completed's mere presence");
});

test('a subagent.completed with no matching tool.execution_complete at all is read as ok (the only completion signal Copilot wrote)', () => {
  const session = normalizeCopilotEvents('s6', [
    user('quick note', '2026-12-01T10:00:00Z'),
    task('developer', 'c1', '2026-12-01T10:00:01Z'),
    started('c1', 'agent-y', 'model-y', '2026-12-01T10:00:01.100Z'),
    completed('agent-y', { toolCallId: 'c1', totalTokens: 10 }, '2026-12-01T10:00:05Z'),
  ]);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  assert.equal(summary.sessions['copilot:s6'].calls[0].ok, true);
});

test('two dispatches that happen to share an agentId split the usage_record rows by their own start..completion window instead of double counting', () => {
  const session = normalizeCopilotEvents('s7', [
    user('first', '2026-12-01T10:00:00Z'),
    task('developer', 'c1', '2026-12-01T10:00:00.500Z'),
    started('c1', 'agent-shared', 'model-a', '2026-12-01T10:00:01Z'),
    usageRecord('agent-shared', 1000, '2026-12-01T10:00:02Z'),
    completed('agent-shared', { toolCallId: 'c1', totalTokens: 10 }, '2026-12-01T10:00:03Z'),
    task('developer', 'c2', '2026-12-01T10:01:00.500Z'),
    started('c2', 'agent-shared', 'model-a', '2026-12-01T10:01:01Z'),
    usageRecord('agent-shared', 5000, '2026-12-01T10:01:02Z'),
    completed('agent-shared', { toolCallId: 'c2', totalTokens: 50 }, '2026-12-01T10:01:03Z'),
  ]);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  const [first, second] = summary.sessions['copilot:s7'].calls;
  assert.equal(first.aiuNano, 1000, 'only the row inside this call\'s own window');
  assert.equal(second.aiuNano, 5000, 'only the row inside the other call\'s own window, never the first call\'s row too');
});

test('a shared agentId with no subagent.started (no window to go by) reports no credits rather than guessing which call they belong to', () => {
  const session = normalizeCopilotEvents('s8', [
    user('first', '2026-12-01T10:00:00Z'),
    task('developer', 'c1', '2026-12-01T10:00:00.500Z'),
    completed('agent-shared', { toolCallId: 'c1', totalTokens: 10 }, '2026-12-01T10:00:03Z'),
    usageRecord('agent-shared', 1000, '2026-12-01T10:00:02Z'),
    task('developer', 'c2', '2026-12-01T10:01:00.500Z'),
    completed('agent-shared', { toolCallId: 'c2', totalTokens: 50 }, '2026-12-01T10:01:03Z'),
    usageRecord('agent-shared', 5000, '2026-12-01T10:01:02Z'),
  ]);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  const [first, second] = summary.sessions['copilot:s8'].calls;
  assert.equal(first.aiuNano, null); assert.equal(second.aiuNano, null);
});

test('summarizeSessions caps the detail list but keeps the real total count, and never leaks message text or arguments', () => {
  const events = [event('subagent.selected', { agentName: 'coordinator' }, '2026-12-01T00:00:00Z'), user('PRIVATE-SENTINEL', '2026-12-01T00:00:00Z')];
  const total = MAX_DISPATCH_DETAIL + 5;
  for (let index = 0; index < total; index += 1) {
    const ts = new Date(Date.parse('2026-12-01T00:01:00Z') + index * 1000).toISOString();
    events.push(task('developer', `c${index}`, ts, { arguments: { agent_type: 'developer', prompt: 'PRIVATE-ARG' } }));
  }
  const session = normalizeCopilotEvents('s4', events);
  const summary = summarizeSessions([session], new Date('2026-12-01T12:00:00Z'), 90);
  const entry = summary.sessions['copilot:s4'];
  assert.equal(entry.dispatches, total);
  assert.equal(entry.calls.length, MAX_DISPATCH_DETAIL);
  assert.equal(entry.callsOmitted, 5);
  assert.deepEqual(entry.calls.map((c) => c.order), Array.from({ length: MAX_DISPATCH_DETAIL }, (_, i) => i + 1));
  assert.ok(!JSON.stringify(summary).includes('PRIVATE'));
});

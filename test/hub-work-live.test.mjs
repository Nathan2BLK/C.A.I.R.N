// Live mode of the work trace (hub/ui/lib/model-work.mjs): the Workspace screen passes a live detail
// (`live`, `now`, `usage`, `leadCurrent`, `calls[].current`) and a step log; open runs grow to now.
import assert from 'node:assert/strict';
import test from 'node:test';
import { traceLayout, doingText, liveUsageModel, workLogModel, MAX_LOG } from '../hub/ui/lib/model-work.mjs';

const detail = {
  lead: 'coordinator', live: true, now: '2026-12-01T10:20:00Z', leadCurrent: { kind: 'other', title: 'Waiting for Developer' },
  turnsAt: [{ ts: '2026-12-01T10:00:00Z', origin: 'user' }],
  calls: [
    { order: 1, agent: 'planner', parent: null, turn: 0, ts: '2026-12-01T10:01:00Z', doneTs: '2026-12-01T10:04:00Z', ok: true },
    { order: 2, agent: 'developer', parent: null, turn: 0, ts: '2026-12-01T10:05:00Z', doneTs: null, ok: null, current: { kind: 'run', title: 'npm test' } },
  ],
};

test('a live trace grows open runs up to now and draws a now mark', () => {
  const L = traceLayout(detail, { width: 960 });
  assert.equal(L.live, true);
  assert.ok(L.now && L.now.x > 900, 'now sits at the right end');
  const [plan, dev] = L.runs;
  assert.equal(plan.running, false);
  assert.equal(dev.running, true);
  assert.deepEqual(dev.current, { kind: 'run', title: 'npm test' });
  assert.ok(Math.abs(dev.x1 - L.now.x) < 1, 'the open run reaches now');
  assert.equal(L.now.leadCurrent.title, 'Waiting for Developer');
  const still = traceLayout({ ...detail, live: false }, { width: 960 });
  assert.equal(still.live, false);
  assert.equal(still.now, null);
  assert.equal(still.runs[1].running, false);
  assert.equal(traceLayout({ ...detail, now: 'not a date' }).live, false, 'no valid now, no live mode');
});

test('doing text, live usage and the step log read plainly', () => {
  assert.equal(doingText({ kind: 'edit', title: 'report.ts' }), 'Editing report.ts');
  assert.equal(doingText({ kind: 'web', title: 'Node 24 release notes' }), 'Node 24 release notes');
  assert.equal(doingText({ kind: 'read' }), 'Reading');
  assert.equal(doingText(null), null);
  assert.equal(doingText({ kind: 'read', title: 'x'.repeat(80) }).length, 48);
  const u = liveUsageModel({ tokens: 184200, costUsd: 1.37, contextUsed: 142000, contextSize: 200000 });
  assert.equal(u.contextWord, '71 % of the context window');
  assert.equal(u.contextTone, 'warn');
  assert.equal(liveUsageModel({ tokens: 10, contextUsed: 5, contextSize: 0 }).context, null);
  assert.equal(liveUsageModel({ contextUsed: 195, contextSize: 200 }).contextTone, 'error');
  assert.equal(liveUsageModel(null), null);
  const many = Array.from({ length: MAX_LOG + 5 }, (_, i) => ({ ts: '2026-12-01T10:00:00Z', agent: i ? 'developer' : 'you', kind: i ? 'run' : 'you', text: `step ${i}` }));
  const m = workLogModel(many);
  assert.equal(m.entries.length, MAX_LOG);
  assert.equal(m.omitted, 5);
  assert.equal(m.entries[0].id, '5', 'ids stay stable as the log grows');
  assert.equal(m.entries[0].kindLabel, 'Run');
  assert.equal(workLogModel([{ agent: 'you', kind: 'you', text: 'hi' }]).entries[0].agentLabel, 'You');
  assert.equal(workLogModel([{ agent: 'x', kind: 'zzz', text: '' }]).entries[0].kindLabel, 'Step');
});

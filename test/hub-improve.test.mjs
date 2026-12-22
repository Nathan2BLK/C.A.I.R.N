import test from 'node:test';
import assert from 'node:assert/strict';
import { DRAFT_LIMIT, draftPrompt, improveModel, sinceAccepted } from '../hub/ui/lib/model-improve.mjs';
import { coachAsk } from '../hub/ui/lib/model-author.mjs';

const check = (id, scenario, pass, fail) => ({ id, check: 'replay', rule: 'scenario-failing', severity: 'warn', subject: scenario,
  evidence: { scenario, pass, fail, passRate: pass / (pass + fail), sessions: ['a', 'b'], sessionsOmitted: 1 } });
const audit = { generated: '2026-12-20T10:00:00Z', days: 30, findings: [
  check('replay-a', '01-analysis-no-implement', 9, 1),
  check('replay-b', '13-tool-failure-recalls-brain', 1, 1),
  { id: 'unused-1', check: 'unused', rule: 'agent-unused', severity: 'info', subject: 'agent:dev/qa' },
  { id: 'budgets-1', check: 'budgets', rule: 'over-budget', severity: 'warn', subject: 'x' },
] };
const proposal = (findingId, status, created = '2026-12-19T10:00:00Z') => ({ id: `p-${status}`, status, created, evidence: { findingId } });

test('failing checks are listed weakest first, and the rest says where it is fixed', () => {
  const m = improveModel(audit, []);
  assert.deepEqual(m.checks.map((c) => c.findingId), ['replay-b', 'replay-a']);
  assert.equal(m.checks[0].title, 'When a tool fails, check the brain first');
  assert.equal(m.checks[0].sessions, 3);
  assert.equal(m.draftable.length, 2);
  assert.deepEqual(m.elsewhere.map((x) => x.id), ['budgets', 'unused']);
  assert.equal(improveModel(null), null);
});

test('a check with a draft is not offered as new again; a waiting draft wins over a decided one', () => {
  const m = improveModel(audit, [proposal('replay-b', 'rejected', '2026-12-19T11:00:00Z'), proposal('replay-b', 'proposed'), proposal('replay-a', 'accepted')]);
  assert.deepEqual(m.checks.map((c) => c.state), ['waiting', 'accepted']);
  assert.equal(m.checks[0].proposalId, 'p-proposed');
  assert.equal(m.draftable.length, 0);
});

test('checks that never ran are said so', () => {
  assert.equal(improveModel({ findings: [{ check: 'replay', rule: 'replay-not-run' }] }).checksNotRun, true);
});

test('the request names the finding ids, stays small, and the chat shows the person\'s words', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ findingId: `replay-${i}`, title: 't', proves: 'p', pass: 1, total: 2 }));
  const text = draftPrompt(many, 'Keep it to one line.');
  assert.equal(text.match(/^- replay-/gm).length, DRAFT_LIMIT);
  assert.match(text, /cairn propose new --from-audit/);
  assert.match(text, /Do not accept anything/);
  assert.ok(coachAsk(text).startsWith('Keep it to one line.'));
});

test('an accepted fix shows the newer figure only when an audit ran after the decision', () => {
  const p = { status: 'accepted', decided: '2026-12-19T12:00:00Z', evidence: { findingId: 'replay-a', check: 'replay', evidence: { passRate: 0.5 } } };
  assert.deepEqual(sinceAccepted(p, audit), { then: 0.5, now: 0.9 });
  assert.equal(sinceAccepted({ ...p, decided: '2026-12-21T00:00:00Z' }, audit), null);
  assert.deepEqual(sinceAccepted({ ...p, evidence: { ...p.evidence, findingId: 'replay-gone' } }, audit), { then: 0.5, now: null });
  assert.equal(sinceAccepted({ ...p, status: 'proposed' }, audit), null);
});

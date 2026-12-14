// Usage fuel gauges, URL session filters and per-tool quota cards (night redesign of the observe screens).
import test from 'node:test';
import assert from 'node:assert/strict';
import { toolGauges, gaugeQuota, sessionFilters, filterSessions, toolSeries } from '../hub/ui/lib/model-usage.mjs';
import { quotaCards } from '../hub/ui/components/usage-quota-model.mjs';

const m = {
  truncated: false,
  series: [{ day: '2026-12-13', weekend: true, cost: { token: 10, nano_aiu: 2e9 } }, { day: '2026-12-14', weekend: false, cost: { token: 30 } }],
  sessions: [
    { harness: 'claude-code', agent: 'qa', cost: { token: 40 }, zero: false },
    { harness: 'vscode', agent: null, cost: { nano_aiu: 2e9 }, zero: false },
    { harness: 'claude-code', agent: 'developer', cost: {}, zero: true },
  ],
};
const tiles = [
  { key: 'copilot', label: 'VS Code (Copilot)', values: [{ unit: 'nano_aiu', value: 2e9 }], sessions: 1 },
  { key: 'claude-code', label: 'Claude Code', values: [{ unit: 'token', value: 40 }], sessions: 2 },
  { key: 'kiro', label: 'Kiro', values: [], sessions: 0, note: 'No session in this range' },
];

test('toolGauges: one gauge per tool in its own unit, ordered by sessions, never summed', () => {
  const g = toolGauges(m, { tiles });
  assert.deepEqual(g.map((x) => x.source), ['claude-code', 'copilot', 'kiro']);
  assert.equal(g[0].unit, 'token'); assert.equal(g[0].total, 40); assert.equal(g[0].perSession, 20);
  assert.equal(g[1].unit, 'nano_aiu'); assert.equal(g[1].sessions, 1, 'VS Code sessions land in the Copilot record');
  assert.deepEqual(g[0].daily.map((d) => d.value), [10, 30]);
  assert.equal(g[2].unit, 'credit'); assert.equal(g[2].perSession, null);
  assert.equal(g[0].series, toolSeries('claude-code'));
});

test('gaugeQuota: percentage only with a known limit', () => {
  assert.equal(gaugeQuota(null), null);
  assert.equal(gaugeQuota({ available: false }), null);
  const open = gaugeQuota({ available: true, used: 5, limit: null });
  assert.equal(open.limited, false);
  const q = gaugeQuota({ available: true, used: 50, limit: 100, projection: 150, level: 'red', reset: '2026-12-20T00:00:00Z' }, new Date('2026-12-14T00:00:00Z'));
  assert.equal(q.pct, 0.5); assert.equal(q.projectionPct, 1.5); assert.equal(q.daysLeft, 6);
  assert.equal(q.bar.projection, 100); assert.ok(q.bar.limit < 100);
});

test('sessionFilters/filterSessions: address values, unknown ones dropped', () => {
  const f = sessionFilters({ tool: 'copilot', agent: 'nope', zero: 'hide' }, m.sessions);
  assert.deepEqual(f, { tool: 'copilot', agent: 'all', zero: 'hide' });
  assert.equal(filterSessions(m.sessions, f).length, 1);
  assert.equal(filterSessions(m.sessions, { tool: 'claude-code', zero: 'hide' }).length, 1);
  assert.equal(filterSessions(m.sessions, sessionFilters({ agent: '(unknown)' }, m.sessions)).length, 1);
});

test('quotaCards: only the tools found get a card; Claude Code says why there is no quota', () => {
  const quota = { copilot: { available: false }, kiro: { available: false } };
  const cards = quotaCards(quota, new Date(), { sources: ['claude-code', 'copilot'], names: { 'claude-code': 'Claude Code', copilot: 'VS Code (Copilot)' } });
  assert.deepEqual(cards.map((c) => c.tool), ['claude-code', 'copilot']);
  assert.match(cards[0].reason, /plan limit/);
  assert.equal(cards[1].title, 'VS Code (Copilot)');
});

test('team: tools come from detection, by name; graph puts every agent on its tier ledge', async () => {
  const { teamTools } = await import('../hub/ui/lib/model-team.mjs');
  const { graphLayout } = await import('../hub/ui/components/team-graph.mjs').catch(() => ({}));
  assert.deepEqual(teamTools({ known: false }), []);
  const t = teamTools({ known: true, present: ['vscode', 'claude-code'], configured: ['vscode', 'claude-code'], names: { vscode: 'VS Code', 'claude-code': 'Claude Code' } });
  assert.deepEqual(t.map((x) => x.id), ['claude-code', 'vscode']);
  assert.equal(t[0].agentId, 'cairn:coordinator');
  if (graphLayout) {
    const nodes = graphLayout([{ name: 'a', label: 'A', tier: 'deep', usage: { dispatches: 4 } }, { name: 'b', label: 'B', tier: 'light', usage: { dispatches: 0 } }]);
    assert.equal(nodes.length, 2);
    assert.ok(nodes[0].r > nodes[1].r);
    assert.ok(nodes.find((n) => n.a.name === 'b').y > nodes.find((n) => n.a.name === 'a').y);
  }
});

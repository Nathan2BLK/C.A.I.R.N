// Home view models (hub/ui/lib/model-home.mjs): the fortnight trail, the per-tool credit meters (no tool
// first, never summed), the waylog fallback to maintenance jobs, the day line and the last-visit digest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trailDays, trailGround, trailSummary, toolMeters, waylog, dayLine, sinceLastVisit, brainStrata } from '../hub/ui/lib/model-home.mjs';
import { onboarding } from '../hub/ui/lib/model.mjs';

const now = new Date(2026, 11, 14, 18, 0);
const at = (daysAgo, h = 10) => new Date(2026, 11, 14 - daysAgo, h).toISOString();

test('trailDays: 14 local days, today last, sessions counted per day and per usage record', () => {
  const days = trailDays([{ harness: 'claude-code', start: at(0) }, { harness: 'vscode', start: at(0, 9) }, { harness: 'copilot', start: at(3) }, { harness: 'kiro', start: at(20) }, { start: 'nope' }], now);
  assert.equal(days.length, 14);
  assert.ok(days[13].isToday);
  assert.equal(days[13].sessions, 2);
  assert.deepEqual(days[13].bySource, { 'claude-code': 1, copilot: 1 }, 'VS Code sessions land in the Copilot record');
  assert.equal(days[10].sessions, 1);
  assert.equal(days.reduce((s, d) => s + d.sessions, 0), 3, 'older than 14 days and invalid dates are left out');
  const sum = trailSummary(days);
  assert.equal(sum.total, 3); assert.equal(sum.activeDays, 2); assert.equal(sum.busiestCount, 2); assert.equal(sum.today, 2);
  assert.equal(trailSummary(trailDays([], now)).quiet, true, 'an empty fortnight is quiet: the trail invites the first stone');
});

test('trailGround: ends at today\'s note count; rises with the notes changed each day; history wins when given', () => {
  const days = trailDays([], now);
  const g = trailGround(days, { notes: 100, recent: [{ updated: days[13].day }, { updated: days[13].day }, { updated: days[5].day }] });
  assert.equal(g.end, 100); assert.equal(g.start, 97); assert.equal(g.known, false); assert.equal(g.touched, 3);
  assert.equal(g.levels[13], 100); assert.equal(g.levels[5], 98);
  assert.equal(g.changed[13], 2, 'notes changed per day, for the day card'); assert.equal(g.changed[5], 1); assert.equal(g.changed[0], 0);
  const h = trailGround(days, { notes: 456, history: [{ day: days[0].day, notes: 412 }, { day: days[7].day, notes: 430 }] });
  assert.equal(h.known, true); assert.equal(h.start, 412); assert.equal(h.end, 456); assert.equal(h.levels[8], 430);
});

test('toolMeters: one meter per tool in its own unit; order by sessions, else by name; colours follow the name', () => {
  const credits = [
    { source: 'copilot', name: 'VS Code', unit: 'nano_aiu', total: 0, exact: true, sessions: 0, measured: true },
    { source: 'claude-code', name: 'Claude Code', unit: 'token', total: 3e6, exact: true, sessions: 0, measured: true },
  ];
  const tie = toolMeters(credits, null, now);
  assert.deepEqual(tie.map((t) => t.source), ['claude-code', 'copilot'], 'no usage: alphabetical, no tool first');
  const busy = toolMeters([{ ...credits[0], sessions: 5 }, credits[1]], null, now);
  assert.deepEqual(busy.map((t) => t.source), ['copilot', 'claude-code'], 'usage decides');
  assert.equal(busy.find((t) => t.source === 'copilot').series, tie.find((t) => t.source === 'copilot').series, 'a tool keeps its colour');
  const usage = { quota: { copilot: { available: true, used: 100, limit: 300, projectionPct: 0.9, unit: 'credit', reset: '2027-01-01T00:00:00Z', level: 'orange' } },
    byDay: [{ key: '2026-12-14', cost: { token: 2e6 } }, { key: '2026-12-05', cost: { token: 4e6 } }] };
  const [claude, copilot] = toolMeters(credits, usage, now);
  assert.equal(copilot.kind, 'quota'); assert.equal(copilot.figure, '33%'); assert.equal(copilot.tone, 'warn'); assert.match(copilot.foot, /reach 90%/);
  assert.equal(claude.kind, 'week'); assert.equal(claude.figureUnit, 'tokens in 7 days'); assert.match(claude.foot, /Last week 4M tokens; quieter now/);
  assert.ok(claude.mark > claude.pct, 'last week is the mark on the meter');
  const none = toolMeters([], { units: { token: { total: 1e6, exact: true } }, sessions: [] }, now);
  assert.deepEqual(none.map((t) => t.name), ['Claude Code'], 'without tool facts, the units say which tools worked');
});

test('waylog: recorded routines first; else the maintenance jobs that are on, behind then ahead, first ahead is next', () => {
  const r = waylog({ automations: [{ id: 'a', time: '07:30', name: 'Morning', runner: 'laptop', status: 'done' }, { id: 'b', time: '18:00', name: 'Index', runner: 'laptop', status: 'scheduled' }], now });
  assert.equal(r.source, 'routines'); assert.equal(r.rows[1].state, 'next'); assert.equal(r.rows[1].kind, 'needs'); assert.equal(r.done, 1);
  const m = waylog({ automations: [], now, maintenance: { jobs: [
    { id: 'pull', title: 'Pull brains', enabled: true, everyHours: 6, lastRun: at(0, 15), lastStatus: 'done', summary: '1 updated', nextRun: at(0, 21) },
    { id: 'collect', title: 'Collect usage', enabled: false, everyHours: 6 },
    { id: 'check', title: 'Check the setup', enabled: true, everyHours: 24, lastRun: at(0, 9), lastStatus: 'failed', error: 'doctor crashed', nextRun: at(-1, 9) },
  ] } });
  assert.equal(m.source, 'maintenance'); assert.equal(m.off, 1);
  assert.deepEqual(m.rows.map((x) => x.state), ['failed', 'done', 'next', 'scheduled']);
  assert.match(m.rows[3].time, /^[A-Z][a-z]{2} \d\d:\d\d$/, 'another day shows its weekday');
  assert.equal(waylog({ automations: [], maintenance: { jobs: [] }, now }).source, 'none');
});

test('dayLine and sinceLastVisit speak plainly and stay quiet when nothing happened', () => {
  const days = trailDays([{ harness: 'claude-code', start: at(0) }, { harness: 'kiro', start: at(0) }], now);
  assert.equal(dayLine({ days, toolNames: { 'claude-code': 'Claude Code', kiro: 'Kiro' }, brainTouchedToday: 1, now }), '2 sessions so far today, in Claude Code and Kiro. 1 note changed in your brain.');
  assert.match(dayLine({ days: trailDays([{ start: at(1) }], now), now }), /No session yet today\. The last one was yesterday\./);
  assert.equal(sinceLastVisit({ last: null, now }), null);
  assert.equal(sinceLastVisit({ last: new Date(now - 600000).toISOString(), now, sessions: [{ start: at(0) }] }), null, 'under an hour: no digest');
  const d = sinceLastVisit({ last: at(2), now, sessions: [{ start: at(1) }, { start: at(3) }], notes: [{ updated: '2026-12-14' }], proposals: [{ status: 'proposed', created: at(0) }, { status: 'accepted', created: at(0) }] });
  assert.deepEqual(d.items.map((i) => `${i.n} ${i.label}`), ['1 session', '1 note changed', '1 new improvement']);
});

test('brainStrata: top four types as layers, the rest in one; onboarding check needs a found tool', () => {
  const s = brainStrata({ a: 10, b: 8, c: 5, d: 4, e: 2, f: 1 });
  assert.deepEqual(s.map((x) => x.key), ['a', 'b', 'c', 'd', 'other']);
  assert.equal(s[4].value, 3);
  assert.equal(onboarding({ laptopOk: true, toolsKnown: true, tools: [] }).steps[0].status, 'todo', 'no AI tool found: the check is not done');
  assert.equal(onboarding({ laptopOk: true, toolsKnown: true, tools: [{ name: 'Claude Code' }] }).steps[0].status, 'done');
  assert.equal(onboarding({ laptopOk: true }).steps[0].status, 'done', 'tools not known yet (Home without /api/install): doctor decides');
});

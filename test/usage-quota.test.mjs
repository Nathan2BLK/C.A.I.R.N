import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cycleEndingAt, monthlyCycle, projectQuota, quotaView, readKiroState } from '../core/usage/quota.mjs';
import { validateUsage } from '../core/hub/settings.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const NOW = new Date('2026-12-08T12:00:00Z');
const usage = (patch = {}) => validateUsage(patch);
const row = (tool, ts, cost, unit = tool === 'copilot' ? 'nano_aiu' : 'credit') => ({ tool, session_id: 's', ts, model: 'm', cost_native: cost, unit });

function kiroDb(value) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-kiro-state-'));
  mkdirSync(root, { recursive: true });
  const path = join(root, 'state.vscdb');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
  if (value) db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('kiro.kiroAgent', JSON.stringify(value));
  db.close();
  return { path, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const KIRO_STATE = {
  'kiro.resourceNotifications.usageState': {
    timestamp: Date.parse('2026-12-08T12:01:27Z') - 3600000,
    usageBreakdowns: [{ type: 'CREDIT', currentUsage: 0.91, usageLimit: 50, percentageUsed: 1.82, resetDate: '2027-01-01T00:00:00.000Z',
      overageRate: 0.04, overageCap: 10000, currentOverages: 0, currency: { code: 'USD', symbol: '$' }, displayName: 'Credit' }],
  },
  lastSelectedModelId: 'PRIVATE-MODEL-CHOICE',
};

test('monthly cycles reset at 00:00 UTC on the reset day, clamped to short months', () => {
  assert.deepEqual(monthlyCycle(NOW, 1), { start: new Date('2026-12-01T00:00:00Z'), end: new Date('2027-01-01T00:00:00Z') });
  assert.deepEqual(monthlyCycle(NOW, 15), { start: new Date('2026-11-15T00:00:00Z'), end: new Date('2026-12-15T00:00:00Z') });
  assert.deepEqual(monthlyCycle(new Date('2027-02-28T10:00:00Z'), 31), { start: new Date('2027-02-28T00:00:00Z'), end: new Date('2027-03-31T00:00:00Z') });
  assert.deepEqual(cycleEndingAt('2027-01-01T00:00:00Z'), { start: new Date('2026-12-01T00:00:00Z'), end: new Date('2027-01-01T00:00:00Z') });
});

test('projection to the reset from the current pace sets the level: ok, orange above 80%, red above 100%', () => {
  const cycle = { start: new Date('2026-12-01T00:00:00Z'), end: new Date('2027-01-01T00:00:00Z'), now: new Date('2026-12-11T00:00:00Z') };
  const at = (used, limit) => projectQuota({ used, limit, ...cycle });
  assert.equal(at(1000, 50000).pacePerDay, 100);
  assert.equal(at(1000, 50000).projection, 3100);
  assert.equal(at(1000, 50000).level, 'ok');
  assert.equal(at(14000, 50000).level, 'orange'); // 43,400 = 86.8%
  assert.equal(at(17000, 50000).level, 'red'); // 52,700
  assert.equal(at(51000, 50000).level, 'red');
  const unknown = at(1000, null);
  assert.equal(unknown.level, 'unknown');
  assert.equal(unknown.pct, null);
  assert.equal(unknown.projectionPct, null);
  // The first hours of a cycle count as one day, so the pace does not explode.
  assert.equal(projectQuota({ used: 10, limit: 100, start: cycle.start, end: cycle.end, now: new Date('2026-12-01T01:00:00Z') }).pacePerDay, 10);
});

test('Kiro state.vscdb gives limit, used, reset and overage rate; content keys are not returned', (t) => {
  const db = kiroDb(KIRO_STATE);
  t.after(db.cleanup);
  const state = readKiroState(db.path);
  assert.equal(state.used, 0.91);
  assert.equal(state.limit, 50);
  assert.equal(state.reset, '2027-01-01T00:00:00.000Z');
  assert.equal(state.overageRate, 0.04);
  assert.equal(state.currency, 'USD');
  assert.equal(JSON.stringify(state).includes('PRIVATE'), false);
  assert.equal(readKiroState(join(tmpdir(), 'no-such-state.vscdb')), null);
  const empty = kiroDb(null);
  t.after(empty.cleanup);
  assert.equal(readKiroState(empty.path), null);
});

test('Copilot without a known quota: used and pace only, no percentage, an invitation to enter it', () => {
  const rows = [row('copilot', '2026-11-30T10:00:00Z', 9e12), row('copilot', '2026-12-02T10:00:00Z', 7.5e12), row('copilot', '2026-12-08T10:00:00Z', 2.5e12)];
  const { copilot } = quotaView({ rows, now: NOW, usage: usage() });
  assert.equal(copilot.used, 10000, 'only the current cycle, in credits');
  assert.equal(copilot.limit, null);
  assert.equal(copilot.pct, null);
  assert.equal(copilot.level, 'unknown');
  assert.equal(copilot.needsQuota, true);
  assert.equal(copilot.source.reset, 'default');
  assert.equal(copilot.money, null, 'no money without a rate');
  assert.ok(copilot.notes.some((note) => /calendar month is assumed/.test(note)));
  assert.equal(copilot.github.enabled, false);
});

test('Copilot with an entered quota, reset day and rate: percentage, projection and money in that currency', () => {
  const rows = [row('copilot', '2026-12-02T10:00:00Z', 21241e9)];
  const { copilot } = quotaView({ rows, now: NOW, usage: usage({ copilot: { entitlement: 50000, resetDate: '2027-01-01', rate: { amount: 0.01, currency: 'eur' } } }) });
  assert.equal(copilot.limit, 50000);
  assert.equal(copilot.source.limit, 'user-entered');
  assert.equal(copilot.source.reset, 'user-entered');
  assert.equal(copilot.reset, '2027-01-01T00:00:00.000Z');
  assert.equal(copilot.pct, 0.4248);
  assert.equal(copilot.level, 'red', '21,241 credits in 7.5 days projects well over 50,000');
  assert.deepEqual(copilot.money, { currency: 'EUR', perCredit: 0.01, used: 212.41, projection: copilot.money.projection });
});

test('Copilot from GitHub when opted in: limit and reset from GitHub, used = GitHub figure + local calls since the fetch', () => {
  const github = { lastAttempt: { at: '2026-12-08T11:00:00Z', ok: true, error: null },
    lastSuccess: { at: '2026-12-08T11:00:00Z', quota: { entitlement: 50000, used: 17522, reset: '2027-01-01T00:00:00.000Z', unlimited: false, plan: 'business' } } };
  const rows = [row('copilot', '2026-12-08T10:59:00Z', 5e9), row('copilot', '2026-12-08T11:30:00Z', 7.3e9)];
  const settings = usage({ copilot: { entitlement: 30000, github: { enabled: true, grantedAt: '2026-12-08T10:00:00Z' } } });
  const { copilot } = quotaView({ rows, now: NOW, usage: settings, github });
  assert.equal(copilot.source.limit, 'github');
  assert.equal(copilot.limit, 50000);
  assert.equal(copilot.usedReported, 17522);
  assert.equal(copilot.recent.credits, 7.3);
  assert.equal(copilot.used, 17529.3);
  assert.equal(copilot.plan, 'business');

  // Opted in but no fetch worked: the entered values are used and the reason is given.
  const failed = quotaView({ rows, now: NOW, usage: settings, github: { lastAttempt: { at: '2026-12-08T11:00:00Z', ok: false, error: 'gh is not signed in to github.com (run gh auth login)' }, lastSuccess: null } }).copilot;
  assert.equal(failed.source.limit, 'user-entered');
  assert.equal(failed.limit, 30000);
  assert.ok(failed.notes.some((note) => /gh is not signed in/.test(note)));
  // Not opted in: a cached GitHub quota is ignored.
  assert.equal(quotaView({ rows, now: NOW, usage: usage({ copilot: { entitlement: 30000 } }), github }).copilot.source.limit, 'user-entered');
});

test('Kiro quota from its state plus session credits since its last refresh; overage at Kiro’s own rate; never added to Copilot', (t) => {
  const db = kiroDb(KIRO_STATE);
  t.after(db.cleanup);
  const kiro = readKiroState(db.path);
  const rows = [row('kiro', '2026-12-08T10:00:00Z', 0.02), row('kiro', '2026-12-08T11:30:00Z', 0.021549), row('copilot', '2026-12-08T11:30:00Z', 4.58e9)];
  const view = quotaView({ rows, now: NOW, usage: usage(), kiro });
  assert.equal(view.kiro.usedReported, 0.91);
  assert.equal(view.kiro.recent.credits, 0.0215);
  assert.equal(view.kiro.used, 0.9315);
  assert.equal(view.kiro.limit, 50);
  assert.equal(view.kiro.source.limit, 'kiro');
  assert.equal(view.kiro.level, 'ok');
  assert.equal(view.kiro.overage.perCredit, 0.04);
  assert.equal(view.kiro.overage.projectedCharge, 0);
  assert.equal(view.kiro.money, null);
  assert.equal(view.copilot.used, 4.58);
  assert.equal('total' in view, false, 'no combined total');
  assert.match(view.note, /never added together/);

  const none = quotaView({ rows: [], now: NOW, usage: usage(), kiro: null });
  assert.equal(none.kiro.available, false);
  const ledgerOnly = quotaView({ rows: [row('kiro', '2026-12-03T10:00:00Z', 0.3)], now: NOW, usage: usage(), kiro: null }).kiro;
  assert.equal(ledgerOnly.used, 0.3);
  assert.equal(ledgerOnly.needsQuota, true);
});

test('an expired Kiro snapshot is dropped: no false red from last cycle; ledger and calendar cycle instead', (t) => {
  // QA probe: Kiro's state still says 55/50 with a reset that already passed.
  const db = kiroDb({ 'kiro.resourceNotifications.usageState': { timestamp: Date.parse('2026-11-30T10:00:00Z'),
    usageBreakdowns: [{ type: 'CREDIT', currentUsage: 55, usageLimit: 50, resetDate: '2026-12-01T00:00:00.000Z', overageRate: 0.04, currency: { code: 'USD' } }] } });
  t.after(db.cleanup);
  const rows = [row('kiro', '2026-11-30T12:00:00Z', 3), row('kiro', '2026-12-03T10:00:00Z', 0.5)];
  const { kiro } = quotaView({ rows, now: NOW, usage: usage(), kiro: readKiroState(db.path) });
  assert.equal(kiro.usedReported, null);
  assert.equal(kiro.limit, null);
  assert.notEqual(kiro.level, 'red');
  assert.equal(kiro.used, 0.5, 'only rows from the cycle start count');
  assert.equal(kiro.cycleStart, '2026-12-01T00:00:00.000Z');
  assert.ok(kiro.notes.some((note) => /snapshot stale/.test(note)), kiro.notes.join('\n'));
});

test('an expired GitHub quota is dropped: manual values and only this cycle’s rows', () => {
  const github = { lastAttempt: { at: '2026-11-30T11:00:00Z', ok: true, error: null },
    lastSuccess: { at: '2026-11-30T11:00:00Z', quota: { entitlement: 50000, used: 49000, reset: '2026-12-01T00:00:00.000Z', unlimited: false } } };
  const rows = [row('copilot', '2026-11-30T12:00:00Z', 900e9), row('copilot', '2026-12-02T10:00:00Z', 100e9)];
  const settings = usage({ copilot: { entitlement: 50000, github: { enabled: true, grantedAt: '2026-11-01T00:00:00Z' } } });
  const { copilot } = quotaView({ rows, now: NOW, usage: settings, github });
  assert.equal(copilot.source.limit, 'user-entered');
  assert.equal(copilot.usedReported, null);
  assert.equal(copilot.used, 100);
  assert.equal(copilot.cycleStart, '2026-12-01T00:00:00.000Z');
  assert.ok(copilot.notes.some((note) => /snapshot stale/.test(note)), copilot.notes.join('\n'));
});

test('an expired GitHub quota without manual values says so and shows the pace only', () => {
  const github = { lastAttempt: { at: '2026-11-30T11:00:00Z', ok: true, error: null },
    lastSuccess: { at: '2026-11-30T11:00:00Z', quota: { entitlement: 50000, used: 49000, reset: '2026-12-01T00:00:00.000Z', unlimited: false } } };
  const { copilot } = quotaView({ rows: [row('copilot', '2026-12-02T10:00:00Z', 100e9)], now: NOW, usage: usage({ copilot: { github: { enabled: true, grantedAt: '2026-11-01T00:00:00Z' } } }), github });
  assert.equal(copilot.limit, null);
  assert.equal(copilot.level, 'unknown');
  assert.ok(copilot.notes.some((note) => /snapshot stale.*no quota entered; showing pace only/.test(note)), copilot.notes.join('\n'));
  assert.equal(copilot.notes.some((note) => /using the values you entered/.test(note)), false);
});

test('the first two days of a cycle are low confidence: no orange or red from the projection alone', () => {
  const early = quotaView({ rows: [row('copilot', '2026-12-01T10:00:00Z', 2000e9)], now: new Date('2026-12-01T12:00:00Z'), usage: usage({ copilot: { entitlement: 50000 } }) }).copilot;
  assert.equal(early.lowConfidence, true);
  assert.equal(early.level, 'early');
  const over = quotaView({ rows: [row('copilot', '2026-12-01T10:00:00Z', 60000e9)], now: new Date('2026-12-01T12:00:00Z'), usage: usage({ copilot: { entitlement: 50000 } }) }).copilot;
  assert.equal(over.level, 'red', 'already over the quota is a fact, not a projection');
  const later = quotaView({ rows: [row('copilot', '2026-12-01T10:00:00Z', 2000e9)], now: NOW, usage: usage({ copilot: { entitlement: 50000 } }) }).copilot;
  assert.equal(later.lowConfidence, false);
});

test('a reset keeps its time of day', () => {
  assert.deepEqual(cycleEndingAt('2027-01-01T08:30:00.000Z'), { start: new Date('2026-12-01T08:30:00.000Z'), end: new Date('2027-01-01T08:30:00.000Z') });
  assert.deepEqual(cycleEndingAt('2027-03-31T06:00:00.000Z').start, new Date('2027-02-28T06:00:00.000Z'));
});

test('Kiro state that is not JSON is reported as unreadable, not as missing', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-kiro-state-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'state.vscdb');
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE ItemTable (key TEXT, value BLOB); INSERT INTO ItemTable VALUES ('kiro.kiroAgent', '{not json')");
  db.close();
  const state = readKiroState(path);
  assert.match(state.error, /unreadable/);
  const { kiro } = quotaView({ rows: [row('kiro', '2026-12-03T10:00:00Z', 0.5)], now: NOW, usage: usage(), kiro: state });
  assert.equal(kiro.limit, null);
  assert.ok(kiro.notes.some((note) => /unreadable/.test(note)), kiro.notes.join('\n'));
});

test('package engines ask for the patched Node floors, which all have node:sqlite', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.engines.node, '^22.23.4 || ^24.22.1 || >=26.12.1');
});

test('usage settings: validated, a reset date becomes a reset day, unknown keys and bad values refused', () => {
  assert.deepEqual(validateUsage(undefined).copilot, { entitlement: null, resetDay: null, rate: null, github: { enabled: false, grantedAt: null } });
  assert.equal(validateUsage({ copilot: { resetDate: '2027-01-15' } }).copilot.resetDay, 15);
  for (const bad of [{ copilot: { entitlement: -1 } }, { copilot: { entitlement: '50000' } }, { copilot: { resetDay: 32 } }, { copilot: { resetDate: '15/01/2027' } },
    { copilot: { rate: { amount: 0.01 } } }, { copilot: { rate: { amount: 0, currency: 'EUR' } } }, { copilot: { token: 'x' } }, { gemini: {} }, { kiro: { rate: { amount: 1, currency: 'EURO' } } }]) {
    assert.throws(() => validateUsage(bad), /usage/, JSON.stringify(bad));
  }
});

/* ---------- Days left out of the forecast (weekends, holidays) ---------- */

test('countDays: weekends and holiday ranges are left out, partial days at the ends, local days by offset', async () => {
  const { countDays, isSkippedDay } = await import('../core/usage/quota.mjs');
  const weekend = { skipWeekdays: [0, 6], skipDates: [] };
  // Mon 2026-12-07 00:00 to Mon 2026-12-14 00:00 UTC: 5 working days, 2 weekend days.
  assert.deepEqual(countDays(new Date('2026-12-07T00:00:00Z'), new Date('2026-12-14T00:00:00Z'), weekend), { active: 5, skipped: 2 });
  // Half a Friday then the weekend.
  assert.deepEqual(countDays(new Date('2026-12-11T12:00:00Z'), new Date('2026-12-14T00:00:00Z'), weekend), { active: 0.5, skipped: 2 });
  // Paris (UTC+1): Friday 23:30 UTC is already Saturday there.
  const paris = countDays(new Date('2026-12-11T23:00:00Z'), new Date('2026-12-12T00:00:00Z'), weekend, 60);
  assert.deepEqual(paris, { active: 0, skipped: 1 / 24 });
  const holidays = { skipWeekdays: [], skipDates: [{ from: '2026-12-24', to: '2026-12-26', label: 'Christmas' }] };
  assert.equal(isSkippedDay('2026-12-25', holidays), true);
  assert.equal(isSkippedDay('2026-12-27', holidays), false);
  assert.deepEqual(countDays(new Date('2026-12-20T00:00:00Z'), new Date('2026-12-30T00:00:00Z'), holidays), { active: 7, skipped: 3 });
});

test('projection with skipped days: pace per working day, only working days ahead add up', () => {
  const weekend = { skipWeekdays: [0, 6], skipDates: [] };
  // Cycle Dec 1 (Tue) to Jan 1; now Tue Dec 8 12:00 UTC. Working days elapsed: Dec 1-4 (4) + Dec 7 (1) + half of Dec 8 = 5.5.
  const start = new Date('2026-12-01T00:00:00Z');
  const end = new Date('2027-01-01T00:00:00Z');
  const plain = projectQuota({ used: 110, limit: 300, start, end, now: NOW });
  const skip = projectQuota({ used: 110, limit: 300, start, end, now: NOW, calendar: weekend });
  assert.equal(skip.workdays.elapsed, 5.5);
  assert.equal(skip.pacePerDay, 20);
  // Working days left: rest of Dec 8 (0.5) + Dec 9-11 (3) + 14-18 (5) + 21-25 (5) + 28-31 (4) = 17.5.
  assert.equal(skip.workdays.left, 17.5);
  assert.equal(skip.projection, 110 + 20 * 17.5);
  assert.equal(skip.workdays.skippedLeft, 6);
  assert.equal(skip.daysLeft, plain.daysLeft, 'calendar days left are unchanged');
  assert.equal(plain.workdays, null, 'no calendar: the old projection, unchanged');
  assert.ok(Math.abs(plain.projection - (110 + (110 / 7.5) * 23.5)) < 1e-3);
  // A holiday covering the rest of the cycle: nothing more is projected.
  const off = projectQuota({ used: 110, limit: 300, start, end, now: NOW, calendar: { skipWeekdays: [], skipDates: [{ from: '2026-12-08', to: '2026-12-31', label: null }] } });
  assert.equal(off.projection, 110);
  assert.equal(off.workdays.left, 0);
});

test('a cycle that starts on a weekend stays "early" until two working days have passed', () => {
  const weekend = { skipWeekdays: [0, 6], skipDates: [] };
  const start = new Date('2026-11-28T00:00:00Z'); // Saturday
  const result = projectQuota({ used: 10, limit: 300, start, end: new Date('2026-12-28T00:00:00Z'), now: new Date('2026-11-30T12:00:00Z'), calendar: weekend });
  assert.equal(result.workdays.elapsed, 0.5);
  assert.equal(result.lowConfidence, true);
  assert.equal(result.pacePerDay, 10, 'at least one day, so the first hours do not explode the pace');
});

test('quota view uses the saved calendar for Copilot and Kiro and echoes it; settings validate it', () => {
  const calendar = { skipWeekdays: [0, 6], skipDates: [{ from: '2026-12-24', to: '2027-01-01', label: 'Holidays' }] };
  const view = quotaView({ rows: [row('copilot', '2026-12-02T10:00:00Z', 50e9), row('kiro', '2026-12-02T10:00:00Z', 2)], now: NOW, usage: usage({ copilot: { entitlement: 300 }, calendar }), tzOffsetMinutes: 0 });
  assert.equal(view.copilot.workdays.left, 0.5 + 3 + 5 + 3, 'Dec 24 to Jan 1 are holidays');
  assert.ok(view.kiro.workdays);
  assert.deepEqual(view.calendar.skipWeekdays, [0, 6]);
  assert.equal(quotaView({ rows: [], now: NOW, usage: usage({}), tzOffsetMinutes: 0 }).calendar, null);
  assert.throws(() => validateUsage({ calendar: { skipWeekdays: [0, 1, 2, 3, 4, 5, 6] } }), /at least one working day/);
  assert.throws(() => validateUsage({ calendar: { skipDates: [{ from: '2026-12-31', to: '2026-12-01' }] } }), /on or after from/);
  assert.throws(() => validateUsage({ calendar: { skipDates: [{ from: '2026-02-30' }] } }), /must be a date/);
  assert.throws(() => validateUsage({ calendar: { skipDates: Array.from({ length: 61 }, () => ({ from: '2026-12-01' })) } }), /at most 60/);
  assert.deepEqual(validateUsage({ calendar: { skipDates: [{ from: '2026-12-25', label: '  ' }] } }).calendar.skipDates, [{ from: '2026-12-25', to: '2026-12-25', label: null }]);
});

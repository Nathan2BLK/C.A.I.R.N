// Days left out of the usage forecast (Nate, 2026-12-16: "disable some days, for example weekend and
// vacation"): settings usage.calendar, the Settings › Usage forecast helpers, the client store round
// trip and the quota card text. The projection itself is tested in test/usage-quota.test.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readSettings, settingsPath, validateUsage, writeSettings } from '../core/hub/settings.mjs';
import { quotaView } from '../core/usage/quota.mjs';
import { quotaCards } from '../hub/ui/components/usage-quota-model.mjs';
import { addRange, calendarSummary, normalizeCalendar, pastRanges, rangeText, removeRange, toggleWeekday } from '../hub/ui/lib/forecast-days.mjs';

globalThis.location ??= { search: '', hash: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.document ??= { documentElement: { dataset: {} }, querySelector: () => null, getElementById: () => null, addEventListener() {}, hidden: false };
const { fromApi, toApi } = await import('../hub/ui/lib/settings.mjs');

test('forecast days helpers: weekdays toggle, at least one working day, periods added sorted, removed, summarised', () => {
  let c = normalizeCalendar(null);
  assert.deepEqual(c, { skipWeekdays: [], skipDates: [] });
  c = toggleWeekday(toggleWeekday(c, 6), 0);
  assert.deepEqual(c.skipWeekdays, [0, 6]);
  assert.equal(calendarSummary(c), 'Leaves out weekends');
  let all = c;
  for (const day of [1, 2, 3, 4]) all = toggleWeekday(all, day);
  assert.throws(() => toggleWeekday(all, 5), /at least one working day/);
  c = addRange(c, { from: '2026-12-24', to: '2027-01-02', label: ' Christmas ' });
  c = addRange(c, { from: '2026-12-08', to: '', label: '' });
  assert.deepEqual(c.skipDates.map((r) => [r.from, r.to, r.label]), [['2026-12-08', '2026-12-08', null], ['2026-12-24', '2027-01-02', 'Christmas']]);
  assert.equal(calendarSummary(c), 'Leaves out weekends and 2 periods off');
  assert.throws(() => addRange(c, { from: '' }), /first day off/);
  assert.throws(() => addRange(c, { from: '2026-12-10', to: '2026-12-09' }), /on or after/);
  assert.throws(() => addRange(c, { from: '2026-02-30' }), /first day off/);
  assert.equal(pastRanges(c, '2026-12-16'), 1);
  assert.equal(removeRange(c, 0).skipDates.length, 1);
  assert.equal(rangeText({ from: '2026-12-24', to: '2027-01-02' }), '24 Dec 2026 to 2 Jan 2027');
  assert.equal(rangeText({ from: '2026-12-25', to: '2026-12-25' }), '25 Dec 2026');
  assert.equal(calendarSummary({ skipWeekdays: [5], skipDates: [] }), 'Leaves out Fridays');
});

test('client settings: forecast days come from usage.calendar and go back as usage.calendar only once read', () => {
  const state = fromApi({ theme: 'dark', usage: { copilot: { entitlement: 300 }, calendar: { skipWeekdays: [0, 6], skipDates: [] } } });
  assert.deepEqual(state.forecastDays, { skipWeekdays: [0, 6], skipDates: [] });
  assert.deepEqual(toApi(state).usage, { calendar: { skipWeekdays: [0, 6], skipDates: [] } }, 'never the quotas: the server keeps those');
  assert.equal(toApi(fromApi({ theme: 'dark' })).usage, undefined, 'not read yet: nothing is sent, so nothing is wiped');
});

test('server: saving only the calendar keeps the quota entered, and a bad calendar is refused', () => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-forecast-days-'));
  try {
    writeSettings(home, { usage: { copilot: { entitlement: 300 } } });
    writeSettings(home, { theme: 'dark', usage: { calendar: { skipWeekdays: [6, 0], skipDates: [{ from: '2026-12-24', to: '2027-01-01', label: 'Holidays' }] } } });
    const saved = JSON.parse(readFileSync(settingsPath(home), 'utf8'));
    assert.equal(saved.usage.copilot.entitlement, 300);
    assert.deepEqual(saved.usage.calendar.skipWeekdays, [0, 6]);
    assert.equal(readSettings(home).settings.usage.calendar.skipDates[0].label, 'Holidays');
    assert.throws(() => writeSettings(home, { usage: { calendar: { skipWeekdays: [7] } } }), /from 0 \(Sunday\) to 6/);
    writeSettings(home, { theme: 'light' });
    assert.deepEqual(readSettings(home).settings.usage.calendar.skipWeekdays, [0, 6], 'a save without usage keeps the calendar');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('quota card: pace per working day and what the forecast leaves out, with a link to Settings', () => {
  const NOW = new Date('2026-12-08T12:00:00Z');
  const rows = [{ tool: 'copilot', session_id: 's', ts: '2026-12-02T10:00:00Z', model: 'm', cost_native: 110e9, unit: 'nano_aiu' }];
  const quota = quotaView({ rows, now: NOW, usage: validateUsage({ copilot: { entitlement: 300 }, calendar: { skipWeekdays: [0, 6] } }), tzOffsetMinutes: 0 });
  const [card] = quotaCards(quota, NOW, { sources: ['copilot'] });
  assert.match(card.paceText, /AIU\/working day$/);
  assert.equal(card.daysOffText, 'Leaves out weekends: about 18 working days left before the reset, 6 days off');
  const [plain] = quotaCards(quotaView({ rows, now: NOW, usage: validateUsage({ copilot: { entitlement: 300 } }), tzOffsetMinutes: 0 }), NOW, { sources: ['copilot'] });
  assert.match(plain.paceText, /AIU\/day$/);
  assert.equal(plain.daysOffText, null);
  const ui = readFileSync(new URL('../hub/ui/components/usage-quota.mjs', import.meta.url), 'utf8');
  assert.match(ui, /href="#\/settings\/forecast"/);
  const screen = readFileSync(new URL('../hub/ui/screens/settings.mjs', import.meta.url), 'utf8');
  assert.match(screen, /\['forecast', 'Usage forecast'\]/);
  assert.match(screen, /save\(\{ forecastDays \}, \['\/api\/usage'\]\)/);
});

// Nate (2026-12-16, preview build): "I ticked weekends off and the forecast on Usage stays the same".
// The forecast did change, but little (weekends come out of the days ahead AND raise the pace per working
// day), and the overview gauges and Home meters gave no sign that days were left out. Now both show it.
test('overview gauge and Home meter show the forecast with days left out beside the one counting every day', async () => {
  const { gaugeQuota, toolGauges } = await import('../hub/ui/lib/model-usage.mjs');
  const { toolMeters } = await import('../hub/ui/lib/model-home.mjs');
  const NOW = new Date('2026-12-16T12:00:00Z');
  const rows = [{ tool: 'copilot', session_id: 's', ts: '2026-12-10T10:00:00Z', model: 'm', cost_native: 120e9, unit: 'nano_aiu' }];
  const view = (calendar) => quotaView({ rows, now: NOW, usage: validateUsage({ copilot: { entitlement: 300 }, ...(calendar ? { calendar } : {}) }), tzOffsetMinutes: 0 });
  const plain = view(null);
  const off = view({ skipWeekdays: [0, 6], skipDates: [{ from: '2026-12-21', to: '2026-12-31', label: 'Holidays' }] });
  assert.equal(plain.copilot.everyDay, null);
  assert.ok(off.copilot.projection < plain.copilot.projection, 'holidays before the reset lower the forecast');
  assert.equal(off.copilot.everyDay.projection, plain.copilot.projection, 'the every-day figure is the old forecast');

  const g = gaugeQuota(off.copilot, NOW, off.calendar);
  assert.equal(g.skipped, 'Leaves out weekends and 1 period off');
  assert.equal(g.everyDayPct, plain.copilot.projectionPct);
  assert.equal(gaugeQuota(plain.copilot, NOW, plain.calendar).skipped, null);
  const [gauge] = toolGauges({ sessions: [], series: [] }, { tiles: [{ key: 'copilot', label: 'GitHub Copilot', values: [] }], quota: off, now: NOW });
  assert.equal(gauge.quota.skipped, 'Leaves out weekends and 1 period off');

  const [meter] = toolMeters([{ source: 'copilot', name: 'GitHub Copilot', sessions: 1, measured: true }], { quota: off }, NOW);
  assert.match(meter.foot, /At this pace you reach \d+% \(\d+% counting every day\)\./);
  const [same] = toolMeters([{ source: 'copilot', name: 'GitHub Copilot', sessions: 1, measured: true }], { quota: plain }, NOW);
  assert.doesNotMatch(same.foot, /counting every day/);

  const ui = readFileSync(new URL('../hub/ui/components/usage-gauges.mjs', import.meta.url), 'utf8');
  assert.match(ui, /at reset counting every day/);
  assert.match(ui, /href="#\/settings\/forecast"/);
});

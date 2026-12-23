// Scheduled screen: rows, the day ahead, the form (hub/ui/lib/model-scheduled.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIMITS } from '../core/schedule/tasks.mjs';
import { choiceOf, cronOf } from '../hub/ui/lib/cron.mjs';
import { clampNumber, cronError, dayAhead, formGap, formOf, jobChoice, repeatsFor, runRow, scheduledView, scheduleNotices, taskOf, taskRow, TEMPLATES, whenWords } from '../hub/ui/lib/model-scheduled.mjs';
import { activityFeed, notifications } from '../hub/ui/lib/model-activity.mjs';

const NOW = new Date(2026, 11, 22, 10, 0);
const at = (days, hours, minutes = 0) => new Date(2026, 11, 22 + days, hours, minutes).toISOString();
const TOOL = { id: 'claude-code', name: 'Claude Code', defaultAgent: 'cairn:coordinator', supports: { cost: true }, options: [{ id: 'model', category: 'model', value: 'default', choices: [{ value: 'default' }, { value: 'haiku' }] }] };
const aiTask = (extra = {}) => ({ id: 'task-aaaa', name: 'Summary', kind: 'ai', enabled: true, cron: '30 8 * * 1-5', catchUp: true, pausedWhy: null, failures: 0, runs: [], next: [at(1, 8, 30)],
  ai: { tool: 'claude-code', text: 'Read it', level: 'read', folder: '/code/notes', agent: null, options: {}, web: false, skipDirty: true, maxMinutes: 15, maxBudgetUsd: 1 }, ...extra });

test('a time is said by day', () => {
  assert.equal(whenWords(at(0, 18), NOW), 'Today at 18:00');
  assert.equal(whenWords(at(1, 0, 5), NOW), 'Tomorrow at 00:05');
  assert.match(whenWords(at(6, 9), NOW), /^28 Dec/);
  assert.equal(whenWords(at(0, 9), NOW), 'Any moment now');
});

test('a task row says when, with what, and what the last run did', () => {
  const run = { id: 'r1', at: at(0, 8, 30), trigger: 'catch-up', status: 'done', summary: 'Two commits.', error: null, refused: 2, costUsd: 0.004, sessionId: 's1', ms: 61000 };
  const row = taskRow(aiTask({ runs: [run] }), { now: NOW });
  assert.equal(row.when, 'Weekdays at 08:30');
  assert.equal(row.next, 'Tomorrow at 08:30');
  assert.equal(row.does, 'Claude Code, reads notes');
  assert.equal(row.last.glyph, 'ok');
  assert.deepEqual(row.last.facts.slice(1), ['under $0.01', '2 requests refused']);
  assert.match(row.last.trigger, /Caught up/);
});

test('off, paused, running and turned off by Cairn each read differently', () => {
  assert.equal(taskRow(aiTask({ enabled: false }), { now: NOW }).next, 'Off');
  assert.equal(taskRow(aiTask(), { now: NOW, paused: true }).next, 'Paused');
  const running = taskRow(aiTask(), { now: NOW, running: { id: 'task-aaaa', sessionId: 's9' } });
  assert.equal(running.next, 'Running now');
  assert.equal(running.sessionId, 's9');
  assert.match(taskRow(aiTask({ enabled: false, pausedWhy: 'failures' }), { now: NOW }).needsYou, /3 failures/);
  const script = { ...aiTask({ enabled: false, pausedWhy: 'script-changed' }), kind: 'script', ai: undefined, script: { path: 'C:\\tools\\export.ps1', args: [], folder: null, maxMinutes: 5 } };
  const row = taskRow(script, { now: NOW });
  assert.match(row.needsYou, /script changed/);
  assert.equal(row.does, 'export.ps1');
});

test('a missed or skipped run shows no duration', () => {
  assert.deepEqual(runRow({ id: 'x', at: at(0, 1), trigger: 'schedule', status: 'missed', ms: 0, refused: 0 }, NOW).facts, []);
});

test('the day ahead stacks what runs in the same half hour and leaves out what is off', () => {
  const jobs = [
    { id: 'a', title: 'Pull', enabled: true, everyHours: 6, cron: null, nextRun: at(0, 12) },
    { id: 'b', title: 'Index', enabled: true, everyHours: 24, cron: '10 12 * * *', nextRun: at(0, 12, 10) },
    { id: 'c', title: 'Off', enabled: false, everyHours: 1, cron: null, nextRun: null },
  ];
  const ahead = dayAhead({ tasks: [aiTask({ cron: '0 12 * * *' }), aiTask({ enabled: false })], jobs }, NOW);
  assert.equal(ahead.slots[0].stones, 3);
  assert.equal(ahead.slots[0].yours, true);
  assert.equal(ahead.count, 6);
  assert.equal(ahead.next.when, 'Today at 12:00');
  assert.equal(dayAhead({ tasks: [aiTask()], jobs: [], paused: true }, NOW).next, null);
  assert.ok(ahead.slots.every((slot) => slot.index >= 0 && slot.index < 48));
});

test('a job without a schedule of its own opens the picker on its interval', () => {
  assert.equal(cronOf(jobChoice({ everyHours: 6, cron: null })), '0 */6 * * *');
  assert.equal(jobChoice({ everyHours: 24, cron: null }).repeat, 'daily');
  assert.equal(jobChoice({ everyHours: 168, cron: null }).repeat, 'weekly');
  assert.equal(jobChoice({ everyHours: 6, cron: '15 7 * * 1' }).time, '07:15');
});

test('the picker leaves out what is too frequent and says why a cron is refused', () => {
  assert.ok(!repeatsFor(60).some((r) => r.value === 'minutes'));
  assert.ok(repeatsFor(5).some((r) => r.value === 'minutes'));
  assert.equal(cronError('30 8 * * *', 60), null);
  assert.match(cronError('*/10 * * * *', 60), /once an hour/);
  assert.match(cronError('', 60), /at least one day/);
  assert.match(cronError('0 0 30 2 *', 60), /never comes/);
  assert.ok(cronError('8h30', 60));
});

test('the form says what is missing, in the order of the page', () => {
  const form = formOf({ tools: [TOOL], limits: LIMITS });
  assert.equal(formGap(form, 60).field, 'text');
  assert.equal(formGap({ ...form, text: 'x', level: 'edits' }, 60).field, 'folder');
  assert.equal(formGap({ ...form, text: 'x', choice: { ...form.choice, repeat: 'weekly', days: [] } }, 60).field, 'cron');
  assert.equal(formGap({ ...form, text: 'x' }, 60).field, 'name');
  assert.equal(formGap({ ...form, text: 'x', name: 'n' }, 60), null);
  assert.equal(formGap(formOf({ tools: [], limits: LIMITS }), 60).field, 'tool');
});

test('a task opened for editing is sent back as it was', () => {
  const task = aiTask();
  const { name, kind, cron, enabled, catchUp, ai } = task;
  assert.deepEqual(taskOf(formOf({ task, tools: [TOOL], limits: LIMITS }), { tool: TOOL }), { name, kind, cron, enabled, catchUp, ai });
  const script = { path: '/x/a.py', args: ['--a', 'b c'], folder: null, maxMinutes: 5 };
  assert.deepEqual(taskOf(formOf({ task: { ...task, kind: 'script', ai: undefined, script }, limits: LIMITS })).script, script);
});

test('only choices the tool offers, and a cap only where the tool can hold one, are sent', () => {
  const form = { ...formOf({ tools: [TOOL], limits: LIMITS }), options: { model: 'haiku', effort: 'high' }, cairnTeam: true };
  const { ai } = taskOf(form, { tool: TOOL });
  assert.deepEqual(ai.options, { model: 'haiku' });
  assert.equal(ai.agent, 'cairn:coordinator');
  assert.equal('maxBudgetUsd' in taskOf(form, { tool: { ...TOOL, supports: { cost: false } } }).ai, false);
});

test('every template starts read only, with a valid schedule', () => {
  for (const { id } of TEMPLATES) {
    const form = formOf({ template: id, tools: [TOOL], limits: LIMITS });
    assert.equal(form.level, 'read', id);
    assert.equal(cronError(cronOf(form.choice), LIMITS.minGapMinutes[form.kind]), null, id);
  }
});

test('number boxes stay in range', () => {
  const range = { min: 1, max: 60 };
  assert.equal(clampNumber('500', range, 15), 60);
  assert.equal(clampNumber('', range, 15), 15);
  assert.equal(clampNumber('0', range, 15), 1);
});

test('an unreadable file offers Repair; another note is shown as it is', () => {
  const [bad, other] = scheduleNotices(['/h/.cairn/hub/schedules.json is not valid JSON; no scheduled task runs until it is repaired', 'the task "x" does not run: its script was not approved']);
  assert.equal(bad.repair, 'schedules');
  assert.equal(other.repair, undefined);
  assert.match(other.text, /^The task "x"/);
});

test('the sample data has the shape the screen reads', () => {
  const { data } = JSON.parse(readFileSync(new URL('../hub/ui/mock/schedules.json', import.meta.url), 'utf8').replace(/@now\([^)]*\)/g, at(0, 8)));
  const maintenance = JSON.parse(readFileSync(new URL('../hub/ui/mock/maintenance.json', import.meta.url), 'utf8').replace(/@now\([^)]*\)/g, at(0, 14))).data;
  assert.deepEqual(data.limits, JSON.parse(JSON.stringify(LIMITS)));
  const v = scheduledView(data, maintenance, NOW);
  assert.equal(v.tasks.length, data.tasks.length);
  assert.ok(v.ahead.count > 0);
  assert.equal(v.startsAlone, true);
  assert.equal(scheduledView(data, { ...maintenance, service: { autostart: { available: true, enabled: false } } }, NOW).startsAlone, false);
  assert.equal(choiceOf(data.tasks[0].cron).repeat, 'weekdays');
});

test('notifications and activity tell what a task did, not what it skipped', () => {
  const run = (id, status, more = {}) => ({ id, at: at(0, 9), endedAt: at(0, 9, 5), trigger: 'schedule', status, summary: 'Two commits.', error: null, ...more });
  const schedules = { tasks: [aiTask({ runs: [run('r3', 'skipped'), run('r2', 'done')] }), aiTask({ id: 'task-bbbb', name: 'Broken', pausedWhy: 'failures', runs: [run('r4', 'failed', { error: 'No sign-in.' })] })] };
  const list = notifications({ schedules }, { now: NOW });
  assert.deepEqual(list.map((n) => n.title).sort(), ['Broken was turned off', 'Summary: done']);
  assert.ok(list.every((n) => n.action.href.startsWith('#/scheduled/task-')));
  assert.equal(activityFeed({ schedules }, { now: NOW }).count, 2);
});

// Cron schedules (hub/ui/lib/cron.mjs): the same code gives the times shown before saving and the times used to run.
import assert from 'node:assert/strict';
import test from 'node:test';
import { choiceOf, cronOf, describeCron, HOUR_STEPS, MINUTE_STEPS, minGapMinutes, nextRun, nextRuns, parseCron, REPEATS } from '../hub/ui/lib/cron.mjs';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const same = (actual, expected) => assert.equal(actual?.getTime(), expected.getTime(), `${actual} is not ${expected}`);

test('cron: ranges, lists, steps, names and 7 as Sunday are read', () => {
  assert.deepEqual(parseCron('*/20 8-10 1,15 jan-mar mon').minutes, [0, 20, 40]);
  assert.deepEqual(parseCron('*/20 8-10 1,15 jan-mar mon').months, [1, 2, 3]);
  assert.deepEqual(parseCron('0 0 * * 7').weekdays, [0]);
  assert.deepEqual(parseCron('0 0 * * fri-7').weekdays, [0, 5, 6]);
  assert.deepEqual(parseCron('5/15 * * * *').minutes, [5, 20, 35, 50]);
  assert.equal(parseCron('  0   9 * * MON-FRI ').cron, '0 9 * * mon-fri');
  assert.equal(parseCron('@daily').cron, '0 0 * * *');
});

test('cron: a wrong expression says which field is wrong', () => {
  for (const [text, words] of [['', /five fields/], ['0 9 * *', /this one has 4/], ['60 * * * *', /minute "60"/], ['0 24 * * *', /hour "24"/], ['0 0 0 * *', /day of the month/], ['0 0 * 13 *', /month "13"/],
    ['0 0 * * 8', /day of the week/], ['0 0 30 2 *', /never comes/], ['*/0 * * * *', /minute/], ['9-5 * * * *', /minute/], ['@reboot', /not a schedule/], [null, /five fields/], ['0 0 * * mon; rm', /has 6/]]) {
    const parsed = parseCron(text);
    assert.equal(parsed.ok, false, String(text));
    assert.match(parsed.error, words);
  }
});

test('cron: the next runs are strictly later, in local time', () => {
  same(nextRun('0 9 * * *', at(2026, 12, 22, 8, 59)), at(2026, 12, 22, 9));
  same(nextRun('0 9 * * *', at(2026, 12, 22, 9)), at(2026, 12, 23, 9));
  same(nextRun('0 9 * * 1-5', at(2026, 12, 25, 10)), at(2026, 12, 28, 9));
  same(nextRun('0 0 29 2 *', at(2026, 1, 1)), at(2028, 2, 29));
  assert.deepEqual(nextRuns('*/30 * * * *', 3, at(2026, 12, 31, 23, 10)).map((time) => time.getTime()), [at(2026, 12, 31, 23, 30), at(2027, 1, 1), at(2027, 1, 1, 0, 30)].map((time) => time.getTime()));
  assert.equal(nextRun('nope', at(2026, 1, 1)), null);
});

test('cron: a day of the month and a day of the week together mean either one', () => {
  // 13 March 2026 is a Friday; the 1st is a Sunday.
  same(nextRun('0 8 1 * 5', at(2026, 3, 1, 9)), at(2026, 3, 6, 8));
  same(nextRun('0 8 1 * 5', at(2026, 3, 27, 9)), at(2026, 4, 1, 8));
});

test('cron: the shortest gap counts midnight', () => {
  assert.equal(minGapMinutes('*/15 * * * *'), 15);
  assert.equal(minGapMinutes('0 9 * * *'), 1440);
  assert.equal(minGapMinutes('0,50 0,23 * * *'), 10);
  assert.equal(minGapMinutes('0 */6 * * *'), 360);
});

test('cron: schedules read in plain words', () => {
  for (const [cron, words] of [['0 9 * * *', 'Every day at 09:00'], ['30 8 * * 1-5', 'Weekdays at 08:30'], ['0 10 * * 0,6', 'Weekends at 10:00'], ['0 9 * * 1,4', 'Every Monday and Thursday at 09:00'],
    ['0 7 1 * *', 'On the 1st of each month at 07:00'], ['0 7 22 12 *', 'On the 22nd of December at 07:00'], ['0 * * * *', 'Every hour'], ['0 */6 * * *', 'Every 6 hours'], ['*/15 * * * *', 'Every 15 minutes'],
    ['*/7 * * * *', 'Custom (*/7 * * * *)'], ['bad', 'Not a valid schedule']]) assert.equal(describeCron(cron), words);
});

test('cron: every preset gives a valid schedule and is found again when editing', () => {
  const choices = [
    ...MINUTE_STEPS.map((every) => ({ repeat: 'minutes', every })), ...HOUR_STEPS.map((hours) => ({ repeat: 'hours', hours })),
    { repeat: 'daily', time: '06:45' }, { repeat: 'weekdays', time: '09:00' }, { repeat: 'weekly', time: '18:05', days: [3, 1] }, { repeat: 'monthly', time: '07:00', monthDay: 28 }, { repeat: 'custom', cron: '5 4 * * 2-4' },
  ];
  assert.deepEqual([...new Set(choices.map((choice) => choice.repeat))].sort(), REPEATS.map((repeat) => repeat.value).sort());
  for (const choice of choices) {
    const cron = cronOf(choice);
    assert.equal(parseCron(cron).ok, true, JSON.stringify(choice));
    assert.equal(cronOf(choiceOf(cron)), cron);
    if (choice.repeat !== 'custom') assert.equal(choiceOf(cron).repeat, choice.repeat, cron);
  }
  assert.equal(cronOf({ repeat: 'weekly', time: '09:00', days: [] }), '');
  assert.equal(cronOf({ repeat: 'daily', time: '' }), '');
});

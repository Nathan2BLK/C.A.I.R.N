// Schedules as cron expressions: parse, next run, plain words, and the presets the Scheduled screen offers.
// Pure (no DOM, no Node), shared by the hub server (core/schedule, core/hub/maintenance.mjs) and the UI, so
// the times shown before saving are the times used to run.
//
// Five fields, in this computer's local time: minute, hour, day of the month, month, day of the week.
// `*`, lists (1,15), ranges (1-5), steps (*/15, 8-18/2), names (mon, jan), 7 as Sunday, and @hourly, @daily,
// @weekly, @monthly, @yearly. As in classic cron, when both the day of the month and the day of the week are
// limited, a day matching either one counts.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const DAY_NAMES = Object.freeze(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MACROS = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *' };
const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of the month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS, base: 1 },
  { name: 'day of the week', min: 0, max: 7, names: DAYS, base: 0 },
];

function fieldValue(text, field) {
  if (/^\d{1,2}$/.test(text)) {
    const value = Number(text);
    return value >= field.min && value <= field.max ? value : null;
  }
  const at = field.names ? field.names.indexOf(text) : -1;
  return at < 0 ? null : at + field.base;
}

function parseField(text, field) {
  const values = new Set();
  for (const part of text.split(',')) {
    const match = /^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return null;
    const step = match[2] === undefined ? 1 : Number(match[2]);
    if (step < 1) return null;
    let from; let to;
    if (match[1] === '*') { from = field.min; to = field.name === 'day of the week' ? 6 : field.max; } else {
      const [a, b] = match[1].split('-');
      from = fieldValue(a, field);
      // "5/15" means from 5 to the end, every 15.
      to = b === undefined ? (match[2] === undefined ? from : field.max) : fieldValue(b, field);
      if (from === null || to === null || to < from) return null;
    }
    for (let value = from; value <= to; value += step) values.add(field.name === 'day of the week' ? value % 7 : value);
  }
  return [...values].sort((a, b) => a - b);
}

/** `{ ok: true, cron, minutes, hours, days, months, weekdays, anyDay, anyWeekday }` or `{ ok: false, error }`. */
export function parseCron(input) {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, error: 'Write a schedule: five fields, such as 0 9 * * 1-5.' };
  if (input.length > 200) return { ok: false, error: 'This schedule is too long.' };
  const typed = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (typed.startsWith('@') && !Object.hasOwn(MACROS, typed)) return { ok: false, error: `${typed} is not a schedule Cairn knows. Use @hourly, @daily, @weekly, @monthly or @yearly, or five fields.` };
  const cron = MACROS[typed] ?? typed;
  const parts = cron.split(' ');
  if (parts.length !== 5) return { ok: false, error: `A cron schedule has five fields (minute, hour, day of the month, month, day of the week); this one has ${parts.length}.` };
  const sets = [];
  for (const [at, field] of FIELDS.entries()) {
    const values = parseField(parts[at], field);
    if (!values) return { ok: false, error: `The ${field.name} "${parts[at]}" is not valid: use ${field.min} to ${field.max === 7 ? 6 : field.max}${field.names ? ` or names (${field.names[0]}, ${field.names[1]}…)` : ''}, with , - and /.` };
    sets.push(values);
  }
  const [minutes, hours, days, months, weekdays] = sets;
  const parsed = { ok: true, cron, minutes, hours, days, months, weekdays, anyDay: parts[2].startsWith('*'), anyWeekday: parts[4].startsWith('*') };
  if (!nextAfter(parsed, new Date(2024, 0, 1))) return { ok: false, error: 'This date never comes (such as 30 February).' };
  return parsed;
}

function dayMatches(parsed, date) {
  if (!parsed.months.includes(date.getMonth() + 1)) return false;
  const byDay = parsed.days.includes(date.getDate());
  const byWeekday = parsed.weekdays.includes(date.getDay());
  return parsed.anyDay || parsed.anyWeekday ? byDay && byWeekday : byDay || byWeekday;
}

// Day by day, then the times of that day. A time the clock skips (spring change) runs an hour later that day.
function nextAfter(parsed, after) {
  const from = after.getTime();
  const day = new Date(after.getFullYear(), after.getMonth(), after.getDate());
  for (let n = 0; n < 366 * 9; n += 1) {
    if (dayMatches(parsed, day)) {
      for (const hour of parsed.hours) {
        for (const minute of parsed.minutes) {
          const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
          if (at.getTime() > from) return at;
        }
      }
    }
    day.setDate(day.getDate() + 1);
  }
  return null;
}

/** The first run strictly after `after` (a Date, local time), or null for an invalid schedule. */
export function nextRun(cron, after = new Date()) {
  const parsed = typeof cron === 'string' ? parseCron(cron) : cron;
  return parsed?.ok ? nextAfter(parsed, after) : null;
}

/** The next `count` runs after `after`. */
export function nextRuns(cron, count = 3, after = new Date()) {
  const parsed = parseCron(cron);
  const out = [];
  let at = after;
  while (parsed.ok && out.length < count) {
    at = nextAfter(parsed, at);
    if (!at) break;
    out.push(at);
  }
  return out;
}

/** The shortest time between two runs, in minutes (counting midnight as if every day ran, so never too long). */
export function minGapMinutes(cron) {
  const parsed = parseCron(cron);
  if (!parsed.ok) return null;
  const times = parsed.hours.flatMap((hour) => parsed.minutes.map((minute) => hour * 60 + minute));
  let gap = times[0] + 1440 - times.at(-1);
  for (let n = 1; n < times.length; n += 1) gap = Math.min(gap, times[n] - times[n - 1]);
  return gap;
}

const two = (n) => String(n).padStart(2, '0');
const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** The schedule in plain words: "Weekdays at 09:00". A schedule with no short wording shows its expression. */
export function describeCron(input) {
  const parsed = parseCron(input);
  if (!parsed.ok) return 'Not a valid schedule';
  const { cron, minutes, hours, days, months, weekdays, anyDay, anyWeekday } = parsed;
  const [minuteText, hourText, dayText, monthText, weekdayText] = cron.split(' ');
  const everyDay = dayText === '*' && weekdayText === '*' && monthText === '*';
  const minuteStep = /^\*\/(\d+)$/.exec(minuteText);
  const hourStep = /^\*\/(\d+)$/.exec(hourText);
  if (everyDay && hourText === '*' && minuteText === '*') return 'Every minute';
  if (everyDay && hourText === '*' && minuteStep && 60 % Number(minuteStep[1]) === 0) return `Every ${minuteStep[1]} minutes`;
  if (everyDay && minutes.length === 1 && hourText === '*') return minutes[0] ? `Every hour at ${two(minutes[0])} past` : 'Every hour';
  if (everyDay && minutes.length === 1 && hourStep && 24 % Number(hourStep[1]) === 0) return `Every ${hourStep[1]} hours${minutes[0] ? ` at ${two(minutes[0])} past` : ''}`;
  if (hours.length * minutes.length > 4) return `Custom (${cron})`;
  const at = `at ${list(hours.flatMap((hour) => minutes.map((minute) => `${two(hour)}:${two(minute)}`)))}`;
  if (everyDay) return `Every day ${at}`;
  if (monthText === '*' && dayText === '*' && !anyWeekday) {
    if (weekdays.join() === '1,2,3,4,5') return `Weekdays ${at}`;
    if (weekdays.join() === '0,6') return `Weekends ${at}`;
    return `Every ${list(WEEK_ORDER.filter((day) => weekdays.includes(day)).map((day) => DAY_NAMES[day]))} ${at}`;
  }
  if (weekdayText === '*' && !anyDay && days.length <= 4) {
    const which = list(days.map(ordinal));
    if (monthText === '*') return `On the ${which} of each month ${at}`;
    if (months.length <= 3) return `On the ${which} of ${list(months.map((month) => MONTH_NAMES[month - 1]))} ${at}`;
  }
  return `Custom (${cron})`;
}

/* ---------- Presets: what the picker offers before "Custom" ---------- */

export const REPEATS = Object.freeze([
  { value: 'minutes', label: 'Every few minutes' },
  { value: 'hours', label: 'Every few hours' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Chosen days' },
  { value: 'monthly', label: 'Every month' },
  { value: 'custom', label: 'Custom (cron)' },
]);
export const MINUTE_STEPS = Object.freeze([5, 10, 15, 20, 30]);
export const HOUR_STEPS = Object.freeze([1, 2, 3, 4, 6, 8, 12]);

const DEFAULT_CHOICE = { repeat: 'daily', every: 15, hours: 6, time: '09:00', days: [1], monthDay: 1, cron: '0 9 * * 1-5' };

/** The cron expression of a picker choice `{ repeat, every, hours, time, days, monthDay, cron }`. */
export function cronOf(choice) {
  const c = { ...DEFAULT_CHOICE, ...choice };
  const [hour, minute] = /^\d{1,2}:\d{2}$/.test(c.time) ? c.time.split(':').map(Number) : [NaN, NaN];
  if (c.repeat === 'minutes') return `*/${c.every} * * * *`;
  if (c.repeat === 'hours') return c.hours === 1 ? '0 * * * *' : `0 */${c.hours} * * *`;
  if (c.repeat === 'custom') return String(c.cron ?? '').trim();
  if (Number.isNaN(hour)) return '';
  if (c.repeat === 'weekdays') return `${minute} ${hour} * * 1-5`;
  if (c.repeat === 'weekly') return c.days.length ? `${minute} ${hour} * * ${[...c.days].sort((a, b) => a - b).join(',')}` : '';
  if (c.repeat === 'monthly') return `${minute} ${hour} ${c.monthDay} * *`;
  return `${minute} ${hour} * * *`;
}

/** The picker choice that gives `cron`, for editing; what no preset covers is `custom`. */
export function choiceOf(cron) {
  const parsed = parseCron(cron);
  const custom = { ...DEFAULT_CHOICE, repeat: 'custom', cron: String(cron ?? '') };
  if (!parsed.ok) return custom;
  const base = { ...DEFAULT_CHOICE, cron: parsed.cron };
  const time = `${two(parsed.hours[0])}:${two(parsed.minutes[0])}`;
  const candidates = [
    ...MINUTE_STEPS.map((every) => ({ ...base, repeat: 'minutes', every })),
    ...HOUR_STEPS.map((hours) => ({ ...base, repeat: 'hours', hours })),
    { ...base, repeat: 'daily', time },
    { ...base, repeat: 'weekdays', time },
    { ...base, repeat: 'weekly', time, days: parsed.weekdays },
    { ...base, repeat: 'monthly', time, monthDay: parsed.days[0] },
  ];
  return candidates.find((choice) => cronOf(choice) === parsed.cron) ?? { ...custom, cron: parsed.cron };
}

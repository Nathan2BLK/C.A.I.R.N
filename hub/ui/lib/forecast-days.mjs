// Days left out of the usage forecast (Settings › Usage forecast, saved as usage.calendar of
// hub-settings/1): weekdays you do not work and date ranges such as holidays. Pure helpers, no DOM,
// shared by the Settings section and the quota cards (components/usage-quota-model.mjs).
import { fmtDate, plural } from './format.mjs';

// Shown Monday first; stored as JavaScript weekdays (0 Sunday to 6 Saturday).
export const WEEKDAYS = [
  { day: 1, short: 'Mon', long: 'Monday' }, { day: 2, short: 'Tue', long: 'Tuesday' }, { day: 3, short: 'Wed', long: 'Wednesday' },
  { day: 4, short: 'Thu', long: 'Thursday' }, { day: 5, short: 'Fri', long: 'Friday' }, { day: 6, short: 'Sat', long: 'Saturday' },
  { day: 0, short: 'Sun', long: 'Sunday' },
];
export const MAX_RANGES = 60;
export const EMPTY_CALENDAR = Object.freeze({ skipWeekdays: Object.freeze([]), skipDates: Object.freeze([]) });

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (value) => typeof value === 'string' && ISO.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** A calendar from the server (or anything) -> { skipWeekdays, skipDates } with only valid entries. */
export function normalizeCalendar(raw) {
  const weekdays = Array.isArray(raw?.skipWeekdays) ? [...new Set(raw.skipWeekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b) : [];
  const dates = Array.isArray(raw?.skipDates) ? raw.skipDates.filter((r) => r && realDate(r.from)).map((r) => ({ from: r.from, to: realDate(r.to) && r.to >= r.from ? r.to : r.from, label: typeof r.label === 'string' && r.label.trim() ? r.label.trim() : null })) : [];
  return { skipWeekdays: weekdays.length > 6 ? weekdays.slice(0, 6) : weekdays, skipDates: dates };
}

/** Turn one weekday on or off; refuses to leave the whole week off. */
export function toggleWeekday(calendar, day) {
  const current = normalizeCalendar(calendar);
  const on = current.skipWeekdays.includes(day);
  const skipWeekdays = on ? current.skipWeekdays.filter((d) => d !== day) : [...current.skipWeekdays, day].sort((a, b) => a - b);
  if (skipWeekdays.length > 6) throw new Error('Keep at least one working day in the week.');
  return { ...current, skipWeekdays };
}

/** Add a range (from, to optional, label optional); throws a plain-language error. */
export function addRange(calendar, { from, to, label }) {
  const current = normalizeCalendar(calendar);
  if (!realDate(from)) throw new Error('Pick the first day off.');
  const end = to ? to : from;
  if (!realDate(end)) throw new Error('Pick the last day off, or leave it empty for a single day.');
  if (end < from) throw new Error('The last day off must be on or after the first.');
  if ((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 > 366) throw new Error('A period off can last a year at most.');
  if (current.skipDates.length >= MAX_RANGES) throw new Error(`At most ${MAX_RANGES} periods: remove past ones first.`);
  const entry = { from, to: end, label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : null };
  const skipDates = [...current.skipDates, entry].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { ...current, skipDates };
}

export function removeRange(calendar, index) {
  const current = normalizeCalendar(calendar);
  return { ...current, skipDates: current.skipDates.filter((_, i) => i !== index) };
}

/** Periods that ended before `today` (YYYY-MM-DD), to offer clearing them. */
export const pastRanges = (calendar, today) => normalizeCalendar(calendar).skipDates.filter((r) => r.to < today).length;

function weekdayWords(days) {
  if (!days.length) return null;
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'weekends';
  return WEEKDAYS.filter((w) => days.includes(w.day)).map((w) => `${w.long}s`).join(', ');
}

/** One sentence: what the forecast leaves out, or null when nothing is. */
export function calendarSummary(calendar) {
  const c = normalizeCalendar(calendar);
  const parts = [weekdayWords(c.skipWeekdays), c.skipDates.length ? plural(c.skipDates.length, 'period off', 'periods off') : null].filter(Boolean);
  return parts.length ? `Leaves out ${parts.join(' and ')}` : null;
}

/** "24 Dec 2026 to 2 Jan 2027" or a single day. */
export function rangeText(range) {
  const fmt = (d) => fmtDate(`${d}T12:00:00`);
  return range.to && range.to !== range.from ? `${fmt(range.from)} to ${fmt(range.to)}` : fmt(range.from);
}

/** Today on this computer, YYYY-MM-DD. */
export function localDay(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

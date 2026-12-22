// View model of the before/after comparison (core/transcripts/like-for-like.mjs through GET /api/quality
// `baseline.likeForLike` and `starts`). Pure functions, no DOM; test/hub-quality-compare.test.mjs pins them.
//
// One reading per tool, in words first: cheaper, dearer, no clear change, or too few sessions to compare.
import { fmtUnit, fmtInt, fmt1, plural, unitMeta, harnessLabel } from './format.mjs';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const whole = (ratio) => `${Math.abs(Math.round(ratio * 100))}%`;

export const SIZE_LABEL = {
  short: { label: 'Short', hint: '1 to 3 requests' },
  medium: { label: 'Medium', hint: '4 to 10 requests' },
  long: { label: 'Long', hint: '11 requests or more' },
  unsized: { label: 'Size unknown', hint: 'no session log to count requests' },
};

const side = (ratio) => (Math.round(ratio * 100) === 0 ? 'the same' : `${whole(ratio)} ${ratio < 0 ? 'lower' : 'higher'}`);

/** "between 25% lower and 48% higher": the interval in words. */
export function rangeWords(low, high) {
  if (num(low) === null || num(high) === null) return null;
  const [a, b] = [Math.round(low * 100), Math.round(high * 100)];
  if (a === b) return side(low);
  if (a < 0 && b < 0) return `${whole(high)} to ${whole(low)} lower`;
  if (a > 0 && b > 0) return `${whole(low)} to ${whole(high)} higher`;
  return `between ${side(low)} and ${side(high)}`;
}

/** One tool's reading: { word, tone, title, text } from `likeForLike.units[unit]`. */
export function readUnit(entry, { min = 5, target = -0.3 } = {}) {
  if (!entry || entry.status !== 'compared') {
    const b = entry ? entry.before.sessions : 0;
    const a = entry ? entry.after.sessions : 0;
    const text = b < min || a < min
      ? `Comparing takes at least ${min} sessions on each side; there ${b === 1 ? 'is' : 'are'} ${b} before and ${a} after. Any percentage from so few would mean nothing.`
      : `There are ${b} sessions before and ${a} after, but too few of a similar size: long sessions on one side, short ones on the other.`;
    return { state: 'few', word: 'Not enough data', tone: 'neutral', title: 'Too few sessions to compare', text };
  }
  const range = rangeWords(entry.low, entry.high);
  if (entry.direction === 'unclear') {
    return { state: 'unclear', word: 'No clear change', tone: 'neutral', title: 'No clear change', text: `For sessions of the same size, the real change is probably ${range}. That holds both a drop and a rise, so nothing is proven yet.` };
  }
  const lower = entry.direction === 'lower';
  const reached = entry.pct <= target + 1e-9;
  return {
    state: entry.direction,
    word: lower ? 'Cheaper' : 'Dearer',
    tone: lower ? 'ok' : 'warn',
    title: `About ${whole(entry.pct)} ${lower ? 'cheaper' : 'dearer'}`,
    text: `For sessions of the same size, the real change is probably ${range}.${lower && !reached ? ` A real drop, short of the ${whole(target)} goal.` : ''}`,
  };
}

// The plain average, when it tells another story than the like-for-like reading, and why.
function averageNote(entry) {
  const before = num(entry.before.average); const after = num(entry.after.average);
  if (entry.status !== 'compared' || !before || after === null) return null;
  const avg = (after - before) / before;
  if (Math.abs(avg - entry.pct) < 0.05) return null;
  const heavy = [['before', num(entry.before.topShare)], ['after', num(entry.after.topShare)]].filter(([, share]) => share !== null && share >= 0.2).sort((a, b) => b[1] - a[1])[0];
  return `The plain average says ${side(avg)}. ${heavy ? `One session alone made ${whole(heavy[1])} of everything spent ${heavy[0]}, and it moves an average by itself.` : 'It mixes long and short sessions, and the mix changed.'}`;
}

function measures(entry, unit) {
  const cost = (v) => (num(v) === null ? '–' : fmtUnit(unit, v));
  const count = (v) => (num(v) === null ? '–' : v >= 1000 ? fmtInt(v) : fmt1(v));
  const rows = [
    ['typical', 'A typical session', 'Half cost less, half cost more.', cost],
    ['perRequest', 'A typical request', 'Cost of a session divided by what you asked in it.', cost],
    ['average', 'Average session', 'Pulled up by the heaviest sessions.', cost],
    ['requests', 'Requests in a session', 'Whether you worked in longer or shorter sessions.', count],
    ['dispatches', 'Hand-offs per session', 'How often work went to another agent.', count],
    ['inputTokens', 'Text sent per session', 'Tokens; most of them read again from the cache.', count],
    ['outputTokens', 'Text written per session', 'Tokens the model wrote.', count],
  ];
  return rows.filter(([key]) => num(entry.before[key]) !== null || num(entry.after[key]) !== null)
    .map(([key, label, hint, format]) => ({ id: key, label, hint, before: format(entry.before[key]), after: format(entry.after[key]) }));
}

/** Weeks as bars: height against the dearest week, `side` before/after the start day, `mixed` when it falls inside. */
function weekBars(entry, split) {
  const weeks = entry.weeks || [];
  const max = Math.max(0, ...weeks.map((w) => num(w.perRequest) ?? 0));
  if (weeks.length < 2 || !(max > 0)) return [];
  return weeks.map((w) => {
    const end = new Date(Date.parse(`${w.week}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10);
    return {
      week: w.week, sessions: w.sessions, value: num(w.perRequest), share: num(w.perRequest) === null ? 0 : w.perRequest / max,
      thin: w.sessions > 0 && w.sessions < 3,
      side: !split || end < split ? 'before' : w.week >= split ? 'after' : 'mixed',
    };
  });
}

/**
 * compareModel(quality) -> { tools[], checks, early, windows } | null without a like-for-like report
 * (none yet, or one an older Cairn wrote: the screen then asks to compare again).
 */
export function compareModel(q) {
  const b = q && q.baseline;
  const like = b && b.likeForLike;
  if (!like || !like.units) return null;
  const min = like.minSessions || 5;
  const target = (b.gates && b.gates.g1 && num(b.gates.g1.target)) ?? -0.3;
  const split = b.windows && b.windows.after ? b.windows.after.from : null;
  const tools = Object.entries(like.units).map(([unit, entry]) => ({
    unit, meta: unitMeta(unit), target,
    tool: (entry.tools || []).map(harnessLabel).join(', ') || unitMeta(unit).name,
    ...readUnit(entry, { min, target }),
    pct: num(entry.pct), low: num(entry.low), high: num(entry.high),
    counts: { before: entry.before.sessions, after: entry.after.sessions },
    compared: entry.compared,
    leftOut: entry.before.sessions + entry.after.sessions - entry.compared.before - entry.compared.after,
    average: averageNote(entry),
    bands: (entry.bands || []).map((x) => ({ ...SIZE_LABEL[x.id], id: x.id, used: x.used, before: x.before, after: x.after })),
    measures: measures(entry, unit),
    weeks: weekBars(entry, split),
  })).sort((x, y) => Number(x.state === 'few') - Number(y.state === 'few') || (y.counts.before + y.counts.after) - (x.counts.before + x.counts.after));
  const g2 = (b.gates && b.gates.g2) || {};
  const led = like.coordinatorLed && like.coordinatorLed.before;
  return {
    tools, split, windows: b.windows || null, generatedAt: b.generatedAt || null,
    checks: num(g2.beforePassRate) !== null && num(g2.afterPassRate) !== null ? { before: g2.beforePassRate, after: g2.afterPassRate, unclear: !!g2.unclear, verdict: g2.verdict } : null,
    // The before window already holds sessions led by the coordinator: it is not really "before".
    early: led && led.coordinator > 0 ? { coordinator: led.coordinator, sessions: led.sessions } : null,
  };
}

/* ---------- Choosing the day ---------- */

/** Sessions on each side of the windows, by tool: [{ tool, label, before, after, enough }], most sessions first. */
export function sideCounts(starts, windows, min = 5) {
  if (!starts || !windows || !windows.valid) return null;
  const tools = new Map();
  const add = (day, key) => {
    for (const [tool, n] of Object.entries(day.tools || {})) {
      const row = tools.get(tool) || { tool, label: harnessLabel(tool), before: 0, after: 0 };
      row[key] += n;
      tools.set(tool, row);
    }
  };
  for (const day of starts.days || []) {
    if (day.day >= windows.before.from && day.day <= windows.before.to) add(day, 'before');
    else if (day.day >= windows.after.from && day.day <= windows.after.to) add(day, 'after');
  }
  return [...tools.values()].map((row) => ({ ...row, enough: row.before >= min && row.after >= min })).sort((a, b) => (b.before + b.after) - (a.before + a.after));
}

/** What the session record says about the start day: { day, before (sessions in the record before it), text } | null. */
export function startHint(starts) {
  if (!starts || !starts.firstCoordinator) return null;
  const day = starts.firstCoordinator;
  const before = (starts.days || []).filter((d) => d.day < day).reduce((s, d) => s + Object.values(d.tools || {}).reduce((x, n) => x + n, 0), 0);
  return { day, before, text: before
    ? `Your record shows the coordinator leading a session for the first time that day, after ${plural(before, 'session')} without it.`
    : 'Every session on record is from that day or later, so there is no “before” left to compare with. The week by week view still shows where the cost is going.' };
}

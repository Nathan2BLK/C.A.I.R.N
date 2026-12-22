// Before/after on comparable sessions. An average over all sessions follows what kind of work was done, not
// what Cairn changed: one very long session can make 40 % of a window's credits, and a tool with one session
// before and forty after shows any percentage at all. So the comparison:
//
//  - stays inside one unit (one tool): tokens, hand-offs and credits are never averaged across tools;
//  - compares sessions of a similar size, by the number of requests the person typed (SIZE_BANDS), and leaves
//    out a size that one of the two windows hardly holds;
//  - uses the median session of each size, so one giant session does not decide;
//  - says how sure it is: a 90 % interval from resampling the sessions (seeded: the same input gives the same
//    output). A change whose interval holds both answers is "unclear", not a result.
//
// Pure functions over counts and ids: no message text comes in or goes out.

export const SIZE_BANDS = Object.freeze([
  { id: 'short', min: 1, max: 3 },
  { id: 'medium', min: 4, max: 10 },
  { id: 'long', min: 11, max: null },
]);
// Sessions without a readable session log have no request count: compared among themselves.
export const UNSIZED = 'unsized';
// A size with fewer sessions than this on one side says nothing about that size.
export const MIN_PER_BAND = 3;
export const RESAMPLES = 1000;
const INTERVAL = [0.05, 0.95];
const WEEK = 7 * 86400000;

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Requests the person typed (automatic and copied turns left out); null without a session log. */
export function requestsOf(transcript) {
  if (!transcript?.turns) return null;
  const typed = transcript.turns.filter((turn) => !turn.duplicate && turn.origin === 'user').length;
  return typed || null;
}

export function sizeBand(requests) {
  if (!(requests > 0)) return UNSIZED;
  return SIZE_BANDS.find((band) => requests >= band.min && (band.max === null || requests <= band.max)).id;
}

// A small seeded generator (mulberry32): the report must not change when nothing changed.
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

// The change over the sizes: each size's median ratio, weighted by how many sessions back it on both sides.
function combined(bands) {
  let sum = 0;
  let weights = 0;
  for (const { before, after } of bands) {
    const weight = (before.length * after.length) / (before.length + after.length);
    sum += weight * Math.log(median(after) / median(before));
    weights += weight;
  }
  return Math.exp(sum / weights) - 1;
}

function interval(bands) {
  const random = generator(20261222);
  const draw = (values) => values.map(() => values[Math.floor(random() * values.length)]);
  const changes = [];
  for (let index = 0; index < RESAMPLES; index += 1) changes.push(combined(bands.map(({ before, after }) => ({ before: draw(before), after: draw(after) }))));
  changes.sort((a, b) => a - b);
  return INTERVAL.map((share) => changes[Math.round(share * (changes.length - 1))]);
}

const round = (value, digits = 4) => (value === null ? null : Number(value.toFixed(digits)));

function sideOf(sessions) {
  const costs = sessions.map(({ cost }) => cost);
  const total = costs.reduce((sum, value) => sum + value, 0);
  const sized = sessions.filter(({ requests }) => requests > 0);
  const average = (field) => {
    const known = sessions.map((session) => session[field]).filter((value) => value !== null);
    return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
  };
  return {
    sessions: sessions.length,
    typical: median(costs),
    average: costs.length ? total / costs.length : null,
    perRequest: median(sized.map(({ cost, requests }) => cost / requests)),
    requests: median(sized.map(({ requests }) => requests)),
    // Share of the window's credits made by its heaviest session: why the average can move on its own.
    topShare: total > 0 ? round(Math.max(...costs) / total) : null,
    inputTokens: average('input'),
    outputTokens: average('output'),
    dispatches: average('dispatches'),
  };
}

/** The part of a window's sessions that used `unit`: [{ tool, cost, requests, input, output, dispatches, start }]. */
export function sessionsOf(entries, unit) {
  const out = [];
  for (const entry of entries) {
    const rows = entry.rows.filter((row) => row.unit === unit);
    const cost = rows.reduce((sum, row) => sum + (Number(row.cost_native) || 0), 0);
    if (!(cost > 0)) continue;
    const sum = (field) => rows.reduce((total, row) => total + (Number(row[field]) || 0), 0);
    const tokens = sum('input_tokens') + sum('output_tokens') > 0;
    out.push({
      tool: entry.tool,
      cost,
      requests: requestsOf(entry.transcript),
      // Rows without any token count did not record them: unknown, not zero.
      input: tokens ? sum('input_tokens') : null,
      output: tokens ? sum('output_tokens') : null,
      dispatches: entry.transcript ? entry.transcript.dispatches.filter((dispatch) => !entry.transcript.turns[dispatch.userIndex]?.duplicate).length : null,
      start: entry.start,
    });
  }
  return out;
}

/**
 * One unit compared: { tools, before, after, bands, compared, status, pct, low, high, direction }.
 * status: `compared`, or `few` when the windows hold fewer than `minSessions` sessions, or fewer of similar sizes.
 * direction: `lower` or `higher` when the whole interval is on that side of zero, else `unclear`.
 */
export function compareUnit(before, after, { minSessions }) {
  const ids = [...SIZE_BANDS.map(({ id }) => id), UNSIZED];
  const groups = ids.map((id) => ({
    id,
    before: before.filter(({ requests }) => sizeBand(requests) === id).map(({ cost }) => cost),
    after: after.filter(({ requests }) => sizeBand(requests) === id).map(({ cost }) => cost),
  })).filter((group) => group.before.length + group.after.length > 0);
  const usable = groups.filter((group) => group.before.length >= MIN_PER_BAND && group.after.length >= MIN_PER_BAND);
  const compared = {
    before: usable.reduce((sum, group) => sum + group.before.length, 0),
    after: usable.reduce((sum, group) => sum + group.after.length, 0),
  };
  const result = {
    tools: [...new Set([...before, ...after].map(({ tool }) => tool))].sort(),
    before: sideOf(before),
    after: sideOf(after),
    bands: groups.map((group) => ({
      id: group.id,
      before: { sessions: group.before.length, typical: median(group.before) },
      after: { sessions: group.after.length, typical: median(group.after) },
      used: usable.includes(group),
    })),
    compared,
    status: 'few',
    pct: null, low: null, high: null, direction: null,
  };
  if (before.length < minSessions || after.length < minSessions || compared.before < minSessions || compared.after < minSessions) return result;
  const [low, high] = interval(usable);
  return {
    ...result,
    status: 'compared',
    pct: round(combined(usable)),
    low: round(low),
    high: round(high),
    direction: high < 0 ? 'lower' : low > 0 ? 'higher' : 'unclear',
  };
}

/**
 * The verdict against a target drop (a negative ratio): `met` when the change reaches it and is surely a drop,
 * `not met` when even the best end of the interval misses it, else `unclear`.
 */
export function judge({ pct, low, high }, target, epsilon = 1e-9) {
  if (pct <= target + epsilon && high < 0) return 'met';
  if (low > target + epsilon) return 'not met';
  return 'unclear';
}

// Monday (UTC) of the week a date falls in, as YYYY-MM-DD.
function weekOf(date) {
  const day = Math.floor(date.getTime() / 86400000);
  return new Date((day - ((day + 3) % 7)) * 86400000).toISOString().slice(0, 10);
}

/** Median credits per request, week by week: the same reading whatever day the two windows are cut at. */
export function weeklyCost(sessions) {
  const weeks = new Map();
  for (const session of sessions) {
    if (!(session.requests > 0) || !session.start) continue;
    const week = weekOf(session.start);
    weeks.set(week, [...(weeks.get(week) ?? []), session.cost / session.requests]);
  }
  const names = [...weeks.keys()].sort();
  if (names.length === 0) return [];
  const out = [];
  for (let time = Date.parse(names[0]); time <= Date.parse(names.at(-1)); time += WEEK) {
    const week = new Date(time).toISOString().slice(0, 10);
    const values = weeks.get(week) ?? [];
    out.push({ week, sessions: values.length, perRequest: median(values) });
  }
  return out;
}

// Sessions the coordinator led: in the before window they mean the team was already in use there.
export function ledByCoordinator(entries) {
  const known = entries.filter(({ transcript }) => transcript);
  return { sessions: known.length, coordinator: known.filter(({ transcript }) => /(^|[:/-])coordinator$/.test(String(transcript.agent ?? ''))).length };
}

/** Everything the before/after screen reads, per unit. */
export function likeForLike(beforeEntries, afterEntries, { minSessions }) {
  const names = new Set([...beforeEntries, ...afterEntries].flatMap(({ rows }) => rows.map(({ unit }) => unit)));
  const units = {};
  for (const unit of [...names].sort()) {
    const before = sessionsOf(beforeEntries, unit);
    const after = sessionsOf(afterEntries, unit);
    if (before.length + after.length === 0) continue;
    units[unit] = { ...compareUnit(before, after, { minSessions }), weeks: weeklyCost([...before, ...after]) };
  }
  return { minSessions, minPerSize: MIN_PER_BAND, sizes: SIZE_BANDS, units, coordinatorLed: { before: ledByCoordinator(beforeEntries), after: ledByCoordinator(afterEntries) } };
}

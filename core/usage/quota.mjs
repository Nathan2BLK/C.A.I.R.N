// Quota per tool for the Usage screen: used, limit, reset, pace and end-of-cycle projection.
// Copilot and Kiro credits are different units and are never added together.
//   Copilot: limit and reset from GitHub when the user opted in (github-quota.mjs), else as entered
//            by the user (hub settings usage.copilot); used from the ledger (session-store.db rows).
//   Kiro:    limit, used, reset and overage rate from Kiro's own state.vscdb (exact when Kiro last
//            refreshed its limits), plus session credits recorded since then.
import { existsSync } from 'node:fs';
import { readSqlite } from './sqlite.mjs';
import { rowTime } from './ledger.mjs';
import { parseJson } from '../fs/json.mjs';

const DAY = 86400000;
export const ORANGE_AT = 0.8;
export const RED_AT = 1;

const round = (value, digits = 6) => (value === null || value === undefined ? null : Math.round(value * 10 ** digits) / 10 ** digits);
const daysIn = (year, month) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
// A reset on `day` of a month (clamped to short months), at `timeMs` past 00:00 UTC (a reset keeps its time of day).
const resetOn = (year, month, day, timeMs = 0) => new Date(Date.UTC(year, month, Math.min(day, daysIn(year, month))) + timeMs);
// The first days of a cycle give a pace that swings a lot: no orange or red from the projection alone.
export const LOW_CONFIDENCE_DAYS = 2;

/** The monthly cycle containing `now` when the quota resets on `resetDay` (00:00 UTC; clamped to short months). */
export function monthlyCycle(now, resetDay = 1) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  let start = resetOn(year, month, resetDay);
  if (start > now) start = resetOn(year, month - 1, resetDay);
  return { start, end: resetOn(start.getUTCFullYear(), start.getUTCMonth() + 1, resetDay) };
}

/** The cycle that ends at a known reset (a month long, same time of day). */
export function cycleEndingAt(reset) {
  const end = new Date(reset);
  const timeMs = end.getTime() - Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  return { start: resetOn(end.getUTCFullYear(), end.getUTCMonth() - 1, end.getUTCDate(), timeMs), end };
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** True when the calendar has days to leave out of the forecast. */
export const hasSkippedDays = (calendar) => Boolean(calendar && ((calendar.skipWeekdays?.length ?? 0) > 0 || (calendar.skipDates?.length ?? 0) > 0));

/** Whether the local day `date` (YYYY-MM-DD; weekday from it) is left out by the calendar. */
export function isSkippedDay(date, calendar) {
  if (!calendar) return false;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (calendar.skipWeekdays?.includes(weekday)) return true;
  return (calendar.skipDates ?? []).some((range) => range.from <= date && date <= (range.to ?? range.from));
}

/**
 * Days between `from` and `to` (Dates or ms) that count for the forecast: each local day (shifted by
 * `tzOffsetMinutes` from UTC) counts for the part of it inside the span, unless the calendar leaves it
 * out. Returns { active, skipped } in days (fractions at the ends).
 */
export function countDays(from, to, calendar, tzOffsetMinutes = 0) {
  const offset = tzOffsetMinutes * 60000;
  let t = Number(from);
  const end = Number(to);
  let active = 0;
  let skipped = 0;
  for (let guard = 0; t < end && guard < 1000; guard += 1) {
    const dayStart = Math.floor((t + offset) / DAY) * DAY - offset;
    const next = Math.min(dayStart + DAY, end);
    if (isSkippedDay(isoDay(dayStart + offset), calendar)) skipped += (next - t) / DAY;
    else active += (next - t) / DAY;
    t = next;
  }
  return { active, skipped };
}

/**
 * Pace (credits per day since the cycle started; at least one day, so the first hours do not
 * explode it) and the projection to the end of the cycle at that pace. Level from the projection:
 * ok up to 80 %, orange above 80 %, red above 100 % (or already over). Without a limit: no %.
 * During the first LOW_CONFIDENCE_DAYS of a cycle the level is 'early' (lowConfidence), unless use
 * is already over the limit (red: a fact, not a projection).
 */
export function projectQuota({ used, limit, start, end, now, calendar = null, tzOffsetMinutes = 0 }) {
  const daysLeft = Math.max((end - now) / DAY, 0);
  // Days you said you do not work (weekends, holidays) count neither in the pace nor in the days left:
  // the pace is per working day and only working days ahead add to the projection.
  const skipping = hasSkippedDays(calendar);
  const past = skipping ? countDays(start, now, calendar, tzOffsetMinutes) : { active: (now - start) / DAY, skipped: 0 };
  const ahead = skipping ? countDays(now, end, calendar, tzOffsetMinutes) : { active: daysLeft, skipped: 0 };
  const elapsedRaw = past.active;
  const lowConfidence = elapsedRaw < LOW_CONFIDENCE_DAYS;
  const elapsed = Math.max(elapsedRaw, 1);
  const pacePerDay = used / elapsed;
  const projection = used + pacePerDay * Math.max(ahead.active, 0);
  const pct = limit ? used / limit : null;
  const projectionPct = limit ? projection / limit : null;
  const level = !limit ? 'unknown' : pct > RED_AT ? 'red' : lowConfidence ? 'early' : projectionPct > RED_AT ? 'red' : projectionPct > ORANGE_AT ? 'orange' : 'ok';
  return { lowConfidence, pacePerDay: round(pacePerDay, 4), projection: round(projection, 4), pct: round(pct, 4), projectionPct: round(projectionPct, 4), level, daysLeft: round(daysLeft, 2),
    workdays: skipping ? { elapsed: round(past.active, 2), left: round(ahead.active, 2), skippedLeft: round(ahead.skipped, 2), skippedElapsed: round(past.skipped, 2) } : null,
    // The forecast counting every day, so the UI can show what leaving days out changed (null without a calendar).
    everyDay: skipping ? everyDayProjection({ used, limit, start, end, now }) : null };
}

function everyDayProjection({ used, limit, start, end, now }) {
  const elapsed = Math.max((now - start) / DAY, 1);
  const projection = used + (used / elapsed) * Math.max((end - now) / DAY, 0);
  return { projection: round(projection, 4), projectionPct: limit ? round(projection / limit, 4) : null };
}

/** Kiro's usage state from state.vscdb (key kiro.kiroAgent): null when absent, { error } when unreadable. Numbers and dates only. */
export function readKiroState(path) {
  if (!path || !existsSync(path)) return null;
  const { result } = readSqlite(path, (database) => database.prepare("SELECT value FROM ItemTable WHERE key = 'kiro.kiroAgent'").get());
  if (!result) return null;
  let parsed;
  try {
    parsed = parseJson(typeof result.value === 'string' ? result.value : Buffer.from(result.value).toString('utf8'));
  } catch {
    return { error: 'unreadable: kiro.kiroAgent is not valid JSON' };
  }
  const state = parsed['kiro.resourceNotifications.usageState'] ?? parsed.kiro?.resourceNotifications?.usageState;
  const breakdown = (state?.usageBreakdowns ?? []).find((item) => item?.type === 'CREDIT') ?? state?.usageBreakdowns?.[0];
  if (!breakdown || typeof breakdown.currentUsage !== 'number') return null;
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  return {
    used: breakdown.currentUsage,
    limit: num(breakdown.usageLimit),
    percentageUsed: num(breakdown.percentageUsed),
    reset: typeof breakdown.resetDate === 'string' && Number.isFinite(new Date(breakdown.resetDate).getTime()) ? new Date(breakdown.resetDate).toISOString() : null,
    overageRate: num(breakdown.overageRate),
    overageCap: num(breakdown.overageCap),
    currentOverages: num(breakdown.currentOverages),
    currency: typeof breakdown.currency?.code === 'string' && /^[A-Z]{3}$/.test(breakdown.currency.code) ? breakdown.currency.code : null,
    fetchedAt: Number.isFinite(state.timestamp) ? new Date(state.timestamp).toISOString() : null,
  };
}

const credits = (row) => (row.unit === 'nano_aiu' ? (Number(row.cost_native) || 0) / 1e9 : Number(row.cost_native) || 0);
const sum = (rows) => rows.reduce((total, row) => total + credits(row), 0);
const latest = (rows) => rows.reduce((last, row) => (!last || row.ts > last ? row.ts : last), null);

function money(rate, used, projection) {
  if (!rate) return null;
  return { currency: rate.currency, perCredit: rate.amount, used: round(used * rate.amount, 2), projection: round(projection * rate.amount, 2) };
}

function block(base, { used, limit, start, end, now, rate, calendar = null, tzOffsetMinutes = 0 }) {
  const projection = projectQuota({ used, limit, start, end, now, calendar, tzOffsetMinutes });
  return {
    ...base,
    unit: 'credit',
    available: true,
    used: round(used, 4),
    limit: limit ?? null,
    needsQuota: !limit,
    cycleStart: start.toISOString(),
    reset: end.toISOString(),
    ...projection,
    rate: rate ?? null,
    money: money(rate, used, projection.projection),
  };
}

function copilotQuota({ rows, now, usage, github, ledgerUpdated, tz = 0 }) {
  const copilotRows = rows.filter((row) => row.tool === 'copilot' && row.unit === 'nano_aiu');
  const settings = usage.copilot;
  const access = {
    enabled: settings.github.enabled,
    grantedAt: settings.github.grantedAt,
    undocumented: true,
    autoRefreshMinutes: 15,
    lastAttempt: github?.lastAttempt ?? null,
    lastSuccessAt: github?.lastSuccess?.at ?? null,
  };
  const notes = [];
  const fetched = settings.github.enabled ? github?.lastSuccess : null;
  const expired = fetched?.quota.reset && new Date(fetched.quota.reset) <= now;
  const success = expired ? null : fetched;
  if (expired) {
    notes.push(`GitHub quota snapshot stale: it was for the cycle that reset on ${fetched.quota.reset}; ${settings.entitlement ? 'using the values you entered until a refresh works' : 'no quota entered; showing pace only until a refresh works'}`);
  }
  if (success && success.quota.entitlement && success.quota.reset && !success.quota.unlimited) {
    const { start, end } = cycleEndingAt(success.quota.reset);
    const recentRows = copilotRows.filter((row) => row.ts > success.at && rowTime(row) >= start.getTime() && rowTime(row) <= now.getTime());
    const recent = sum(recentRows);
    notes.push('GitHub counts every machine but lags by a few minutes; credits recorded on this laptop since the fetch are added, so the total is a lower bound for that gap');
    if (access.lastAttempt && !access.lastAttempt.ok) notes.push(`the last refresh failed (${access.lastAttempt.error}); showing the quota fetched ${success.at}`);
    return block({
      tool: 'copilot', label: 'GitHub Copilot',
      usedReported: round(success.quota.used, 4),
      recent: { credits: round(recent, 4), since: success.at },
      source: { used: 'github+ledger', limit: 'github', reset: 'github' },
      freshness: { asOf: latest(recentRows) ?? success.at, fetchedAt: success.at, ledgerUpdated },
      plan: success.quota.plan,
      github: access,
      notes,
    }, { used: success.quota.used + recent, limit: success.quota.entitlement, start, end, now, rate: settings.rate, calendar: usage.calendar, tzOffsetMinutes: tz });
  }
  if (settings.github.enabled && !expired) {
    notes.push(success?.quota.unlimited ? 'GitHub reports an unlimited quota; no percentage applies'
      : `GitHub quota not available (${access.lastAttempt?.error ?? 'not fetched yet'}); using the values you entered`);
  }
  const { start, end } = monthlyCycle(now, settings.resetDay ?? 1);
  if (settings.resetDay === null) notes.push('reset day not entered: the calendar month is assumed (GitHub resets Copilot on the 1st, 00:00 UTC)');
  const cycleRows = copilotRows.filter((row) => rowTime(row) >= start.getTime() && rowTime(row) <= now.getTime());
  notes.push('used counts the Copilot calls recorded on this laptop (session-store.db); GitHub shows the same within minutes, plus any other machine');
  return block({
    tool: 'copilot', label: 'GitHub Copilot',
    usedReported: null,
    recent: null,
    source: { used: 'ledger', limit: settings.entitlement ? 'user-entered' : null, reset: settings.resetDay ? 'user-entered' : 'default' },
    freshness: { asOf: latest(cycleRows), fetchedAt: null, ledgerUpdated },
    plan: null,
    github: access,
    notes,
  }, { used: sum(cycleRows), limit: settings.entitlement, start, end, now, rate: settings.rate, calendar: usage.calendar, tzOffsetMinutes: tz });
}

function kiroQuota({ rows, now, usage, kiro: state, ledgerUpdated, tz = 0 }) {
  let kiro = state;
  const kiroRows = rows.filter((row) => row.tool === 'kiro');
  const notes = [];
  if (kiro?.error) {
    notes.push(`Kiro usage state ${kiro.error}; pace from session credits only, calendar month assumed`);
    kiro = null;
  } else if (kiro?.reset && new Date(kiro.reset) <= now) {
    notes.push(`Kiro quota snapshot stale: it was for the cycle that reset on ${kiro.reset}; open Kiro (usage panel) to refresh it. Pace from session credits of this cycle, calendar month assumed`);
    kiro = null;
  }
  if (kiro && kiro.reset) {
    const { start, end } = cycleEndingAt(kiro.reset);
    const recentRows = kiro.fetchedAt ? kiroRows.filter((row) => row.ts > kiro.fetchedAt && rowTime(row) >= start.getTime() && rowTime(row) <= now.getTime()) : [];
    const recent = sum(recentRows);
    const result = block({
      tool: 'kiro', label: 'Kiro',
      usedReported: kiro.used,
      recent: kiro.fetchedAt ? { credits: round(recent, 4), since: kiro.fetchedAt } : null,
      source: { used: 'kiro+ledger', limit: 'kiro', reset: 'kiro' },
      freshness: { asOf: latest(recentRows) ?? kiro.fetchedAt, fetchedAt: kiro.fetchedAt, ledgerUpdated },
      notes: ['Kiro updates its own count when it refreshes its limits (usage panel opened, reload); session credits recorded since then are added, so the total is a lower bound until Kiro refreshes'],
    }, { used: kiro.used + recent, limit: kiro.limit, start, end, now, rate: usage.kiro.rate, calendar: usage.calendar, tzOffsetMinutes: tz });
    const over = result.limit ? Math.max(0, result.projection - result.limit) : 0;
    result.overage = kiro.overageRate === null ? null : {
      perCredit: kiro.overageRate, currency: kiro.currency ?? 'USD', cap: kiro.overageCap, current: kiro.currentOverages,
      projectedCharge: round(over * kiro.overageRate, 2),
    };
    return result;
  }
  const { start, end } = monthlyCycle(now, 1);
  const cycleRows = kiroRows.filter((row) => rowTime(row) >= start.getTime() && rowTime(row) <= now.getTime());
  if (kiroRows.length === 0) return { tool: 'kiro', label: 'Kiro', available: false, reason: notes[0] ?? 'no Kiro usage state (state.vscdb) and no Kiro session credits on this laptop' };
  return block({
    tool: 'kiro', label: 'Kiro',
    usedReported: null,
    recent: null,
    source: { used: 'ledger', limit: null, reset: 'default' },
    freshness: { asOf: latest(cycleRows), fetchedAt: null, ledgerUpdated },
    overage: null,
    notes: notes.length ? notes : ['Kiro usage state not found (state.vscdb): pace from session credits only, calendar month assumed; open Kiro once to get its limit and reset date'],
  }, { used: sum(cycleRows), limit: null, start, end, now, rate: usage.kiro.rate, calendar: usage.calendar, tzOffsetMinutes: tz });
}

/** The `quota` block of GET /api/usage. */
export function quotaView({ rows, now, usage, kiro = null, github = null, ledgerUpdated = null, tzOffsetMinutes = -now.getTimezoneOffset() }) {
  const tz = tzOffsetMinutes;
  const calendar = usage.calendar ?? null;
  return {
    copilot: copilotQuota({ rows, now, usage, github, ledgerUpdated, tz }),
    kiro: kiroQuota({ rows, now, usage, kiro, ledgerUpdated, tz }),
    // Days left out of the forecast (Settings › Usage forecast), echoed so the cards can say so.
    calendar: hasSkippedDays(calendar) ? calendar : null,
    thresholds: { orange: ORANGE_AT, red: RED_AT },
    note: 'Copilot and Kiro credits are different units and are never added together',
  };
}

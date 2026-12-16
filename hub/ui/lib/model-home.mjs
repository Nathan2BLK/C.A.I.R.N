// Home view models: the fortnight trail, the credits meters, the waylog, the day line and the
// "since your last visit" digest. Pure functions, no DOM (test/hub-home-model.test.mjs).
// Inputs are GET /api/overview (through overviewModel), GET /api/usage?days=14 and GET /api/maintenance.
import { USAGE_SOURCE, listPhrase, TOOLS, recordIdentity, unitWord } from './model-tools.mjs';
import { fmtInt, fmtUnit, plural, fmtDate, clock as fmtClock } from './format.mjs';
import { unitLabel } from './model.mjs';

export const TRAIL_DAYS = 14;
const DAY_MS = 86400000;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const sourceOf = (harness) => USAGE_SOURCE[harness] || harness || 'other';

/**
 * trailDays(sessions, now) -> [{ day, date, sessions, bySource{}, isToday, isWeekend, index }] x 14, oldest first.
 * sessions: GET /api/usage `sessions[]` ({ harness, start }). Local calendar days, today last.
 */
export function trailDays(sessions = [], now = new Date(), n = TRAIL_DAYS) {
  const today = new Date(now); today.setHours(12, 0, 0, 0);
  const days = Array.from({ length: n }, (_, i) => {
    const d = new Date(today.getTime() - (n - 1 - i) * DAY_MS);
    return { day: ymd(d), date: d, sessions: 0, bySource: {}, isToday: i === n - 1, isWeekend: d.getDay() === 0 || d.getDay() === 6, index: i };
  });
  const byDay = new Map(days.map((d) => [d.day, d]));
  for (const s of sessions || []) {
    if (!s || !s.start) continue;
    const t = new Date(s.start);
    if (Number.isNaN(t.getTime())) continue;
    const slot = byDay.get(ymd(t));
    if (!slot) continue;
    slot.sessions += 1;
    const src = sourceOf(s.harness);
    slot.bySource[src] = (slot.bySource[src] || 0) + 1;
  }
  return days;
}

/**
 * trailGround(days, brain) -> { levels[], changed[], start, end, known, touched }
 * changed[i]: notes written or changed on day i (the trail's day card shows it).
 * The ground rises with the brain. With `brain.history` ([{ day, notes }]) the levels are real note counts;
 * otherwise each day rises by the notes written or changed that day (from `brain.recent[].updated`), ending
 * at today's count. `known` false: only the end count is real, so the start is not labelled.
 */
export function trailGround(days, brain = {}) {
  const notes = Number(brain && brain.notes) || 0;
  const history = Array.isArray(brain && brain.history) ? brain.history : null;
  if (history && history.length) {
    const map = new Map(history.map((h) => [h.day, Number(h.notes) || 0]));
    let last = null;
    const levels = days.map((d) => { if (map.has(d.day)) last = map.get(d.day); return last; });
    const first = levels.find((v) => v !== null) ?? notes;
    const filled = levels.map((v) => (v === null ? first : v));
    filled[filled.length - 1] = notes || filled[filled.length - 1];
    const changed = filled.map((v, i) => (i === 0 ? 0 : Math.max(0, v - filled[i - 1])));
    return { levels: filled, changed, start: filled[0], end: filled[filled.length - 1], known: true, touched: Math.max(0, filled[filled.length - 1] - filled[0]) };
  }
  const touchedByDay = new Map();
  for (const r of (brain && brain.recent) || []) {
    const day = String(r.updated || '').slice(0, 10);
    if (day) touchedByDay.set(day, (touchedByDay.get(day) || 0) + 1);
  }
  const inWindow = days.map((d) => touchedByDay.get(d.day) || 0);
  const touched = inWindow.reduce((s, v) => s + v, 0);
  let level = notes - touched;
  const levels = inWindow.map((v) => (level += v));
  return { levels, changed: inWindow, start: notes - touched, end: notes, known: false, touched };
}

/** trailSummary(days) -> { total, activeDays, busiest: [day], busiestCount, today, quiet } for words and the chart's text alternative. */
export function trailSummary(days = []) {
  const total = days.reduce((s, d) => s + d.sessions, 0);
  const busiestCount = days.reduce((m, d) => Math.max(m, d.sessions), 0);
  return {
    total,
    activeDays: days.filter((d) => d.sessions > 0).length,
    busiestCount,
    busiest: busiestCount > 0 ? days.filter((d) => d.sessions === busiestCount) : [],
    today: days.length ? days[days.length - 1].sessions : 0,
    quiet: total === 0,
  };
}

/* ---------- Credits by tool: one meter per tool, each in its own unit, never summed ---------- */

/** Stable colour per tool: the fixed slot of the tool registry (lib/model-tools.mjs), the same on every screen. */
const seriesOf = (c) => c.series || recordIdentity(c.source).series;

const sumUnit = (rows, unit, from, to) => (rows || []).reduce((s, r) => {
  const day = String(r.key || '').slice(0, 10);
  return day >= from && day <= to ? s + (Number(r.cost && r.cost[unit]) || 0) : s;
}, 0);

// Without tool facts (an older server, or doctor has not run) the usage units still say which tools worked:
// each tool counts in its own unit (AIU = Copilot, Kiro credits = Kiro, tokens = Claude Code).
const UNIT_SOURCE = { nano_aiu: ['copilot', TOOLS.copilot.name], credit: ['kiro', TOOLS.kiro.name], token: ['claude-code', TOOLS['claude-code'].name] };
function creditsFromUnits(usage) {
  const units = (usage && usage.units) || {};
  return Object.entries(units).filter(([u]) => UNIT_SOURCE[u]).map(([u, v]) => ({
    source: UNIT_SOURCE[u][0], name: UNIT_SOURCE[u][1], unit: u, total: v.total, exact: !!v.exact,
    sessions: ((usage && usage.sessions) || []).filter((x) => sourceOf(x.harness) === UNIT_SOURCE[u][0]).length, measured: true,
  }));
}

/**
 * toolMeters(credits, usage, now) -> [{ source, name, series, kind, pct, projPct, figure, figureUnit, foot, tone, sessions, exact }]
 * credits: overviewModel().credits (present tools). usage: GET /api/usage?days=14 data (quota, byDay) or null.
 * Order: most sessions this week first; a tie (or no usage) keeps the name order. No tool is put first otherwise.
 * kind 'quota': % of the tool's own limit with the projection at reset. 'week': no limit known, this week
 * against last week in the tool's own unit. 'none': Cairn cannot read this tool yet.
 */
export function toolMeters(credits = [], usage = null, now = new Date()) {
  const list = [...(credits.length ? credits : creditsFromUnits(usage))].sort((a, b) => (b.sessions - a.sessions) || a.name.localeCompare(b.name));
  const quota = (usage && usage.quota) || {};
  const today = ymd(now);
  const weekStart = ymd(new Date(now.getTime() - 6 * DAY_MS));
  const prevEnd = ymd(new Date(now.getTime() - 7 * DAY_MS));
  const prevStart = ymd(new Date(now.getTime() - 13 * DAY_MS));
  return list.map((c) => {
    const base = { source: c.source, name: c.name, series: seriesOf(c), sessions: c.sessions, exact: c.exact };
    const q = quota[c.source];
    if (q && q.available !== false && typeof q.limit === 'number' && q.limit > 0 && typeof q.used === 'number') {
      const pct = q.used / q.limit;
      const projPct = typeof q.projectionPct === 'number' ? q.projectionPct : null;
      // Days left out in Settings › Usage forecast: the same forecast counting every day, shown beside it.
      const everyDay = q.workdays && q.everyDay && typeof q.everyDay.projectionPct === 'number' ? q.everyDay.projectionPct : null;
      const tone = q.level === 'red' ? 'error' : q.level === 'orange' ? 'warn' : null;
      const reset = q.reset ? fmtDate(q.reset, { weekday: 'long', day: 'numeric', month: 'short' }) : null;
      const early = q.level === 'early' || q.lowConfidence;
      return {
        ...base, kind: 'quota', pct: Math.min(pct, 1), projPct: projPct === null ? null : Math.min(projPct, 1.2), tone,
        figure: `${Math.round(pct * 100)}%`, figureUnit: `of ${fmtInt(q.limit)} ${unitWord(q.unit, c.source)} this cycle`,
        foot: [reset ? `Resets ${reset}.` : null, early ? 'Too early in the cycle for a pace.' : projPct !== null ? `At this pace you reach ${Math.round(projPct * 100)}%${everyDay !== null ? ` (${Math.round(everyDay * 100)}% counting every day)` : ''}.` : null].filter(Boolean).join(' '),
      };
    }
    if (!c.measured) return { ...base, kind: 'none', pct: null, projPct: null, figure: '–', figureUnit: '', tone: null, foot: `Cairn does not read ${c.name} usage yet.` };
    const unit = c.unit;
    // Day rows that carry this unit; without any, the overview's own 7-day total stands alone.
    const rows = usage && Array.isArray(usage.byDay) && usage.byDay.some((r) => r.cost && r.cost[unit] !== undefined) ? usage.byDay : null;
    const thisWeek = rows ? sumUnit(rows, unit, weekStart, today) : c.total;
    const lastWeek = rows ? sumUnit(rows, unit, prevStart, prevEnd) : null;
    const top = Math.max(thisWeek, lastWeek || 0) * 1.15 || 1;
    const label = unitLabel(unit);
    const foot = q && q.needsQuota ? `No limit known. Add it on Usage to see your pace.`
      : lastWeek === null ? 'Its own unit; no plan limit known.'
        : lastWeek === 0 ? 'Nothing the week before.'
          : `Last week ${fmtUnit(unit, lastWeek)} ${label}${thisWeek > lastWeek ? '; busier now' : thisWeek < lastWeek ? '; quieter now' : ''}.`;
    return {
      ...base, kind: 'week', pct: thisWeek / top, projPct: null, mark: lastWeek ? lastWeek / top : null, tone: null,
      figure: thisWeek ? fmtUnit(unit, thisWeek) : '0', figureUnit: `${label} in 7 days${c.exact || !thisWeek ? '' : ', estimated'}`,
      foot: thisWeek ? foot : lastWeek ? `No session in 7 days; ${fmtUnit(unit, lastWeek)} ${label} the week before.` : 'No session in the last two weeks.',
    };
  });
}

/* ---------- The waylog: today's routines as a trail, solid behind you, dashed ahead ---------- */

export const WAY_STATE = {
  done: { word: 'Done', kind: 'ok' },
  ok: { word: 'Done', kind: 'ok' },
  running: { word: 'Running', kind: 'info' },
  next: { word: 'Next', kind: 'needs' },
  scheduled: { word: 'Scheduled', kind: 'pending' },
  late: { word: 'Late', kind: 'check' },
  interrupted: { word: 'Stopped', kind: 'check' },
  failed: { word: 'Failed', kind: 'problem' },
  skipped: { word: 'Skipped', kind: 'pending' },
  paused: { word: 'Paused', kind: 'pending' },
};
const AHEAD = new Set(['next', 'scheduled', 'paused']);

/**
 * waylog({ automations, maintenance, now }) -> { source: 'routines'|'maintenance'|'none', rows[], off, done, total }
 * Routines recorded by the server (overview `automations`) come first. Without them (the server returns []
 * until routines are recorded) the waylog shows the maintenance jobs that are on: last run behind, next run ahead.
 * Row: { id, at (Date|null), time (string), name, runner, state, word, kind, remark, ahead, command, streak }.
 */
export function waylog({ automations = [], maintenance = null, now = new Date() } = {}) {
  const time = (v) => {
    if (!v) return { at: null, time: '' };
    if (!/T/.test(v)) return { at: null, time: String(v) };
    const at = new Date(v);
    const sameDay = ymd(at) === ymd(now);
    const clock = fmtClock(at);
    return { at, time: sameDay ? clock : `${fmtDate(at, { weekday: 'short' })} ${clock}` };
  };
  let rows = [];
  let source = 'none';
  let off = 0;
  if (Array.isArray(automations) && automations.length) {
    source = 'routines';
    rows = automations.map((r) => {
      const st = WAY_STATE[r.status] || { word: String(r.status || ''), kind: 'info' };
      return { id: r.id, ...time(r.time), name: r.name, runner: r.runner, state: r.status, word: st.word, kind: st.kind, remark: r.remark || '', ahead: AHEAD.has(r.status), command: r.command || null, streak: r.streak ?? null };
    });
  } else if (maintenance && Array.isArray(maintenance.jobs)) {
    const jobs = maintenance.jobs.filter((j) => j.managedBy !== 'app');
    off = jobs.filter((j) => !j.enabled).length;
    // What the routine drawer explains: what the job does, its last run, its next run, how often.
    const about = (j) => ({ detail: j.detail || '', everyHours: j.everyHours ?? null, lastRun: j.lastRun || null, lastStatus: j.lastStatus || null,
      summary: j.summary || null, error: j.error || null, nextRun: j.nextRun || null, enabled: !!j.enabled });
    for (const j of jobs.filter((x) => x.enabled)) {
      if (j.lastStatus === 'running') rows.push({ id: `${j.id}-now`, ...time(new Date(now).toISOString()), name: j.title, runner: 'laptop', state: 'running', word: WAY_STATE.running.word, kind: 'info', remark: 'Running now', ahead: false, command: null, job: j.id, about: about(j) });
      else if (j.lastRun) {
        const state = j.lastStatus === 'failed' ? 'failed' : j.lastStatus === 'interrupted' ? 'interrupted' : 'done';
        rows.push({ id: `${j.id}-last`, ...time(j.lastRun), name: j.title, runner: 'laptop', state, word: WAY_STATE[state].word, kind: WAY_STATE[state].kind, remark: state === 'failed' ? (j.error || 'See the job log in Settings') : (j.summary || ''), ahead: false, command: null, job: j.id, about: about(j) });
      }
      if (j.nextRun && j.lastStatus !== 'running') rows.push({ id: `${j.id}-next`, ...time(j.nextRun), name: j.title, runner: 'laptop', state: 'scheduled', word: WAY_STATE.scheduled.word, kind: 'pending', remark: `Every ${j.everyHours < 24 ? `${j.everyHours} h` : j.everyHours === 24 ? 'day' : `${j.everyHours / 24} days`}`, ahead: true, command: null, job: j.id, about: about(j) });
    }
    source = rows.length || off ? 'maintenance' : 'none';
    rows.sort((a, b) => (a.at && b.at ? a.at - b.at : 0));
  }
  // The first row ahead is "next" (blaze): what comes up on the trail.
  const firstAhead = rows.findIndex((r) => r.ahead && r.state !== 'paused');
  if (firstAhead >= 0 && rows[firstAhead].state !== 'next') rows[firstAhead] = { ...rows[firstAhead], state: 'next', word: WAY_STATE.next.word, kind: 'needs' };
  const done = rows.filter((r) => r.state === 'done' || r.state === 'ok').length;
  return { source, rows, off, done, total: rows.length };
}

/* ---------- The header: one plain line about the day ---------- */

/**
 * dayLine({ days, credits, brainTouchedToday, pending, now }) -> string. Plain words, no tool put first:
 * "2 sessions so far today, in Claude Code. 3 notes changed in your brain."
 */
export function dayLine({ days = [], toolNames = {}, brainTouchedToday = 0, now = new Date() } = {}) {
  const today = days.length ? days[days.length - 1] : null;
  const h = now.getHours();
  const parts = [];
  if (today && today.sessions > 0) {
    const tools = Object.keys(today.bySource).sort((a, b) => (today.bySource[b] - today.bySource[a]) || String(toolNames[a] || a).localeCompare(String(toolNames[b] || b)));
    parts.push(`${plural(today.sessions, 'session')} so far today${tools.length ? `, in ${listPhrase(tools.map((s) => toolNames[s] || s))}` : ''}.`);
  } else if (days.length) {
    const lastActive = [...days].reverse().find((d) => d.sessions > 0);
    parts.push(lastActive
      ? (h < 12 ? 'No session yet this morning.' : 'No session yet today.') + ` The last one was ${lastActive.index === days.length - 2 ? 'yesterday' : fmtDate(lastActive.date, { weekday: 'long' })}.`
      : 'No session recorded in the last two weeks.');
  }
  if (brainTouchedToday > 0) parts.push(`${plural(brainTouchedToday, 'note')} changed in your brain.`);
  return parts.join(' ');
}

/* ---------- Since your last visit ---------- */

/**
 * sinceLastVisit({ last, now, sessions, notes, proposals }) -> null | { since: Date, items: [{ n, label, route }] }
 * last: ISO of the previous visit (kept in this browser). Nothing under one hour, nothing when nothing happened.
 * sessions: usage sessions[] ({ start }); notes: brain recent[] ({ updated: YYYY-MM-DD }); proposals: [{ created, status }].
 */
export function sinceLastVisit({ last, now = new Date(), sessions = [], notes = [], proposals = [] } = {}) {
  if (!last) return null;
  const since = new Date(last);
  if (Number.isNaN(since.getTime()) || now - since < 3600000) return null;
  const after = (v) => { const t = new Date(v); return !Number.isNaN(t.getTime()) && t > since && t <= now; };
  const sinceDay = ymd(since);
  const nSessions = (sessions || []).filter((s) => s && after(s.start)).length;
  const nNotes = (notes || []).filter((n) => n && String(n.updated || '').slice(0, 10) > sinceDay).length;
  const nProposals = (proposals || []).filter((p) => p && p.status === 'proposed' && after(p.created)).length;
  const items = [
    nSessions ? { n: nSessions, label: nSessions === 1 ? 'session' : 'sessions', route: 'usage' } : null,
    nNotes ? { n: nNotes, label: nNotes === 1 ? 'note changed' : 'notes changed', route: 'brain' } : null,
    nProposals ? { n: nProposals, label: nProposals === 1 ? 'new improvement' : 'new improvements', route: 'improvements' } : null,
  ].filter(Boolean);
  return items.length ? { since, items } : null;
}

/** brainStrata(counts, labelOf) -> [{ key, label, value, share, series }] top 4 types, the rest as one "Other" layer. */
export function brainStrata(counts = {}, labelOf = (k) => k) {
  const entries = Object.entries(counts || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return [];
  const top = entries.slice(0, 4);
  const rest = entries.slice(4).reduce((s, [, v]) => s + v, 0);
  const max = Math.max(...top.map(([, v]) => v), rest);
  const rows = top.map(([k, v], i) => ({ key: k, label: labelOf(k), value: v, series: i + 1 }));
  if (rest) rows.push({ key: 'other', label: 'Everything else', value: rest, series: 0 });
  return rows.map((r) => ({ ...r, share: Math.max(0.12, r.value / max) }));
}

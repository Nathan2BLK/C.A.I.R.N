// View model for the Usage screen: GET /api/usage?days= (docs/hub/API.md), plus the ledger coverage
// evidence of the latest audit (GET /api/audit, cost check, rule ledger-stale). Pure functions, no DOM:
// test/hub-usage-quality.test.mjs pins them.
//
// Rules kept here so the screen cannot break them:
// - units are never added or converted; every value carries its unit and exact/estimated;
// - nano_aiu is shown as AIU (divided by 1e9, see lib/format.mjs); Kiro "credit" is exact too (read from Kiro's own usage records);
// - every server note is either turned into an alert or listed as-is in `notes` (nothing dropped silently).
// Unit and tool names live in format.mjs (shared with the audit findings); re-exported for this screen's callers.
import { fmtUnit, harnessLabel, unitMeta, toolUnitLabel, plural } from './format.mjs';
import { roleLabel } from './model-team.mjs';
import { toolSeries, USAGE_SOURCE, SOURCE_UNIT } from './model-tools.mjs';
import { agentCostRows } from './agent-cost.mjs';
import { calendarSummary } from './forecast-days.mjs';

export { harnessLabel, unitMeta, toolUnitLabel };

export const RANGES = [7, 30, 90];
export const LEDGER_STALE_MIN = 24 * 60; // API.md Freshness: the ledger is stale after one day

const DAY = 86400000;

const utcDay = (d) => new Date(d).toISOString().slice(0, 10);
const isWeekend = (ymd) => { const g = new Date(`${ymd}T12:00:00Z`).getUTCDay(); return g === 0 || g === 6; };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Unit order: exact units first (AIU), then by total rows, then by name. Stable across screens.
function orderUnits(units, rowsByUnit = {}) {
  return [...units].sort((a, b) => (unitMeta(b).exact - unitMeta(a).exact) || ((rowsByUnit[b] || 0) - (rowsByUnit[a] || 0)) || a.localeCompare(b));
}

/**
 * Fill the window day by day (the API omits days without rows), oldest first. The window is the
 * `days` UTC days ending today; any API day outside it is kept so nothing is dropped.
 */
export function dailySeries(byDay = [], days = 7, now = new Date()) {
  const map = new Map(byDay.map((d) => [d.key, d]));
  const keys = [];
  for (let i = days - 1; i >= 0; i -= 1) keys.push(utcDay(now.getTime() - i * DAY));
  for (const k of map.keys()) if (!keys.includes(k)) keys.push(k);
  keys.sort();
  return keys.map((day) => {
    const d = map.get(day);
    return { day, weekend: isWeekend(day), rows: d ? d.rows || 0 : 0, cost: d ? { ...(d.cost || {}) } : {}, recorded: !!d };
  });
}

// Per hand-off detail, grouped by agent: count, how many finished with a known outcome, total/average
// duration and tokens only across calls that actually carried them, and exact nano_aiu summed only
// over calls Copilot itself recorded it for (aiuCalls says how many of count that is, so a partial
// sum is never shown as the agent's full cost).
export function dispatchAggregate(calls = []) {
  const map = new Map();
  for (const call of calls) {
    const key = call.agent || '(unknown)';
    const e = map.get(key) || {
      agent: call.agent, label: call.agent ? roleLabel(call.agent) : 'Unknown', count: 0, ok: 0, failed: 0,
      timed: 0, durationMs: 0, tokenCalls: 0, tokens: 0, aiuCalls: 0, aiuNano: 0,
    };
    e.count += 1;
    if (call.ok === true) e.ok += 1;
    else if (call.ok === false) e.failed += 1;
    if (typeof call.durationMs === 'number') { e.timed += 1; e.durationMs += call.durationMs; }
    if (typeof call.tokens === 'number') { e.tokenCalls += 1; e.tokens += call.tokens; }
    if (typeof call.aiuNano === 'number') { e.aiuCalls += 1; e.aiuNano += call.aiuNano; }
    map.set(key, e);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function sessionModel(s, unitOrder) {
  const units = Object.keys(s.cost || {});
  const unit = unitOrder.find((u) => units.includes(u)) || units[0] || null;
  const value = unit ? num(s.cost[unit]) : null;
  const total = units.reduce((sum, u) => sum + (num(s.cost[u]) || 0), 0);
  const precision = s.precision || (units.every((u) => unitMeta(u).exact) ? 'exact' : 'estimated');
  const calls = (s.calls || []).map((c) => ({ ...c, agentLabel: c.agent ? roleLabel(c.agent) : null }));
  return {
    id: s.session || s.id,
    harness: s.harness,
    harnessLabel: harnessLabel(s.harness),
    start: s.start || s.started || null,
    last: s.lastActivity || null,
    agent: s.agent || null,
    droppedAgent: s.droppedAgent || null,
    // Kiro: a sub-agent's own session whose parent was not found (found ones are counted under the parent).
    subagent: Boolean(s.subagent),
    // One display name per agent everywhere (Team's): "docs-keeper" -> "Docs keeper".
    agentLabel: s.agent ? roleLabel(s.agent) : null,
    // The name the tool shows for the session (withSessionTitles); null when it has none or none was loaded.
    title: null,
    dispatches: num(s.dispatches),
    turns: num(s.turns),
    models: s.models || [],
    rows: s.rows ?? null,
    // false: no session log was read for it, so its agent is unknown (not "none picked").
    transcript: s.transcript !== false,
    cost: s.cost || {},
    unit,
    value,
    others: units.filter((u) => u !== unit).map((u) => ({ unit: u, value: s.cost[u] })),
    precision,
    exact: precision === 'exact',
    // No model call recorded: every unit totals 0 (Copilot shutdown totals of 0 also land here when the ledger has rows).
    zero: units.length === 0 || total === 0,
    summarized: s.agent !== null && s.agent !== undefined || s.dispatches !== null && s.dispatches !== undefined,
    calls,
    callsOmitted: num(s.callsOmitted) || 0,
    callsAgg: dispatchAggregate(calls),
  };
}

/**
 * Attach the names the tools show for the listed sessions (GET /api/usage/session-titles: { '<tool>:<id>': name }).
 * A session without a name keeps the display it had. The names are display text only: never sorted, exported or logged.
 */
export function withSessionTitles(sessions, titles) {
  if (!titles || typeof titles !== 'object') return sessions;
  return sessions.map((s) => {
    const title = titles[`${s.harness}:${s.id}`];
    return typeof title === 'string' && title.trim() ? { ...s, title } : s;
  });
}

/** Sort sessions. key: start | harness | agent | dispatches | turns | credits. Credits sort within a unit (exact first), never across units. */
export function sortSessions(list, key = 'credits', dir = 'desc', unitOrder = ['nano_aiu', 'credit']) {
  const mul = dir === 'asc' ? 1 : -1;
  const rank = (s) => { const i = unitOrder.indexOf(s.unit); return i < 0 ? unitOrder.length : i; };
  const nullLast = (a, b) => (a === null || a === undefined) - (b === null || b === undefined);
  const cmp = {
    start: (a, b) => String(a.start || '').localeCompare(String(b.start || '')) * mul,
    harness: (a, b) => a.harnessLabel.localeCompare(b.harnessLabel) * mul,
    agent: (a, b) => nullLast(a.agent, b.agent) || String(a.agent || '').localeCompare(String(b.agent || '')) * mul,
    dispatches: (a, b) => nullLast(a.dispatches, b.dispatches) || ((a.dispatches ?? 0) - (b.dispatches ?? 0)) * mul,
    turns: (a, b) => nullLast(a.turns, b.turns) || ((a.turns ?? 0) - (b.turns ?? 0)) * mul,
    credits: (a, b) => rank(a) - rank(b) || ((a.value ?? -1) - (b.value ?? -1)) * mul,
  }[key] || (() => 0);
  return [...list].sort((a, b) => cmp(a, b) || String(b.start || '').localeCompare(String(a.start || '')) || String(a.id).localeCompare(String(b.id)));
}

// Breakdown rows keep their native units: [{key, label, rows, values:[{unit, value}]}].
function breakdown(rows = [], labelOf = (k) => k) {
  return rows.map((r) => ({
    key: r.key,
    label: labelOf(r.key),
    rows: r.rows || 0,
    values: Object.entries(r.cost || {}).map(([unit, value]) => ({ unit, value })),
  }));
}

/** Per unit, the bars of a breakdown: [{unit, meta, items:[{key,label,value,share}]}], largest first. */
export function byUnit(rows, unitOrder) {
  return unitOrder.map((unit) => {
    const items = rows.flatMap((r) => r.values.filter((v) => v.unit === unit).map((v) => ({ key: r.key, label: r.label, value: v.value || 0, rows: r.rows, sessions: r.sessions })));
    const total = items.reduce((s, i) => s + i.value, 0);
    return { unit, meta: unitMeta(unit), total, items: items.sort((a, b) => b.value - a.value).map((i) => ({ ...i, share: total > 0 ? i.value / total : 0 })) };
  }).filter((g) => g.items.length > 0);
}

// Cost by agent: the server's rows over every session of the window when it sends them (GET /api/usage
// `byAgent`), else the same computation over the listed sessions (an older server; at most 50).
const DROPPED_TOOL = { copilot: 'Copilot' };
function agentLabel(row) {
  if (row.key === '(default)') {
    const tools = Object.keys(row.harnesses || {});
    return tools.length === 1 && tools[0] === 'claude-code' ? 'Default chat (Claude Code started without --agent)' : 'Default chat, no agent picked';
  }
  if (row.key === '(dropped)') {
    const names = Object.keys(row.dropped || {}).map(roleLabel);
    const tool = Object.keys(row.harnesses || {}).map((h) => DROPPED_TOOL[h] || harnessLabel(h)).join(', ') || 'The tool';
    return `Default chat: ${tool} dropped the agent picked${names.length ? ` (${names.join(', ')})` : ''}`;
  }
  if (row.key === '(unknown)') return unknownAgentLabel(row.sessions);
  return roleLabel(row.key);
}

// Sessions that have usage records but no session summary, so their agent cannot be read. Two causes: the
// session folder was removed from this computer, or the Cairn that last collected did not read that tool's
// sessions (Kiro CLI before the fix). The row says both and what to do; the data is unchanged.
export function unknownAgentLabel(count) {
  return Number.isFinite(count) && count > 0 ? `No session log on this computer (${plural(count, 'session')})` : 'No session log on this computer';
}
export const UNKNOWN_AGENT_HELP = 'Cairn cannot tell which agent ran these sessions: their session log is no longer on this computer, or it was collected before this version of Cairn could read that tool\'s sessions. Update Cairn, then run Collect usage. A session whose folder was removed stays here, with its cost.';

function agentRows(sessions, serverRows) {
  const rows = Array.isArray(serverRows) ? serverRows : agentCostRows(sessions);
  return rows.map((e) => ({ key: e.key, label: agentLabel(e), rows: e.rows, sessions: e.sessions, dispatches: e.dispatches, called: e.called,
    harnesses: e.harnesses || {}, dropped: e.dropped || {},
    values: Object.entries(e.cost || {}).filter(([, value]) => value > 0 || !e.called).map(([unit, value]) => ({ unit, value })) }));
}

// Known server notes (core/hub/usage.mjs) become alerts or facts; every other note is kept verbatim.
const NOTE_RULES = [
  { re: /^no usage ledger yet/i, kind: 'no-ledger' },
  { re: /^(\d+) malformed or invalid ledger row/i, kind: 'invalid' },
  { re: /need a session summary/i, kind: 'no-summary' },
  { re: /^(\d+) sessions? (?:\(s\) )?(?:have|has) no transcript summary/i, kind: 'partial-summary' },
  { re: /sessions lists the (\d+) most recent of (\d+)/i, kind: 'truncated' },
  { re: /native units are kept separate/i, kind: 'units' },
  { re: /^sample data/i, kind: 'sample' },
];
export function classifyNotes(notes = []) {
  const known = {}; const other = [];
  for (const n of notes) {
    const rule = NOTE_RULES.find((r) => r.re.test(n));
    if (rule) known[rule.kind] = { text: n, match: n.match(rule.re) };
    else other.push(n);
  }
  return { known, other };
}

/** Ledger coverage from the audit's ledger-stale finding (sessions with a transcript but no ledger row). */
export function coverageFromAudit(audit) {
  if (!audit || !Array.isArray(audit.findings)) return null;
  const f = audit.findings.find((x) => x.check === 'cost' && x.rule === 'ledger-stale');
  const ran = (audit.checks || []).some((c) => c.check === 'cost' && c.status === 'ran');
  if (!f) return ran ? { complete: true, at: audit.generated, days: audit.days, sessions: null, withLedger: null, withoutLedger: 0, zeroUsage: [] } : null;
  const e = f.evidence || {};
  const zeroUsage = Array.isArray(e.zeroUsage) ? e.zeroUsage : [];
  const withoutLedger = num(e.withoutLedger);
  const sessions = num(e.sessions);
  // Older mock or audit without evidence: read "N session(s) ... no ledger row" from the message.
  const fromMsg = !e.withoutLedger && f.message ? Number((f.message.match(/^(\d+)/) || [])[1]) : null;
  return {
    complete: false, at: audit.generated, days: e.days ?? audit.days,
    sessions, withLedger: num(e.withLedger), withoutLedger: withoutLedger ?? (Number.isFinite(fromMsg) ? fromMsg : null),
    zeroUsage, byHarness: e.byHarness || null,
  };
}

// Kiro records that name no model (core/usage/model-gaps.mjs): how much was placed on the agent's own model,
// and why some of it still has none.
export function modelGapsText(gaps) {
  if (!gaps) return null;
  const amount = (side) => Object.entries((side && side.cost) || {}).filter(([, v]) => v > 0).map(([unit, v]) => `${fmtUnit(unit, v)} ${unitMeta(unit).label}`).join(', ');
  const [deduced, unknown] = [amount(gaps.deduced), amount(gaps.unknown)];
  const parts = [];
  if (deduced) parts.push(`${deduced} came without a model name: Kiro removes the session of a sub-agent when it ends. They are counted on the model that agent runs on.`);
  if (unknown) parts.push(`${unknown} stay without a model: neither the record nor the agent’s settings name one. The amounts are exact.`);
  return parts.join(' ') || null;
}

/**
 * usageModel(data, { requestedDays, now, audit, notes, mock }) -> everything the Usage screen draws.
 * `audit` is the data of GET /api/audit (or null); `notes` the envelope notes of /api/usage.
 */
export function usageModel(d, { requestedDays = 7, now = new Date(), audit = null, notes = [], mock = false } = {}) {
  const data = d || {};
  const days = num(data.days) || requestedDays;
  const ledgerIn = data.ledger || {};
  const ledger = {
    exists: ledgerIn.exists !== false,
    path: ledgerIn.path || '~/.cairn/usage/ledger.jsonl',
    rows: ledgerIn.rows ?? 0,
    invalidRows: ledgerIn.invalidRows ?? 0,
    updated: ledgerIn.updated || null,
    summaryGenerated: data.summaryGenerated || null,
  };
  ledger.ageMin = ledger.updated ? (now.getTime() - new Date(ledger.updated).getTime()) / 60000 : null;
  ledger.stale = ledger.ageMin !== null && ledger.ageMin > LEDGER_STALE_MIN;

  const rowsByUnit = {};
  for (const r of data.byTool || []) for (const u of Object.keys(r.cost || {})) rowsByUnit[u] = (rowsByUnit[u] || 0) + (r.rows || 0);
  const unitNames = orderUnits(Object.keys(data.units || {}), rowsByUnit);
  const rawSessions = data.sessions || [];
  const sessions = rawSessions.map((s) => sessionModel(s, unitNames));
  const sessionCount = num(data.sessionCount) ?? sessions.length;
  const truncated = sessionCount > sessions.length;

  const units = unitNames.map((u) => {
    const meta = unitMeta(u, data.units[u].exact);
    const exact = data.units[u].exact === true || (data.units[u].exact === undefined && meta.exact);
    const withUnit = sessions.filter((s) => Object.prototype.hasOwnProperty.call(s.cost, u));
    const total = num(data.units[u].total);
    return {
      ...meta, exact, total,
      sessions: withUnit.length,
      // Average over the listed sessions that used this unit; when the list is cut at 50, the basis says so.
      perSession: withUnit.length && total !== null ? (truncated ? withUnit.reduce((s, x) => s + (num(x.cost[u]) || 0), 0) : total) / withUnit.length : null,
      perSessionBasis: truncated ? 'recent' : 'all',
    };
  });

  const known = sessions.filter((s) => s.dispatches !== null);
  const dispatches = { total: known.reduce((s, x) => s + x.dispatches, 0), known: known.length, unknown: sessions.length - known.length };
  const series = dailySeries(data.byDay || [], days, now);

  const modelRows = breakdown(data.byModel || [], (key) => (key === 'unknown' ? 'Model not recorded' : key));
  const toolRows = (data.byTool || []).map((r) => ({
    key: r.key, label: harnessLabel(r.key), rows: r.rows || 0,
    sessions: sessions.filter((s) => s.harness === r.key).length,
    values: orderUnits(Object.keys(r.cost || {})).map((unit) => ({ unit, value: r.cost[unit], meta: unitMeta(unit) })),
  }));
  const agents = agentRows(sessions, data.byAgent);

  const { known: k, other } = classifyNotes(notes);
  const coverage = coverageFromAudit(audit);
  const zeroSessions = sessions.filter((s) => s.zero).length;
  const withSummary = sessions.filter((s) => s.summarized).length;

  const alerts = [];
  if (ledger.exists && ledger.stale) alerts.push({ id: 'stale', level: 'warn', title: 'Usage was last collected more than a day ago', body: 'Sessions since then are not counted yet. Collecting reads your session files on this laptop and costs no credits.', action: 'collect' });
  if (coverage && !coverage.complete && coverage.withoutLedger) {
    const zero = coverage.zeroUsage.length ? ` ${plural(coverage.zeroUsage.length, 'session')} made no model call and ${coverage.zeroUsage.length === 1 ? 'is' : 'are'} left out.` : '';
    alerts.push({ id: 'coverage', level: 'warn', title: `${coverage.withoutLedger === 1 ? '1 session has' : `${coverage.withoutLedger} sessions have`} a transcript but no usage records`, body: `From the audit of the last ${coverage.days || 30} days. Collect usage to add them; if they stay missing, those sessions did not record usage.${zero}`, action: 'collect' });
  }
  if (k.invalid) alerts.push({ id: 'invalid', level: 'warn', title: `${plural(Number(k.invalid.match[1]), 'usage record')} could not be read`, body: 'They are skipped, not counted. The usage records file may have been edited by hand.', action: null });
  if (k['no-summary']) alerts.push({ id: 'summary', level: 'info', title: 'Agent and hand-off counts are missing', body: 'They come from a short session summary that collecting writes (agent names and counts only, never message text).', action: 'collect' });
  else if (k['partial-summary']) alerts.push({ id: 'summary', level: 'info', title: `${plural(Number(k['partial-summary'].match[1]), 'session')} ${Number(k['partial-summary'].match[1]) === 1 ? 'has' : 'have'} no agent or hand-off count`, body: 'Collect usage to refresh the session summary.', action: 'collect' });

  const empty = !ledger.exists || k['no-ledger'] ? 'no-ledger' : sessions.length === 0 && units.length === 0 ? 'no-rows' : null;

  return {
    days, requestedDays, since: data.since || null,
    // Sample data has one range only; the screen says so instead of pretending the range changed.
    rangeMismatch: days !== requestedDays,
    mock,
    ledger,
    units,
    mainUnit: units[0] ? units[0].unit : null,
    unitOrder: unitNames,
    sessions,
    sessionCount,
    truncated,
    dispatches,
    series,
    byModel: byUnit(modelRows, unitNames),
    modelGaps: modelGapsText(data.modelGaps),
    byTool: toolRows,
    byAgent: byUnit(agents, unitNames),
    agentCount: agents.length,
    // The "No session log" row of By agent: how many sessions, and what to do about it (null when none).
    unknownAgent: (() => { const row = agents.find((a) => a.key === '(unknown)'); return row ? { sessions: row.sessions, label: row.label, help: UNKNOWN_AGENT_HELP } : null; })(),
    coverage: { coverage, withSummary, withoutSummary: sessions.length - withSummary, zeroSessions },
    alerts,
    notes: other.filter((n) => !/^sample data/i.test(n)),
    unitsNote: k.units ? 'Native units are kept separate; no currency conversion is made.' : null,
    empty,
  };
}

/* ---------- Fuel gauges: one per tool, each in its own unit (never summed) ---------- */

// One colour per tool, fixed in the tool registry (lib/model-tools.mjs) so a tool keeps its colour on
// every screen and in every scenario. The order on screen comes from usage, not from this.
export { toolSeries };
const UNIT_OF = SOURCE_UNIT;
// The usage record each harness writes to (VS Code spends AIU, in GitHub Copilot's record).
export const sourceOf = (harness) => USAGE_SOURCE[harness] || harness;

/**
 * Quota facts of one tool for its gauge: share used, projection at reset, days left, level. Null when
 * the tool reports no quota block or no limit (the gauge then says "No limit known", never a made-up %).
 */
export function gaugeQuota(q, now = new Date(), calendar = null) {
  if (!q || !q.available) return null;
  const limit = num(q.limit);
  const used = num(q.used) || 0;
  const daysLeft = q.reset ? Math.max(0, Math.ceil((new Date(q.reset) - now) / DAY)) : num(q.daysLeft);
  if (!limit) return { limited: false, used, daysLeft, pace: num(q.pacePerDay), level: 'unknown' };
  const projection = num(q.projection);
  const scale = Math.max(limit, projection || 0, used);
  const pct = used / limit;
  return {
    limited: true, used, limit, daysLeft, pace: num(q.pacePerDay), projection,
    pct, projectionPct: projection !== null ? projection / limit : null,
    // Days left out (Settings › Usage forecast): the same forecast counting every day, and what is left out,
    // so a change of those settings shows on the gauge even when it moves the forecast little.
    everyDayPct: q.everyDay && typeof q.everyDay.projectionPct === 'number' ? q.everyDay.projectionPct : null,
    skipped: q.workdays ? (calendarSummary(calendar) || 'Leaves out days off') : null,
    // Positions on the meter in % of the widest of limit, projection and use, so going over stays visible.
    bar: { used: Math.min(100, (used / scale) * 100), projection: projection !== null ? Math.min(100, (projection / scale) * 100) : null, limit: (limit / scale) * 100, warn: ((limit * 0.8) / scale) * 100 },
    level: pct > 1 ? 'over' : q.level || 'unknown',
  };
}

/**
 * toolGauges(m, { tiles, quota, now }) -> one gauge per tool that is on this laptop or recorded usage:
 * [{ source, label, series, unit, meta, total, sessions, perSession, daily[], quota, note }].
 * `tiles` = lib/model-tools.mjs usageToolTiles() (present tools + tools with rows). Ordered by sessions in
 * the range (the one measure every tool shares), then by name: no tool is put first by a fixed rule.
 */
export function toolGauges(m, { tiles = [], quota = null, now = new Date() } = {}) {
  const sessions = (m && m.sessions) || [];
  const series = (m && m.series) || [];
  return tiles.map((t) => {
    const unit = (t.values && t.values[0] && t.values[0].unit) || UNIT_OF[t.key] || null;
    const total = t.values && t.values.length ? (t.values.find((v) => v.unit === unit) || {}).value || 0 : 0;
    const own = sessions.filter((s) => sourceOf(s.harness) === t.key);
    const count = own.length || t.sessions || 0;
    const listedTotal = own.reduce((s, x) => s + (num(x.cost[unit]) || 0), 0);
    return {
      source: t.key, label: t.label, series: t.series || toolSeries(t.key), unit,
      meta: unit ? unitMeta(unit) : null,
      total, sessions: count,
      perSession: own.length && unit ? (m.truncated ? listedTotal : total) / own.length : null,
      daily: series.map((d) => ({ day: d.day, weekend: d.weekend, value: unit && typeof d.cost[unit] === 'number' ? d.cost[unit] : 0 })),
      quota: gaugeQuota(quota && quota[t.key], now, quota && quota.calendar),
      note: t.note || null,
    };
  }).sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label));
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Session filters read from the address (#/usage?view=sessions&tool=kiro&agent=qa): unknown values dropped. */
export function sessionFilters(query = {}, sessions = []) {
  const tools = new Set(sessions.map((s) => sourceOf(s.harness)));
  const agents = new Set(sessions.map((s) => s.agent || '(unknown)'));
  return {
    tool: tools.has(query.tool) ? query.tool : 'all',
    agent: agents.has(query.agent) ? query.agent : 'all',
    zero: query.zero === 'hide' ? 'hide' : 'show',
    ...(YMD.test(query.from) && YMD.test(query.to) && query.from <= query.to ? { from: query.from, to: query.to } : {}),
  };
}

/** Apply sessionFilters() to the session list. */
export function filterSessions(sessions = [], f = {}) {
  return sessions.filter((s) => (f.tool && f.tool !== 'all' ? sourceOf(s.harness) === f.tool : true)
    && (f.agent && f.agent !== 'all' ? (s.agent || '(unknown)') === f.agent : true)
    && (f.zero === 'hide' ? !s.zero : true)
    // The day a session started, in UTC like the per-day charts.
    && (f.from ? !!s.start && new Date(s.start).toISOString().slice(0, 10) >= f.from && new Date(s.start).toISOString().slice(0, 10) <= f.to : true));
}

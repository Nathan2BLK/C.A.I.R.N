import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { safeHomePath } from '../security/home-path.mjs';
import { shortName } from '../transcripts/copilot.mjs';
import { EXACT_UNITS } from '../transcripts/baseline.mjs';
import { sessionFlow } from '../transcripts/flow.mjs';
import { aggregateUsage, rowTime } from '../usage/ledger.mjs';
import { fillModels } from '../usage/model-gaps.mjs';
import { plural } from '../plural.mjs';
import { agentCostRows } from '../../hub/ui/lib/agent-cost.mjs';

const DAY = 86400000;
export const SESSIONS_SCHEMA = 'cairn.hub-sessions/1';
export const MAX_SESSIONS = 50;
// How many hand-offs the summary keeps per session, in order. A session with more than this
// still reports its full count (dispatches), only the detail list is capped so one very long
// session cannot bloat sessions.json; the Hub says so when it cuts a list short.
export const MAX_DISPATCH_DETAIL = 200;

export const sessionsSummaryPath = (home) => join(resolve(home), 'hub', 'sessions.json');
const key = (tool, id) => `${tool}:${id}`;
const precision = (units) => (units.every((unit) => EXACT_UNITS.has(unit)) ? 'exact' : units.some((unit) => EXACT_UNITS.has(unit)) ? 'mixed' : 'estimated');

/**
 * Agent, dispatch, turn and skill-load counts per transcript session (names and counts only, no
 * message text), saved by the collect job so GET /api/usage never reads transcripts.
 */
export function summarizeSessions(sessions, now = new Date(), days = 90) {
  const summary = {};
  for (const session of sessions) {
    const agents = [session.agent, ...(session.selectedAgents ?? []), ...session.turns.map(({ agent }) => agent)].filter(Boolean).map(shortName);
    // Order, agent, outcome and (when the session log carries it) model, tokens, tool-call count,
    // duration and exact nano_aiu per hand-off (core/transcripts/copilot.mjs: subagent.started/
    // completed and session.usage_record joined by agentId). `aiu` is exact when present (the same
    // figure the usage ledger sums for that call) and null when Copilot never recorded it for this
    // dispatch (an older session, a harness without these events, or a call still in flight) rather
    // than a share of the session's total. No message text or tool arguments.
    // The work trace (core/transcripts/flow.mjs) adds, per hand-off, who handed it out (`parent`: the
    // order of the run that dispatched it, null for the main agent), the turn, when it returned and the
    // kinds of tool calls its agent made; and per turn its time, origin and the main agent's own work.
    const flow = sessionFlow(session);
    const calls = session.dispatches.slice(0, MAX_DISPATCH_DETAIL).map((dispatch, index) => ({
      order: index + 1,
      parent: flow.runs[index].parent !== null && flow.runs[index].parent <= MAX_DISPATCH_DETAIL ? flow.runs[index].parent : null,
      turn: flow.runs[index].turn,
      doneTs: dispatch.doneTs ?? null,
      kinds: flow.runs[index].kinds,
      agent: dispatch.agent ? shortName(dispatch.agent) : null,
      // Kiro: the session the specialist ran in (its cost is looked up in the ledger), when it could be linked.
      ...(dispatch.child ? { child: dispatch.child } : {}),
      ts: dispatch.ts ?? null,
      sub: Boolean(dispatch.sub),
      ok: dispatch.ok ?? null,
      model: dispatch.model ?? null,
      tokens: dispatch.tokens ?? null,
      toolCalls: dispatch.toolCalls ?? null,
      durationMs: dispatch.durationMs ?? null,
      durationExact: Boolean(dispatch.durationExact),
      aiuNano: dispatch.nanoAiu ?? null,
    }));
    summary[key(session.harness ?? 'copilot', session.id)] = {
      harness: session.harness ?? 'copilot',
      id: session.id,
      started: session.started ?? null,
      agent: session.agent ? shortName(session.agent) : null,
      // An agent picked at start that Copilot dropped before the first message (the session ran as the default chat).
      ...(session.droppedAgent ? { droppedAgent: shortName(session.droppedAgent) } : {}),
      // Every agent the session ran under (the lead first), so a session that switched is not shown as one agent only.
      agents: [...new Set(agents)],
      dispatches: session.dispatches.length,
      calls,
      callsOmitted: Math.max(0, session.dispatches.length - calls.length),
      // A Kiro CLI session has no replayed turns: its file's own turn count stands in.
      turns: session.cliTurns ?? session.turns.length,
      ...(session.cli ? { cli: true } : {}),
      // Kiro: a specialist's own session. parent is the session that handed it the work (its ledger rows
      // then count under that session); without it the specialist's parent was not found and it stays listed.
      ...(session.subagent ? { subagent: true } : {}),
      ...(session.parentSession ? { parent: session.parentSession } : {}),
      skillLoads: session.skills.length,
      lead: flow.lead,
      ended: flow.ended,
      flow: { turns: flow.turns, turnsOmitted: flow.turnsOmitted, mainKinds: flow.mainKinds, unowned: flow.unowned },
    };
  }
  return { schema: SESSIONS_SCHEMA, generated: now.toISOString(), days, sessions: summary };
}

export function writeSessionsSummary(home, summary) {
  const path = safeHomePath(home, sessionsSummaryPath(home));
  mkdirSync(dirname(path), { recursive: true });
  const temporary = safeHomePath(home, `${path}.tmp-${process.pid}`);
  writeFileSync(temporary, `${JSON.stringify(summary)}\n`);
  renameSync(temporary, path);
  return path;
}

function unitTotals(rows) {
  const units = {};
  for (const row of rows) {
    const entry = units[row.unit] ?? { total: 0, exact: EXACT_UNITS.has(row.unit), rows: 0 };
    entry.total += Number(row.cost_native) || 0;
    entry.rows += 1;
    units[row.unit] = entry;
  }
  return units;
}

// The unit a trend is drawn in when no tool leads: an exact unit before an estimated one, then the
// unit with most rows (no tool's unit is preferred by name).
function primaryUnit(units) {
  const names = Object.keys(units);
  if (names.length === 0) return null;
  return names.sort((a, b) => (EXACT_UNITS.has(b) - EXACT_UNITS.has(a)) || units[b].rows - units[a].rows || a.localeCompare(b))[0];
}

// The session a ledger row counts under: a Claude Code sub-agent reply counts under the session that started
// it (parent_session_id, written with the row); a Kiro specialist's rows count under the session whose
// hand-off started it (parent in the session summary, so ledgers written before it still fold).
export const ownerSession = (row, summary) => row.parent_session_id ?? summary?.sessions?.[key(row.tool, row.session_id)]?.parent ?? row.session_id;

function sessionRows(rows, summary) {
  const sessions = new Map();
  for (const row of rows) {
    const session = ownerSession(row, summary);
    const id = key(row.tool, session);
    const entry = sessions.get(id) ?? { harness: row.tool, session, start: row.ts, last: row.ts, models: new Set(), cost: {}, rows: 0, children: {} };
    // What each specialist session cost, so a hand-off can carry the cost of the work it started.
    if (session !== row.session_id) {
      const child = entry.children[row.session_id] ??= {};
      child[row.unit] = (child[row.unit] ?? 0) + (Number(row.cost_native) || 0);
    }
    if (row.ts < entry.start) entry.start = row.ts;
    if (row.ts > entry.last) entry.last = row.ts;
    entry.models.add(row.model);
    entry.cost[row.unit] = (entry.cost[row.unit] ?? 0) + (Number(row.cost_native) || 0);
    entry.rows += 1;
    sessions.set(id, entry);
  }
  return [...sessions.entries()].map(([id, entry]) => {
    const transcript = summary?.sessions?.[id] ?? null;
    return {
      harness: entry.harness,
      session: entry.session,
      start: transcript?.started ?? entry.start,
      lastActivity: entry.last,
      models: [...entry.models].sort(),
      agent: transcript?.agent ?? null,
      droppedAgent: transcript?.droppedAgent ?? null,
      ...(transcript?.subagent ? { subagent: true } : {}),
      dispatches: transcript?.dispatches ?? null,
      // A hand-off to a specialist session the ledger knows carries that session's cost, by unit.
      calls: (transcript?.calls ?? []).map((call) => (call.child && entry.children[call.child] ? { ...call, cost: entry.children[call.child] } : call)),
      callsOmitted: transcript?.callsOmitted ?? 0,
      turns: transcript?.turns ?? null,
      cost: entry.cost,
      precision: precision(Object.keys(entry.cost)),
      rows: entry.rows,
      transcript: Boolean(transcript),
    };
  });
}

const dayKey = (date) => date.toISOString().slice(0, 10);

/**
 * How many sessions started each day, by tool, and the first one the coordinator led: what the before/after
 * form needs to say whether a start date leaves enough sessions on both sides. Counts only, from the session
 * summary the collect job writes; null without one. A specialist's own session is not a session here.
 */
export function sessionStarts(summary, ignored = []) {
  if (!summary?.sessions) return null;
  const days = new Map();
  let firstCoordinator = null;
  for (const session of Object.values(summary.sessions)) {
    const time = new Date(session.started ?? '');
    if (session.parent || session.subagent || ignored.includes(session.harness) || !Number.isFinite(time.getTime())) continue;
    const day = dayKey(time);
    const entry = days.get(day) ?? { day, tools: {} };
    entry.tools[session.harness] = (entry.tools[session.harness] ?? 0) + 1;
    days.set(day, entry);
    if (session.agent === 'coordinator' && (firstCoordinator === null || day < firstCoordinator)) firstCoordinator = day;
  }
  return { firstCoordinator, days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)) };
}

/** GET /api/usage: ledger rows of the last `days` days by day, model and tool, plus recent sessions. */
export function usageView({ ledger, days, now = new Date(), summary, modelOf }) {
  const since = new Date(now.getTime() - days * DAY);
  const from = since.getTime();
  // Kiro rows that name no model take the one their agent ran on (core/usage/model-gaps.mjs).
  const { rows, gaps } = fillModels(ledger.rows.filter((row) => rowTime(row) >= from), { summary, modelOf });
  const notes = [];
  if (!ledger.exists) notes.push('no usage ledger yet; run the collect action (or `cairn usage collect`)');
  if (ledger.invalid > 0) notes.push(`${plural(ledger.invalid, 'malformed or invalid ledger row')} skipped`);
  const sessions = sessionRows(rows, summary).sort((a, b) => b.start.localeCompare(a.start) || a.session.localeCompare(b.session));
  const withoutTranscript = sessions.filter(({ transcript }) => !transcript).length;
  if (!summary) notes.push('agent and dispatch counts need a session summary: run the collect action');
  else if (withoutTranscript > 0) notes.push(`${plural(withoutTranscript, 'session')} ${withoutTranscript === 1 ? 'has' : 'have'} no transcript summary (agent and dispatches unknown); run the collect action to refresh it`);
  if (sessions.length > MAX_SESSIONS) notes.push(`sessions lists the ${MAX_SESSIONS} most recent of ${sessions.length}`);
  notes.push('native units are kept separate; no currency conversion is inferred');
  return {
    notes,
    data: {
      days,
      since: since.toISOString(),
      ledger: { path: ledger.path, exists: ledger.exists, rows: rows.length, invalidRows: ledger.invalid, updated: ledger.mtime ?? null },
      units: Object.fromEntries(Object.entries(unitTotals(rows)).map(([unit, { total, exact }]) => [unit, { total, exact }])),
      byDay: aggregateUsage(rows, 'day'),
      byModel: aggregateUsage(rows, 'model'),
      modelGaps: gaps,
      byTool: aggregateUsage(rows, 'tool'),
      sessions: sessions.slice(0, MAX_SESSIONS).map(({ transcript, ...session }) => session),
      sessionCount: sessions.length,
      // Cost by agent over every session of the window, not only the listed ones (hub/ui/lib/agent-cost.mjs).
      byAgent: summary ? agentCostRows(sessions) : null,
      summaryGenerated: summary?.generated ?? null,
    },
  };
}

/** The overview usage block: 7-day totals per unit, sessions, a daily trend and the top sessions. */
export function weekView({ ledger, now = new Date(), summary, top = 5, preferTool = null }) {
  const from = now.getTime() - 7 * DAY;
  const rows = ledger.rows.filter((row) => rowTime(row) >= from);
  const units = unitTotals(rows);
  // Per tool: its sessions and its own units (never added across tools). VS Code and the Copilot
  // app share one record, under 'copilot'.
  const tools = {};
  for (const row of rows) {
    const id = row.tool ?? 'copilot';
    tools[id] ??= { sessions: new Set(), rows: [] };
    tools[id].sessions.add(ownerSession(row, summary));
    tools[id].rows.push(row);
  }
  const perTool = Object.fromEntries(Object.entries(tools).map(([id, { sessions, rows: toolRows }]) => {
    const toolUnits = unitTotals(toolRows);
    return [id, { sessions: sessions.size, unit: primaryUnit(toolUnits), units: Object.fromEntries(Object.entries(toolUnits).map(([name, { total, exact }]) => [name, { total, exact }])) }];
  }));
  // The trend follows the tool Cairn leads with when that tool recorded usage; else the usual unit.
  const preferred = preferTool && perTool[preferTool === 'vscode' ? 'copilot' : preferTool]?.unit;
  const unit = preferred ?? primaryUnit(units);
  const trend = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const day = dayKey(new Date(now.getTime() - offset * DAY));
    trend.push({ day, value: rows.filter((row) => row.unit === unit && row.ts.slice(0, 10) === day).reduce((sum, row) => sum + (Number(row.cost_native) || 0), 0) });
  }
  const sessions = sessionRows(rows, summary);
  const topSessions = unit ? sessions.filter((item) => (item.cost[unit] ?? 0) > 0)
    .sort((a, b) => b.cost[unit] - a.cost[unit] || a.session.localeCompare(b.session)).slice(0, top)
    .map((item) => ({ harness: item.harness, session: item.session, start: item.start, agent: item.agent, dispatches: item.dispatches, unit, cost: item.cost[unit], exact: EXACT_UNITS.has(unit), precision: item.precision })) : [];
  return {
    week: {
      units: Object.fromEntries(Object.entries(units).map(([name, { total, exact }]) => [name, { total, exact }])),
      sessions: sessions.length,
      tools: perTool,
      trendUnit: unit,
      trend,
    },
    topSessions,
  };
}

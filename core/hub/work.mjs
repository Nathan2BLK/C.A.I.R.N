// GET /api/agents/work and /api/agents/work/session: how the agents shared the work, from the session
// summary the collect job writes (~/.cairn/hub/sessions.json, core/hub/usage.mjs). Never reads a
// transcript: names, times, outcomes and counts only. Pure (tested in test/hub-work.test.mjs).
import { plural } from '../plural.mjs';

const DAY = 86400000;
export const WORK_SCHEMA = 'cairn.hub-work/1';
export const MAX_WORK_SESSIONS = 120;
const MAX_ROUTES = 6;
const LOOP_FROM = 'qa';
const LOOP_TO = 'developer';

const time = (iso) => { const value = Date.parse(iso ?? ''); return Number.isFinite(value) ? value : null; };
const median = (values) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};
// A run's time: the harness's own duration first, else return time minus start.
export function runMs(call) {
  if (Number.isFinite(call.durationMs)) return call.durationMs;
  const start = time(call.ts); const end = time(call.doneTs);
  return start !== null && end !== null && end >= start ? end - start : null;
}
const sessionKey = (session) => `${session.harness}:${session.id}`;
const inWindow = (session, from) => { const started = time(session.started); return started !== null && started >= from; };

/** The routes of a session: per turn, the agents the main agent handed work to, in order (repeats folded). */
export function sessionRoutes(calls = []) {
  const byTurn = new Map();
  for (const call of calls) {
    if (call.parent !== null && call.parent !== undefined) continue;
    if (call.sub) continue;
    const key = call.turn ?? -1;
    if (!byTurn.has(key)) byTurn.set(key, []);
    const route = byTurn.get(key);
    const agent = call.agent ?? 'unknown';
    if (route.at(-1)?.agent === agent) route.at(-1).times += 1;
    else route.push({ agent, times: 1 });
  }
  return [...byTurn.values()];
}

// Each qa run followed later in the same turn by a developer run: the reviewer sent the work back.
function repairLoops(calls) {
  let loops = 0;
  const open = new Set();
  for (const call of calls) {
    if (call.parent !== null && call.parent !== undefined) continue;
    const turn = call.turn ?? -1;
    if (call.agent === LOOP_FROM) open.add(turn);
    else if (call.agent === LOOP_TO && open.has(turn)) { loops += 1; open.delete(turn); }
  }
  return loops;
}

function sessionRow(session) {
  const calls = session.calls ?? [];
  const routes = sessionRoutes(calls);
  const longest = routes.reduce((best, route) => (route.length > best.length ? route : best), []);
  const agents = [...new Set(calls.map((call) => call.agent ?? 'unknown'))];
  const start = time(session.started);
  const end = time(session.ended);
  return {
    harness: session.harness,
    id: session.id,
    started: session.started ?? null,
    ended: session.ended ?? null,
    spanMs: start !== null && end !== null && end >= start ? end - start : null,
    lead: session.lead ?? session.agent ?? null,
    turns: session.turns ?? null,
    handoffs: session.dispatches ?? calls.length,
    nested: calls.filter((call) => call.parent !== null && call.parent !== undefined).length,
    failed: calls.filter((call) => call.ok === false).length,
    open: calls.filter((call) => !call.doneTs && call.ok === null).length,
    agents,
    route: longest.slice(0, 8),
    routeMore: Math.max(0, longest.length - 8),
    loops: repairLoops(calls),
    traced: Boolean(session.flow),
  };
}

/**
 * @param {{summary: object|null, days?: number, now?: Date, tool?: string}} options
 * @returns {{notes: string[], data: object}}
 */
export function workView({ summary, days = 30, now = new Date(), tool = 'all' }) {
  const notes = [];
  const from = now.getTime() - days * DAY;
  const all = Object.values(summary?.sessions ?? {}).filter((session) => inWindow(session, from));
  const tools = [...new Set(all.map((session) => session.harness))].sort();
  const pool = tool && tool !== 'all' ? all.filter((session) => session.harness === tool) : all;
  const withWork = pool.filter((session) => (session.dispatches ?? 0) > 0);
  if (!summary) notes.push('no session summary yet: run the collect action (Usage, Collect usage) to read your session files');
  else if (all.some((session) => !session.flow)) notes.push('some sessions were summarized by an older Cairn: collect again to see who handed work to whom');

  const edges = new Map();
  const agents = new Map();
  const routes = new Map();
  let loops = 0;
  for (const session of withWork) {
    const calls = session.calls ?? [];
    const lead = session.lead ?? session.agent ?? 'main';
    const byOrder = new Map(calls.map((call) => [call.order, call]));
    for (const call of calls) {
      const to = call.agent ?? 'unknown';
      const parent = call.parent !== null && call.parent !== undefined ? byOrder.get(call.parent) : null;
      const fromAgent = parent ? (parent.agent ?? 'unknown') : call.sub ? 'another agent' : lead;
      const key = `${fromAgent}>${to}`;
      const edge = edges.get(key) ?? { from: fromAgent, to, count: 0, failed: 0, nested: Boolean(parent || call.sub), times: [] };
      edge.count += 1;
      if (call.ok === false) edge.failed += 1;
      edge.times.push(runMs(call));
      edges.set(key, edge);
      const agent = agents.get(to) ?? { agent: to, runs: 0, failed: 0, unreported: 0, times: [], tokens: [], kinds: {}, sessions: new Set() };
      agent.runs += 1;
      if (call.ok === false) agent.failed += 1;
      if (call.ok === null || call.ok === undefined) agent.unreported += 1;
      agent.times.push(runMs(call));
      if (Number.isFinite(call.tokens)) agent.tokens.push(call.tokens);
      for (const [kind, count] of Object.entries(call.kinds ?? {})) agent.kinds[kind] = (agent.kinds[kind] ?? 0) + count;
      agent.sessions.add(sessionKey(session));
      agents.set(to, agent);
    }
    for (const route of sessionRoutes(calls)) {
      if (route.length < 2) continue;
      const key = route.map(({ agent, times }) => (times > 1 ? `${agent}*${times}` : agent)).join('>');
      const entry = routes.get(key) ?? { steps: route, count: 0, sessions: new Set() };
      entry.count += 1;
      entry.sessions.add(sessionKey(session));
      routes.set(key, entry);
    }
    loops += repairLoops(calls);
  }
  const allCalls = withWork.flatMap((session) => session.calls ?? []);
  const sessions = withWork
    .sort((a, b) => String(b.started).localeCompare(String(a.started)) || String(a.id).localeCompare(String(b.id)))
    .slice(0, MAX_WORK_SESSIONS)
    .map(sessionRow);
  if (withWork.length > MAX_WORK_SESSIONS) notes.push(`sessions lists the ${MAX_WORK_SESSIONS} most recent of ${withWork.length} with hand-offs`);
  return {
    notes,
    data: {
      schema: WORK_SCHEMA,
      days,
      since: new Date(from).toISOString(),
      tool: tool || 'all',
      tools,
      summaryGenerated: summary?.generated ?? null,
      stats: {
        sessions: pool.length,
        withHandoffs: withWork.length,
        handoffs: allCalls.length,
        nested: allCalls.filter((call) => call.parent !== null && call.parent !== undefined).length,
        failed: allCalls.filter((call) => call.ok === false).length,
        medianMs: median(allCalls.map(runMs)),
        loops,
      },
      edges: [...edges.values()].map(({ times, ...edge }) => ({ ...edge, medianMs: median(times) }))
        .sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
      agents: [...agents.values()].map(({ times, tokens, sessions: seen, ...agent }) => ({
        ...agent, sessions: seen.size, medianMs: median(times), medianTokens: median(tokens),
      })).sort((a, b) => b.runs - a.runs || a.agent.localeCompare(b.agent)),
      routes: [...routes.values()].map(({ steps, count, sessions: seen }) => ({ steps, count, sessions: seen.size }))
        .sort((a, b) => b.count - a.count || b.steps.length - a.steps.length).slice(0, MAX_ROUTES),
      sessions,
    },
  };
}

/** One session's trace: its turns and every hand-off with parent, times, outcome and kinds of work. */
export function workSession({ summary, tool, id }) {
  const session = summary?.sessions?.[`${tool}:${id}`];
  if (!session) return null;
  const notes = [];
  if (!session.flow) notes.push('this session was summarized by an older Cairn: collect again to see who handed work to whom');
  if (session.callsOmitted) notes.push(`the trace shows the first ${plural((session.calls ?? []).length, 'hand-off')}; ${session.callsOmitted} more are counted but not drawn`);
  if (session.flow?.turnsOmitted) notes.push(`${plural(session.flow.turnsOmitted, 'later turn')} not drawn`);
  if (session.flow?.unowned) notes.push(`${plural(session.flow.unowned, 'tool call')} made by a sub-agent Cairn could not place`);
  if (session.harness === 'kiro') notes.push('Kiro runs each sub-agent in a session of its own: their own work is not part of this trace');
  return {
    notes,
    data: {
      schema: WORK_SCHEMA,
      ...sessionRow(session),
      turnsAt: session.flow?.turns ?? [],
      mainKinds: session.flow?.mainKinds ?? {},
      calls: (session.calls ?? []).map((call) => ({ ...call, ms: runMs(call) })),
      callsOmitted: session.callsOmitted ?? 0,
      messages: session.harness === 'claude-code' || session.harness === 'copilot',
    },
  };
}

// View models for the Team › Work tab: how the agents shared the work. Reads GET /api/agents/work,
// /api/agents/work/session and /api/agents/work/messages (docs/hub/API.md). Pure (test/hub-work.test.mjs).
import { roleLabel } from './model-team.mjs';
import { fmtDurationMs, fmtInt, harnessLabel, plural } from './format.mjs';

export const WORK_KINDS = [
  { kind: 'read', label: 'Read and searched' },
  { kind: 'edit', label: 'Edited files' },
  { kind: 'run', label: 'Ran commands' },
  { kind: 'brain', label: 'Used the brain' },
  { kind: 'web', label: 'Searched the web' },
  { kind: 'mcp', label: 'Used other tools' },
  { kind: 'skill', label: 'Loaded skills' },
  { kind: 'ask', label: 'Asked you' },
  { kind: 'other', label: 'Other' },
];
const KIND_LABEL = Object.fromEntries(WORK_KINDS.map(({ kind, label }) => [kind, label]));

/** The address of one session's trace: #/team?view=work&session=<tool>:<id> (also used by the Workspace screen). */
export function workHref(tool, id, { days } = {}) {
  const q = new URLSearchParams({ view: 'work' });
  if (days) q.set('days', String(days));
  if (tool && id) q.set('session', `${tool}:${id}`);
  return `#/team?${q}`;
}

/** "claude-code:abc" -> { tool, id }, or null. */
export function parseSessionKey(value) {
  const match = /^(claude-code|copilot|kiro):([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/.exec(String(value || ''));
  return match ? { tool: match[1], id: match[2] } : null;
}

export const agentLabel = (name) => (!name ? 'Unknown agent' : name === 'main' ? 'Main agent' : name === 'another agent' ? 'Another agent' : roleLabel(name));

/** The kinds of work an agent did, most first: [{kind, label, count, share}]. */
export function kindsList(kinds = {}) {
  const total = Object.values(kinds).reduce((sum, value) => sum + (Number(value) || 0), 0);
  return WORK_KINDS.filter(({ kind }) => kinds[kind]).map(({ kind, label }) => ({ kind, label, count: kinds[kind], share: total ? kinds[kind] / total : 0 }))
    .sort((a, b) => b.count - a.count);
}

export function kindsText(kinds = {}) {
  const list = kindsList(kinds);
  return list.length ? list.slice(0, 3).map((item) => `${item.label.toLowerCase()} ${fmtInt(item.count)}`).join(', ') : 'no tool calls recorded';
}

export const routeText = (steps = []) => steps.map(({ agent, times }) => `${agentLabel(agent)}${times > 1 ? ` ×${times}` : ''}`).join(' → ');

/** GET /api/agents/work -> the overview: stats, agents, routes, nested hand-offs and the session list. */
export function workModel(env) {
  const d = (env && env.data) || {};
  const stats = d.stats || {};
  const days = d.days || 30;
  const agents = (d.agents || []).map((a) => ({
    ...a,
    label: agentLabel(a.agent),
    okRate: a.runs - a.unreported > 0 ? (a.runs - a.unreported - a.failed) / (a.runs - a.unreported) : null,
    kindsList: kindsList(a.kinds),
  }));
  const maxRuns = Math.max(1, ...agents.map((a) => a.runs));
  agents.forEach((a) => { a.weight = a.runs / maxRuns; });
  return {
    days,
    tool: d.tool || 'all',
    tools: d.tools || [],
    generated: d.summaryGenerated || null,
    empty: !stats.withHandoffs,
    noSummary: !d.summaryGenerated,
    stats,
    items: [
      { id: 'sessions', label: `Sessions with hand-offs, ${fmtInt(days)} days`, value: fmtInt(stats.withHandoffs || 0), hint: stats.sessions ? `Of ${plural(stats.sessions, 'session')} in all` : 'None summarized yet' },
      { id: 'handoffs', label: 'Hand-offs', value: fmtInt(stats.handoffs || 0), hint: stats.nested ? `${fmtInt(stats.nested)} handed on by an agent` : 'All from the main agent' },
      { id: 'time', label: 'Typical run', value: stats.medianMs === null || stats.medianMs === undefined ? '–' : fmtDurationMs(stats.medianMs), hint: 'Median time from hand-off to answer' },
      { id: 'failed', label: 'Came back failed', value: fmtInt(stats.failed || 0), tone: stats.handoffs ? (stats.failed ? 'warn' : 'ok') : undefined, hint: stats.loops ? `${plural(stats.loops, 'review loop')}: QA sent work back` : 'No review sent work back' },
    ],
    agents,
    routes: (d.routes || []).map((r) => ({ ...r, text: routeText(r.steps), steps: r.steps.map((s) => ({ ...s, label: agentLabel(s.agent) })) })),
    nested: (d.edges || []).filter((e) => e.nested).map((e) => ({ ...e, fromLabel: agentLabel(e.from), toLabel: agentLabel(e.to) })),
    sessions: (d.sessions || []).map(sessionRowModel),
  };
}

export function sessionRowModel(s) {
  return {
    ...s,
    key: `${s.harness}:${s.id}`,
    toolLabel: harnessLabel(s.harness),
    leadLabel: s.lead ? agentLabel(s.lead) : 'Default chat',
    routeSteps: (s.route || []).map((step) => ({ ...step, label: agentLabel(step.agent) })),
    spanText: s.spanMs === null || s.spanMs === undefined ? '–' : spanText(s.spanMs),
  };
}

/** A span of time in words: "45 s", "12 min", "2 h 05 min". */
export function spanText(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '–';
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)} min`;
  const h = Math.floor(ms / 3600000); const m = Math.round((ms % 3600000) / 60000);
  return m ? `${h} h ${String(m).padStart(2, '0')} min` : `${h} h`;
}

const at = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };

/** Runs of one agent at the same time are stacked in rows (up to MAX_ROWS) so parallel work stays visible. */
export const MAX_ROWS = 4;
/** Above this many runs, hand-off trails stay faint until a run or a request is picked. */
export const BUSY_RUNS = 12;

/**
 * The trace layout of one session (GET /api/agents/work/session): one lane for you, one for the main
 * agent, one per agent that got work, in the order they first got it. Time runs left to right; quiet
 * stretches longer than `gapMin` (and than 12 % of the session) are folded to a fixed width so the work
 * stays readable. Pure: returns lanes, runs (bars), links (hand-off and answer), asks, folds and ticks.
 */
export function traceLayout(detail, { width = 960, labelW = 156, laneH = 46, rowH = 24, maxRows = MAX_ROWS, top = 34, gapPx = 34, minBar = 8, gapMin = 2 } = {}) {
  const calls = (detail && detail.calls) || [];
  const turns = ((detail && detail.turnsAt) || []).filter((t) => at(t.ts) !== null);
  const lead = (detail && detail.lead) || 'main';
  // Live mode (the Workspace screen): open runs and the last turn grow up to `now`.
  const live = Boolean(detail && detail.live && at(detail.now) !== null);
  const nowT = live ? at(detail.now) : null;
  const ended = live ? Math.max(nowT, at(detail.ended) ?? nowT) : at(detail && detail.ended);
  // Busy intervals: each run, and each turn of the main agent up to the last answer it waited for.
  const busy = [];
  const turnEnd = new Map();
  for (const c of calls) {
    const s = at(c.ts); if (s === null) continue;
    const e = at(c.doneTs) ?? (live && c.ok === null ? Math.max(s, nowT) : c.ms ? s + c.ms : null);
    busy.push([s, e ?? s]);
    if (c.turn !== null && c.turn !== undefined) turnEnd.set(c.turn, Math.max(turnEnd.get(c.turn) || 0, e ?? s));
  }
  turns.forEach((t, i) => {
    const s = at(t.ts);
    const last = i === turns.length - 1 && ended !== null ? Math.max(ended, turnEnd.get(i) || s) : (turnEnd.get(i) || s);
    busy.push([s, Math.max(s, last)]);
  });
  if (!busy.length) return { lanes: [], runs: [], links: [], asks: [], folds: [], ticks: [], width, height: top + laneH, empty: true };
  busy.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of busy) {
    const last = merged.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else merged.push([s, e]);
  }
  const t0 = merged[0][0]; const t1 = merged.at(-1)[1];
  const span = Math.max(1, t1 - t0);
  const foldOver = Math.max(gapMin * 60000, span * 0.12);
  // Segments of real time, and the folds between them.
  const segments = [{ s: merged[0][0], e: merged[0][1] }];
  const folds = [];
  for (const [s, e] of merged.slice(1)) {
    const prev = segments.at(-1);
    if (s - prev.e > foldOver) { folds.push({ from: prev.e, to: s, ms: s - prev.e }); segments.push({ s, e }); } else prev.e = Math.max(prev.e, e);
  }
  // Many folds never take more than about a third of the width.
  const gap = folds.length ? Math.min(gapPx, Math.max(14, (0.35 * (width - labelW)) / folds.length)) : gapPx;
  const linear = segments.reduce((sum, seg) => sum + (seg.e - seg.s), 0) || 1;
  const plot = width - labelW - 16 - folds.length * gap;
  const pxPerMs = Math.max(0, plot) / linear;
  let cursor = labelW;
  const placed = segments.map((seg, i) => {
    const x0 = cursor; const x1 = x0 + (seg.e - seg.s) * pxPerMs;
    cursor = x1 + (i < folds.length ? gap : 0);
    return { ...seg, x0, x1 };
  });
  const x = (iso) => {
    const t = typeof iso === 'number' ? iso : at(iso);
    if (t === null) return labelW;
    // The segment that holds t, else the last one that started before it (t inside a fold sits at its start).
    const seg = placed.findLast((p) => p.s <= t) || placed[0];
    return Math.round((seg.x0 + (Math.min(Math.max(t, seg.s), seg.e) - seg.s) * pxPerMs) * 10) / 10;
  };
  // The time under a point of the drawing (inside a fold: where the quiet stretch starts).
  const timeAt = (px) => {
    const seg = placed.findLast((p) => p.x0 <= px) || placed[0];
    return pxPerMs ? Math.round(seg.s + Math.min(Math.max(px - seg.x0, 0) / pxPerMs, seg.e - seg.s)) : seg.s;
  };
  // Lanes, in the order agents first got work.
  const order = ['you', lead];
  for (const c of calls) { const name = c.agent || 'unknown'; if (!order.includes(name)) order.push(name); }
  const byOrder = new Map(calls.map((c) => [c.order, c]));
  // Place each run in time first, then stack runs of one agent that overlap into rows.
  const placedRuns = calls.filter((c) => at(c.ts) !== null).map((c) => {
    const x0 = x(c.ts);
    const open = !c.doneTs && c.ok === null;
    const end = c.doneTs ? x(c.doneTs) : open ? x(t1) : x((at(c.ts) || 0) + (c.ms || 0));
    return { c, x0, x1: Math.max(end, x0 + minBar), open };
  });
  const rowsOf = new Map();
  for (const name of order) {
    const mine = placedRuns.filter((p) => (p.c.agent || 'unknown') === name).sort((a, b) => a.x0 - b.x0);
    const ends = [];
    for (const p of mine) {
      let row = ends.findIndex((e) => e + 3 <= p.x0);
      if (row === -1 && ends.length < maxRows) row = ends.length;
      if (row === -1) row = ends.indexOf(Math.min(...ends)); // more at once than rows: share the row that frees first
      ends[row] = Math.max(ends[row] ?? 0, p.x1);
      p.row = row;
    }
    rowsOf.set(name, Math.max(1, ends.length));
  }
  let laneTop = top;
  const lanes = order.map((name) => {
    const rows = rowsOf.get(name) || 1;
    const h = laneH + (rows - 1) * rowH;
    const lane = {
      name, y: laneTop + laneH / 2, top: laneTop, h, rows,
      label: name === 'you' ? 'You' : agentLabel(name),
      role: name === 'you' ? 'you' : name === lead ? 'lead' : 'agent',
      runs: name === 'you' || name === lead ? null : calls.filter((c) => (c.agent || 'unknown') === name).length,
    };
    laneTop += h;
    return lane;
  });
  const laneOf = Object.fromEntries(lanes.map((l) => [l.name, l]));
  const yOf = new Map(placedRuns.map((p) => [p.c.order, laneOf[p.c.agent || 'unknown'].y + (p.row || 0) * rowH]));
  const runs = placedRuns.map(({ c, x0, x1, open, row }) => {
    const lane = laneOf[c.agent || 'unknown'];
    const parent = c.parent !== null && c.parent !== undefined ? byOrder.get(c.parent) : null;
    const from = parent ? laneOf[parent.agent || 'unknown'] : laneOf[lead];
    const fromY = parent && yOf.has(parent.order) ? yOf.get(parent.order) : from.y;
    return {
      n: c.order, agent: c.agent || 'unknown', label: agentLabel(c.agent), lane: lane.name, y: yOf.get(c.order), row: row || 0,
      x0, x1, ok: c.ok, open, nested: Boolean(parent || c.sub), from: from.name, fromY, fromLabel: from.label,
      ms: c.ms, tokens: c.tokens, toolCalls: c.toolCalls, model: c.model || null, kinds: c.kinds || {}, turn: c.turn,
      ts: c.ts, doneTs: c.doneTs || null, current: c.current || null, running: live && open,
    };
  });
  const links = runs.flatMap((r) => {
    const dir = r.y >= r.fromY ? 1 : -1;
    const out = [{ kind: 'handoff', n: r.n, d: link(r.x0, r.fromY + dir * 9, r.x0, r.y - dir * 10) }];
    if (!r.open) out.push({ kind: r.ok === false ? 'failed' : 'answer', n: r.n, d: link(r.x1, r.y - dir * 10, r.x1, r.fromY + dir * 9) });
    return out;
  });
  const leadLane = laneOf[lead];
  const asks = turns.map((t, i) => ({ i, x: x(t.ts), ts: t.ts, origin: t.origin, kinds: t.kinds || {}, d: link(x(t.ts), laneOf.you.y + 7, x(t.ts), leadLane.y - 9) }));
  const leadBars = turns.map((t, i) => {
    const s = at(t.ts);
    const e = i === turns.length - 1 && ended !== null ? Math.max(ended, turnEnd.get(i) || s) : (turnEnd.get(i) || s);
    return { i, x0: x(s), x1: Math.max(x(e), x(s) + minBar), y: leadLane.y };
  });
  const askGroups = groupAsks(asks);
  // Labels never sit on each other: a fold's length drops to a second line, then goes (its tooltip keeps it).
  const ends = [-Infinity, -Infinity];
  const foldMarks = folds.map((f, i) => {
    const fx = placed[i].x1 + gap / 2; const text = spanText(f.ms); const left = fx - 9 - text.length * 6.2;
    const row = ends.findIndex((e) => left >= e + 16);
    if (row >= 0) ends[row] = fx - 9;
    return { x: fx, ms: f.ms, text, row };
  });
  const ticks = timeTicks(placed, pxPerMs, width);
  const nowMark = live ? { x: x(nowT), ts: detail.now, leadCurrent: detail.leadCurrent || null, leadY: leadLane.y } : null;
  return { lanes, runs, links, asks, askGroups, timeAt, xAt: x, leadBars, folds: foldMarks, ticks, width, height: laneTop + 8, busy: runs.length > BUSY_RUNS, empty: false, live, now: nowMark, t0: new Date(t0).toISOString(), t1: new Date(t1).toISOString() };
}

/** Requests drawn closer than this are one marker with a count: a click zooms on them. */
export const ASK_GAP = 12;
function groupAsks(asks) {
  const groups = [];
  for (const a of asks) {
    const last = groups.at(-1);
    if (last && a.x - last.x1 < ASK_GAP) { last.asks.push(a); last.x1 = a.x; } else groups.push({ x0: a.x, x1: a.x, asks: [a] });
  }
  return groups.map((g) => ({ ...g, x: Math.round(((g.x0 + g.x1) / 2) * 10) / 10 }));
}

// Where each stretch starts, then round times inside it when there is room; a label that would cover another is left out.
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240].map((min) => min * 60000);
const TICK_ROOM = 44;
function timeTicks(placed, pxPerMs, width) {
  const step = TICK_STEPS.find((s) => s * pxPerMs >= 110) || TICK_STEPS.at(-1);
  const all = [];
  for (const p of placed) {
    all.push({ x: p.x0, t: p.s });
    for (let t = Math.ceil(p.s / step) * step; t < p.e; t += step) if ((t - p.s) * pxPerMs >= TICK_ROOM) all.push({ x: Math.round((p.x0 + (t - p.s) * pxPerMs) * 10) / 10, t });
  }
  let end = -Infinity;
  return all.map(({ x, t }) => {
    const atEnd = x + TICK_ROOM > width;
    const left = atEnd ? x - TICK_ROOM : x;
    const label = left >= end;
    if (label) end = left + TICK_ROOM;
    return { x, ts: new Date(t).toISOString(), label, atEnd };
  });
}

/** The most a trace is widened, in times its fitted width. */
export const MAX_ZOOM = 60;
/**
 * The zoom that makes the passage from `from` to `to` (ms) fill `view` pixels: found by laying the trace
 * out, since folded quiet time does not stretch.
 */
export function zoomFor(detail, { from, to, width, view, labelW = 156 }) {
  const span = (k) => { const L = traceLayout(detail, { width: width * k }); return L.xAt(to) - L.xAt(from); };
  const room = Math.max(100, view - labelW) * 0.85;
  let low = 1; let high = MAX_ZOOM;
  for (let i = 0; i < 16; i += 1) { const mid = (low + high) / 2; if (span(mid) > room) high = mid; else low = mid; }
  return Math.round(low * 100) / 100;
}

/** The passage around one run or one request, with a little air on each side: {from, to} in ms. */
export function passageOf(detail, { run = null, turn = null }) {
  const calls = ((detail && detail.calls) || []).filter((c) => at(c.ts) !== null && (run !== null ? c.order === run : c.turn === turn));
  const asked = turn !== null ? at(((detail && detail.turnsAt) || [])[turn]?.ts) : null;
  const times = [asked, ...calls.flatMap((c) => [at(c.ts), at(c.doneTs) ?? (c.ms ? at(c.ts) + c.ms : at(c.ts))])].filter((t) => t !== null);
  if (!times.length) return null;
  const from = Math.min(...times); const to = Math.max(...times);
  const air = Math.max((to - from) * 0.08, 15000);
  return { from: from - air, to: to + air };
}

/** One of your requests in figures, for the panel beside the trace. */
export function requestModel(detail, turn) {
  const t = ((detail && detail.turnsAt) || [])[turn];
  if (!t) return null;
  const calls = ((detail && detail.calls) || []).filter((c) => c.turn === turn);
  const counts = new Map();
  for (const c of calls) counts.set(c.agent || 'unknown', (counts.get(c.agent || 'unknown') || 0) + 1);
  const start = at(t.ts);
  const end = Math.max(start, ...calls.map((c) => at(c.doneTs) ?? (c.ms ? at(c.ts) + c.ms : at(c.ts) ?? start)));
  return {
    n: turn + 1, ts: t.ts, origin: t.origin, ms: calls.length ? end - start : null,
    runs: calls.map((c) => c.order), failed: calls.filter((c) => c.ok === false).length,
    agents: [...counts].map(([agent, n]) => ({ agent, label: agentLabel(agent), n })),
  };
}

// A vertical hand-off line that leans a little, so a hand-off and its answer at the same time do not overlap.
function link(x0, y0, x1, y1) {
  const bend = Math.min(16, Math.abs(y1 - y0) / 3);
  return `M${x0} ${y0} C ${x0 + bend} ${y0 + (y1 - y0) / 3}, ${x1 + bend} ${y1 - (y1 - y0) / 3}, ${x1} ${y1}`;
}

const VERB = { ask: 'asked', brief: 'handed work to', result: 'answered', reply: 'replied to' };

/** The messages to show: only while the switch is on and the tool keeps them in one file, else none (a switch turned off hides what was read, at once). */
export function shownMessages({ on, supported, env }) {
  return on && supported && env ? messagesModel(env) : null;
}

/** GET /api/agents/work/messages -> messages with plain labels, each tied to its run (`n`) when it has one. */
export function messagesModel(env) {
  const d = (env && env.data) || {};
  const reasons = {
    'not-supported': 'This tool does not keep what its agents said to each other in a form Cairn can read (Kiro runs each agent in a session of its own).',
    'not-found': 'The session file is no longer on this computer: the tool may have cleaned it up.',
    'too-large': 'The session file is too large to read here.',
    'invalid-id': 'This session id cannot be read.',
  };
  return {
    available: Boolean(d.available),
    reason: d.available ? null : (reasons[d.reason] || 'The messages could not be read.'),
    omitted: d.omitted || 0,
    messages: (d.messages || []).map((m, i) => ({
      ...m,
      id: `m${i}`,
      fromLabel: m.from === 'you' ? 'You' : agentLabel(m.from),
      toLabel: m.to === 'you' ? 'you' : agentLabel(m.to),
      verb: VERB[m.kind] || m.kind,
      failed: m.kind === 'result' && m.ok === false,
    })),
  };
}

/** A run in words, for its aria-label and the detail panel. */
export function runWords(r) {
  const state = r.open ? 'still running or never answered' : r.ok === false ? 'came back failed' : r.ok === true ? 'answered' : 'outcome not reported';
  const time = typeof r.ms === 'number' ? ` after ${spanText(r.ms)}` : '';
  return `${r.fromLabel} handed work to ${r.label}; it ${state}${r.open ? '' : time}.`;
}

/** The tool an agent is running, in words: "Editing report.ts". */
const DOING = { read: 'Reading', edit: 'Editing', run: 'Running', web: 'Searching the web', brain: 'Using the brain', mcp: 'Using', skill: 'Loading a skill', ask: 'Asking you', other: 'Working' };
export function doingText(current) {
  if (!current) return null;
  const verb = DOING[current.kind] || 'Working';
  const title = String(current.title || '').trim();
  const text = title ? (current.kind === 'web' || current.kind === 'ask' || current.kind === 'other' ? title : `${verb} ${title}`) : verb;
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

/** Live session totals for the meter above a live trace: tokens, cost (USD, as the tool reports it) and context use. */
export function liveUsageModel(usage) {
  if (!usage) return null;
  const ctx = Number.isFinite(usage.contextUsed) && Number.isFinite(usage.contextSize) && usage.contextSize > 0 ? Math.min(1, usage.contextUsed / usage.contextSize) : null;
  return {
    tokens: Number.isFinite(usage.tokens) ? usage.tokens : null,
    costUsd: Number.isFinite(usage.costUsd) ? usage.costUsd : null,
    context: ctx,
    contextWord: ctx === null ? null : `${Math.round(ctx * 100)} % of the context window`,
    contextTone: ctx === null ? 'neutral' : ctx >= 0.9 ? 'error' : ctx >= 0.7 ? 'warn' : 'ok',
  };
}

const LOG_KIND = { you: 'You', handoff: 'Hand-off', answer: 'Answer', read: 'Read', edit: 'Edit', run: 'Run', web: 'Web', mcp: 'Tool', ask: 'Question', notice: 'Note', other: 'Step' };
export const MAX_LOG = 300;
/** The step log of a live session (Workspace's workLog(state)): the last MAX_LOG entries with plain labels. */
export function workLogModel(entries = []) {
  const list = entries.slice(-MAX_LOG);
  return {
    omitted: Math.max(0, entries.length - list.length),
    entries: list.map((e, i) => ({ ...e, id: `${entries.length - list.length + i}`, kindLabel: LOG_KIND[e.kind] || 'Step', agentLabel: e.agent === 'you' ? 'You' : agentLabel(e.agent) })),
  };
}

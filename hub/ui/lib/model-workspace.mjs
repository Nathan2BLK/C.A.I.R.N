// View models of the Workspace screen: session states in words, the session list groups, usage in each
// tool's own unit, the agents tree and the stones (tool calls) each agent laid. Pure functions.
import { fmtDurationMs, fmtInt, fmtTokens, plural } from './format.mjs';
import { optionValueName } from './workspace-events.mjs';

/** State -> { word, waymark, tone }. Blaze ("needs") only for a question waiting for the person. */
export const STATE_META = {
  'needs-you': { word: 'Needs you', waymark: 'needs', tone: 'attention' },
  working: { word: 'Working', waymark: 'info', tone: 'info' },
  starting: { word: 'Starting', waymark: 'pending', tone: 'neutral' },
  ready: { word: 'Your turn', waymark: 'ok', tone: 'ok' },
  asleep: { word: 'Asleep', waymark: 'pending', tone: 'neutral' },
  ended: { word: 'Ended', waymark: 'pending', tone: 'neutral' },
  stopped: { word: 'Stopped', waymark: 'pending', tone: 'neutral' },
  failed: { word: 'Failed', waymark: 'problem', tone: 'error' },
};
export const stateMeta = (status) => STATE_META[status] || STATE_META.ended;

const GROUPS = [
  { id: 'needs', label: 'Needs you', states: ['needs-you'] },
  { id: 'working', label: 'Working', states: ['working', 'starting'] },
  { id: 'ready', label: 'Your turn', states: ['ready'] },
  { id: 'asleep', label: 'Asleep', states: ['asleep'] },
  { id: 'ended', label: 'Ended', states: ['ended', 'stopped', 'failed'] },
];

/** Sessions grouped in list order; each group newest first; empty groups left out. */
export function groupSessions(sessions = []) {
  const newest = (a, b) => String(b.updatedAt || b.startedAt || '').localeCompare(String(a.updatedAt || a.startedAt || ''));
  return GROUPS.map((group) => ({ ...group, rows: sessions.filter((s) => group.states.includes(s.status)).sort(newest) })).filter((group) => group.rows.length);
}

/**
 * What a tool asks to do, as text to read. Copilot sends an edit as `{ fileName, diff }`: the diff itself is
 * shown, with its lines. Anything else is shown as it came, so nothing the tool sent goes unseen.
 */
export function askedInput(text) {
  let input = null;
  try { input = JSON.parse(text); } catch { return text; }
  const alone = input && typeof input === 'object' && Object.keys(input).sort().join() === 'diff,fileName';
  return alone && typeof input.diff === 'string' && typeof input.fileName === 'string' && input.diff.includes(input.fileName) ? input.diff.trim() : text;
}

export const TOOL_NAMES = { 'claude-code': 'Claude Code', copilot: 'Copilot CLI', kiro: 'Kiro CLI', codex: 'Codex' };
export const toolName = (id) => TOOL_NAMES[id] || id || 'Unknown tool';

export const LEVELS = [
  { value: 'ask', label: 'Controlled', hint: 'Every action that needs approval comes to you.' },
  { value: 'edits', label: 'Accept edits', hint: 'File edits inside the folder go ahead; commands and the rest still ask you.' },
  { value: 'auto', label: 'Assisted', hint: 'Low-risk work goes ahead alone; Cairn asks you for the rest and says why.' },
  { value: 'full', label: 'Full trust', hint: 'The agents do everything without asking, for 1 hour. Risky.' },
  { value: 'plan', label: 'Plan only', hint: 'The agent reads and plans; edits and commands are refused.' },
];
/** A level to start another session with: Full trust is given to one session, never carried over. */
export const carriedLevel = (value) => (value === 'full' ? 'ask' : value);
/** Memory in the unit people see in their system's own tools. */
export const fmtMemory = (bytes) => (!Number.isFinite(bytes) ? null : bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);

/** The "This computer" panel: the memory bar in parts of 100, and one row per open session, heaviest first. */
export function machineModel(data, now = new Date()) {
  const { memory: { total, free, cairn }, sessions, limit } = data;
  const agents = sessions.reduce((sum, s) => sum + (s.bytes ?? 0), 0);
  const used = Math.max(0, total - free);
  const part = (bytes) => Math.min(100, Math.max(0, (bytes / total) * 100));
  const mine = Math.min(used, agents + cairn);
  const rows = [...sessions].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)).map((s) => {
    const quiet = s.status === 'ready' && s.updatedAt ? Math.floor((now.getTime() - Date.parse(s.updatedAt)) / 60000) : null;
    return { id: s.id, name: sessionName(s), tool: toolName(s.tool), status: s.status, state: quiet !== null && quiet >= 1 ? `Your turn for ${quiet >= 60 ? `${Math.floor(quiet / 60)} h` : `${quiet} min`}` : stateMeta(s.status).word, memory: fmtMemory(s.bytes), programs: s.programs, canSleep: s.canSleep };
  });
  return {
    bar: { mine: part(mine), other: part(used - mine) }, total: fmtMemory(total), free: fmtMemory(free), agents: fmtMemory(agents), cairn: fmtMemory(cairn),
    measured: !sessions.length || sessions.some((s) => s.bytes !== null), tight: free / total < 0.1, open: sessions.length, limit, full: sessions.length >= limit, rows, sleepable: rows.filter((r) => r.canSleep),
  };
}

/** Whole minutes until `until`, or null when there is none. */
export const minutesLeft = (until, now = new Date()) => (until && Number.isFinite(Date.parse(until)) ? Math.max(0, Math.ceil((Date.parse(until) - now.getTime()) / 60000)) : null);
export const levelLabel = (value) => (LEVELS.find((l) => l.value === value) || LEVELS[0]).label;

export const usd = (n) => (n < 0.01 ? '< $0.01' : `$${n.toFixed(2)}`);

/**
 * Usage lines in the tool's own unit; never converted or summed across tools.
 * @returns {{ lines: Array<{ label, value, exact }>, note: string|null, context: { used, size, ratio }|null }}
 */
export function usageModel(tool, usage = {}, live = null) {
  const lines = [];
  const counted = live ? (live.inputTokens || 0) + (live.cacheWriteTokens || 0) + (live.outputTokens || 0) : 0;
  if (counted > 0) lines.push({ id: 'live', label: 'Counted live', value: `${fmtTokens(counted)} tokens`, exact: true, hint: `${plural(live.steps || 0, 'model call')}: input, cache writes and output, as the tool streams them.` });
  if (Number.isFinite(usage.costUsd)) lines.push({ id: 'cost', label: 'Spent', value: usd(usage.costUsd), exact: false });
  if (Number.isFinite(usage.inputTokens)) lines.push({ id: 'in', label: 'Tokens in', value: fmtTokens(usage.inputTokens), exact: true });
  if (Number.isFinite(usage.outputTokens)) lines.push({ id: 'out', label: 'Tokens out', value: fmtTokens(usage.outputTokens), exact: true });
  if (Number.isFinite(usage.cacheReadTokens) && usage.cacheReadTokens > 0) lines.push({ id: 'cache', label: 'Read from cache', value: fmtTokens(usage.cacheReadTokens), exact: true });
  const context = Number.isFinite(usage.contextUsed) && Number.isFinite(usage.contextSize) && usage.contextSize > 0
    ? { used: usage.contextUsed, size: usage.contextSize, ratio: Math.min(1, usage.contextUsed / usage.contextSize) } : null;
  const note = lines.length || context ? (tool === 'claude-code' && Number.isFinite(usage.costUsd) ? "Claude Code's own estimate; your plan may cover it." : null)
    : tool === 'claude-code'
      ? 'Claude Code reports what it spent at the end of each turn.'
      : `${toolName(tool)} has not reported usage yet. Usage › collect reads it from the tool's logs later.`;
  return { lines, note, context };
}

/** A path shown relative to the session folder when it is inside it. */
export function relPath(cwd, path) {
  if (!cwd || !path) return path || '';
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const base = norm(cwd);
  const full = norm(path);
  return full.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? full.slice(base.length + 1) : full;
}

/** The last segment of a folder, for compact rows. */
export const folderName = (cwd) => String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd || '';

/** Agents in tree order with their depth; the main agent first. */
export function agentTree(agents = []) {
  const out = [];
  const visit = (parent, depth) => {
    for (const agent of agents.filter((a) => (a.parent ?? null) === parent)) {
      out.push({ ...agent, depth });
      visit(agent.id, depth + 1);
    }
  };
  visit(null, 0);
  for (const agent of agents) if (!out.some((a) => a.id === agent.id)) out.push({ ...agent, depth: 1 });
  return out;
}

/** The tool calls an agent made, oldest first, as stones: { id, kind, status, title }. Capped at `max`. */
export function stonesFor(state, agentId, max = 36) {
  const id = agentId === 'main' ? null : agentId;
  const calls = state.items.filter((item) => item.kind === 'tool' && (item.agent || null) === id);
  return { stones: calls.slice(-max).map((c) => ({ id: c.id, kind: c.toolKind, status: c.status, title: c.title })), more: Math.max(0, calls.length - max) };
}

export const KIND_WORD = { read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Command', think: 'Think', fetch: 'Web', agent: 'Hand-off', plan: 'Plan', mcp: 'Cairn or MCP tool', other: 'Tool' };
export const KIND_ICON = { read: 'eye', edit: 'edit', delete: 'minus', move: 'route', search: 'search', execute: 'terminal', think: 'spark', fetch: 'external', agent: 'team', plan: 'layout', mcp: 'pack', other: 'dot' };

/** One line about an agent: calls by kind in words. */
/** An agent's live consumption: tokens (input + cache writes + output) and its model, or null. */
export function agentTokens(agent, total = 0) {
  const t = agent.tokens;
  if (!t) return null;
  const tokens = (t.inputTokens || 0) + (t.cacheWriteTokens || 0) + (t.outputTokens || 0);
  if (!tokens) return null;
  const model = agent.model ? String(agent.model).replace(/^claude-/, '') : null;
  return { tokens, label: `${fmtTokens(tokens)} tokens${model ? `, ${model}` : ''}`, share: total > 0 ? Math.min(1, tokens / total) : 0 };
}

export function agentLine(agent) {
  const kinds = Object.entries(agent.kinds || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind, n]) => `${fmtInt(n)} ${KIND_WORD[kind]?.toLowerCase() || kind}`);
  return agent.calls ? `${plural(agent.calls, 'tool call')}${kinds.length ? `: ${kinds.join(', ')}` : ''}` : 'No tool calls yet';
}

/** Who answered a permission question, in words. */
export function outcomeWords(item, tool) {
  const who = item.by === 'cairn' ? 'Cairn' : item.by === 'tool' ? toolName(tool) : 'You';
  // Cairn answered in the person's place: say on what ground.
  const why = item.by === 'cairn' && item.why ? ` (${item.why.replace(/\.$/, '')})` : '';
  if (item.outcome === 'allowed') return `${item.by === 'tool' ? 'Allowed' : `Allowed by ${who === 'You' ? 'you' : who}`}${why}`;
  if (item.outcome === 'denied') return `Denied by ${who === 'You' ? 'you' : who}${why}`;
  if (item.outcome === 'cancelled') return 'Withdrawn: the turn ended before an answer';
  return 'Waiting for your answer';
}

const TRACE_KIND = { read: 'read', search: 'read', edit: 'edit', delete: 'edit', move: 'edit', execute: 'run', fetch: 'web', mcp: 'mcp' };
const traceKinds = (kinds = {}) => {
  const out = { read: 0, edit: 0, run: 0, web: 0, brain: 0, mcp: 0, skill: 0, ask: 0, other: 0 };
  for (const [kind, n] of Object.entries(kinds)) out[TRACE_KIND[kind] ?? 'other'] += n;
  return out;
};
/** Tokens in Cairn's Claude Code unit: input + cache writes + output (cache reads are not counted). */
const traceTokens = (t) => (t ? (t.inputTokens || 0) + (t.cacheWriteTokens || 0) + (t.outputTokens || 0) : null);

/**
 * A live session in the shape the Team › Work trace draws (one row per agent, one slab per run):
 * { lead, ended, turnsAt: [{ ts, origin }], calls: [{ order, agent, parent, turn, ts, doneTs, ok, ms, tokens, toolCalls, model, kinds }] }.
 * A run still going has no doneTs and ok null, so the trace draws it growing.
 */
export function workTraceDetail(state, { now = Date.now() } = {}) {
  if (!state) return null;
  const turnsAt = state.items.filter((item) => item.kind === 'user' && item.at).map((item) => ({ ts: item.at, origin: 'you' }));
  const turnOf = (ts) => {
    let turn = 0;
    turnsAt.forEach((t, n) => { if (ts && t.ts <= ts) turn = n; });
    return turn;
  };
  const subs = state.agents.filter((agent) => agent.id !== 'main');
  const order = new Map(subs.map((agent, n) => [agent.id, n + 1]));
  const calls = subs.map((agent) => {
    const end = agent.end || null;
    const ms = agent.start ? Math.max(0, Date.parse(end || new Date(now).toISOString()) - Date.parse(agent.start)) : null;
    return {
      order: order.get(agent.id), agent: agent.name, parent: agent.parent && agent.parent !== 'main' ? order.get(agent.parent) ?? null : null,
      turn: turnOf(agent.start), ts: agent.start, doneTs: end, ok: end ? agent.ok !== false : null, ms: Number.isFinite(ms) ? ms : null,
      tokens: traceTokens(agent.tokens), toolCalls: agent.calls, model: agent.model ?? null, kinds: traceKinds(agent.kinds),
    };
  });
  const main = state.agents.find((agent) => agent.id === 'main');
  const current = (id) => {
    for (let i = state.items.length - 1; i >= 0; i -= 1) {
      const item = state.items[i];
      if (item.kind === 'tool' && (item.agent || 'main') === id && (item.status === 'pending' || item.status === 'in_progress') && item.toolKind !== 'agent') {
        return { kind: TRACE_KIND[item.toolKind] ?? 'other', title: item.title };
      }
    }
    return null;
  };
  subs.forEach((agent, n) => { calls[n].current = calls[n].doneTs ? null : current(agent.id); });
  const live = !state.endReason && Boolean(state.turnOpen);
  const counted = state.live ? traceTokens(state.live) : null;
  return {
    lead: main?.name || 'Main agent', ended: Boolean(state.endReason), turnsAt, calls,
    live, now: new Date(now).toISOString(), leadCurrent: live ? current('main') : null,
    usage: { tokens: counted || null, costUsd: state.usage?.costUsd ?? null, contextUsed: state.usage?.contextUsed ?? null, contextSize: state.usage?.contextSize ?? null },
  };
}

/** A plain-language step log for the trace: [{ ts, agent, kind, text }], newest last. */
export function workLog(state, { limit = 200 } = {}) {
  if (!state) return [];
  const nameOf = (id) => state.agents.find((agent) => agent.id === (id || 'main'))?.name || 'Main agent';
  const out = [];
  for (const item of state.items) {
    if (item.kind === 'user') out.push({ ts: item.at, agent: 'You', kind: 'you', text: item.text });
    else if (item.kind === 'tool') {
      const kind = item.toolKind === 'agent' ? 'handoff' : TRACE_KIND[item.toolKind] ?? 'other';
      const failed = item.status === 'failed' ? ' (failed)' : '';
      out.push({ ts: item.at, agent: nameOf(item.agent), kind, text: `${item.title}${failed}` });
    } else if (item.kind === 'permission') out.push({ ts: item.at, agent: nameOf(item.agent), kind: 'ask', text: `${item.title}: ${outcomeWords(item, state.tool)}` });
    else if (item.kind === 'assistant' && !item.streaming) out.push({ ts: item.at, agent: nameOf(item.agent), kind: 'answer', text: String(item.text || '').split('\n')[0].slice(0, 160) });
    else if (item.kind === 'notice') out.push({ ts: item.at, agent: toolName(state.tool), kind: 'notice', text: item.text });
  }
  return out.slice(-limit);
}

/**
 * Cards for the sessions that got the same task (a comparison group), in a fixed order by tool name so none
 * comes first. Figures stay in each tool's own unit: never converted, never ranked across tools.
 */
export function compareModel(rows = []) {
  return [...rows].sort((a, b) => toolName(a.tool).localeCompare(toolName(b.tool))).map((row) => {
    const meta = stateMeta(row.status);
    const u = row.usage || {};
    const live = row.live || {};
    const counted = (live.inputTokens || 0) + (live.cacheWriteTokens || 0) + (live.outputTokens || 0);
    const figures = [
      plural(row.calls || 0, 'tool call'),
      Number.isFinite(u.costUsd) ? usd(u.costUsd) : null,
      counted ? `${fmtTokens(counted)} tokens` : null,
      Number.isFinite(u.contextUsed) && u.contextSize ? `${Math.round((100 * u.contextUsed) / u.contextSize)} % context` : null,
    ].filter(Boolean).join(', ');
    return { id: row.id, tool: toolName(row.tool), status: row.status, state: meta.word, figures };
  });
}

/** Cairn's coordinator, under the name each tool knows it by. */
const COORDINATOR = /^(?:cairn[:-])?coordinator$/;

/**
 * Whether a session works with Cairn's team, in words: the coordinator leads it and hands work to the others.
 * `agentActive` is what the tool answered: false when it started as its own agent although Cairn asked.
 * @returns {{ used: boolean, label: string, text: string }}
 */
export function teamState(state, tool = null) {
  const name = tool?.name || toolName(state?.tool);
  const asked = state?.agentName || null;
  if (asked && state.agentActive === false) return { used: false, label: 'Without the Cairn team', text: `Cairn asked for its coordinator, but ${name} started as its own agent.` };
  if (!asked) return { used: false, label: 'Without the Cairn team', text: tool?.defaultAgent ? `This session uses ${name}'s own agent, without the Cairn team.` : `This session uses ${name}'s own agent. Set Cairn up in ${name} to work with its team here.` };
  if (!COORDINATOR.test(asked)) return { used: true, label: `Agent: ${asked.replace(/^cairn[:-]/, '')}`, text: `This session runs as ${asked}.` };
  const helpers = Math.max(0, (state.agents?.length ?? 1) - 1);
  const did = helpers ? `${plural(helpers, 'agent')} worked with it so far.` : 'It has not handed anything over yet.';
  const leads = state.agentActive ? 'The Cairn coordinator leads this session and hands work to the other Cairn agents.'
    : `Cairn asked ${name} to start as its coordinator, who hands work to the other Cairn agents. ${name} has not confirmed it.`;
  return { used: true, label: 'Cairn team', text: `${leads} ${did}` };
}

/** A session that was to carry a conversation on, and ended or failed before its tool did anything. */
export const handoverFailed = (state) => Boolean(state.from) && (Boolean(state.endReason) || state.errors > 0)
  && !state.items.some((item) => (item.kind === 'assistant' && item.text) || item.kind === 'tool');

/** The tools a conversation can go on in: every other tool found, and this one with Cairn's team when it runs without. */
export function switchTargets(state, tools = []) {
  const used = teamState(state).used;
  return tools.filter((t) => t.found && !t.ignored && (t.id !== state.tool || (!used && t.defaultAgent)))
    .map((t) => ({ id: t.id, agent: t.defaultAgent || null, name: t.name, same: t.id === state.tool, label: t.id === state.tool ? `${t.name}, with the Cairn team` : t.name, team: Boolean(t.defaultAgent) }));
}

/** The name a session goes by: the tool's own name for it when the tool gave one, else Cairn's (the first message). */
export const sessionName = (s) => s?.toolTitle || s?.title || 'New session';

/**
 * One plain sentence saying what sending the first message will do, for the new-session draft.
 * @param {{ tools: Array<{ id, name }>, level: string, agent: string|null, model: string|null, folder: string }} draft
 */
export function draftSentence({ tools = [], level = 'ask', agent = null, model = null, folder = '', place = 'folder' } = {}) {
  const names = tools.map((t) => t.name || toolName(t.id));
  if (!names.length) return 'Pick a tool to start.';
  const where = !folder ? 'without a project folder' : place === 'copy' ? `on a separate copy of ${folderName(folder)}` : `in ${folderName(folder)}`;
  const who = agent ? `as ${agent}` : "with the tool's own agent";
  const modelName = model && model !== 'default' ? model : null;
  const how = level === 'plan' ? 'reads and plans; edits and commands are refused'
    : level === 'edits' ? `edits files ${place === 'copy' && folder ? 'on the copy' : 'in the folder'} without asking; commands still ask you`
      : level === 'auto' ? 'does low-risk work alone; the rest asks you'
        : level === 'full' ? 'acts without asking you, for 1 hour'
          : 'asks you before anything that needs approval';
  return `${names[0]} starts ${where} ${who}${modelName ? ` on ${modelName}` : ''}, and ${how}.`;
}

// ---------- The conversation, at the level of detail the person chose ----------

/** Where a session works, in words: "No folder" for a chat started without one. */
// A session on a separate copy is named after the person's folder (`source`), never after the copy's own path.
export const folderLabel = (s) => (s?.scratch ? 'No folder' : folderName(s?.source || s?.cwd) || 'No folder');

/** The words for where a session works, when it is not simply its folder. */
export const placeWord = (s) => (s?.place === 'copy' ? 'On a separate copy' : null);

const WORK_WORDS = {
  read: (n) => `read ${plural(n, 'file')}`,
  edit: (n) => `edited ${plural(n, 'file')}`,
  delete: (n) => `deleted ${plural(n, 'file')}`,
  move: (n) => `moved ${plural(n, 'file')}`,
  search: (n) => `searched ${n === 1 ? 'once' : `${fmtInt(n)} times`}`,
  execute: (n) => `ran ${plural(n, 'command')}`,
  fetch: (n) => `went online ${n === 1 ? 'once' : `${fmtInt(n)} times`}`,
  agent: (n) => `handed off ${n === 1 ? 'once' : `${fmtInt(n)} times`}`,
  mcp: (n) => `used ${plural(n, 'connected tool')}`,
  plan: () => 'updated the plan',
  other: (n) => `used ${plural(n, 'tool')}`,
};
const WORK_ORDER = ['agent', 'read', 'search', 'edit', 'delete', 'move', 'execute', 'fetch', 'mcp', 'plan', 'other'];

/**
 * One line for a run of steps: "Read 3 files, ran 2 commands, edited 1 file", how long it took, what failed.
 * @returns {{ text: string, ms: number|null, failed: number, calls: number, asked: number }}
 */
export function workSummary(items = []) {
  const counts = {};
  let failed = 0; let thoughts = 0; let asked = 0; let first = null; let last = null;
  for (const item of items) {
    const at = item.at ? Date.parse(item.at) : NaN;
    const end = item.endedAt ? Date.parse(item.endedAt) : item.resolvedAt ? Date.parse(item.resolvedAt) : at;
    if (Number.isFinite(at)) first = first === null ? at : Math.min(first, at);
    if (Number.isFinite(end)) last = last === null ? end : Math.max(last, end);
    if (item.kind === 'tool') {
      const kind = WORK_WORDS[item.toolKind] ? item.toolKind : item.toolKind === 'think' ? null : 'other';
      if (kind) counts[kind] = (counts[kind] || 0) + 1; else thoughts += 1;
      if (item.status === 'failed') failed += 1;
    } else if (item.kind === 'thought') thoughts += 1;
    else if (item.kind === 'permission') asked += 1;
  }
  const parts = WORK_ORDER.filter((kind) => counts[kind]).map((kind) => WORK_WORDS[kind](counts[kind]));
  const calls = Object.values(counts).reduce((sum, n) => sum + n, 0);
  let text = parts.length ? parts.join(', ') : thoughts ? 'thought it through' : asked ? `asked you ${asked === 1 ? 'once' : `${fmtInt(asked)} times`}` : 'worked';
  text = text[0].toUpperCase() + text.slice(1);
  return { text, ms: first !== null && last !== null && last > first ? last - first : null, failed, calls, asked };
}

/**
 * The session as the blocks the conversation draws, for a level of detail:
 *   essentials  your messages and the main agent's answers; everything in between is one "work" block, closed
 *   steps       the same blocks, open: one line per step
 *   everything  open, each step showing what it ran and returned
 * A question waiting for the person and warnings or errors always stand on their own, at every level.
 * @returns {Array<{ type: 'user'|'answer'|'work'|'ask'|'notice', id, item?, items?, summary?, running? }>}
 */
export function conversationBlocks(state, { detail = 'steps', thinking = true } = {}) {
  if (!state) return [];
  const blocks = [];
  let work = null;
  const flush = () => { if (work) { blocks.push(work); work = null; } };
  const intoWork = (item) => {
    if (!work) work = { type: 'work', id: `work-${item.id}`, items: [] };
    work.items.push(item);
  };
  for (const item of state.items) {
    if (item.kind === 'user') { flush(); blocks.push({ type: 'user', id: item.id, item }); continue; }
    if (item.kind === 'assistant') {
      // A sub-agent's words are part of the work; the main agent's are the answer.
      if (item.agent) intoWork(item); else { flush(); blocks.push({ type: 'answer', id: item.id, item }); }
      continue;
    }
    if (item.kind === 'thought') { if (thinking) intoWork(item); continue; }
    if (item.kind === 'tool') { intoWork(item); continue; }
    if (item.kind === 'permission') {
      if (!item.outcome) { flush(); blocks.push({ type: 'ask', id: item.id, item }); } else intoWork(item);
      continue;
    }
    if (item.kind === 'notice') {
      if (item.level === 'info') { if (detail !== 'essentials') intoWork(item); continue; }
      flush(); blocks.push({ type: 'notice', id: item.id, item });
    }
  }
  flush();
  const live = Boolean(state.turnOpen) && !state.endReason;
  blocks.forEach((block, at) => {
    if (block.type !== 'work') return;
    block.summary = workSummary(block.items);
    block.running = live && at === blocks.length - 1;
    const current = [...block.items].reverse().find((item) => item.kind === 'tool' && (item.status === 'pending' || item.status === 'in_progress'));
    block.now = block.running ? (current?.title ?? null) : null;
  });
  return blocks;
}

/** How long a duration reads beside a work block: nothing under a second. */
export const workTime = (ms) => (Number.isFinite(ms) && ms >= 1000 ? fmtDurationMs(ms) : null);

// ---------- Session list: search, pins, grouping the way the person chose ----------

/** Sessions whose name, tool, folder or last words hold every word of `query`. */
export function filterSessions(sessions = [], query = '') {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return sessions;
  return sessions.filter((s) => {
    const hay = `${sessionName(s)} ${s.title ?? ''} ${toolName(s.tool)} ${folderLabel(s)} ${s.last ?? ''}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

const newestFirst = (a, b) => String(b.updatedAt || b.startedAt || '').localeCompare(String(a.updatedAt || a.startedAt || ''));

/**
 * Sessions in the groups the list shows. Pinned ones come first in their own group; a session that needs the
 * person is never hidden in a later group: with `folder` or `tool` grouping, "Needs you" still leads.
 * `folder` groups by project: with `projects` (the hub's list) two folders of the same name stay apart, and the group
 * carries its `project`.
 * @param {'state'|'folder'|'tool'} groupBy
 */
export function groupSessionsBy(sessions = [], groupBy = 'state', pinned = [], projects = []) {
  const pins = new Set(pinned);
  const out = [];
  const pinnedRows = sessions.filter((s) => pins.has(s.id)).sort(newestFirst);
  if (pinnedRows.length) out.push({ id: 'pinned', label: 'Pinned', rows: pinnedRows });
  const rest = sessions.filter((s) => !pins.has(s.id));
  if (groupBy === 'state') return [...out, ...groupSessions(rest)];
  const needs = rest.filter((s) => s.status === 'needs-you').sort(newestFirst);
  if (needs.length) out.push({ id: 'needs', label: 'Needs you', rows: needs });
  const others = rest.filter((s) => s.status !== 'needs-you');
  const keyOf = (s) => (groupBy === 'tool' ? toolName(s.tool) : s.scratch ? 'Chats' : folderName(s.source || s.cwd) || 'Chats');
  const groups = new Map();
  const known = new Map(groupBy === 'folder' ? projects.map((p) => [p.id, p]) : []);
  for (const s of [...others].sort(newestFirst)) {
    const key = known.get(s.project) ?? keyOf(s);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  // Chats (no folder) first, then by the most recent session of each group.
  const entries = [...groups.entries()].sort((a, b) => Number(b[0] === 'Chats') - Number(a[0] === 'Chats'));
  for (const [label, rows] of entries) out.push(typeof label === 'object' ? { id: label.id, label: label.name, project: label, rows } : { id: `g-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, label, rows });
  return out;
}

// ---------- Options (model, effort, speed, mode) ----------

export const optionOf = (options = [], category) => options.find((option) => option.category === category) ?? null;

/** What a chip shows for an option: the chosen value's name, short. */
export function optionLabel(option, value = option?.value) {
  if (!option) return 'Tool default';
  const name = optionValueName({ ...option, value });
  return String(name).replace(/^Claude Code’s default$/, 'Default');
}

/** Choices of an option whose name, value or description hold `query`, kept in the tool's order and groups. */
export function searchChoices(option, query = '') {
  const q = String(query).trim().toLowerCase();
  const list = option?.choices ?? [];
  const hits = q ? list.filter((c) => `${c.name} ${c.value} ${c.description ?? ''} ${c.group ?? ''}`.toLowerCase().includes(q)) : list;
  const groups = [];
  for (const choice of hits) {
    const label = choice.group ?? null;
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.choices.push(choice); else groups.push({ label, choices: [choice] });
  }
  return groups;
}

/** Ways to begin, shown under the first message box. `needsCairn`: only when Cairn's team is in the tool. */
export const STARTERS = [
  { id: 'ask', icon: 'spark', title: 'Ask something', body: 'A question, an idea, a text to improve. No folder needed.', text: '' },
  { id: 'project', icon: 'editor', title: 'Work in a project', body: 'Pick a folder: the agents read it, and change it when you allow it.', folder: true },
  { id: 'create', icon: 'team', title: 'Make an agent or a skill', body: 'The coach asks what you need and builds it with you.', text: 'Ask the coach to create an agent, skill, mode, rule or pack for my Cairn team with the create skill and Cairn\'s checks: ', needsCairn: true },
  { id: 'compare', icon: 'route', title: 'Compare tools or models', body: 'The same task, each on its own copy. Keep one, or pieces of each.', compare: true },
];

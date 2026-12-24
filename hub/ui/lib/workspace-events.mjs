// Workspace sessions: the one event model every driver speaks, and the reducer that folds events into the
// state a screen shows. Pure (no DOM, no Node), shared by the hub server (core/workspace) and the UI.
//
// An event is { seq, at, type, ... }. `seq` grows by one per session; `at` is an ISO time.
//   session.started  { tool, cwd, command, agentName, mode, model, toolSessionId, resumed }
//   session.info     { model, version, toolSessionId, toolTitle, tools, mcpServers, capabilities, modes, models }
//                    toolTitle: the name the tool gave the session (Claude Code's title, ACP session_info_update)
//                    agentActive: whether the tool really runs as the asked agent (true, false; null: it does not say)
//   session.settings { mode, model }                    approvals or model changed while the session runs
//   session.linked   { from | to, tool, title, brief }  the conversation came from, or went on in, another tool's session;
//                    brief: what the new tool was told of it
//   session.options  { options: [{ id, name, category, type, value, live, description, choices: [{ value, name, description, group }] }] }
//                    what the tool lets the person choose in this session (model, effort, speed, mode...), whole list
//                    each time. category: model | effort | speed | mode | other. live: changeable while it runs.
//   turn.started     { turn, text }                     a message the person sent
//   message.delta    { id, agent, text }                assistant text being written (appended)
//   message          { id, agent, text }                assistant text, final (replaces)
//   thought.delta    { id, agent, text } / thought { id, agent, text }
//   tool.call        { id, agent, name, kind, title, detail, locations, status, command?, background? }
//                    command: the whole command of a shell call (the title is cut); background: left running
//   tool.update      { id, status, title, output, locations, exit? }
//                    exit: the command's exit status, only when the tool says it; output keeps its start and its end
//   agent.started    { id, parent, name, description }  a sub-agent (id = the tool call that started it)
//   agent.ended      { id, ok }
//   plan             { entries: [{ text, status }] }
//   permission.request  { id, callId, title, detail, kind, pagesOnly, options: [{ id, label, kind }], risk: { level, reason, actions }, why }
//                       (pagesOnly: all the tool said about this call is a web page to open or a web search)
//   permission.resolved { id, optionId, outcome, by, why }   outcome: allowed | denied | cancelled
//   usage            { costUsd, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, contextUsed, contextSize }
//                    session totals as the tool reports them (Claude Code: at the end of each turn; ACP: usage_update).
//   usage + step     { step, agent, model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
//                    one model call while it streams (Claude Code). The same step id may come again with larger
//                    numbers: it replaces, never adds, so live counters per agent stay exact.
//                    contextPercent: the share of the context used, for a tool that gives only that (Kiro CLI)
//                    cacheTtl (with step): seconds the provider keeps the conversation at a low price (Claude Code)
//   context          { used, size, limit, exact, model, parts: [{ id, tokens, items: [{ name, tokens }], more }] }
//                    what fills the context (context-model.mjs); limit: where the tool summarises by itself
//   context.summary  { before, after, trigger }        the tool summarised the conversation to make room
//   turn.ended       { turn, stop, durationMs, error, signedOut? } (signedOut: the tool refused for want of a sign-in)
//   notice           { level: info | warn | error, text }
//   session.ended    { code, signal, reason: done | stopped | failed | lost, signedOut?, asleep? }   asleep: stopped to free memory
// Unknown types are counted and otherwise ignored, so a newer driver never breaks an older screen.

import { contextSummary, emptyContext, foldSummary, foldTotal, foldTurn } from './context-model.mjs';

import { proofSummary } from './proof.mjs';
import { repairRounds } from './rounds.mjs';

// A tool that names a session after its first words picks up the summary Cairn put before them (core/workspace/handover.mjs).
const BRIEF_START = /^(This goes on from a conversation the person had|You take over work the person started|You are taking over a conversation the person had) with /;

export const EVENT_TYPES = Object.freeze([
  'session.started', 'session.info', 'session.settings', 'session.options', 'session.linked', 'turn.started', 'message.delta', 'message', 'thought.delta', 'thought',
  'tool.call', 'tool.update', 'agent.started', 'agent.ended', 'plan', 'permission.request', 'permission.resolved',
  'usage', 'context', 'context.summary', 'turn.ended', 'notice', 'session.ended',
]);

/** Tool call kinds (the ACP kinds plus agent, plan and mcp). */
export const TOOL_KINDS = Object.freeze(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'agent', 'plan', 'mcp', 'other']);

/** Session states, in the order the list shows them. */
export const SESSION_STATES = Object.freeze(['needs-you', 'working', 'starting', 'ready', 'asleep', 'ended', 'failed', 'stopped']);

const MAX_TEXT = 200_000; // per timeline entry, so one runaway stream cannot eat the page

export function emptySession(meta = {}) {
  return {
    id: meta.id ?? null,
    tool: meta.tool ?? null,
    cwd: meta.cwd ?? null,
    title: meta.title ?? null,
    command: meta.command ?? null,
    agentName: meta.agentName ?? null,
    agentActive: null,
    from: null,
    to: null,
    brief: null,
    mode: meta.mode ?? null,
    trustUntil: null, // when Full trust ends
    model: meta.model ?? null,
    toolSessionId: meta.toolSessionId ?? null,
    toolTitle: meta.toolTitle ?? null,
    group: meta.group ?? null,
    scratch: Boolean(meta.scratch),
    // 'copy': the session works on a separate copy of `source` (the person's folder); `cwd` is the copy.
    place: meta.place ?? null,
    source: meta.source ?? null,
    options: [],
    version: null,
    status: 'starting',
    startedAt: meta.startedAt ?? null,
    updatedAt: meta.startedAt ?? null,
    endedAt: null,
    endReason: null,
    asleep: false,
    turn: 0,
    turnOpen: false,
    turnStartedAt: null,
    items: [],
    index: {},
    agents: [{ id: 'main', parent: null, name: meta.agentName || 'Main agent', description: null, status: 'idle', start: meta.startedAt ?? null, end: null, calls: 0, kinds: {}, last: null, ok: null, tokens: null, steps: 0, model: null, context: null }],
    plan: [],
    pending: [],
    usage: { costUsd: null, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, contextUsed: null, contextSize: null },
    live: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, steps: 0 },
    stepUsage: {},
    context: emptyContext(),
    files: [],
    lastSeq: 0,
    unknown: 0,
    errors: 0,
    signedOut: false,
  };
}

const MODE_WORDS = { ask: 'Controlled', edits: 'Accept edits', plan: 'Plan only', auto: 'Assisted', full: 'Full trust' };

const agentOf = (state, id) => state.agents.find((agent) => agent.id === (id || 'main')) || state.agents[0];

function push(state, item) {
  state.index[item.id] = state.items.length;
  state.items.push(item);
  return item;
}

/** Whether the last thing shown is already this error. */
function saidLast(state, text) {
  const last = state.items.at(-1);
  return last?.kind === 'notice' && last.level === 'error' && last.text === text;
}

function itemById(state, id) {
  const at = state.index[id];
  return at === undefined ? null : state.items[at];
}

function clip(text) {
  const value = String(text ?? '');
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}\n… (cut at ${MAX_TEXT} characters)` : value;
}

function addFiles(state, locations) {
  for (const path of Array.isArray(locations) ? locations : []) {
    if (typeof path === 'string' && path && !state.files.includes(path)) state.files.push(path);
  }
}

const STEP_KEYS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];

/** One model call's usage: replaces the step's earlier numbers, on the agent and on the live session total. */
function foldStep(state, event) {
  const id = String(event.step);
  const before = state.stepUsage[id] || null;
  const now = { agent: before?.agent ?? (event.agent || 'main') };
  for (const key of STEP_KEYS) now[key] = Number.isFinite(event[key]) ? Math.max(event[key], before?.[key] ?? 0) : before?.[key] ?? 0;
  state.stepUsage[id] = now;
  const agent = agentOf(state, now.agent);
  agent.tokens ??= { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const key of STEP_KEYS) {
    const delta = now[key] - (before?.[key] ?? 0);
    agent.tokens[key] += delta;
    state.live[key] += delta;
  }
  if (!before) { agent.steps += 1; state.live.steps += 1; }
  if (event.model) agent.model = event.model;
  // What one call sent and got back is what its context holds.
  const sent = now.inputTokens + now.cacheReadTokens + now.cacheWriteTokens;
  if (!sent) return;
  const used = sent + now.outputTokens;
  agent.context = used;
  if (agent.id !== 'main') return;
  state.context ??= emptyContext();
  foldTotal(state.context, { used, model: event.model });
  state.usage.contextUsed = used;
  state.context.calledAt = event.at ?? state.context.calledAt;
  if (Number.isFinite(event.cacheTtl)) state.context.cacheTtl = event.cacheTtl;
}

/** The conversation was summarised: say it where it happened, with what it freed. */
function summarised(state, event, { before, after, trigger = 'auto' }) {
  foldSummary(state.context, { after, items: state.items.length });
  const k = (n) => (n < 1000 ? String(n) : `${Math.round(n / 1000)}k`);
  const sizes = Number.isFinite(before) && Number.isFinite(after) ? `: ${k(before)} tokens became ${k(after)}` : '';
  push(state, { id: `sum-${event.seq ?? state.items.length}`, kind: 'notice', level: 'info', at: event.at ?? null, turn: state.turn, text: `The tool summarised this conversation ${trigger === 'manual' ? 'when asked' : 'by itself to make room'}${sizes}. Details may be missing from its memory.` });
}

function deriveStatus(state) {
  if (state.asleep && state.endReason === 'stopped') return 'asleep';
  if (state.endReason) return state.endReason === 'done' ? 'ended' : state.endReason === 'lost' ? 'ended' : state.endReason;
  if (state.pending.length) return 'needs-you';
  if (state.turnOpen) return 'working';
  return state.turn > 0 ? 'ready' : 'starting';
}

/**
 * Fold one event into `state` (mutates and returns it). Events at or below `state.lastSeq` are skipped,
 * so replaying an overlapping page is harmless.
 */
export function applyEvent(state, event) {
  if (!event || typeof event !== 'object') return state;
  if (Number.isFinite(event.seq)) {
    if (event.seq <= state.lastSeq) return state;
    state.lastSeq = event.seq;
  }
  // Reading the context is Cairn's own question, not activity: it must not keep a session awake.
  if (event.at && event.type !== 'context') state.updatedAt = event.at;
  switch (event.type) {
    case 'session.started':
      for (const key of ['tool', 'cwd', 'command', 'agentName', 'mode', 'model', 'toolSessionId']) if (event[key] != null) state[key] = event[key];
      if (event.scratch) state.scratch = true;
      state.trustUntil = event.until ?? null;
      state.agentActive = null;
      if (!state.startedAt) state.startedAt = event.at ?? null;
      state.agents[0].start = state.agents[0].start ?? event.at ?? null;
      if (event.agentName) state.agents[0].name = event.agentName;
      state.endReason = null; state.endedAt = null; state.asleep = false;
      if (event.resumed) push(state, { id: `resume-${event.seq}`, kind: 'notice', level: 'info', text: 'Session continued.', at: event.at });
      break;
    case 'session.info':
      for (const key of ['model', 'version', 'toolSessionId', 'toolTitle']) if (event[key] != null && !(key === 'toolTitle' && BRIEF_START.test(event[key]))) state[key] = event[key];
      if (typeof event.agentActive === 'boolean') {
        state.agentActive = event.agentActive;
        if (!event.agentActive) state.agents[0].name = 'Main agent';
      }
      if (Array.isArray(event.mcpServers)) state.mcpServers = event.mcpServers;
      if (Array.isArray(event.modes)) state.modes = event.modes;
      break;
    case 'session.settings': {
      const changes = [];
      if (event.mode) state.trustUntil = event.until ?? null;
      if (event.mode && event.mode !== state.mode) { state.mode = event.mode; changes.push(`approvals: ${MODE_WORDS[event.mode] ?? event.mode}`); }
      if (event.model !== undefined && event.model !== state.model) { state.model = event.model; changes.push(`model: ${event.model ?? 'the tool’s default'}`); }
      if (changes.length) push(state, { id: `set-${event.seq}`, kind: 'notice', level: 'info', at: event.at ?? null, turn: state.turn, text: event.by === 'time' ? `The time of Full trust is over. Now ${changes.join(', ')}.` : `You changed ${changes.join(', ')}.` });
      break;
    }
    case 'session.options': {
      const before = new Map(state.options.map((option) => [option.id, option.value]));
      state.options = normalizeOptions(event.options);
      const model = state.options.find((option) => option.category === 'model');
      if (model && model.value != null) state.model = String(model.value) === 'default' ? null : String(model.value);
      // Say it in the conversation only when the person asked for the change.
      if (event.by === 'you') {
        const changed = state.options.filter((option) => before.has(option.id) && before.get(option.id) !== option.value);
        if (changed.length) push(state, { id: `opt-${event.seq}`, kind: 'notice', level: 'info', at: event.at ?? null, turn: state.turn, text: `You changed ${changed.map((option) => `${option.name.toLowerCase()}: ${optionValueName(option)}`).join(', ')}.` });
      }
      break;
    }
    case 'session.linked':
      if (event.to) state.to = { id: event.to, tool: event.tool ?? null };
      if (event.from) {
        state.from = { id: event.from, tool: event.tool ?? null };
        state.brief = typeof event.brief === 'string' ? clip(event.brief) : null;
        state.from.fresh = event.fresh === true;
        if (event.title && !state.title) state.title = String(event.title).split(/\r?\n/)[0].slice(0, 90);
      }
      break;
    case 'turn.started': {
      state.turn = event.turn ?? state.turn + 1;
      state.turnOpen = true;
      state.turnStartedAt = event.at ?? null;
      if (!state.title && event.text) state.title = String(event.text).split(/\r?\n/)[0].slice(0, 90);
      push(state, { id: `user-${state.turn}-${event.seq ?? state.items.length}`, kind: 'user', text: clip(event.text), at: event.at, turn: state.turn });
      const main = state.agents[0];
      main.status = 'working';
      break;
    }
    case 'message.delta':
    case 'thought.delta': {
      const kind = event.type === 'message.delta' ? 'assistant' : 'thought';
      const id = event.id || `${kind}-${state.turn}`;
      const item = itemById(state, id) || push(state, { id, kind, agent: event.agent || null, text: '', at: event.at, turn: state.turn, streaming: true });
      item.text = clip(item.text + String(event.text ?? ''));
      item.streaming = true;
      touchAgent(state, event.agent, event.at, kind === 'assistant' ? 'Writing' : 'Thinking');
      break;
    }
    case 'message':
    case 'thought': {
      const kind = event.type === 'message' ? 'assistant' : 'thought';
      const id = event.id || `${kind}-${state.turn}-${event.seq}`;
      const item = itemById(state, id) || push(state, { id, kind, agent: event.agent || null, text: '', at: event.at, turn: state.turn });
      item.text = clip(event.text);
      item.streaming = false;
      touchAgent(state, event.agent, event.at, kind === 'assistant' ? 'Wrote a reply' : 'Thought');
      break;
    }
    case 'tool.call': {
      const existing = itemById(state, event.id);
      const item = existing || push(state, { id: event.id, kind: 'tool', agent: event.agent || null, at: event.at, turn: state.turn, status: 'pending', output: null });
      Object.assign(item, {
        name: event.name ?? item.name ?? null,
        toolKind: TOOL_KINDS.includes(event.kind) ? event.kind : item.toolKind || 'other',
        title: event.title ?? item.title ?? event.name ?? 'Tool call',
        detail: event.detail ?? item.detail ?? null,
        locations: Array.isArray(event.locations) ? event.locations : item.locations || [],
        status: event.status || item.status || 'pending',
        command: typeof event.command === 'string' ? event.command : item.command ?? null,
        background: event.background === true || item.background === true,
      });
      addFiles(state, item.toolKind === 'edit' || item.toolKind === 'delete' || item.toolKind === 'move' ? item.locations : []);
      if (!existing) {
        const agent = agentOf(state, event.agent);
        agent.calls += 1;
        agent.kinds[item.toolKind] = (agent.kinds[item.toolKind] || 0) + 1;
      }
      touchAgent(state, event.agent, event.at, item.title);
      break;
    }
    case 'tool.update': {
      const item = itemById(state, event.id) || push(state, { id: event.id, kind: 'tool', agent: event.agent || null, at: event.at, turn: state.turn, toolKind: 'other', title: 'Tool call', locations: [] });
      if (event.status) item.status = event.status;
      if (event.title) item.title = event.title;
      if (event.output != null) item.output = clip(event.output);
      if (Number.isFinite(event.outputChars)) item.outputChars = event.outputChars;
      if (Number.isInteger(event.exit)) item.exit = event.exit;
      if (Array.isArray(event.locations) && event.locations.length) item.locations = event.locations;
      if (['edit', 'delete', 'move'].includes(item.toolKind) && item.status === 'completed') addFiles(state, item.locations);
      item.endedAt = ['completed', 'failed'].includes(item.status) ? event.at : item.endedAt;
      break;
    }
    case 'agent.started': {
      if (!state.agents.some((agent) => agent.id === event.id)) {
        state.agents.push({ id: event.id, parent: event.parent || 'main', name: event.name || 'Sub-agent', description: event.description || null, status: 'working', start: event.at ?? null, end: null, calls: 0, kinds: {}, last: event.description || null, ok: null, tokens: null, steps: 0, model: null, context: null });
      }
      const call = itemById(state, event.id);
      if (call) call.spawns = event.name || 'Sub-agent';
      break;
    }
    case 'agent.ended': {
      const agent = state.agents.find((a) => a.id === event.id);
      if (agent) { agent.status = event.ok === false ? 'failed' : 'done'; agent.end = event.at ?? null; agent.ok = event.ok !== false; }
      break;
    }
    case 'plan':
      state.plan = (Array.isArray(event.entries) ? event.entries : []).map((entry) => ({ text: String(entry.text ?? ''), status: ['pending', 'in_progress', 'completed'].includes(entry.status) ? entry.status : 'pending' }));
      break;
    case 'permission.request':
      if (!state.pending.includes(event.id)) state.pending.push(event.id);
      push(state, { id: `perm-${event.id}`, kind: 'permission', requestId: event.id, callId: event.callId ?? null, title: event.title || 'Permission asked', detail: event.detail ?? null, command: typeof event.command === 'string' ? event.command : null, agentNote: typeof event.agentNote === 'string' ? event.agentNote : null, toolKind: event.kind || 'other', options: Array.isArray(event.options) ? event.options : [], risk: event.risk && typeof event.risk === 'object' ? { level: event.risk.level, reason: event.risk.reason, actions: event.risk.actions ?? [] } : null, why: event.why ?? null, outcome: null, at: event.at, turn: state.turn, agent: event.agent || null });
      break;
    case 'permission.resolved': {
      state.pending = state.pending.filter((id) => id !== event.id);
      const item = itemById(state, `perm-${event.id}`);
      if (item) { item.outcome = event.outcome || 'cancelled'; item.optionId = event.optionId ?? null; item.by = event.by || null; if (event.why) item.why = event.why; item.resolvedAt = event.at; }
      break;
    }
    case 'usage':
      if (event.step) { foldStep(state, event); break; }
      for (const key of Object.keys(state.usage)) if (Number.isFinite(event[key])) state.usage[key] = event[key];
      if (Number.isFinite(event.contextUsed) || Number.isFinite(event.contextPercent)) {
        state.context ??= emptyContext();
        const fell = foldTotal(state.context, { used: event.contextUsed, size: event.contextSize, percent: event.contextPercent });
        if (fell) summarised(state, event, fell);
      }
      break;
    case 'context': {
      state.context ??= emptyContext();
      foldTotal(state.context, { ...event, exact: event.exact === true });
      state.context.parts = Array.isArray(event.parts) ? event.parts : [];
      state.context.partsAt = event.at ?? null;
      if (Number.isFinite(event.used)) state.usage.contextUsed = event.used;
      if (Number.isFinite(event.size)) state.usage.contextSize = event.size;
      break;
    }
    case 'context.summary':
      state.context ??= emptyContext();
      summarised(state, event, event);
      if (Number.isFinite(event.after)) state.usage.contextUsed = event.after;
      break;
    case 'turn.ended': {
      state.signedOut = Boolean(event.signedOut);
      state.turnOpen = false;
      for (const item of state.items) if (item.streaming) item.streaming = false;
      // A turn that ends leaves no question open: the tool dropped it.
      for (const id of state.pending) {
        const item = itemById(state, `perm-${id}`);
        if (item && !item.outcome) item.outcome = 'cancelled';
      }
      state.pending = [];
      for (const agent of state.agents) if (agent.status === 'working') agent.status = agent.id === 'main' ? 'idle' : 'done';
      const stop = event.stop || 'end_turn';
      if (stop !== 'end_turn' || event.error) {
        push(state, { id: `turn-end-${event.seq ?? state.items.length}`, kind: 'notice', level: event.error ? 'error' : 'info', text: event.error ? String(event.error) : stopLabel(stop), at: event.at, turn: state.turn });
      }
      foldTurn(state.context ??= emptyContext(), { turn: state.turn, costUsd: state.usage.costUsd, items: state.items });
      state.lastTurnMs = Number.isFinite(event.durationMs) ? event.durationMs : state.lastTurnMs ?? null;
      break;
    }
    case 'notice':
      if (event.level === 'error') state.errors += 1;
      push(state, { id: `notice-${event.seq ?? state.items.length}`, kind: 'notice', level: ['info', 'warn', 'error'].includes(event.level) ? event.level : 'info', text: clip(event.text), at: event.at, turn: state.turn });
      break;
    case 'session.ended':
      if (event.signedOut) state.signedOut = true;
      state.endReason = ['done', 'stopped', 'failed', 'lost'].includes(event.reason) ? event.reason : (event.code === 0 ? 'done' : 'failed');
      state.asleep = Boolean(event.asleep);
      state.endedAt = event.at ?? null;
      state.turnOpen = false;
      for (const id of state.pending) {
        const item = itemById(state, `perm-${id}`);
        if (item && !item.outcome) item.outcome = 'cancelled';
      }
      state.pending = [];
      for (const item of state.items) {
        if (item.streaming) item.streaming = false;
        if (item.kind === 'tool' && (item.status === 'pending' || item.status === 'in_progress')) item.status = 'cancelled';
      }
      for (const agent of state.agents) if (agent.status === 'working' || agent.status === 'idle') { agent.status = agent.id === 'main' ? 'done' : 'stopped'; agent.end = agent.end ?? event.at ?? null; }
      // The turn or a notice often said the same just before: once is enough.
      if (state.endReason === 'failed' && event.detail && !saidLast(state, clip(event.detail))) push(state, { id: `end-${event.seq ?? state.items.length}`, kind: 'notice', level: 'error', text: clip(event.detail), at: event.at, turn: state.turn });
      break;
    default:
      state.unknown += 1;
  }
  state.status = deriveStatus(state);
  return state;
}

const OPTION_CATEGORIES = ['model', 'effort', 'speed', 'mode', 'other'];
const optionText = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null);

/** Session options as the screen draws them: known shape only, at most 12 options of 200 choices. */
export function normalizeOptions(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw.id !== 'string' || !raw.id) continue;
    const type = raw.type === 'boolean' ? 'boolean' : 'select';
    const choices = [];
    for (const choice of Array.isArray(raw.choices) ? raw.choices : []) {
      if (!choice || typeof choice.value !== 'string') continue;
      choices.push({ value: choice.value.slice(0, 120), name: optionText(choice.name, 120) || choice.value.slice(0, 120), description: optionText(choice.description, 300), group: optionText(choice.group, 80) });
      if (choices.length >= 200) break;
    }
    if (type === 'select' && !choices.length) continue;
    out.push({
      id: raw.id.slice(0, 80), name: optionText(raw.name, 80) || raw.id.slice(0, 80), category: OPTION_CATEGORIES.includes(raw.category) ? raw.category : 'other',
      type, value: type === 'boolean' ? raw.value === true : optionText(raw.value, 120), live: raw.live !== false, description: optionText(raw.description, 300), choices,
    });
    if (out.length >= 12) break;
  }
  return out;
}

/** The current value of an option in words. */
export function optionValueName(option) {
  if (!option) return '';
  if (option.type === 'boolean') return option.value ? 'on' : 'off';
  return option.choices.find((choice) => choice.value === option.value)?.name ?? option.value ?? 'the tool’s default';
}

function touchAgent(state, id, at, last) {
  const agent = agentOf(state, id);
  if (agent.status !== 'done' && agent.status !== 'failed') agent.status = 'working';
  if (last) agent.last = String(last).slice(0, 140);
  if (at) agent.lastAt = at;
}

export function stopLabel(stop) {
  return ({
    end_turn: 'Turn finished.',
    cancelled: 'You interrupted this turn.',
    max_tokens: 'The tool stopped: the answer reached its length limit.',
    max_turns: 'The tool stopped: it reached its turn limit.',
    max_budget: 'The tool stopped: the spending cap for this session was reached.',
    refusal: 'The model declined to continue.',
    error: 'The turn ended with an error.',
  })[stop] || `The turn ended (${stop}).`;
}

/** Fold many events into a fresh or given state. */
export function reduceEvents(events, meta = {}, state = emptySession(meta)) {
  for (const event of events) applyEvent(state, event);
  return state;
}

/** One row of the session list: what the list needs, no timeline. */
export function sessionSummary(state) {
  const lastText = [...state.items].reverse().find((item) => item.kind === 'assistant' && item.text)?.text ?? null;
  const pendingItem = state.pending.length ? state.items[state.index[`perm-${state.pending[0]}`]] : null;
  return {
    id: state.id, tool: state.tool, cwd: state.cwd, title: state.title, status: state.status, agentName: state.agentName, agentActive: state.agentActive ?? null, mode: state.mode, from: state.from ?? null, to: state.to ?? null,
    model: state.model, toolSessionId: state.toolSessionId, toolTitle: state.toolTitle ?? null, group: state.group ?? null, scratch: Boolean(state.scratch), signedOut: Boolean(state.signedOut), place: state.place ?? null, source: state.source ?? null, trustUntil: state.trustUntil ?? null, startedAt: state.startedAt, updatedAt: state.updatedAt, endedAt: state.endedAt,
    turns: state.turn, agents: state.agents.length, calls: state.agents.reduce((sum, agent) => sum + agent.calls, 0),
    files: state.files.length, usage: { ...state.usage }, live: { ...state.live }, context: contextSummary(state), pending: state.pending.length,
    question: pendingItem ? pendingItem.title : null,
    last: lastText ? lastText.replace(/\s+/g, ' ').trim().slice(-160) : null,
    // What the last finished turn claims, set against the session: { turn, verdict, text } (lib/proof.mjs), or null.
    proof: proofSummary(state),
    // The check it keeps failing to repair (rounds.mjs), or null.
    rounds: repairRounds(state),
    lastSeq: state.lastSeq,
  };
}

/**
 * The session as the Team › Work trace shape: { turns, runs: [{ n, agent, parent, start, end, ok, tokens, kinds }] }.
 * Runs are the main agent and each sub-agent, in start order; `tokens` is null (the stream has no per-agent tokens).
 */
export function sessionFlow(state) {
  const runs = state.agents.map((agent, n) => ({
    n, id: agent.id, agent: agent.name, parent: agent.parent ? (state.agents.find((a) => a.id === agent.parent)?.name ?? null) : null,
    parentId: agent.parent, start: agent.start, end: agent.end, ok: agent.ok, tokens: agent.tokens ? { ...agent.tokens } : null, steps: agent.steps ?? 0, model: agent.model ?? null, kinds: { ...agent.kinds }, calls: agent.calls, status: agent.status, last: agent.last,
  }));
  return { turns: state.turn, runs };
}

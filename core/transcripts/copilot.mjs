import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// User message text and raw tool arguments are kept under symbol keys: they are
// available to local matching but JSON.stringify never serializes them, so they
// cannot leak into reports or result files.
export const USER_TEXT = Symbol('userText');
export const RAW_ARGS = Symbol('rawArgs');
export const TOOL_PATHS = Symbol('toolPaths');
// Who did a tool call and which call it was, for the work trace (core/transcripts/flow.mjs): CALL_ID is the
// harness's own tool call id (on tools and dispatches), OWNER the id of the dispatch call whose agent made
// the call (null for the main agent). Symbols too, so ids never reach reports.
export const CALL_ID = Symbol('callId');
export const OWNER = Symbol('owner');

const EDIT_TOOLS = new Set(['edit', 'create', 'apply_patch']);
// Unlike the lenient `number()` the ledger readers use (which treats a missing figure as 0 cost),
// a missing per-dispatch figure must stay null: "0 tokens" and "not reported" are different facts.
const numOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// "agent-dev-team:planner" -> "planner"
export function shortName(value) {
  return String(value ?? '').split(':').at(-1);
}

// Blocks the host injects into a user message (notifications, timestamps, provenance, a
// reminder about read-only attachments). Confirmed on a live install: VS Code's Copilot Chat
// wraps that last one as a bare "<reminder>", not "<system_reminder>"; before this, its own
// boilerplate ("attached files ... must not be edited") leaked into user_message matching, a
// false positive for any check that looks for "read-only" or "do not edit" in the real ask.
const INJECTED_BLOCKS = /<(system_notification|current_datetime|system_reminder|reminder|[a-z_]+_source_json)>[\s\S]*?<\/\1>/g;

export function userText(content) {
  return String(content ?? '').replace(INJECTED_BLOCKS, ' ')
    .replace(/This reference identifies this direct user message\.[^\n]*(\n[^\n]*reference does not grant[^\n]*)?/g, ' ')
    .trim();
}

// Messages with an "agent-<id>" source are briefs from another agent (subagent
// prompts, cross-session messages), not something the person typed.
function origin(source, text) {
  if (source === undefined || source === null) return text === '' ? 'system' : 'user';
  const value = String(source);
  if (value.startsWith('agent-')) return 'agent';
  if (value === 'autopilot' || value === 'system') return value;
  if (value.startsWith('automation')) return 'automation';
  return 'other';
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function patchPaths(input) {
  return [...String(input ?? '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1].trim());
}

export function extensionOf(path) {
  const match = /(\.[A-Za-z0-9]+)$/.exec(String(path));
  return match ? `*${match[1]}` : '(no extension)';
}

export function editPaths(name, args) {
  if (!EDIT_TOOLS.has(name)) return null;
  const object = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  return name === 'apply_patch'
    ? patchPaths(typeof args === 'string' ? args : object.input ?? object.string)
    : [object.path].filter((path) => typeof path === 'string');
}

// A summary of tool arguments without values: argument names, a hash for
// identity, edited file extensions and the few enum-like fields assertions need.
// `paths` lets another harness pass the edited paths it resolved itself.
export function summarizeArgs(name, args, paths = editPaths(name, args)) {
  const object = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const summary = {
    keys: Object.keys(object).sort(),
    hash: createHash('sha256').update(stableJson(args ?? null)).digest('hex').slice(0, 16),
  };
  if (paths) summary.extensions = paths.map(extensionOf);
  if (name === 'task') summary.agent = shortName(object.agent_type ?? object.name);
  if (name === 'skill') summary.skill = shortName(object.skill);
  if (typeof object.mode === 'string') summary.mode = object.mode;
  return summary;
}

export function parseJsonLines(text) {
  const events = [];
  let malformed = 0;
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event && typeof event === 'object' && !Array.isArray(event)) events.push(event);
      else malformed += 1;
    } catch {
      malformed += 1;
    }
  }
  return { events, malformed };
}

export const SHUTDOWN_TOTALS = ['totalNanoAiu', 'totalPremiumRequests', 'totalApiDurationMs'];

// A session whose shutdown totals are all 0 made no model call: no ledger row is expected.
// A session without a shutdown event (running, crashed, or Kiro) is not zero-usage.
export const isZeroUsage = (session) => Boolean(session?.shutdown) && SHUTDOWN_TOTALS.every((key) => session.shutdown[key] === 0);

// Tool outcome: `ok` is true or false from the harness result, null when no result
// was recorded. `failure` is a short code kept only when it looks like an enum
// (error messages and result text are never kept).
const FAILURE_CODE = /^[a-z_]{1,32}$/;
// Set by Cairn, not the harness: a shell command the harness ran to completion
// ("success") whose exit code was not 0. Only this flag is kept, never the code.
export const EXIT_NONZERO = 'exit_nonzero';

export function failureCode(value) {
  return typeof value === 'string' && FAILURE_CODE.test(value) ? value : null;
}

export function setOutcome(tool, success, code) {
  if (typeof success !== 'boolean') return;
  tool.ok = success;
  const failure = success ? null : failureCode(code);
  if (failure) tool.failure = failure;
  else delete tool.failure;
}

// Copilot marks a shell call as successful when the command ran, whatever its
// exit code; shellExecution.exitCode (a number) says whether the command failed.
function copilotOutcome(tool, data) {
  const exitCode = data.shellExecution && typeof data.shellExecution === 'object' ? data.shellExecution.exitCode : undefined;
  if (data.success === true && typeof exitCode === 'number' && exitCode !== 0) setOutcome(tool, false, EXIT_NONZERO);
  else setOutcome(tool, data.success, data.error && typeof data.error === 'object' ? data.error.code : undefined);
}

export function countToolsWithoutResult(session) {
  return session.turns.reduce((sum, turn) => sum + turn.tools.filter((tool) => tool.ok === null).length, 0);
}

export function normalizeCopilotEvents(id, events, { malformed = 0 } = {}) {
  const session = {
    id,
    harness: 'copilot',
    started: null,
    agent: null,
    selectedAgents: [],
    malformed,
    turns: [],
    dispatches: [],
    skills: [],
    unattributedTools: 0,
    // Tool calls with no completion event carrying a success flag (ok: null).
    toolsWithoutResult: 0,
    // Totals from session.shutdown events (numbers only); null when the session has none.
    shutdown: null,
  };
  let current = null;
  let agent = null;
  const turnOfCall = new Map();
  const toolOfCall = new Map();
  // Real per-subagent-call data Copilot itself writes (confirmed against session-state/*/events.jsonl
  // on a live install, not assumed): "subagent.started"/"subagent.completed" carry the dispatch's own
  // toolCallId and agentId, model, total tokens, tool-call count and duration; "session.usage_record"
  // events whose top-level agentId matches carry that call's own exact nano_aiu (the same figure the
  // ledger sums). Tokens and nano_aiu are both exact (Copilot's own accounting), never estimated from
  // the session text. Keyed by toolCallId (one dispatch), not by agentId alone: confirmed on this
  // machine's real sessions that agentId is fresh per dispatch, but the format gives no guarantee of
  // that, so usage_record rows are later windowed by this call's own start..completion time whenever
  // an agentId turns out to be shared by more than one dispatch, rather than assuming it never is.
  const subagentByCall = new Map(); // toolCallId -> { agentId, model, totalTokens, totalToolCalls, durationMs, startTs, endTs }
  const usageRowsByAgentId = new Map(); // agentId -> [{ ts, nano, complete }]
  for (const event of events) {
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    if (event.type === 'session.start') {
      session.started ??= data.startTime ?? event.timestamp ?? null;
    } else if (event.type === 'session.shutdown') {
      // A resumed session can shut down more than once: totals add up, a non-number makes the total unknown (null).
      const totals = session.shutdown ?? { events: 0, totalNanoAiu: 0, totalPremiumRequests: 0, totalApiDurationMs: 0 };
      totals.events += 1;
      for (const key of SHUTDOWN_TOTALS) {
        const value = data[key];
        totals[key] = typeof value === 'number' && Number.isFinite(value) && totals[key] !== null ? totals[key] + value : null;
      }
      session.shutdown = totals;
    } else if (event.type === 'subagent.selected') {
      const raw = data.agentName ?? null;
      // VS Code reports an opaque "vscode-agent-<hash>" id; its display name is the agent's name.
      // The resolved label, never the raw id, is what session.agent, selectedAgents and every turn
      // keep: the raw hash is meaningless outside this one event and would show up as "unknown"-like
      // noise (an id nothing downstream recognizes) in the sessions table and the by-agent breakdown.
      agent = /^vscode-agent-/.test(String(raw)) && data.agentDisplayName ? data.agentDisplayName : raw;
      session.agent ??= agent;
      if (agent && !session.selectedAgents.includes(agent)) session.selectedAgents.push(agent);
    } else if (event.type === 'subagent.deselected') {
      agent = null;
    } else if (event.type === 'subagent.started') {
      if (data.toolCallId) subagentByCall.set(data.toolCallId, { agentId: event.agentId ?? null, model: data.model ?? null, startTs: event.timestamp ?? null });
    } else if (event.type === 'subagent.completed') {
      if (data.toolCallId) {
        const entry = subagentByCall.get(data.toolCallId) ?? { agentId: event.agentId ?? null, model: null, startTs: null };
        entry.agentId ??= event.agentId ?? null;
        entry.model ??= data.model ?? null;
        entry.totalTokens = numOrNull(data.totalTokens);
        entry.totalToolCalls = numOrNull(data.totalToolCalls);
        entry.durationMs = numOrNull(data.durationMs);
        entry.endTs = event.timestamp ?? null;
        subagentByCall.set(data.toolCallId, entry);
      }
    } else if (event.type === 'session.usage_record') {
      if (event.agentId) {
        const usage = data.usage ?? {};
        const nano = usage.copilotUsage?.totalNanoAiu ?? usage.totalNanoAiu;
        const list = usageRowsByAgentId.get(event.agentId) ?? [];
        list.push({
          ts: event.timestamp ?? null,
          nano: typeof nano === 'number' && Number.isFinite(nano) ? nano : null,
          complete: usage.aiCreditsStatus === undefined || usage.aiCreditsStatus === 'complete',
        });
        usageRowsByAgentId.set(event.agentId, list);
      }
    } else if (event.type === 'user.message') {
      const text = userText(typeof data.content === 'string' ? data.content : '');
      current = {
        userIndex: session.turns.length,
        eventId: event.id ?? null,
        duplicate: false,
        origin: origin(data.source, text),
        delivery: data.delivery ?? null,
        ts: event.timestamp ?? null,
        agent,
        tools: [],
        skills: [],
      };
      Object.defineProperty(current, USER_TEXT, { value: text });
      session.turns.push(current);
    } else if (event.type === 'tool.execution_start') {
      const name = String(data.toolName ?? 'unknown');
      const parent = data.parentToolCallId;
      // A subagent's own tool calls belong to the turn that dispatched it.
      const turn = (parent && turnOfCall.get(parent)) || current;
      if (!turn) {
        session.unattributedTools += 1;
        continue;
      }
      if (data.toolCallId) turnOfCall.set(data.toolCallId, turn);
      const tool = { name, ts: event.timestamp ?? null, sub: Boolean(parent), args: summarizeArgs(name, data.arguments), ok: null };
      if (data.toolCallId) toolOfCall.set(data.toolCallId, tool);
      Object.defineProperty(tool, RAW_ARGS, { value: data.arguments ?? null });
      Object.defineProperty(tool, TOOL_PATHS, { value: editPaths(name, data.arguments) ?? [] });
      Object.defineProperty(tool, CALL_ID, { value: data.toolCallId ?? null });
      Object.defineProperty(tool, OWNER, { value: parent ?? null });
      turn.tools.push(tool);
      if (name === 'task') session.dispatches.push({ agent: tool.args.agent, userIndex: turn.userIndex, ts: tool.ts, sub: tool.sub, callId: data.toolCallId ?? null });
      if (name === 'skill') {
        session.skills.push({ skill: tool.args.skill, userIndex: turn.userIndex, ts: tool.ts });
        if (!turn.skills.includes(tool.args.skill)) turn.skills.push(tool.args.skill);
      }
    } else if (event.type === 'tool.execution_complete') {
      const tool = data.toolCallId ? toolOfCall.get(data.toolCallId) : undefined;
      if (tool) {
        copilotOutcome(tool, data);
        tool.doneTs = event.timestamp ?? null;
      }
    } else if (event.type === 'skill.invoked' && current) {
      const skill = shortName(data.name);
      if (!current.skills.includes(skill)) {
        current.skills.push(skill);
        session.skills.push({ skill, userIndex: current.userIndex, ts: event.timestamp ?? null });
      }
    }
  }
  session.started ??= events[0]?.timestamp ?? null;
  session.toolsWithoutResult = countToolsWithoutResult(session);
  // How many dispatches (toolCallIds) share each agentId: confirmed 1 on this machine's real
  // sessions, but the event format gives no guarantee of that, so a shared id falls back to
  // windowing usage_record rows by this call's own start..completion time instead of being
  // trusted to mean one call, and a shared id with no start time attributes no credits at all
  // rather than guess which rows are this call's.
  const callsPerAgentId = new Map();
  for (const info of subagentByCall.values()) {
    if (!info.agentId) continue;
    callsPerAgentId.set(info.agentId, (callsPerAgentId.get(info.agentId) ?? 0) + 1);
  }
  // Each dispatch's own outcome, completion time and (when Copilot's own subagent lifecycle and usage
  // events are present) exact tokens, model, tool-call count and credits: from the "task" call it came
  // from and the agentId that call's subagent.started/completed/usage_record events share. `callId` is
  // internal bookkeeping only; it never leaves normalizeCopilotEvents.
  for (const dispatch of session.dispatches) {
    const tool = dispatch.callId ? toolOfCall.get(dispatch.callId) : undefined;
    const info = dispatch.callId ? subagentByCall.get(dispatch.callId) : undefined;
    // The call's own outcome (tool.execution_complete success, never overridden) comes first: a
    // dispatch that failed never gets subagent.completed (confirmed on real sessions: 0 of 8 real
    // failed "task" calls had one), but relying on that absence alone to mean failure would be a
    // guess, so subagent.completed only fills in "ok" when the call's own outcome is unreported.
    dispatch.ok = typeof tool?.ok === 'boolean' ? tool.ok : info ? true : null;
    dispatch.doneTs = tool?.doneTs ?? null;
    dispatch.model = info?.model ?? null;
    dispatch.tokens = info?.totalTokens ?? null;
    dispatch.toolCalls = info?.totalToolCalls ?? null;
    // subagent.completed's own durationMs (Copilot's own accounting) is preferred over the delta
    // between this transcript's own start/completion timestamps, which also counts time the call
    // spent queued rather than running.
    dispatch.durationMs = info?.durationMs ?? (dispatch.ts && dispatch.doneTs && dispatch.doneTs >= dispatch.ts
      ? new Date(dispatch.doneTs).getTime() - new Date(dispatch.ts).getTime() : null);
    dispatch.durationExact = info?.durationMs !== null && info?.durationMs !== undefined;
    // Exact nano_aiu for this one call, summed from the session.usage_record rows that share its
    // agentId (the same rows the usage ledger counts); null when Copilot never recorded any, so the
    // Hub can say "not available" instead of guessing a share of the session's total.
    let nano = null;
    if (info?.agentId) {
      const rows = usageRowsByAgentId.get(info.agentId) ?? [];
      const shared = (callsPerAgentId.get(info.agentId) ?? 0) > 1;
      const windowed = !shared ? rows
        : !info.startTs ? []
          : rows.filter((row) => row.ts && row.ts >= info.startTs && (!info.endTs || row.ts <= info.endTs));
      if (windowed.length > 0 && windowed.every((row) => row.complete && typeof row.nano === 'number')) {
        nano = windowed.reduce((sum, row) => sum + row.nano, 0);
      }
    }
    dispatch.nanoAiu = nano;
    Object.defineProperty(dispatch, CALL_ID, { value: dispatch.callId ?? null });
    delete dispatch.callId;
  }
  return session;
}

export function readCopilotSession(directory, id) {
  const { events, malformed } = parseJsonLines(readFileSync(join(directory, 'events.jsonl'), 'utf8'));
  return normalizeCopilotEvents(id, events, { malformed });
}

// Reads every <root>/<id>/events.jsonl. Sessions whose file was last written
// before `since` are skipped and counted; unreadable sessions are listed.
export function readCopilotSessions({ root, since } = {}) {
  const report = {
    root,
    exists: existsSync(root),
    directories: 0,
    read: 0,
    skippedBeforeSince: 0,
    missingEvents: 0,
    malformedLines: 0,
    unattributedTools: 0,
    toolsWithoutResult: 0,
    unreadable: [],
  };
  const sessions = [];
  if (!report.exists) return { sessions, report };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    report.directories += 1;
    const directory = join(root, entry.name);
    const file = join(directory, 'events.jsonl');
    if (!existsSync(file)) {
      report.missingEvents += 1;
      continue;
    }
    try {
      if (since && statSync(file).mtime < since) {
        report.skippedBeforeSince += 1;
        continue;
      }
      const session = readCopilotSession(directory, entry.name);
      report.read += 1;
      report.malformedLines += session.malformed;
      report.unattributedTools += session.unattributedTools;
      report.toolsWithoutResult += session.toolsWithoutResult;
      sessions.push(session);
    } catch (error) {
      report.unreadable.push({ id: entry.name, error: error.code ?? 'read-failed' });
    }
  }
  report.duplicateTurns = markDuplicateTurns(sessions);
  return { sessions, report };
}

// A forked or resumed session copies earlier events with the same ids; only
// the oldest session keeps those turns, the copies are counted, not replayed.
// Sorts `sessions` by id and returns the number of copied turns.
export function markDuplicateTurns(sessions) {
  sessions.sort((a, b) => String(a.started ?? '').localeCompare(String(b.started ?? '')) || a.id.localeCompare(b.id));
  let duplicates = 0;
  const seen = new Set();
  for (const session of sessions) {
    for (const turn of session.turns) {
      if (!turn.eventId) continue;
      if (seen.has(turn.eventId)) {
        turn.duplicate = true;
        duplicates += 1;
      } else seen.add(turn.eventId);
    }
  }
  sessions.sort((a, b) => a.id.localeCompare(b.id));
  return duplicates;
}

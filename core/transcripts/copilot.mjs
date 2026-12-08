import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// User message text and raw tool arguments are kept under symbol keys: they are
// available to local matching but JSON.stringify never serializes them, so they
// cannot leak into reports or result files.
export const USER_TEXT = Symbol('userText');
export const RAW_ARGS = Symbol('rawArgs');
export const TOOL_PATHS = Symbol('toolPaths');

const EDIT_TOOLS = new Set(['edit', 'create', 'apply_patch']);

// "agent-dev-team:planner" -> "planner"
export function shortName(value) {
  return String(value ?? '').split(':').at(-1);
}

// Blocks the host injects into a user message (notifications, timestamps, provenance).
const INJECTED_BLOCKS = /<(system_notification|current_datetime|system_reminder|[a-z_]+_source_json)>[\s\S]*?<\/\1>/g;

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
      agent = data.agentName ?? null;
      session.agent ??= agent;
      // VS Code reports an opaque "vscode-agent-<hash>" id; its display name is the agent's name.
      const label = /^vscode-agent-/.test(String(agent)) && data.agentDisplayName ? data.agentDisplayName : agent;
      if (label && !session.selectedAgents.includes(label)) session.selectedAgents.push(label);
    } else if (event.type === 'subagent.deselected') {
      agent = null;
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
      turn.tools.push(tool);
      if (name === 'task') session.dispatches.push({ agent: tool.args.agent, userIndex: turn.userIndex, ts: tool.ts, sub: tool.sub });
      if (name === 'skill') {
        session.skills.push({ skill: tool.args.skill, userIndex: turn.userIndex, ts: tool.ts });
        if (!turn.skills.includes(tool.args.skill)) turn.skills.push(tool.args.skill);
      }
    } else if (event.type === 'tool.execution_complete') {
      const tool = data.toolCallId ? toolOfCall.get(data.toolCallId) : undefined;
      if (tool) copilotOutcome(tool, data);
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

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { sessionFiles } from '../usage/kiro.mjs';
import { CALL_ID, OWNER, RAW_ARGS, TOOL_PATHS, USER_TEXT, countToolsWithoutResult, markDuplicateTurns, parseJsonLines, setOutcome, summarizeArgs, userText } from './copilot.mjs';
import { parseJson } from '../fs/json.mjs';
import { handoffTargets, parseHandoffResult, subagentRunId } from './kiro-handoffs.mjs';

// Kiro tool name -> the canonical name scenarios use (Copilot names). Names not in
// this table are kept as-is and counted in the report under `unmappedTools`.
// Four entries are resolved from their arguments (see canonicalTool):
//   invoke_sub_agent  -> task, agent from args.name ("cairn-developer" -> "developer")
// Kiro Crew's hand-off tools (spawn_run, spawn_sub_agents, subagent_<agent>; see kiro-handoffs.mjs)
// are also "task", one per specialist started, matched by name pattern rather than listed here.
//   load_resource     -> skill for id "skill::<name>"; tool_load for "tool::<server>::<tool>"
//   disclose_context  -> skill (args.name) unless Kiro says the disclosed context is not a skill
//   tool_call         -> "<server>-<tool>" from args.tool_id, so "brain_search" matches "cairn-brain_search"
export const KIRO_TOOLS = Object.freeze({
  fs_write: 'create',
  fs_append: 'edit',
  str_replace: 'edit',
  edit_code: 'edit',
  read_file: 'view',
  read_code: 'view',
  list_directory: 'view',
  grep_search: 'grep',
  file_search: 'glob',
  find_files: 'glob',
  execute_pwsh: 'powershell',
  execute_bash: 'bash',
  execute_shell: 'shell',
  get_user_input: 'ask_user',
  web_fetch: 'web_fetch',
  invoke_sub_agent: 'task',
  load_resource: 'skill',
  disclose_context: 'skill',
  tool_load: 'tool_load',
  tool_call: 'mcp',
});

const EDIT_TOOLS = new Set(['create', 'edit']);

// Kiro installs Cairn agents as "cairn-<role>"; scenarios and the inventory use "<role>".
export function kiroAgent(value) {
  if (value === undefined || value === null || value === '') return null;
  return String(value).replace(/^cairn-/, '');
}

const objectOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function editedPaths(args) {
  const object = objectOf(args);
  if (typeof object.path === 'string') return [object.path];
  if (Array.isArray(object.operations)) return object.operations.map((item) => item?.path).filter((path) => typeof path === 'string');
  return [];
}

// Returns { name, raw, mapped, skill?, agent?, targets? } (	argets: one entry per specialist a hand-off call starts). `raw` is what assertions read:
// for an MCP call that is the MCP tool's own arguments.
export function canonicalTool(toolName, args, meta = {}) {
  const object = objectOf(args);
  const targets = handoffTargets(toolName, args);
  if (targets) return { name: 'task', raw: args ?? null, mapped: true, targets };
  const mapped = KIRO_TOOLS[toolName];
  if (!mapped) return { name: toolName, raw: args ?? null, mapped: false };
  if (toolName === 'invoke_sub_agent') return { name: 'task', raw: args ?? null, mapped: true, agent: kiroAgent(object.name ?? object.agentName) ?? '(unknown)' };
  if (toolName === 'load_resource') {
    const id = String(object.id ?? '');
    const skill = /^skill::(.+)$/.exec(id);
    if (skill) return { name: 'skill', raw: args ?? null, mapped: true, skill: skill[1] };
    if (/^tool::/.test(id)) return { name: 'tool_load', raw: args ?? null, mapped: true };
    return { name: toolName, raw: args ?? null, mapped: false };
  }
  if (toolName === 'disclose_context') {
    const type = meta?.kiro?.disclosedContext?.type;
    if ((type === undefined || type === 'skill') && typeof object.name === 'string') return { name: 'skill', raw: args ?? null, mapped: true, skill: object.name };
    return { name: toolName, raw: args ?? null, mapped: false };
  }
  if (toolName === 'tool_call') {
    const parts = String(object.tool_id ?? '').split('::').filter((part) => part && part !== 'tool');
    if (parts.length >= 2) {
      const name = `${parts[0]}-${parts.slice(1).join('_')}`;
      const inner = handoffTargets(name, object.arguments);
      if (inner) return { name: 'task', raw: object.arguments ?? null, mapped: true, targets: inner };
      return { name, raw: object.arguments ?? null, mapped: true };
    }
    return { name: toolName, raw: args ?? null, mapped: false };
  }
  return { name: mapped, raw: args ?? null, mapped: true };
}

// Steering documents are file URIs (or objects with an id/displayName); only the file name is kept.
function steeringName(document) {
  const value = typeof document === 'string' ? document : document?.id ?? document?.displayName ?? document?.uri;
  if (typeof value !== 'string' || !value) return null;
  let text = value;
  try { text = decodeURIComponent(value); } catch { /* keep the raw value */ }
  return basename(text.replace(/\\/g, '/'));
}

function startTurn(session, fields, text) {
  const turn = {
    userIndex: session.turns.length,
    eventId: fields.eventId ?? null,
    duplicate: false,
    origin: fields.origin,
    delivery: null,
    ts: fields.ts ?? null,
    agent: session.agent,
    tools: [],
    skills: [],
    steering: [],
  };
  Object.defineProperty(turn, USER_TEXT, { value: text });
  session.turns.push(turn);
  return turn;
}

export function normalizeKiroEvents(id, events, { malformed = 0, meta = {} } = {}) {
  const sessionAgent = kiroAgent(meta.agentMode);
  const session = {
    id,
    harness: 'kiro',
    started: meta.createdAt ?? null,
    agent: sessionAgent,
    selectedAgents: sessionAgent ? [sessionAgent] : [],
    malformed,
    turns: [],
    dispatches: [],
    skills: [],
    unattributedTools: 0,
    repeatedToolCalls: 0,
    toolsWithoutResult: 0,
    unmappedTools: {},
    // Hand-off calls that started no specialist (Kiro Crew refused the spawn, or the call listed no task).
    refusedHandoffs: 0,
  };
  // A specialist's own session: its workspace folder names the run (see kiro-handoffs.mjs).
  if (meta.runId) {
    session.subagent = true;
    Object.defineProperty(session, 'runId', { value: meta.runId });
  }
  let current = null;
  const byTag = new Map();
  const byTurnId = new Map();
  const agentSeen = new WeakSet();
  const calls = new Set();
  const toolOfCall = new Map();
  const groupOfCall = new Map();
  const dispatchTool = new WeakMap();
  const spawned = new WeakSet();
  const turnFor = (payload) => (payload.turnId && byTurnId.get(payload.turnId)) || current;
  const noteAgent = (turn, payload) => {
    const mode = payload?._meta?.kiro?.agentMode;
    if (!turn || agentSeen.has(turn) || !mode) return;
    agentSeen.add(turn);
    turn.agent = kiroAgent(mode);
    session.agent ??= turn.agent;
    if (!session.selectedAgents.includes(turn.agent)) session.selectedAgents.push(turn.agent);
  };
  for (const event of events) {
    const payload = objectOf(event.payload);
    if (payload.type === 'user') {
      const text = userText(typeof payload.content === 'string' ? payload.content : '');
      current = startTurn(session, { eventId: event.id, ts: event.timestamp, origin: text === '' ? 'system' : 'user' }, text);
      const tag = payload._meta?.kiro?.userMessageTag;
      if (tag) byTag.set(tag, current);
    } else if (payload.type === 'turn_start') {
      // A turn Kiro starts without a user message (a hook, an automation) is its own turn.
      const owner = payload.userMessageTag && byTag.get(payload.userMessageTag);
      if (owner) current = owner;
      else current = startTurn(session, { eventId: event.id, ts: event.timestamp, origin: 'automation' }, '');
      if (payload.turnId) byTurnId.set(payload.turnId, current);
    } else if (payload.type === 'steering_inclusion') {
      const turn = turnFor(payload);
      if (!turn) continue;
      for (const name of (Array.isArray(payload.documents) ? payload.documents : []).map(steeringName)) {
        if (name && !turn.steering.includes(name)) turn.steering.push(name);
      }
    } else if (payload.type === 'assistant') {
      noteAgent(turnFor(payload), payload);
    } else if (payload.type === 'tool_call') {
      if (payload.toolCallId) {
        if (calls.has(payload.toolCallId)) {
          session.repeatedToolCalls += 1;
          continue;
        }
        calls.add(payload.toolCallId);
      }
      const turn = turnFor(payload);
      if (!turn) {
        session.unattributedTools += 1;
        continue;
      }
      noteAgent(turn, payload);
      const toolName = String(payload.toolName ?? 'unknown');
      const resolved = canonicalTool(toolName, payload.args, payload._meta);
      if (!resolved.mapped) session.unmappedTools[toolName] = (session.unmappedTools[toolName] ?? 0) + 1;
      const paths = EDIT_TOOLS.has(resolved.name) ? editedPaths(resolved.raw) : null;
      // A hand-off call (spawn_run and the like) starts one specialist per target; any other call is one tool.
      const targets = resolved.targets ?? [null];
      const group = resolved.targets ? { turn, tools: [], dispatches: [] } : null;
      if (resolved.targets && targets.length === 0) session.refusedHandoffs += 1;
      for (const target of targets) {
        const args = summarizeArgs(resolved.name, resolved.raw, paths);
        const agent = target ? kiroAgent(target.agent) ?? '(unknown)' : resolved.agent;
        if (agent) args.agent = agent;
        if (resolved.skill) args.skill = resolved.skill;
        // Subagent work runs in its own Kiro session; calls here are the main agent's.
        const tool = { name: resolved.name, ts: event.timestamp ?? null, sub: false, args, ok: null };
        if (payload.toolCallId && !toolOfCall.has(payload.toolCallId)) toolOfCall.set(payload.toolCallId, tool);
        Object.defineProperty(tool, RAW_ARGS, { value: resolved.raw });
        Object.defineProperty(tool, TOOL_PATHS, { value: paths ?? [] });
        Object.defineProperty(tool, CALL_ID, { value: payload.toolCallId ?? null });
        Object.defineProperty(tool, OWNER, { value: null });
        turn.tools.push(tool);
        if (tool.name === 'task') {
          const dispatch = { agent: args.agent, userIndex: turn.userIndex, ts: tool.ts, sub: false, callId: payload.toolCallId ?? null };
          session.dispatches.push(dispatch);
          dispatchTool.set(dispatch, tool);
          if (group) { group.tools.push(tool); group.dispatches.push(dispatch); spawned.add(dispatch); }
        }
        if (tool.name === 'skill') {
          session.skills.push({ skill: args.skill, userIndex: turn.userIndex, ts: tool.ts });
          if (!turn.skills.includes(args.skill)) turn.skills.push(args.skill);
        }
      }
      if (group && payload.toolCallId) groupOfCall.set(payload.toolCallId, group);
    } else if (payload.type === 'tool_result') {
      // Kiro's result has a success flag and no error code. The content of an ordinary result is never read;
      // a hand-off's result is read only for its "Spawned" header and "<run id> (<agent>)" lines.
      const group = payload.toolCallId ? groupOfCall.get(payload.toolCallId) : undefined;
      const outcome = group ? parseHandoffResult(payload.content) : null;
      if (group && outcome.refused) {
        // Kiro marks a refused spawn successful, but no specialist ran: it is not a hand-off.
        session.refusedHandoffs += group.tools.length;
        group.turn.tools = group.turn.tools.filter((tool) => !group.tools.includes(tool));
        session.dispatches = session.dispatches.filter((dispatch) => !group.dispatches.includes(dispatch));
        continue;
      }
      // The result is the authority on who started: it names each run and its agent, also when the call named none.
      if (group && outcome.runs.length === group.dispatches.length) {
        group.dispatches.forEach((dispatch, index) => {
          const agent = kiroAgent(outcome.runs[index].agent);
          if (agent) { dispatch.agent = agent; dispatchTool.get(dispatch).args.agent = agent; }
          Object.defineProperty(dispatch, 'runId', { value: outcome.runs[index].runId, writable: true });
        });
      }
      for (const tool of group ? group.tools : [payload.toolCallId ? toolOfCall.get(payload.toolCallId) : undefined]) {
        if (!tool) continue;
        setOutcome(tool, payload.success);
        tool.doneTs = event.timestamp ?? null;
      }
    }
  }
  session.started ??= events[0]?.timestamp ?? null;
  session.toolsWithoutResult = countToolsWithoutResult(session);
  // Each dispatch's own outcome and completion time, from the "task" call it came from.
  // callId is internal bookkeeping only; it never leaves normalizeKiroEvents.
  for (const dispatch of session.dispatches) {
    const tool = dispatchTool.get(dispatch);
    dispatch.ok = tool?.ok ?? null;
    // A spawn call returns when the specialist starts, not when it finishes: no completion time.
    dispatch.doneTs = spawned.has(dispatch) ? null : tool?.doneTs ?? null;
    Object.defineProperty(dispatch, CALL_ID, { value: dispatch.callId ?? null });
    delete dispatch.callId;
  }
  return session;
}

function readMeta(directory) {
  const file = join(directory, 'session.json');
  if (!existsSync(file)) return {};
  try {
    const value = parseJson(readFileSync(file, 'utf8'));
    return { createdAt: value?.createdAt ?? null, agentMode: value?.agentMode ?? null, runId: subagentRunId(value?.workspacePaths) };
  } catch {
    return { invalid: true };
  }
}

export function readKiroSession(directory, id = basename(directory)) {
  const { events, malformed } = parseJsonLines(readFileSync(join(directory, 'messages.jsonl'), 'utf8'));
  const meta = readMeta(directory);
  const session = normalizeKiroEvents(id, events, { malformed, meta });
  if (meta.invalid) session.invalidSessionJson = true;
  return session;
}

// Session directories (<root>/<workspace>/<session>/ with session.json) that have no messages.jsonl.
function sessionsWithoutMessages(root, withMessages) {
  let count = 0;
  for (const workspace of readdirSync(root, { withFileTypes: true })) {
    if (!workspace.isDirectory() || workspace.name.startsWith('.') || workspace.name === 'cli') continue;
    for (const entry of readdirSync(join(root, workspace.name), { withFileTypes: true })) {
      const directory = join(root, workspace.name, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.') && existsSync(join(directory, 'session.json')) && !withMessages.has(directory)) count += 1;
    }
  }
  return count;
}

// A specialist's session belongs to the session whose hand-off started it: that hand-off's result named the
// run id, and the specialist's own session.json names the same id in its workspace folder. The link is
// kept on both sides (dispatch.child, session.parentSession); a specialist whose parent was not read
// (before since, or gone) stays a flagged session of its own and is counted in the report, not guessed.
function linkSubagentSessions(sessions, report) {
  const byRun = new Map(sessions.filter((session) => session.runId).map((session) => [session.runId, session]));
  for (const session of sessions) {
    for (const dispatch of session.dispatches) {
      const child = dispatch.runId ? byRun.get(dispatch.runId) : undefined;
      if (!child || child === session || child.parentSession) continue;
      dispatch.child = child.id;
      child.parentSession = session.id;
    }
  }
  report.subagentSessions = byRun.size;
  report.subagentSessionsUnlinked = [...byRun.values()].filter((session) => !session.parentSession).length;
}

// Reads every Kiro IDE session (<root>/<workspace>/<session>/messages.jsonl) with the
// Copilot report shape. Kiro CLI sessions (<root>/cli/*.json) are counted, not read.
export function readKiroSessions({ root, since } = {}) {
  const report = {
    root,
    exists: Boolean(root) && existsSync(root),
    directories: 0,
    read: 0,
    skippedBeforeSince: 0,
    missingEvents: 0,
    malformedLines: 0,
    unattributedTools: 0,
    toolsWithoutResult: 0,
    unreadable: [],
    duplicateTurns: 0,
    repeatedToolCalls: 0,
    invalidSessionJson: 0,
    cliSessionsSkipped: 0,
    unmappedTools: {},
    refusedHandoffs: 0,
    subagentSessions: 0,
    subagentSessionsUnlinked: 0,
  };
  const sessions = [];
  if (!report.exists) return { sessions, report };
  const files = sessionFiles(root);
  const messages = files.filter((file) => basename(file) === 'messages.jsonl');
  report.cliSessionsSkipped = files.length - messages.length;
  report.missingEvents = sessionsWithoutMessages(root, new Set(messages.map(dirname)));
  report.directories = messages.length + report.missingEvents;
  for (const file of messages) {
    const directory = dirname(file);
    const id = basename(directory);
    try {
      if (since && statSync(file).mtime < since) {
        report.skippedBeforeSince += 1;
        continue;
      }
      const session = readKiroSession(directory, id);
      report.read += 1;
      report.malformedLines += session.malformed;
      report.unattributedTools += session.unattributedTools;
      report.toolsWithoutResult += session.toolsWithoutResult;
      report.repeatedToolCalls += session.repeatedToolCalls;
      report.refusedHandoffs += session.refusedHandoffs;
      if (session.invalidSessionJson) report.invalidSessionJson += 1;
      for (const [name, count] of Object.entries(session.unmappedTools)) report.unmappedTools[name] = (report.unmappedTools[name] ?? 0) + count;
      sessions.push(session);
    } catch (error) {
      report.unreadable.push({ id, error: error.code ?? 'read-failed' });
    }
  }
  linkSubagentSessions(sessions, report);
  report.duplicateTurns = markDuplicateTurns(sessions);
  report.unmappedTools = Object.fromEntries(Object.entries(report.unmappedTools).sort(([a], [b]) => a.localeCompare(b)));
  return { sessions, report };
}

const CLI_AGENT_KEY = /^(agent|agent_?name|agent_?mode|current_?agent|selected_?agent|active_?agent)$/i;
const CLI_AGENT_NAME = /^[\w.:-]{1,64}$/;
// The agent a Kiro CLI session file names: the first agent-like field, at most three levels deep, whose
// value is a short name (or an object with such a `name`). The format is not documented, so nothing
// else is assumed; `shape` keeps the field names met on the way (never a value), for --explain.
function cliAgent(value, shape, prefix = '', depth = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 3) return null;
  let found = null;
  for (const [key, inner] of Object.entries(value)) {
    if (!/^[A-Za-z][\w-]{0,40}$/.test(key)) continue;
    if (shape.size < 80) shape.add(`${prefix}${key}`);
    if (CLI_AGENT_KEY.test(key) && !found) {
      const name = typeof inner === 'string' ? inner : typeof inner?.name === 'string' ? inner.name : null;
      if (name && CLI_AGENT_NAME.test(name.trim())) found = name.trim();
    }
  }
  if (found) return found;
  for (const [key, inner] of Object.entries(value)) {
    if (!/^[A-Za-z][\w-]{0,40}$/.test(key) || /^(history|transcript|messages|tools|env|environment)$/i.test(key)) continue;
    found ??= cliAgent(inner, shape, `${prefix}${key}.`, depth + 1);
  }
  return found;
}

/**
 * Kiro CLI sessions (<root>/cli/*.json): which agent each ran as and how many turns it had, nothing of
 * the conversation. They carry usage rows in the ledger (core/usage/kiro.mjs) but no transcript Cairn
 * replays, so without this the hub listed them with no agent. Same session shape as the IDE reader,
 * with empty turns; `cli: true`.
 */
export function readKiroCliSessions({ root, since } = {}) {
  const sessions = [];
  if (!root || !existsSync(root)) return { sessions, read: 0, withAgent: 0 };
  for (const file of sessionFiles(root).filter((path) => basename(path) !== 'messages.jsonl')) {
    try {
      if (since && statSync(file).mtime < since) continue;
      const raw = parseJson(readFileSync(file, 'utf8'));
      const state = raw?.session_state ?? raw ?? {};
      const shape = new Set();
      const agent = kiroAgent(cliAgent(raw, shape));
      const session = {
        // The same id the usage rows of this file carry (core/usage/kiro.mjs cliRows).
        id: String(state.id ?? raw?.id ?? basename(file, '.json')),
        harness: 'kiro',
        cli: true,
        started: raw?.created_at ?? state.created_at ?? null,
        agent,
        selectedAgents: agent ? [agent] : [],
        malformed: 0,
        turns: [],
        dispatches: [],
        skills: [],
        unattributedTools: 0,
        toolsWithoutResult: 0,
        cliTurns: Array.isArray(state.conversation_metadata?.user_turn_metadatas) ? state.conversation_metadata.user_turn_metadatas.length : 0,
      };
      Object.defineProperty(session, 'cliShape', { value: shape, enumerable: false });
      sessions.push(session);
    } catch { /* unreadable: left out, the ledger still has its usage */ }
  }
  return { sessions, read: sessions.length, withAgent: sessions.filter((session) => session.agent).length };
}


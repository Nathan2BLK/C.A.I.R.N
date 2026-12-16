import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CALL_ID, OWNER, RAW_ARGS, TOOL_PATHS, USER_TEXT, countToolsWithoutResult, markDuplicateTurns, parseJsonLines, setOutcome, shortName, summarizeArgs, userText } from './copilot.mjs';
import { parseJson } from '../fs/json.mjs';

// Claude Code transcripts: ~/.claude/projects/<encoded-cwd>/<session>.jsonl, one JSON object per line,
// and <session>/subagents/agent-<agentId>.jsonl (+ agent-<agentId>.meta.json) for each sub-agent run.
// Assumptions are listed in docs/REPLAY.md (Claude Code section); the reader only keeps what the
// normalized event model needs: turns, tool names, argument summaries, outcomes, dispatches, skills.

// Claude Code tool name -> the canonical name scenarios use (Copilot names). Names not in this table
// are kept as-is and counted under `unmappedTools`. Three are resolved from their input:
//   Agent / Task -> task, agent from input.subagent_type ("cairn:planner" -> "planner")
//   Skill        -> skill, name from input.skill ("cairn:brain-recall" -> "brain-recall")
//   mcp__...     -> "<server>-<tool>" (mcp__plugin_cairn_cairn__brain_search -> cairn-brain_search)
export const CLAUDE_TOOLS = Object.freeze({
  Read: 'view',
  LS: 'view',
  Write: 'create',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Glob: 'glob',
  Grep: 'grep',
  Bash: 'bash',
  PowerShell: 'powershell',
  BashOutput: 'read_bash',
  KillShell: 'stop_bash',
  KillBash: 'stop_bash',
  WebFetch: 'web_fetch',
  WebSearch: 'web_search',
  AskUserQuestion: 'ask_user',
  Agent: 'task',
  Task: 'task',
  Skill: 'skill',
});

const EDIT_TOOLS = new Set(['create', 'edit']);
// Claude Code starts "general-purpose" when an Agent call names no subagent_type.
const DEFAULT_AGENT = 'general-purpose';
const objectOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const numOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** "cairn:planner" -> "planner"; built-ins keep their name, lower-cased ("Explore" -> "explore"). */
export function claudeAgent(value) {
  if (value === undefined || value === null || value === '') return null;
  return shortName(value).toLowerCase();
}

/**
 * MCP tool names: "mcp__<server>__<tool>" for a server the user configured, and
 * "mcp__plugin_<plugin>_<server>__<tool>" for a server a plugin ships (Cairn's own server:
 * mcp__plugin_cairn_cairn__brain_search). Plugin names have no "_" (kebab-case), so the first "_"
 * after "plugin_" ends the plugin name. Returns "<server>-<tool>" or null.
 */
export function mcpName(toolName) {
  const plugin = /^mcp__plugin_([^_]+)_(.+?)__(.+)$/.exec(toolName);
  if (plugin) return `${plugin[2]}-${plugin[3]}`;
  const user = /^mcp__(.+?)__(.+)$/.exec(toolName);
  return user ? `${user[1]}-${user[2]}` : null;
}

function editedPaths(input) {
  const object = objectOf(input);
  const path = object.file_path ?? object.notebook_path ?? object.path;
  return typeof path === 'string' ? [path] : [];
}

/** Returns { name, raw, mapped, agent?, skill? }; `raw` is what assertions read. */
export function canonicalClaudeTool(toolName, input) {
  const object = objectOf(input);
  const mcp = toolName.startsWith('mcp__') ? mcpName(toolName) : null;
  if (mcp) return { name: mcp, raw: input ?? null, mapped: true };
  const mapped = CLAUDE_TOOLS[toolName];
  if (!mapped) return { name: toolName, raw: input ?? null, mapped: false };
  if (mapped === 'task') {
    // "Agent" since Claude Code 2.x, "Task" before; the todo tools (TaskCreate...) are other names.
    return { name: 'task', raw: input ?? null, mapped: true, agent: claudeAgent(object.subagent_type) ?? DEFAULT_AGENT };
  }
  if (mapped === 'skill') {
    const skill = object.skill ?? object.command ?? object.name;
    return typeof skill === 'string' && skill
      ? { name: 'skill', raw: input ?? null, mapped: true, skill: shortName(skill).replace(/^\//, '') }
      : { name: toolName, raw: input ?? null, mapped: false };
  }
  return { name: mapped, raw: input ?? null, mapped: true };
}

// Blocks Claude Code adds to a user line: reminders, local command output and the expanded command
// message. A typed slash command keeps its name and arguments as text ("/cairn:x args").
const CLAUDE_INJECTED = /<(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|command-message)>[\s\S]*?<\/\1>/g;

export function claudeUserText(content) {
  const text = typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content : []).filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n');
  return userText(text.replace(CLAUDE_INJECTED, ' ').replace(/<\/?(command-name|command-args)>/g, ' ').replace(/[ \t]{2,}/g, ' '));
}

const blocksOf = (message) => (Array.isArray(message?.content) ? message.content : []);

function newState(session) {
  return {
    session,
    current: null,
    calls: new Set(),
    toolOfCall: new Map(),
    turnOfCall: new Map(),
    callOfAgent: new Map(),
    // Tools a sub-agent added after each dispatch call, so later ones keep their order.
    insertedAfter: new Map(),
  };
}

function addTool(state, event, block, { turn, sub, after }) {
  const { session } = state;
  const toolName = String(block.name ?? 'unknown');
  const resolved = canonicalClaudeTool(toolName, block.input);
  if (!resolved.mapped) session.unmappedTools[toolName] = (session.unmappedTools[toolName] ?? 0) + 1;
  const paths = EDIT_TOOLS.has(resolved.name) ? editedPaths(resolved.raw) : null;
  const args = summarizeArgs(resolved.name, resolved.raw, paths);
  if (resolved.agent) args.agent = resolved.agent;
  if (resolved.skill) args.skill = resolved.skill;
  const tool = { name: resolved.name, ts: event.timestamp ?? null, sub, args, ok: null };
  Object.defineProperty(tool, RAW_ARGS, { value: resolved.raw });
  Object.defineProperty(tool, TOOL_PATHS, { value: paths ?? [] });
  Object.defineProperty(tool, CALL_ID, { value: block.id ?? null });
  // A sub-agent run's calls belong to the dispatch that started it; 1.x side-chain lines name no run.
  Object.defineProperty(tool, OWNER, { value: after ? after[CALL_ID] ?? null : null });
  if (block.id) {
    state.toolOfCall.set(block.id, tool);
    state.turnOfCall.set(block.id, turn);
  }
  if (after) {
    // A sub-agent's calls follow the call that dispatched it, in their own order.
    const anchor = state.insertedAfter.get(after) ?? after;
    turn.tools.splice(turn.tools.indexOf(anchor) + 1, 0, tool);
    state.insertedAfter.set(after, tool);
  } else turn.tools.push(tool);
  if (tool.name === 'task') session.dispatches.push({ agent: args.agent, userIndex: turn.userIndex, ts: tool.ts, sub, callId: block.id ?? null });
  if (tool.name === 'skill') {
    session.skills.push({ skill: args.skill, userIndex: turn.userIndex, ts: tool.ts });
    if (!turn.skills.includes(args.skill)) turn.skills.push(args.skill);
  }
  return tool;
}

// tool_result blocks: is_error gives the outcome (no error code is kept). A dispatch's result line
// carries toolUseResult.agentId, the link to subagents/agent-<agentId>.jsonl, and, when present,
// the run's own totals (totalTokens, totalToolUseCount, totalDurationMs).
function addResults(state, event) {
  const extra = objectOf(event.toolUseResult);
  for (const block of blocksOf(event.message)) {
    if (block?.type !== 'tool_result' || !block.tool_use_id) continue;
    const tool = state.toolOfCall.get(block.tool_use_id);
    if (!tool) continue;
    setOutcome(tool, block.is_error !== true);
    tool.doneTs = event.timestamp ?? null;
    if (tool.name === 'task') {
      if (typeof extra.agentId === 'string' && extra.agentId) state.callOfAgent.set(extra.agentId, block.tool_use_id);
      tool.run = { tokens: numOrNull(extra.totalTokens), toolCalls: numOrNull(extra.totalToolUseCount), durationMs: numOrNull(extra.totalDurationMs) };
    }
  }
}

const isResultLine = (event) => blocksOf(event.message).some((block) => block?.type === 'tool_result');

function startTurn(state, event) {
  const { session } = state;
  const text = claudeUserText(event.message?.content);
  const origin = text === '' ? 'system' : 'user';
  const turn = {
    userIndex: session.turns.length,
    eventId: event.uuid ?? null,
    duplicate: false,
    origin,
    delivery: null,
    ts: event.timestamp ?? null,
    agent: session.agent,
    tools: [],
    skills: [],
  };
  Object.defineProperty(turn, USER_TEXT, { value: text });
  session.turns.push(turn);
  state.current = turn;
}

function seen(state, block) {
  if (!block.id) return false;
  if (state.calls.has(block.id)) {
    state.session.repeatedToolCalls += 1;
    return true;
  }
  state.calls.add(block.id);
  return false;
}

/**
 * One Claude Code session in the normalized shape, harness "claude-code".
 * `subagents`: [{ agentId, events, meta }] from <session>/subagents/; their tool calls join the turn
 * that dispatched them (sub: true), found by meta.toolUseId or toolUseResult.agentId.
 */
export function normalizeClaudeEvents(id, events, { malformed = 0, subagents = [] } = {}) {
  const session = {
    id,
    harness: 'claude-code',
    started: null,
    agent: null,
    selectedAgents: [],
    malformed,
    turns: [],
    dispatches: [],
    skills: [],
    unattributedTools: 0,
    repeatedToolCalls: 0,
    toolsWithoutResult: 0,
    unmappedTools: {},
    subagentRuns: 0,
    orphanSubagents: 0,
    // Replies a model really wrote (one per message id; Claude Code's "<synthetic>" placeholders left
    // out), sub-agent runs included. 0 = the session made no model call: no usage row is expected.
    modelReplies: 0,
  };
  const state = newState(session);
  const replies = new Set();
  const countReply = (event) => {
    const message = event?.message;
    if (event?.type !== 'assistant' || !message || typeof message !== 'object' || message.model === '<synthetic>' || !message.usage) return;
    const id = message.id ?? event.uuid ?? `${replies.size}`;
    if (replies.has(id)) return;
    replies.add(id);
    session.modelReplies += 1;
  };
  for (const run of subagents) for (const event of Array.isArray(run.events) ? run.events : []) countReply(event);
  for (const event of events) {
    countReply(event);
    session.started ??= typeof event.timestamp === 'string' ? event.timestamp : null;
    if (event.type === 'agent-setting' && typeof event.agentSetting === 'string') {
      // The main-thread agent (claude --agent cairn:coordinator, or the agent setting).
      session.agent = claudeAgent(event.agentSetting);
      if (session.agent && !session.selectedAgents.includes(session.agent)) session.selectedAgents.push(session.agent);
    } else if (event.type === 'user') {
      // Lines Claude Code writes itself (isMeta: a slash command's expanded prompt, caveats;
      // isCompactSummary: the summary a compacted session continues from) belong to the turn in progress.
      if (isResultLine(event)) addResults(state, event);
      else if (event.isSidechain !== true && event.isMeta !== true && event.isCompactSummary !== true) startTurn(state, event);
    } else if (event.type === 'assistant') {
      // Claude Code writes one line per content block of a reply, each with the same message.id:
      // every tool_use block is read once, by its own id.
      for (const block of blocksOf(event.message)) {
        if (block?.type !== 'tool_use' || seen(state, block)) continue;
        if (!state.current) {
          session.unattributedTools += 1;
          continue;
        }
        // Claude Code 1.x wrote sub-agent lines into the session file, marked isSidechain.
        addTool(state, event, block, { turn: state.current, sub: event.isSidechain === true });
      }
    }
  }
  // Sub-agent runs: attached once their dispatch call is known (a nested run waits for its parent run).
  let pending = subagents.filter((run) => Array.isArray(run.events));
  let progress = true;
  while (pending.length > 0 && progress) {
    progress = false;
    const next = [];
    for (const run of pending) {
      const callId = (typeof run.meta?.toolUseId === 'string' && run.meta.toolUseId) || state.callOfAgent.get(run.agentId);
      const parent = callId ? state.toolOfCall.get(callId) : undefined;
      const turn = callId ? state.turnOfCall.get(callId) : undefined;
      if (!parent || !turn) {
        next.push(run);
        continue;
      }
      progress = true;
      session.subagentRuns += 1;
      for (const event of run.events) {
        if (event.type === 'user' && isResultLine(event)) addResults(state, event);
        if (event.type !== 'assistant') continue;
        for (const block of blocksOf(event.message)) {
          if (block?.type !== 'tool_use' || seen(state, block)) continue;
          addTool(state, event, block, { turn, sub: true, after: parent });
        }
      }
    }
    pending = next;
  }
  session.orphanSubagents = pending.length;
  // The agent setting names the main-thread agent of the whole session, wherever its line is.
  for (const turn of session.turns) turn.agent ??= session.agent;
  session.toolsWithoutResult = countToolsWithoutResult(session);
  for (const dispatch of session.dispatches) {
    const tool = dispatch.callId ? state.toolOfCall.get(dispatch.callId) : undefined;
    dispatch.ok = tool?.ok ?? null;
    dispatch.doneTs = tool?.doneTs ?? null;
    dispatch.model = null;
    dispatch.tokens = tool?.run?.tokens ?? null;
    dispatch.toolCalls = tool?.run?.toolCalls ?? null;
    dispatch.durationMs = tool?.run?.durationMs ?? null;
    dispatch.durationExact = dispatch.durationMs !== null;
    dispatch.nanoAiu = null;
    Object.defineProperty(dispatch, CALL_ID, { value: dispatch.callId ?? null });
    delete dispatch.callId;
  }
  for (const turn of session.turns) for (const tool of turn.tools) delete tool.run;
  return session;
}

function list(directory) {
  try { return readdirSync(directory, { withFileTypes: true }); } catch { return []; }
}

function readMeta(file) {
  if (!existsSync(file)) return null;
  try {
    const value = parseJson(readFileSync(file, 'utf8'));
    return { toolUseId: typeof value?.toolUseId === 'string' ? value.toolUseId : null, agentType: value?.agentType ?? null };
  } catch {
    return { invalid: true };
  }
}

/** The sub-agent runs of one session: <project>/<session>/subagents/agent-<id>.jsonl. */
export function readSubagentRuns(directory) {
  const runs = [];
  const sub = join(directory, 'subagents');
  for (const entry of list(sub)) {
    if (!entry.isFile() || !/^agent-.+\.jsonl$/.test(entry.name)) continue;
    const agentId = entry.name.slice('agent-'.length, -'.jsonl'.length);
    const { events, malformed } = parseJsonLines(readFileSync(join(sub, entry.name), 'utf8'));
    runs.push({ agentId, events, malformed, meta: readMeta(join(sub, `agent-${agentId}.meta.json`)) });
  }
  return runs.sort((a, b) => a.agentId.localeCompare(b.agentId));
}

export function readClaudeSession(file, id = basename(file, '.jsonl')) {
  const { events, malformed } = parseJsonLines(readFileSync(file, 'utf8'));
  const subagents = readSubagentRuns(join(file, '..', id));
  const session = normalizeClaudeEvents(id, events, { malformed: malformed + subagents.reduce((sum, run) => sum + run.malformed, 0), subagents });
  session.invalidMeta = subagents.filter((run) => run.meta?.invalid).length;
  return session;
}

/**
 * Reads every Claude Code session under the projects root with the Copilot report shape.
 * Session directories that hold sub-agent runs but no <session>.jsonl are counted (`missingEvents`).
 */
export function readClaudeSessions({ root, since } = {}) {
  const report = {
    root,
    exists: Boolean(root) && existsSync(root),
    projects: 0,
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
    subagentRuns: 0,
    orphanSubagents: 0,
    invalidMeta: 0,
    duplicateFiles: 0,
    unmappedTools: {},
  };
  const sessions = [];
  const byId = new Map();
  if (!report.exists) return { sessions, report };
  for (const project of list(root).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))) {
    report.projects += 1;
    const directory = join(root, project.name);
    const entries = list(directory);
    const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => entry.name).sort();
    const ids = new Set(files.map((name) => basename(name, '.jsonl')));
    report.missingEvents += entries.filter((entry) => entry.isDirectory() && !ids.has(entry.name) && existsSync(join(directory, entry.name, 'subagents'))).length;
    for (const name of files) {
      report.directories += 1;
      const file = join(directory, name);
      const id = basename(name, '.jsonl');
      try {
        if (since && statSync(file).mtime < since) {
          report.skippedBeforeSince += 1;
          continue;
        }
        const session = readClaudeSession(file, id);
        // The same session file can sit in two project folders (a project folder renamed or copied):
        // one session, kept once (the copy with more turns), the other counted.
        const twin = byId.get(id);
        if (twin) {
          report.duplicateFiles += 1;
          if (twin.turns.length >= session.turns.length) continue;
          sessions.splice(sessions.indexOf(twin), 1);
          report.read -= 1;
        }
        byId.set(id, session);
        report.read += 1;
        report.malformedLines += session.malformed;
        report.unattributedTools += session.unattributedTools;
        report.toolsWithoutResult += session.toolsWithoutResult;
        report.repeatedToolCalls += session.repeatedToolCalls;
        report.subagentRuns += session.subagentRuns;
        report.orphanSubagents += session.orphanSubagents;
        report.invalidMeta += session.invalidMeta;
        delete session.invalidMeta;
        for (const [tool, count] of Object.entries(session.unmappedTools)) report.unmappedTools[tool] = (report.unmappedTools[tool] ?? 0) + count;
        sessions.push(session);
      } catch (error) {
        report.unreadable.push({ id, error: error.code ?? 'read-failed' });
      }
    }
  }
  report.duplicateTurns = markDuplicateTurns(sessions);
  report.unmappedTools = Object.fromEntries(Object.entries(report.unmappedTools).sort(([a], [b]) => a.localeCompare(b)));
  return { sessions, report };
}

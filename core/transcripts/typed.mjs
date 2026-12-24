// What the person typed to their AI tools, and only that. In a session file many other things carry the role
// "user": tool results, the brief of a sub-agent, reminders the tool adds, the prompt of a scheduled task, the
// summary Cairn sends when a conversation moves to another tool, a script that calls the tool. Each reader below
// keeps a line only when it is a person's, and a session nobody typed in is left out whole.
// Read from the session files at the moment it is asked for; nothing is stored or logged here.
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseJson } from '../fs/json.mjs';
import { claudeUserText } from './claude-code.mjs';
import { parseJsonLines, userText } from './copilot.mjs';
import { subagentRunId } from './kiro-handoffs.mjs';

const MAX_FILE_BYTES = 64 * 1024 * 1024;
// core/schedule/run.mjs and core/workspace/handover.mjs write these openings (test/learn.test.mjs holds them together).
const SCHEDULED = /^Scheduled task: /;
const HANDED_OVER = /^You are taking over a conversation the person had with /;
const HANDED_OVER_END = "The person's next message:";
// A program that calls the tool (Claude Code writes how it was started): typed only when it was Cairn's own window.
const PROGRAM = /^sdk\b|^sdk-|^mcp$|github|action/i;
const COACH = /(?:^|[-:/])coach$/i;
const COMMAND = /^\s*(?:\/[\w:-]+(?:\s|$)|!|#)|^\s*<[a-z][\w-]*>|^\[Request interrupted/i;

const list = (directory) => { try { return readdirSync(directory, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.')); } catch { return []; } };
const inTemp = (cwd) => typeof cwd === 'string' && cwd.toLowerCase().startsWith(tmpdir().toLowerCase());

/** The person's own words of one message, or null when it holds none. */
export function ownWords(text) {
  let own = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (HANDED_OVER.test(own)) {
    const end = own.lastIndexOf(HANDED_OVER_END);
    if (end < 0) return null;
    own = own.slice(end + HANDED_OVER_END.length).trim();
  }
  return !own || SCHEDULED.test(own) || COMMAND.test(own) ? null : own;
}

/**
 * The text of a regular file, through one open handle: the age and the size checked are those of the very file read,
 * and an old one is never read. The open never waits (O_NONBLOCK, absent on Windows), so a pipe is passed over.
 * null when it is not a file, or is older than `since`.
 */
function regularText(file, since = null) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (since && stat.mtime < since)) return null;
    if (stat.size > MAX_FILE_BYTES) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** The lines of a session file written to since `since`; none when it is older, too large, gone or unreadable. */
function lines(file, options) {
  try {
    const text = regularText(file, options.since);
    return text === null ? [] : parseJsonLines(text).events;
  } catch (error) {
    if (error.code !== 'ENOENT') options.unreadable += 1;
    return [];
  }
}

function* claude(root, options) {
  const seen = new Set();
  for (const project of list(root).filter((entry) => entry.isDirectory())) {
    for (const entry of list(join(root, project.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const file = join(root, project.name, entry.name);
      const session = basename(entry.name, '.jsonl');
      const messages = [];
      let person = true;
      for (const event of lines(file, options)) {
        if (event.type === 'agent-setting' && COACH.test(String(event.agentSetting ?? ''))) person = false;
        if (event.type !== 'user' || event.isSidechain === true || event.isMeta === true || event.isCompactSummary === true || event.isVisibleInTranscriptOnly === true) continue;
        if (event.toolUseResult !== undefined || (Array.isArray(event.message?.content) && event.message.content.some((block) => block?.type === 'tool_result'))) continue;
        if (event.origin && typeof event.origin === 'object' && event.origin.kind && event.origin.kind !== 'human') continue;
        if (PROGRAM.test(String(event.entrypoint ?? '')) && !options.windowSessions.has(session)) continue;
        // A resumed or forked session copies earlier lines with their ids.
        if (event.uuid) { if (seen.has(event.uuid)) continue; seen.add(event.uuid); }
        const raw = claudeUserText(event.message?.content);
        if (SCHEDULED.test(raw)) person = false;
        messages.push({ tool: 'claude-code', session, at: event.timestamp ?? null, cwd: event.cwd ?? null, text: raw });
      }
      if (person) yield* messages;
    }
  }
}

function* copilot(root, options) {
  const seen = new Set();
  for (const entry of list(root)) {
    const file = join(root, entry.name, 'events.jsonl');
    if (!entry.isDirectory()) continue;
    const messages = [];
    let person = true;
    let cwd = null;
    for (const event of lines(file, options)) {
      const data = event.data && typeof event.data === 'object' ? event.data : {};
      cwd = data.context?.cwd ?? (event.type === 'session.start' ? data.cwd : null) ?? cwd;
      if (typeof data.agentName === 'string' && event.type === 'subagent.selected' && COACH.test(data.agentName)) person = false;
      if (event.type !== 'user.message' || (data.source !== undefined && data.source !== null)) continue;
      if (event.id) { if (seen.has(event.id)) continue; seen.add(event.id); }
      const raw = userText(data.content);
      if (SCHEDULED.test(raw)) person = false;
      messages.push({ tool: 'copilot', session: entry.name, at: event.timestamp ?? null, cwd, text: raw });
    }
    if (person) yield* messages;
  }
}

function* kiro(root, options) {
  for (const workspace of list(root)) {
    if (!workspace.isDirectory() || workspace.name === 'cli') continue;
    for (const entry of list(join(root, workspace.name))) {
      const directory = join(root, workspace.name, entry.name);
      const file = join(directory, 'messages.jsonl');
      if (!entry.isDirectory()) continue;
        let meta = {};
      try { meta = parseJson(regularText(join(directory, 'session.json')) ?? '{}') ?? {}; } catch { /* no session.json: the messages still say who spoke */ }
      // A specialist's own session: its "user" is the agent that handed it the work.
      if (subagentRunId(meta.workspacePaths) || COACH.test(String(meta.agentMode ?? ''))) continue;
      const cwd = Array.isArray(meta.workspacePaths) && typeof meta.workspacePaths[0] === 'string' ? meta.workspacePaths[0] : null;
      const messages = [];
      let person = true;
      for (const event of lines(file, options)) {
        const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
        if (payload.type !== 'user' || typeof payload.content !== 'string') continue;
        const raw = userText(payload.content);
        if (SCHEDULED.test(raw)) person = false;
        messages.push({ tool: 'kiro', session: entry.name, at: event.timestamp ?? null, cwd, text: raw });
      }
      if (person) yield* messages;
    }
  }
}

const READERS = { 'claude-code': claude, copilot, kiro };

/** The tools' own ids of the conversations held in Cairn's window (never those of a scheduled task). */
export function windowSessions(home) {
  try {
    const value = parseJson(readFileSync(join(home, 'workspace', 'sessions', 'index.json'), 'utf8'));
    return new Set((Array.isArray(value?.sessions) ? value.sessions : []).map((row) => row?.meta?.toolSessionId ?? row?.toolSessionId).filter((id) => typeof id === 'string'));
  } catch { return new Set(); }
}

/**
 * Every message the person typed since `since`, oldest first: { tool, session, at, cwd, text }.
 * @param {{ roots: { claudeCode?: string, copilot?: string, kiro?: string }, home?: string, since?: Date }} options
 * @returns {{ messages: object[], unreadable: number }}
 */
export function typedMessages({ roots = {}, home = null, since = null } = {}) {
  const messages = [];
  const options = { since, windowSessions: home ? windowSessions(home) : new Set(), unreadable: 0 };
  for (const [tool, root] of [['claude-code', roots.claudeCode], ['copilot', roots.copilot], ['kiro', roots.kiro]]) {
    if (!root) continue;
    for (const message of READERS[tool](root, options)) {
      const text = ownWords(message.text);
      if (!text || inTemp(message.cwd) || (since && message.at && Date.parse(message.at) < since.getTime())) continue;
      messages.push({ ...message, text });
    }
  }
  messages.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
  return { messages, unreadable: options.unreadable };
}

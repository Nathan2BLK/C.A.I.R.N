// The messages of one session, read on demand for the hub's work trace: what you asked, the brief each
// agent got when work was handed to it, what it sent back and the main agent's last reply of each turn.
// Read from the session file at the moment it is asked for, never stored or logged. Secrets are masked
// (core/brain/secrets.mjs) and each text is cut to MAX_TEXT characters. Supported: Claude Code and
// Copilot. Kiro runs each sub-agent in its own session: not supported (the caller says so).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecrets } from '../brain/secrets.mjs';
import { CALL_ID, parseJsonLines, shortName, userText } from './copilot.mjs';
import { claudeAgent, claudeUserText, normalizeClaudeEvents, readSubagentRuns } from './claude-code.mjs';
import { normalizeCopilotEvents } from './copilot.mjs';

export const MESSAGES_SCHEMA = 'cairn.work-messages/1';
export const MAX_TEXT = 4000;
export const MAX_MESSAGES = 400;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MESSAGE_HARNESSES = ['claude-code', 'copilot'];
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A session id as the harnesses write them; anything else (paths, "..") is refused. */
export const validSessionId = (id) => typeof id === 'string' && SESSION_ID.test(id) && !id.includes('..');

function clean(text) {
  const raw = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return null;
  const redacted = redactSecrets(raw);
  const cut = redacted.text.length > MAX_TEXT;
  return { text: cut ? `${redacted.text.slice(0, MAX_TEXT).trimEnd()}…` : redacted.text, cut, length: raw.length, masked: redacted.count };
}

// Text out of a tool result or message content in any of the shapes the harnesses write.
export function textOf(value, depth = 0) {
  if (value === null || value === undefined || depth > 4) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => textOf(item, depth + 1)).filter(Boolean).join('\n');
  if (typeof value === 'object') {
    if (value.type && value.type !== 'text' && typeof value.text !== 'string' && !value.content) return '';
    for (const key of ['text', 'content', 'detailedContent', 'message', 'output', 'result']) {
      if (value[key] !== undefined) {
        const text = textOf(value[key], depth + 1);
        if (text) return text;
      }
    }
  }
  return '';
}

function list(directory) {
  try { return readdirSync(directory, { withFileTypes: true }); } catch { return []; }
}

/** Where a session's file is, under the tool's own root only. */
export function locateSession(harness, id, roots = {}) {
  if (!validSessionId(id)) return null;
  if (harness === 'claude-code' && roots.claudeCode) {
    for (const project of list(roots.claudeCode)) {
      if (!project.isDirectory() || project.name.startsWith('.')) continue;
      const file = join(roots.claudeCode, project.name, `${id}.jsonl`);
      if (existsSync(file)) return file;
    }
  }
  if (harness === 'copilot' && roots.copilot) {
    const file = join(roots.copilot, id, 'events.jsonl');
    if (existsSync(file)) return file;
  }
  return null;
}

function push(out, message) {
  const body = clean(message.text);
  if (!body) return;
  out.push({ ...message, ...body });
}

const blocksOf = (message) => (Array.isArray(message?.content) ? message.content : []);
const isResultLine = (event) => blocksOf(event.message).some((block) => block?.type === 'tool_result');

/** Claude Code: the session file and its sub-agent runs. */
export function claudeMessages(file, id) {
  const { events } = parseJsonLines(readFileSync(file, 'utf8'));
  const runs = readSubagentRuns(join(file, '..', id));
  const session = normalizeClaudeEvents(id, events, { subagents: runs });
  const nOfCall = new Map(session.dispatches.map((dispatch, index) => [dispatch[CALL_ID], index + 1]));
  const agentOfCall = new Map(session.dispatches.map((dispatch) => [dispatch[CALL_ID], dispatch.agent]));
  const lead = session.agent ? shortName(session.agent) : 'main';
  const out = [];
  const walk = (lines, speaker, { main }) => {
    let lastText = null;
    const flush = () => { if (main && lastText) push(out, { kind: 'reply', from: lead, to: 'you', ts: lastText.ts, text: lastText.text }); lastText = null; };
    for (const event of lines) {
      if (event.type === 'user') {
        if (isResultLine(event)) {
          for (const block of blocksOf(event.message)) {
            if (block?.type !== 'tool_result' || !nOfCall.has(block.tool_use_id)) continue;
            push(out, { kind: 'result', n: nOfCall.get(block.tool_use_id), from: agentOfCall.get(block.tool_use_id), to: speaker, ts: event.timestamp ?? null, ok: block.is_error !== true, text: textOf(block.content) });
          }
        } else if (main && event.isSidechain !== true && event.isMeta !== true && event.isCompactSummary !== true) {
          flush();
          push(out, { kind: 'ask', from: 'you', to: lead, ts: event.timestamp ?? null, text: claudeUserText(event.message?.content) });
        }
      } else if (event.type === 'assistant' && (event.isSidechain !== true || !main)) {
        for (const block of blocksOf(event.message)) {
          if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) lastText = { ts: event.timestamp ?? null, text: block.text };
          if (block?.type === 'tool_use' && nOfCall.has(block.id)) {
            const input = block.input && typeof block.input === 'object' ? block.input : {};
            const text = [input.description, input.prompt].filter((part) => typeof part === 'string' && part.trim()).join('\n\n');
            push(out, { kind: 'brief', n: nOfCall.get(block.id), from: speaker, to: agentOfCall.get(block.id) ?? claudeAgent(input.subagent_type), ts: event.timestamp ?? null, text });
          }
        }
      }
    }
    flush();
  };
  walk(events, lead, { main: true });
  for (const run of runs) {
    const callId = run.meta?.toolUseId;
    const speaker = (callId && agentOfCall.get(callId)) || (run.meta?.agentType ? claudeAgent(run.meta.agentType) : 'sub-agent');
    walk(run.events, speaker, { main: false });
  }
  return { lead, messages: out };
}

/** Copilot: events.jsonl of the session directory. */
export function copilotMessages(file, id) {
  const { events } = parseJsonLines(readFileSync(file, 'utf8'));
  const session = normalizeCopilotEvents(id, events);
  const nOfCall = new Map(session.dispatches.map((dispatch, index) => [dispatch[CALL_ID], index + 1]));
  const agentOfCall = new Map(session.dispatches.map((dispatch) => [dispatch[CALL_ID], dispatch.agent]));
  const speakerOfCall = new Map();
  const leadName = session.agent ?? session.turns.find((turn) => turn.agent)?.agent ?? null;
  const lead = leadName ? shortName(leadName) : 'main';
  const out = [];
  let lastText = null;
  const flush = () => { if (lastText) push(out, { kind: 'reply', from: lead, to: 'you', ts: lastText.ts, text: lastText.text }); lastText = null; };
  for (const event of events) {
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    if (event.type === 'user.message') {
      // A brief from another agent (a sub-agent prompt) arrives as a user message with an agent source.
      if (typeof data.source === 'string' && data.source.startsWith('agent')) continue;
      flush();
      push(out, { kind: 'ask', from: 'you', to: lead, ts: event.timestamp ?? null, text: userText(textOf(data.content)) });
    } else if (event.type === 'assistant.message' && !data.parentToolCallId) {
      const text = textOf(data.content);
      if (text.trim()) lastText = { ts: event.timestamp ?? null, text };
    } else if (event.type === 'tool.execution_start' && nOfCall.has(data.toolCallId)) {
      const args = data.arguments && typeof data.arguments === 'object' ? data.arguments : {};
      const speaker = data.parentToolCallId && agentOfCall.has(data.parentToolCallId) ? agentOfCall.get(data.parentToolCallId) : lead;
      speakerOfCall.set(data.toolCallId, speaker);
      const text = [args.description, args.prompt, args.task, args.query].filter((part) => typeof part === 'string' && part.trim()).join('\n\n');
      push(out, { kind: 'brief', n: nOfCall.get(data.toolCallId), from: speaker, to: agentOfCall.get(data.toolCallId) ?? shortName(args.agent_type ?? args.name), ts: event.timestamp ?? null, text });
    } else if (event.type === 'tool.execution_complete' && nOfCall.has(data.toolCallId)) {
      push(out, { kind: 'result', n: nOfCall.get(data.toolCallId), from: agentOfCall.get(data.toolCallId), to: speakerOfCall.get(data.toolCallId) ?? lead, ts: event.timestamp ?? null, ok: data.success !== false, text: textOf(data.result ?? data.error) });
    }
  }
  flush();
  return { lead, messages: out };
}

/**
 * @returns {{schema, harness, id, available: boolean, reason?: string, lead?, messages: object[], omitted: number}}
 */
export function sessionMessages({ harness, id, roots = {} }) {
  const base = { schema: MESSAGES_SCHEMA, harness, id, messages: [], omitted: 0 };
  if (!MESSAGE_HARNESSES.includes(harness)) return { ...base, available: false, reason: 'not-supported' };
  if (!validSessionId(id)) return { ...base, available: false, reason: 'invalid-id' };
  const file = locateSession(harness, id, roots);
  if (!file) return { ...base, available: false, reason: 'not-found' };
  if (statSync(file).size > MAX_FILE_BYTES) return { ...base, available: false, reason: 'too-large' };
  const { lead, messages } = harness === 'claude-code' ? claudeMessages(file, id) : copilotMessages(file, id);
  const sorted = messages.map((message, index) => ({ ...message, index }))
    .sort((a, b) => String(a.ts ?? '').localeCompare(String(b.ts ?? '')) || a.index - b.index)
    .map(({ index, ...message }) => message);
  return { ...base, available: true, lead: lead ? shortName(lead) : null, messages: sorted.slice(0, MAX_MESSAGES), omitted: Math.max(0, sorted.length - MAX_MESSAGES) };
}

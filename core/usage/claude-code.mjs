// Claude Code usage: the token counts Claude Code itself writes in its transcripts,
// ~/.claude/projects/<project>/<session>.jsonl (and <session>/subagents/*.jsonl for hand-offs).
// Every assistant line carries message.usage (input, output, cache write, cache read tokens) and
// message.model. Claude Code writes one line per content block of a reply, each with the same
// usage, so a reply is counted once, by message id and request id. Message text is never kept.
//
// Unit `token`: the tokens a reply really processed fresh, input + cache writes + output; cache
// reads are kept in `cached` and not in the total (they are cheap and would drown the number).
// Exact: Claude Code reports them itself. Subscriptions have no credit per call, so tokens are the
// honest measure; Cairn never converts them to money.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseJson } from '../fs/json.mjs';

export const CLAUDE_UNIT = 'token';

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function list(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

/** Every transcript under the projects root: session files and their sub-agent files. */
export function claudeTranscriptFiles(root) {
  if (!root || !existsSync(root)) return [];
  const files = [];
  for (const project of list(root).filter((entry) => entry.isDirectory())) {
    const dir = join(root, project.name);
    for (const entry of list(dir)) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(join(dir, entry.name));
      else if (entry.isDirectory()) {
        // <session>/subagents/agent-*.jsonl: hand-offs of that session (Claude Code 2.x).
        const sub = join(dir, entry.name, 'subagents');
        for (const inner of list(sub)) if (inner.isFile() && inner.name.endsWith('.jsonl')) files.push(join(sub, inner.name));
      }
    }
  }
  return files;
}

// The agent a line ran as, when Claude Code says it: `attributionAgent` on assistant lines (the
// sub-agent type), `agentSetting` (a session started with --agent or the `agent` setting).
function lineAgent(event) {
  for (const value of [event?.attributionAgent, event?.agentSetting]) if (typeof value === 'string' && value) return value;
  return null;
}

// <session>/subagents/agent-<id>.jsonl: the parent session is the folder name, the agent type is in
// agent-<id>.meta.json (`agentType`). Null for a top-level session file.
function subagentFile(path) {
  const dir = dirname(path);
  if (basename(dir) !== 'subagents') return null;
  const name = basename(path, '.jsonl');
  let agentType = null;
  try {
    const meta = parseJson(readFileSync(join(dir, `${name}.meta.json`), 'utf8'));
    if (typeof meta?.agentType === 'string' && meta.agentType) agentType = meta.agentType;
  } catch { /* no manifest (older Claude Code): the lines may still name the agent */ }
  return { parent: basename(dirname(dir)), agentId: name.replace(/^agent-/, ''), agentType };
}

/** True for an agent Cairn installed for Claude Code: `cairn:<role>`. */
export const isCairnAgent = (name) => typeof name === 'string' && /^cairn:[\w.-]+$/.test(name);

/**
 * collectClaudeCode({ root, since }) -> ledger rows, one per assistant reply:
 * { tool: 'claude-code', session_id, ts, model, call_id, input_tokens, output_tokens, cached,
 *   cache_write_tokens, cost_native, unit: 'token', sidechain?, agent?, agent_id?, parent_session_id? }
 * `agent` is the agent Claude Code names for the reply (`cairn:<role>` for a Cairn agent);
 * `agent_id` and `parent_session_id` mark a sub-agent reply and the session that started it.
 * `since` skips older replies; files not changed since then are not read at all.
 */
export function collectClaudeCode({ root, since = new Date(0) }) {
  const seen = new Set();
  const rows = [];
  const sinceTime = since.getTime();
  for (const path of claudeTranscriptFiles(root)) {
    try { if (statSync(path).mtimeMs < sinceTime) continue; } catch { continue; }
    let text;
    try { text = readFileSync(path, 'utf8'); } catch { continue; }
    const fallbackSession = basename(path, '.jsonl');
    const sub = subagentFile(path);
    let sessionAgent = null;
    for (const line of text.split(/\r?\n/)) {
      const hasUsage = line.includes('"usage"');
      if (!hasUsage && !line.includes('"agentSetting"')) continue;
      let event;
      try { event = parseJson(line); } catch { continue; }
      if (!hasUsage) { sessionAgent = lineAgent(event) ?? sessionAgent; continue; }
      if (event?.type !== 'assistant') continue;
      const message = event.message ?? {};
      const usage = message.usage;
      if (!usage || typeof usage !== 'object') continue;
      const model = typeof message.model === 'string' ? message.model : 'unknown';
      if (model === '<synthetic>') continue; // Claude Code's own placeholder replies, no model call
      const ts = event.timestamp;
      if (!ts || !Number.isFinite(new Date(ts).getTime()) || new Date(ts).getTime() < sinceTime) continue;
      const key = `${message.id ?? event.uuid ?? ''}\u0000${event.requestId ?? ''}`;
      if (message.id && seen.has(key)) continue;
      if (message.id) seen.add(key);
      const input = number(usage.input_tokens);
      const output = number(usage.output_tokens);
      const write = number(usage.cache_creation_input_tokens);
      const read = number(usage.cache_read_input_tokens);
      const sidechain = Boolean(event.isSidechain || sub);
      const agent = lineAgent(event) ?? sub?.agentType ?? (sidechain ? null : sessionAgent);
      const agentId = sub?.agentId ?? (typeof event.agentId === 'string' && event.agentId ? event.agentId : null);
      const parent = sub?.parent ?? null;
      const sessionId = typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : fallbackSession;
      rows.push({
        tool: 'claude-code',
        session_id: sessionId,
        ts,
        model,
        ...(message.id ? { call_id: message.id } : {}),
        input_tokens: input,
        output_tokens: output,
        cached: read,
        cache_write_tokens: write,
        cost_native: input + write + output,
        unit: CLAUDE_UNIT,
        ...(sidechain ? { sidechain: true } : {}),
        ...(agent ? { agent } : {}),
        ...(sidechain && agentId ? { agent_id: agentId } : {}),
        ...(parent && parent !== sessionId ? { parent_session_id: parent } : {}),
      });
    }
  }
  return rows.sort((a, b) => a.ts.localeCompare(b.ts) || a.session_id.localeCompare(b.session_id));
}

/**
 * summarizeClaudeSessions(rows) -> one entry per Claude Code session, sub-agent replies counted
 * under the session that started them (`parent_session_id`, else `session_id`):
 * { tool, session_id, first_ts, last_ts, replies, models, tokens: { input, output, cache_write,
 *   cache_read, total }, subagents, subagents_unattributed, agents, cairn_agents, cairn }
 * `total` is the ledger's cost (input + cache writes + output). `subagents` counts distinct sub-agent
 * ids; `subagents_unattributed` counts sub-agent replies without an id (rows collected before ids
 * were recorded), so they are reported, never guessed into a count.
 */
export function summarizeClaudeSessions(rows) {
  const sessions = new Map();
  for (const row of rows) {
    if (row?.tool !== 'claude-code') continue;
    const id = row.parent_session_id ?? row.session_id;
    if (!sessions.has(id)) {
      sessions.set(id, {
        tool: 'claude-code', session_id: id, first_ts: row.ts, last_ts: row.ts, replies: 0, models: new Set(),
        tokens: { input: 0, output: 0, cache_write: 0, cache_read: 0, total: 0 },
        subagentIds: new Set(), subagents_unattributed: 0, agents: new Set(),
      });
    }
    const session = sessions.get(id);
    session.replies += 1;
    if (row.ts < session.first_ts) session.first_ts = row.ts;
    if (row.ts > session.last_ts) session.last_ts = row.ts;
    session.models.add(row.model);
    session.tokens.input += number(row.input_tokens);
    session.tokens.output += number(row.output_tokens);
    session.tokens.cache_write += number(row.cache_write_tokens);
    session.tokens.cache_read += number(row.cached);
    session.tokens.total += number(row.cost_native);
    if (row.sidechain) {
      if (row.agent_id) session.subagentIds.add(row.agent_id);
      else session.subagents_unattributed += 1;
    }
    if (typeof row.agent === 'string' && row.agent) session.agents.add(row.agent);
  }
  return [...sessions.values()]
    .map(({ subagentIds, models, agents, ...session }) => {
      const names = [...agents].sort();
      const cairn = names.filter(isCairnAgent);
      return { ...session, models: [...models].sort(), subagents: subagentIds.size, agents: names, cairn_agents: cairn, cairn: cairn.length > 0 };
    })
    .sort((a, b) => a.first_ts.localeCompare(b.first_ts) || a.session_id.localeCompare(b.session_id));
}

/** Totals over summarized sessions, in tokens only (never added to another tool's unit). */
export function claudeTotals(sessions) {
  const tokens = { input: 0, output: 0, cache_write: 0, cache_read: 0, total: 0 };
  for (const session of sessions) for (const key of Object.keys(tokens)) tokens[key] += session.tokens[key];
  return {
    sessions: sessions.length,
    replies: sessions.reduce((sum, s) => sum + s.replies, 0),
    subagents: sessions.reduce((sum, s) => sum + s.subagents, 0),
    subagents_unattributed: sessions.reduce((sum, s) => sum + s.subagents_unattributed, 0),
    cairn_sessions: sessions.filter((s) => s.cairn).length,
    tokens,
  };
}

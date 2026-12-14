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
import { basename, join } from 'node:path';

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

/**
 * collectClaudeCode({ root, since }) -> ledger rows, one per assistant reply:
 * { tool: 'claude-code', session_id, ts, model, call_id, input_tokens, output_tokens, cached,
 *   cache_write_tokens, cost_native, unit: 'token', agent? }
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
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('"usage"')) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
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
      rows.push({
        tool: 'claude-code',
        session_id: typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : fallbackSession,
        ts,
        model,
        ...(message.id ? { call_id: message.id } : {}),
        input_tokens: input,
        output_tokens: output,
        cached: read,
        cache_write_tokens: write,
        cost_native: input + write + output,
        unit: CLAUDE_UNIT,
        ...(event.isSidechain ? { sidechain: true } : {}),
      });
    }
  }
  return rows.sort((a, b) => a.ts.localeCompare(b.ts) || a.session_id.localeCompare(b.session_id));
}

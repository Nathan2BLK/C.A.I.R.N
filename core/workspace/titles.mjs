// The name each tool gives a session, read from the tool's own files (ACP agents also send it live with
// session_info_update). Read-only, small reads, never throws: no name means Cairn keeps its own title.
//   Claude Code: ~/.claude/projects/<project>/<session id>.jsonl, lines {"type":"custom-title","customTitle"}
//                (a /rename, wins) and {"type":"ai-title","aiTitle"} (generated); older files {"type":"summary"}.
//   Copilot CLI: ~/.copilot/session-state/<session id>/workspace.yaml, `summary:` (its session name).
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';

const TAIL_BYTES = 256 * 1024;
const SAFE_ID = /^[A-Za-z0-9_-]{6,80}$/;

function readTail(path, bytes = TAIL_BYTES) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* closed */ } }
}

const clean = (value) => (typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim().slice(0, 200) : null);

/** The title in Claude Code transcript text: the last /rename wins over the last generated title. */
export function claudeTitleFromText(text) {
  if (!text) return null;
  let custom = null;
  let generated = null;
  let summary = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"type":"custom-title"') && !line.includes('"type":"ai-title"') && !line.includes('"type":"summary"')) continue;
    let entry;
    try { entry = parseJson(line); } catch { continue; }
    if (entry.type === 'custom-title') custom = clean(entry.customTitle ?? entry.title) ?? custom;
    else if (entry.type === 'ai-title') generated = clean(entry.aiTitle ?? entry.title) ?? generated;
    else if (entry.type === 'summary') summary = clean(entry.summary) ?? summary;
  }
  return custom ?? generated ?? summary;
}

export function claudeTitle(sessionId, { home = homedir() } = {}) {
  if (!SAFE_ID.test(String(sessionId))) return null;
  const root = join(home, '.claude', 'projects');
  let dirs;
  try { dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return null; }
  for (const dir of dirs) {
    const path = join(root, dir, `${sessionId}.jsonl`);
    if (existsSync(path)) return claudeTitleFromText(readTail(path));
  }
  return null;
}

/** Copilot CLI's session name: the `summary:` line of the session's workspace.yaml. */
export function copilotTitleFromYaml(text) {
  const match = /^summary:\s*(.+)$/m.exec(String(text ?? ''));
  if (!match) return null;
  return clean(match[1].replace(/^(['"])(.*)\1$/, '$2'));
}

export function copilotTitle(sessionId, { home = homedir() } = {}) {
  if (!SAFE_ID.test(String(sessionId))) return null;
  try { return copilotTitleFromYaml(readFileSync(join(home, '.copilot', 'session-state', sessionId, 'workspace.yaml'), 'utf8')); } catch { return null; }
}

/** The tool's own name for a session, or null. */
export function toolTitle(tool, sessionId, options = {}) {
  if (!sessionId) return null;
  if (tool === 'claude-code') return claudeTitle(sessionId, options);
  if (tool === 'copilot') return copilotTitle(sessionId, options);
  return null;
}

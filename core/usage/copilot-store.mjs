// Copilot usage from ~/.copilot/session-store.db, table assistant_usage_events: one row per model
// call, written live by every Copilot surface on this machine (Copilot app, VS Code Chat panel and
// Agent view, Copilot CLI). Confirmed exact against each tool's UI by test (docs/usage/SOURCES.md).
// Only numeric, date and id columns are selected; no message content is read.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readSqlite, tableColumns } from './sqlite.mjs';

export const SESSION_STORE_SOURCE = 'session-store';

// workspace.yaml client_name -> the surface shown to the user.
export const SURFACE_BY_CLIENT = {
  'github/autopilot': 'copilot-app',
  'vscode-agent-host': 'vscode',
  'github/cli': 'copilot-cli',
};

const COLUMNS = ['id', 'event_id', 'session_id', 'model', 'initiator', 'total_nano_aiu', 'input_tokens', 'output_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'created_at'];
const REQUIRED = ['session_id', 'total_nano_aiu', 'created_at'];

/** session-store.db sits next to the session-state folder (both under ~/.copilot). */
export function sessionStorePathFor(sessionStateRoot) {
  return join(dirname(resolve(sessionStateRoot)), 'session-store.db');
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

// workspace.yaml fields of a session folder: client (client_name, else last_client_name) and created_at.
export function sessionInfo(sessionStateRoot, sessionId) {
  if (!sessionStateRoot || !/^[\w-]+$/.test(sessionId)) return { client: null, created: null };
  const path = join(sessionStateRoot, sessionId, 'workspace.yaml');
  if (!existsSync(path)) return { client: null, created: null };
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return { client: null, created: null };
  }
  const field = (name) => new RegExp(`^${name}:\\s*['"]?([^'"\\r\\n]+?)['"]?\\s*$`, 'm').exec(text)?.[1] ?? null;
  const created = field('created_at');
  return {
    client: field('client_name') ?? field('last_client_name'),
    created: created && Number.isFinite(new Date(created).getTime()) ? new Date(created).toISOString() : null,
  };
}

export const sessionClient = (sessionStateRoot, sessionId) => sessionInfo(sessionStateRoot, sessionId).client;

export const surfaceOf = (client) => (client ? SURFACE_BY_CLIENT[client] ?? client : 'unknown');

/**
 * Every model call in session-store.db as ledger rows (unit nano_aiu, source session-store), plus
 * the set of sessions the store covers and the first call time of each. `since` filters rows only.
 */
export function readSessionStore({ path, sessionStateRoot, since = new Date(0) }) {
  if (!path || !existsSync(path)) return { exists: false, path, rows: [], sessions: new Map(), skipped: 0 };
  const { mode, result } = readSqlite(path, (database) => {
    const have = tableColumns(database, 'assistant_usage_events');
    const missing = REQUIRED.filter((column) => !have.has(column));
    if (missing.length > 0) return { error: `assistant_usage_events lacks ${missing.join(', ')}` };
    const columns = COLUMNS.filter((column) => have.has(column));
    return { calls: database.prepare(`SELECT ${columns.map((column) => `"${column}"`).join(', ')} FROM assistant_usage_events ORDER BY created_at, rowid`).all() };
  });
  if (result.error) return { exists: true, path, mode, rows: [], sessions: new Map(), skipped: 0, error: result.error };
  const clients = new Map();
  const sessions = new Map();
  const rows = [];
  let skipped = 0;
  for (const call of result.calls) {
    const ts = typeof call.created_at === 'string' ? call.created_at : null;
    if (!call.session_id || !ts || !Number.isFinite(new Date(ts).getTime())) {
      skipped += 1;
      continue;
    }
    const session = sessions.get(call.session_id) ?? { first: ts, calls: 0, nano: 0 };
    if (ts < session.first) session.first = ts;
    session.calls += 1;
    session.nano += number(call.total_nano_aiu);
    sessions.set(call.session_id, session);
    if (new Date(ts) < since) continue;
    if (!clients.has(call.session_id)) clients.set(call.session_id, sessionClient(sessionStateRoot, call.session_id));
    rows.push({
      tool: 'copilot',
      session_id: call.session_id,
      ts,
      model: call.model ?? 'unknown',
      input_tokens: number(call.input_tokens),
      output_tokens: number(call.output_tokens),
      cached: number(call.cache_read_tokens) + number(call.cache_write_tokens),
      cost_native: number(call.total_nano_aiu),
      unit: 'nano_aiu',
      source: SESSION_STORE_SOURCE,
      call_id: String(call.event_id ?? call.id ?? `${call.session_id}:${ts}`),
      initiator: call.initiator ?? 'unknown',
      surface: surfaceOf(clients.get(call.session_id)),
    });
  }
  return { exists: true, path, mode, rows, sessions, skipped };
}

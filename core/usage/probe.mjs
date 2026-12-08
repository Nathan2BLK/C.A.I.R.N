// Usage source probe: records where each surface that uses the Copilot and Kiro licences
// writes consumption and quota, so a snapshot -> one message -> diff test shows it exactly.
// Read-only. Records paths, mtimes, sizes, key and field names, numbers, booleans, dates and
// a short allow-list of enum strings; never message content, prompts, answers or credentials.
import { createRequire } from 'node:module';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';

const require = createRequire(import.meta.url);

export const PROBE_SCHEMA = 'cairn.usage-probe/1';
export const PROBE_DIFF_SCHEMA = 'cairn.usage-probe-diff/1';
export const SURFACES = ['copilot-app', 'vscode-chat', 'vscode-agent', 'copilot-cli', 'kiro'];
const COPILOT_SHARED = ['copilot-app', 'vscode-agent', 'copilot-cli'];

// Microsoft Copilot (the Windows and Microsoft 365 apps) is a different product from the GitHub
// Copilot app (com.github.githubapp, ~/.copilot). Its paths are never opened, listed or followed.
export const DENY_PATTERNS = [
  /[\\/]Microsoft\.Copilot_[^\\/]*/i,
  /[\\/]Microsoft\.MicrosoftOfficeHub_[^\\/]*/i,
  /[\\/]Microsoft\.M365Copilot[^\\/]*/i,
  /[\\/]M365Copilot([\\/]|$)/i,
  /[\\/]Microsoft[\\/]Copilot([\\/]|$)/i,
  /[\\/]Microsoft 365 Copilot([\\/]|$)/i,
];

export function isDeniedPath(path) {
  return typeof path === 'string' && DENY_PATTERNS.some((pattern) => pattern.test(path));
}

// Keys whose names suggest a credential. Their values are never recorded; only the key path is
// listed so the user can see what was skipped. Plural "tokens" (token counts) is not matched.
const SECRET_KEY = /(token|secret|password|passwd|cookie|credentials?|auth|authorization|bearer|api[_-]?key|private[_-]?key|session[_-]?key|signature|jwt)$|^(auth|cookie|secret|password|credential|bearer)/i;
const SECRET_VALUE = /^(gh[pousr]_|github_pat_|eyJ|sk-|xox[abpr]-|bearer\s)/i;
const LONG_OPAQUE = /^[A-Za-z0-9+/=_-]{40,}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const ENUM_VALUE = /^[A-Za-z0-9][\w.:/@+ -]{0,63}$/;
const ENUM_KEYS = new Set([
  'type', 'status', 'source', 'unit', 'unitPlural', 'displayName', 'displayNamePlural', 'code', 'model', 'modelId',
  'selectedModel', 'currentModel', 'session_type', 'mode', 'agent', 'host_type', 'initiator', 'api_endpoint',
  'apiEndpoint', 'client_name', 'last_client_name', 'producer', 'copilotVersion', 'sku', 'access_type_sku',
  'copilot_plan', 'aiCreditsStatus', 'sessionAiCreditsStatus', 'quota_id', 'execution_location', 'provider_id',
  'chosenModel', 'end_reason', 'shutdownType', 'sdk_session_id', 'sdkSessionId', 'finishReason', 'reasoningEffort',
  'interactionType', 'last_model', 'last_status', 'last_unit',
]);
const SKIPPED = Symbol('skipped');

export function isSecretKey(key) {
  return SECRET_KEY.test(String(key));
}

function leafKey(path) {
  const match = /([^.[\]]+)\]?$/.exec(path);
  return match ? match[1] : path;
}

export function safeValue(key, value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return Number(value);
  if (typeof value !== 'string') return `<${typeof value}>`;
  if (SECRET_VALUE.test(value)) return SKIPPED;
  if (ISO_DATE.test(value)) return value;
  if (ENUM_KEYS.has(key) && ENUM_VALUE.test(value) && !LONG_OPAQUE.test(value)) return value;
  return '<string>';
}

function put(ctx, values, path, value) {
  const safe = safeValue(leafKey(path), value);
  if (safe === SKIPPED) ctx.secretKeys.add(path);
  else if (safe !== undefined) values[path] = safe;
}

// Flattens numbers, booleans, dates and enum strings of a JSON value into `values`.
export function safeLeaves(ctx, value, prefix, values, { filter, depth = 0 } = {}) {
  if (depth > 10) return;
  if (Array.isArray(value)) {
    values[`${prefix}.length`] = value.length;
    value.slice(0, 20).forEach((item, index) => safeLeaves(ctx, item, `${prefix}[${index}]`, values, { filter, depth: depth + 1 }));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (isSecretKey(key)) {
        ctx.secretKeys.add(path);
        continue;
      }
      safeLeaves(ctx, item, path, values, { filter, depth: depth + 1 });
    }
    return;
  }
  if (filter && !filter.test(prefix)) return;
  put(ctx, values, prefix, value);
}

// JSON with // and /* */ comments (copilot-user-cache.json starts with // lines).
export function parseJsonc(text) {
  let out = '';
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      out += char;
      if (char === '\\') {
        out += next ?? '';
        index += 1;
      } else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      out += '\n';
    } else if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 1;
    } else out += char;
  }
  return JSON.parse(out.replace(/^\uFEFF/, ''));
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function aiu(nano) {
  return Math.round((number(nano) / 1e9) * 1e6) / 1e6;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

// ---------- guarded file system ----------

function makeContext({ home, appData, localAppData, now, recentDays }) {
  return {
    home, appData, localAppData, now, recentDays, recentMs: recentDays * 86400000,
    skipped: [], secretKeys: new Set(),
  };
}

export function displayPath(ctx, path) {
  let shown = String(path);
  for (const [root, label] of [[ctx.localAppData, '%LOCALAPPDATA%'], [ctx.appData, '%APPDATA%'], [ctx.home, '~']]) {
    if (root && shown.toLowerCase().startsWith(root.toLowerCase())) {
      shown = label + shown.slice(root.length);
      break;
    }
  }
  return shown;
}

function skip(ctx, path, reason) {
  ctx.skipped.push({ path: displayPath(ctx, path), reason });
}

function guardedStat(ctx, path) {
  if (isDeniedPath(path)) {
    skip(ctx, path, 'denied: Microsoft Copilot path, never read');
    return null;
  }
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink()) {
    skip(ctx, path, 'link or junction not followed');
    return null;
  }
  return stat;
}

function children(ctx, dir) {
  const stat = guardedStat(ctx, dir);
  if (!stat?.isDirectory()) return [];
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    skip(ctx, dir, `not listable: ${error.code ?? error.message}`);
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    const path = join(dir, name);
    const child = guardedStat(ctx, path);
    if (child) out.push({ name, path, stat: child, isDir: child.isDirectory() });
  }
  return out;
}

function readText(ctx, path) {
  const stat = guardedStat(ctx, path);
  if (!stat?.isFile()) return null;
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    skip(ctx, path, `not readable: ${error.code ?? error.message}`);
    return null;
  }
}

function isRecent(ctx, stat) {
  return ctx.now.getTime() - stat.mtimeMs <= ctx.recentMs;
}

// Opens SQLite read-only; if the file is locked, reads a temporary copy (with -wal and -shm).
function withDatabase(ctx, path, read) {
  const { DatabaseSync } = require('node:sqlite');
  let database;
  let temp;
  let mode = 'read-only';
  try {
    database = new DatabaseSync(path, { readOnly: true });
    database.prepare('SELECT count(*) AS n FROM sqlite_master').get();
  } catch {
    try {
      database?.close();
    } catch {
      // already closed
    }
    temp = mkdtempSync(join(tmpdir(), 'cairn-probe-'));
    const copy = join(temp, basename(path));
    copyFileSync(path, copy);
    for (const suffix of ['-wal', '-shm']) if (existsSync(path + suffix)) copyFileSync(path + suffix, copy + suffix);
    database = new DatabaseSync(copy);
    mode = 'temp-copy';
  }
  try {
    return { mode, result: read(database) };
  } finally {
    database.close();
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}

function tableColumns(database, table) {
  return new Set(database.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name));
}

// Only allow-listed columns that exist are selected; content columns are never named.
function selectColumns(database, table, wanted) {
  const have = tableColumns(database, table);
  return wanted.filter((column) => have.has(column));
}

function quoted(columns) {
  return columns.map((column) => `"${column}"`).join(', ');
}

// ---------- targets ----------

function fileTarget(ctx, id, surfaces, path, extra = {}) {
  const stat = guardedStat(ctx, path);
  return {
    id, surfaces, path: displayPath(ctx, path), exists: Boolean(stat),
    mtime: stat ? iso(stat.mtimeMs) : null, size: stat?.isFile() ? stat.size : null,
    values: {}, summary: [], ...extra,
  };
}

function sqliteTarget(ctx, id, surfaces, path, notRead, read) {
  const target = fileTarget(ctx, id, surfaces, path, { kind: 'sqlite', notRead });
  if (!target.exists) return target;
  try {
    const { mode } = withDatabase(ctx, path, (database) => read(database, target));
    target.openMode = mode;
  } catch (error) {
    target.error = `sqlite: ${error.message}`;
  }
  return target;
}

function copilotAppDb(ctx) {
  const path = join(ctx.home, '.copilot', 'data.db');
  return sqliteTarget(ctx, 'copilot-app.data-db', ['copilot-app'], path,
    ['settings and accounts tables (credentials)', 'all text columns (titles, prompts, previews)'],
    (database, target) => {
      const columns = selectColumns(database, 'sessions', [
        'id', 'session_type', 'mode', 'agent', 'model', 'execution_location', 'total_nano_aiu', 'total_agent_merge_nano_aiu',
        'total_input_tokens', 'total_output_tokens', 'total_cached_tokens', 'total_reasoning_tokens', 'created_at', 'updated_at',
      ]);
      let total = 0;
      let sessions = 0;
      if (columns.includes('id')) {
        for (const row of database.prepare(`SELECT ${quoted(columns)} FROM sessions`).all()) {
          sessions += 1;
          total += number(row.total_nano_aiu);
          for (const column of columns) if (column !== 'id') put(ctx, target.values, `sessions[${row.id}].${column}`, row[column]);
        }
      }
      let usageKeys = 0;
      if (selectColumns(database, 'app_state', ['key', 'value', 'updated_at']).length === 3) {
        for (const row of database.prepare('SELECT key, updated_at, length(value) AS len FROM app_state').all()) {
          if (isSecretKey(row.key)) {
            ctx.secretKeys.add(`app_state[${row.key}]`);
            continue;
          }
          target.values[`app_state[${row.key}].length`] = row.len;
          put(ctx, target.values, `app_state[${row.key}].updated_at`, row.updated_at);
          if (row.key.startsWith('session-usage-v1:')) {
            usageKeys += 1;
            const value = database.prepare('SELECT value FROM app_state WHERE key = ?').get(row.key)?.value;
            try {
              safeLeaves(ctx, JSON.parse(value), `app_state[${row.key}].value`, target.values);
            } catch {
              // not JSON: length and date only
            }
          }
        }
      }
      target.summary.push(`${sessions} app sessions, ${aiu(total)} AIU in sessions.total_nano_aiu; ${usageKeys} session-usage-v1 keys`);
    });
}

function copilotSessionStore(ctx) {
  const path = join(ctx.home, '.copilot', 'session-store.db');
  return sqliteTarget(ctx, 'copilot.session-store-db', COPILOT_SHARED, path,
    ['turns.user_message, turns.assistant_response, sessions.summary, checkpoints, search_index (content)'],
    (database, target) => {
      const sessionColumns = selectColumns(database, 'sessions', ['id', 'host_type', 'created_at', 'updated_at']);
      if (sessionColumns.includes('id')) {
        for (const row of database.prepare(`SELECT ${quoted(sessionColumns)} FROM sessions`).all()) {
          for (const column of sessionColumns) if (column !== 'id') put(ctx, target.values, `sessions[${row.id}].${column}`, row[column]);
        }
      }
      const usage = selectColumns(database, 'assistant_usage_events', ['session_id', 'model', 'total_nano_aiu', 'created_at', 'initiator']);
      let total = 0;
      let events = 0;
      let last = null;
      if (usage.length === 5) {
        const rows = database.prepare(`SELECT session_id, model, initiator, count(*) AS events, sum(total_nano_aiu) AS nano,
          max(created_at) AS last FROM assistant_usage_events GROUP BY session_id, model, initiator`).all();
        const bySession = new Map();
        for (const row of rows) {
          const entry = bySession.get(row.session_id) ?? { events: 0, nano: 0, last: null };
          entry.events += row.events;
          entry.nano += number(row.nano);
          if (!entry.last || row.last > entry.last) entry.last = row.last;
          bySession.set(row.session_id, entry);
          const key = `usage[${row.session_id}].by[${row.model ?? 'unknown'}|${row.initiator ?? 'unknown'}]`;
          target.values[`${key}.events`] = row.events;
          target.values[`${key}.total_nano_aiu`] = number(row.nano);
        }
        for (const [id, entry] of bySession) {
          target.values[`usage[${id}].events`] = entry.events;
          target.values[`usage[${id}].total_nano_aiu`] = entry.nano;
          put(ctx, target.values, `usage[${id}].last_event_at`, entry.last);
          total += entry.nano;
          events += entry.events;
          if (entry.last && (!last || entry.last > last)) last = entry.last;
        }
      }
      if (tableColumns(database, 'turns').size > 0) {
        const turns = database.prepare('SELECT count(*) AS n FROM turns').get();
        target.values['turns.count'] = turns.n;
      }
      target.summary.push(`${events} model calls, ${aiu(total)} AIU in assistant_usage_events; last ${last ?? 'none'}`);
    });
}

const EVENT_TYPE = /^[\w.-]{1,64}$/;

function summarizeEvents(ctx, text, prefix, values) {
  const types = {};
  const fields = {};
  let records = 0;
  let recordNano = 0;
  let recordCost = 0;
  let lastTs = null;
  let lastModel = null;
  let lastStatus = null;
  let checkpoint = null;
  let shutdown = null;
  let quota = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const type = event?.type;
    if (typeof type !== 'string' || !EVENT_TYPE.test(type)) continue;
    types[type] = (types[type] ?? 0) + 1;
    if (typeof event.timestamp === 'string') lastTs = event.timestamp;
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    if (/usage|shutdown|quota|model_call_success/.test(type)) {
      const set = fields[type] ?? new Set();
      for (const key of Object.keys(data)) if (EVENT_TYPE.test(key)) set.add(key);
      fields[type] = set;
    }
    if (type === 'session.usage_record') {
      const usage = data.usage ?? {};
      records += 1;
      recordNano += number(usage.copilotUsage?.totalNanoAiu ?? usage.totalNanoAiu);
      recordCost += number(usage.cost);
      lastModel = usage.model ?? lastModel;
      lastStatus = usage.aiCreditsStatus ?? lastStatus;
    } else if (type === 'session.usage_checkpoint') checkpoint = data;
    else if (type === 'session.shutdown') shutdown = data;
    if (data.quotaSnapshots && typeof data.quotaSnapshots === 'object') quota = { ts: event.timestamp, snapshots: data.quotaSnapshots };
  }
  for (const [type, count] of Object.entries(types)) values[`${prefix}.types[${type}]`] = count;
  for (const [type, set] of Object.entries(fields)) values[`${prefix}.fields[${type}]`] = [...set].sort().join(',');
  put(ctx, values, `${prefix}.last_event_at`, lastTs);
  if (records > 0) {
    values[`${prefix}.usage_record.count`] = records;
    values[`${prefix}.usage_record.total_nano_aiu`] = recordNano;
    values[`${prefix}.usage_record.cost`] = recordCost;
    put(ctx, values, `${prefix}.usage_record.last_model`, lastModel);
    put(ctx, values, `${prefix}.usage_record.last_status`, lastStatus);
  }
  if (checkpoint) {
    put(ctx, values, `${prefix}.usage_checkpoint.totalNanoAiu`, checkpoint.totalNanoAiu);
    put(ctx, values, `${prefix}.usage_checkpoint.totalPremiumRequests`, checkpoint.totalPremiumRequests);
  }
  if (shutdown) {
    for (const key of ['totalNanoAiu', 'totalPremiumRequests', 'shutdownType']) put(ctx, values, `${prefix}.shutdown.${key}`, shutdown[key]);
    const snapshot = shutdown.accountingSnapshot ?? {};
    for (const key of ['totalNanoAiu', 'totalPremiumRequestCost', 'totalUserRequests', 'aiCreditsStatus', 'currentModel']) {
      put(ctx, values, `${prefix}.shutdown.accountingSnapshot.${key}`, snapshot[key]);
    }
    for (const [model, metrics] of Object.entries(snapshot.modelMetrics ?? {})) {
      put(ctx, values, `${prefix}.shutdown.modelMetrics[${model}].totalNanoAiu`, metrics?.totalNanoAiu);
    }
  }
  if (quota) {
    put(ctx, values, `${prefix}.quota.at`, quota.ts);
    safeLeaves(ctx, quota.snapshots, `${prefix}.quota`, values);
  }
  return { records, recordNano, quota: Boolean(quota), lastTs };
}

const YAML_FIELDS = ['client_name', 'last_client_name', 'host_type', 'created_at', 'updated_at'];

function copilotSessionState(ctx) {
  const root = join(ctx.home, '.copilot', 'session-state');
  const target = fileTarget(ctx, 'copilot.session-state', COPILOT_SHARED, root, { kind: 'directory', notRead: ['message events content (only type names, counts and usage numbers are kept)'] });
  if (!target.exists) return target;
  const clients = {};
  let parsed = 0;
  let quotaSessions = 0;
  for (const entry of children(ctx, root)) {
    if (!entry.isDir) continue;
    const prefix = `sessions[${entry.name}]`;
    const yaml = readText(ctx, join(entry.path, 'workspace.yaml'));
    let client = '(no workspace.yaml)';
    if (yaml !== null) {
      client = '(none)';
      for (const field of YAML_FIELDS) {
        const match = new RegExp(`^${field}:\\s*(.+?)\\s*$`, 'm').exec(yaml);
        if (match) put(ctx, target.values, `${prefix}.${field}`, match[1].replace(/^['"]|['"]$/g, ''));
        if (match && field === 'client_name') client = target.values[`${prefix}.client_name`];
      }
    }
    clients[client] = (clients[client] ?? 0) + 1;
    const eventsPath = join(entry.path, 'events.jsonl');
    const stat = guardedStat(ctx, eventsPath);
    if (!stat?.isFile()) continue;
    target.values[`${prefix}.events.size`] = stat.size;
    target.values[`${prefix}.events.mtime`] = iso(stat.mtimeMs);
    const recent = isRecent(ctx, stat);
    target.values[`${prefix}.parsed`] = recent;
    if (!recent) continue;
    const text = readText(ctx, eventsPath);
    if (text === null) continue;
    parsed += 1;
    if (summarizeEvents(ctx, text, prefix, target.values).quota) quotaSessions += 1;
  }
  const clientList = Object.entries(clients).map(([name, count]) => `${name} ${count}`).join(', ');
  target.summary.push(`sessions by client_name: ${clientList}`);
  target.summary.push(`${parsed} events.jsonl parsed (modified in the last ${ctx.recentDays} day(s)); ${quotaSessions} with quotaSnapshots`);
  return target;
}

function copilotUserCache(ctx) {
  const base = join(ctx.home, '.copilot', 'app-extension-control');
  const target = fileTarget(ctx, 'copilot-app.user-cache', ['copilot-app'], base, { kind: 'jsonc', notRead: ['login, endpoints, tracking ids (kept as <string>)'] });
  let files = 0;
  for (const policy of children(ctx, base)) {
    if (!policy.isDir) continue;
    const path = join(policy.path, '.cache', 'copilot', 'copilot-user-cache.json');
    const stat = guardedStat(ctx, path);
    if (!stat?.isFile()) continue;
    files += 1;
    const prefix = `cache[${policy.name}]`;
    target.values[`${prefix}.mtime`] = iso(stat.mtimeMs);
    try {
      safeLeaves(ctx, parseJsonc(readText(ctx, path) ?? ''), prefix, target.values);
    } catch (error) {
      target.values[`${prefix}.parse_error`] = '<string>';
      skip(ctx, path, `not parsed: ${error.message.slice(0, 80)}`);
    }
    const reset = Object.entries(target.values).find(([key]) => key.startsWith(prefix) && key.endsWith('.quota_reset_date_utc'));
    const retrieved = Object.entries(target.values).find(([key]) => key.startsWith(prefix) && key.endsWith('.retrievedAt'));
    target.summary.push(`${policy.name}: retrievedAt ${retrieved?.[1] ?? '?'}, quota_reset_date_utc ${reset?.[1] ?? '?'}`);
  }
  if (files === 0) target.summary.push('no copilot-user-cache.json found');
  return target;
}

const QUOTA_WORDS = /quota_snapshots|quotaSnapshots|premium_interactions|quota_reset_date|entitlementRequests|remainingPercentage|totalNanoAiu|copilotCredits|GetUsageLimits|usageLimit/g;

function countWords(text, prefix, values) {
  for (const match of text.matchAll(QUOTA_WORDS)) values[`${prefix}.mentions[${match[0]}]`] = (values[`${prefix}.mentions[${match[0]}]`] ?? 0) + 1;
}

function copilotLogs(ctx) {
  const root = join(ctx.home, '.copilot', 'logs');
  const target = fileTarget(ctx, 'copilot.logs', ['copilot-cli', 'copilot-app'], root, { kind: 'logs', notRead: ['log lines (only counts of quota key names)'] });
  const files = children(ctx, root).filter((entry) => !entry.isDir).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  target.values['files.count'] = files.length;
  if (files[0]) target.values['files.newest'] = iso(files[0].stat.mtimeMs);
  for (const file of files.slice(0, 5)) {
    const prefix = `logs[${file.name}]`;
    target.values[`${prefix}.size`] = file.stat.size;
    target.values[`${prefix}.mtime`] = iso(file.stat.mtimeMs);
    if (isRecent(ctx, file.stat) && file.stat.size < 64 * 1024 * 1024) countWords(readText(ctx, file.path) ?? '', prefix, target.values);
  }
  target.summary.push(`${files.length} log files; newest ${target.values['files.newest'] ?? 'none'}`);
  return target;
}

function treeStats(ctx, root, limit = 20000) {
  const stats = { files: 0, bytes: 0, newest: 0, truncated: false };
  const stack = [root];
  while (stack.length > 0) {
    for (const entry of children(ctx, stack.pop())) {
      if (stats.files >= limit) {
        stats.truncated = true;
        return stats;
      }
      if (entry.isDir) stack.push(entry.path);
      else {
        stats.files += 1;
        stats.bytes += entry.stat.size;
        stats.newest = Math.max(stats.newest, entry.stat.mtimeMs);
      }
    }
  }
  return stats;
}

function githubAppDirs(ctx) {
  const target = fileTarget(ctx, 'copilot-app.app-dirs', ['copilot-app'], join(ctx.appData, 'com.github.githubapp'), { kind: 'directory', notRead: ['file contents (counts, sizes and dates only)'] });
  for (const [label, root] of [['roaming', join(ctx.appData, 'com.github.githubapp')], ['local', join(ctx.localAppData, 'com.github.githubapp')]]) {
    const stat = guardedStat(ctx, root);
    target.values[`${label}.exists`] = Boolean(stat);
    if (!stat) continue;
    const stats = treeStats(ctx, root);
    target.values[`${label}.files`] = stats.files;
    target.values[`${label}.bytes`] = stats.bytes;
    if (stats.newest) target.values[`${label}.newest`] = iso(stats.newest);
    if (stats.truncated) target.values[`${label}.truncated`] = true;
    target.summary.push(`${label}: ${stats.files} files, newest ${stats.newest ? iso(stats.newest) : 'none'}`);
  }
  target.exists = Boolean(target.values['roaming.exists'] || target.values['local.exists']);
  return target;
}

function vscodeAgentSessions(ctx) {
  const root = join(ctx.appData, 'Code', 'agentSessionData');
  const target = fileTarget(ctx, 'vscode-agent.agent-session-data', ['vscode-agent'], root, { kind: 'sqlite-set', notRead: ['local_turns, assistant_response_parts, file_edits, terminal_outputs, tool results, chat_drafts (content)'] });
  if (!target.exists) return target;
  let dbs = 0;
  let withUsage = 0;
  let latest = null;
  for (const entry of children(ctx, root)) {
    if (!entry.isDir) continue;
    const path = join(entry.path, 'session.db');
    const stat = guardedStat(ctx, path);
    if (!stat?.isFile()) continue;
    dbs += 1;
    const prefix = `sessions[${entry.name}]`;
    try {
      withDatabase(ctx, path, (database) => {
        if (!selectColumns(database, 'turn_usage', ['turn_id', 'usage']).includes('usage')) return;
        const rows = database.prepare('SELECT usage FROM turn_usage ORDER BY rowid').all();
        if (rows.length === 0) return;
        withUsage += 1;
        let nano = 0;
        let last = {};
        const metaKeys = new Set();
        for (const row of rows) {
          try {
            last = JSON.parse(row.usage);
          } catch {
            continue;
          }
          nano += number(last._meta?.copilotUsage?.totalNanoAiu);
          for (const key of Object.keys(last._meta ?? {})) metaKeys.add(key);
        }
        const meta = last._meta ?? {};
        const call = meta['vscode.modelCall'] ?? meta.vscode?.modelCall ?? {};
        target.values[`${prefix}.mtime`] = iso(stat.mtimeMs);
        target.values[`${prefix}.turns`] = rows.length;
        target.values[`${prefix}.total_nano_aiu`] = nano;
        put(ctx, target.values, `${prefix}.session_total_nano_aiu`, meta.copilotUsage?.sessionTotalNanoAiu);
        put(ctx, target.values, `${prefix}.sessionAiCreditsStatus`, meta.copilotUsage?.sessionAiCreditsStatus);
        put(ctx, target.values, `${prefix}.sdk_session_id`, call.sdkSessionId);
        put(ctx, target.values, `${prefix}.last_model`, call.model ?? last.model);
        put(ctx, target.values, `${prefix}.cost`, meta.cost);
        target.values[`${prefix}.fields`] = [...metaKeys].filter((key) => EVENT_TYPE.test(key)).sort().join(',');
        if (meta.quotaSnapshots) safeLeaves(ctx, meta.quotaSnapshots, `${prefix}.quota`, target.values);
        if (!latest || stat.mtimeMs > latest.mtime) latest = { mtime: stat.mtimeMs, quota: meta.quotaSnapshots?.premium_interactions };
      });
    } catch (error) {
      skip(ctx, path, `sqlite: ${error.message.slice(0, 80)}`);
    }
  }
  target.values['dbs.count'] = dbs;
  target.values['dbs.with_turn_usage'] = withUsage;
  const quota = latest?.quota;
  target.summary.push(`${dbs} session.db, ${withUsage} with turn_usage`);
  if (quota) target.summary.push(`premium_interactions in the session.db with the newest file mtime (turn_usage has no timestamp): used ${quota.usedRequests}/${quota.entitlementRequests}, remaining ${quota.remainingPercentage}%, reset ${quota.resetDate}`);
  return target;
}

function vscodeChatStore(ctx) {
  const path = join(ctx.appData, 'Code', 'User', 'globalStorage', 'github.copilot-chat', 'session-store.db');
  return sqliteTarget(ctx, 'vscode-chat.session-store-db', ['vscode-chat', 'vscode-agent'], path,
    ['turns.user_message, turns.assistant_response, sessions.summary (content)'],
    (database, target) => {
      if (tableColumns(database, 'sessions').size > 0) target.values['sessions.count'] = database.prepare('SELECT count(*) AS n FROM sessions').get().n;
      if (selectColumns(database, 'turns', ['timestamp']).length === 1) {
        const row = database.prepare('SELECT count(*) AS n, max(timestamp) AS last FROM turns').get();
        target.values['turns.count'] = row.n;
        put(ctx, target.values, 'turns.last', row.last);
      }
      target.summary.push(`${target.values['sessions.count'] ?? 0} sessions, ${target.values['turns.count'] ?? 0} turns, last ${target.values['turns.last'] ?? 'none'} (no usage columns)`);
    });
}

const CREDITS = /"copilotCredits"\s*:\s*(-?\d+(?:\.\d+)?)/g;

function vscodeChatSessions(ctx) {
  const root = join(ctx.appData, 'Code', 'User', 'workspaceStorage');
  const target = fileTarget(ctx, 'vscode-chat.chat-sessions', ['vscode-chat'], root, { kind: 'directory', notRead: ['chat requests and responses (only copilotCredits numbers are matched)'] });
  if (!target.exists) return target;
  let files = 0;
  let withCredits = 0;
  let newest = 0;
  let transcripts = 0;
  let transcriptsNewest = 0;
  for (const workspace of children(ctx, root)) {
    if (!workspace.isDir) continue;
    for (const file of children(ctx, join(workspace.path, 'chatSessions'))) {
      if (file.isDir) continue;
      files += 1;
      newest = Math.max(newest, file.stat.mtimeMs);
      const prefix = `files[${workspace.name}/${file.name}]`;
      target.values[`${prefix}.size`] = file.stat.size;
      target.values[`${prefix}.mtime`] = iso(file.stat.mtimeMs);
      if (!isRecent(ctx, file.stat)) continue;
      const credits = [...(readText(ctx, file.path) ?? '').matchAll(CREDITS)].map((match) => Number(match[1]));
      if (credits.length === 0) continue;
      withCredits += 1;
      target.values[`${prefix}.copilotCredits.count`] = credits.length;
      target.values[`${prefix}.copilotCredits.last`] = credits.at(-1);
      target.values[`${prefix}.copilotCredits.max`] = Math.max(...credits);
    }
    for (const folder of ['transcripts', 'debug-logs']) {
      const stats = treeStats(ctx, join(workspace.path, 'GitHub.copilot-chat', folder), 5000);
      transcripts += stats.files;
      transcriptsNewest = Math.max(transcriptsNewest, stats.newest);
    }
  }
  target.values['chatSessions.files'] = files;
  if (newest) target.values['chatSessions.newest'] = iso(newest);
  target.values['transcripts_and_debug_logs.files'] = transcripts;
  if (transcriptsNewest) target.values['transcripts_and_debug_logs.newest'] = iso(transcriptsNewest);
  target.summary.push(`${files} chatSessions files, newest ${newest ? iso(newest) : 'none'}; ${withCredits} recent with copilotCredits`);
  target.summary.push(`${transcripts} transcript/debug-log files, newest ${transcriptsNewest ? iso(transcriptsNewest) : 'none'}`);
  return target;
}

const VSCODE_KEYS = /copilot|chat|quota|usage|entitle/i;
const VSCODE_DETAIL = new Set(['chat.setupContext', 'chat.usageBasedBilling', 'chat.planAwareness.recentChatRequests', 'chat.editorUsage.agentHostSessions']);
const VSCODE_FILTER = /quota|entitle|usage|credit|reset|sku|plan|fetched/i;

function vscodeState(ctx) {
  const path = join(ctx.appData, 'Code', 'User', 'globalStorage', 'state.vscdb');
  return sqliteTarget(ctx, 'vscode.state-vscdb', ['vscode-chat', 'vscode-agent'], path,
    ['secret:// entries and keys that hold paths or URIs', 'values other than quota, plan and usage leaves'],
    (database, target) => {
      let pathLike = 0;
      for (const row of database.prepare('SELECT key, length(value) AS len FROM ItemTable').all()) {
        if (!VSCODE_KEYS.test(row.key)) continue;
        if (row.key.startsWith('secret://') || isSecretKey(row.key)) {
          ctx.secretKeys.add(`ItemTable[${row.key.startsWith('secret://') ? 'secret://…' : row.key}]`);
          continue;
        }
        if (/:\/\/|[\\/]/.test(row.key.replace(/^[\w.-]+\//, ''))) {
          pathLike += 1;
          continue;
        }
        target.values[`items[${row.key}].length`] = row.len;
        if (!VSCODE_DETAIL.has(row.key) && row.key !== 'GitHub.copilot-chat') continue;
        const value = database.prepare('SELECT value FROM ItemTable WHERE key = ?').get(row.key)?.value;
        let parsed;
        try {
          parsed = JSON.parse(typeof value === 'string' ? value : Buffer.from(value).toString('utf8'));
        } catch {
          continue;
        }
        safeLeaves(ctx, parsed, `items[${row.key}]`, target.values, row.key === 'GitHub.copilot-chat' ? { filter: VSCODE_FILTER } : {});
      }
      if (pathLike) target.values['items.path_like_keys_skipped'] = pathLike;
      const sku = target.values['items[chat.setupContext].sku'];
      target.summary.push(`sku ${sku ?? '?'}; usageBasedBilling ${target.values['items[chat.usageBasedBilling]'] ?? '?'}; no quota numbers expected here`);
    });
}

function kiroState(ctx) {
  const path = join(ctx.appData, 'Kiro', 'User', 'globalStorage', 'state.vscdb');
  return sqliteTarget(ctx, 'kiro.state-vscdb', ['kiro'], path,
    ['every key except kiro.kiroAgent usage leaves'],
    (database, target) => {
      const row = database.prepare("SELECT value FROM ItemTable WHERE key = 'kiro.kiroAgent'").get();
      if (!row) {
        target.summary.push('kiro.kiroAgent key not found');
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(typeof row.value === 'string' ? row.value : Buffer.from(row.value).toString('utf8'));
      } catch {
        target.summary.push('kiro.kiroAgent is not JSON');
        return;
      }
      const state = parsed['kiro.resourceNotifications.usageState'] ?? parsed.kiro?.resourceNotifications?.usageState;
      safeLeaves(ctx, state ?? {}, 'usageState', target.values);
      if (Number.isFinite(state?.timestamp)) target.values['usageState.timestamp_iso'] = iso(state.timestamp);
      const breakdown = state?.usageBreakdowns?.[0];
      if (breakdown) target.summary.push(`${breakdown.currentUsage}/${breakdown.usageLimit} ${breakdown.displayNamePlural ?? 'credits'} (${breakdown.percentageUsed}%), reset ${breakdown.resetDate}, written ${target.values['usageState.timestamp_iso'] ?? '?'}`);
    });
}

function kiroSessions(ctx) {
  const root = join(ctx.home, '.kiro', 'sessions');
  const target = fileTarget(ctx, 'kiro.sessions', ['kiro'], root, { kind: 'directory', notRead: ['prompts and messages (only usage_summary numbers and metering_usage values)'] });
  if (!target.exists) return target;
  let credits = 0;
  let summaries = 0;
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    for (const entry of children(ctx, dir)) {
      if (entry.isDir) {
        if (depth < 3) stack.push({ dir: entry.path, depth: depth + 1 });
        continue;
      }
      const rel = entry.path.slice(root.length + 1).replace(/\\/g, '/');
      if (entry.name === 'messages.jsonl') {
        const prefix = `sessions[${rel.replace(/\/messages\.jsonl$/, '')}]`;
        target.values[`${prefix}.mtime`] = iso(entry.stat.mtimeMs);
        target.values[`${prefix}.size`] = entry.stat.size;
        let count = 0;
        let sum = 0;
        let last = null;
        let unit = null;
        for (const line of (readText(ctx, entry.path) ?? '').split(/\r?\n/)) {
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          const payload = event?.payload ?? {};
          if ((payload.type ?? event?.type) !== 'usage_summary') continue;
          count += 1;
          last = event.timestamp ?? event.ts ?? last;
          const value = payload.value ?? payload.usage ?? payload;
          for (const turn of value?.promptTurnSummaries ?? []) {
            if (typeof turn.usage === 'number') sum += turn.usage;
            unit = turn.unit ?? unit;
          }
        }
        if (count > 0) {
          target.values[`${prefix}.usage_summary.count`] = count;
          target.values[`${prefix}.usage_summary.credits`] = Math.round(sum * 1e6) / 1e6;
          put(ctx, target.values, `${prefix}.usage_summary.last_at`, last);
          put(ctx, target.values, `${prefix}.usage_summary.last_unit`, unit);
          credits += sum;
          summaries += count;
        }
      } else if (entry.name === 'session.json' || (rel.startsWith('cli/') && entry.name.endsWith('.json'))) {
        let session;
        try {
          session = JSON.parse(readText(ctx, entry.path) ?? '');
        } catch {
          continue;
        }
        const prefix = `files[${rel}]`;
        target.values[`${prefix}.mtime`] = iso(entry.stat.mtimeMs);
        put(ctx, target.values, `${prefix}.modelId`, session.modelId ?? session.session_state?.model_info?.model_id);
        const turns = (session.session_state ?? session).conversation_metadata?.user_turn_metadatas;
        if (Array.isArray(turns)) {
          target.values[`${prefix}.turns`] = turns.length;
          target.values[`${prefix}.metering_usage.credits`] = turns.reduce((total, turn) => total
            + (turn.metering_usage ?? []).reduce((sum, item) => sum + number(item.value), 0), 0);
        }
      }
    }
  }
  target.summary.push(`${summaries} usage_summary lines, ${Math.round(credits * 1e4) / 1e4} credits in IDE sessions`);
  return target;
}

const KIRO_LOG_FIELDS = /"(currentUsage|usageLimit|percentageUsed|currentOverages|overageCap|resetDate|nextDateReset|daysUntilReset)"\s*:\s*("[0-9T:.\-Z+]{8,32}"|-?\d+(?:\.\d+)?)/g;

function kiroLogs(ctx) {
  const root = join(ctx.appData, 'Kiro', 'logs');
  const target = fileTarget(ctx, 'kiro.q-client-log', ['kiro'], root, { kind: 'logs', notRead: ['log lines (only GetUsageLimits counts and usage numbers)'] });
  const runs = children(ctx, root).filter((entry) => entry.isDir).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs).slice(0, 5);
  let calls = 0;
  for (const run of runs) {
    for (const window of children(ctx, run.path)) {
      if (!window.isDir) continue;
      const path = join(window.path, 'exthost', 'kiro.kiroAgent', 'q-client.log');
      const stat = guardedStat(ctx, path);
      if (!stat?.isFile()) continue;
      const prefix = `logs[${run.name}/${window.name}]`;
      target.values[`${prefix}.size`] = stat.size;
      target.values[`${prefix}.mtime`] = iso(stat.mtimeMs);
      const text = readText(ctx, path) ?? '';
      const count = (text.match(/GetUsageLimits/g) ?? []).length;
      target.values[`${prefix}.GetUsageLimits`] = count;
      calls += count;
      // Each field can appear in several breakdowns of one response: keep every distinct value.
      const seen = {};
      for (const match of text.matchAll(KIRO_LOG_FIELDS)) {
        const value = match[2].startsWith('"') ? match[2].slice(1, -1) : String(Number(match[2]));
        (seen[match[1]] ??= new Set()).add(value);
      }
      for (const [field, set] of Object.entries(seen)) target.values[`${prefix}.seen.${field}`] = [...set].join('|');
    }
  }
  target.summary.push(`${runs.length} recent log runs, ${calls} GetUsageLimits mentions`);
  return target;
}

export const TARGETS = [
  copilotAppDb, copilotSessionStore, copilotSessionState, copilotUserCache, copilotLogs, githubAppDirs,
  vscodeAgentSessions, vscodeChatStore, vscodeChatSessions, vscodeState,
  kiroState, kiroSessions, kiroLogs,
];

// Surfaces of each target, declared up front so a --surface run reads nothing else.
const TARGET_SURFACES = new Map([
  [copilotAppDb, ['copilot-app']], [copilotSessionStore, COPILOT_SHARED], [copilotSessionState, COPILOT_SHARED],
  [copilotUserCache, ['copilot-app']], [copilotLogs, ['copilot-cli', 'copilot-app']], [githubAppDirs, ['copilot-app']],
  [vscodeAgentSessions, ['vscode-agent']], [vscodeChatStore, ['vscode-chat', 'vscode-agent']],
  [vscodeChatSessions, ['vscode-chat']], [vscodeState, ['vscode-chat', 'vscode-agent']],
  [kiroState, ['kiro']], [kiroSessions, ['kiro']], [kiroLogs, ['kiro']],
]);

export function normalizeSurfaces(value) {
  if (value === undefined || value === 'all') return [...SURFACES];
  const list = String(value).split(',').map((item) => item.trim()).filter(Boolean);
  for (const item of list) if (!SURFACES.includes(item)) throw new Error(`Unknown surface: ${item} (use ${SURFACES.join('|')}|all)`);
  return list;
}

/**
 * Records the state of every candidate location for the requested surfaces.
 * `targets` can be replaced in tests; each one receives the guarded context.
 */
export function takeSnapshot({
  home, appData, localAppData, surfaces = SURFACES, recentDays = 7, now = new Date(), targets = TARGETS,
}) {
  const ctx = makeContext({ home, appData, localAppData, now, recentDays });
  const results = [];
  for (const collect of targets) {
    const declared = TARGET_SURFACES.get(collect);
    if (declared && !declared.some((surface) => surfaces.includes(surface))) continue;
    let target;
    try {
      target = collect(ctx);
    } catch (error) {
      target = { id: collect.name, surfaces: [], error: error.message, values: {}, summary: [] };
    }
    if (target.surfaces.length === 0 || target.surfaces.some((surface) => surfaces.includes(surface))) results.push(target);
  }
  return {
    schema: PROBE_SCHEMA,
    createdAt: now.toISOString(),
    surfaces,
    recentDays,
    deny: DENY_PATTERNS.map(String),
    targets: results,
    skipped: ctx.skipped,
    secretKeysSkipped: [...ctx.secretKeys].sort(),
  };
}

export function snapshotFileName(date) {
  return `${date.toISOString().replace(/[:.]/g, '-')}.json`;
}

export function writeSnapshot(dir, snapshot) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, snapshotFileName(new Date(snapshot.createdAt)));
  writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`);
  return path;
}

export function listSnapshots(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => /^\d{4}-\d{2}-\d{2}T.*\.json$/.test(name)).sort().map((name) => join(dir, name));
}

export function resolveSnapshot(dir, ref) {
  const candidates = isAbsolute(ref) ? [ref] : [join(dir, ref), join(dir, `${ref}.json`), ref];
  const direct = candidates.find((path) => existsSync(path) && lstatSync(path).isFile());
  if (direct) return direct;
  const match = listSnapshots(dir).filter((path) => basename(path).startsWith(ref));
  if (match.length === 0) throw new Error(`Snapshot not found: ${ref}`);
  return match.at(-1);
}

export function readSnapshot(path) {
  const snapshot = JSON.parse(readFileSync(path, 'utf8'));
  if (snapshot?.schema !== PROBE_SCHEMA) throw new Error(`Not a usage probe snapshot: ${path}`);
  return snapshot;
}

const CONTEXT_FIELDS = ['client_name', 'host_type', 'session_type', 'sdk_session_id', 'parsed'];

function diffTarget(before, after) {
  const file = {};
  for (const key of ['exists', 'mtime', 'size']) {
    if ((before?.[key] ?? null) !== (after?.[key] ?? null)) file[key] = { before: before?.[key] ?? null, after: after?.[key] ?? null };
  }
  const previous = before?.values ?? {};
  const next = after?.values ?? {};
  const added = {};
  const removed = {};
  const changed = {};
  for (const [key, value] of Object.entries(next)) {
    if (!(key in previous)) added[key] = value;
    else if (previous[key] !== value) {
      changed[key] = { before: previous[key], after: value };
      if (typeof value === 'number' && typeof previous[key] === 'number') changed[key].delta = value - previous[key];
    }
  }
  for (const [key, value] of Object.entries(previous)) if (!(key in next)) removed[key] = value;
  if (!Object.keys(file).length && !Object.keys(added).length && !Object.keys(removed).length && !Object.keys(changed).length) return null;
  const context = {};
  for (const key of [...Object.keys(added), ...Object.keys(changed)]) {
    const match = /^[\w-]+\[([^\]]+)\]/.exec(key);
    const entity = match?.[0];
    if (!entity || context[entity]) continue;
    const fields = {};
    for (const field of CONTEXT_FIELDS) {
      for (const owner of [entity, `sessions[${match[1]}]`]) {
        if (!(field in fields) && `${owner}.${field}` in next) fields[field] = next[`${owner}.${field}`];
      }
    }
    if (Object.keys(fields).length) context[entity] = fields;
  }
  const target = after ?? before;
  return { id: target.id, surfaces: target.surfaces, path: target.path, file, added, removed, changed, context };
}

export function diffSnapshots(before, after, { surfaces = SURFACES } = {}) {
  const previous = new Map(before.targets.map((target) => [target.id, target]));
  const ids = new Set([...before.targets.map((target) => target.id), ...after.targets.map((target) => target.id)]);
  const current = new Map(after.targets.map((target) => [target.id, target]));
  const groups = {};
  const unchanged = [];
  for (const id of ids) {
    const target = current.get(id) ?? previous.get(id);
    if (target.surfaces.length && !target.surfaces.some((surface) => surfaces.includes(surface))) continue;
    const change = diffTarget(previous.get(id), current.get(id));
    if (!change) {
      unchanged.push(id);
      continue;
    }
    const group = target.surfaces.join(' + ') || 'unknown';
    (groups[group] ??= []).push(change);
  }
  return {
    schema: PROBE_DIFF_SCHEMA,
    before: before.createdAt,
    after: after.createdAt,
    surfaces,
    notes: before.recentDays !== after.recentDays ? ['the two snapshots used different --days windows'] : [],
    groups,
    unchanged: unchanged.sort(),
  };
}

function formatValue(key, value) {
  return /nano_?aiu$/i.test(key) && typeof value === 'number' ? `${value} (${aiu(value)} AIU)` : JSON.stringify(value);
}

export function formatDiff(diff, { limit = 60 } = {}) {
  const lines = [`Usage probe diff ${diff.before} -> ${diff.after}`];
  for (const note of diff.notes) lines.push(`Note: ${note}`);
  if (Object.keys(diff.groups).length === 0) lines.push('No change in any probed location.');
  for (const [group, changes] of Object.entries(diff.groups)) {
    lines.push('', `== ${group}`);
    for (const change of changes) {
      lines.push(`  ${change.id}  ${change.path}`);
      for (const [key, value] of Object.entries(change.file)) lines.push(`    file ${key}: ${value.before} -> ${value.after}`);
      const rows = [
        ...Object.entries(change.added).map(([key, value]) => `    + ${key} = ${formatValue(key, value)}`),
        ...Object.entries(change.changed).map(([key, value]) => `    ~ ${key}: ${formatValue(key, value.before)} -> ${formatValue(key, value.after)}${value.delta !== undefined ? ` (${value.delta >= 0 ? '+' : ''}${value.delta}${/nano_?aiu$/i.test(key) ? ` = ${aiu(value.delta)} AIU` : ''})` : ''}`),
        ...Object.entries(change.removed).map(([key, value]) => `    - ${key} (was ${formatValue(key, value)})`),
      ];
      lines.push(...rows.slice(0, limit));
      if (rows.length > limit) lines.push(`    ... ${rows.length - limit} more change(s) not shown; use --json for all`);
      for (const [entity, fields] of Object.entries(change.context)) {
        lines.push(`    context ${entity}: ${Object.entries(fields).map(([key, value]) => `${key}=${value}`).join(', ')}`);
      }
    }
  }
  if (diff.unchanged.length) lines.push('', `Unchanged: ${diff.unchanged.join(', ')}`);
  return `${lines.join('\n')}\n`;
}

export function formatSnapshot(snapshot, path) {
  const lines = [`Usage probe snapshot ${snapshot.createdAt}${path ? ` saved to ${path}` : ''}`, `Surfaces: ${snapshot.surfaces.join(', ')}`];
  for (const surface of snapshot.surfaces) {
    const found = snapshot.targets.filter((target) => target.surfaces.includes(surface) && target.exists).map((target) => target.id);
    lines.push(`  ${surface}: ${found.length ? found.join(', ') : 'nothing found'}`);
  }
  for (const target of snapshot.targets) {
    lines.push('', `[${target.surfaces.join(', ')}] ${target.id}  ${target.path}`);
    lines.push(`  ${target.exists ? `found, updated ${target.mtime ?? '?'}` : 'not found'}; ${Object.keys(target.values).length} value(s)${target.openMode ? `; opened ${target.openMode}` : ''}`);
    for (const line of target.summary) lines.push(`  ${line}`);
    if (target.error) lines.push(`  error: ${target.error}`);
    if (target.notRead?.length) lines.push(`  not read: ${target.notRead.join('; ')}`);
  }
  lines.push('', `Skipped paths: ${snapshot.skipped.length}`);
  for (const item of snapshot.skipped.slice(0, 20)) lines.push(`  ${item.path}: ${item.reason}`);
  if (snapshot.skipped.length > 20) lines.push(`  ... ${snapshot.skipped.length - 20} more in the JSON file`);
  lines.push(`Secret-looking keys skipped (names only): ${snapshot.secretKeysSkipped.length}`);
  for (const key of snapshot.secretKeysSkipped.slice(0, 10)) lines.push(`  ${key}`);
  if (snapshot.secretKeysSkipped.length > 10) lines.push(`  ... ${snapshot.secretKeysSkipped.length - 10} more in the JSON file`);
  return `${lines.join('\n')}\n`;
}

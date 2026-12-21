// The name each tool shows for a session (Kiro, Kiro CLI, Kiro Crew chat, Copilot app / VS Code / CLI, Claude Code),
// read on request for the Hub's Usage > Sessions list and nothing else.
//
// Privacy contract (pinned by test/usage-session-titles.test.mjs):
// - a name is text the person wrote or the tool derived from what they wrote. It is read from the tool's own
//   files when the Hub asks (GET /api/usage/session-titles, token-gated like the other reads of what people
//   wrote) and handed to the Hub screen. It is never written to the usage ledger, the session summary
//   (hub/sessions.json), reports (`cairn usage agents`, --explain), exports, audit or eval artifacts, or logs.
//   Only core/hub/data.mjs and core/hub/job-worker.mjs import this module; a test fails when anything else does.
// - only title fields are read: a Kiro session.json `title`, a Kiro CLI `title`, the header record of a Kiro Crew
//   chat file, a Copilot workspace.yaml `name` and the `summary` column of session-store.db, and the `custom-title`,
//   `ai-title` and `summary` records of a Claude Code transcript. No message, prompt or answer is read.
// - a name is cut to MAX_TITLE characters, secrets are masked, and placeholders, injected context and prompt-like
//   text are dropped (`cleanTitle`), so a session without a usable name keeps the display it had before.
import { closeSync, existsSync, openSync, readSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseJson, readFileWithStat } from '../fs/json.mjs';
import { plural } from '../plural.mjs';
import { redactSecrets } from '../security/secrets.mjs';
import { validSessionId } from '../transcripts/messages.mjs';
import { sessionStorePathFor } from './copilot-store.mjs';
import { readSqlite, tableColumns } from './sqlite.mjs';

export const SESSION_TITLES_SCHEMA = 'cairn.usage-session-titles/1';
export const MAX_TITLE = 80;
// A name is short. A longer value is a prompt or a summary, not a name, and is dropped before it is cut.
const MAX_RAW = 200;
const MAX_SMALL_FILE = 4 * 1024 * 1024;
const MAX_TRANSCRIPT = 32 * 1024 * 1024;
const MAX_HEADER = 64 * 1024;
const TOOLS = ['kiro', 'copilot', 'claude-code'];

// What a tool writes before a session has a name, and context a hook or host injects as the first message.
const PLACEHOLDER = /^(?:new|untitled|default)(?:\s+(?:session|chat|conversation))?$/i;
const INJECTED = /^\[[^\]]*(?:\]\s*)?$/;

/**
 * One name for the list, or null when the value is not a usable name.
 * `auto`: the tool derives this value itself (it can be the start of the first prompt), so only a short one counts.
 */
export function cleanTitle(raw, { auto = false } = {}) {
  if (typeof raw !== 'string' || raw.length > MAX_RAW || /[\r\n]/.test(raw.trim())) return null;
  const text = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || (auto && text.length > MAX_TITLE)) return null;
  if (PLACEHOLDER.test(text) || INJECTED.test(text) || text.startsWith('<')) return null;
  const masked = redactSecrets(text).text;
  const chars = Array.from(masked);
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE - 1).join('').trimEnd()}…` : masked;
}

function readSmall(file) {
  try {
    // One open handle: the size limit is checked on the file that is read.
    return readFileWithStat(file, { maxBytes: MAX_SMALL_FILE }).text;
  } catch {
    return null;
  }
}

function readJson(file) {
  const text = readSmall(file);
  if (text === null) return null;
  try {
    const value = parseJson(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

// The first line of a file, at most MAX_HEADER bytes; null when there is none or it does not parse.
function readHeader(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buffer = Buffer.alloc(MAX_HEADER);
    const read = readSync(fd, buffer, 0, MAX_HEADER, 0);
    const end = buffer.subarray(0, read).indexOf(10);
    if (end < 0 && read === MAX_HEADER) return null;
    const value = parseJson(buffer.subarray(0, end < 0 ? read : end).toString('utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
  }
}

const list = (directory) => { try { return readdirSync(directory, { withFileTypes: true }); } catch { return []; } };
const text = (value) => (typeof value === 'string' ? value : null);

// ---- Kiro: IDE session.json, Kiro CLI <id>.json, and the Kiro Crew chat that owns the session ----

// Kiro Crew keeps a chat's name in the header record of its chat file; session_map.json says which chat
// (key "dashboard:chat-1-…", file "dashboard_chat-1-….jsonl") runs which Kiro session.
function crewIndex(root) {
  const bySession = new Map();
  const map = readJson(join(root, 'session_map.json'));
  for (const [key, value] of Object.entries(map ?? {})) {
    if (value && typeof value.sid === 'string' && value.sid && /^[A-Za-z0-9][\w.:-]{0,200}$/.test(key) && !key.includes('..')) bySession.set(value.sid, key);
  }
  return bySession;
}

function kiroReader(roots) {
  const root = roots.kiro;
  const crewRoot = roots.kiroCrew ?? (root ? join(dirname(root), 'crew') : null);
  let crew = null;
  let workspaces = null;
  return function* candidates(id) {
    if (crewRoot) {
      crew ??= crewIndex(crewRoot);
      const key = crew.get(id);
      const header = key ? readHeader(join(crewRoot, 'sessions', `${key.replace(/:/g, '_')}.jsonl`)) : null;
      // title_low_signal: Kiro Crew itself marks this name as not worth showing.
      if (header && header._type === 'metadata') yield { raw: text(header.title), junk: header.title_low_signal === true };
    }
    if (!root) return;
    workspaces ??= list(root).filter((entry) => entry.isDirectory() && entry.name !== 'cli').map((entry) => join(root, entry.name));
    const directory = workspaces.map((workspace) => join(workspace, id)).find((candidate) => existsSync(join(candidate, 'session.json')));
    if (directory) yield { raw: text(readJson(join(directory, 'session.json'))?.title) };
    yield { raw: text(readJson(join(root, 'cli', `${id}.json`))?.title) };
  };
}

// ---- Copilot (app, VS Code agent host, CLI): workspace.yaml `name`, then the session store's `summary` ----

function yamlScalar(source, field) {
  const match = new RegExp(`^${field}:[ \\t]*(.*)$`, 'm').exec(source);
  if (!match) return null;
  const value = match[1].trim();
  if (!value || /^[|>]/.test(value)) return null;
  if (value.startsWith('"')) {
    try { return text(parseJson(value)); } catch { return value.replace(/^"|"$/g, ''); }
  }
  if (value.startsWith("'")) return value.replace(/^'|'$/g, '').replace(/''/g, "'");
  return value;
}

function copilotReader(roots, ids, notes) {
  let summaries = null;
  const loadSummaries = () => {
    const path = roots.copilot ? sessionStorePathFor(roots.copilot) : null;
    const found = new Map();
    if (!path || !existsSync(path)) return found;
    try {
      readSqlite(path, (database) => {
        if (!tableColumns(database, 'sessions').has('summary')) return;
        const wanted = [...ids];
        for (let start = 0; start < wanted.length; start += 100) {
          const chunk = wanted.slice(start, start + 100);
          const rows = database.prepare(`SELECT id, summary FROM sessions WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk);
          for (const row of rows) found.set(row.id, text(row.summary));
        }
      });
    } catch (error) {
      notes.push(`Copilot session summaries could not be read (${error.message.split('\n')[0]})`);
    }
    return found;
  };
  return function* candidates(id) {
    const source = roots.copilot ? readSmall(join(roots.copilot, id, 'workspace.yaml')) : null;
    if (source !== null) {
      // user_named: the person renamed it. Otherwise the tool derived the name, often from the first prompt.
      const auto = !/^user_named:[ \t]*true\b/m.test(source);
      yield { raw: yamlScalar(source, 'name'), auto };
    }
    summaries ??= loadSummaries();
    yield { raw: summaries.get(id) ?? null, auto: true };
  };
}

// ---- Claude Code: custom-title (renamed), ai-title (generated) and the older summary record ----

const CLAUDE_RECORDS = { 'custom-title': 'customTitle', 'ai-title': 'aiTitle', summary: 'summary' };

function claudeReader(roots, notes) {
  let projects = null;
  let tooLarge = 0;
  const reader = function* candidates(id) {
    if (!roots.claudeCode) return;
    projects ??= list(roots.claudeCode).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => join(roots.claudeCode, entry.name));
    const file = projects.map((project) => join(project, `${id}.jsonl`)).find((candidate) => existsSync(candidate));
    if (!file) return;
    let source;
    try {
      ({ text: source } = readFileWithStat(file, { maxBytes: MAX_TRANSCRIPT }));
      if (source === null) { tooLarge += 1; return; }
    } catch {
      return;
    }
    const last = {};
    // A title record is one JSON line whose top-level type is one of these; the key order is not relied on.
    for (const match of source.matchAll(/^\{[^\n]*?"type":"(custom-title|ai-title|summary)"[^\n]*$/gm)) {
      try {
        const record = parseJson(match[0]);
        if (record.type === match[1] && text(record[CLAUDE_RECORDS[match[1]]])) last[match[1]] = record[CLAUDE_RECORDS[match[1]]];
      } catch { /* a cut or damaged line */ }
    }
    for (const type of Object.keys(CLAUDE_RECORDS)) if (last[type] !== undefined) yield { raw: last[type] };
  };
  reader.report = () => { if (tooLarge) notes.push(`${plural(tooLarge, 'Claude Code transcript')} over ${MAX_TRANSCRIPT / 1024 / 1024} MB not read for a name`); };
  return reader;
}

/**
 * readSessionTitles({ roots, sessions: [{ harness, id }] })
 * -> { schema, titles: { "<harness>:<id>": "name" }, counts, notes }
 * `roots`: { kiro, kiroCrew?, copilot, claudeCode } as in core/transcripts/replay.mjs defaultRoots. Nothing is
 * written. Every session is accounted for: counts.named + counts.noName + counts.skipped + counts.unsupported
 * + counts.invalid is counts.requested, and `notes` says what was left out and why (no name text in either).
 */
export function readSessionTitles({ roots = {}, sessions = [] } = {}) {
  const notes = [];
  const wanted = [];
  const seen = new Set();
  const counts = { requested: 0, named: 0, noName: 0, skipped: 0, unsupported: 0, invalid: 0 };
  for (const { harness, id } of sessions) {
    const key = `${harness}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts.requested += 1;
    if (!TOOLS.includes(harness)) counts.unsupported += 1;
    else if (!validSessionId(id)) counts.invalid += 1;
    else wanted.push({ harness, id, key });
  }
  const copilotIds = new Set(wanted.filter((item) => item.harness === 'copilot').map((item) => item.id));
  const claude = claudeReader(roots, notes);
  const readers = { kiro: kiroReader(roots), copilot: copilotReader(roots, copilotIds, notes), 'claude-code': claude };
  const titles = {};
  for (const { harness, id, key } of wanted) {
    let seenRaw = false;
    let title = null;
    try {
      for (const candidate of readers[harness](id)) {
        if (candidate.raw) seenRaw = true;
        title = candidate.junk ? null : cleanTitle(candidate.raw, { auto: candidate.auto === true });
        if (title) break;
      }
    } catch { title = null; }
    if (title) { titles[key] = title; counts.named += 1; } else if (seenRaw) counts.skipped += 1; else counts.noName += 1;
  }
  claude.report();
  if (counts.noName) notes.push(`${plural(counts.noName, 'session')} ${counts.noName === 1 ? 'has' : 'have'} no name recorded by ${counts.noName === 1 ? 'its' : 'their'} tool`);
  if (counts.skipped) notes.push(`${plural(counts.skipped, 'name')} left out: a placeholder, injected context or text too long to be a name`);
  if (counts.unsupported) notes.push(`${plural(counts.unsupported, 'session')} from a tool Cairn reads no names for`);
  if (counts.invalid) notes.push(`${plural(counts.invalid, 'session')} with an id that is not a plain session id, not read`);
  return { schema: SESSION_TITLES_SCHEMA, titles, counts, notes };
}

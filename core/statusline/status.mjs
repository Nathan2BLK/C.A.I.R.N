// `cairn statusline`: the one line Claude Code shows under the prompt (its `statusLine` setting runs a
// command and passes the session as JSON on stdin). It must be fast and must never fail: only small
// local files are read (config, the tail of the usage ledger, the proposals folder), nothing is
// indexed, collected or fetched, and any error gives the fallback line. Node built-ins only, so the
// entry script (cli/bin/statusline.mjs) starts without loading the rest of Cairn.
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseJson } from '../fs/json.mjs';

export const STATUSLINE_SCHEMA = 'cairn.statusline/1';
export const FALLBACK_LINE = 'cairn';
// Only the end of the ledger is read: rows are appended, so today's rows are at the end. A ledger
// larger than this is read in part and `tokens.partial` says so.
export const LEDGER_TAIL_BYTES = 1024 * 1024;
const PLUGIN_FALLBACK = 'cairn';
const SEPARATOR = ' | ';

// A blank CAIRN_HOME is unset (same rule as core/install/state.mjs envCairnHome; this module imports no other).
const cairnHome = (home, env) => resolve(home ?? (env.CAIRN_HOME?.trim() ? env.CAIRN_HOME : undefined) ?? join(homedir(), '.cairn'));

function readJson(path) {
  return parseJson(readFileSync(path, 'utf8').replace(/^﻿/, ''));
}

// The Claude Code plugin name Cairn installs (`cairn`), from the adapter's capabilities file.
function pluginName() {
  try {
    const name = readJson(new URL('../../adapters/claude-code/capabilities.json', import.meta.url)).plugin?.name;
    return typeof name === 'string' && name ? name : PLUGIN_FALLBACK;
  } catch {
    return PLUGIN_FALLBACK;
  }
}

/** Tokens in a short form: 950, 12.3k, 4.1M. */
export function compactTokens(value) {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 100_000 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

const localDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Claude Code tokens of today (local day) in the ledger `cairn usage collect` writes, or null without one. */
export function todayTokens(ledger, now = new Date()) {
  if (!existsSync(ledger)) return null;
  const descriptor = openSync(ledger, 'r');
  let text;
  let partial = false;
  try {
    const { size } = fstatSync(descriptor);
    const length = Math.min(size, LEDGER_TAIL_BYTES);
    partial = size > length;
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, size - length);
    text = buffer.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
  const lines = text.split(/\r?\n/);
  if (partial) lines.shift(); // the first line may be cut
  const today = localDay(now);
  let tokens = 0;
  let rows = 0;
  for (const line of lines) {
    if (!line.includes('"claude-code"')) continue;
    let row;
    try { row = parseJson(line); } catch { continue; }
    if (row?.tool !== 'claude-code' || typeof row.ts !== 'string') continue;
    const when = new Date(row.ts);
    if (!Number.isFinite(when.getTime()) || localDay(when) !== today) continue;
    const value = Number(row.cost_native);
    if (Number.isFinite(value) && value > 0) tokens += value;
    rows += 1;
  }
  return { tokens, rows, partial };
}

/** Proposals waiting for a decision (`cairn propose list`): status `proposed`; unreadable files counted apart. */
export function pendingProposals(home) {
  const directory = join(home, 'proposals');
  if (!existsSync(directory)) return { pending: 0, unreadable: 0 };
  let pending = 0;
  let unreadable = 0;
  for (const name of readdirSync(directory).filter((file) => file.endsWith('.json'))) {
    try {
      if (readJson(join(directory, name)).status === 'proposed') pending += 1;
    } catch {
      unreadable += 1;
    }
  }
  return { pending, unreadable };
}

/**
 * The status as data. `input` is the session JSON Claude Code passes on stdin (any shape: missing
 * fields are left out). Each segment that cannot be shown is listed in `omitted` with why.
 * @returns {{schema, line, segments: object, omitted: Array<{segment, reason}>}}
 */
export function statusOf({ input = {}, home, env = process.env, now = new Date() } = {}) {
  const root = cairnHome(home, env);
  const segments = {};
  const omitted = [];
  const session = input && typeof input === 'object' && !Array.isArray(input) ? input : {};

  try {
    const config = existsSync(join(root, 'config.json')) ? readJson(join(root, 'config.json')) : {};
    segments.brain = typeof config.activeBrain === 'string' && config.activeBrain ? config.activeBrain : 'own';
  } catch {
    omitted.push({ segment: 'brain', reason: 'config.json cannot be read' });
  }

  const agent = typeof session.agent?.name === 'string' ? session.agent.name : null;
  const prefix = `${pluginName()}:`;
  if (agent && agent.startsWith(prefix)) segments.agent = agent.slice(prefix.length);
  else omitted.push({ segment: 'agent', reason: agent ? `the session runs as ${agent}, not a Cairn agent` : 'the session does not run as a Cairn agent (no agent.name)' });

  const model = session.model?.display_name ?? session.model?.id;
  if (typeof model === 'string' && model) segments.model = model;
  else omitted.push({ segment: 'model', reason: 'no model in the session input' });

  const ledger = env.CAIRN_USAGE_LEDGER ?? join(root, 'usage', 'ledger.jsonl');
  try {
    const usage = todayTokens(ledger, now);
    if (usage === null) omitted.push({ segment: 'tokens', reason: `no usage ledger at ${ledger} (run \`cairn usage collect\`)` });
    else segments.tokens = { today: usage.tokens, rows: usage.rows, partial: usage.partial, ledger };
  } catch (error) {
    omitted.push({ segment: 'tokens', reason: `the usage ledger cannot be read (${error.code ?? error.message})` });
  }

  try {
    const proposals = pendingProposals(root);
    segments.proposals = proposals;
  } catch (error) {
    omitted.push({ segment: 'proposals', reason: `the proposals folder cannot be read (${error.code ?? error.message})` });
  }

  return { schema: STATUSLINE_SCHEMA, line: formatLine(segments), segments, omitted };
}

/** The printed line: `cairn | brain work | coordinator | Opus | 12.3k tok today | 2 proposals`. */
export function formatLine(segments) {
  const parts = ['cairn'];
  if (segments.brain) parts.push(`brain ${segments.brain}`);
  if (segments.agent) parts.push(segments.agent);
  if (segments.model) parts.push(segments.model);
  if (segments.tokens) parts.push(`${compactTokens(segments.tokens.today)} tok today${segments.tokens.partial ? '+' : ''}`);
  if (segments.proposals?.pending) parts.push(`${segments.proposals.pending} proposal${segments.proposals.pending === 1 ? '' : 's'}`);
  // One line, no control characters from the session input.
  return parts.join(SEPARATOR).replace(/[\u0000-\u001F\u007F]/g, ' ');
}

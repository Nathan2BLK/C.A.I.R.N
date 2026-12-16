// Shared fixtures of the chaos suites (test/chaos-*.test.mjs): a real, installed Cairn home made once by
// `cairn setup --yes`, copied per scenario; every JSON state file Cairn keeps in it, with a valid sample;
// the ways a state file gets damaged in the field; and a hash of a file or a whole tree.
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, readlinkSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { runCliBatch } from './cli-batch.mjs';

const NOW = '2026-01-02T03:04:05.000Z';
const PROPOSAL = 'proposals/20260101000000-0a1b2c3d.json';

/**
 * Every JSON (or JSONL) file Cairn keeps under ~/.cairn, with a valid sample. `brainArea`: owned by the
 * brain registry work (tested through read-only commands only). `vault` in a sample is replaced by the
 * scenario's brain folder.
 */
export const STATE_FILES = Object.freeze([
  { id: 'config', path: 'config.json', sample: (box) => ({ vault: box.vault, enabledPacks: [], preferences: {}, activeBrain: null }) },
  { id: 'packs-lock', path: 'packs.lock.json', sample: null },
  { id: 'install-manifest', path: 'rendered/install/manifest.json', sample: null },
  { id: 'hub-settings', path: 'hub/settings.json', sample: () => ({ schema: 'hub-settings/1', theme: 'dark', density: 'compact' }) },
  { id: 'maintenance', path: 'hub/maintenance.json', sample: () => ({ schema: 'cairn.hub-maintenance/1', jobs: { 'brains-index': { enabled: true, everyHours: 6 } } }) },
  { id: 'maintenance-state', path: 'hub/maintenance-state.json', sample: () => ({ schema: 'cairn.hub-maintenance/1', jobs: { 'brains-index': { lastRun: NOW, status: 'ok', message: 'done' } } }) },
  { id: 'service', path: 'hub/service.json', sample: () => ({ schema: 'cairn.hub-service/1', pid: 999_999_999, port: 4777, token: 'x'.repeat(8), startedAt: NOW, status: 'running' }) },
  { id: 'hub-sessions', path: 'hub/sessions.json', sample: () => ({ schema: 'cairn.hub-sessions/1', generated: NOW, days: 30, sessions: [] }) },
  { id: 'changelog-seen', path: 'state/changelog.json', sample: () => ({ schemaVersion: 1, lastSeen: '0.1.0', markedAt: NOW }) },
  { id: 'app-update-request', path: 'state/app-update-request.json', sample: () => ({ requestedAt: NOW }) },
  { id: 'audit-latest', path: 'audit/latest.json', sample: null },
  { id: 'pack-updates', path: 'packs-updates.json', sample: () => ({ schema: 'cairn.pack-updates/1', checkedAt: NOW, packs: [], available: 0, failed: 0 }) },
  { id: 'github-quota', path: 'usage/github-quota.json', sample: () => ({ schema: 'cairn.github-quota/1', checkedAt: NOW, entitlement: 300, used: 12 }) },
  { id: 'log-config', path: 'logs/config.json', sample: () => ({ schema: 'cairn.log-config/1', enabled: true, detailedUntil: null, salt: '0123456789abcdef0123456789abcdef' }) },
  { id: 'proposal', path: PROPOSAL, sample: null },
  { id: 'usage-ledger', path: 'usage/ledger.jsonl', jsonl: true, sample: () => [
    { tool: 'claude-code', session_id: 's1', ts: NOW, model: 'claude-x', unit: 'tokens', input: 10, output: 5 },
    { tool: 'copilot', session_id: 's2', ts: NOW, model: 'gpt-x', unit: 'requests', count: 1 },
  ] },
  { id: 'brains-registry-copy', path: 'state/brains/0000000000000000.json', brainArea: true, sample: (box) => ({ vault: box.vault, brains: [] }) },
]);

const wrongType = (value) => {
  if (Array.isArray(value)) return { not: 'an array' };
  if (value === null) return ['was', 'null'];
  switch (typeof value) {
    case 'string': return 42;
    case 'number': return 'not a number';
    case 'boolean': return 'yes';
    case 'object': return 'not an object';
    default: return null;
  }
};

/** Every top-level field of `sample` swapped for a value of another type (arrays: each element's fields). */
function wrongTyped(sample) {
  if (Array.isArray(sample)) return sample.map((row) => wrongTyped(row));
  if (!sample || typeof sample !== 'object') return wrongType(sample);
  return Object.fromEntries(Object.entries(sample).map(([key, value]) => [key, wrongType(value)]));
}

const text = (file, value) => (file.jsonl ? `${value.map((row) => JSON.stringify(row)).join('\n')}\n` : `${JSON.stringify(value, null, 2)}\n`);

/**
 * The damage a state file meets in the field. `content(file, valid)` returns the new bytes, `null` to
 * delete the file, or `{ directory: true }` for a folder in its place. `invalid`: Cairn cannot use the
 * content, so some reader must name the file or a rule.
 */
export const CORRUPTIONS = Object.freeze([
  { id: 'missing', content: () => null },
  { id: 'empty', content: () => '' },
  { id: 'whitespace', content: () => '  \n\t \r\n' },
  { id: 'bom', content: (file, valid) => `\uFEFF${text(file, valid)}` },
  { id: 'truncated', invalid: true, content: (file, valid) => { const full = text(file, valid); return full.slice(0, Math.max(3, Math.floor(full.length / 2))); } },
  { id: 'null', invalid: true, content: (file) => (file.jsonl ? 'null\n' : 'null') },
  { id: 'array', invalid: true, content: (file) => (file.jsonl ? '[]\n[1,2]\n' : '[]') },
  { id: 'wrong-types', invalid: true, content: (file, valid) => text(file, wrongTyped(valid)) },
  { id: 'huge', content: (file, valid) => (file.jsonl
    ? `${text(file, valid)}${JSON.stringify({ tool: 'x', session_id: 'pad', ts: NOW, model: 'm', unit: 'u', pad: 'p'.repeat(5 * 1024 * 1024) })}\n`
    : text(file, Array.isArray(valid) ? valid : { ...valid, padding: 'p'.repeat(5 * 1024 * 1024) })) },
  { id: 'unknown-keys', content: (file, valid) => (file.jsonl
    ? text(file, valid.map((row) => ({ ...row, fromCairn2: { nested: [1, 2] } })))
    : text(file, Array.isArray(valid) ? valid : { ...valid, fromCairn2: { nested: [1, 2] }, schemaFuture: 'x/9' })) },
  { id: 'read-only', readOnly: true, content: (file, valid) => text(file, valid) },
  { id: 'directory', invalid: true, content: () => ({ directory: true }) },
]);

/** sha256 of a file, of a folder tree (paths, file bytes, link targets), or 'missing'. */
export function hashPath(path) {
  if (!existsSync(path)) {
    try { return `link:${readlinkSync(path)}`; } catch { return 'missing'; }
  }
  const hash = createHash('sha256');
  const walk = (current) => {
    const stat = lstatSync(current);
    const name = relative(path, current);
    if (stat.isSymbolicLink()) hash.update(`L ${name} ${readlinkSync(current)}\n`);
    else if (stat.isDirectory()) {
      hash.update(`D ${name}\n`);
      for (const entry of readdirSync(current).sort()) walk(join(current, entry));
    } else hash.update(`F ${name}\n`).update(readFileSync(current));
  };
  walk(path);
  return hash.digest('hex');
}

/** A home tree hash that leaves out files every run rewrites on purpose (logs, locks, timestamps). */
export function hashHome(root, { ignore = [] } = {}) {
  const hash = createHash('sha256');
  const walk = (current) => {
    const stat = lstatSync(current);
    const name = relative(root, current).split('\\').join('/');
    if (ignore.some((pattern) => pattern.test(name))) return;
    if (stat.isSymbolicLink()) hash.update(`L ${name} ${readlinkSync(current)}\n`);
    else if (stat.isDirectory()) {
      hash.update(`D ${name}\n`);
      for (const entry of readdirSync(current).sort()) walk(join(current, entry));
    } else hash.update(`F ${name}\n`).update(readFileSync(current));
  };
  walk(root);
  return hash.digest('hex');
}

/**
 * Make (once per test file) a template: a user root with Claude Code present, a brain made by
 * `cairn setup --yes`, an audit, a proposal and every state file. `copy()` clones it into a new root and
 * rewrites the template's absolute paths, so each scenario has a real, self-consistent installed home.
 */
export async function makeTemplate() {
  const base = mkdtempSync(join(tmpdir(), 'cairn-chaos-'));
  const root = join(base, 'template');
  mkdirSync(join(root, '.claude'), { recursive: true });
  const home = join(root, '.cairn');
  const vault = join(root, 'brain');
  const [setup] = await runCliBatch([
    // --tools: CI runners have no AI tool on PATH, and setup installs only into detected tools.
    { args: ['setup', '--yes', '--brain', vault, '--tools', 'claude-code', '--json'], root, home, timeoutMs: 60_000 },
    { args: ['audit', '--json'], root, home },
  ]);
  if (setup.code !== 0) throw new Error(`template setup failed: ${setup.stderr}`);
  const box = { root, home, vault };
  for (const file of STATE_FILES) {
    const path = join(home, file.path);
    if (file.id === 'proposal') {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(proposalSample(), null, 2)}\n`);
    } else if (file.sample) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text(file, file.sample(box)));
    }
    if (!existsSync(path)) throw new Error(`template has no ${file.path}`);
  }
  let count = 0;
  return {
    base,
    template: box,
    /** A fresh copy of the template; `t.after` is not needed: `cleanup()` removes every copy. */
    copy(name = `s${count += 1}`) {
      const target = join(base, name);
      cpSync(root, target, { recursive: true, verbatimSymlinks: true });
      rewritePaths(target, root);
      return { root: target, home: join(target, '.cairn'), vault: join(target, 'brain') };
    },
    /** The valid content of a state file in a given copy. */
    valid(file, box) {
      const raw = readFileSync(join(box.home, file.path), 'utf8');
      return file.jsonl ? raw.split('\n').filter(Boolean).map((line) => JSON.parse(line)) : JSON.parse(raw);
    },
    cleanup() {
      chmodTree(base);
      rmSync(base, { recursive: true, force: true });
    },
  };
}

function rewritePaths(target, from) {
  // Every spelling the template's root can take in a file: as is, JSON-escaped (Windows backslashes), and
  // on Windows the long form of an 8.3 short temp path (RUNNER~1), which git and realpath print.
  const pairs = [];
  const add = (a, b) => {
    for (const [x, y] of [[a, b], [JSON.stringify(a).slice(1, -1), JSON.stringify(b).slice(1, -1)]]) {
      if (!pairs.some(([seen]) => seen === x)) pairs.push([x, y]);
    }
  };
  add(from, target);
  try { add(realpathSync.native(from), realpathSync.native(target)); } catch { /* no long form */ }
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && /\.(json|jsonl|md|toml|ya?ml)$/.test(entry.name)) {
        const raw = readFileSync(path, 'utf8');
        const next = pairs.reduce((text, [x, y]) => text.split(x).join(y), raw);
        if (next !== raw) writeFileSync(path, next);
      }
    }
  };
  walk(target);
}

function chmodTree(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return;
    chmodSync(path, stat.isDirectory() ? 0o755 : 0o644);
    if (stat.isDirectory()) for (const entry of readdirSync(path)) chmodTree(join(path, entry));
  } catch { /* gone */ }
}

function proposalSample() {
  return {
    schema: 'cairn.proposal/1', id: '20260101000000-0a1b2c3d', kind: 'note', status: 'proposed', created: NOW,
    decided: null, reverted: null, reason: null, contentHash: '0a1b2c3d'.repeat(8), target: {},
    evidence: { findingId: 'unused-0123456789', check: 'unused', rule: 'unused-skill', severity: 'info', subject: 'skill review', message: 'never used', evidence: {} },
    content: 'A chaos fixture note.\n', written: [],
  };
}

/** Apply `corruption` to `file` in `box`; returns the path. */
export function corrupt(box, file, corruption, valid) {
  const path = join(box.home, file.path);
  rmSync(path, { recursive: true, force: true });
  const content = corruption.content(file, valid);
  if (content === null) return path;
  mkdirSync(dirname(path), { recursive: true });
  if (content?.directory) {
    mkdirSync(join(path, 'inner'), { recursive: true });
    writeFileSync(join(path, 'inner', 'note.txt'), 'a folder where a file belongs\n');
    return path;
  }
  writeFileSync(path, content);
  if (corruption.readOnly) chmodSync(path, 0o444);
  return path;
}

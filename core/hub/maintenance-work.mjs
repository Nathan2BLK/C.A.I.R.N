// What each background maintenance job does. Runs inside the job worker thread (job-worker.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadBrains, upsertBrain } from '../brain/brains.mjs';
import { readCard } from '../brain/cards.mjs';
import { updateBrainClone } from '../brain/git-import.mjs';
import { buildBrainIndex } from '../brain/retrieval.mjs';
import { plural } from '../plural.mjs';

const runGit = (cwd, args, timeout = 120_000) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout,
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
}).trim();

const firstLine = (error) => String(error.stderr || error.message || error).trim().split('\n').at(-1).replace(/https:\/\/[^/@\s]+@/g, 'https://');

/**
 * Fast-forward a folder the user owns to its upstream: only when it is a git repository with an upstream,
 * has no local changes, and has not diverged. Returns { status: updated|unchanged|skipped, reason?, from?, to? }.
 */
export function fastForward(path, { git = runGit } = {}) {
  if (!existsSync(join(path, '.git'))) return { status: 'skipped', reason: 'not a git repository' };
  try {
    if (git(path, ['status', '--porcelain'])) return { status: 'skipped', reason: 'local changes (commit or stash them; Cairn never overwrites them)' };
    try { git(path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']); } catch { return { status: 'skipped', reason: 'no upstream branch' }; }
    git(path, ['fetch', '--quiet']);
    const [ahead, behind] = git(path, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']).split(/\s+/).map(Number);
    if (!behind) return { status: 'unchanged' };
    if (ahead) return { status: 'skipped', reason: `diverged from its upstream (${plural(ahead, 'local commit')} not pushed)` };
    const from = git(path, ['rev-parse', 'HEAD']);
    git(path, ['merge', '--ff-only', '--quiet', '@{upstream}']);
    return { status: 'updated', from, to: git(path, ['rev-parse', 'HEAD']) };
  } catch (error) {
    return { status: 'skipped', reason: firstLine(error) };
  }
}

/** The brains a background job may touch: the main vault and every registered local brain that is on disk. */
export function localBrains(vault) {
  const list = vault ? [{ id: 'main', path: resolve(vault), main: true, access: 'write' }] : [];
  if (!vault) return list;
  let registry = [];
  try { registry = loadBrains(vault).brains; } catch { /* doctor reports a broken registry */ }
  for (const brain of registry) {
    if (!brain.path || !existsSync(brain.path) || resolve(brain.path) === resolve(vault)) continue;
    list.push(brain);
  }
  return list;
}

export function pullBrains({ vault, log = () => {}, git = runGit, updateClone = updateBrainClone, register = upsertBrain }) {
  const result = { updated: 0, unchanged: 0, skipped: [], brains: [] };
  for (const brain of localBrains(vault)) {
    let outcome;
    if (brain.managed && brain.repo) {
      try {
        const { commit, previous, changed } = updateClone({ brain });
        if (changed) {
          const next = { ...brain, commit };
          if (brain.format !== 'foreign') { const { card } = readCard(brain.path); if (card) next.card = card; }
          register(next, vault);
        }
        outcome = changed ? { status: 'updated', from: previous, to: commit } : { status: 'unchanged' };
      } catch (error) {
        outcome = { status: 'skipped', reason: firstLine(error) };
      }
    } else {
      outcome = fastForward(brain.path, { git });
    }
    if (outcome.status === 'updated') result.updated += 1;
    else if (outcome.status === 'unchanged') result.unchanged += 1;
    else result.skipped.push({ id: brain.id, reason: outcome.reason });
    result.brains.push({ id: brain.id, ...outcome });
    log(`${brain.id}: ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ''}`);
  }
  if (!result.brains.length) log('No brain to pull: connect a brain first.');
  return result;
}

// Index only brains Cairn may write to: its cache in a read-only clone would show up as a local change there.
export async function indexBrains({ vault, log = () => {}, build = buildBrainIndex }) {
  const result = { brains: 0, changed: 0, skipped: [] };
  for (const brain of localBrains(vault)) {
    if (brain.format === 'foreign' || brain.managed || brain.access !== 'write') { result.skipped.push({ id: brain.id, reason: 'read-only brain' }); continue; }
    try {
      const index = await build(brain.path);
      result.brains += 1;
      result.changed += (index.added ?? 0) + (index.updated ?? 0) + (index.removed ?? 0);
      log(`${brain.id}: ${plural(index.notes, 'note')}, ${(index.added ?? 0) + (index.updated ?? 0) + (index.removed ?? 0)} changed.`);
    } catch (error) {
      result.skipped.push({ id: brain.id, reason: firstLine(error) });
      log(`${brain.id}: not indexed (${firstLine(error)})`);
    }
  }
  return result;
}

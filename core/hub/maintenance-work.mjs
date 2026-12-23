// What each background maintenance job does. Runs inside the job worker thread (job-worker.mjs).
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadBrains, upsertBrain } from '../brain/brains.mjs';
import { readCard } from '../brain/cards.mjs';
import { updateBrainClone } from '../brain/git-import.mjs';
import { collaborationOf, shareBrain } from '../brain/collaboration.mjs';
import { buildBrainIndex } from '../brain/retrieval.mjs';
import { knownBrains } from '../brain/route.mjs';
import { plural } from '../plural.mjs';
import { writeWeeklyDigest } from '../brain/weekly-digest.mjs';
import { lastBackup, runBackup } from '../install/backup.mjs';
import { readUserConfig } from '../config/user-config.mjs';
import { git as safeGit, repoConfigProblems } from '../security/git.mjs';

const runGit = (cwd, args, timeout = 120_000) => String(safeGit(cwd, args, { timeout })).trim();

const firstLine = (error) => String(error.stderr || error.message || error).trim().split('\n').at(-1).replace(/https:\/\/[^/@\s]+@/g, 'https://');

/**
 * Fast-forward a folder the user owns to its upstream: only when it is a git repository with an upstream,
 * has no local changes, and has not diverged. Returns { status: updated|unchanged|skipped, reason?, from?, to? }.
 */
export function fastForward(path, { git = runGit, configProblems = repoConfigProblems } = {}) {
  if (!existsSync(join(path, '.git'))) return { status: 'skipped', reason: 'not a git repository' };
  // A brain folder Cairn did not create may carry a git config that runs a program on fetch or merge
  // (core.sshCommand, a filter, credential.helper...): such a brain is never pulled in the background.
  const unsafe = configProblems(path);
  if (unsafe.length) return { status: 'skipped', reason: `its own git settings would run a program (${unsafe.map((p) => p.key).join(', ')}); pull it by hand after checking them`, unsafe: unsafe.map((p) => p.key) };
  try {
    if (git(path, ['status', '--porcelain'])) return { status: 'skipped', reason: 'local changes (commit or stash them; Cairn never overwrites them)' };
    try { git(path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']); } catch { return { status: 'skipped', reason: 'no upstream branch' }; }
    git(path, ['fetch', '--quiet', '--no-recurse-submodules']);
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

/**
 * `brains-share`: save, merge and push every brain set to Shared (core/brain/collaboration.mjs). `attention`
 * says what waits for the person: a check that stopped a push, or a passage changed on both sides.
 */
export function shareBrains({ vault, log = () => {}, share = shareBrain, brains = vault ? knownBrains(vault) : [] }) {
  const result = { shared: 0, unchanged: 0, skipped: [], brains: [], attention: null };
  const attention = [];
  for (const brain of brains) {
    if (!brain.state?.reachable || !brain.path || brain.format === 'foreign' || collaborationOf(brain.path) !== 'shared') continue;
    const name = brain.own ? 'main vault' : brain.id;
    const outcome = share({ ...brain, encryption: brain.encryption ?? brain.card?.encryption ?? 'none' });
    if (outcome.status === 'shared') result.shared += 1;
    else if (outcome.status === 'unchanged') result.unchanged += 1;
    else result.skipped.push({ id: brain.id, reason: outcome.reason });
    if (outcome.status === 'needs-you') attention.push(`${name}: ${outcome.reason}`);
    if (outcome.conflicts?.length) attention.push(`${name}: the same passage was changed twice in ${outcome.conflicts.map((item) => item.path).join(', ')}; keep the right version under "## Conflict"`);
    result.brains.push({ id: brain.id, ...outcome });
    log(`${name}: ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ''}${outcome.sent ? `, ${plural(outcome.sent, 'commit')} sent` : ''}`);
  }
  if (attention.length) result.attention = attention.join('. ');
  if (!result.brains.length) log('No brain is set to Shared: nothing to do.');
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

/**
 * `brain-digest-weekly`: the weekly digest note of the own brain (the main vault only, never a
 * registered or foreign brain). Idempotent per ISO week: a second run the same week writes nothing.
 */
export function digestBrainWeekly({ vault, now = new Date(), log = () => {}, write = writeWeeklyDigest }) {
  if (!vault) {
    log('No brain: connect your own brain first; nothing written.');
    return { written: false, skipped: true, reason: 'no own brain configured' };
  }
  const result = write(vault, { now });
  const { digest } = result;
  if (result.written) log(`Wrote ${result.path}: ${digest.totals.created} created, ${digest.totals.updated} updated in ${digest.week}.`);
  else log(result.reason === 'exists' ? `${result.path} is already there; nothing written.` : `Nothing written: ${result.reason}.`);
  for (const { path, reason } of digest?.skipped ?? []) log(`Not read: ${path} (${reason}).`);
  return {
    written: result.written,
    skipped: !result.written && result.reason !== 'exists',
    reason: result.written ? null : result.reason,
    week: digest?.week ?? null,
    path: result.path ?? null,
    created: digest?.totals.created ?? 0,
    updated: digest?.totals.updated ?? 0,
    unread: digest?.skipped.length ?? 0,
  };
}

export const BACKUP_WATCH_DEFAULT_DAYS = 7;

/**
 * `backup-watch`: flags (`attention`) a private brain backup older than `maxAgeDays`, never made, or
 * whose remote cannot be read. Skips with a reason when backup is not configured. Reads the remote
 * the backup pushes to, nothing else; writes nothing.
 */
export function watchBackup({ home, now = new Date(), maxAgeDays = BACKUP_WATCH_DEFAULT_DAYS, log = () => {}, read = lastBackup }) {
  const state = read({ home });
  const base = { maxAgeDays, lastBackup: state.lastBackup ?? null, ageDays: null, reachable: state.reachable ?? null };
  if (!state.configured) {
    log('Backup is not configured (cairn backup init --remote <url>); nothing to watch.');
    return { ...base, skipped: true, reason: 'backup not configured', attention: null };
  }
  let attention = null;
  if (state.reachable === false) attention = `The backup remote cannot be read: ${state.error ?? 'unknown error'}.`;
  else if (!state.lastBackup) attention = 'No brain backup on the remote yet: run cairn backup run.';
  else {
    base.ageDays = Math.floor((now.getTime() - new Date(state.lastBackup).getTime()) / 86_400_000);
    if (base.ageDays > maxAgeDays) attention = `The last brain backup is ${base.ageDays} day(s) old (more than ${maxAgeDays}): run cairn backup run.`;
  }
  log(attention ?? `Last brain backup ${base.ageDays} day(s) ago; within ${maxAgeDays} day(s).`);
  return { ...base, skipped: false, reason: null, attention };
}

/** `backup-run`: the backup of `cairn backup run`, with all its refusals. Skipped with a reason while no backup is set up. */
export function backUpBrain({ home, vault, log = () => {}, configured = () => Boolean(readUserConfig({ home }).backup?.remote), run = runBackup }) {
  if (!configured()) {
    log('Backup is not configured (cairn backup init --remote <url>); nothing to do.');
    return { skipped: true, reason: 'backup not configured' };
  }
  const result = run({ home, vault });
  const keptLocal = result.skipped?.length ?? 0;
  log(`Backed up the brain (${String(result.commit).slice(0, 12)})${keptLocal ? `; ${keptLocal} private kept on this computer` : ''}.`);
  return { skipped: false, reason: null, keptLocal };
}

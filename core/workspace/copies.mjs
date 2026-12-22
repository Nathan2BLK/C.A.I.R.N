// Where a session works: in the person's folder, or on a separate copy of it.
//
// A separate copy is a git worktree of the folder's repository, on a branch of its own, kept in Cairn's state
// (~/.cairn/workspace/copies/<id>, described by <id>.json beside it). The agent edits the copy; the person's
// folder stays as it is until they bring the work back, which applies the copy's changes to their folder as
// ordinary uncommitted changes (all of them, or nothing when they no longer fit).
//
// What a copy is not: a locked room. It keeps the person's files as they are and lets several sessions work
// without stepping on each other. It does not stop a tool from reading other folders or going online; the
// approvals do that. No interface text may say otherwise (PLACES below is the one source of those words).
//
// The rule that matters most here: work that was not brought back is never deleted without the person's
// word. `removeCopy` refuses unless nothing would be lost or `discard` is true, and "cannot tell" counts as
// "something would be lost".
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { git } from '../security/git.mjs';
import { isInside, realPathOf } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';

export const COPY_ID = /^ws-[a-z0-9-]{4,40}$/;
export const MAX_COPY_FILES = 400;

export class CopyError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// The places a session can work in and their words: one list, shared with the screens.
export { workPlaces } from '../../hub/ui/lib/workspace-places.mjs';

const metaPath = (copiesDir, id) => join(copiesDir, `${id}.json`);

function readMeta(copiesDir, id) {
  if (!COPY_ID.test(String(id))) return null;
  try {
    const meta = parseJson(readFileSync(metaPath(copiesDir, id), 'utf8'));
    return meta && meta.id === id && typeof meta.path === 'string' && typeof meta.root === 'string' ? meta : null;
  } catch { return null; }
}

function writeMeta(copiesDir, meta) {
  mkdirSync(copiesDir, { recursive: true });
  const tmp = `${metaPath(copiesDir, meta.id)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(meta, null, 1)}\n`);
  renameSync(tmp, metaPath(copiesDir, meta.id));
}

const line = (text) => String(text ?? '').trim();
const firstLine = (error) => line(String(error?.stderr || error?.message || '').split('\n').find((l) => l.trim()) ?? '').slice(0, 300);

/**
 * Can `folder` have a separate copy? It must sit in a git repository that has at least one commit.
 * @returns {{ ok: true, root, prefix, head, branch, uncommitted: number } | { ok: false, code, why }}
 */
export function inspectSource(folder) {
  let root;
  try {
    root = line(git(folder, ['rev-parse', '--show-toplevel']));
  } catch (error) {
    if (error.code === 'unsafe-git-config') return { ok: false, code: 'copy_unsafe_repo', why: error.message };
    if (error.code === 'ENOENT' || /not found/i.test(String(error.message)) && !error.stderr) return { ok: false, code: 'copy_needs_git', why: 'A separate copy needs git, and git was not found on this computer.' };
    return { ok: false, code: 'copy_needs_git', why: 'A separate copy needs a folder that keeps its history with git, and this one does not. Work in the folder itself, or run `git init` and make a first commit in it.' };
  }
  root = realPathOf(root) ?? resolve(root);
  let head;
  try { head = line(git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])); } catch { head = ''; }
  if (!/^[0-9a-f]{40,64}$/.test(head)) return { ok: false, code: 'copy_needs_commit', why: 'A separate copy starts from the last saved state (commit) of the folder, and this folder has none yet. Make a first commit, or work in the folder itself.' };
  let prefix = '';
  try { prefix = line(git(folder, ['rev-parse', '--show-prefix'])).replace(/\/+$/, ''); } catch { prefix = ''; }
  let branch = null;
  try { branch = line(git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])) || null; } catch { branch = null; }
  let uncommitted = 0;
  try { uncommitted = git(root, ['status', '--porcelain', '-z', '--untracked-files=normal']).split('\0').filter(Boolean).length; } catch { uncommitted = 0; }
  return { ok: true, root, prefix, head, branch, uncommitted };
}

/** What the person should know before starting on a copy, in plain words. */
export function copyNotes(source) {
  const notes = ['A separate copy keeps your own files as they are. It is not a locked room: the agent can still reach other folders and the internet, within the approvals you chose.'];
  if (source.uncommitted) notes.push(`The copy starts from your last commit. ${source.uncommitted === 1 ? '1 file you changed since is' : `${source.uncommitted} files you changed since are`} not in it.`);
  notes.push('Files git ignores (installed dependencies, .env files, build output) are not in the copy.');
  return notes;
}

/**
 * Make the copy for session `id`: a worktree of the folder's repository at its current commit, on the new
 * branch cairn/<id>. Returns the description kept beside it.
 */
export function createCopy({ copiesDir, id, folder, now = () => new Date() }) {
  if (!COPY_ID.test(String(id))) throw new CopyError(400, 'invalid_copy', 'Not a copy id.');
  const source = inspectSource(folder);
  if (!source.ok) throw new CopyError(409, source.code, source.why);
  mkdirSync(copiesDir, { recursive: true });
  const path = join(realPathOf(copiesDir) ?? copiesDir, id);
  if (existsSync(path) || existsSync(metaPath(copiesDir, id))) throw new CopyError(409, 'copy_exists', `A copy named ${id} exists already.`);
  const branch = `cairn/${id}`;
  try {
    git(source.root, ['worktree', 'add', '--quiet', '-b', branch, '--', path, source.head], { timeout: 300_000 });
  } catch (error) {
    throw new CopyError(409, 'copy_failed', `Cairn could not make the separate copy: ${firstLine(error) || 'git refused'}. Nothing was changed in your folder.`);
  }
  const real = realPathOf(path) ?? path;
  const meta = {
    schema: 'cairn.workspace.copy/1', id, path: real, cwd: source.prefix ? join(real, source.prefix) : real,
    source: realPathOf(folder) ?? folder, root: source.root, prefix: source.prefix, base: source.head, fromBranch: source.branch,
    branch, createdAt: now().toISOString(), sessions: [id], brought: null,
  };
  writeMeta(copiesDir, meta);
  return meta;
}

export function getCopy(copiesDir, id) { return readMeta(copiesDir, id); }

/** Add or drop a session that works on a copy (a session started in another tool can share one). */
export function linkSession(copiesDir, id, sessionId, on = true) {
  const meta = readMeta(copiesDir, id);
  if (!meta) return null;
  const sessions = new Set(meta.sessions ?? []);
  if (on) sessions.add(sessionId); else sessions.delete(sessionId);
  meta.sessions = [...sessions];
  writeMeta(copiesDir, meta);
  return meta;
}

const refOf = (meta) => `refs/cairn/brought/${meta.id}`;
const IDENTITY = { GIT_AUTHOR_NAME: 'Cairn', GIT_AUTHOR_EMAIL: 'cairn@localhost', GIT_COMMITTER_NAME: 'Cairn', GIT_COMMITTER_EMAIL: 'cairn@localhost' };

/**
 * The copy's files right now as a git tree (commits, staged and unstaged changes, new files; never what git
 * ignores), written through a throwaway index so the copy's own index and files are left exactly as they are.
 */
function snapshotTree(meta) {
  const scratch = mkdtempSync(join(tmpdir(), 'cairn-copy-'));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, 'index') };
    // Start from a copy of the worktree's own index: git then re-reads only the files that changed, which
    // keeps this quick in a large project. Without one (or when it cannot be copied), start from HEAD.
    try {
      const own = line(git(meta.path, ['rev-parse', '--path-format=absolute', '--git-path', 'index']));
      copyFileSync(own, env.GIT_INDEX_FILE);
    } catch { git(meta.path, ['read-tree', 'HEAD'], { env }); }
    git(meta.path, ['add', '-A', '--', '.'], { env, timeout: 300_000 });
    return line(git(meta.path, ['write-tree'], { env }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const treeOf = (meta, commitish) => line(git(meta.root, ['rev-parse', '--verify', '--quiet', `${commitish}^{tree}`]));

function changedFiles(meta, from, to) {
  const out = git(meta.root, ['diff', '--no-renames', '--name-status', '-z', from, to]);
  const parts = out.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ change: parts[i] === 'A' ? 'added' : parts[i] === 'D' ? 'deleted' : 'changed', path: parts[i + 1] });
  return files;
}

/**
 * What the copy holds. `unrecovered` is the number of files whose latest state was not brought back to the
 * person's folder; `known: false` means Cairn could not tell (copy or repository moved, git failed), which
 * every caller must treat as "there may be work here".
 */
export function copyStatus(meta) {
  const base = { id: meta.id, path: meta.path, source: meta.source, branch: meta.branch, createdAt: meta.createdAt, sessions: meta.sessions ?? [], broughtAt: meta.brought?.at ?? null };
  if (!existsSync(meta.path)) return { ...base, exists: false, known: true, files: [], more: 0, changed: 0, unrecovered: 0 };
  try {
    const now = snapshotTree(meta);
    const start = treeOf(meta, meta.base);
    const kept = meta.brought?.tree ?? start;
    const all = changedFiles(meta, start, now);
    const pending = now === kept ? [] : changedFiles(meta, kept, now);
    return { ...base, exists: true, known: true, tree: now, files: pending.slice(0, MAX_COPY_FILES), more: Math.max(0, pending.length - MAX_COPY_FILES), changed: all.length, unrecovered: pending.length };
  } catch (error) {
    return { ...base, exists: true, known: false, why: firstLine(error) || 'git could not read the copy', files: [], more: 0, changed: 0, unrecovered: 0 };
  }
}

/** True when removing the copy would lose nothing. */
export const safeToRemove = (status) => !status.exists || (status.known && status.unrecovered === 0);

/**
 * Bring the copy's work back: the changes made on the copy since the last time (or since it was made) are
 * applied to the person's folder as ordinary uncommitted changes. All of them or nothing: when the folder
 * changed in the same places, git refuses, the folder is left untouched and the work stays on the copy.
 */
export function bringBack({ copiesDir, id, now = () => new Date() }) {
  const meta = readMeta(copiesDir, id);
  if (!meta) throw new CopyError(404, 'unknown_copy', 'This session has no separate copy.');
  const status = copyStatus(meta);
  if (!status.exists) throw new CopyError(409, 'copy_gone', 'The separate copy is no longer on this computer.');
  if (!status.known) throw new CopyError(409, 'copy_unreadable', `Cairn could not read the copy (${status.why}). Nothing was changed. The copy is at ${meta.path}.`);
  if (!status.unrecovered) return { brought: 0, files: [], status };
  const kept = meta.brought?.tree ?? treeOf(meta, meta.base);
  const patch = git(meta.root, ['diff', '--binary', '--full-index', '--no-renames', kept, status.tree], { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 });
  const apply = (extra) => git(meta.root, ['apply', '--whitespace=nowarn', ...extra, '-'], { input: patch, timeout: 300_000 });
  try { apply(['--check']); } catch (error) {
    throw new CopyError(409, 'copy_conflict', `Your folder changed in the same places since the copy was made, so the work does not fit as it is (${firstLine(error) || 'git refused'}). Nothing was changed in your folder, and the work is safe on the copy: ${meta.path} (branch ${meta.branch}).`);
  }
  try { apply([]); } catch (error) {
    throw new CopyError(500, 'copy_apply_failed', `Bringing the work back stopped part-way (${firstLine(error) || 'git failed'}). Check your folder with git status. The work is still whole on the copy: ${meta.path}.`);
  }
  // Remember what was brought, held by a ref so git never prunes it while the copy lives.
  try {
    const commit = line(git(meta.root, ['commit-tree', status.tree, '-p', meta.base, '-m', `Cairn: work brought back from ${meta.id}`], { env: IDENTITY }));
    git(meta.root, ['update-ref', refOf(meta), commit]);
  } catch { /* the tree id alone still answers "was this brought back" until git prunes it */ }
  meta.brought = { tree: status.tree, at: now().toISOString(), files: status.unrecovered };
  writeMeta(copiesDir, meta);
  return { brought: status.unrecovered, files: status.files, status: copyStatus(meta) };
}

/**
 * Remove a copy: its folder, its branch and its description. Refused with `copy_has_work` while it holds work
 * that was not brought back (or when Cairn cannot tell), unless `discard` is true: only a person's explicit
 * choice may pass that.
 */
export function removeCopy({ copiesDir, id, discard = false }) {
  const meta = readMeta(copiesDir, id);
  if (!meta) return { id, removed: false };
  const status = copyStatus(meta);
  if (!safeToRemove(status) && discard !== true) {
    const what = status.known ? `${status.unrecovered === 1 ? '1 file' : `${status.unrecovered} files`} changed on the copy ${status.unrecovered === 1 ? 'was' : 'were'} not brought back to your folder` : `Cairn could not check what the copy holds (${status.why})`;
    throw Object.assign(new CopyError(409, 'copy_has_work', `${what}. Bring the work back first, or confirm that it can be deleted.`), { unrecovered: status.unrecovered, known: status.known });
  }
  const home = realPathOf(copiesDir) ?? copiesDir;
  const inside = isInside(meta.path, home) && meta.path === join(home, meta.id);
  if (status.exists) {
    try { git(meta.root, ['worktree', 'remove', '--force', '--', meta.path]); } catch { /* the repository moved or the link broke: remove the folder itself below */ }
    if (existsSync(meta.path) && inside) rmSync(meta.path, { recursive: true, force: true, maxRetries: 3 });
  }
  try { git(meta.root, ['worktree', 'prune']); } catch { /* repository gone */ }
  try { git(meta.root, ['branch', '-D', '--', meta.branch]); } catch { /* gone already */ }
  try { git(meta.root, ['update-ref', '-d', refOf(meta)]); } catch { /* none */ }
  rmSync(metaPath(copiesDir, meta.id), { force: true });
  return { id, removed: true, discarded: !safeToRemove(status) };
}

/** Every copy on this computer, newest first, with what each one holds. */
export function listCopies(copiesDir) {
  let names = [];
  try { names = readdirSync(copiesDir).filter((name) => name.endsWith('.json')); } catch { return []; }
  return names.map((name) => readMeta(copiesDir, name.slice(0, -5))).filter(Boolean)
    .map((meta) => copyStatus(meta))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * Remove the copies nobody needs: those that hold nothing to lose and whose sessions are all gone or ended
 * (`isOpen(sessionId)` says which sessions still count). Copies with work that was not brought back stay.
 */
export function tidyCopies(copiesDir, { isOpen = () => false } = {}) {
  const removed = []; const kept = [];
  for (const status of listCopies(copiesDir)) {
    if (safeToRemove(status) && !status.sessions.some((sessionId) => isOpen(sessionId))) {
      try { removeCopy({ copiesDir, id: status.id }); removed.push(status.id); continue; } catch { /* listed as kept */ }
    }
    kept.push({ id: status.id, source: status.source, path: status.path, unrecovered: status.unrecovered, known: status.known });
  }
  return { removed, kept };
}

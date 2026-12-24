// Bringing work from a separate copy (copies.mjs) into the person's folder, and undoing it.
//
// A landing is one application of changes to the person's folder: everything a copy holds, some of its files,
// or files picked from several copies of the same folder (a comparison). It is all or nothing: git checks that
// everything fits before it writes, and nothing is committed.
//
// Files that run commands or steer a tool in the folder (tool settings, CI workflows, hooks, env files;
// `protectedPath`) and links are named first and need a yes, whichever copy they come from.
//
// Every landing keeps the exact change it made (~/.cairn/workspace/landings/<id>.patch, readable by the person
// only) so it can be undone, all or nothing too: when the same lines were changed since, git refuses and the
// folder stays as it is. Two rules keep "work that was not brought back is never deleted" true through an undo:
//   - an undone landing makes the files count as not brought back again, on the copy they came from;
//   - an undone landing whose copy is gone is the last place that work exists: it is never pruned, and it can
//     be put back.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';
import { visible } from '../../hub/ui/lib/visible-text.mjs';
import { changedFiles, CopyError, copyStatus, firstLine, getCopy, git, IDENTITY, line, MAX_COPY_FILES, refOf, treeOf, writeMeta } from './copies.mjs';

export const LANDING_ID = /^ld-[a-z0-9-]{4,40}$/;
export const KEEP_LANDINGS = 40;
/** A change larger than this is applied but cannot be undone from Cairn (said in the result, never silent). */
export const MAX_UNDO_BYTES = 64 * 1024 * 1024;

const recordPath = (dir, id) => join(dir, `${id}.json`);
const patchPath = (dir, id) => join(dir, `${id}.patch`);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function save(dir, record) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${recordPath(dir, record.id)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 1)}\n`, { mode: 0o600 });
  renameSync(tmp, recordPath(dir, record.id));
}

export function readLanding(dir, id) {
  if (!LANDING_ID.test(String(id))) return null;
  try {
    const record = parseJson(readFileSync(recordPath(dir, id), 'utf8'));
    return record && record.id === id && typeof record.root === 'string' && Array.isArray(record.parts) ? record : null;
  } catch { return null; }
}

/** Every landing kept, newest first. */
export function listLandings(dir) {
  let names = [];
  try { names = readdirSync(dir).filter((name) => name.endsWith('.json')); } catch { return []; }
  return names.map((name) => readLanding(dir, name.slice(0, -5))).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(b.id).localeCompare(String(a.id)));
}

/** What the screens need of a landing. */
export const landingView = (record) => (record ? { id: record.id, at: record.at, state: record.state, undoneAt: record.undoneAt ?? null, count: record.count, files: record.files, source: record.source, canUndo: record.state === 'landed' && record.kept, canPutBack: record.state === 'undone' && record.kept } : null);

/** The last landing made from a copy that is still kept, or null. */
export function lastLandingOf(dir, copyId) {
  return listLandings(dir).find((record) => record.parts.some((part) => part.copy === copyId)) ?? null;
}

function prune(dir, copiesDir) {
  for (const record of listLandings(dir).slice(KEEP_LANDINGS)) {
    // Undone and its copy gone: this change exists nowhere else.
    if (record.state === 'undone' && record.parts.some((part) => !getCopy(copiesDir, part.copy))) continue;
    rmSync(patchPath(dir, record.id), { force: true });
    rmSync(recordPath(dir, record.id), { force: true });
  }
}

/** `kept` with only the chosen files moved to their state on the copy, written through a throwaway index. */
function treeWith(meta, kept, files) {
  const scratch = mkdtempSync(join(tmpdir(), 'cairn-landing-'));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, 'index') };
    git(meta.root, ['read-tree', kept], { env });
    // Deletions first, so a file can take the place of a folder and the other way round.
    const rows = [...files].sort((a, b) => Number(b.change === 'deleted') - Number(a.change === 'deleted'))
      .map((file) => (file.change === 'deleted' ? `0 ${'0'.repeat(file.oid.length)}\t${file.path}\0` : `${file.mode} ${file.oid}\t${file.path}\0`));
    git(meta.root, ['update-index', '-z', '--index-info'], { env, input: rows.join('') });
    return line(git(meta.root, ['write-tree'], { env }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const applyPatch = (root, patch, extra) => git(root, ['apply', '--whitespace=nowarn', ...extra, '-'], { input: patch, timeout: 300_000 });

/** Remember what was brought, held by a ref (with what was brought before it) so git never prunes it while the copy lives. */
function markBrought(copiesDir, meta, brought) {
  try {
    if (brought) {
      let before = null;
      try { before = line(git(meta.root, ['rev-parse', '--verify', '--quiet', refOf(meta)])); } catch { before = null; }
      const commit = line(git(meta.root, ['commit-tree', brought.tree, '-p', meta.base, ...(before ? ['-p', before] : []), '-m', `Cairn: work brought back from ${meta.id}`], { env: IDENTITY }));
      git(meta.root, ['update-ref', refOf(meta), commit]);
    }
  } catch { /* the tree id alone still answers "was this brought back" until git prunes it */ }
  meta.brought = brought;
  writeMeta(copiesDir, meta);
}

/**
 * Bring work from one or more copies of the same folder into that folder, as ordinary uncommitted changes.
 * `parts`: [{ id: <copy>, paths: null (everything not brought back yet) | [<path from the repository root>] }].
 * `seen` (a tree id from copyStatus): what the person read. When the copy changed since, nothing is brought
 * (409 `copy_moved`), so what lands is always what was read.
 * A file can come from one copy only. Refused with `copy_needs_look` while the chosen files hold some that run
 * commands or steer a tool, or links, unless `confirm` is true: the person saw their names first.
 * @returns {{ brought: number, files: object[], landing: object|null, undoWhy: string|null, statuses: object[] }}
 */
export function land({ copiesDir, landingsDir, parts, confirm = false, now = () => new Date(), maxUndoBytes = MAX_UNDO_BYTES }) {
  const work = parts.map(({ id, paths = null, seen = null }) => {
    const meta = getCopy(copiesDir, id);
    if (!meta) throw new CopyError(404, 'unknown_copy', 'This session has no separate copy.');
    const status = copyStatus(meta);
    if (!status.exists) throw new CopyError(409, 'copy_gone', 'The separate copy is no longer on this computer.');
    if (!status.known) throw new CopyError(409, 'copy_unreadable', `Cairn could not read the copy (${status.why}). Nothing was changed. The copy is at ${meta.path}.`);
    if (seen !== null && seen !== status.tree) throw new CopyError(409, 'copy_moved', 'The work on the copy changed since you read it. Read the new version first; nothing was changed in your folder.');
    const kept = meta.brought?.tree ?? treeOf(meta, meta.base);
    const pending = status.tree === kept ? [] : changedFiles(meta, kept, status.tree, { objects: true });
    if (paths === null) return { meta, status, kept, files: pending, whole: true };
    const byPath = new Map(pending.map((file) => [file.path, file]));
    const missing = paths.find((path) => !byPath.has(path));
    if (missing !== undefined) throw new CopyError(409, 'not_on_copy', `${String(missing).slice(0, 200)} is not among the changes of that copy any more. Look at the result again; nothing was changed in your folder.`);
    return { meta, status, kept, files: [...new Set(paths)].map((path) => byPath.get(path)), whole: false };
  });
  if (new Set(work.map((w) => `${w.meta.root}\0${w.meta.source}`)).size > 1) throw new CopyError(400, 'copies_differ', 'These copies were made from different folders.');
  const taken = new Set();
  for (const { files } of work) for (const { path } of files) {
    if (taken.has(path)) throw new CopyError(400, 'file_twice', `${path} was picked from two results: choose one.`);
    taken.add(path);
  }
  const using = work.filter((w) => w.files.length);
  if (!using.length) return { brought: 0, files: [], landing: null, undoWhy: null, statuses: work.map((w) => w.status) };

  const care = using.flatMap(({ meta, files }) => files.filter((file) => file.care).map((file) => ({ path: file.path, at: meta.path })));
  if (care.length && confirm !== true) {
    const names = care.map((file) => file.path);
    const where = [...new Set(care.map((file) => file.at))];
    throw Object.assign(new CopyError(409, 'copy_needs_look', `${care.length === 1 ? '1 file' : `${care.length} files`} in this work can run commands or change how your tools behave once in your folder, or ${care.length === 1 ? 'is a link' : 'are links'}: ${names.slice(0, 8).map(visible).join(', ')}${names.length > 8 ? `, and ${care.length - 8} more` : ''}. Look at ${care.length === 1 ? 'it' : 'them'} on the copy (${where.join(', ')}), then confirm to bring ${work.every((w) => w.whole) ? 'everything' : 'your choice'} back. Nothing was changed in your folder.`), { care: names });
  }

  const { root, source } = using[0].meta;
  const safe = using.map((w) => w.meta.path).join(', ');
  let patch;
  try {
    for (const w of using) {
      w.tree = w.whole ? w.status.tree : treeWith(w.meta, w.kept, w.files);
      if (w.whole) continue;
      // A file in the place of a folder (or the other way round) takes the other away with it: only what was
      // chosen may change in the person's folder, so the ones it goes with are named instead.
      const chosen = new Set(w.files.map((file) => file.path));
      const along = changedFiles(w.meta, w.kept, w.tree).filter((file) => !chosen.has(file.path)).map((file) => file.path);
      if (along.length) throw Object.assign(new CopyError(409, 'copy_goes_together', `Your choice would also change ${along.slice(0, 5).map(visible).join(', ')}${along.length > 5 ? `, and ${along.length - 5} more` : ''}, because a file and a folder of the same name replace each other. Choose ${along.length === 1 ? 'that file' : 'those files'} too, or leave ${along.length === 1 ? 'both' : 'them all'} out. Nothing was changed in your folder.`), { along });
    }
    patch = Buffer.concat(using.map((w) => git(root, ['diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', w.kept, w.tree], { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 })));
  } catch (error) {
    if (error.code === 'copy_goes_together') throw error;
    throw new CopyError(409, 'copy_conflict', `These files cannot be brought without others they go with (${firstLine(error) || 'git refused'}). Nothing was changed in your folder, and the work is safe on the copy: ${safe}.`);
  }
  try { applyPatch(root, patch, ['--check']); } catch (error) {
    throw new CopyError(409, 'copy_conflict', `Your folder changed in the same places since the copy was made, so the work does not fit as it is (${firstLine(error) || 'git refused'}). Nothing was changed in your folder, and the work is safe on the copy: ${safe}.`);
  }

  // Kept before anything is written, so an undo never depends on what happens after.
  const id = `ld-${now().getTime().toString(36)}-${randomBytes(3).toString('hex')}`;
  const files = using.flatMap(({ meta, files: list }) => list.map(({ change, path }) => ({ change, path, copy: meta.id })));
  let undoWhy = null;
  if (patch.length > maxUndoBytes) undoWhy = 'This change is too large for Cairn to keep, so it cannot be undone from here. Your folder\'s own history (git) still can.';
  else {
    try {
      mkdirSync(landingsDir, { recursive: true, mode: 0o700 });
      writeFileSync(patchPath(landingsDir, id), patch, { mode: 0o600, flag: 'wx' });
    } catch { undoWhy = 'Cairn could not keep what it needs to undo this (its folder cannot be written).'; }
  }
  try { applyPatch(root, patch, []); } catch (error) {
    throw new CopyError(500, 'copy_apply_failed', `Bringing the work back stopped part-way (${firstLine(error) || 'git failed'}). Check your folder with git status. The work is still whole on the copy: ${safe}.`);
  }
  const at = now().toISOString();
  const record = { schema: 'cairn.workspace.landing/1', id, at, root, source, state: 'landed', kept: undoWhy === null, sha256: digest(patch), count: files.length, files: files.slice(0, MAX_COPY_FILES), parts: [] };
  for (const { meta, tree, files: list } of using) {
    const before = meta.brought ?? null;
    const brought = { tree, at, files: list.length, landing: id };
    markBrought(copiesDir, meta, brought);
    record.parts.push({ copy: meta.id, before, after: brought });
  }
  if (undoWhy === null) {
    try { save(landingsDir, record); } catch { undoWhy = 'Cairn could not keep what it needs to undo this (its folder cannot be written).'; }
  }
  try { prune(landingsDir, copiesDir); } catch { /* next time */ }
  return { brought: files.length, files: using.flatMap(({ meta, files: list }) => list.map(({ mode, oid, ...file }) => ({ ...file, copy: meta.id }))), landing: undoWhy === null ? landingView(record) : null, undoWhy, statuses: work.map((w) => copyStatus(getCopy(copiesDir, w.meta.id) ?? w.meta)) };
}

/** Bring what a copy holds back to its folder: everything, or the files in `paths`. */
export function bringBack({ copiesDir, landingsDir, id, paths = null, seen = null, confirm = false, now = () => new Date() }) {
  const { statuses, ...result } = land({ copiesDir, landingsDir, parts: [{ id, paths, seen }], confirm, now });
  return { ...result, status: statuses[0] };
}

/** The kept change, or null when it is gone or too large. Size and content come from the same opened file. */
function readPatch(path) {
  let file = null;
  try {
    file = openSync(path, 'r');
    return fstatSync(file).size > MAX_UNDO_BYTES ? null : readFileSync(file);
  } catch { return null; } finally { if (file !== null) closeSync(file); }
}

function open(landingsDir, id, state) {
  const record = readLanding(landingsDir, id);
  if (!record) throw new CopyError(404, 'unknown_landing', 'Cairn no longer keeps that change, so it cannot be undone from here.');
  if (record.state !== state) throw new CopyError(409, 'landing_state', state === 'landed' ? 'That change was undone already.' : 'That change is in your folder already.');
  if (!existsSync(record.root)) throw new CopyError(409, 'landing_folder_gone', `The folder is no longer at ${record.root}.`);
  const patch = record.kept ? readPatch(patchPath(landingsDir, id)) : null;
  if (!patch) throw new CopyError(409, 'landing_lost', 'Cairn no longer has the exact change, so it cannot be undone from here.');
  // Only the exact change Cairn made is ever applied to the folder again.
  if (digest(patch) !== record.sha256) throw new CopyError(409, 'landing_lost', 'The change Cairn kept is not the one it made (its file was modified), so it cannot be undone from here. Nothing was changed.');
  return { record, patch };
}

const sameBrought = (a, b) => (a?.tree ?? null) === (b?.tree ?? null) && (a?.landing ?? null) === (b?.landing ?? null);

/**
 * Take a landing back out of the person's folder: exactly those changes, nothing else. All or nothing; refused
 * when the same lines changed since. The work then counts as not brought back on its copy again.
 */
export function undoLanding({ copiesDir, landingsDir, id, now = () => new Date() }) {
  const { record, patch } = open(landingsDir, id, 'landed');
  const copies = record.parts.map((part) => ({ part, meta: getCopy(copiesDir, part.copy) }));
  // More was brought from the same copy since: undoing this one first would lose track of the later part.
  if (copies.some(({ part, meta }) => meta && !sameBrought(meta.brought, part.after))) throw new CopyError(409, 'landing_not_last', 'More work was brought from the same copy after this. Undo the latest one first.');
  try { applyPatch(record.root, patch, ['-R', '--check']); } catch (error) {
    throw new CopyError(409, 'undo_conflict', `Some of these files changed since they were brought to your folder, so Cairn cannot take them back cleanly (${firstLine(error) || 'git refused'}). Nothing was changed.`);
  }
  // Marked first: if this stops half-way, the work counts as not brought back, never as safe to delete.
  for (const { part, meta } of copies) if (meta) markBrought(copiesDir, meta, part.before);
  try { applyPatch(record.root, patch, ['-R']); } catch (error) {
    throw new CopyError(500, 'undo_failed', `Undoing stopped part-way (${firstLine(error) || 'git failed'}). Check your folder with git status. The change itself is kept at ${patchPath(landingsDir, id)}.`);
  }
  Object.assign(record, { state: 'undone', undoneAt: now().toISOString() });
  save(landingsDir, record);
  return landingView(record);
}

/** Put an undone landing back in the folder: the same change, also when its copy was removed since. */
export function putBackLanding({ copiesDir, landingsDir, id }) {
  const { record, patch } = open(landingsDir, id, 'undone');
  const copies = record.parts.map((part) => ({ part, meta: getCopy(copiesDir, part.copy) }));
  if (copies.some(({ part, meta }) => meta && !sameBrought(meta.brought, part.before))) throw new CopyError(409, 'landing_not_last', 'Other work was brought from the same copy since. Bring the rest back from the copy instead.');
  try { applyPatch(record.root, patch, ['--check']); } catch (error) {
    throw new CopyError(409, 'copy_conflict', `Your folder changed in the same places since, so the work does not fit as it is (${firstLine(error) || 'git refused'}). Nothing was changed in your folder.`);
  }
  try { applyPatch(record.root, patch, []); } catch (error) {
    throw new CopyError(500, 'copy_apply_failed', `Putting the work back stopped part-way (${firstLine(error) || 'git failed'}). Check your folder with git status.`);
  }
  for (const { part, meta } of copies) if (meta) markBrought(copiesDir, meta, part.after);
  Object.assign(record, { state: 'landed', undoneAt: null });
  save(landingsDir, record);
  return landingView(record);
}

// Bring two diverged histories of one brain together, note by note, without a terminal.
//
// Git alone stops on the most ordinary case (two people wrote the same day: log.md, the journal, `updated:`),
// and writes conflict markers into notes. Here Cairn compares the three versions itself (the last common one,
// this computer's, the remote's), merges each file both sides changed (merge-note.mjs, merge-json.mjs,
// merge-text.mjs), and builds the merge commit in git's object store. The brain folder is touched only by the
// last step, a fast-forward to that commit: git refuses it when a file changed meanwhile, and any failure
// before it leaves the brain exactly as it was.
//
// What happens to a file:
//   changed on one side            that side's version
//   changed on both                merged; a file that cannot be merged (a picture, broken JSON) keeps the
//                                  shared version at its path and this computer's beside it, as a copy
//   deleted on one, edited on one  the edited file stays
//   renamed on one, edited on one  the edit goes to the renamed file
//   created on both, same path     a journal or the same note: merged; two different notes: both kept
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { mergeJson } from './merge-json.mjs';
import { mergeNote } from './merge-note.mjs';
import { joinText, mergeLines, mergeUnion, sharedLines, splitText } from './merge-text.mjs';
import { withBrainWriteLock } from './write.mjs';
import { portableStem } from '../security/real-path.mjs';
import { git as safeGit } from '../security/git.mjs';

const UNION_FILES = new Set(['log.md', '.gitignore', '.gitattributes']);
const JSON_FILES = new Set(['.json', '.canvas']);
const REGULAR = /^100(?:644|755)$/;
const NOBODY = '0'.repeat(40);

const cannot = (reason) => Object.assign(new Error(reason), { code: 'merge_refused' });
// Two names that are one file on Windows and macOS.
const fold = (path) => path.normalize('NFC').toLowerCase();

/** Parse `git diff-tree -r -M --raw -z`: [{ from, path, mode, oid, op }] (`from`: the path before). */
export function parseRawDiff(raw) {
  const parts = String(raw).split('\0');
  const out = [];
  for (let index = 0; index < parts.length; index += 1) {
    const found = parts[index].match(/^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*$/);
    if (!found) continue;
    const [, mode, oid, op] = found;
    const from = parts[++index];
    const path = op === 'R' || op === 'C' ? parts[++index] : from;
    out.push({ from: op === 'A' || op === 'C' ? null : from, path, mode, oid, op });
  }
  return out;
}

function isText(buffer) {
  return !buffer.includes(0) && Buffer.from(buffer.toString('utf8')).equals(buffer);
}

const sameNote = (path, ours, theirs) => {
  const [our, their] = [ours, theirs].map((text) => parseNote(text));
  if (!our.hasFm || !their.hasFm) return true;
  if (our.props.id && our.props.id === their.props.id) return true;
  // One journal per day: written apart on two computers, it is still that day's journal (a handoff has no Log).
  return [our, their].every((note) => note.props.type === 'daily' && /^## Log\s*$/m.test(note.body)) && /^\d{4}-\d{2}-\d{2}/.test(basename(path));
};

/**
 * One file both sides changed: { text, conflicts?, clashes? }, or null when both versions must be kept as
 * two files. `base` is null when both created it.
 */
export function mergeFile(path, base, ours, theirs, options = {}) {
  const buffers = [base, ours, theirs].filter((value) => value !== null);
  if (!buffers.every(isText)) return null;
  const [from, our, their] = [base, ours, theirs].map((value) => (value === null ? null : value.toString('utf8')));
  const name = basename(path).toLowerCase();
  if (UNION_FILES.has(name) || name.endsWith('.gitignore')) {
    const lines = [our, their].map((text) => splitText(text).lines);
    const format = splitText(their);
    return { text: joinText(mergeUnion(from === null ? sharedLines(...lines) : splitText(from).lines, ...lines), { ...format, end: true }) };
  }
  const type = extname(name);
  if (type === '.md') return from === null && !sameNote(path, our, their) ? null : mergeNote(from, our, their, options);
  if (JSON_FILES.has(type)) return mergeJson(from, our, their);
  const lines = [our, their].map((text) => splitText(text).lines);
  const merged = mergeLines(from === null ? sharedLines(...lines) : splitText(from).lines, ...lines);
  // Another text file (a script, a style sheet) has no place to keep a second version: keep both files.
  return merged.conflicts.length ? null : { text: joinText(merged.lines, splitText(their)) };
}

function lines(git, path, args, options) {
  return String(git(path, args, options)).split('\0').filter(Boolean);
}

function changesOf(git, path, base, commit) {
  const list = parseRawDiff(git(path, ['diff-tree', '-r', '-z', '-M', '-l2000', '--raw', '--no-abbrev', '--no-ext-diff', base, commit]));
  return { list, byFrom: new Map(list.filter((change) => change.from !== null).map((change) => [change.from, change])) };
}

/**
 * The merge of `theirs` (a commit or ref) into the current branch, as a commit in the object store:
 *   { commit, ours, theirs, files, merged: [path], conflicts: [{ path, count }], clashes: [{ path, keys }],
 *     copies: [{ path, copy }], kept: [path] }
 * Nothing in the brain folder or on the branch changes. `kept` lists files deleted on one side and edited on
 * the other. Throws (code merge_refused) when the histories cannot be merged here.
 */
export function buildMerge(path, theirsRef, { git = safeGit, subject = null } = {}) {
  const one = (args, options) => String(git(path, args, options)).trim();
  const ours = one(['rev-parse', '--verify', 'HEAD^{commit}']);
  const theirs = one(['rev-parse', '--verify', '--end-of-options', `${theirsRef}^{commit}`]);
  let base;
  try { base = one(['merge-base', ours, theirs]); } catch { throw cannot('the two histories have nothing in common (two brains made apart): merge them in a terminal'); }

  const mine = changesOf(git, path, base, ours);
  const other = changesOf(git, path, base, theirs);
  const result = { ours, theirs, merged: [], conflicts: [], clashes: [], copies: [], kept: [] };
  const edits = new Map(); // path -> { mode, oid } or null (removed), applied over this computer's tree
  const oursNew = new Map(mine.list.filter((change) => change.op !== 'D' && change.path !== change.from).map((change) => [fold(change.path), change]));
  // One result per path: two moves that meet on one name are left to a person, never written over each other.
  const put = (file, value) => {
    if (edits.get(file)) throw cannot(`${file} was created and moved at the same time on both sides: merge this brain in a terminal`);
    edits.set(file, value);
  };
  const drop = (file) => { if (!edits.get(file)) edits.set(file, null); };
  const [oursFiles, theirsFiles] = [ours, theirs].map((commit) => lines(git, path, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit]));
  const taken = new Set([...oursFiles, ...theirsFiles].map(fold));

  // Files are read and written through git's own filters, so a git-crypt brain merges its notes in clear and
  // stores them encrypted.
  const read = (commit, file) => git(path, ['cat-file', '--filters', `${commit}:${file}`], { encoding: 'buffer' });
  const write = (file, text) => one(['hash-object', '-w', '--stdin', `--path=${file}`], { input: Buffer.from(text) });
  const author = (file) => {
    const [name = '', day = ''] = one(['log', '-1', '--format=%an%x09%ad', '--date=short', ours, '--', file]).split('\t');
    return { who: name.replace(/[\p{Cc}\p{Cf}<>[\]`*_#|]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'the other computer', day };
  };
  const copyName = (file, who) => {
    const type = extname(file);
    const stem = file.slice(0, file.length - type.length);
    const label = portableStem(who.replace(/[\\/:*?"<>|.]/g, ' ').replace(/\s+/g, ' ').trim()) ?? 'copy';
    for (let n = 1; ; n += 1) {
      const name = `${stem} (${label}${n > 1 ? ` ${n}` : ''})${type}`;
      if (!taken.has(fold(name))) { taken.add(fold(name)); return name; }
    }
  };

  // Both sides hold their own version of a file: `target` gets the merge.
  const both = (target, from, our, their) => {
    if (our.oid === their.oid) { put(target, { mode: their.mode, oid: their.oid }); return; }
    if (!REGULAR.test(our.mode) || !REGULAR.test(their.mode)) throw cannot(`${target} is a link or a repository of its own, changed on both sides: merge this brain in a terminal`);
    const { who, day } = author(our.path);
    const merged = mergeFile(target, from && read(base, from), read(ours, our.path), read(theirs, their.path), { who, day });
    if (!merged) {
      const copy = copyName(target, who);
      put(target, { mode: their.mode, oid: their.oid });
      put(copy, { mode: our.mode, oid: our.oid });
      result.copies.push({ path: target, copy });
      return;
    }
    put(target, { mode: their.mode, oid: write(target, merged.text) });
    result.merged.push(target);
    if (merged.conflicts) result.conflicts.push({ path: target, count: merged.conflicts });
    if (merged.clashes?.length) result.clashes.push({ path: target, keys: merged.clashes });
  };

  // The remote brings a file to `their.path`, where this computer may have put one of its own.
  const place = (their) => {
    const mineHere = oursNew.get(fold(their.path));
    if (!mineHere) { put(their.path, { mode: their.mode, oid: their.oid }); return; }
    if (mineHere.path !== their.path) drop(mineHere.path);
    both(their.path, null, mineHere, their);
  };

  for (const their of other.list) {
    if (their.from === null) { place(their); continue; }
    const our = mine.byFrom.get(their.from);
    const baseOid = one(['rev-parse', `${base}:${their.from}`]);
    if (!our) {
      if (their.path !== their.from || their.op === 'D') drop(their.from);
      if (their.op === 'D') continue;
      if (their.path === their.from) put(their.path, { mode: their.mode, oid: their.oid });
      else place(their);
      continue;
    }
    if (their.op === 'D' || our.op === 'D') {
      if (their.op === our.op) continue;
      const alive = their.op === 'D' ? our : their;
      // Only moved on one side and deleted on the other: deleted. Edited: the edit is kept.
      if (alive.oid === baseOid) { if (alive === our) drop(our.path); continue; }
      if (alive === their) place(their);
      result.kept.push(alive.path);
      continue;
    }
    const target = their.path === their.from ? our.path : their.path;
    if (our.path !== target) drop(our.path);
    const mineThere = target === our.path ? null : oursNew.get(fold(target));
    if (mineThere && mineThere !== our) throw cannot(`${target} was created here and moved there at the same time: merge this brain in a terminal`);
    if (our.oid === baseOid) put(target, { mode: their.mode, oid: their.oid });
    else if (their.oid === baseOid) put(target, { mode: our.mode, oid: our.oid });
    else both(target, their.from, our, their);
  }

  // git would silently replace a file by a folder of the same name (or the reverse) in the index.
  const final = new Set(oursFiles);
  for (const [file, value] of edits) { if (value) final.add(file); else final.delete(file); }
  for (const file of final) {
    for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
      if (final.has(file.slice(0, end))) throw cannot(`${file.slice(0, end)} is a file on one side and has the name of a folder on the other: rename one of them, or merge this brain in a terminal`);
    }
  }

  // A temporary index next to the real one: the folder and its index are not read or written.
  const index = join(one(['rev-parse', '--absolute-git-dir']), `cairn-merge-${process.pid}-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    git(path, ['read-tree', ours], { env });
    const entry = ([file, value]) => (value ? `${value.mode} ${value.oid}\t${file}\0` : `0 ${NOBODY}\t${file}\0`);
    const list = [...edits].sort(([, a], [, b]) => Number(Boolean(a)) - Number(Boolean(b))); // removals first
    if (list.length) git(path, ['update-index', '-z', '--index-info'], { env, input: list.map(entry).join('') });
    const tree = one(['write-tree'], { env });
    result.files = list.length;
    const settle = result.conflicts.length ? `\n\nTo settle (## Conflict section):\n${result.conflicts.map((item) => `- ${item.path}`).join('\n')}` : '';
    const clash = result.clashes.length ? `\n\nSet to two values, the shared one kept:\n${result.clashes.map((item) => `- ${item.path}: ${item.keys.join(', ')}`).join('\n')}` : '';
    result.commit = one(['commit-tree', tree, '-p', ours, '-p', theirs, '-F', '-'], { input: `${subject ?? 'Merge the shared version of this brain'}${settle}${clash}\n\nMerged-by: Cairn\n` });
  } finally {
    for (const file of [index, `${index}.lock`]) rmSync(file, { force: true });
  }
  return result;
}

/**
 * Merge `theirs` into the brain folder: buildMerge, then a fast-forward to the merge commit. `before` is the
 * commit the brain was at: it stays the merge's first parent, so the version before is never out of reach.
 */
export function mergeBrain(path, theirsRef = '@{upstream}', { git = safeGit, subject = null } = {}) {
  const run = () => {
    const merge = buildMerge(path, theirsRef, { git, subject });
    git(path, ['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', merge.commit]);
    return { ...merge, before: merge.ours };
  };
  // Cairn's own writes wait (and a brain made by a newer Cairn is refused). A folder without _brain has no lock.
  return existsSync(join(path, '_brain')) ? withBrainWriteLock(path, run) : run();
}

// A brain's git state, and saving it to (or bringing it from) its remote: what `cairn brain sync`
// and the hub's "Your brains" list show and do. Reading the state never touches the network; a
// fetch, a pull or a push happens only when the person asks for it.
//
// A push is checked first and refused (fail closed) when it would send something it should not:
// a secret in a changed file or in a commit not pushed yet, a key or .env file, a privacy-red note
// from a brain that is not encrypted, or when the brain is not one the person may push (a read-only
// clone Cairn made, a foreign brain). Nothing is committed before every check passes.
//
// Someone else pushed meanwhile: a pull, or a push, brings both versions together note by note
// (merge-brain.mjs) instead of stopping. A foreign brain or a read-only one is never merged.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PRIVATE_NOTE_RULES } from './cards.mjs';
import { parseNote } from './frontmatter.mjs';
import { isRed } from './labels.mjs';
import { mergeBrain } from './merge-brain.mjs';
import { emptyGitConfig, git as safeGit, gitAsync } from '../security/git.mjs';
import { scanText } from '../security/scan.mjs';

const MAX_LISTED = 200;
const MAX_SCANNED_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE = 200;

// Every git command goes through core/security/git.mjs (absolute git, no hooks, the repository's own
// config checked first). A credential manager (the person's own sign-in) still works; no terminal prompt.
const runGit = (cwd, args, options = {}) => safeGit(cwd, args, { timeout: 120_000, maxBuffer: 32 * 1024 * 1024, ...options });

const trimmed = (git) => (cwd, args, options) => String(git(cwd, args, options)).replace(/\s+$/, '');

/** The last line git wrote, without any login a URL may carry. */
export function gitError(error) {
  // Git's own last line is only "Aborting": what matters is which files it refused to replace.
  const files = [...String(error?.stderr ?? '').matchAll(/would be overwritten by merge:\n((?:\t.*\n?)+)/g)].flatMap((match) => match[1].split('\n').map((line) => line.trim()).filter(Boolean));
  if (files.length) return `${files.length === 1 ? 'your file' : 'your files'} would be overwritten by what comes in, so nothing changed: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''} (rename or save yours first)`;
  const text = String(error?.stderr || error?.message || error).trim().split('\n').filter(Boolean).at(-1) ?? 'git failed';
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1');
}

/** A remote URL without the user:password@ part (an ssh `git@host:path` login is not a secret and stays). */
export function redactUrl(url) {
  return typeof url === 'string' ? url.replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s]+@/, '$1') : url;
}

const OPS = { '?': 'add', A: 'add', M: 'modify', T: 'modify', D: 'delete', R: 'rename', C: 'add', U: 'conflict' };

/** Parse `git status --porcelain=v1 -z`: [{ path, from?, op, staged }]. */
export function parseStatus(raw) {
  const parts = String(raw).split('\0');
  const changes = [];
  for (let index = 0; index < parts.length; index += 1) {
    const entry = parts[index];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const path = entry.slice(3);
    const conflict = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
    const code = conflict ? 'U' : x === '?' ? '?' : (x !== ' ' ? x : y);
    const change = { path, op: OPS[code] ?? 'modify' };
    if (x === 'R' || x === 'C') change.from = parts[++index];
    changes.push(change);
  }
  return changes;
}

function optional(fn) {
  try { return fn(); } catch { return null; }
}

/**
 * The git state of a brain folder, local only (no fetch):
 *   { isRepo, branch, detached, remoteName, remote, upstream, ahead, behind, changes[], changeCount,
 *     truncated, conflicts, lastCommit, upstreamCommit, unpushed[], fetchedAt }
 * `upstreamCommit.date` is when the newest commit the remote has (as last fetched) was made: the
 * closest local answer to "when did this brain last reach its backup".
 *
 * Written as steps that each ask for one git command, so the same logic runs synchronously
 * (`brainGitState`, the CLI and a push or pull) and without blocking the hub (`brainGitStateAsync`).
 * Four git commands for a clean brain (six when it has an upstream it is ahead of): each one is a new
 * process, and on Windows a process costs tens of milliseconds, so the hub's brain list with dozens of
 * brains used to spend seconds here (stress test: scripts/hub-stress.mjs).
 */
function* gitStateSteps(path) {
  if (!path || !existsSync(path)) return { isRepo: false, reason: 'folder not found' };
  let top;
  let gitDir;
  let prefix;
  try {
    [top, gitDir, prefix = ''] = String(yield ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--show-prefix']).split(/\r?\n/);
  } catch (error) {
    // A repository whose own config names a program for git to run is not touched at all.
    if (error?.code === 'unsafe-git-config') return { isRepo: false, unsafe: error.keys, reason: error.message };
    return { isRepo: false };
  }
  // A folder inside another repository is not a brain repository of its own: Cairn never commits or pushes
  // for it (a push would carry the outer repository). It is still versioned by that repository, so its state
  // is read, local only and limited to this folder, and offered as `enclosing`: the Backup tab tells the truth.
  const real = (p) => { try { return realpathSync.native(resolve(p)).toLowerCase(); } catch { return resolve(p).toLowerCase(); } };
  if (real(top) !== real(path)) {
    const { isRepo, ...enclosing } = yield* readRepository(gitDir, { prefix });
    return { isRepo: false, reason: INSIDE_REPOSITORY, top, enclosing: { name: top.split(/[\\/]/).filter(Boolean).at(-1) ?? top, top, ...enclosing } };
  }
  return yield* readRepository(gitDir);
}

/** The reason a brain folder that sits inside a repository carries (state.reason). */
export const INSIDE_REPOSITORY = 'inside another git repository';

/**
 * The state of the repository git sits in. With `prefix` (the folder's path inside a bigger repository,
 * `brain/`), everything is limited to that folder: its changes (named relative to it), the commits that touch
 * it, its last commit; `repoAhead`/`repoBehind` keep the whole repository's counts.
 */
function* readRepository(gitDir, { prefix = null } = {}) {
  const scoped = prefix !== null;
  const only = scoped ? ['--', '.'] : [];
  const relative = (file) => (scoped && prefix && typeof file === 'string' && file.startsWith(prefix) ? file.slice(prefix.length) : file);
  // One status call gives the branch, its upstream, ahead/behind and the changes (`## branch...upstream [ahead 1, behind 2]`).
  let raw = '';
  try { raw = String(yield { raw: true, args: ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', ...only] }); } catch { raw = ''; }
  const [head = '', ...rest] = raw.split('\0');
  const header = head.startsWith('## ') ? parseBranchHeader(head.slice(3)) : { branch: null, upstream: null, ahead: null, behind: null };
  const all = parseStatus(head.startsWith('## ') ? rest.join('\0') : raw)
    .map((change) => (scoped ? { ...change, path: relative(change.path), ...(change.from ? { from: relative(change.from) } : {}) } : change));
  let remoteUrls = {};
  try {
    for (const line of String(yield ['config', '--get-regexp', '^remote\\..*\\.url$']).split(/\r?\n/)) {
      const match = /^remote\.(.+)\.url\s+(.*)$/.exec(line.trim());
      if (match) remoteUrls[match[1]] = match[2];
    }
  } catch { remoteUrls = {}; }
  const remotes = Object.keys(remoteUrls);
  const { branch, upstream } = header;
  const remoteName = upstream ? upstream.split('/')[0] : remotes.includes('origin') ? 'origin' : remotes[0] ?? null;
  const remote = remoteName ? redactUrl(remoteUrls[remoteName] ?? null) : null;
  const repoAhead = upstream ? header.ahead ?? 0 : null;
  const repoBehind = upstream ? header.behind ?? 0 : null;
  let ahead = repoAhead;
  let behind = repoBehind;
  if (scoped && upstream) {
    // Only the commits that touch this folder count: the rest of the repository is not this brain's.
    for (const [which, range] of [['ahead', `${upstream}..HEAD`], ['behind', `HEAD..${upstream}`]]) {
      let count = which === 'ahead' ? repoAhead : repoBehind;
      try { count = Number(yield ['rev-list', '--count', range, '--', '.']) || 0; } catch { /* keeps the whole repository's count */ }
      if (which === 'ahead') ahead = count; else behind = count;
    }
  }
  const commit = function* (ref) {
    let line;
    try { line = yield ['log', '-1', '--format=%H%x09%cI%x09%s', ref, '--', ...(scoped ? ['.'] : [])]; } catch { return null; }
    if (!line) return null;
    const [hash, date, ...subject] = String(line).split('\t');
    return { hash, date, subject: subject.join('\t') };
  };
  const lastCommit = yield* commit('HEAD');
  const upstreamCommit = upstream ? yield* commit(upstream) : null;
  let unpushed = [];
  if (upstream && ahead) {
    try {
      unpushed = String(yield ['log', '--format=%h%x09%s', '-n', '20', `${upstream}..HEAD`, ...only]).split('\n').filter(Boolean)
        .map((line) => { const [id, ...subject] = line.split('\t'); return { id, subject: subject.join('\t') }; });
    } catch { unpushed = []; }
  }
  const fetchedAt = gitDir && existsSync(join(gitDir, 'FETCH_HEAD')) ? statSync(join(gitDir, 'FETCH_HEAD')).mtime.toISOString() : null;
  return {
    isRepo: true,
    branch,
    detached: !branch,
    remoteName,
    remote,
    hasRemote: Boolean(remoteName),
    upstream,
    ahead,
    behind,
    changes: all.slice(0, MAX_LISTED),
    changeCount: all.length,
    truncated: all.length > MAX_LISTED,
    conflicts: all.filter((change) => change.op === 'conflict').length,
    lastCommit,
    upstreamCommit,
    unpushed,
    fetchedAt,
    ...(scoped ? { repoAhead, repoBehind } : {}),
  };
}

/**
 * `git status --branch` header without its "## ": `main`, `main...origin/main [ahead 1, behind 2]`,
 * `No commits yet on main`, `HEAD (no branch)`, `main...origin/main [gone]` (the upstream was deleted:
 * read as no upstream, like `rev-parse @{upstream}` failing).
 */
export function parseBranchHeader(text) {
  const line = String(text).trim();
  if (/^HEAD \(no branch\)/.test(line)) return { branch: null, upstream: null, ahead: null, behind: null };
  const unborn = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(line);
  if (unborn) return { branch: unborn[1].split('...')[0], upstream: null, ahead: null, behind: null };
  const match = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(line);
  if (!match) return { branch: null, upstream: null, ahead: null, behind: null };
  const [, branch, upstream = null, flags = ''] = match;
  if (/\bgone\b/.test(flags)) return { branch, upstream: null, ahead: null, behind: null };
  const count = (word) => { const m = new RegExp(`${word} (\\d+)`).exec(flags); return m ? Number(m[1]) : 0; };
  return { branch, upstream, ahead: upstream ? count('ahead') : null, behind: upstream ? count('behind') : null };
}

// Each step yields git arguments (trimmed output) or { raw: true, args } (output as is, for -z).
const stepArgs = (step) => (Array.isArray(step) ? { args: step, raw: false } : step);

export function brainGitState(path, { git = runGit } = {}) {
  const steps = gitStateSteps(path);
  let next = steps.next();
  while (!next.done) {
    const { args, raw } = stepArgs(next.value);
    let output;
    try {
      output = String(git(path, args));
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(raw ? output : output.replace(/\s+$/, ''));
  }
  return next.value;
}

const runGitAsync = (cwd, args) => gitAsync(cwd, args, { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });

/** Same as brainGitState, with git run as child processes the caller awaits: the event loop keeps going meanwhile. */
export async function brainGitStateAsync(path, { git = runGitAsync } = {}) {
  const steps = gitStateSteps(path);
  let next = steps.next();
  while (!next.done) {
    const { args, raw } = stepArgs(next.value);
    let output;
    try {
      output = String(await git(path, args));
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(raw ? output : output.replace(/\s+$/, ''));
  }
  return next.value;
}

/**
 * One word for the state, for a badge: clean, changes, ahead, behind, diverged, no-remote, no-upstream, not-repo.
 * A folder inside a repository is read through that repository, limited to the folder (state.enclosing).
 */
export function syncSummary(state) {
  if (!state?.isRepo && !state?.enclosing) return 'not-repo';
  if (!state.isRepo) state = state.enclosing;
  if (!state.hasRemote) return 'no-remote';
  if (state.changeCount) return 'changes';
  if (!state.upstream) return 'no-upstream';
  if (state.ahead && state.behind) return 'diverged';
  if (state.behind) return 'behind';
  if (state.ahead) return 'ahead';
  return 'clean';
}

// Files that should never leave the computer, whatever they hold.
const RISKY_FILE = /(^|\/)(\.env(\..+)?|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|kdbx|age)|credentials(\..+)?\.json|secrets?\.(json|ya?ml|env))$/i;
const ENCRYPTED_FILE = /\.sops\.(json|ya?ml|env)$/i;

/** A key, .env or credentials file that must not enter a brain's history (sops-encrypted files excepted). */
export function isRiskyFile(file) {
  return RISKY_FILE.test(file) && !ENCRYPTED_FILE.test(file);
}

/** Why git cannot save this brain folder, as a sentence: part of a bigger repository, or no repository at all. */
export function notRepoReason(state) {
  if (state?.enclosing) return `this brain folder is part of the repository ${state.enclosing.name}: Cairn does not commit or push part of a repository, so save it with that repository's own commit and push`;
  return 'this brain folder is not a git repository';
}

/** Is the brain one the person may push from Cairn? { ok, reason } */
export function pushAllowed(brain) {
  if (!brain) return { ok: false, reason: 'unknown brain' };
  if (brain.kind === 'pack' && brain.managed) return { ok: false, reason: `this brain comes with the pack ${brain.pack ?? 'it belongs to'}: it is saved with that pack's own repository, never pushed from here` };
  if (brain.managed) return { ok: false, reason: 'Cairn cloned this brain read-only; it is updated from its repository, never pushed from here' };
  if (brain.format === 'foreign') return { ok: false, reason: 'a foreign brain is read-only in Cairn' };
  if (brain.url && !brain.path) return { ok: false, reason: 'a remote brain has no local folder' };
  if (!brain.own && brain.kind !== 'own' && brain.access !== 'write') return { ok: false, reason: `this ${brain.kind} brain is registered read-only; push it from its own folder` };
  return { ok: true, reason: null };
}

function changedSinceUpstream(path, upstream, git) {
  if (!upstream) return [];
  const raw = optional(() => git(path, ['diff', '--name-only', '-z', '--diff-filter=ACMRT', `${upstream}..HEAD`])) ?? '';
  return String(raw).split('\0').filter(Boolean);
}

function allCommittedFiles(path, git) {
  const raw = optional(() => git(path, ['ls-files', '-z'])) ?? '';
  return String(raw).split('\0').filter(Boolean);
}

/**
 * Check what a push would send, file by file (current content on disk):
 *   secrets          a line that looks like a key, token or password (category only, never the text)
 *   risky            a key, .env or credentials file
 *   red              a note labelled privacy red that would leave in clear (see `redOk`)
 * `redOk(file)` says whether a red note may leave as it is (the brain is encrypted, the file is, or the
 * remote is private); without it, `encrypted` alone decides, as before. Red notes are also listed in
 * `found.red` when `found` is given, so the caller can offer to keep them on this computer.
 */
export function checkOutgoing(path, files, { encrypted = false, redOk = null, found = null } = {}) {
  const problems = [];
  for (const file of files) {
    const full = join(path, file);
    if (isRiskyFile(file)) {
      problems.push({ file, rule: 'risky-file', message: `${file} is a key, password or .env file: keep it out of the brain (or add it to .gitignore)` });
      continue;
    }
    let stats;
    try { stats = lstatSync(full); } catch { continue; }
    if (!stats.isFile() || stats.size > MAX_SCANNED_BYTES) continue;
    const bytes = readFileSync(full);
    if (bytes.includes(0)) continue;
    const text = bytes.toString('utf8');
    for (const finding of scanText(text)) {
      problems.push({ file, line: finding.line, rule: 'secret', message: `${file}:${finding.line} looks like a ${finding.category}` });
    }
    if (file.toLowerCase().endsWith('.md') && isRedNote(text)) {
      found?.red?.push(file);
      const ok = redOk ? redOk(file) : encrypted;
      if (!ok) problems.push({ file, rule: 'privacy-red', message: `${file} is a privacy-red note and this brain is not encrypted: it would leave this computer in clear` });
    }
  }
  return problems;
}

const MAX_COMMITTED_BLOBS = 20_000;

/**
 * Check the file versions the unpushed commits carry (`upstream..HEAD`; every reachable commit when there
 * is no upstream yet), read from git's objects rather than from disk: { file, line?, rule, message }[].
 * `found.committedRed` collects privacy-red notes among them. Never throws: git failing means nothing to add.
 */
export function checkCommitted(path, upstream, { git = runGit, found = null } = {}) {
  const problems = [];
  let listing;
  try {
    listing = String(git(path, ['rev-list', '--objects', ...(upstream ? [`${upstream}..HEAD`] : ['HEAD']), '--']));
  } catch {
    return problems;
  }
  // Each object once, with the first path it was listed under (trees and commits have no file name).
  const paths = new Map();
  for (const line of listing.split('\n')) {
    const space = line.indexOf(' ');
    if (space !== 40 && space !== 64) continue;
    const id = line.slice(0, space);
    if (!paths.has(id)) paths.set(id, line.slice(space + 1));
    if (paths.size >= MAX_COMMITTED_BLOBS) break;
  }
  if (!paths.size) return problems;
  const ids = [...paths.keys()];
  let raw;
  try {
    raw = git(path, ['cat-file', '--batch'], { input: `${ids.join('\n')}\n`, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, timeout: 300_000 });
  } catch {
    return problems;
  }
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ''));
  let offset = 0;
  while (offset < bytes.length) {
    const end = bytes.indexOf(0x0a, offset);
    if (end < 0) break;
    const [id, type, size] = bytes.subarray(offset, end).toString('utf8').split(' ');
    const length = Number(size);
    if (!Number.isFinite(length)) { offset = end + 1; continue; }
    const body = bytes.subarray(end + 1, end + 1 + length);
    offset = end + 1 + length + 1;
    const file = paths.get(id);
    if (type !== 'blob' || !file) continue;
    if (isRiskyFile(file)) {
      problems.push({ file, rule: 'risky-file', message: `${file} is a key, password or .env file in a commit not pushed yet: keep it out of the brain (undo that commit)` });
      continue;
    }
    if (length > MAX_SCANNED_BYTES || body.includes(0)) continue;
    const text = body.toString('utf8');
    for (const finding of scanText(text)) {
      problems.push({ file, line: finding.line, rule: 'secret-committed', message: `${file}:${finding.line} in a commit not pushed yet looks like a ${finding.category} (undo or rewrite that commit)` });
    }
    if (found && file.toLowerCase().endsWith('.md') && isRedNote(text)) (found.committedRed ??= []).push(file);
  }
  return problems;
}

/**
 * A note whose front matter says privacy red, read like every label (labels.mjs: any case, quoted, a list,
 * a comment, a value Cairn does not know). A note that cannot be parsed is not red.
 */
export function isRedNote(text) {
  return optional(() => isRed(parseNote(text).props)) === true;
}

// ---------------------------------------------------------------------------------------------------
// Private notes and where they go. A privacy-red note may leave this computer when the remote cannot
// be read by just anyone (a private repository, a folder on this machine or a share), or when the file
// is encrypted on the remote (git-crypt covers it, or it is a sops file). Otherwise the person chooses:
// keep those notes on this computer (the rest is pushed), make the repository private, or encrypt it.
//   privateNotes  'auto'  (default) red notes go only to a private remote or encrypted
//                 'local' red notes never leave this computer: they are kept out of every commit
//                 'block' the strict rule: red notes leave only encrypted, whatever the remote
export const PRIVATE_NOTES = PRIVATE_NOTE_RULES;

/** An https address anyone could read the repository from, for a remote URL; null for a local or unknown one. */
export function publicReadUrl(url) {
  const value = String(url ?? '').trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return redactUrl(value);
  const scp = /^[\w.-]+@([\w.-]+):(?!\/\/)(.+)$/.exec(value);
  if (scp) return `https://${scp[1]}/${scp[2].replace(/^\/+/, '')}`;
  const ssh = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(value);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return null;
}

/** 'local' for a folder or file:// remote (this machine or a share), else null (needs a network check). */
function localRemote(url) {
  const value = String(url ?? '').trim();
  if (!value) return null;
  if (/^file:\/\//i.test(value) || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/') || value.startsWith('\\\\') || value.startsWith('.')) return 'local';
  return null;
}

const NOT_ANONYMOUS = /authentication|could not read username|terminal prompts disabled|\b40[134]\b|not found|denied|forbidden|unauthori[sz]ed|invalid username|repository .* does not exist/i;

/**
 * Can anyone read this remote? 'public' (an anonymous read worked), 'private' (the remote asked who we
 * are or hid the repository), 'local' (a folder: this machine or a share), 'unknown' (no network, an
 * unknown kind of address). The check is one anonymous `git ls-remote`: no credential helper, no
 * prompt, no token, so it sees what a stranger sees. Never throws. Errors lean safe: a proxy that signs
 * in by itself makes a private repository look public (private notes are then kept back), never the reverse.
 */
export function remoteVisibility(url, { git = runGit, timeout = 20_000, platform = process.platform } = {}) {
  const local = localRemote(url);
  if (local) return { visibility: local, checked: 'folder' };
  const https = publicReadUrl(url);
  if (!https) return { visibility: 'unknown', reason: 'not an https or ssh address' };
  try {
    git(null, ['-c', 'credential.helper=', '-c', 'core.askPass=', ...(platform === 'win32' ? ['-c', 'http.extraHeader='] : []), 'ls-remote', '--heads', '--', https], {
      timeout,
      // No configuration that could carry a login: no global file (an http.extraHeader token, a URL
      // rewrite), no config passed in the environment. A proxy set in the environment still works.
      // The empty global file is a real file on Windows: os.devNull (\\.\nul) is not one git can open.
      // The system file is skipped on POSIX. On Windows it is Git for Windows' own file and holds the TLS
      // backend (schannel, the Windows certificate store): without it a network that inspects TLS makes
      // every HTTPS check fail, so it stays and the one login-carrying key it could hold is emptied.
      env: {
        GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never',
        ...(platform === 'win32' ? {} : { GIT_CONFIG_NOSYSTEM: '1' }),
        GIT_CONFIG_GLOBAL: emptyGitConfig({ platform }), GIT_CONFIG_COUNT: '0',
      },
    });
    return { visibility: 'public', checked: https };
  } catch (error) {
    const reason = gitError(error);
    if (NOT_ANONYMOUS.test(reason)) return { visibility: 'private', checked: https };
    return { visibility: 'unknown', reason: `git ls-remote failed: ${reason}`, checked: https };
  }
}

/** Files git-crypt encrypts on the remote (`filter=git-crypt` in .gitattributes), among `files`. */
// The line in .gitattributes is only a request: without the filter in this repository's own config, git stores the
// file as it is and says nothing. Whoever writes in the brain can add the line; only this computer has the filter.
function gitCryptFiles(path, files, git) {
  if (!files.length) return new Set();
  const filter = String(optional(() => git(path, ['config', '--local', '--get', 'filter.git-crypt.clean'])) ?? '').trim();
  if (!filter) return new Set();
  const raw = optional(() => git(path, ['check-attr', '-z', 'filter', '--', ...files])) ?? '';
  const parts = String(raw).split('\0');
  const covered = new Set();
  for (let index = 0; index + 2 < parts.length; index += 3) {
    if (parts[index + 2] === 'git-crypt') covered.add(parts[index]);
  }
  return covered;
}

/** How the brain's own folder is encrypted, from what is in it (not from a label): 'git-crypt', 'sops' or null. */
export function detectEncryption(path) {
  if (!path) return null;
  if (existsSync(join(path, '.git', 'git-crypt'))) return 'git-crypt';
  try {
    if (/filter=git-crypt/.test(readFileSync(join(path, '.gitattributes'), 'utf8'))) return 'git-crypt';
  } catch { /* no .gitattributes */ }
  if (existsSync(join(path, '.sops.yaml')) || existsSync(join(path, '.sops.yml'))) return 'sops';
  return null;
}

const EXCLUDE_START = '# cairn: private notes kept on this computer (never pushed)';
const EXCLUDE_END = '# cairn: end';

/** Keep these untracked files out of git for good: a block of .git/info/exclude Cairn owns and rewrites. */
export function keepOutOfGit(path, files, { git = runGit } = {}) {
  if (!files.length) return null;
  const gitDir = String(git(path, ['rev-parse', '--absolute-git-dir'])).trim();
  const file = join(gitDir, 'info', 'exclude');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { text = ''; }
  const start = text.indexOf(EXCLUDE_START);
  const end = start >= 0 ? text.indexOf(EXCLUDE_END, start) : -1;
  const before = start >= 0 ? text.slice(0, start) : text;
  const after = start >= 0 && end >= 0 ? text.slice(end + EXCLUDE_END.length).replace(/^\r?\n/, '') : '';
  const kept = start >= 0 && end >= 0 ? text.slice(start + EXCLUDE_START.length, end).split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  // Each path anchored at the brain root, special characters escaped, so it matches that file only.
  const line = (f) => `/${f.replace(/([\\*?[\]!#])/g, '\\$1').replace(/^ /, '\\ ')}`;
  const all = [...new Set([...kept, ...files.map(line)])].sort();
  mkdirSync(join(gitDir, 'info'), { recursive: true });
  writeFileSync(file, `${before}${before && !before.endsWith('\n') ? '\n' : ''}${EXCLUDE_START}\n${all.join('\n')}\n${EXCLUDE_END}\n${after}`);
  return file;
}

const commits = (count) => (count === 1 ? '1 commit' : `${count} commits`);
// How often a push is tried again when someone else pushed in between.
const PUSH_TRIES = 4;
const REJECTED = /non-fast-forward|fetch first|\[rejected\]|cannot lock ref|failed to update ref|failed to push some refs/i;

// What merging brought, for the caller to say (null when nothing was merged). `before` is the commit the brain
// was at, still in its history.
function addMerge(total, merge) {
  const next = total ?? { before: merge.before, files: 0, merged: [], conflicts: [], clashes: [], copies: [], kept: [] };
  next.files += merge.files;
  for (const key of ['merged', 'conflicts', 'clashes', 'copies', 'kept']) next[key] = [...next[key], ...merge[key]];
  return next;
}

/** What a merge did, one plain sentence each: what needs a person first. */
export function describeMerge(merge) {
  if (!merge) return [];
  const some = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? `, and ${list.length - 5} more` : ''}`;
  return [
    ...(merge.conflicts.length ? [`To settle: the same passage was changed on both sides in ${some(merge.conflicts.map((item) => item.path))}. Both versions are in the note, under "## Conflict".`] : []),
    ...merge.copies.map((item) => `Two different versions of ${item.path}: the shared one keeps the name, this computer's is ${item.copy}.`),
    ...merge.clashes.map((item) => `${item.path}: ${some(item.keys)} was set to two values; the shared one is kept.`),
    ...(merge.kept.length ? [`Deleted on one side and edited on the other, so kept: ${some(merge.kept)}.`] : []),
    ...(merge.merged.length ? [`Merged: ${some(merge.merged)}.`] : []),
    `The version before is still in the history (${String(merge.before).slice(0, 12)}).`,
  ];
}

/** Fetch, then bring the upstream in: fast-forward, or a note by note merge. { behind, merge } */
function bringUpstream(brain, run, git) {
  run(brain.path, ['fetch', '--quiet', '--no-recurse-submodules'], { timeout: 300_000 });
  const [behind, ahead] = run(brain.path, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']).split(/\s+/).map(Number);
  if (!behind) return { behind, merge: null };
  if (!ahead) {
    // A file this computer ignores is never replaced by one of the same name that comes in: git stops instead.
    run(brain.path, ['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', '@{upstream}']);
    return { behind, merge: null };
  }
  if (brain.format === 'foreign') throw new Error(`diverged: ${ahead} local and ${behind} remote commits in a brain Cairn does not write to; merge them in a terminal`);
  return { behind, merge: mergeBrain(brain.path, '@{upstream}', { git }) };
}

function message(raw, brain) {
  const text = typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_MESSAGE) : '';
  return text || `Save ${brain.own ? 'the main vault' : `the ${brain.id} brain`} from Cairn (${new Date().toISOString().slice(0, 10)})`;
}

/**
 * What a push would do, without changing anything: the files it commits, the commits it sends, where,
 * and why it cannot run (blocked) when it cannot. `brain` is a registry entry or the main vault
 * ({ id, path, own, kind, access, managed, format, encryption, privateNotes }).
 *
 * Private (privacy-red) notes: see PRIVATE_NOTES. `keepPrivateLocal: true` applies the 'local' rule
 * to this push only (the person picked "Push without my private notes"). `visibility` is a test seam:
 * (url) => { visibility }, the anonymous remote check by default (only run when a red note is outgoing).
 *
 * `trustEncryption: true`: the person says, for this push, that the encryption label Cairn cannot check (sops, age,
 * other) is true. The label alone does not count: it is written in files that travel with the brain.
 *
 * `unattended: true` is a push nobody looks at (collaboration.mjs): a red note never leaves, whatever the
 * brain, its card or its .gitattributes say about encryption, since anyone who writes in the brain can change
 * those. `leaveOut` names files this push leaves alone.
 */
export function pushPlan(brain, { message: asked, git = runGit, keepPrivateLocal = false, trustEncryption = false, visibility = null, unattended = false, leaveOut = [] } = {}) {
  const state = brainGitState(brain.path, { git });
  const id = brain.id;
  const commitMessage = message(asked, brain);
  const base = { op: 'push', id, path: brain.path, state, message: commitMessage, files: [], commits: state.unpushed ?? [], problems: [], blocked: null, notes: [], privateNotes: null };
  const allowed = pushAllowed(brain);
  const block = (reason) => ({ ...base, blocked: reason });
  if (!allowed.ok) return block(allowed.reason);
  if (state.unsafe) return block(state.reason.replace(/^Refused to run git/, 'Cairn does not run git').replace(/\.$/, ''));
  if (!state.isRepo) return block(notRepoReason(state));
  if (!state.hasRemote) return block('this brain has no remote yet: add one (git remote add origin <url>) to back it up');
  if (state.detached) return block('the brain is not on a branch (detached HEAD)');
  if (state.conflicts) return block('the brain has unresolved merge conflicts');
  const left = new Set(leaveOut);
  const allFiles = (state.changeCount > MAX_LISTED
    ? parseStatus(optional(() => git(brain.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])) ?? '')
    : state.changes).filter((change) => !left.has(change.path));
  if (!allFiles.length && !state.ahead && state.upstream) return block(state.behind ? `nothing to push; the remote has ${commits(state.behind)} this brain does not have: pull` : 'nothing to push: the remote already has everything');
  // The registry line wins over the brain's own card (the main vault has only its card).
  const askedRule = brain.privateNotes ?? brain.card?.privateNotes;
  const rule = keepPrivateLocal || unattended ? 'local' : PRIVATE_NOTES.includes(askedRule) ? askedRule : 'auto';
  const declared = brain.encryption ?? brain.card?.encryption;
  const label = declared && declared !== 'none' ? declared : null;
  const detected = detectEncryption(brain.path);
  const working = allFiles.filter((change) => change.op !== 'delete').map((change) => change.path);
  // Already committed and not on the remote yet (or the whole history on a first push): cannot be left out any more.
  const committed = new Set([
    ...changedSinceUpstream(brain.path, state.upstream, git),
    ...(state.upstream ? [] : allCommittedFiles(brain.path, git)),
  ]);
  const outgoing = [...new Set([...working, ...committed])];
  // One pass over the outgoing files: secrets and key files are problems at once; red notes are collected,
  // then each is judged by the rule below (a batch git-crypt check, and the remote checked at most once).
  const found = { red: [] };
  const problems = checkOutgoing(brain.path, outgoing, { redOk: () => true, found });
  // The commits themselves, as git will send them: a file committed with a secret and edited or deleted since
  // is sent in its committed form, which the files on disk no longer show.
  const seen = new Set(problems.map((p) => `${p.file}\0${p.line ?? ''}\0${p.rule}`));
  for (const problem of checkCommitted(brain.path, state.upstream, { git, found })) {
    const key = `${problem.file}\0${problem.line ?? ''}\0${problem.rule === 'secret-committed' ? 'secret' : problem.rule}`;
    if (seen.has(key)) continue;
    seen.add(key);
    problems.push(problem);
  }
  for (const file of found.committedRed ?? []) {
    committed.add(file);
    if (!found.red.includes(file)) found.red.push(file);
  }
  const red = found.red;
  // git-crypt is checked per file. sops, age and other labels cannot be: they count once the person confirmed them.
  const cryptCovered = red.length && (label === 'git-crypt' || detected === 'git-crypt') ? gitCryptFiles(brain.path, red, git) : new Set();
  const uncheckedLabel = label && label !== 'git-crypt' ? label : null;
  const trustLabel = Boolean(uncheckedLabel) && trustEncryption;
  const encryptedOnRemote = (file) => !unattended && (trustLabel || cryptCovered.has(file) || ENCRYPTED_FILE.test(file));
  let remote = null;
  const remoteCheck = () => {
    if (remote) return remote;
    const url = optional(() => String(git(brain.path, ['remote', 'get-url', state.remoteName])).trim()) ?? state.remote;
    remote = { ...(visibility ? visibility(url) : remoteVisibility(url)), remote: redactUrl(url) };
    return remote;
  };
  const kept = [];
  const redOk = (file) => {
    if (encryptedOnRemote(file)) return true;
    if (rule === 'block') return false;
    if (rule === 'local' && !committed.has(file)) { kept.push(file); return true; }
    if (rule === 'local') return false;
    const { visibility: seen } = remoteCheck();
    return seen === 'private' || seen === 'local';
  };
  for (const file of red) {
    if (!redOk(file)) problems.push({ file, rule: 'privacy-red', message: `${file} is a privacy-red note and this brain is not encrypted: it would leave this computer in clear` });
  }
  for (const problem of problems) {
    if (problem.rule !== 'privacy-red') continue;
    if (committed.has(problem.file)) {
      problem.rule = 'privacy-red-committed';
      problem.message = `${problem.file} is a privacy-red note already in a commit not pushed yet: it cannot be left out any more (make the repository private, or undo that commit)`;
    } else if (remote?.visibility === 'public') {
      problem.message = `${problem.file} is a privacy-red note and anyone can read this repository: keep it on this computer, or make the repository private`;
    } else if (rule !== 'block' && remote) {
      problem.message = `${problem.file} is a privacy-red note and Cairn could not check that the repository is private (${remote.reason ?? 'no answer'}): keep it on this computer, or try again online`;
    }
    if (uncheckedLabel && !unattended) problem.message += `. Its settings say ${uncheckedLabel}, which Cairn cannot check`;
    else if (detected === 'git-crypt') problem.message += '. git-crypt does not encrypt it on this computer (not unlocked here, or the file is not covered)';
  }
  const keptSet = new Set(kept);
  const files = allFiles.filter((change) => !keptSet.has(change.path));
  const keptLocalUntracked = kept.filter((file) => allFiles.some((change) => change.path === file && change.op === 'add'));
  const plan = {
    ...base,
    files,
    target: state.upstream ?? `${state.remoteName}/${state.branch}`,
    setUpstream: !state.upstream,
    problems,
    checked: outgoing.length,
    privateNotes: {
      rule,
      count: red.length,
      encrypted: red.filter(encryptedOnRemote).length,
      keptLocal: kept,
      remote: remote ? { visibility: remote.visibility, checked: remote.checked ?? null, reason: remote.reason ?? null } : null,
      // Whether "Push without my private notes" would unblock this push (every refused red note can still be left out).
      canKeepLocal: rule !== 'local' && problems.length > 0 && problems.every((p) => p.rule === 'privacy-red'),
      // Whether the person's word on the label (`trustEncryption`) would unblock it.
      canTrustEncryption: Boolean(uncheckedLabel) && !trustEncryption && !unattended && problems.length > 0 && problems.every((p) => p.rule.startsWith('privacy-red')),
      encryption: { label, detected },
    },
    command: [
      ...(files.length ? [`git -C "${brain.path}" add -A${kept.length ? ` -- . ${kept.map((f) => `":(exclude,literal)${f}"`).join(' ')}` : ''}`, `git -C "${brain.path}" commit -m "${commitMessage.replace(/"/g, "'")}"`] : []),
      state.upstream ? `git -C "${brain.path}" push` : `git -C "${brain.path}" push -u ${state.remoteName} HEAD`,
    ].join(' && '),
  };
  if (!files.length && !state.ahead && state.upstream && !problems.length) {
    return { ...plan, blocked: `nothing to push: only private notes changed, and they stay on this computer` };
  }
  if (problems.length) plan.blocked = `${problems.length === 1 ? '1 file' : `${problems.length} files`} must not leave this computer as they are (${problems.slice(0, 3).map((p) => p.message).join('; ')}${problems.length > 3 ? '; …' : ''})`;
  if (kept.length) plan.notes.push(`${kept.length === 1 ? '1 private note stays' : `${kept.length} private notes stay`} on this computer: ${kept.slice(0, 5).join(', ')}${kept.length > 5 ? ', …' : ''}.${keptLocalUntracked.length ? ' Git will not list them again.' : ''}`);
  const sentRed = red.length - kept.length - problems.filter((p) => p.rule.startsWith('privacy-red')).length;
  if (sentRed > 0 && remote && ['private', 'local'].includes(remote.visibility) && red.some((f) => !encryptedOnRemote(f))) {
    plan.notes.push(`${sentRed === 1 ? '1 private note goes' : `${sentRed} private notes go`} to ${remote.visibility === 'local' ? 'a folder remote' : 'a private repository'} (checked just now: a stranger cannot read it). Whoever you share the repository with can.`);
  }
  if (state.behind) plan.notes.push(`The remote has ${commits(state.behind)} this brain does not have: Cairn brings them in first and merges note by note. A passage changed on both sides is kept twice, in a Conflict section of the note.`);
  if (!label && !detected) plan.notes.push('This brain is not encrypted: the remote stores these notes as they are. Keep it private.');
  return plan;
}

/** Commit everything the plan listed and push it. Re-checks first: anything new since the preview is checked too. */
export function applyPush(brain, { message: asked, git = runGit, keepPrivateLocal = false, trustEncryption = false, visibility = null, unattended = false, leaveOut = [] } = {}) {
  const options = { message: asked, git, keepPrivateLocal, trustEncryption, visibility, unattended, leaveOut };
  const plan = pushPlan(brain, options);
  if (plan.blocked) throw Object.assign(new Error(`Refused: ${plan.blocked}.`), { code: 'refused', plan });
  const run = trimmed(git);
  const kept = plan.privateNotes?.keptLocal ?? [];
  let committed = null;
  let merge = null;
  try {
    if (plan.files.length && unattended) {
      // Only the files that were checked: one that appears meanwhile waits for the next run.
      const names = [...new Set(plan.files.flatMap((change) => [change.path, ...(change.from ? [change.from] : [])]))];
      const only = ['--pathspec-from-file=-', '--pathspec-file-nul'];
      const input = `${names.join('\0')}\0`;
      run(brain.path, ['--literal-pathspecs', 'add', '-A', ...only], { input });
      run(brain.path, ['--literal-pathspecs', 'commit', '--quiet', '--only', '-m', plan.message, ...only], { input });
      committed = run(brain.path, ['rev-parse', 'HEAD']);
      const saved = pushPlan(brain, options);
      if (saved.problems.length) throw Object.assign(new Error(`Refused: ${saved.blocked}`), { code: 'refused' });
    } else if (plan.files.length) {
      run(brain.path, ['add', '-A', '--', '.', ...kept.map((file) => `:(exclude,literal)${file}`)]);
      // A kept note that was staged before (by hand) is unstaged, so it cannot slip into this commit.
      if (kept.length) optional(() => run(brain.path, ['rm', '--cached', '--quiet', '--ignore-unmatch', '--', ...kept.filter((file) => !isTracked(brain.path, file, git))]));
      run(brain.path, ['commit', '--quiet', '-m', plan.message]);
      committed = run(brain.path, ['rev-parse', 'HEAD']);
    }
    if (plan.setUpstream) run(brain.path, ['push', '--quiet', '-u', plan.state.remoteName, 'HEAD'], { timeout: 300_000 });
    else {
      for (let tries = 1; ; tries += 1) {
        const brought = bringUpstream(brain, run, git);
        if (brought.merge) {
          merge = addMerge(merge, brought.merge);
          // The merged notes are checked like any other before they leave.
          const again = pushPlan(brain, options);
          if (again.problems.length) throw Object.assign(new Error(`Refused: ${again.blocked}`), { code: 'refused' });
        }
        try {
          run(brain.path, ['push', '--quiet'], { timeout: 300_000 });
          break;
        } catch (error) {
          if (tries >= PUSH_TRIES || !REJECTED.test(String(error.stderr ?? error.message))) throw error;
        }
      }
    }
  } catch (error) {
    const reason = gitError(error);
    const hint = /user\.(name|email)|tell me who you are|auto-detect email|empty ident/i.test(reason) ? ' Set your name once: git config --global user.name "Your Name" and git config --global user.email you@example.com.'
      : /authentication|permission|denied|403|could not read/i.test(reason) ? ' Sign in to the remote once from a terminal (git push in the brain folder) so your credential manager remembers you.' : '';
    throw Object.assign(new Error(`${committed ? 'Committed locally, but the push failed' : 'Nothing was pushed'}: ${reason}.${hint}`), { code: 'push_failed', committed });
  }
  // New private notes kept on this computer stop showing as changes.
  const untrackedKept = kept.filter((file) => !isTracked(brain.path, file, git));
  if (untrackedKept.length && !unattended) optional(() => keepOutOfGit(brain.path, untrackedKept, { git }));
  return { id: plan.id, committed, files: plan.files.length, commits: plan.commits.length + (committed ? 1 : 0), target: plan.target, keptLocal: kept, merge, state: brainGitState(brain.path, { git }) };
}

function isTracked(path, file, git) {
  return optional(() => { git(path, ['ls-files', '--error-unmatch', '--', file]); return true; }) ?? false;
}

/** Bring the remote's commits: a fast-forward, or a note by note merge when both sides have new ones. */
export function pullPlan(brain, { git = runGit } = {}) {
  const state = brainGitState(brain.path, { git });
  const base = { op: 'pull', id: brain.id, path: brain.path, state, blocked: null, notes: [] };
  if (brain.managed) return { ...base, blocked: 'Cairn updates this read-only clone itself: use “Pull connected brains” or cairn brain brains update' };
  if (state.unsafe) return { ...base, blocked: state.reason.replace(/^Refused to run git/, 'Cairn does not run git').replace(/\.$/, '') };
  if (!state.isRepo) return { ...base, blocked: notRepoReason(state) };
  if (!state.upstream) return { ...base, blocked: state.hasRemote ? 'this branch has no upstream yet: push it once first' : 'this brain has no remote' };
  if (state.changeCount) return { ...base, blocked: 'the brain has changes not saved yet: push them first (Cairn never overwrites them)' };
  return { ...base, command: `git -C "${brain.path}" pull`, notes: ['Fetches the remote and brings its notes in. When both sides changed, Cairn merges note by note: nothing is lost, and a passage changed on both sides is kept twice, in a Conflict section of the note.'] };
}

export function applyPull(brain, { git = runGit } = {}) {
  const plan = pullPlan(brain, { git });
  if (plan.blocked) throw Object.assign(new Error(`Refused: ${plan.blocked}.`), { code: 'refused' });
  const run = trimmed(git);
  try {
    const { behind, merge } = bringUpstream(brain, run, git);
    return { id: brain.id, pulled: behind, merge, state: brainGitState(brain.path, { git }) };
  } catch (error) {
    throw Object.assign(new Error(`Not pulled: ${gitError(error)}.`), { code: 'pull_failed' });
  }
}

/**
 * Bring the remote's commits while files wait here on purpose (private notes, files left out of a push). Git
 * refuses when one of them would be touched, and nothing changes then.
 */
export function receive(brain, { git = runGit } = {}) {
  try {
    return bringUpstream(brain, trimmed(git), git);
  } catch (error) {
    throw Object.assign(new Error(`Not pulled: ${gitError(error)}.`), { code: 'pull_failed' });
  }
}

/** Fetch only: refreshes ahead/behind without changing a file. */
export function fetchBrain(brain, { git = runGit } = {}) {
  const state = brainGitState(brain.path, { git });
  if (state.unsafe) throw Object.assign(new Error(state.reason), { code: 'refused' });
  if (!state.isRepo || !state.hasRemote) throw Object.assign(new Error(`Refused: ${state.isRepo ? 'this brain has no remote' : notRepoReason(state)}.`), { code: 'refused' });
  try {
    trimmed(git)(brain.path, ['fetch', '--quiet', '--no-recurse-submodules', '--', state.remoteName], { timeout: 300_000 });
  } catch (error) {
    throw Object.assign(new Error(`Could not reach the remote: ${gitError(error)}.`), { code: 'fetch_failed' });
  }
  return { id: brain.id, state: brainGitState(brain.path, { git }) };
}

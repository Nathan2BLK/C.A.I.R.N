// A brain's git state, and saving it to (or bringing it from) its remote: what `cairn brain sync`
// and the hub's "Your brains" list show and do. Reading the state never touches the network; a
// fetch, a pull or a push happens only when the person asks for it.
//
// A push is checked first and refused (fail closed) when it would send something it should not:
// a secret in a changed file or in a commit not pushed yet, a key or .env file, a privacy-red note
// from a brain that is not encrypted, or when the brain is not one the person may push (a read-only
// clone Cairn made, a foreign brain). Nothing is committed before every check passes.
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { scanText } from '../security/scan.mjs';

const MAX_LISTED = 200;
const MAX_SCANNED_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE = 200;

const runGit = (cwd, args, { timeout = 120_000, env = {} } = {}) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024,
  // Never wait on a terminal prompt; a credential manager (the person's own sign-in) still works.
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
});

const trimmed = (git) => (cwd, args, options) => String(git(cwd, args, options)).replace(/\s+$/, '');

/** The last line git wrote, without any login a URL may carry. */
export function gitError(error) {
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
  try {
    [top, gitDir] = String(yield ['rev-parse', '--show-toplevel', '--absolute-git-dir']).split(/\r?\n/);
  } catch {
    return { isRepo: false };
  }
  // A folder inside another repository is not a brain repository of its own: its push would carry the outer repo.
  const real = (p) => { try { return realpathSync.native(resolve(p)).toLowerCase(); } catch { return resolve(p).toLowerCase(); } };
  if (real(top) !== real(path)) return { isRepo: false, reason: 'inside another git repository', top };
  // One status call gives the branch, its upstream, ahead/behind and the changes (`## branch...upstream [ahead 1, behind 2]`).
  let raw = '';
  try { raw = String(yield { raw: true, args: ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all'] }); } catch { raw = ''; }
  const [head = '', ...rest] = raw.split('\0');
  const header = head.startsWith('## ') ? parseBranchHeader(head.slice(3)) : { branch: null, upstream: null, ahead: null, behind: null };
  const all = parseStatus(head.startsWith('## ') ? rest.join('\0') : raw);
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
  const ahead = upstream ? header.ahead ?? 0 : null;
  const behind = upstream ? header.behind ?? 0 : null;
  const commit = function* (ref) {
    let line;
    try { line = yield ['log', '-1', '--format=%H%x09%cI%x09%s', ref, '--']; } catch { return null; }
    if (!line) return null;
    const [hash, date, ...subject] = String(line).split('\t');
    return { hash, date, subject: subject.join('\t') };
  };
  const lastCommit = yield* commit('HEAD');
  const upstreamCommit = upstream ? yield* commit(upstream) : null;
  let unpushed = [];
  if (upstream && ahead) {
    try {
      unpushed = String(yield ['log', '--format=%h%x09%s', '-n', '20', `${upstream}..HEAD`]).split('\n').filter(Boolean)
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

const execFileAsync = promisify(execFile);
const runGitAsync = (cwd, args) => execFileAsync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
}).then(({ stdout }) => stdout);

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

/** One word for the state, for a badge: clean, changes, ahead, behind, diverged, no-remote, no-upstream, not-repo. */
export function syncSummary(state) {
  if (!state?.isRepo) return 'not-repo';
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

/** Is the brain one the person may push from Cairn? { ok, reason } */
export function pushAllowed(brain) {
  if (!brain) return { ok: false, reason: 'unknown brain' };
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
 *   red              a note labelled privacy red, when the brain is not encrypted
 */
export function checkOutgoing(path, files, { encrypted = false } = {}) {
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
    if (!encrypted && file.toLowerCase().endsWith('.md')) {
      const privacy = optional(() => parseNote(text).props?.privacy);
      if (privacy === 'red') problems.push({ file, rule: 'privacy-red', message: `${file} is a privacy-red note and this brain is not encrypted: it would leave this computer in clear` });
    }
  }
  return problems;
}

function message(raw, brain) {
  const text = typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_MESSAGE) : '';
  return text || `Save ${brain.own ? 'the main vault' : `the ${brain.id} brain`} from Cairn (${new Date().toISOString().slice(0, 10)})`;
}

/**
 * What a push would do, without changing anything: the files it commits, the commits it sends, where,
 * and why it cannot run (blocked) when it cannot. `brain` is a registry entry or the main vault
 * ({ id, path, own, kind, access, managed, format, encryption }).
 */
export function pushPlan(brain, { message: asked, git = runGit } = {}) {
  const state = brainGitState(brain.path, { git });
  const id = brain.id;
  const commitMessage = message(asked, brain);
  const base = { op: 'push', id, path: brain.path, state, message: commitMessage, files: [], commits: state.unpushed ?? [], problems: [], blocked: null, notes: [] };
  const allowed = pushAllowed(brain);
  const block = (reason) => ({ ...base, blocked: reason });
  if (!allowed.ok) return block(allowed.reason);
  if (!state.isRepo) return block(state.reason === 'inside another git repository' ? 'this brain folder sits inside another git repository; push that repository instead' : 'this brain folder is not a git repository');
  if (!state.hasRemote) return block('this brain has no remote yet: add one (git remote add origin <url>) to back it up');
  if (state.detached) return block('the brain is not on a branch (detached HEAD)');
  if (state.conflicts) return block('the brain has unresolved merge conflicts');
  if (state.behind) return block(`the remote has ${state.behind === 1 ? '1 commit' : `${state.behind} commits`} this brain does not have: pull first`);
  const files = (state.changeCount > MAX_LISTED
    ? parseStatus(optional(() => git(brain.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])) ?? '')
    : state.changes);
  if (!files.length && !state.ahead && state.upstream) return block('nothing to push: the remote already has everything');
  const encrypted = Boolean(brain.encryption && brain.encryption !== 'none');
  const outgoing = new Set([
    ...files.filter((change) => change.op !== 'delete').map((change) => change.path),
    ...changedSinceUpstream(brain.path, state.upstream, git),
    // No upstream yet: the first push sends the whole history, so every tracked file is checked.
    ...(state.upstream ? [] : allCommittedFiles(brain.path, git)),
  ]);
  const problems = checkOutgoing(brain.path, [...outgoing], { encrypted });
  const plan = {
    ...base,
    files,
    target: state.upstream ?? `${state.remoteName}/${state.branch}`,
    setUpstream: !state.upstream,
    problems,
    checked: outgoing.size,
    command: [
      ...(files.length ? [`git -C "${brain.path}" add -A`, `git -C "${brain.path}" commit -m "${commitMessage.replace(/"/g, "'")}"`] : []),
      state.upstream ? `git -C "${brain.path}" push` : `git -C "${brain.path}" push -u ${state.remoteName} HEAD`,
    ].join(' && '),
  };
  if (problems.length) plan.blocked = `${problems.length === 1 ? '1 file' : `${problems.length} files`} must not leave this computer as they are (${problems.slice(0, 3).map((p) => p.message).join('; ')}${problems.length > 3 ? '; …' : ''})`;
  if (!encrypted) plan.notes.push('This brain is not encrypted: the remote stores these notes as they are. Keep it private.');
  return plan;
}

/** Commit everything the plan listed and push it. Re-checks first: anything new since the preview is checked too. */
export function applyPush(brain, { message: asked, git = runGit } = {}) {
  const plan = pushPlan(brain, { message: asked, git });
  if (plan.blocked) throw Object.assign(new Error(`Refused: ${plan.blocked}.`), { code: 'refused', plan });
  const run = trimmed(git);
  let committed = null;
  try {
    if (plan.files.length) {
      run(brain.path, ['add', '-A']);
      run(brain.path, ['commit', '--quiet', '-m', plan.message]);
      committed = run(brain.path, ['rev-parse', 'HEAD']);
    }
    if (plan.setUpstream) run(brain.path, ['push', '--quiet', '-u', plan.state.remoteName, 'HEAD'], { timeout: 300_000 });
    else run(brain.path, ['push', '--quiet'], { timeout: 300_000 });
  } catch (error) {
    const reason = gitError(error);
    const hint = /user\.(name|email)|tell me who you are/i.test(reason) ? ' Set your name once: git config --global user.name "Your Name" and git config --global user.email you@example.com.'
      : /authentication|permission|denied|403|could not read/i.test(reason) ? ' Sign in to the remote once from a terminal (git push in the brain folder) so your credential manager remembers you.' : '';
    throw Object.assign(new Error(`${committed ? 'Committed locally, but the push failed' : 'Nothing was pushed'}: ${reason}.${hint}`), { code: 'push_failed', committed });
  }
  return { id: plan.id, committed, files: plan.files.length, commits: plan.commits.length + (committed ? 1 : 0), target: plan.target, state: brainGitState(brain.path, { git }) };
}

/** Bring the remote's commits (fast-forward only; local changes are never touched). */
export function pullPlan(brain, { git = runGit } = {}) {
  const state = brainGitState(brain.path, { git });
  const base = { op: 'pull', id: brain.id, path: brain.path, state, blocked: null, notes: [] };
  if (brain.managed) return { ...base, blocked: 'Cairn updates this read-only clone itself: use “Pull connected brains” or cairn brain brains update' };
  if (!state.isRepo) return { ...base, blocked: 'this brain folder is not a git repository' };
  if (!state.upstream) return { ...base, blocked: state.hasRemote ? 'this branch has no upstream yet: push it once first' : 'this brain has no remote' };
  if (state.changeCount) return { ...base, blocked: 'the brain has changes not saved yet: push them first (Cairn never overwrites them)' };
  return { ...base, command: `git -C "${brain.path}" pull --ff-only`, notes: ['Fetches the remote, then moves this brain forward only if it has not diverged.'] };
}

export function applyPull(brain, { git = runGit } = {}) {
  const plan = pullPlan(brain, { git });
  if (plan.blocked) throw Object.assign(new Error(`Refused: ${plan.blocked}.`), { code: 'refused' });
  const run = trimmed(git);
  try {
    run(brain.path, ['fetch', '--quiet'], { timeout: 300_000 });
    const [behind, ahead] = run(brain.path, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']).split(/\s+/).map(Number);
    if (behind && ahead) throw new Error(`diverged: ${ahead} local and ${behind} remote commits; merge them in a terminal`);
    if (behind) run(brain.path, ['merge', '--ff-only', '--quiet', '@{upstream}']);
    return { id: brain.id, pulled: behind, state: brainGitState(brain.path, { git }) };
  } catch (error) {
    throw Object.assign(new Error(`Not pulled: ${gitError(error)}.`), { code: 'pull_failed' });
  }
}

/** Fetch only: refreshes ahead/behind without changing a file. */
export function fetchBrain(brain, { git = runGit } = {}) {
  const state = brainGitState(brain.path, { git });
  if (!state.isRepo || !state.hasRemote) throw Object.assign(new Error(`Refused: ${state.isRepo ? 'this brain has no remote' : 'this brain folder is not a git repository'}.`), { code: 'refused' });
  try {
    trimmed(git)(brain.path, ['fetch', '--quiet', state.remoteName], { timeout: 300_000 });
  } catch (error) {
    throw Object.assign(new Error(`Could not reach the remote: ${gitError(error)}.`), { code: 'fetch_failed' });
  }
  return { id: brain.id, state: brainGitState(brain.path, { git }) };
}

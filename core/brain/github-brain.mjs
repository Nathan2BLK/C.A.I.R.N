// A brain that lives in a git repository (GitHub, GitLab, any https host), connected by its address
// instead of a folder: `owner/name`, `github.com/owner/name`, a web or clone URL, or an SSH address.
// Cairn clones it as a normal working copy (a branch with its upstream), so the person edits it, Cairn
// keeps it pulled (fast-forward only, never over local changes) and pushes only when asked (brain sync).
//
// Security: always cloned over https, whatever address was given (an SSH address is turned into its https
// form); never a password in the address; git and the person's credential manager sign in (Cairn never asks
// for, reads or stores a token); no hooks, links or submodules while cloning.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fetchHint } from '../pack-source/add.mjs';
import { assertNotOption, gitArgsAsync, safeConfigArgs } from '../security/git.mjs';

const MAX = 1024;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const SAFE = safeConfigArgs({ symlinks: false });

export class RepoError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RepoError';
    this.code = code;
    Object.assign(this, details);
  }
}
const refuse = (code, message, details) => { throw new RepoError(code, `Refused: ${message}`, details); };

// Asynchronous, so a hub waiting on a sign-in window or a slow clone still answers its other requests.
// A test seam may be synchronous: every call is awaited.
export const defaultGit = (args, options = {}) => gitArgsAsync(args, { timeout: 300_000, maxBuffer: 16 * 1024 * 1024, ...options });

const cleanName = (name) => name.replace(/\.git$/i, '');
const unquote = (text) => text.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').trim();

/**
 * True when `text` reads as a repository rather than a folder: `owner/name`, `host.tld/owner/name`, an
 * http(s)/ssh URL or `git@host:owner/name`. A full path (C:\..., /home/..., ~/...) or a relative path with
 * a backslash never does, so one field can take either.
 */
export function looksLikeRepo(text) {
  if (typeof text !== 'string') return false;
  const value = unquote(text);
  if (!value || /\s/.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return !/^file:/i.test(value);
  if (/^[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:/.test(value)) return true;
  if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('~') || value.startsWith('.') || value.includes('\\')) return false;
  const parts = value.replace(/\/+$/, '').split('/');
  if (parts.length === 2) return OWNER.test(parts[0]) && NAME.test(parts[1]);
  return parts.length >= 3 && /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(parts[0]);
}

/** A brain id from a repository name: "Life-Brain.git" -> "life-brain". */
export function idFromRepo(name) {
  const id = cleanName(String(name ?? '')).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/-+$/, '').slice(0, 64);
  return id || 'brain';
}

/**
 * Read a repository address the way a person gives it. Returns { url, host, owner, name, id, ref, path }
 * where url is the https address git clones, ref a branch read from a GitHub /tree/<branch> link (else
 * null) and id a brain id suggested from the name. Throws RepoError "Refused: ..." with what to give instead.
 */
export function parseRepoInput(text) {
  if (typeof text !== 'string' || !text.trim()) refuse('repo-invalid', 'give a repository: owner/name (GitHub), or its https address.');
  const value = unquote(text);
  if (value.length > MAX) refuse('repo-invalid', `the repository address is limited to ${MAX} characters.`);
  if (/\s/.test(value)) refuse('repo-invalid', 'the repository address has a space in it.');
  let host;
  let path;
  let ssh = false;
  const scp = /^[A-Za-z0-9_.-]+@([A-Za-z0-9.-]+):(?!\/\/)(.+)$/.exec(value);
  if (scp) {
    [, host, path] = scp;
    ssh = true;
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    let parsed;
    try { parsed = new URL(value.replace(/^git\+/i, '')); } catch { refuse('repo-invalid', `${value} is not a valid address.`); }
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    if (scheme === 'ssh') ssh = true;
    else if (scheme === 'http') refuse('repo-invalid', 'plain http is not used: give the https address.');
    else if (scheme !== 'https') refuse('repo-invalid', `${scheme} addresses are not read: give owner/name or the https address.`);
    if (!ssh && (parsed.username || parsed.password)) refuse('repo-credentials', 'the repository address holds credentials. Give it without them: git signs in with your credential manager, and Cairn never stores a password or token.');
    if (parsed.search || parsed.hash) refuse('repo-invalid', 'the repository address must not have a ? or # part.');
    host = parsed.host;
    path = decodeURIComponent(parsed.pathname);
  } else {
    if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('~') || value.includes('\\')) refuse('repo-invalid', `${value} is a folder path, not a repository: give owner/name (GitHub) or its https address.`);
    const parts = value.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length === 2) {
      host = 'github.com';
      path = parts.join('/');
    } else if (parts.length >= 3 && /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(parts[0])) {
      [host] = parts;
      path = parts.slice(1).join('/');
    } else refuse('repo-invalid', `${value} is not a repository: give owner/name (GitHub) or its https address, for example https://gitlab.com/team/brain.`);
  }
  host = host.toLowerCase();
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host) || (!host.includes('.') && !host.startsWith('localhost'))) refuse('repo-invalid', `${host} is not a host name.`);
  if (ssh) host = host.replace(/:\d+$/, '');
  let segments = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) refuse('repo-invalid', 'the repository address has . or .. in its path.');
  let ref = null;
  if (host === 'github.com' || host === 'www.github.com') {
    host = 'github.com';
    if (segments.length > 2) {
      // A link copied from the browser: /owner/name/tree/<branch>, /blob/..., /issues ... Only the
      // repository is kept; a /tree/<branch> link also says which branch.
      if (segments[2] === 'tree' && segments.length >= 4) ref = segments.slice(3).join('/');
      segments = segments.slice(0, 2);
    }
    if (segments.length !== 2 || !OWNER.test(segments[0]) || !NAME.test(cleanName(segments[1]) || '')) {
      refuse('repo-invalid', `${value} is not a GitHub repository: give owner/name, for example nate/life-brain.`);
    }
  } else {
    if (segments.length < 2) refuse('repo-invalid', `${value} needs an owner and a name: https://${host}/owner/name.`);
    if (!segments.every((segment) => /^[A-Za-z0-9._~-]+$/.test(segment))) refuse('repo-invalid', `${value} has characters a repository path does not have.`);
  }
  if (ref !== null && (!REF.test(ref) || ref.includes('..'))) ref = null;
  const name = cleanName(segments.at(-1));
  const owner = segments.slice(0, -1).join('/');
  const repoPath = `${owner}/${name}`;
  const url = `https://${host}/${repoPath}${host === 'github.com' ? '.git' : segments.at(-1).endsWith('.git') ? '.git' : ''}`;
  return { url, host, owner, name, path: repoPath, id: idFromRepo(name), ref, fromSsh: ssh };
}

/** A ref given by the person: a branch, tag or commit name, or a thrown refusal. */
export function checkRef(ref) {
  if (ref === undefined || ref === null || ref === '') return null;
  if (typeof ref !== 'string' || !REF.test(ref) || ref.includes('..')) refuse('ref-invalid', `${JSON.stringify(ref)} is not a branch, tag or commit name.`);
  return ref;
}

/** Where Cairn puts the working copies of the brains a person edits: ~/Cairn/brains (visible, outside ~/.cairn). */
export function defaultCloneParent({ home = homedir() } = {}) {
  return join(home, 'Cairn', 'brains');
}

function gitError(error, { url, ref, what }) {
  if (error instanceof RepoError) return error;
  const stderr = String(error.stderr ?? error.message ?? '').replace(/https:\/\/[^/@\s]+@/g, 'https://');
  const detail = stderr.trim().split('\n').filter(Boolean).at(-1) ?? '';
  const hint = fetchHint(stderr, { url, ref });
  const timedOut = error.code === 'ETIMEDOUT' || error.signal === 'SIGTERM';
  const tail = hint ? ` ${hint.text}` : timedOut ? ' Git took too long: a sign-in window may be waiting, or the network is slow. Try again.' : '';
  return new RepoError(hint?.kind === 'auth' ? 'repo-auth' : hint?.kind === 'ref' ? 'ref-missing' : hint?.kind === 'network' ? 'repo-network' : 'repo-failed',
    `${what} ${url}${ref ? ` at ${ref}` : ''} failed${detail ? ` (${detail})` : ''}.${tail}`, { hint: hint?.kind ?? (timedOut ? 'timeout' : null) });
}

/**
 * Ask the host whether this account can read the repository, without downloading it (git ls-remote).
 * Returns { ok: true, defaultBranch, ref } or throws RepoError with code repo-auth, repo-network,
 * ref-missing or repo-failed and a message that says what to do.
 */
export async function checkRepoAccess({ url, ref = null, git = defaultGit, timeout = 60_000 }) {
  let out;
  try {
    out = await git([...SAFE, 'ls-remote', '--symref', assertNotOption(url, 'repository address'), 'HEAD', ...(ref ? [assertNotOption(ref, 'branch')] : [])], { timeout });
  } catch (error) {
    throw gitError(error, { url, ref, what: 'Reading' });
  }
  const head = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(out);
  const lines = out.split('\n').filter((line) => /^[0-9a-f]{40}\s/.test(line));
  if (ref && !/^[0-9a-f]{7,40}$/.test(ref) && !lines.some((line) => line.endsWith(`refs/heads/${ref}`) || line.endsWith(`refs/tags/${ref}`) || line.endsWith(`\t${ref}`))) {
    throw new RepoError('ref-missing', `Refused: ${url} has no branch or tag named ${ref}. Leave the branch empty to use its default branch.`, { hint: 'ref' });
  }
  return { ok: true, defaultBranch: head ? head[1] : null, ref, empty: lines.length === 0 };
}

/** The origin address of the git working copy at `path`, or null. */
export async function originOf(path, { git = defaultGit } = {}) {
  try {
    return (await git([...SAFE, '-C', path, 'remote', 'get-url', 'origin'])).trim() || null;
  } catch {
    return null;
  }
}

const sameRepo = (a, b) => {
  if (!a || !b) return false;
  try {
    const x = parseRepoInput(a);
    const y = parseRepoInput(b);
    return x.host === y.host && x.path.toLowerCase() === y.path.toLowerCase();
  } catch {
    return a === b;
  }
};

/**
 * Where a working copy of `repo` goes, and whether one is already there. `into` is a parent folder the
 * person chose (default ~/Cairn/brains); the folder is <parent>/<repo name>. Returns
 * { path, exists, reuse } where reuse means the folder is already a clone of this same repository.
 */
export async function cloneTarget(repo, { into, folderName, git = defaultGit, home = homedir() } = {}) {
  const parent = into ? resolve(unquote(String(into))) : defaultCloneParent({ home });
  if (into && !isAbsolute(unquote(String(into)))) refuse('not-absolute', `Use a full path for the folder to clone into (got "${into}").`);
  const path = join(parent, folderName ?? repo.name);
  if (!existsSync(path)) return { path, parent, exists: false, reuse: false };
  if (!statSync(path).isDirectory()) refuse('target-file', `${path} is a file: pick another folder to clone into.`);
  if (readdirSync(path).length === 0) return { path, parent, exists: true, reuse: false };
  if (existsSync(join(path, '.git')) && sameRepo(await originOf(path, { git }), repo.url)) return { path, parent, exists: true, reuse: true };
  return refuse('target-taken', `${path} already exists and is not a clone of ${repo.path}. Pick another folder to clone into, or move that one.`);
}

/**
 * Clone `url` as a working copy into `path` (which must not exist, or be empty): the default branch, or
 * `ref` when it is a branch. Full history, so the brain can be pulled and pushed like any clone.
 * Returns { path, commit, branch }. Nothing is left behind when it fails.
 */
export async function cloneWorkingCopy({ url, ref = null, path, git = defaultGit }) {
  if (existsSync(path) && readdirSync(path).length > 0) refuse('target-taken', `${path} is not empty.`);
  mkdirSync(dirname(path), { recursive: true });
  const work = join(dirname(path), `.${basename(path)}.cloning-${process.pid}`);
  rmSync(work, { recursive: true, force: true });
  try {
    await git([...SAFE, 'clone', '--quiet', '--no-recurse-submodules', ...(ref ? ['--branch', assertNotOption(ref, 'branch')] : []), '--', assertNotOption(url, 'repository address'), work]);
    // Links stay off in this clone for good: a later pull must not create a link a collaborator committed.
    await git([...SAFE, '-C', work, 'config', 'core.symlinks', 'false']);
    if (existsSync(path)) rmSync(path, { recursive: true, force: true });
    renameSync(work, path);
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw gitError(error, { url, ref, what: 'Cloning' });
  }
  const read = async (args) => { try { return String(await git([...SAFE, '-C', path, ...args])).trim(); } catch { return null; } };
  const commit = await read(['rev-parse', 'HEAD']);
  const branch = await read(['rev-parse', '--abbrev-ref', 'HEAD']);
  return { path, commit, branch: branch && branch !== 'HEAD' ? branch : null };
}

/** Does the folder hold notes a brain can use: a Cairn layout, an Obsidian vault or Markdown pages? */
export function brainContent(path, { limit = 4000 } = {}) {
  if (existsSync(join(path, '_brain', 'config.json'))) return 'cairn';
  if (existsSync(join(path, '.obsidian'))) return 'obsidian';
  let seen = 0;
  const stack = [path];
  while (stack.length && seen < limit) {
    const folder = stack.pop();
    let entries;
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      seen += 1;
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      if (entry.isDirectory()) stack.push(join(folder, entry.name));
      else if (entry.isFile() && /\.md$/i.test(entry.name)) return 'markdown';
    }
  }
  const visible = readdirSync(path).filter((name) => name !== '.git');
  return visible.length === 0 ? 'empty' : null;
}

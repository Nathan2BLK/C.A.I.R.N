// The one way Cairn runs git. Brains, packs, backups and Cairn's own update all go through here.
//
// A repository Cairn did not create (a synced team folder, an unzipped vault, a pulled pod brain) can carry
// its own .git/config and .git/hooks. Git runs programs named there: core.sshCommand on a fetch,
// core.fsmonitor on a status, a filter on a checkout, a hook on a merge. So every git command here:
//   - starts git by absolute path (resolveExecutable: never a git.exe in the working folder), with the
//     environment of childEnv() (no Cairn secret), no terminal prompt and no pager;
//   - passes -c settings that turn off hooks, the file-system monitor, the ext:: transport and submodule
//     recursion, whatever the repository says;
//   - refuses a repository whose own config (read as data, includes not followed) names a program for git
//     to run, or points git somewhere else (core.worktree, include.path). Global and system config are the
//     person's own and stay in force (a credential manager, a proxy).
// Callers put `--` before paths and check option-looking values with assertNotOption().
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './child-env.mjs';
import { requireExecutable } from './executable.mjs';
import { noteGitEgress } from '../guarantees/egress.mjs';

// No hooks folder: git looks for <hooksPath>/<hook> and finds nothing. On POSIX /dev/null is a device, never
// a folder. On Windows "/dev/null" means <drive>:\dev\null, a folder any local user may create on C:\, so
// this module's own file is used instead (a file cannot hold a hooks folder).
export const NO_HOOKS = process.platform === 'win32' ? fileURLToPath(import.meta.url) : '/dev/null';

const NO_HOOKS_PAIR = `core.hooksPath=${NO_HOOKS}`;

/** -c settings on every git command, ahead of the repository's own config. */
export const SAFE_CONFIG = Object.freeze([
  NO_HOOKS_PAIR,
  'core.fsmonitor=false',
  'protocol.ext.allow=never',
  'submodule.recurse=false',
  'fetch.recurseSubmodules=false',
]);

/**
 * The same as git arguments: ['--no-pager', '-c', 'core.hooksPath=…', …]. `hooks: true` leaves the hooks
 * folder alone, only for `cairn brain guard`, which installs a hook and so must ask git where hooks live.
 */
export const safeConfigArgs = ({ symlinks = true, hooks = false } = {}) => [
  '--no-pager',
  ...SAFE_CONFIG.filter((pair) => !hooks || pair !== NO_HOOKS_PAIR).flatMap((pair) => ['-c', pair]),
  ...(symlinks ? [] : ['-c', 'core.symlinks=false']),
];

/** The environment git runs with: the parent's minus Cairn's secrets, no prompt, no pager. */
export function gitEnv(env = process.env, extra = {}) {
  return { ...childEnv(env), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_PAGER: 'cat', PAGER: 'cat', ...extra };
}

/** Refuse a value that git would read as an option (a URL, a ref, a remote name from outside). */
export function assertNotOption(value, what = 'value') {
  if (typeof value !== 'string' || !value || value.startsWith('-')) {
    throw Object.assign(new Error(`Refused: the ${what} ${JSON.stringify(String(value ?? ''))} is empty or starts with "-".`), { code: 'git-argument' });
  }
  return value;
}

// Keys of a repository's own config that make git start a program, read hooks or files from elsewhere, or
// write outside the repository, for the commands Cairn runs (status, fetch, pull/merge, commit, push,
// clone, ls-remote, log). Matched on the lower-case key; the value decides only where noted (the literal
// switch `core.fsmonitor = true|false`, the git-crypt and git-lfs filters, a submodule `!command`).
const UNSAFE_KEYS = [
  [/^core\.(sshcommand|gitproxy|askpass|fsmonitor|hookspath|editor|pager|worktree|alternaterefscommand)$/, 'runs a program or moves the work tree'],
  [/^sequence\.editor$/, 'runs an editor'],
  [/^credential\.(?:.+\.)?helper$/, 'runs a credential helper'],
  [/^pager\./, 'runs a pager'],
  [/^diff\.external$|^diff\..+\.(command|textconv)$/, 'runs a diff program'],
  [/^merge\..+\.driver$/, 'runs a merge driver'],
  [/^filter\..+\.(clean|smudge|process)$/, 'runs a filter on checkout or commit'],
  [/^remote\..+\.(uploadpack|receivepack|vcs)$/, 'runs a program for the remote'],
  [/^gpg\.(?:.+\.)?program$/, 'runs a signing program'],
  [/^include\.path$|^includeif\..+\.path$/, 'reads more config from another file'],
  [/^uploadpack\.packobjectshook$/, 'runs a program on fetch'],
  [/^trace2\./, 'writes traces to another file or socket'],
  [/^http\.(?:.+\.)?savecookies$/, 'writes a cookie file'],
  [/cmd$|\.command$/, 'runs a program'],
];

// Encryption and large-file tools a brain may use write their own filter into the repository config. Their
// exact entries stay allowed, with the program named bare (found on PATH) or at the path this machine's PATH
// gives it; any other program in its place is refused like every other filter.
const TOOL_FILTERS = [
  { key: /^filter\.git-crypt\.(smudge|clean)$|^diff\.git-crypt\.textconv$/, tool: 'git-crypt', args: /^(smudge|clean|diff)$/ },
  { key: /^filter\.lfs\.(smudge|clean|process)$/, tool: 'git-lfs', args: /^(smudge -- %f|clean -- %f|filter-process)$/ },
];

function knownToolFilter(key, value, toolPath) {
  const rule = TOOL_FILTERS.find((entry) => entry.key.test(key));
  if (!rule) return false;
  const match = /^\s*(?:"([^"]+)"|(\S+))\s+(.+?)\s*$/.exec(value);
  if (!match || !rule.args.test(match[3])) return false;
  const program = match[1] ?? match[2];
  if (program === rule.tool) return true;
  const found = toolPath(rule.tool);
  const fold = (path) => path.replaceAll('\\', '/').toLowerCase();
  return Boolean(found) && fold(program) === fold(found);
}

// `core.fsmonitor` is either a switch for git's built-in file-system monitor daemon (Git for Windows and
// `feature.manyFiles` write `true`; no external program) or the path of a hook program. Only the literal
// switch values are allowed: git reads them as booleans and starts no program for them, and every command
// here passes `-c core.fsmonitor=false`, which outranks whatever the repository says. Anything else (a path,
// a command, a number, an empty or valueless entry) stays refused. No whitespace is trimmed: `"true "` is not
// a boolean to git.
const FSMONITOR_SWITCH = /^(?:true|false)$/i;

const defaultToolPath = (name) => { try { return requireExecutable(name); } catch { return null; } };

/** Problems in a `git config --list -z` listing: [{ key, why }]. `toolPath(name)` is a seam (resolveExecutable). */
export function unsafeConfigEntries(listing, { toolPath = defaultToolPath } = {}) {
  const problems = [];
  for (const entry of String(listing ?? '').split('\0')) {
    if (!entry) continue;
    const newline = entry.indexOf('\n');
    const key = (newline < 0 ? entry : entry.slice(0, newline)).toLowerCase();
    const value = newline < 0 ? '' : entry.slice(newline + 1);
    if (/^submodule\..+\.update$/.test(key) && value.trim().startsWith('!')) { problems.push({ key, why: 'runs a program on submodule update' }); continue; }
    if (knownToolFilter(key, value, toolPath)) continue;
    if (key === 'core.fsmonitor' && FSMONITOR_SWITCH.test(value)) continue;
    const hit = UNSAFE_KEYS.find(([pattern]) => pattern.test(key));
    if (hit) problems.push({ key, why: hit[1] });
  }
  return problems;
}

const configCache = new Map();

// The repository's config file, when it sits at <repo>/.git/config (the cache key); null otherwise.
function configStamp(repo) {
  try {
    const stats = statSync(join(repo, '.git', 'config'));
    return `${stats.mtimeMs}:${stats.size}:${stats.ino}`;
  } catch {
    return null;
  }
}

const listArgs = (scope) => [...safeConfigArgs(), 'config', `--${scope}`, '--no-includes', '--list', '-z'];
const worktreeOn = (listing) => /(^|\0)extensions\.worktreeconfig\n(true|yes|on|1)(\0|$)/i.test(listing);

/**
 * What in `repo`'s own config Cairn refuses to run git with: [{ key, why }] (empty for a clean repository
 * or a folder that is not one). Read as data: `git config --local --list` never starts a program.
 * `run(args)` is a seam returning stdout.
 */
export function repoConfigProblems(repo, { run = null } = {}) {
  const stamp = run ? null : configStamp(repo);
  if (stamp && configCache.get(repo)?.stamp === stamp) return configCache.get(repo).problems;
  const read = run ?? ((args) => execFileSync(requireExecutable('git'), ['-C', repo, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 20_000, env: gitEnv(),
  }));
  let listing = '';
  try { listing = String(read(listArgs('local'))); } catch { return []; }
  if (worktreeOn(listing)) {
    try { listing += `\0${String(read(listArgs('worktree')))}`; } catch { /* no worktree config */ }
  }
  const problems = unsafeConfigEntries(listing);
  if (stamp) configCache.set(repo, { stamp, problems });
  return problems;
}

/** An error for a repository whose own config is refused. */
export function unsafeRepoError(repo, problems) {
  const keys = problems.map((p) => p.key);
  return Object.assign(new Error(
    `Refused to run git in ${repo}: its own git settings ${keys.join(', ')} ${problems.length === 1 ? 'names' : 'name'} a program or another file for git to use (${[...new Set(problems.map((p) => p.why))].join('; ')}). `
    + `If you set ${keys.length === 1 ? 'it' : 'them'} yourself and trust ${keys.length === 1 ? 'it' : 'them'}, move ${keys.length === 1 ? 'it' : 'them'} to your global git config; otherwise remove ${keys.length === 1 ? 'it' : 'them'} with git config --local --unset <key>.`,
  ), { code: 'unsafe-git-config', keys, why: [...new Set(problems.map((p) => p.why))], repo });
}

/** Throws unsafeRepoError when `repo`'s own config is refused. */
export function assertSafeRepo(repo, seams = {}) {
  const problems = repoConfigProblems(repo, seams);
  if (problems.length) throw unsafeRepoError(repo, problems);
}

// A fresh empty folder for git commands that need no repository (clone, ls-remote, init <path>): git looks
// for a repository from its working folder up, and a shared temp folder may hold one planted by another user.
let neutral = null;
export function neutralCwd() {
  if (neutral) {
    try { if (statSync(neutral).isDirectory()) return neutral; } catch { /* removed: make another */ }
  }
  neutral = mkdtempSync(join(tmpdir(), 'cairn-git-'));
  const made = neutral;
  process.once('exit', () => { try { rmSync(made, { recursive: true, force: true }); } catch { /* best effort */ } });
  return neutral;
}

/**
 * A config file git can read as "no settings", for GIT_CONFIG_GLOBAL when a command must see no person-level
 * config. POSIX: /dev/null. Windows: os.devNull is \\.\nul, which git cannot open ("unable to access
 * '\\.\nul': Invalid argument"), and /dev/null would mean <drive>:\dev\null; so an empty file made in this
 * process's own fresh folder (neutralCwd) is used. `platform` is a seam for tests.
 */
export function emptyGitConfig({ platform = process.platform } = {}) {
  if (platform !== 'win32') return '/dev/null';
  const file = join(neutralCwd(), 'empty.gitconfig');
  writeFileSync(file, '');
  return file;
}

function plan(cwd, args, { env, symlinks = true, hooks = false, check = true } = {}) {
  if (!Array.isArray(args)) throw new TypeError('git arguments must be an array');
  if (cwd && check) assertSafeRepo(cwd);
  const workdir = cwd ? null : neutralCwd();
  const argv = [...safeConfigArgs({ symlinks, hooks }), ...(cwd ? ['-C', cwd] : []), ...args];
  const extra = { ...(workdir ? { GIT_CEILING_DIRECTORIES: dirname(workdir) } : {}), ...(env ?? {}) };
  return { file: requireExecutable('git'), argv, cwd: workdir ?? undefined, env: gitEnv(process.env, extra) };
}

/**
 * Run git synchronously: git(cwd, args, options) -> stdout. `cwd` is the repository (passed as -C, after
 * its config is checked), or null for a command that needs none. Options: timeout, input, encoding
 * ('utf8' by default; 'buffer' for bytes), env (added to gitEnv), symlinks (false: core.symlinks=false),
 * check (false: skip the config check, for a repository Cairn just created), maxBuffer.
 */
export function git(cwd, args, { timeout = 120_000, input, encoding = 'utf8', maxBuffer = 64 * 1024 * 1024, ...rest } = {}) {
  const { file, argv, cwd: workdir, env } = plan(cwd, args, rest);
  noteGitEgress(cwd ?? repoOfArgs(args), args);
  return execFileSync(file, argv, {
    cwd: workdir, env, input, encoding: encoding === 'buffer' ? undefined : encoding,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true, timeout, maxBuffer,
  });
}

/** git() as a promise: the event loop keeps going while git runs. Resolves to stdout. */
export function gitAsync(cwd, args, { timeout = 60_000, maxBuffer = 64 * 1024 * 1024, ...rest } = {}) {
  let planned;
  try { planned = plan(cwd, args, rest); } catch (error) { return Promise.reject(error); }
  const { file, argv, cwd: workdir, env } = planned;
  noteGitEgress(cwd ?? repoOfArgs(args), args);
  return new Promise((resolvePromise, reject) => {
    execFile(file, argv, { cwd: workdir, env, encoding: 'utf8', windowsHide: true, timeout, maxBuffer }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolvePromise(stdout);
    });
  });
}

/** The absolute path of git, or null when it is not installed. */
export function gitExecutable() {
  try { return requireExecutable('git'); } catch { return null; }
}

// The repository a git argument list works in (`-C <dir>`), or null.
const repoOfArgs = (args) => {
  const index = args.indexOf('-C');
  return index >= 0 && typeof args[index + 1] === 'string' ? args[index + 1] : null;
};

/**
 * For seams that take one argument list (`git(args, options)`): the same safe run as git(), with the
 * repository taken from a `-C <dir>` in `args` (checked like git()'s cwd). Options as git().
 */
export function gitArgs(args, { check = true, ...options } = {}) {
  const repo = repoOfArgs(args);
  if (repo && check) assertSafeRepo(repo);
  return git(null, args, { ...options, check: false });
}

/** gitArgs() as a promise. */
export function gitArgsAsync(args, { check = true, ...options } = {}) {
  const repo = repoOfArgs(args);
  try { if (repo && check) assertSafeRepo(repo); } catch (error) { return Promise.reject(error); }
  return gitAsync(null, args, { ...options, check: false });
}

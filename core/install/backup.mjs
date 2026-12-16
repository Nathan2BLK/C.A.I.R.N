import { errorInfo, logEvent } from '../log/events.mjs';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, parse, relative, resolve, sep } from 'node:path';
import { lintVaultNotes } from '../brain/lint.mjs';
import { cairnHome, readJson } from './state.mjs';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { scanLinesForSecrets, validateGitRemote } from './security.mjs';
import { readCard } from '../brain/cards.mjs';
import { isRedNote, isRiskyFile, remoteVisibility } from '../brain/sync.mjs';
import { configuredVault } from '../config.mjs';
import { assertNotOption, git as safeGit, gitEnv } from '../security/git.mjs';

// Every git call of backup run, status and restore: never a credential prompt (a remote that needs a login
// fails with git's message instead of hanging the command or popping a window), and a bound on the time.
export const GIT_TIMEOUT_MS = 300_000;
export const gitOptions = (cwd, env = process.env) => ({
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: GIT_TIMEOUT_MS, env: gitEnv(env),
});

// Through core/security/git.mjs: absolute git, no hooks, the brain's own git config checked first.
function git(cwd, args) {
  return String(safeGit(cwd, args, { timeout: GIT_TIMEOUT_MS })).trim();
}

// In a repository Cairn has just made in its own new temporary folder (nothing there to check).
function tempGit(work, args, { timeout = GIT_TIMEOUT_MS } = {}) {
  return String(safeGit(work, args, { timeout, check: false })).trim();
}

// A new private folder under the system temp folder (mkdtemp: a name nobody could prepare in advance).
const newTemp = (prefix) => mkdtempSync(join(tmpdir(), `${prefix}-`));

// The brain to back up: --vault, then CAIRN_BRAIN, then the brain in config.json (`vault`, what setup writes).
function vaultRoot({ vault, env = process.env, root }) {
  return vault ?? (env.CAIRN_BRAIN || null) ?? configuredVault({ home: root, env });
}

/**
 * Only a brain is backed up (a folder with _brain/config.json), never the home folder or a drive root:
 * `--vault ~` would otherwise copy and push everything under it.
 */
function assertBrainFolder(brain) {
  if (!brain) throw new Error('No brain to back up: pass --vault <brain>, or set one with cairn config set vault <folder>.');
  const path = resolve(brain);
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`No brain vault found at ${path}`);
  if (path === resolve(homedir()) || path === parse(path).root) {
    throw new Error(`Refusing to back up ${path}: it is your home folder or a drive root, not a brain. Pass --vault <brain>.`);
  }
  if (!existsSync(join(path, '_brain', 'config.json'))) {
    throw new Error(`Refusing to back up ${path}: it is not a brain (no _brain/config.json). Pass the brain folder, or create one with cairn init.`);
  }
  return path;
}

export const BACKUP_BRANCH = 'cairn-backup';
const VAULT_HEAD = 'Vault-Head:';

function vaultHead(vault) {
  if (!existsSync(join(vault, '.git'))) return null;
  try { return git(vault, ['rev-parse', '--verify', 'HEAD']); } catch { return null; }
}

/**
 * One pass over the brain before a backup, with the shared secret rules (core/security/secrets.mjs):
 *   flagged   [{ file, line, category }]: a line that looks like a secret, or a key or .env file (line 0);
 *             never the matched text. Any finding stops the backup.
 *   red       privacy-red notes (labels.mjs), relative paths, judged by the brain's private notes rule;
 *   excluded  absolute paths left out of the copy.
 * `.git` and `_brain/cache` (the search index, which holds note bodies, private ones included) are never copied.
 */
function scanBrain(root) {
  const flagged = [];
  const red = [];
  const excluded = new Set([resolve(root, '_brain', 'cache')]);
  const visit = (directory) => {
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const path = join(directory, entry.name);
      if (excluded.has(resolve(path))) continue;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) {
        const file = relative(root, path).split(sep).join('/');
        if (isRiskyFile(file)) {
          flagged.push({ file, line: 0, category: 'key or .env file' });
          continue;
        }
        let bytes;
        try { bytes = readFileSync(path); } catch { continue; }
        for (const { line, category } of scanLinesForSecrets(bytes)) flagged.push({ file, line, category });
        if (/\.(md|markdown)$/i.test(file) && isRedNote(bytes.toString('utf8'))) red.push(file);
      }
    }
  };
  visit(root);
  return { flagged, red, excluded };
}

/**
 * Where the private (privacy-red) notes of a backup go, by the brain's "Private notes on push" rule
 * (`privateNotes` in _brain/card.json, as for `cairn brain sync --push`; the backup copy is never encrypted):
 *   auto   (default) only to a remote a stranger cannot read: a private repository or a folder. A public
 *          remote, or one that cannot be checked, stops the backup (fail closed).
 *   local, block  never in a backup: they are left out and listed.
 * Returns { keptLocal: [files] } or throws.
 */
function privateNotesPlan(brain, remote, red, visibility) {
  if (!red.length) return { keptLocal: [] };
  const rule = readCard(brain).card?.privateNotes ?? 'auto';
  if (rule === 'local' || rule === 'block') return { keptLocal: red };
  const { visibility: seen } = (visibility ?? remoteVisibility)(remote);
  if (seen === 'private' || seen === 'local') return { keptLocal: [] };
  const why = seen === 'public' ? 'the backup remote can be read by anyone' : 'Cairn could not check that the backup remote is private';
  throw new Error(`Backup refused: ${red.length === 1 ? '1 private (privacy-red) note' : `${red.length} private (privacy-red) notes`} would be pushed and ${why}. Nothing was pushed. Make the repository private, or keep private notes on this computer (privateNotes: "local" in _brain/card.json, the brain's Settings tab).`);
}

/** What `cairn backup run` leaves out without stopping: the index cache, and private notes kept local by rule. */
function statusExcluded(brain) {
  const { red, excluded } = scanBrain(brain);
  const rule = readCard(brain).card?.privateNotes ?? 'auto';
  if (rule === 'local' || rule === 'block') for (const file of red) excluded.add(resolve(brain, file));
  return excluded;
}

const copyFilter = (excluded) => (source) => basename(source) !== '.git' && !excluded.has(resolve(source));

export function initBackup({ home, remote } = {}) {
  const root = cairnHome(home);
  const safeRemote = validateGitRemote(remote);
  const configPath = join(root, 'config.json');
  mkdirSync(root, { recursive: true });
  withFileLock(configPath, () => {
    const config = readJson(configPath, {});
    config.backup = { remote: safeRemote };
    writeFileAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  });
  return { path: configPath, remote: safeRemote };
}

export function runBackup(options = {}) {
  const started = performance.now();
  try {
    const result = backupNow(options);
    logEvent('backup.run', { ok: true, skipped: result.skipped?.length ?? 0, ms: performance.now() - started }, { home: options.home, env: options.env });
    return result;
  } catch (error) {
    logEvent('backup.run', { ok: false, ms: performance.now() - started, ...errorInfo(error) }, { home: options.home, env: options.env, level: 'error' });
    throw error;
  }
}

function backupNow({ home, vault, env = process.env, visibility = null } = {}) {
  const root = cairnHome(home, env);
  const configPath = join(root, 'config.json');
  const config = readJson(configPath);
  if (!config?.backup?.remote) throw new Error('Backup is not configured. Run cairn backup init --remote <url>.');
  const remote = validateGitRemote(config.backup.remote);
  const brain = assertBrainFolder(vaultRoot({ vault, env, root }));
  // A file that looks like it holds a secret stops the whole backup (the remote keeps the last one): the
  // file and line are named, never the text. Same rules as `cairn security scan` and the push checks.
  const { flagged, red, excluded } = scanBrain(brain);
  for (const { line, category } of scanLinesForSecrets(readFileSync(configPath))) flagged.push({ file: 'cairn/config.json', line, category });
  if (flagged.length) {
    const error = new Error(`Backup refused: ${flagged.length === 1 ? '1 finding' : `${flagged.length} findings`} that look like a secret or a key file: ${flagged.slice(0, 20).map(({ file, line, category }) => `${file}${line ? `:${line}` : ''} (${category})`).join(', ')}${flagged.length > 20 ? ', ...' : ''}. Nothing was pushed. Move the secret out of the brain (or reference where it is stored), then run the backup again.`);
    error.findings = flagged;
    throw error;
  }
  const { keptLocal } = privateNotesPlan(brain, remote, red, visibility);
  for (const file of keptLocal) excluded.add(resolve(brain, file));
  const skipped = keptLocal.map((file) => ({ file, reason: 'private (privacy-red) note: kept on this computer' }));

  const work = newTemp('cairn-backup');
  try {
    tempGit(work, ['init', '--quiet']);
    const copiedVault = join(work, 'vault');
    cpSync(brain, copiedVault, { recursive: true, filter: copyFilter(excluded) });
    mkdirSync(join(work, 'cairn'), { recursive: true });
    cpSync(configPath, join(work, 'cairn', 'config.json'));
    tempGit(work, ['add', '--all']);
    // The brain's own commit, when it is a git repository: `cairn backup status` counts the commits made since.
    const head = vaultHead(brain);
    const message = head ? `chore: backup personal brain\n\n${VAULT_HEAD} ${head}` : 'chore: backup personal brain';
    tempGit(work, ['-c', 'user.name=Cairn', '-c', 'user.email=cairn@localhost', 'commit', '-m', message, '--allow-empty']);
    tempGit(work, ['remote', 'add', '--', 'backup', assertNotOption(remote, 'backup remote')]);
    tempGit(work, ['push', '--force', 'backup', `HEAD:refs/heads/${BACKUP_BRANCH}`]);
    return { remote, vault: brain, commit: tempGit(work, ['rev-parse', 'HEAD']), skipped };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function configuredRemote(root) {
  const config = readJson(join(root, 'config.json'));
  return config?.backup?.remote ?? null;
}

function temporaryRepository(prefix) {
  const work = newTemp(prefix);
  tempGit(work, ['init', '--quiet']);
  return work;
}

// Fetches the backup branch head only (depth 1). Returns null when the remote has no backup yet.
function fetchBackup(work, remote) {
  let heads;
  try {
    heads = tempGit(work, ['ls-remote', '--heads', '--', remote, BACKUP_BRANCH]);
  } catch (error) {
    const reason = String(error.stderr ?? error.message).trim().split(/\r?\n/).filter(Boolean).at(-1) ?? 'git failed';
    throw Object.assign(new Error(`The backup remote cannot be read: ${reason}`), { code: 'UNREACHABLE' });
  }
  if (!heads) return null;
  tempGit(work, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--depth', '1', '--', remote, `refs/heads/${BACKUP_BRANCH}`]);
  const commit = tempGit(work, ['rev-parse', 'FETCH_HEAD']);
  const at = tempGit(work, ['log', '-1', '--format=%cI', 'FETCH_HEAD']);
  const body = tempGit(work, ['log', '-1', '--format=%B', 'FETCH_HEAD']);
  const head = new RegExp(`^${VAULT_HEAD} ([0-9a-f]{40,64})$`, 'm').exec(body)?.[1] ?? null;
  return { commit, at, vaultHead: head };
}

/**
 * `cairn backup status`: the last backup on the remote (commit, time) and what the brain has that
 * the backup does not: files added, modified or deleted since, and, for a brain that is a git
 * repository, its commits made since. Reads the remote (one shallow fetch), writes nothing outside
 * a temporary folder. `state`: not-configured | never | up-to-date | changes | unreachable.
 */
export function backupStatus({ home, vault, env = process.env } = {}) {
  const root = cairnHome(home, env);
  const configured = configuredRemote(root);
  if (!configured) {
    return { configured: false, state: 'not-configured', remote: null, branch: BACKUP_BRANCH, lastBackup: null, vault: null, notBackedUp: null, fix: 'cairn backup init --remote <url>' };
  }
  const remote = validateGitRemote(configured);
  const brain = vaultRoot({ vault, env, root });
  const brainPath = brain && existsSync(brain) && statSync(brain).isDirectory() ? resolve(brain) : null;
  // What `cairn backup run` (no --vault) backs up: the given or configured brain.
  const runFix = vault ? `cairn backup run --vault "${brainPath ?? vault}"` : brainPath ? 'cairn backup run' : 'cairn backup run --vault <brain>';
  const work = temporaryRepository('cairn-backup-status');
  try {
    let last;
    try {
      last = fetchBackup(work, remote);
    } catch (error) {
      if (error.code !== 'UNREACHABLE') throw error;
      return { configured: true, state: 'unreachable', remote, branch: BACKUP_BRANCH, lastBackup: null, vault: brainPath, notBackedUp: null, error: error.message, fix: 'check the remote address and your git sign-in, then run cairn backup status again' };
    }
    if (!last) {
      return { configured: true, state: 'never', remote, branch: BACKUP_BRANCH, lastBackup: null, vault: brainPath, notBackedUp: null, fix: runFix };
    }
    let notBackedUp = null;
    let note = null;
    if (brainPath) {
      // The brain as `cairn backup run` would copy it, staged over the backup's tree, then compared.
      tempGit(work, ['read-tree', 'FETCH_HEAD']);
      cpSync(brainPath, join(work, 'vault'), { recursive: true, filter: copyFilter(statusExcluded(brainPath)) });
      tempGit(work, ['add', '--all', '--', 'vault']);
      const lines = tempGit(work, ['-c', 'core.quotePath=false', 'diff', '--cached', '--no-renames', '--name-status', 'FETCH_HEAD', '--', 'vault']).split(/\r?\n/).filter(Boolean);
      const files = { added: [], modified: [], deleted: [] };
      for (const line of lines) {
        const [status, path] = line.split('\t');
        const name = path.replace(/^vault\//, '');
        if (status === 'A') files.added.push(name);
        else if (status === 'D') files.deleted.push(name);
        else files.modified.push(name);
      }
      let commits = null;
      const head = vaultHead(brainPath);
      if (head && last.vaultHead) {
        try { commits = Number(git(brainPath, ['rev-list', '--count', `${last.vaultHead}..HEAD`])); } catch { note = 'the commit the last backup was made from is not in this brain\'s history: commits not counted'; }
      } else if (head) note = 'the last backup does not record the brain\'s commit (made by an older Cairn): commits not counted';
      notBackedUp = { files, count: files.added.length + files.modified.length + files.deleted.length, commits };
    } else note = brain ? `brain folder ${brain} not found: local changes not compared` : 'no brain given (--vault, CAIRN_BRAIN or cairn config set vault): local changes not compared';
    const changed = notBackedUp && (notBackedUp.count > 0 || (notBackedUp.commits ?? 0) > 0);
    return {
      configured: true,
      state: notBackedUp === null ? 'unknown-local' : changed ? 'changes' : 'up-to-date',
      remote,
      branch: BACKUP_BRANCH,
      lastBackup: { commit: last.commit, at: last.at, vaultHead: last.vaultHead },
      vault: brainPath,
      notBackedUp,
      ...(note ? { note } : {}),
      ...(changed ? { fix: runFix } : {}),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * `cairn backup restore`: copies the brain of the last backup on `from` (default: the configured
 * remote) into `to`, which must be missing or empty (never overwritten), then lints it like
 * `cairn brain lint`. The Cairn config.json the backup also holds is not restored.
 */
export function restoreBackup({ home, from, to, env = process.env } = {}) {
  const root = cairnHome(home, env);
  if (typeof to !== 'string' || !to.trim()) throw new Error('backup restore requires --to <empty folder>');
  const target = resolve(to);
  const empty = () => !existsSync(target) || (statSync(target).isDirectory() && readdirSync(target).length === 0);
  if (!empty()) throw new Error(`Refusing to restore into ${target}: it is not an empty folder. Nothing was written.`);
  const source = from ?? configuredRemote(root);
  if (!source) throw new Error('No backup remote: pass --from <remote> or run cairn backup init --remote <url>.');
  const remote = validateGitRemote(source);
  const work = temporaryRepository('cairn-backup-restore');
  try {
    const last = fetchBackup(work, remote);
    if (!last) throw new Error(`${remote} has no ${BACKUP_BRANCH} branch: no backup to restore.`);
    tempGit(work, ['checkout', '--quiet', 'FETCH_HEAD']);
    const backedUp = join(work, 'vault');
    if (!existsSync(backedUp)) throw new Error(`The backup ${last.commit} holds no vault folder: nothing to restore.`);
    if (!empty()) throw new Error(`Refusing to restore into ${target}: it is not an empty folder any more. Nothing was written.`);
    mkdirSync(target, { recursive: true });
    // Copy entry by entry: Node 24 cpSync with errorOnExist refuses an existing (empty) target folder.
    for (const entry of readdirSync(backedUp)) cpSync(join(backedUp, entry), join(target, entry), { recursive: true, force: false, errorOnExist: true });
    let files = 0;
    const count = (directory) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) count(join(directory, entry.name));
        else files += 1;
      }
    };
    count(target);
    let lint;
    try {
      const findings = lintVaultNotes(target);
      lint = { ok: findings.length === 0, count: findings.length, findings };
    } catch (error) {
      lint = { ok: false, count: 1, findings: [], error: error.message };
    }
    return {
      restored: target,
      remote,
      branch: BACKUP_BRANCH,
      backup: { commit: last.commit, at: last.at },
      files,
      lint,
      notRestored: existsSync(join(work, 'cairn', 'config.json')) ? ['cairn/config.json (your Cairn settings at backup time; your current ~/.cairn/config.json stays)'] : [],
      next: `cairn config set vault ${target}`,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const BACKUP_REF = 'refs/heads/cairn-backup';

function gitQuiet(cwd, args) {
  return String(safeGit(cwd, args, { timeout: 120_000, check: false })).trim();
}

const lastLine = (error) => String(error?.stderr || error?.message || error).trim().split(/\r?\n/).filter(Boolean).at(-1)
  ?.replace(/https:\/\/[^/@\s]+@/g, 'https://') ?? 'git failed';

/**
 * When the last private brain backup was made: reads the `cairn-backup` branch of the configured
 * remote (the one `cairn backup run` pushes to; `ls-remote`, then a depth-1 fetch of that commit
 * into a temporary folder for its date). Writes nothing outside that folder.
 * Returns { configured, remote, reachable, lastBackup (ISO or null), commit, error }.
 */
export function lastBackup({ home, env = process.env, git = gitQuiet } = {}) {
  const config = readJson(join(cairnHome(home, env), 'config.json'), {}) ?? {};
  if (!config.backup?.remote) return { configured: false, remote: null, reachable: null, lastBackup: null, commit: null, error: null };
  let remote;
  try {
    remote = validateGitRemote(config.backup.remote);
  } catch (error) {
    return { configured: true, remote: null, reachable: false, lastBackup: null, commit: null, error: error.message };
  }
  const work = newTemp('cairn-backup-watch');
  try {
    git(work, ['init', '--quiet']);
    let heads;
    try {
      heads = git(work, ['ls-remote', '--', remote, BACKUP_REF]);
    } catch (error) {
      return { configured: true, remote, reachable: false, lastBackup: null, commit: null, error: lastLine(error) };
    }
    const commit = heads.split(/\s+/)[0] || null;
    if (!commit) return { configured: true, remote, reachable: true, lastBackup: null, commit: null, error: null };
    try {
      git(work, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--depth', '1', '--', remote, BACKUP_REF]);
      return { configured: true, remote, reachable: true, lastBackup: git(work, ['log', '-1', '--format=%cI', 'FETCH_HEAD']), commit, error: null };
    } catch (error) {
      return { configured: true, remote, reachable: false, lastBackup: null, commit, error: lastLine(error) };
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

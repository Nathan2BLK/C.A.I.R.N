import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { lintVaultNotes } from '../brain/lint.mjs';
import { cairnHome, readJson } from './state.mjs';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { scanForSecrets, validateGitRemote } from './security.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function vaultRoot(options) {
  return options.vault ?? options.env?.CAIRN_BRAIN ?? process.env.CAIRN_BRAIN;
}

export const BACKUP_BRANCH = 'cairn-backup';
const VAULT_HEAD = 'Vault-Head:';

function vaultHead(vault) {
  if (!existsSync(join(vault, '.git'))) return null;
  try { return git(vault, ['rev-parse', '--verify', 'HEAD']); } catch { return null; }
}

function scanTree(root, relative = '') {
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const local = join(relative, entry.name);
    const path = join(root, local);
    if (entry.isDirectory()) scanTree(root, local);
    else if (entry.isFile()) {
      const findings = scanForSecrets(readFileSync(path));
      if (findings.length) throw new Error(`Secret detected in ${local}: ${findings.join(', ')}`);
    }
  }
}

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

export function runBackup({ home, vault, env = process.env } = {}) {
  const root = cairnHome(home, env);
  const configPath = join(root, 'config.json');
  const config = readJson(configPath);
  if (!config?.backup?.remote) throw new Error('Backup is not configured. Run cairn backup init --remote <url>.');
  const remote = validateGitRemote(config.backup.remote);
  const brain = vaultRoot({ vault, env });
  if (!brain || !existsSync(brain) || !statSync(brain).isDirectory()) throw new Error('No brain vault found');
  scanTree(brain);
  const configFindings = scanForSecrets(readFileSync(configPath));
  if (configFindings.length) throw new Error(`Secret detected in ${configPath}: ${configFindings.join(', ')}`);

  const work = join(tmpdir(), `cairn-backup-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(work, { recursive: true });
    git(work, ['init']);
    const copiedVault = join(work, 'vault');
    cpSync(brain, copiedVault, { recursive: true, filter: (source) => basename(source) !== '.git' });
    mkdirSync(join(work, 'cairn'), { recursive: true });
    cpSync(configPath, join(work, 'cairn', 'config.json'));
    git(work, ['add', '--all']);
    // The brain's own commit, when it is a git repository: `cairn backup status` counts the commits made since.
    const head = vaultHead(brain);
    const message = head ? `chore: backup personal brain\n\n${VAULT_HEAD} ${head}` : 'chore: backup personal brain';
    git(work, ['-c', 'user.name=Cairn', '-c', 'user.email=cairn@localhost', 'commit', '-m', message, '--allow-empty']);
    git(work, ['remote', 'add', 'backup', remote]);
    git(work, ['push', '--force', 'backup', `HEAD:refs/heads/${BACKUP_BRANCH}`]);
    return { remote, commit: git(work, ['rev-parse', 'HEAD']) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function configuredRemote(root) {
  const config = readJson(join(root, 'config.json'));
  return config?.backup?.remote ?? null;
}

function temporaryRepository(prefix) {
  const work = join(tmpdir(), `${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(work, { recursive: true });
  git(work, ['init', '--quiet']);
  return work;
}

// Fetches the backup branch head only (depth 1). Returns null when the remote has no backup yet.
function fetchBackup(work, remote) {
  let heads;
  try {
    heads = git(work, ['ls-remote', '--heads', remote, BACKUP_BRANCH]);
  } catch (error) {
    const reason = String(error.stderr ?? error.message).trim().split(/\r?\n/).filter(Boolean).at(-1) ?? 'git failed';
    throw Object.assign(new Error(`The backup remote cannot be read: ${reason}`), { code: 'UNREACHABLE' });
  }
  if (!heads) return null;
  git(work, ['fetch', '--quiet', '--no-tags', '--depth', '1', remote, `refs/heads/${BACKUP_BRANCH}`]);
  const commit = git(work, ['rev-parse', 'FETCH_HEAD']);
  const at = git(work, ['log', '-1', '--format=%cI', 'FETCH_HEAD']);
  const body = git(work, ['log', '-1', '--format=%B', 'FETCH_HEAD']);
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
  const brain = vaultRoot({ vault, env });
  const brainPath = brain && existsSync(brain) && statSync(brain).isDirectory() ? resolve(brain) : null;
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
      return { configured: true, state: 'never', remote, branch: BACKUP_BRANCH, lastBackup: null, vault: brainPath, notBackedUp: null, fix: 'cairn backup run --vault <brain>' };
    }
    let notBackedUp = null;
    let note = null;
    if (brainPath) {
      // The brain as `cairn backup run` would copy it, staged over the backup's tree, then compared.
      git(work, ['read-tree', 'FETCH_HEAD']);
      cpSync(brainPath, join(work, 'vault'), { recursive: true, filter: (source) => basename(source) !== '.git' });
      git(work, ['add', '--all', '--', 'vault']);
      const lines = git(work, ['-c', 'core.quotePath=false', 'diff', '--cached', '--no-renames', '--name-status', 'FETCH_HEAD', '--', 'vault']).split(/\r?\n/).filter(Boolean);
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
    } else note = brain ? `brain folder ${brain} not found: local changes not compared` : 'no brain given (--vault or CAIRN_BRAIN): local changes not compared';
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
      ...(changed ? { fix: 'cairn backup run --vault <brain>' } : {}),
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
    git(work, ['checkout', '--quiet', 'FETCH_HEAD']);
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
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  }).trim();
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
  const work = join(tmpdir(), `cairn-backup-watch-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    mkdirSync(work, { recursive: true });
    git(work, ['init', '--quiet']);
    let heads;
    try {
      heads = git(work, ['ls-remote', remote, BACKUP_REF]);
    } catch (error) {
      return { configured: true, remote, reachable: false, lastBackup: null, commit: null, error: lastLine(error) };
    }
    const commit = heads.split(/\s+/)[0] || null;
    if (!commit) return { configured: true, remote, reachable: true, lastBackup: null, commit: null, error: null };
    try {
      git(work, ['fetch', '--quiet', '--no-tags', '--depth', '1', remote, BACKUP_REF]);
      return { configured: true, remote, reachable: true, lastBackup: git(work, ['log', '-1', '--format=%cI', 'FETCH_HEAD']), commit, error: null };
    } catch (error) {
      return { configured: true, remote, reachable: false, lastBackup: null, commit, error: lastLine(error) };
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

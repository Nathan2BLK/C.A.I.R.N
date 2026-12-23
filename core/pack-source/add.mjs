// `cairn pack add | update | remove`: external packs in the Cairn home, pinned in packs.lock.json.
// A pack is fetched into a temporary folder, checked against the pack contract (fail closed), then
// copied to <home>/packs/<id> and pinned by version and content hash. Nothing is enabled here, and
// nothing from the pack is ever executed.
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { retrySync } from '../fs/atomic.mjs';
import { cairnHome } from '../install/state.mjs';
import { packSelection, readPackRecords } from '../packs.mjs';
import { PERSONAL_PACK } from '../personal/pack.mjs';
import { gitArgs, safeConfigArgs } from '../security/git.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { hashDirectory, SHA256 } from '../spec/hash.mjs';
import { LockError, isExternalSource, lockPath, readLock, removeLockEntry, sourceProblem, upsertLockEntry, writeLock } from '../spec/lock.mjs';
import { validatePack } from './validate.mjs';
import { capabilityDiff, packCapabilities } from './capabilities.mjs';

export class PackSourceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'PackSourceError';
    this.code = code;
    Object.assign(this, details);
  }
}
const refuse = (code, message, details) => { throw new PackSourceError(code, `Refused: ${message}`, details); };

const REF = /^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$/;
const COMMIT = /^[0-9a-f]{40}$/;

/**
 * What a `cairn pack add` argument names: a git repository over https, or a local folder.
 * @returns {{kind: 'git', url: string, source: string} | {kind: 'folder', path: string}}
 */
export function parsePackSource(text) {
  if (typeof text !== 'string' || text === '') refuse('source-invalid', 'pack add needs a git https URL or a folder.');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^git@/.test(text)) {
    const url = text.replace(/^git\+/, '');
    const source = `git+${url}`;
    if (!/^https:\/\//i.test(url)) refuse('source-invalid', 'a pack is added over https (git+https://host/owner/repository); ssh, http, git and file URLs are not read.');
    const problem = sourceProblem(source);
    if (problem) refuse('source-invalid', `the pack source ${problem}.`);
    if (new URL(url).hash || new URL(url).search) refuse('source-invalid', 'the pack source must not have a query or fragment; pass the tag or commit with --ref.');
    return { kind: 'git', url, source };
  }
  return { kind: 'folder', path: resolve(text) };
}

// No password prompt, but the user's whole git config: the system file is kept because Git for Windows
// declares the credential manager there (credential.helper=manager), and without it a private
// repository that `git ls-remote` reads fine is refused. Hooks, links, submodules and ext:: stay off below.
export const gitEnv = (env = process.env) => {
  const { GIT_CONFIG_NOSYSTEM: _ignored, ...rest } = env;
  return { ...rest, GIT_TERMINAL_PROMPT: '0' };
};
// Every git command goes through core/security/git.mjs (absolute git, no hooks, repository config checked).
export const defaultGit = (args, options = {}) => gitArgs(args, { timeout: 120_000, ...options });

/**
 * What a failed fetch most likely means, from git's own words: `auth` (not signed in to the host, or
 * no access to the repository), `ref` (the tag or commit does not exist) or `network`. Returns
 * { kind, text } with what to do next, or null. Cairn never asks for or keeps a password: git and
 * its credential helper sign in.
 */
export function fetchHint(stderr, { url, ref } = {}) {
  const text = String(stderr ?? '');
  let host = 'the host';
  try { host = new URL(url).host; } catch { /* keep the generic name */ }
  // Network first: a proxy that refuses the tunnel also answers 403.
  if (/Could not resolve host|Failed to connect|Connection timed out|Operation timed out|Connection refused|CONNECT tunnel failed|Proxy CONNECT aborted|SSL certificate problem/i.test(text)) {
    return { kind: 'network', text: `${host} could not be reached: check the network, VPN or proxy (HTTPS_PROXY), then try again.` };
  }
  if (/terminal prompts disabled|could not read (Username|Password)|Authentication failed|HTTP Basic: Access denied|\b(401|403)\b|Repository not found|not found or you do not have access|SAML|SSO/i.test(text)) {
    return { kind: 'auth', text: `Git could not sign in to ${host}, or this account cannot read the repository. Sign in once with your git credential manager (for example run \`git ls-remote ${url}\` in a terminal and complete the sign-in), check that the account has access to the repository, then try again. Cairn never asks for or stores a password.` };
  }
  if (ref && /couldn't find remote ref|not our ref|unadvertised object|invalid refspec|no such ref/i.test(text)) {
    return { kind: 'ref', text: `${host} has no tag, branch or commit named ${ref}: check the name (tags are case-sensitive).` };
  }
  return null;
}

/**
 * Fetches `url` at `ref` (a tag, a branch or a full commit id; the default branch when absent) into
 * the empty folder `target`, without hooks, submodules or links. Returns the commit that was read.
 * `git` is a seam for tests: (args, options) => stdout.
 */
export function fetchGitPack({ url, ref, target, git = defaultGit, what = 'pack' }) {
  if (ref !== undefined && (!REF.test(ref) || ref.includes('..'))) refuse('ref-invalid', `--ref ${JSON.stringify(ref)} is not a tag, branch or commit name.`);
  const safe = safeConfigArgs({ symlinks: false });
  try {
    git([...safe, 'init', '--quiet', '--', target]);
    git([...safe, '-C', target, 'fetch', '--quiet', '--depth', '1', '--no-tags', '--no-recurse-submodules', url, ref ?? 'HEAD']);
    git([...safe, '-C', target, 'checkout', '--quiet', '--detach', 'FETCH_HEAD']);
    const commit = git([...safe, '-C', target, 'rev-parse', 'HEAD']).trim();
    if (!COMMIT.test(commit)) refuse('fetch-failed', `git did not report a commit for the ${what}.`);
    return { commit };
  } catch (error) {
    if (error instanceof PackSourceError) throw error;
    const stderr = String(error.stderr ?? error.message ?? '').replace(/https:\/\/[^/@\s]+@/g, 'https://');
    const detail = stderr.trim().split('\n').at(-1) ?? '';
    const hint = fetchHint(stderr, { url, ref });
    return refuse('fetch-failed', `the ${what} could not be fetched from ${url}${ref ? ` at ${ref}` : ''}${detail ? ` (${detail})` : ''}.${hint ? ` ${hint.text}` : ''}`, hint ? { hint: hint.kind } : {});
  }
}

function copyFolder(from, to) {
  cpSync(from, to, {
    recursive: true,
    filter: (path) => {
      const name = path.split(sep).at(-1);
      if (name === '.git' || name === 'node_modules') return false;
      return !lstatSync(path).isSymbolicLink();
    },
  });
}

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

// Fetch or copy the source into a temporary folder; the caller removes `work`.
export function stage({ parsed, ref, git }) {
  const work = mkdtempSync(join(tmpdir(), 'cairn-pack-'));
  const staged = join(work, 'pack');
  try {
    if (parsed.kind === 'git') {
      const checkout = join(work, 'checkout');
      mkdirSync(checkout);
      const { commit } = fetchGitPack({ url: parsed.url, ref, target: checkout, git });
      copyFolder(checkout, staged);
      return { work, staged, commit };
    }
    if (ref !== undefined) refuse('ref-invalid', '--ref applies to a git source, not to a folder.');
    if (!existsSync(parsed.path) || !lstatSync(parsed.path).isDirectory()) refuse('source-invalid', `${parsed.path} is not a folder.`);
    copyFolder(parsed.path, staged);
    return { work, staged, commit: null };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

export function checked({ staged, sha256, strict, layer = 'contribution' }) {
  const report = validatePack(staged, { strict, layer });
  if (!report.ok) {
    const blocking = report.findings.filter(({ severity }) => severity === 'error' || (strict && severity === 'warn'));
    refuse('pack-invalid', `the pack does not meet the pack contract (${report.contract}): ${blocking.map(({ message }) => message).join(' ')}`, { report });
  }
  if (sha256 !== undefined) {
    if (!SHA256.test(sha256)) refuse('hash-invalid', '--sha256 takes 64 lowercase hex characters.');
    if (sha256 !== report.pack.sha256) refuse('hash-mismatch', `the pack's content hash is ${report.pack.sha256}, not the expected ${sha256}. Nothing was installed.`, { report });
  }
  return report;
}

export function currentLock(root) {
  const path = safeHomePath(root, 'packs.lock.json');
  const lock = readLock(path);
  if (!lock.ok) refuse('lock-invalid', `${path} is not valid (${lock.problems.map((item) => `${item.path} ${item.message}`).join('; ')}); fix or delete it first.`);
  return { path, lock: lock.lock };
}

// Put `staged` at <home>/packs/<id>, replacing what is there only once the new copy is complete.
// Windows: an antivirus or the search indexer reading a file of the folder makes a rename fail for a moment.
export function place(root, id, staged, { rename = renameSync } = {}) {
  const move = (from, to) => retrySync(() => rename(from, to));
  const target = safeHomePath(root, join('packs', id));
  mkdirSync(join(root, 'packs'), { recursive: true });
  const incoming = safeHomePath(root, join('packs', `.incoming-${id}-${process.pid}`));
  const outgoing = safeHomePath(root, join('packs', `.outgoing-${id}-${process.pid}`));
  rmSync(incoming, { recursive: true, force: true });
  copyFolder(staged, incoming);
  const had = existsSync(target);
  if (had) move(target, outgoing);
  try {
    move(incoming, target);
  } catch (error) {
    if (had) move(outgoing, target);
    rmSync(incoming, { recursive: true, force: true });
    throw error;
  }
  if (had) retrySync(() => rmSync(outgoing, { recursive: true, force: true }));
  return target;
}

const summary = (report) => ({
  id: report.pack.id, version: report.pack.version, sha256: report.pack.sha256, title: report.pack.title,
  contributes: report.pack.contributes, agents: report.pack.agents, skills: report.pack.skills, mcp: report.pack.mcp,
  capabilities: report.pack.capabilities,
  ...(report.pack.card ? { card: report.pack.card } : {}),
});
const notes = (report) => report.findings.filter(({ severity }) => severity !== 'error').map(({ rule, severity, message }) => ({ rule, severity, message }));

/**
 * Adds an external pack: fetch, validate, copy, pin. The pack is not enabled.
 * @returns {{added: object, source: string, ref?: string, commit?: string, path: string, dryRun: boolean, enabled: false, findings: object[], next: string[]}}
 */
export function addPack({ home, source, ref, sha256, strict = false, dryRun = false, org = false, git } = {}) {
  const root = cairnHome(home);
  const parsed = parsePackSource(source);
  const { work, staged, commit } = stage({ parsed, ref, git });
  try {
    const layer = org ? 'org' : 'contribution';
    const report = checked({ staged, sha256, strict, layer });
    const { id } = report.pack;
    if (id === PERSONAL_PACK) refuse('pack-id-reserved', 'the id "personal" is the user layer.');
    const records = readPackRecords({ home: root });
    const existing = records.find((record) => record.id === id);
    if (existing?.origin === 'repo') refuse('pack-id-taken', `Cairn already ships a pack named ${id}; an external pack cannot replace it.`);
    const { path: lockFile, lock } = currentLock(root);
    const lockSource = parsed.kind === 'git' ? parsed.source : `home:packs/${id}`;
    const locked = lock.packs.find((entry) => entry.id === id);
    if (existing || locked) {
      refuse('pack-exists', `pack ${id} is already added${locked ? ` from ${locked.source}` : ''}. Use \`cairn pack update ${id}\` to move it to another version, or \`cairn pack remove ${id}\` first.`);
    }
    const entry = {
      id, source: lockSource, version: report.pack.version, sha256: report.pack.sha256, layer,
      ...(parsed.kind === 'git' && ref ? { ref } : {}), ...(commit ? { commit } : {}),
    };
    let next;
    try { next = upsertLockEntry(lock, entry).lock; } catch (error) {
      if (error instanceof LockError) refuse('lock-conflict', error.message.replace(/^Refused: /, ''));
      throw error;
    }
    const target = join(root, 'packs', id);
    if (!dryRun) {
      place(root, id, staged);
      writeLock(lockFile, next);
    }
    return {
      added: summary(report), source: lockSource, ...(entry.ref ? { ref: entry.ref } : {}), ...(commit ? { commit } : {}),
      path: target, layer, dryRun, enabled: false, findings: notes(report),
      next: [`cairn pack enable ${id}`, 'cairn install --apply'],
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Moves an added pack to what its source holds now (or at `ref`): fetch, validate, replace, pin again.
 * A pack added from a folder needs `source` (the folder) again. Enabled state is kept.
 * When the new version can do more than the installed one (core/pack-source/capabilities.mjs: a new MCP
 * command, an auto-approve request, a skill that pre-approves tools or runs commands, an agent tool), the
 * update is refused (`pack-capabilities-grew`, with the diff) unless `yes`: the user saw the diff and agreed.
 * `expectCommit`: the commit an update check saw; another one (a tag moved since) is refused.
 */
export function updatePack({ home, id, source, ref, sha256, strict = false, dryRun = false, yes = false, expectCommit, git } = {}) {
  const root = cairnHome(home);
  const { path: lockFile, lock } = currentLock(root);
  const locked = lock.packs.find((entry) => entry.id === id);
  if (!locked || !isExternalSource(locked)) refuse('pack-unknown', `${id} is not a pack added with \`cairn pack add\`.`);
  const fromGit = locked.source.startsWith('git+');
  if (!fromGit && !source) refuse('source-invalid', `pack ${id} was added from a folder; pass the folder again: cairn pack update ${id} <folder>.`);
  const parsed = source ? parsePackSource(source) : { kind: 'git', url: locked.source.replace(/^git\+/, ''), source: locked.source };
  const nextSource = parsed.kind === 'git' ? parsed.source : `home:packs/${id}`;
  if (nextSource !== locked.source) refuse('source-changed', `pack ${id} is pinned to ${locked.source}; to take it from another source, run \`cairn pack remove ${id}\` then \`cairn pack add\`.`);
  const wantedRef = parsed.kind === 'git' ? ref ?? locked.ref : ref;
  const { work, staged, commit } = stage({ parsed, ref: wantedRef, git });
  try {
    const report = checked({ staged, sha256, strict, layer: locked.layer === 'org' ? 'org' : 'contribution' });
    if (report.pack.id !== id) refuse('pack-id-changed', `the source now holds pack ${report.pack.id}, not ${id}. Nothing was changed.`);
    if (expectCommit && commit && commit !== expectCommit) {
      refuse('pack-commit-moved', `${wantedRef ?? 'the default branch'} of ${id} now points at commit ${commit.slice(0, 12)}, not ${expectCommit.slice(0, 12)} as the update check saw. Nothing was changed: check the source, then run \`cairn pack update ${id}\` to review it.`);
    }
    const capabilities = capabilityDiff(packCapabilities(join(root, 'packs', id)), report.pack.capabilities);
    if (capabilities.grew && !yes && !dryRun) {
      refuse('pack-capabilities-grew', `the new version of ${id} can do more than the installed one; nothing was changed. Review what it adds, then confirm (\`cairn pack update ${id} --yes\`, or Update in the hub):\n${capabilities.added.map((fact) => `  + ${fact}`).join('\n')}`, { capabilities });
    }
    const { sha256: _sha, version: _version, ref: _ref, commit: _commit, ...kept } = locked;
    const entry = {
      ...kept, version: report.pack.version, sha256: report.pack.sha256,
      ...(parsed.kind === 'git' && wantedRef ? { ref: wantedRef } : {}), ...(commit ? { commit } : {}),
    };
    const changed = entry.sha256 !== locked.sha256 || entry.version !== locked.version || !existsSync(join(root, 'packs', id));
    if (!dryRun && (changed || entry.ref !== locked.ref || entry.commit !== locked.commit)) {
      if (changed) place(root, id, staged);
      writeLock(lockFile, upsertLockEntry(lock, entry).lock);
    }
    return {
      updated: summary(report), changed, dryRun,
      from: { version: locked.version, sha256: locked.sha256, ...(locked.ref ? { ref: locked.ref } : {}) },
      to: { version: entry.version, sha256: entry.sha256, ...(entry.ref ? { ref: entry.ref } : {}), ...(commit ? { commit } : {}) },
      findings: notes(report), capabilities,
      next: changed ? ['cairn install --apply'] : [],
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Removes an added pack and its pin. Refused while the pack is enabled. */
export function removePack({ home, id, dryRun = false } = {}) {
  const root = cairnHome(home);
  if (id === PERSONAL_PACK) refuse('pack-id-reserved', 'the personal pack is yours; Cairn does not remove it.');
  const { path: lockFile, lock } = currentLock(root);
  const locked = lock.packs.find((entry) => entry.id === id);
  const dir = join(root, 'packs', id);
  const present = existsSync(dir) && inside(join(root, 'packs'), dir) && !readdirSync(join(root, 'packs')).every((name) => name !== id);
  const external = locked ? isExternalSource(locked) : present;
  if (!external || (!locked && !present)) refuse('pack-unknown', `${id} is not a pack added with \`cairn pack add\`.`);
  if (packSelection({ home: root }).names.includes(id)) refuse('pack-enabled', `pack ${id} is enabled; run \`cairn pack disable ${id}\` and \`cairn install --apply\` first.`);
  if (!dryRun) {
    if (present) rmSync(safeHomePath(root, join('packs', id)), { recursive: true, force: true });
    if (locked) writeLock(lockFile, removeLockEntry(lock, id).lock);
  }
  return { removed: id, dryRun, ...(locked ? { source: locked.source, version: locked.version } : {}) };
}

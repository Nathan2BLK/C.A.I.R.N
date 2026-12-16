// Keeping added packs current: `cairn pack outdated | update --all | sync`.
// - checkPackUpdates asks each git source what it holds now (`git ls-remote`, nothing is downloaded or
//   changed) and keeps the answer in <home>/packs-updates.json, which the hub and the maintenance job read.
// - applyPackUpdates moves packs to what the check found, through updatePack (fetch, contract, hash pin).
// - syncPacks puts back every pack that packs.lock.json pins but that is missing or changed on disk, at
//   the pinned commit and content hash (a new computer, a deleted folder, a hand edit).
// Nothing here enables a pack or runs anything from one.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cairnHome } from '../install/state.mjs';
import { safeConfigArgs } from '../security/git.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { hashDirectory } from '../spec/hash.mjs';
import { isExternalSource } from '../spec/lock.mjs';
import { compareVersions, parseVersion } from '../spec/semver.mjs';
import { PackSourceError, checked, currentLock, defaultGit, fetchHint, place, stage, updatePack } from './add.mjs';
import { parseJson } from '../fs/json.mjs';

export const UPDATES_SCHEMA = 'cairn.pack-updates/1';
export const UPDATES_FILE = 'packs-updates.json';
const COMMIT = /^[0-9a-f]{40}$/;
const TAG_VERSION = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

const gitPacks = (lock) => lock.packs.filter((entry) => isExternalSource(entry) && entry.source.startsWith('git+'));
const urlOf = (entry) => entry.source.replace(/^git\+/, '');
const tagVersion = (name) => { const match = TAG_VERSION.exec(name); return match ? parseVersion(match[1]) : null; };
const scrub = (text) => String(text ?? '').replace(/https:\/\/[^/@\s]+@/g, 'https://');

/**
 * Reads `git ls-remote` output: { head, heads: Map<name, commit>, tags: Map<name, commit> }.
 * An annotated tag's peeled line (`refs/tags/v1^{}`) wins over the tag object.
 */
export function parseLsRemote(text) {
  const heads = new Map();
  const tags = new Map();
  const peeled = new Map();
  let head = null;
  for (const line of String(text ?? '').split('\n')) {
    const [commit, name] = line.trim().split(/\s+/);
    if (!commit || !name || !COMMIT.test(commit)) continue;
    if (name === 'HEAD') head = commit;
    else if (name.startsWith('refs/heads/')) heads.set(name.slice(11), commit);
    else if (name.startsWith('refs/tags/')) {
      const tag = name.slice(10);
      if (tag.endsWith('^{}')) peeled.set(tag.slice(0, -3), commit); else tags.set(tag, commit);
    }
  }
  for (const [tag, commit] of peeled) tags.set(tag, commit);
  return { head, heads, tags };
}

/** The newest version tag, prereleases only when `pre` is true: { ref, commit, version } or null. */
export function newestTag(tags, { pre = false } = {}) {
  let best = null;
  for (const [ref, commit] of tags) {
    const version = tagVersion(ref);
    if (!version || (version.pre && !pre)) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { ref, commit, version };
  }
  return best;
}

/**
 * What the remote offers for one lock entry. `track` says how the pin follows its source:
 * `version-tag` (a vX.Y.Z tag: the newest version tag is proposed), `branch` and `default` (the branch
 * tip), `tag` (another tag: proposed again only if it was moved), `commit` (a fixed commit: never moved).
 */
// A tag now on another commit than the one pinned was moved (re-tagged, or force-pushed): that is not a
// release, and it is never applied without the user (`moved`).
const movedTag = (row) => (row.update && row.commit ? { ...row, moved: true } : row);

export function compareRemote(entry, remote) {
  const ref = entry.ref ?? null;
  const base = { id: entry.id, source: entry.source, ref, commit: entry.commit ?? null, version: entry.version };
  const at = (track, latest) => ({
    ...base, track, latest,
    update: Boolean(latest && latest.commit && latest.commit !== entry.commit),
  });
  if (ref === null) return remote.head ? at('default', { ref: null, commit: remote.head }) : { ...base, track: 'default', latest: null, update: false, error: { kind: 'ref', text: 'The repository has no default branch.' } };
  if (COMMIT.test(ref)) {
    const tag = newestTag(remote.tags);
    return { ...base, track: 'commit', latest: null, update: false, ...(tag ? { newestTag: tag.ref } : {}) };
  }
  const current = tagVersion(ref);
  if (current && remote.tags.has(ref)) {
    const best = newestTag(remote.tags, { pre: Boolean(current.pre) });
    if (best && compareVersions(best.version, current) > 0) {
      return { ...at('version-tag', { ref: best.ref, commit: best.commit }), update: true, ...(best.version.major !== current.major ? { major: true } : {}) };
    }
    return movedTag(at('version-tag', { ref, commit: remote.tags.get(ref) }));
  }
  if (remote.heads.has(ref)) return at('branch', { ref, commit: remote.heads.get(ref) });
  if (remote.tags.has(ref)) return movedTag(at('tag', { ref, commit: remote.tags.get(ref) }));
  return { ...base, track: 'unknown', latest: null, update: false, error: { kind: 'ref', text: `The repository no longer has a tag or branch named ${ref}.` } };
}

function writeJson(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

/** The last check, from <home>/packs-updates.json, or null when there is none or it cannot be read. */
export function readPackUpdates({ home } = {}) {
  const path = join(cairnHome(home), UPDATES_FILE);
  if (!existsSync(path)) return null;
  try {
    const value = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return value?.schema === UPDATES_SCHEMA && Array.isArray(value.packs) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Asks every git pack's repository what it holds now, without downloading or changing anything.
 * One failing repository does not stop the others: its row carries `error: { kind, text }`.
 * Writes <home>/packs-updates.json unless `save` is false.
 * @returns {{schema: string, checkedAt: string, packs: object[], available: number, failed: number}}
 */
export function checkPackUpdates({ home, ids, git = defaultGit, save = true, now = () => new Date() } = {}) {
  const root = cairnHome(home);
  const { lock } = currentLock(root);
  const wanted = ids?.length ? new Set(ids) : null;
  const entries = gitPacks(lock).filter((entry) => !wanted || wanted.has(entry.id));
  if (wanted) {
    const unknown = [...wanted].filter((id) => !entries.some((entry) => entry.id === id));
    if (unknown.length) throw new PackSourceError('pack-unknown', `Refused: ${unknown.join(', ')} ${unknown.length === 1 ? 'is not a pack' : 'are not packs'} added from a git repository.`);
  }
  const safe = safeConfigArgs();
  const packs = entries.map((entry) => {
    const url = urlOf(entry);
    try {
      const remote = parseLsRemote(git([...safe, 'ls-remote', '--quiet', '--', url], { timeout: 60_000 }));
      return compareRemote(entry, remote);
    } catch (error) {
      const stderr = scrub(error.stderr ?? error.message);
      const hint = fetchHint(stderr, { url });
      const detail = stderr.trim().split('\n').at(-1) ?? '';
      return { id: entry.id, source: entry.source, ref: entry.ref ?? null, commit: entry.commit ?? null, version: entry.version, latest: null, update: false,
        error: { kind: hint?.kind ?? 'failed', text: hint?.text ?? `${url} could not be read${detail ? ` (${detail})` : ''}.` } };
    }
  });
  const previous = wanted ? readPackUpdates({ home: root }) : null;
  const kept = (previous?.packs ?? []).filter((row) => !packs.some((item) => item.id === row.id) && lock.packs.some((entry) => entry.id === row.id));
  const all = [...kept, ...packs].sort((a, b) => a.id.localeCompare(b.id));
  const result = {
    schema: UPDATES_SCHEMA, checkedAt: now().toISOString(), packs: all,
    available: all.filter((row) => row.update).length, failed: all.filter((row) => row.error).length,
  };
  if (save) writeJson(safeHomePath(root, UPDATES_FILE), result);
  return result;
}

// Refusals that are not failures: the update waits for the user to review it.
const NEEDS_REVIEW = new Set(['pack-capabilities-grew', 'pack-commit-moved']);

/**
 * Moves packs to what a check found (`check`, or a fresh one): each through updatePack, so the pack
 * contract and the content hash are checked again and the pin is rewritten. Fails pack by pack.
 * Without `yes`, a moved tag and an update that grows the pack's capabilities are not applied: they are
 * `held` ({ id, code, message, capabilities? }) for the user to review. Each update is fetched at the
 * commit the check saw; a ref that moved since is held too.
 * @returns {{updated: object[], failed: object[], held: object[], unchanged: string[], dryRun: boolean, next: string[]}}
 */
export function applyPackUpdates({ home, ids, check, git = defaultGit, dryRun = false, strict = false, yes = false } = {}) {
  const root = cairnHome(home);
  const found = check ?? checkPackUpdates({ home: root, ids, git, save: !dryRun });
  const wanted = ids?.length ? new Set(ids) : null;
  const rows = found.packs.filter((row) => row.update && (!wanted || wanted.has(row.id)));
  const updated = [];
  const failed = [];
  const held = [];
  for (const row of rows) {
    if (row.moved && !yes) {
      held.push({ id: row.id, code: 'pack-tag-moved', message: `${row.ref} of ${row.id} was moved to commit ${row.latest.commit.slice(0, 12)} (pinned: ${String(row.commit).slice(0, 12)}). A moved tag is not a release: check the source, then run \`cairn pack update ${row.id} --yes\` if you trust it.` });
      continue;
    }
    try {
      const ref = row.track === 'version-tag' ? row.latest.ref : row.ref ?? undefined;
      const outcome = updatePack({ home: root, id: row.id, ref, strict, dryRun, git, yes, expectCommit: row.latest?.commit ?? undefined });
      updated.push({ id: row.id, changed: outcome.changed, from: outcome.from, to: outcome.to, capabilities: outcome.capabilities, ...(row.major ? { major: true } : {}) });
    } catch (error) {
      if (!(error instanceof PackSourceError)) throw error;
      const item = { id: row.id, code: error.code, message: error.message, ...(error.hint ? { hint: error.hint } : {}), ...(error.capabilities ? { capabilities: error.capabilities } : {}) };
      (NEEDS_REVIEW.has(error.code) ? held : failed).push(item);
    }
  }
  if (!dryRun && updated.length) {
    const cache = readPackUpdates({ home: root });
    if (cache) {
      const done = new Map(updated.map((item) => [item.id, item]));
      const packs = cache.packs.map((row) => {
        const item = done.get(row.id);
        if (!item) return row;
        return { ...row, ref: item.to.ref ?? row.ref, commit: item.to.commit ?? row.commit, version: item.to.version, update: false, latest: { ref: item.to.ref ?? row.ref, commit: item.to.commit ?? row.commit } };
      });
      writeJson(safeHomePath(root, UPDATES_FILE), { ...cache, packs, available: packs.filter((row) => row.update).length });
    }
  }
  return {
    updated, failed, held, dryRun,
    unchanged: found.packs.filter((row) => !row.update && (!wanted || wanted.has(row.id))).map((row) => row.id),
    next: updated.some((item) => item.changed) ? ['cairn install --apply'] : [],
  };
}

/**
 * Puts back every external pack the lock pins whose folder is missing or no longer matches its pin:
 * fetched at the pinned commit (or ref) and accepted only with the pinned content hash. A pack added
 * from a folder cannot be fetched again and is reported. Use it on a new computer after copying
 * packs.lock.json, or to repair a hand-edited pack.
 * @returns {{packs: Array<{id: string, state: string, message?: string}>, restored: number, failed: number, dryRun: boolean, next: string[]}}
 */
export function syncPacks({ home, git = defaultGit, dryRun = false } = {}) {
  const root = cairnHome(home);
  const { lock } = currentLock(root);
  const packs = [];
  for (const entry of lock.packs.filter(isExternalSource)) {
    const dir = join(root, 'packs', entry.id);
    let state = 'missing';
    if (existsSync(dir)) {
      let sha = null;
      try { sha = hashDirectory(dir).sha256; } catch { /* unreadable: put back */ }
      if (sha === entry.sha256) { packs.push({ id: entry.id, state: 'ok' }); continue; }
      state = 'changed';
    }
    if (!entry.source.startsWith('git+')) {
      packs.push({ id: entry.id, state: 'failed', was: state, message: `${entry.id} was added from a folder: add it again with \`cairn pack update ${entry.id} <folder>\`.` });
      continue;
    }
    const parsed = { kind: 'git', url: urlOf(entry), source: entry.source };
    const attempts = [...new Set([entry.commit, entry.ref].filter(Boolean))];
    if (attempts.length === 0) attempts.push(undefined);
    let done = null;
    let lastError = null;
    for (const ref of attempts) {
      let work = null;
      try {
        const staged = stage({ parsed, ref, git });
        work = staged.work;
        checked({ staged: staged.staged, sha256: entry.sha256, layer: entry.layer === 'org' ? 'org' : 'contribution' });
        if (!dryRun) place(root, entry.id, staged.staged);
        done = { id: entry.id, state: dryRun ? 'would-restore' : 'restored', was: state };
        break;
      } catch (error) {
        if (!(error instanceof PackSourceError)) throw error;
        lastError = error;
      } finally {
        if (work) rmSync(work, { recursive: true, force: true });
      }
    }
    packs.push(done ?? {
      id: entry.id, state: 'failed', was: state,
      message: lastError?.code === 'hash-mismatch'
        ? `${entry.id}: the repository no longer holds the pinned content at ${entry.ref ?? entry.commit ?? 'its default branch'}. Run \`cairn pack update ${entry.id}\` to review and pin what it holds now.`
        : lastError?.message ?? `${entry.id} could not be fetched.`,
    });
  }
  const restored = packs.filter((row) => row.state === 'restored' || row.state === 'would-restore').length;
  return { packs, restored, failed: packs.filter((row) => row.state === 'failed').length, dryRun, next: restored && !dryRun ? ['cairn install --apply'] : [] };
}

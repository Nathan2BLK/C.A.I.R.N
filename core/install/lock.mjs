import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { LEGACY_PERSONAL_RANGES, PERSONAL_CAIRN_RANGE, PERSONAL_PACK, defaultPersonalManifest, hasPersonalPack, personalRoot } from '../personal/pack.mjs';
import { resolvePackSet } from '../packs.mjs';
import { contentHash, hashDirectory } from '../spec/hash.mjs';
import { LockError, isExternalSource, lockPath, readLock, removeLockEntry, serializeLock, upsertLockEntry } from '../spec/lock.mjs';
import { checkPackManifest } from '../spec/manifest.mjs';
import { planMigration } from '../spec/migrate/index.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { currentVersion } from '../version.mjs';
import { parseJson } from '../fs/json.mjs';

// ~/.cairn/packs.lock.json (docs/SPEC.md, "Lock file"): written at install for the enabled packs that
// load, one source per id. The personal pack gets a pack.json when it has none (or a migrated one,
// when it is still cairn.pack/1); both go through the install plan, so they are backed up, listed in
// a dry run and undone by `cairn rollback`. Nothing here throws for pack content: problems are
// returned as `warnings` and the lock is left as it was.

const FIXED_STAMP = '20000101T000000Z'; // planMigration needs a stamp; the install backup is the real backup
const SKIPPED = new Set(['.git', 'node_modules']);

// Personal pack files as hashed content; `override` replaces pack.json with the planned manifest text.
function personalFiles(root, override) {
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (lstatSync(path).isSymbolicLink()) continue;
      if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) visit(path); continue; }
      if (!entry.isFile()) continue;
      const display = relative(root, path).split(sep).join('/');
      if (display === 'pack.json' && override !== undefined) continue;
      files.push({ path: display, content: readFileSync(path) });
    }
  };
  if (existsSync(root)) visit(root);
  if (override !== undefined) files.push({ path: 'pack.json', content: override });
  return files;
}

function personalPlan(root, home) {
  const manifestPath = join(root, 'pack.json');
  const warnings = [];
  const version = currentVersion();
  if (!existsSync(manifestPath)) {
    const text = `${JSON.stringify(defaultPersonalManifest(home), null, 2)}\n`;
    return { text, change: { path: manifestPath, previousExists: false, previous: Buffer.alloc(0), next: Buffer.from(text), adapter: 'install', name: 'personal-manifest', operation: 'file' }, warnings };
  }
  const original = readFileSync(manifestPath, 'utf8');
  const plan = planMigration({ path: manifestPath, text: original, target: 'pack', stamp: FIXED_STAMP });
  if (!plan.ok) {
    warnings.push({ rule: 'personal-manifest-invalid', pack: PERSONAL_PACK, message: `Personal pack.json is not usable (${plan.message}); it was left as it is and the pack is not locked.` });
    return { text: null, change: null, warnings };
  }
  let text = plan.content;
  let changed = plan.changed;
  const parsed = parseJson(text.replace(/^\uFEFF/, ''));
  // A `cairn` range Cairn itself wrote in an older version (">=0.8 <1") is upgraded in place, so the
  // personal rules and skills keep loading after a major update. A range the user wrote is kept.
  if (parsed && typeof parsed === 'object' && LEGACY_PERSONAL_RANGES.includes(parsed.cairn)) {
    const previous = parsed.cairn;
    parsed.cairn = PERSONAL_CAIRN_RANGE;
    text = `${JSON.stringify(parsed, null, 2)}\n`;
    changed = true;
    warnings.push({ rule: 'personal-manifest-upgraded', severity: 'info', pack: PERSONAL_PACK, message: `Personal pack.json: the Cairn range "${previous}" written by an older Cairn was raised to "${PERSONAL_CAIRN_RANGE}"; the previous file is in the install backup.` });
  }
  const checked = checkPackManifest({ manifest: parsed, dirName: PERSONAL_PACK, origin: 'home', cairnVersion: version });
  for (const finding of checked.findings.filter(({ severity }) => severity !== 'info')) warnings.push({ rule: finding.rule, pack: PERSONAL_PACK, message: `Personal pack.json: ${finding.message}` });
  if (checked.skip) return { text: null, change: null, warnings };
  const change = changed
    ? { path: manifestPath, previousExists: true, previous: Buffer.from(original), next: Buffer.from(text), adapter: 'install', name: 'personal-manifest', operation: 'file' }
    : null;
  return { text, change, warnings };
}

/**
 * The lock (and personal manifest) changes an install makes for `packs`, without writing them.
 * @returns {{changes: object[], warnings: object[], lock: {path: string, change: string, packs: number, drifted: object[]}}}
 */
export function planPackLock({ home, packs }) {
  const root = resolve(home);
  const path = lockPath(root);
  const warnings = [];
  const changes = [];
  const wanted = [...new Set(packs)];
  const resolved = resolvePackSet(wanted, { home: root });
  // External packs are pinned by `cairn pack add` and `cairn pack update` only: install never rewrites their entries.
  const entries = resolved.loaded.filter((id) => resolved.records.get(id).origin !== 'external').map((id) => {
    const record = resolved.records.get(id);
    return { id, source: `repo:packs/${id}`, version: record.version, sha256: hashDirectory(record.dir).sha256, layer: record.layer };
  });
  if (wanted.includes(PERSONAL_PACK) && hasPersonalPack(root)) {
    const dir = personalRoot(root);
    try {
      // Nothing is written through a link: the personal folder, its parents and pack.json must be real paths.
      safeHomePath(root, join('packs', PERSONAL_PACK, 'pack.json'));
      const plan = personalPlan(dir, root);
      warnings.push(...plan.warnings);
      if (plan.change) changes.push(plan.change);
      if (plan.text !== null) {
        const manifest = parseJson(plan.text.replace(/^\uFEFF/, ''));
        entries.push({ id: PERSONAL_PACK, source: 'home:packs/personal', version: manifest.version, sha256: contentHash(personalFiles(dir, plan.text)), layer: 'personal' });
      }
    } catch (error) {
      warnings.push({ rule: /^Refused:/.test(error.message) ? 'personal-manifest-link-refused' : 'personal-manifest-invalid', pack: PERSONAL_PACK, message: `${error.message} The personal pack.json was not written and the pack is not locked.` });
    }
  }
  try { safeHomePath(root, 'packs.lock.json'); } catch (error) {
    warnings.push({ rule: 'lock-link-refused', message: `${error.message} The lock was not written.` });
    return { changes, warnings, lock: { path, change: 'skipped', packs: 0, drifted: [] } };
  }
  const current = readLock(path);
  if (!current.ok) {
    warnings.push({ rule: 'lock-invalid', message: `${path} is not valid (${current.problems.map((item) => `${item.path} ${item.message}`).join('; ')}); it was left as it is. Fix or delete it, then install again.` });
    return { changes, warnings, lock: { path, change: 'skipped', packs: 0, drifted: [] } };
  }
  let lock = current.lock;
  const ids = new Set(entries.map(({ id }) => id));
  // Entries Cairn wrote for packs that are no longer installed or enabled; other sources stay as they are.
  for (const entry of lock.packs) {
    if (/^(repo|home):/.test(entry.source) && !isExternalSource(entry) && !ids.has(entry.id)) lock = removeLockEntry(lock, entry.id).lock;
  }
  const drifted = [];
  for (const entry of entries) {
    try {
      const result = upsertLockEntry(lock, entry);
      if (result.previous && result.previous.sha256 !== entry.sha256) {
        drifted.push({ id: entry.id, from: result.previous.sha256, to: entry.sha256, versionFrom: result.previous.version, versionTo: entry.version });
      }
      lock = result.lock;
    } catch (error) {
      if (!(error instanceof LockError)) throw error;
      warnings.push({ rule: 'lock-conflict', pack: entry.id, message: `${error.message} The existing entry was kept.` });
    }
  }
  let next = null;
  try { next = serializeLock(lock); } catch (error) {
    if (!(error instanceof LockError)) throw error;
    warnings.push({ rule: 'lock-invalid', message: `${error.message}; the lock was left as it is.` });
    return { changes, warnings, lock: { path, change: 'skipped', packs: 0, drifted } };
  }
  const previous = current.exists ? readFileSync(path) : Buffer.alloc(0);
  const empty = lock.packs.length === 0 && !current.exists;
  let change = 'unchanged';
  // A lock that differs only by a UTF-8 BOM (saved by a Windows editor) is the same lock: left as it is.
  const same = previous.equals(Buffer.from(next)) || previous.toString('utf8').replace(/^\uFEFF/, '') === next;
  if (!empty && !same) {
    change = current.exists ? 'updated' : 'created';
    changes.push({ path, previousExists: current.exists, previous, next: Buffer.from(next), adapter: 'install', name: 'packs-lock', operation: 'file' });
  }
  return { changes, warnings, lock: { path, change, packs: lock.packs.length, drifted } };
}

/** What the lock records against what is on disk now, for `cairn doctor`: unlocked, drifted and missing packs. */
export function lockStatus({ home, packs }) {
  const root = resolve(home);
  const path = lockPath(root);
  const current = readLock(path);
  if (!current.ok) return { path, exists: true, ok: false, problems: current.problems, drifted: [], unlocked: [], stale: [], packs: 0 };
  const resolved = resolvePackSet([...packs], { home: root });
  const locked = new Map(current.lock.packs.map((entry) => [entry.id, entry]));
  const drifted = [];
  const unlocked = [];
  for (const id of resolved.loaded) {
    const entry = locked.get(id);
    if (!entry) { unlocked.push(id); continue; }
    const record = resolved.records.get(id);
    if (record.origin === 'external') continue; // its pin was checked when it loaded
    const sha256 = hashDirectory(record.dir).sha256;
    if (sha256 !== entry.sha256 || record.version !== entry.version) drifted.push({ id, lockedVersion: entry.version, version: record.version });
  }
  const stale = current.lock.packs.filter((entry) => /^(repo|home):/.test(entry.source) && !isExternalSource(entry) && entry.id !== PERSONAL_PACK && !resolved.loaded.includes(entry.id)).map(({ id }) => id);
  return { path, exists: current.exists, ok: true, problems: [], drifted, unlocked, stale, packs: current.lock.packs.length };
}

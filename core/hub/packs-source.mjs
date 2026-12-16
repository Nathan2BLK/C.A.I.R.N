// External packs from the hub: the same add, update and remove as `cairn pack add | update | remove`
// (core/pack-source/add.mjs), with arguments checked here and refusals turned into API errors.
// A git source is fetched only when the user asks (preview or apply); nothing from a pack runs.
import { addPack, removePack, updatePack } from '../pack-source/add.mjs';
import { checkPackUpdates, readPackUpdates } from '../pack-source/updates.mjs';
import { readLock, lockPath } from '../spec/lock.mjs';
import { cairnHome } from '../install/state.mjs';
import { HubError } from './util.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA = /^[0-9a-f]{64}$/;
const bad = (message) => { throw new HubError(400, 'invalid_arguments', message); };

const optionalString = (body, name, max = 1024) => {
  const value = body[name];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) bad(`${name} must be a single line of at most ${max} characters`);
  return value.trim() || undefined;
};

/** Checked arguments of pack-add, pack-update or pack-remove (the body without `preview`). */
export function packSourceArgs(name, body) {
  const allowed = { 'pack-add': ['source', 'ref', 'sha256', 'org'], 'pack-update': ['id', 'ref', 'sha256', 'yes'], 'pack-remove': ['id'] }[name];
  for (const key of Object.keys(body)) if (key !== 'preview' && !allowed.includes(key)) bad(`unknown argument for ${name}: ${key}`);
  if (body.preview !== undefined && typeof body.preview !== 'boolean') bad('preview must be true or false');
  const ref = optionalString(body, 'ref', 200);
  const sha256 = optionalString(body, 'sha256', 64);
  if (sha256 !== undefined && !SHA.test(sha256)) bad('sha256 takes 64 lowercase hex characters');
  if (name === 'pack-add') {
    const source = optionalString(body, 'source');
    if (!source) bad('source is required: the https address of the pack repository (or a local folder)');
    if (body.org !== undefined && typeof body.org !== 'boolean') bad('org must be true or false');
    return { op: 'add', source, ref, sha256, org: body.org === true };
  }
  const id = optionalString(body, 'id', 64);
  if (!id || !ID.test(id)) bad('id is required: the name of an added pack');
  // `yes`: the user saw the preview's capability diff and confirms an update that can do more.
  if (body.yes !== undefined && typeof body.yes !== 'boolean') bad('yes must be true or false');
  return name === 'pack-update' ? { op: 'update', id, ref, sha256, ...(body.yes === true ? { yes: true } : {}) } : { op: 'remove', id };
}

/** Runs one operation; `dryRun` fetches and checks without writing. Used in the job worker too. */
export function packSourceOperation({ home, op, dryRun = false, ...args }) {
  if (op === 'add') return addPack({ home, source: args.source, ref: args.ref, sha256: args.sha256, org: args.org, dryRun });
  if (op === 'update') return updatePack({ home, id: args.id, ref: args.ref, sha256: args.sha256, yes: args.yes === true, dryRun });
  if (op === 'remove') return removePack({ home, id: args.id, dryRun });
  if (op === 'check') return checkPackUpdates({ home, ids: args.id ? [args.id] : undefined });
  throw new Error(`Unknown pack source operation: ${op}`);
}

const STATUS = {
  'source-invalid': [400, 'invalid_arguments'], 'ref-invalid': [400, 'invalid_arguments'], 'hash-invalid': [400, 'invalid_arguments'],
  'fetch-failed': [502, 'fetch_failed'],
  'pack-invalid': [422, 'pack_invalid'], 'hash-mismatch': [422, 'pack_invalid'], 'pack-id-changed': [422, 'pack_invalid'],
  'pack-unknown': [404, 'not_found'],
  'pack-capabilities-grew': [409, 'needs_review'], 'pack-commit-moved': [409, 'needs_review'],
};

/** A refusal of core/pack-source (in this thread or from the worker) as a HubError; other errors pass through. */
export function packSourceError(error) {
  if (!error?.code || !/^Refused: /.test(error.message ?? '')) return error;
  const [status, code] = STATUS[error.code] ?? [409, 'refused'];
  const findings = (error.findings ?? error.report?.findings ?? []).filter(({ severity }) => severity === 'error')
    .map(({ rule, severity, message }) => ({ rule, severity, message }));
  return new HubError(status, code, error.message, { reason: error.code, ...(error.hint ? { hint: error.hint } : {}), ...(findings.length ? { findings } : {}), ...(error.capabilities ? { capabilities: error.capabilities } : {}) });
}

/** Checked arguments of pack-check: an optional pack id (every git pack when absent). */
export function packCheckArgs(body) {
  for (const key of Object.keys(body)) if (key !== 'preview' && key !== 'id') bad(`unknown argument for pack-check: ${key}`);
  const id = optionalString(body, 'id', 64);
  if (id !== undefined && !ID.test(id)) bad('id must be the name of an added pack');
  return { op: 'check', ...(id ? { id } : {}) };
}

/**
 * What the last update check found, by pack id (from <home>/packs-updates.json; no network):
 * { available, latestRef, latestCommit, major, error, checkedAt }.
 */
export function packUpdateRows(home) {
  const cache = readPackUpdates({ home: cairnHome(home) });
  if (!cache) return new Map();
  return new Map(cache.packs.map((row) => [row.id, {
    available: row.update === true, checkedAt: cache.checkedAt,
    ...(row.latest?.ref ? { latestRef: row.latest.ref } : {}), ...(row.latest?.commit ? { latestCommit: row.latest.commit } : {}),
    ...(row.track ? { track: row.track } : {}), ...(row.major ? { major: true } : {}), ...(row.error ? { error: row.error.text } : {}),
  }]));
}

/** Where each added pack comes from, by id: source, ref, commit and layer from packs.lock.json. */
export function packPins(home) {
  const lock = readLock(lockPath(cairnHome(home)));
  if (!lock.ok) return new Map();
  return new Map(lock.lock.packs.map(({ id, source, ref, commit, layer }) => [id, { source, ...(ref ? { ref } : {}), ...(commit ? { commit } : {}), ...(layer ? { layer } : {}) }]));
}

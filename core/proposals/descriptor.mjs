import { deepFreeze } from './guards.mjs';
import { redactValue } from './store.mjs';

// The preview descriptor: what a hub screen, `cairn propose show` and every future kind depend on.
// Its shape is frozen by test/proposals-contract.test.mjs; additions need a new schema version.
export const PREVIEW_SCHEMA = 'cairn.proposal-preview/1';
export const WRITE_ROOTS = Object.freeze(['personal', 'config']);
export const CHANGE_OPERATIONS = Object.freeze(['create-file', 'append-block', 'remove-file', 'set-key', 'unset-key']);
export const CHECK_STATUSES = Object.freeze(['pass', 'fail', 'skipped']);

export const DESCRIPTOR_KEYS = Object.freeze([
  'schema', 'id', 'kind', 'status', 'title', 'summary', 'writeRoot', 'effects', 'changes', 'touches', 'checks', 'blocked',
  'protected', 'protectedReasons', 'undo', 'followUp',
]);
export const EFFECT_KEYS = Object.freeze(['layer', 'writeRoot', 'alwaysLoadedDelta']);
export const CHANGE_KEYS = Object.freeze(['root', 'operation', 'target', 'summary', 'bytes', 'lines', 'previous', 'value']);
export const TOUCH_KEYS = Object.freeze(['files', 'keys']);
export const CHECK_KEYS = Object.freeze(['name', 'status', 'detail']);

const lineCount = (text) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);

/** A change to a file of the personal pack (kinds use it to build `preview().changes`). */
export function fileChange(operation, target, content, summary) {
  const text = content === undefined || content === null ? null : String(content);
  return { operation, target, summary, bytes: text === null ? null : Buffer.byteLength(text), lines: text === null ? null : lineCount(text) };
}

/** A change to a key of config.json. */
export function keyChange(operation, key, { previous = null, value = null, summary }) {
  return { operation, target: key, summary, previous, value };
}

const fail = (message) => { throw new Error(`Invalid preview descriptor: ${message}`); };
const sameKeys = (value, keys, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  const actual = Object.keys(value).sort().join(',');
  if (actual !== [...keys].sort().join(',')) fail(`${label} has keys [${actual}], expected [${[...keys].sort().join(',')}]`);
};
const text = (value, label, { empty = false } = {}) => {
  if (typeof value !== 'string' || (!empty && value === '')) fail(`${label} must be a${empty ? '' : ' non-empty'} string`);
};

/** Throws when `descriptor` is not exactly the contract. Used by previewProposal and the contract test. */
export function assertPreviewDescriptor(descriptor) {
  sameKeys(descriptor, DESCRIPTOR_KEYS, 'descriptor');
  if (descriptor.schema !== PREVIEW_SCHEMA) fail(`schema must be ${PREVIEW_SCHEMA}`);
  for (const key of ['id', 'kind', 'status', 'title', 'summary', 'undo']) text(descriptor[key], key);
  if (!WRITE_ROOTS.includes(descriptor.writeRoot)) fail(`writeRoot must be one of ${WRITE_ROOTS.join(', ')}`);
  sameKeys(descriptor.effects, EFFECT_KEYS, 'effects');
  if (descriptor.effects.layer !== descriptor.writeRoot || descriptor.effects.writeRoot !== descriptor.writeRoot) fail('effects.layer and effects.writeRoot must equal writeRoot');
  const delta = descriptor.effects.alwaysLoadedDelta;
  if (delta !== null && (typeof delta !== 'object' || Array.isArray(delta) || !Object.values(delta).every(Number.isFinite))) fail('effects.alwaysLoadedDelta must be null or { <harness>: number }');
  if (!Array.isArray(descriptor.changes)) fail('changes must be an array');
  const files = [];
  const keys = [];
  for (const change of descriptor.changes) {
    sameKeys(change, CHANGE_KEYS, 'change');
    if (change.root !== descriptor.writeRoot) fail('a change must be in the proposal write root');
    if (!CHANGE_OPERATIONS.includes(change.operation)) fail(`change operation must be one of ${CHANGE_OPERATIONS.join(', ')}`);
    text(change.target, 'change.target');
    text(change.summary, 'change.summary');
    for (const field of ['bytes', 'lines']) if (change[field] !== null && !Number.isInteger(change[field])) fail(`change.${field} must be an integer or null`);
    (change.root === 'config' ? keys : files).push(change.target);
  }
  sameKeys(descriptor.touches, TOUCH_KEYS, 'touches');
  if (JSON.stringify(descriptor.touches.files) !== JSON.stringify(files) || JSON.stringify(descriptor.touches.keys) !== JSON.stringify(keys)) fail('touches must list the targets of changes');
  if (!Array.isArray(descriptor.checks)) fail('checks must be an array');
  for (const check of descriptor.checks) {
    sameKeys(check, CHECK_KEYS, 'check');
    text(check.name, 'check.name');
    if (!CHECK_STATUSES.includes(check.status)) fail(`check.status must be one of ${CHECK_STATUSES.join(', ')}`);
    if (check.detail !== null) text(check.detail, 'check.detail', { empty: true });
  }
  if (descriptor.blocked !== null) text(descriptor.blocked, 'blocked');
  if (descriptor.blocked === null && descriptor.checks.some(({ status }) => status === 'fail')) fail('a failed check must set blocked');
  if (typeof descriptor.protected !== 'boolean') fail('protected must be a boolean');
  if (!Array.isArray(descriptor.protectedReasons) || !descriptor.protectedReasons.every((reason) => typeof reason === 'string' && reason)) fail('protectedReasons must be an array of strings');
  if (descriptor.protected !== (descriptor.protectedReasons.length > 0)) fail('protected must be computed from protectedReasons');
  if (descriptor.followUp !== null) text(descriptor.followUp, 'followUp');
  return descriptor;
}

/**
 * Normalise what a kind's preview() returned and add what the registry knows. A kind returns
 * { summary, changes, undo, followUp?, alwaysLoadedDelta?, protectedReasons?, checks? }.
 */
export function composeDescriptor({ mod, proposal, body, blocked, checks }) {
  const changes = (body.changes ?? []).map((change) => ({
    root: mod.writeRoot,
    operation: change.operation,
    target: change.target,
    summary: change.summary,
    bytes: change.bytes ?? null,
    lines: change.lines ?? null,
    previous: redactValue(change.previous ?? null),
    value: redactValue(change.value ?? null),
  }));
  const delta = body.alwaysLoadedDelta ?? null;
  const protectedReasons = [...(body.protectedReasons ?? [])];
  if (delta && Object.values(delta).some((words) => words > 0)) protectedReasons.push('raises the always-loaded budget');
  const allChecks = [...checks, ...(body.checks ?? []).map(({ name, status, detail = null }) => ({ name, status, detail }))];
  const failed = allChecks.find(({ status }) => status === 'fail');
  const descriptor = {
    schema: PREVIEW_SCHEMA,
    id: proposal.id,
    kind: proposal.kind,
    status: proposal.status,
    title: mod.title,
    summary: body.summary,
    writeRoot: mod.writeRoot,
    effects: { layer: mod.writeRoot, writeRoot: mod.writeRoot, alwaysLoadedDelta: delta },
    changes,
    touches: {
      files: changes.filter(({ root }) => root === 'personal').map(({ target }) => target),
      keys: changes.filter(({ root }) => root === 'config').map(({ target }) => target),
    },
    checks: allChecks,
    blocked: blocked ?? (failed ? `${failed.name}: ${failed.detail ?? 'failed'}` : null),
    protected: protectedReasons.length > 0,
    protectedReasons,
    undo: body.undo,
    followUp: body.followUp ?? null,
  };
  // Freeze a copy: never the live proposal objects or values a kind handed in.
  return deepFreeze(assertPreviewDescriptor(structuredClone(descriptor)));
}

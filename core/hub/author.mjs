// The hub's Team › Create: the same creation core as `cairn new` (core/author). Reads are open like
// /api/agents; checks, saves, loads and removals are actions (token). The hub writes only to the
// personal pack and to the user's own packs in the workshop, never to a folder named in a request.
import { authorCatalog, CREATE_KINDS, FIELDS } from '../author/model.mjs';
import { authorContext } from '../author/context.mjs';
import { checkDraft } from '../author/check.mjs';
import { AuthorError, existingOf, listCreations, loadDraft, planSave, removeCreation, resolveTarget, saveDraft } from '../author/save.mjs';
import { HubError } from './util.mjs';

export const AUTHOR_ACTIONS = Object.freeze(['author-check', 'author-save', 'author-load', 'author-remove']);
const MAX_TEXT = 16 * 1024;

const bad = (message) => { throw new HubError(400, 'invalid_body', message); };

function kindOf(body) {
  if (!CREATE_KINDS.includes(body.kind)) bad(`kind must be one of ${CREATE_KINDS.join(', ')}`);
  return body.kind;
}

// Only the fields of the kind, as text, lists of text or a boolean, and never huge.
function draftOf(kind, value) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad('draft must be an object');
  const known = new Map(FIELDS[kind].map((field) => [field.id, field]));
  const draft = {};
  for (const [key, item] of Object.entries(value)) {
    const field = known.get(key);
    if (!field) bad(`unknown ${kind} field: ${key}`);
    if (field.type === 'boolean') { if (typeof item !== 'boolean') bad(`${key} must be true or false`); draft[key] = item; continue; }
    if (key === 'roster' && item === false) { draft[key] = false; continue; }
    if (Array.isArray(item)) {
      if (item.length > 50 || item.some((entry) => typeof entry !== 'string' || entry.length > MAX_TEXT)) bad(`${key} must be a list of at most 50 lines`);
      draft[key] = item;
    } else if (typeof item === 'string') {
      if (item.length > MAX_TEXT) bad(`${key} is too long`);
      draft[key] = item;
    } else bad(`${key} must be text`);
  }
  return draft;
}

function targetOf(kind, value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) bad('target must be an object');
  if (value.kind === 'personal') return { kind: 'personal' };
  if (value.kind === 'pack' && typeof value.pack === 'string') return { kind: 'pack', pack: value.pack };
  return bad(`target is { "kind": "personal" } or { "kind": "pack", "pack": "<id>" }${kind === 'pack' ? '' : ''}`);
}

function optionalName(body, key) {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) bad(`${key} must be text`);
  return value;
}

function checkKeys(name, body, allowed) {
  for (const key of Object.keys(body)) if (key !== 'preview' && !allowed.includes(key)) bad(`unknown argument for ${name}: ${key}`);
}

const asHubError = (error) => {
  if (error instanceof HubError) return error;
  if (error instanceof AuthorError) {
    const status = { not_found: 404, invalid: 422, exists: 409, pack_invalid: 422 }[error.code] ?? 400;
    return new HubError(status, `author_${error.code}`, error.message, { ...(error.check ? { findings: error.check.findings } : {}), ...(error.findings ? { findings: error.findings } : {}) });
  }
  return error;
};

/** GET /api/author: what can be created (fields, help, limits), what you made, and the every-turn words now. */
export function authorView(home) {
  const context = authorContext({ home });
  return {
    notes: [],
    data: {
      ...authorCatalog(),
      creations: listCreations({ home }),
      words: context.words,
      packs: context.workshop.map(({ id }) => id),
    },
  };
}

/** POST /api/actions/author-*. Returns { status, notes, data } like every action. */
export function authorAction(name, body, { home, data }) {
  const preview = body.preview === true;
  try {
    if (name === 'author-check') {
      checkKeys(name, body, ['kind', 'draft', 'target', 'editing']);
      const kind = kindOf(body);
      const draft = draftOf(kind, body.draft);
      const target = targetOf(kind, body.target);
      const context = authorContext({ home });
      const editing = optionalName(body, 'editing');
      const place = kind === 'pack' ? (editing ? resolveTarget({ home, target: { kind: 'pack', pack: editing }, kind }) : null) : resolveTarget({ home, target, kind });
      const check = checkDraft({ kind, draft, context, target: place && kind !== 'pack' ? { kind: place.kind, pack: place.pack } : null, editing, existing: existingOf({ kind, place, editing }) });
      const { preview: file, ...rest } = check;
      return { status: 200, notes: [], data: { action: name, preview: true, kind, target: place ? { kind: place.kind, pack: place.pack } : null, ...rest, file } };
    }
    if (name === 'author-save') {
      checkKeys(name, body, ['kind', 'draft', 'target', 'editing', 'force']);
      const kind = kindOf(body);
      const draft = draftOf(kind, body.draft);
      const target = kind === 'pack' ? undefined : targetOf(kind, body.target);
      const editing = optionalName(body, 'editing');
      if (body.force !== undefined && typeof body.force !== 'boolean') bad('force must be true or false');
      const plan = planSave({ home, kind, draft, target, editing });
      if (preview || !plan.ok) {
        return { status: 200, notes: [], data: { action: name, preview: true, ok: plan.ok, kind, check: plan.check, target: plan.target ? { kind: plan.target.kind, pack: plan.target.pack } : null, writes: plan.writes.map(({ path, action }) => ({ path, action })), ...(plan.refused ? { refused: plan.refused } : {}) } };
      }
      // Cairn's practices are enforced: a draft with warnings is saved only when the person chose to.
      if (!plan.check.clean && body.force !== true) throw new HubError(409, 'author_not_clean', 'Fix the warnings first, or save it as it is on purpose.', { findings: plan.check.findings });
      const result = saveDraft({ home, kind, draft, target, editing });
      data?.invalidate?.('installSnapshot', 'doctor', 'checks');
      return { status: 200, notes: result.published ? [`The pack ${result.published.pack} was ${result.published.action} and turned on`] : [], data: { action: name, preview: false, ...result, install: kind !== 'pack' && kind !== 'brain-template' } };
    }
    if (name === 'author-load') {
      checkKeys(name, body, ['kind', 'name', 'target']);
      const kind = kindOf(body);
      const loaded = loadDraft({ home, kind, name: optionalName(body, 'name') ?? bad('name is required'), target: targetOf(kind, body.target) });
      return { status: 200, notes: [], data: { action: name, preview: true, ...loaded } };
    }
    if (name === 'author-remove') {
      checkKeys(name, body, ['kind', 'name', 'target']);
      const kind = kindOf(body);
      if (kind === 'pack') bad('remove a pack with the pack-remove action');
      const result = removeCreation({ home, kind, name: optionalName(body, 'name') ?? bad('name is required'), target: targetOf(kind, body.target), dryRun: preview });
      if (!preview) data?.invalidate?.('installSnapshot', 'doctor', 'checks');
      return { status: 200, notes: [], data: { action: name, preview, ...result } };
    }
  } catch (error) {
    throw asHubError(error);
  }
  throw new HubError(404, 'unknown_action', `Unknown action: ${name}`);
}

export { draftOf };

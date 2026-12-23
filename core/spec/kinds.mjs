// The protected registry of artifact kinds a pack can contribute (docs/SPEC.md, "Kinds").
// Protected: changes need a code-owner review. A kind not listed here is never loaded.
import { LAYERS } from './layers.mjs';

export const KINDS_VERSION = 1;

// load: when the content reaches a model's context.
//   always       every turn (counts against the always-loaded budget)
//   on-dispatch  when the agent is dispatched; its roster line is always loaded
//   on-demand    when the agent or a tool asks for it
//   roster-line  only short lines in the coordinator contract are always loaded (roster entry, mode route and rules)
//   config       written into tool configuration, never into context
//   never        read by the CLI, doctor and hub only
// forms: how `contributes.<key>` points at the content.
//   file    one file; `file` is the required name or extension
//   folder  a directory (path ends with "/"); `entry` describes each entry in it
const deepFreeze = (value) => {
  for (const child of Object.values(value)) if (child && typeof child === 'object') deepFreeze(child);
  return Object.freeze(value);
};

const ALL_PACK_LAYERS = ['core', 'org', 'contribution', 'personal'];
const SHIPPED_LAYERS = ['core', 'org', 'contribution'];

export const KINDS = deepFreeze([
  { id: 'instructions', key: 'instructions', status: 'active', schema: 'cairn.instructions/1', schemaOn: 'implicit',
    load: 'always', rendered: true, layers: ALL_PACK_LAYERS,
    forms: { file: { extension: '.md' } } },
  { id: 'agent', key: 'agents', status: 'active', schema: 'cairn.agents/1', schemaOn: 'file',
    load: 'on-dispatch', rendered: true, layers: SHIPPED_LAYERS,
    forms: { file: { extension: '.json' }, folder: { entry: '*.json' } } },
  { id: 'skill', key: 'skills', status: 'active', schema: 'cairn.skill/1', schemaOn: 'implicit',
    load: 'on-demand', rendered: true, layers: ALL_PACK_LAYERS,
    forms: { file: { name: 'SKILL.md' }, folder: { entry: '<name>/SKILL.md' } } },
  { id: 'mcp', key: 'mcp', status: 'active', schema: 'cairn.mcp/1', schemaOn: 'file',
    load: 'config', rendered: true, layers: ALL_PACK_LAYERS,
    forms: { file: { extension: '.json' }, folder: { entry: '*.json' } } },
  { id: 'builtins', key: 'builtins', status: 'active', schema: 'cairn.builtins/1', schemaOn: 'file',
    load: 'roster-line', rendered: true, layers: ALL_PACK_LAYERS,
    forms: { file: { extension: '.json' }, folder: { entry: '*.json' } } },
  // Coordinator modes: a name, a one-line route and a few one-line rules per mode, rendered into the
  // coordinator contract like roster lines (always loaded, counted in the budgets).
  { id: 'modes', key: 'modes', status: 'active', schema: 'cairn.modes/1', schemaOn: 'file',
    load: 'roster-line', rendered: true, layers: SHIPPED_LAYERS,
    forms: { file: { extension: '.json' } } },
  // Model catalogues, tier sets and tier presets (core/config/pack-models.mjs): they only decide the
  // `model` key adapters write, never text in a model's context.
  { id: 'models', key: 'models', status: 'active', schema: 'cairn.models/1', schemaOn: 'file',
    load: 'config', rendered: true, layers: SHIPPED_LAYERS,
    forms: { file: { extension: '.json' } } },
  { id: 'template', key: 'templates', status: 'active', schema: 'cairn.template/1', schemaOn: 'file',
    load: 'on-demand', rendered: false, layers: ALL_PACK_LAYERS,
    forms: { folder: { entry: '<name>/template.json' } } },
  // A pack's visual identity for presentation work: `branding/brand.json`, `sources.md`, and optional
  // `theme/` and `assets/` (redistribution-cleared only). The current schema is `cairn.branding/2`
  // (design tokens, musts, defaults, knobs, freedom, variety, engines: core/branding/model.mjs); a
  // brand.json without a `schema` is `cairn.branding/1` ({ name, colors, fonts, logos, voice }) and is
  // read unchanged, which is why the schema is implicit rather than required on the file.
  { id: 'branding', key: 'branding', status: 'active', schema: 'cairn.branding/2', schemaOn: 'implicit',
    load: 'on-demand', rendered: false, layers: ALL_PACK_LAYERS,
    forms: { folder: { entry: 'brand.json' } } },
  { id: 'preset', key: 'presets', status: 'active', schema: 'cairn.preset/1', schemaOn: 'file',
    load: 'never', rendered: false, layers: SHIPPED_LAYERS,
    forms: { file: { extension: '.json' }, folder: { entry: '*.json' } } },
  { id: 'connection', key: 'connections', status: 'active', schema: 'cairn.connection/1', schemaOn: 'file',
    load: 'never', rendered: false, layers: SHIPPED_LAYERS,
    forms: { file: { extension: '.json' }, folder: { entry: '*.json' } } },
  // A brain that comes with the pack (`contributes.brain: "brain/"`): a Cairn brain folder, data only. Cairn
  // registers it read-only (kind `pack`) when the pack is installed, and drops it when the pack goes
  // (core/brain/pack-brains.mjs). It reaches a model only as search results, like any brain.
  { id: 'brain', key: 'brain', status: 'active', schema: 'cairn.brain/1', schemaOn: 'implicit',
    load: 'on-demand', rendered: false, layers: ALL_PACK_LAYERS,
    forms: { folder: { entry: '_brain/config.json' } } },
  // Brain templates a pack offers (`contributes.brainTemplates: "brain-templates/"`): one folder per
  // template with its `template.json` (schema cairn.brain-template/1) and `files/`. Data only: `cairn init
  // --template <id>` and the hub's Add a brain offer them next to the shipped ones (core/brain/templates/registry.mjs).
  { id: 'brain-template', key: 'brainTemplates', status: 'active', schema: 'cairn.brain-template/1', schemaOn: 'file',
    load: 'never', rendered: false, layers: ALL_PACK_LAYERS,
    forms: { folder: { entry: '<name>/template.json' } } },
  // Recipes (`contributes.recipes: "recipes/"`, core/recipes/): tasks written as fixed steps that Cairn carries out
  // itself, on demand only. Data, not code: a step is a word from Cairn's own list. Data files sit in subfolders.
  { id: 'recipe', key: 'recipes', status: 'active', schema: 'cairn.recipe/1', schemaOn: 'file',
    load: 'on-demand', rendered: false, layers: SHIPPED_LAYERS,
    forms: { folder: { entry: '*.json' } } },
  { id: 'note', key: 'notes', status: 'active', schema: 'cairn.note/1', schemaOn: 'implicit',
    load: 'never', rendered: false, layers: ['personal'],
    forms: { folder: { entry: '*.md' } } },
  // Reserved: names kept for planned kinds. Declaring one is reported and nothing is loaded.
  ...['agent-overlay', 'agent-declare', 'workflow', 'rule', 'check', 'note-template', 'note-type']
    .map((id) => ({ id, key: `${id}s`, status: 'reserved', reason: 'Reserved for a planned kind; not loaded yet.' })),
  // Refused: executable kinds, never loaded from a pack. A pin proves what was added, not that it is safe to run.
  ...['hook', 'connector']
    .map((id) => ({ id, key: `${id}s`, status: 'refused', reason: 'Runs code; a pack never contributes executable content.' })),
]);

export const ACTIVE_KINDS = Object.freeze(KINDS.filter((kind) => kind.status === 'active'));
export const RESERVED_KINDS = Object.freeze(KINDS.filter((kind) => kind.status === 'reserved').map((kind) => kind.id));
export const REFUSED_KINDS = Object.freeze(KINDS.filter((kind) => kind.status === 'refused').map((kind) => kind.id));
export const SCHEMA_ID = /^cairn\.[a-z][a-z0-9-]*\/[1-9][0-9]*$/;

// `x-` keys are extensions: kept, never interpreted.
export const isExtensionKey = (key) => typeof key === 'string' && key.startsWith('x-');

/** The kind a `contributes` key (plural, e.g. `agents`) or kind id (singular) names, or null. */
export function kindFor(key) {
  return KINDS.find((kind) => kind.key === key || kind.id === key) ?? null;
}

/** Splits a schema id `cairn.<name>/<major>` into its parts, or null. */
export function parseSchemaId(value) {
  if (typeof value !== 'string' || !SCHEMA_ID.test(value)) return null;
  const [name, major] = value.split('/');
  return { name, major: Number(major) };
}

function pathProblem(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 200) return 'must be a non-empty relative path';
  if (path.includes('\\')) return 'must use "/" separators';
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return 'must be relative to the pack';
  const parts = path.replace(/\/$/, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'must stay inside the pack (no "", "." or ".." segments)';
  return null;
}

function formProblem(kind, path) {
  const folder = path.endsWith('/');
  if (folder && !kind.forms.folder) return `${kind.key} must point at a file, not a folder`;
  if (!folder && !kind.forms.file) return `${kind.key} must point at a folder (end the path with "/")`;
  if (folder) return null;
  const { name, extension } = kind.forms.file;
  const base = path.split('/').at(-1);
  if (name && base !== name) return `${kind.key} file must be named ${name}`;
  if (extension && !base.endsWith(extension)) return `${kind.key} file must end with ${extension}`;
  return null;
}

/**
 * Checks a manifest's `contributes` against the registry for a pack in `layer`.
 * Never throws on manifest content (only on an unknown `layer` argument). Everything not accepted is listed: findings, and ignored `x-` keys.
 * @returns {{entries: Array<{kind: string, key: string, path: string, form: 'file'|'folder'}>,
 *            findings: Array<{rule: string, severity: 'error'|'warn'|'info', key?: string, message: string}>,
 *            ignored: string[]}}
 */
export function classifyContributes(contributes, { layer } = {}) {
  const entries = [];
  const findings = [];
  const ignored = [];
  if (contributes === undefined) return { entries, findings, ignored };
  if (!contributes || typeof contributes !== 'object' || Array.isArray(contributes)) {
    findings.push({ rule: 'contributes-shape', severity: 'error', message: '"contributes" must be an object of kind: path.' });
    return { entries, findings, ignored };
  }
  if (layer !== undefined && !LAYERS.includes(layer)) throw new Error(`Unknown layer: ${layer}`);
  for (const [key, path] of Object.entries(contributes)) {
    if (isExtensionKey(key)) { ignored.push(key); continue; }
    const kind = kindFor(key);
    const finding = (rule, severity, message) => findings.push({ rule, severity, key, message });
    if (!kind) { finding('kind-unknown', 'warn', `Unknown kind "${key}"; it is not loaded.`); continue; }
    if (kind.status === 'refused') { finding('kind-refused', 'error', `Kind "${kind.id}" is refused from packs: ${kind.reason}`); continue; }
    if (kind.status === 'reserved') { finding('kind-reserved', 'warn', `Kind "${kind.id}" is reserved: ${kind.reason}`); continue; }
    if (key !== kind.key) { finding('kind-key', 'warn', `Use "${kind.key}" for kind ${kind.id}; "${key}" is not loaded.`); continue; }
    if (layer && !kind.layers.includes(layer)) { finding('kind-layer', 'error', `Kind ${kind.id} is not allowed in the ${layer} layer.`); continue; }
    const problem = pathProblem(path) ?? formProblem(kind, path);
    if (problem) { finding('contributes-path', 'error', `contributes.${key} ${problem}.`); continue; }
    entries.push({ kind: kind.id, key, path, form: path.endsWith('/') ? 'folder' : 'file' });
  }
  return { entries, findings, ignored };
}

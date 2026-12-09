// Pure, in-memory schema migrations (docs/SPEC.md, "Versioning"). The reader supports the
// current major and the previous one: an old file is upgraded in memory and every change is listed.
import { ACTIVE_KINDS, parseSchemaId } from '../kinds.mjs';
import { LAYER_ALIASES, LAYERS, LEGACY_LAYER_CLAIMS } from '../layers.mjs';

export const PACK_SCHEMA = 'cairn.pack/2';
const PACK_MAJOR = 2;

const fail = (rule, message) => ({ ok: false, rule, message, manifest: null, value: null, from: null, to: null, changes: [] });
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The pack schema major a manifest declares: 1 when absent. null when unreadable. */
export function packSchemaMajor(manifest) {
  if (!isObject(manifest)) return null;
  if (manifest.schema === undefined) return 1;
  const parsed = parseSchemaId(manifest.schema);
  return parsed && parsed.name === 'cairn.pack' ? parsed.major : null;
}

/**
 * Upgrades a pack manifest to cairn.pack/2 without touching anything else. Idempotent.
 * @returns {{ok: true, manifest: object, from: number, to: number, changes: string[]}
 *          | {ok: false, rule: 'schema-invalid'|'schema-unsupported', message: string}}
 */
export function migratePackManifest(manifest) {
  if (!isObject(manifest)) return fail('schema-invalid', 'pack.json must be a JSON object.');
  const from = packSchemaMajor(manifest);
  if (from === null) return fail('schema-invalid', `Unknown pack schema ${JSON.stringify(manifest.schema)}; expected ${PACK_SCHEMA}.`);
  if (from > PACK_MAJOR) return fail('schema-unsupported', `Pack schema cairn.pack/${from} is newer than this Cairn reads (${PACK_SCHEMA}); update Cairn.`);
  if (from < PACK_MAJOR - 1) return fail('schema-unsupported', `Pack schema cairn.pack/${from} is too old to migrate.`);
  if (from === PACK_MAJOR) return { ok: true, manifest: { ...manifest }, from, to: PACK_MAJOR, changes: [] };

  const changes = [`schema: added "${PACK_SCHEMA}"`];
  const { schema, spec, schemaVersion, ...rest } = manifest;
  if (spec !== undefined) changes.push(`spec: removed ${JSON.stringify(spec)} (replaced by "schema")`);
  if (schemaVersion !== undefined) changes.push(`schemaVersion: removed ${JSON.stringify(schemaVersion)} (replaced by "schema")`);
  if (typeof rest.layer === 'string') {
    const lower = rest.layer.toLowerCase();
    const next = LAYERS.includes(lower) ? lower : LAYER_ALIASES[lower] ?? LEGACY_LAYER_CLAIMS[lower];
    if (next && next !== rest.layer) {
      changes.push(`layer: "${rest.layer}" -> "${next}"`);
      rest.layer = next;
    } else if (!next) changes.push(`layer: "${rest.layer}" kept; it is not a known layer and will be reported`);
  }
  return { ok: true, manifest: { schema: PACK_SCHEMA, ...rest }, from, to: PACK_MAJOR, changes };
}

/**
 * Puts the registry schema id on a JSON artifact file (agents.json, builtins, MCP, ...):
 * `schemaVersion: <major>` or no field becomes `schema: "cairn.<kind>/<major>"`. Idempotent.
 */
export function migrateArtifactFile(kindId, value) {
  const kind = ACTIVE_KINDS.find((item) => item.id === kindId);
  if (!kind || kind.schemaOn !== 'file') throw new Error(`Kind ${kindId} has no file schema`);
  const target = parseSchemaId(kind.schema);
  if (!isObject(value)) return fail('schema-invalid', `${kind.key} file must be a JSON object.`);
  if (value.schema !== undefined) {
    const parsed = parseSchemaId(value.schema);
    if (!parsed || parsed.name !== target.name) return fail('schema-invalid', `Unknown schema ${JSON.stringify(value.schema)}; expected ${kind.schema}.`);
    if (parsed.major > target.major) return fail('schema-unsupported', `Schema ${value.schema} is newer than this Cairn reads (${kind.schema}); update Cairn.`);
    if (parsed.major < target.major) return fail('schema-unsupported', `Schema ${value.schema} has no migration to ${kind.schema}.`);
    return { ok: true, value: { ...value }, from: parsed.major, to: target.major, changes: [] };
  }
  const { schemaVersion, ...rest } = value;
  if (schemaVersion !== undefined && schemaVersion !== target.major) {
    return fail('schema-unsupported', `schemaVersion ${JSON.stringify(schemaVersion)} has no migration to ${kind.schema}.`);
  }
  const changes = [`schema: added "${kind.schema}"`];
  if (schemaVersion !== undefined) changes.push(`schemaVersion: removed ${schemaVersion} (replaced by "schema")`);
  return { ok: true, value: { schema: kind.schema, ...rest }, from: target.major, to: target.major, changes };
}

// One pack manifest checked against the spec (docs/SPEC.md). Pure: the caller reads the file.
// Errors skip the pack (per-pack isolation) except `pack-layer-claim`, whose claim is simply
// ignored; warnings and info load it. Every finding names the pack.
import { parseEngineRequirements } from '../engines/requirements.mjs';
import { packIdProblem } from './ids.mjs';
import { classifyContributes, isExtensionKey } from './kinds.mjs';
import { resolveLayer } from './layers.mjs';
import { migratePackManifest } from './migrate/schema.mjs';
import { isValidRange, parseVersion, satisfies } from './semver.mjs';

export const MANIFEST_FIELDS = Object.freeze([
  'schema', 'name', 'version', 'cairn', 'layer', 'title', 'description', 'defaultEnabled',
  'distribution', 'requires', 'identity', 'contributes', 'modules', 'profiles',
]);
export const DISTRIBUTIONS = Object.freeze(['public', 'internal']);
// Findings that do not skip the pack even though they are errors for lint and CI.
const NON_SKIPPING = new Set(['pack-layer-claim']);
const LIMITS = { title: 60, description: 200, term: 64, terms: 50 };

/**
 * @param {{manifest: unknown, dirName?: string, origin: 'repo'|'home'|'external',
 *          cairnVersion?: string, corePacks?: string[], orgPacks?: string[]}} input
 * @returns {{id: string|null, skip: boolean, layer: string|null, claimed: string|null,
 *            manifest: object|null, schema: {from: number|null, to: number|null, changes: string[]},
 *            contributes: Array<{kind, key, path, form}>, requires: Record<string, string>,
 *            engines: Record<string, {range: string, optional: boolean}>,
 *            findings: Array<{rule, severity, pack, message, key?}>, ignored: string[]}}
 */
export function checkPackManifest({ manifest, dirName, origin, cairnVersion, corePacks, orgPacks }) {
  const id = typeof manifest?.name === 'string' ? manifest.name : dirName ?? null;
  const findings = [];
  const add = (rule, severity, message, extra = {}) => findings.push({ rule, severity, pack: id, message, ...extra });
  const result = (fields) => {
    const skip = findings.some((item) => item.severity === 'error' && !NON_SKIPPING.has(item.rule));
    return { id, skip, layer: null, claimed: null, manifest: null, schema: { from: null, to: null, changes: [] }, contributes: [], requires: {}, engines: {}, ignored: [], ...fields, findings };
  };

  const migrated = migratePackManifest(manifest);
  if (!migrated.ok) {
    add(migrated.rule, 'error', migrated.message);
    return result({});
  }
  const value = migrated.manifest;
  const schema = { from: migrated.from, to: migrated.to, changes: migrated.changes };
  if (migrated.from < migrated.to) add('schema-migrate', 'info', `pack.json uses cairn.pack/${migrated.from}; run the migration to write cairn.pack/${migrated.to}.`);

  if (typeof value.name !== 'string') add('pack-manifest', 'error', 'pack.json needs a "name".');
  else {
    const problem = packIdProblem(value.name, { system: origin === 'home', shipped: origin === 'repo' });
    if (problem) add(problem.rule, 'error', problem.message);
    if (dirName !== undefined && dirName !== value.name) add('pack-manifest', 'error', `Pack folder ${dirName} declares name ${value.name}.`);
  }
  if (!parseVersion(value.version)) add('pack-version', 'error', `"version" must be a semantic version x.y.z (found ${JSON.stringify(value.version ?? null)}).`);
  if (value.cairn !== undefined) {
    if (!isValidRange(value.cairn)) add('pack-cairn-range', 'error', `"cairn" is not a valid version range: ${JSON.stringify(value.cairn)}.`);
    else if (cairnVersion !== undefined && !satisfies(cairnVersion, value.cairn)) add('cairn-version-unsatisfied', 'error', `Needs Cairn ${value.cairn}; this is ${cairnVersion}.`);
  }
  for (const key of Object.keys(value)) {
    if (!MANIFEST_FIELDS.includes(key) && !isExtensionKey(key)) add('manifest-field-unknown', 'warn', `Unknown field "${key}" is ignored.`);
  }
  for (const [field, max] of [['title', LIMITS.title], ['description', LIMITS.description]]) {
    if (value[field] !== undefined && (typeof value[field] !== 'string' || value[field].length === 0 || value[field].length > max)) add('pack-manifest', 'error', `"${field}" must be a string of 1 to ${max} characters.`);
  }
  if (value.defaultEnabled !== undefined && typeof value.defaultEnabled !== 'boolean') add('pack-manifest', 'error', '"defaultEnabled" must be true or false.');
  if (value.distribution !== undefined && !DISTRIBUTIONS.includes(value.distribution)) add('pack-manifest', 'error', `"distribution" must be one of ${DISTRIBUTIONS.join(', ')}.`);
  if (value.identity !== undefined) {
    const terms = value.identity?.terms;
    if (typeof value.identity !== 'object' || Array.isArray(value.identity) || !Array.isArray(terms) || terms.length > LIMITS.terms
      || terms.some((term) => typeof term !== 'string' || term.trim().length < 3 || term.length > LIMITS.term)) {
      add('pack-identity', 'error', `"identity.terms" must be an array of at most ${LIMITS.terms} strings of 3 to ${LIMITS.term} characters.`);
    }
  }

  let layer = null;
  let claimed = null;
  if (typeof value.name === 'string') {
    const resolved = resolveLayer({ id: value.name, origin, claim: value.layer, legacy: migrated.from === 1, corePacks, orgPacks });
    ({ layer, claimed } = resolved);
    if (resolved.finding) add(resolved.finding.rule, resolved.finding.severity, resolved.finding.message);
  }

  const classified = classifyContributes(value.contributes, layer ? { layer } : {});
  for (const item of classified.findings) add(item.rule, item.severity, item.message, { key: item.key });

  const requires = {};
  // Engines (external tools, docs/SPEC.md "Engines") are validated here and checked by `cairn doctor`.
  // Unlike `requires.packs` they never decide whether the pack loads.
  let engines = {};
  if (value.requires !== undefined) {
    const packs = value.requires?.packs;
    const shapeOk = value.requires && typeof value.requires === 'object' && !Array.isArray(value.requires)
      && Object.keys(value.requires).every((key) => key === 'packs' || key === 'engines' || isExtensionKey(key))
      && (packs === undefined || (packs && typeof packs === 'object' && !Array.isArray(packs)));
    if (!shapeOk) add('requires-shape', 'error', '"requires" must be {"packs": {"<pack id>": "<version range>"}, "engines": {"<engine id>": "<version range>"}}.');
    else {
      const parsed = parseEngineRequirements(value.requires.engines);
      for (const problem of parsed.problems) add('requires-shape', 'error', problem);
      ({ engines } = parsed);
      for (const [target, range] of Object.entries(packs ?? {})) {
        // Any pack may require the shipped base pack by its reserved id.
        if (packIdProblem(target, { shipped: true })) add('requires-shape', 'error', `"requires.packs" names an invalid pack id ${JSON.stringify(target)}.`);
        else if (target === value.name) add('requires-shape', 'error', 'A pack cannot require itself.');
        else if (!isValidRange(range)) add('requires-shape', 'error', `"requires.packs.${target}" is not a valid version range.`);
        else requires[target] = range;
      }
    }
  }

  return result({ layer, claimed, manifest: value, schema, contributes: classified.entries, requires, engines, ignored: classified.ignored });
}

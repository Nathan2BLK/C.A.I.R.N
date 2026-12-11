// Pack ids and qualified artifact ids (docs/SPEC.md, "Identifiers"). Protected: changes need a code-owner review.

// kebab-case, 3 to 32 characters, starts with a letter, no leading, trailing or doubled hyphen.
export const PACK_ID = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
// Artifact names inside a pack (agents, skills, templates, presets, connections, MCP servers).
export const ARTIFACT_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_ARTIFACT_NAME = 64;

// Ids no pack may take: Cairn's own words, layer names and selectors. `x-` is the extension prefix.
export const RESERVED_PACK_IDS = Object.freeze([
  'all', 'builtin', 'cairn', 'contribution', 'core', 'draft', 'harness', 'local',
  'none', 'org', 'organization', 'personal', 'project', 'team',
]);
// Reserved ids of packs Cairn no longer ships. `team` was the base pack before it was split into
// `core`, `dev` and `creative`: a config may still list it (core/packs.mjs reads it as its successors)
// and a lock may still hold its entry until the next install, so no pack may take the name over.
export const RETIRED_PACK_IDS = Object.freeze(['team']);
export const RESERVED_PACK_PREFIXES = Object.freeze(['x-']);
// Reserved ids Cairn itself uses for a real pack: the user layer under ~/.cairn/packs/personal.
export const SYSTEM_PACK_IDS = Object.freeze(['personal']);
// Reserved ids of packs Cairn ships: `core` is the base pack, read only from the Cairn repository.
// The word stays reserved everywhere else, so no external or home pack can pass for the base pack.
export const SHIPPED_PACK_IDS = Object.freeze(['core']);

/**
 * Why `id` cannot name a pack, or null when it can.
 * `system: true` also accepts the system ids (Cairn's own personal pack); `shipped: true` also
 * accepts the reserved ids of packs shipped in the Cairn repository (`core`); `retired: true` also
 * accepts the ids of packs Cairn used to ship (`team`), for reading what an older version wrote.
 * @returns {null | {rule: 'pack-id-grammar' | 'pack-id-reserved', message: string}}
 */
export function packIdProblem(id, { system = false, shipped = false, retired = false } = {}) {
  if (typeof id !== 'string' || !PACK_ID.test(id) || id.includes('--')) {
    return { rule: 'pack-id-grammar', message: `Pack id ${JSON.stringify(String(id))} must be kebab-case, 3 to 32 characters, start with a letter and end with a letter or digit.` };
  }
  if (system && SYSTEM_PACK_IDS.includes(id)) return null;
  if (shipped && SHIPPED_PACK_IDS.includes(id)) return null;
  if (retired && RETIRED_PACK_IDS.includes(id)) return null;
  if (RESERVED_PACK_IDS.includes(id) || RESERVED_PACK_PREFIXES.some((prefix) => id.startsWith(prefix))) {
    return { rule: 'pack-id-reserved', message: `Pack id "${id}" is reserved.` };
  }
  return null;
}

export const isValidPackId = (id, options) => packIdProblem(id, options) === null;

export function isValidArtifactName(name) {
  return typeof name === 'string' && name.length <= MAX_ARTIFACT_NAME && ARTIFACT_NAME.test(name);
}

/**
 * Parses `<pack>:<name>`, or `<pack>:<name>@<range>` when `allowRange` (template `extends`).
 * Returns null when invalid. The pack part may be a system or shipped id (`personal:my-deck`, `core:audit`).
 * @returns {null | {pack: string, name: string, range?: string}}
 */
export function parseQualifiedId(text, { allowRange = false } = {}) {
  if (typeof text !== 'string' || text.length > 160) return null;
  const match = /^([^:@\s]+):([^:@\s]+)(?:@(\S+))?$/.exec(text);
  if (!match) return null;
  const [, pack, name, range] = match;
  if (!isValidPackId(pack, { system: true, shipped: true }) || !isValidArtifactName(name)) return null;
  if (range === undefined) return { pack, name };
  return allowRange ? { pack, name, range } : null;
}

export function formatQualifiedId(pack, name) {
  const id = `${pack}:${name}`;
  if (!parseQualifiedId(id)) throw new Error(`Invalid qualified id: ${id}`);
  return id;
}

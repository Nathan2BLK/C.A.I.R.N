// Layers are derived, never declared (docs/SPEC.md, "Layers"). Protected: changes need a code-owner review.
// A pack's layer comes from the protected lists below plus where the pack was read from (its origin).
// `layer` in pack.json is only a claim: a mismatch is reported, and never changes precedence.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PACK_ID } from './ids.mjs';
import { parseJson } from '../fs/json.mjs';

// Precedence order: an earlier layer wins a collision with a later one.
export const LAYERS = Object.freeze(['core', 'org', 'contribution', 'personal', 'project']);
export const LAYER_ALIASES = Object.freeze({ organization: 'org' });
// Layer values written before cairn.pack/2; accepted as claims of a v1 manifest only.
export const LEGACY_LAYER_CLAIMS = Object.freeze({ team: 'core', skill: 'core' });

// Packs shipped by Cairn itself. Only a pack read from the Cairn repository can be core.
export const CORE_PACKS = Object.freeze(['brain-skill', 'cairn-deck', 'core', 'creative', 'dev', 'life', 'manager']);

// Organisation packs live in a separate protected list, so the public cut deletes the
// organisation's name together with its pack (leak-allowlist.json, cut "delete").
export const ORG_PACKS_FILE = fileURLToPath(new URL('./org-packs.json', import.meta.url));

export function readOrgPacks(path = ORG_PACKS_FILE) {
  if (!existsSync(path)) return Object.freeze([]);
  const value = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !PACK_ID.test(id))) {
    throw new Error(`${path} must be a JSON array of pack ids`);
  }
  return Object.freeze([...new Set(value)].sort());
}

export const ORG_PACKS = readOrgPacks();

// The organisation pack ids that deriveLayer uses by default. Test seam only: a test that ships a
// fixture organisation pack (test/fixtures/packs/example-org) adds its id here for its duration.
let orgPackIds = ORG_PACKS;
export const currentOrgPacks = () => orgPackIds;

/** Test seam: treats `ids` as organisation packs. Returns a function that restores the previous list. */
export function useOrgPacks(ids) {
  const previous = orgPackIds;
  orgPackIds = Object.freeze([...new Set(ids)].sort());
  return () => { orgPackIds = previous; };
}

// Where a pack was read from. `repo`: packs/ in the Cairn repository; `home`: ~/.cairn/packs/;
// `external`: any other source (reserved for `cairn pack add`); `project`: the project brain note.
export const ORIGINS = Object.freeze(['repo', 'home', 'external', 'project']);

export const layerRank = (layer) => {
  const rank = LAYERS.indexOf(layer);
  if (rank < 0) throw new Error(`Unknown layer: ${layer}`);
  return rank;
};

export const compareLayers = (left, right) => layerRank(left) - layerRank(right);

/** The layer Cairn gives a pack. Never reads the pack's own claim. */
export function deriveLayer({ id, origin, corePacks = CORE_PACKS, orgPacks = currentOrgPacks() }) {
  if (!ORIGINS.includes(origin)) throw new Error(`Unknown pack origin: ${origin}`);
  if (origin === 'project') return 'project';
  if (origin === 'repo') {
    if (corePacks.includes(id)) return 'core';
    if (orgPacks.includes(id)) return 'org';
    return 'contribution';
  }
  if (origin === 'home' && id === 'personal') return 'personal';
  return 'contribution';
}

/**
 * Normalises a `layer` claim: aliases, and the legacy v1 values when `legacy` is true.
 * @returns {{layer: string|null, known: boolean}} `layer` null when no claim was made.
 */
export function normalizeLayerClaim(claim, { legacy = false } = {}) {
  if (claim === undefined || claim === null) return { layer: null, known: true };
  if (typeof claim !== 'string') return { layer: String(claim), known: false };
  const lower = claim.toLowerCase();
  if (LAYERS.includes(lower)) return { layer: lower, known: true };
  if (LAYER_ALIASES[lower]) return { layer: LAYER_ALIASES[lower], known: true };
  if (legacy && LEGACY_LAYER_CLAIMS[lower]) return { layer: LEGACY_LAYER_CLAIMS[lower], known: true };
  return { layer: claim, known: false };
}

/**
 * The derived layer plus a finding when the manifest claims another one. The claim never wins.
 * @returns {{layer: string, claimed: string|null, finding: null | {rule, severity, message}}}
 */
export function resolveLayer({ id, origin, claim, legacy = false, corePacks, orgPacks }) {
  const layer = deriveLayer({ id, origin, corePacks, orgPacks });
  const normalized = normalizeLayerClaim(claim, { legacy });
  if (normalized.layer === null) return { layer, claimed: null, finding: null };
  if (!normalized.known) {
    return { layer, claimed: normalized.layer, finding: { rule: 'pack-layer-claim', severity: 'error', message: `Pack ${id} claims unknown layer "${normalized.layer}"; it is ${layer}.` } };
  }
  if (normalized.layer !== layer) {
    return { layer, claimed: normalized.layer, finding: { rule: 'pack-layer-claim', severity: 'error', message: `Pack ${id} claims layer ${normalized.layer} but is ${layer} (derived from ${origin}); the claim is ignored.` } };
  }
  return { layer, claimed: normalized.layer, finding: null };
}

/** Packs in precedence order: layer, then id. Replaces hard-coded pack orders. */
export function orderPacks(packs) {
  return [...packs].sort((a, b) => compareLayers(a.layer, b.layer) || a.id.localeCompare(b.id));
}

/**
 * Two packs contribute an artifact with the same kind and name. Different layers: the earlier
 * layer wins and the later is skipped with a warning. Same layer: refused, naming both packs.
 * @param {{pack: string, layer: string}} first
 * @param {{pack: string, layer: string}} second
 * @param {{kind: string, name: string}} artifact
 */
export function resolveCollision(first, second, { kind, name }) {
  const order = compareLayers(first.layer, second.layer);
  if (order === 0) {
    const [a, b] = [first.pack, second.pack].sort();
    return {
      outcome: 'refuse', winner: null, loser: null, severity: 'error', rule: 'collision-same-layer',
      message: `Packs ${a} and ${b} (both ${first.layer}) define ${kind} "${name}"; enable only one of them.`,
    };
  }
  const [winner, loser] = order < 0 ? [first, second] : [second, first];
  return {
    outcome: 'earlier-wins', winner: winner.pack, loser: loser.pack, severity: 'warn', rule: 'collision-cross-layer',
    message: `${kind} "${name}" from ${loser.pack} (${loser.layer}) is skipped; ${winner.pack} (${winner.layer}) defines it first.`,
  };
}

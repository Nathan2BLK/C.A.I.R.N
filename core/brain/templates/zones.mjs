// Zones of a vault created from a brain template. `cairn init --template` records them in
// `_brain/config.json` (keys `template` and `zones`, which older readers ignore). A zone may carry
// default labels for the notes created in it; nothing here adds a field to the note schema.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLASSIFICATIONS, PRIVACY_LEVELS } from './manifest.mjs';
import { folderProblem } from '../config.mjs';
import { parseJson } from '../../fs/json.mjs';

/**
 * @returns {Array<{folder: string, classification?: string, privacy?: string}>} empty when the
 * vault records no zones, or when its config cannot be read (the callers that need the config
 * report that error themselves).
 */
export function loadVaultZones(vaultRoot) {
  const file = join(resolve(vaultRoot), '_brain', 'config.json');
  if (!existsSync(file)) return [];
  let raw;
  try {
    raw = parseJson(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(raw?.zones)) return [];
  return raw.zones
    // A folder that is not a plain relative path in the vault is ignored (loadVaultConfig reports it).
    .filter((zone) => zone && typeof zone.folder === 'string' && zone.folder.length > 0 && !folderProblem(zone.folder))
    .map((zone) => ({
      folder: zone.folder,
      ...(CLASSIFICATIONS.includes(zone.classification) ? { classification: zone.classification } : {}),
      ...(PRIVACY_LEVELS.includes(zone.privacy) ? { privacy: zone.privacy } : {}),
    }));
}

/** The template a vault was created from, or null: `{id, version}`. */
export function loadVaultTemplate(vaultRoot) {
  const file = join(resolve(vaultRoot), '_brain', 'config.json');
  try {
    const { template } = parseJson(readFileSync(file, 'utf8'));
    return template && typeof template.id === 'string' ? { id: template.id, version: String(template.version ?? '') } : null;
  } catch {
    return null;
  }
}

/** The zone a vault-relative path belongs to (its first folder, compared without case), or null. */
export function zoneOfPath(zones, relativePath) {
  const [top, ...rest] = String(relativePath).replaceAll('\\', '/').split('/');
  if (rest.length === 0) return null;
  return zones.find((zone) => zone.folder.toLowerCase() === top.toLowerCase()) ?? null;
}

/** The zone named by the user (case-insensitive), or an error listing the zones of this vault. */
export function findZone(zones, name) {
  const wanted = String(name ?? '').trim().toLowerCase();
  const zone = zones.find(({ folder }) => folder.toLowerCase() === wanted);
  if (zone) return zone;
  if (zones.length === 0) throw new Error('This vault declares no zones; create it with `cairn init --template <id>` to use --zone.');
  throw new Error(`Unknown zone '${name}'. Zones: ${zones.map(({ folder }) => folder).join(', ')}.`);
}

/**
 * Fields of a note that are weaker than the defaults of its zone (a public note in a restricted
 * zone could cross into another brain; the reverse is harmless).
 * @returns {Array<'classification'|'privacy'>}
 */
export function weakerThanZone(zone, props) {
  const weaker = [];
  const rank = (list, value) => list.indexOf(value);
  if (zone?.classification && rank(CLASSIFICATIONS, props?.classification) < rank(CLASSIFICATIONS, zone.classification)) weaker.push('classification');
  if (zone?.privacy && rank(PRIVACY_LEVELS, props?.privacy) < rank(PRIVACY_LEVELS, zone.privacy)) weaker.push('privacy');
  return weaker;
}

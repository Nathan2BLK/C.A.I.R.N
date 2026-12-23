// Measure how Cairn reads a registered foreign brain, and keep the owner's choices in the brains registry. The one
// path for the terminal (`cairn brain adaptation`) and the hub (GET /api/brain/adaptation, action brain-adaptation).
// Nothing is written into the brain itself.
import { measureAdaptation, suggestedCard } from './adaptation.mjs';
import { loadBrains, saveBrains, withBrainsLock } from './brains.mjs';
import { brainState } from './cards.mjs';
import { ADAPTED_ROLES, FIELD_NAME } from './foreign.mjs';
import { LABEL_KEYS } from './labels.mjs';

/** `{ role: field | null }` checked: null puts a role back to the measure. Throws in plain words. */
export function checkAdaptationMap(map) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('map must name a field for each thing to read.');
  for (const [role, field] of Object.entries(map)) {
    if (!ADAPTED_ROLES.includes(role)) throw new Error(`${JSON.stringify(role.slice(0, 40))} is not one of ${ADAPTED_ROLES.join(', ')}.`);
    if (field !== null && (typeof field !== 'string' || !FIELD_NAME.test(field) || Object.hasOwn(LABEL_KEYS, field))) {
      throw new Error(`${JSON.stringify(String(field).slice(0, 64))} cannot be used: name one front matter field, not a privacy label.`);
    }
  }
  return map;
}

/** The registry line of a foreign brain that can be read now. Throws in plain words. */
export function foreignEntry(vault, id) {
  const entry = loadBrains(vault).brains.find((brain) => brain.id === id);
  if (!entry) throw new Error(`No brain named ${id}.`);
  if (entry.format !== 'foreign') throw new Error(`${id} follows Cairn's format: it needs no adaptation.`);
  const state = brainState(entry);
  if (!state.reachable) throw new Error(`Brain ${id} cannot be read: ${state.reason}.`);
  return entry;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Measure it with `map` on top of what is kept. `changed`: Cairn does not read it this way yet. */
export function readAdaptation(vault, id, { map = {} } = {}) {
  const entry = foreignEntry(vault, id);
  const card = measureAdaptation(entry.path, { stored: entry.adaptation ?? null, map: checkAdaptationMap(map) });
  return { entry, card, changed: !same(entry.adaptation, card.stored) };
}

/** Keep a measured card. The brain's own card is suggested again only when nobody edited it: an owner's words stay. */
export function keepAdaptation(vault, id, card) {
  return withBrainsLock(vault, () => {
    const registry = loadBrains(vault);
    const current = registry.brains.find((brain) => brain.id === id);
    if (!current) throw new Error(`Brain ${id} was removed meanwhile: nothing written.`);
    const untouched = !current.card || same(current.card, suggestedCard(current));
    current.adaptation = card.stored;
    if (untouched) current.card = suggestedCard(current);
    saveBrains(registry, vault);
    return { cardKept: !untouched };
  });
}

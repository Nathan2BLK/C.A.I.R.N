// The brain card written to `_brain/card.json` when a vault is created from a template. It is the
// same `cairn.brain-card/1` card that `cairn brain card` writes and the router reads
// (core/brain/cards.mjs), filled from the template: the scope sentence, the zone titles as topics, the
// union of the zones' routing words as vocabulary, and the strictest privacy a zone assigns as the
// ceiling, so a brain with privacy-red zones is routed as red (opened over MCP only when named).
// The optional `template` and `zones` fields keep the zone-level detail for routing inside the brain.
import { normalizeCard } from '../cards.mjs';
import { PRIVACY_LEVELS } from './manifest.mjs';

export { CARD_SCHEMA } from '../cards.mjs';
export const CARD_PATH = '_brain/card.json';
// What `cairn brain new` assigns when neither the caller nor the zone says otherwise.
const NOTE_DEFAULTS = Object.freeze({ classification: 'restricted', privacy: 'orange' });

const MAX_CARD_WORDS = 80;

function roundRobin(lists, max) {
  const out = new Set();
  for (let index = 0; out.size < max && lists.some((list) => index < list.length); index += 1) {
    for (const list of lists) if (index < list.length && out.size < max) out.add(list[index]);
  }
  return [...out];
}

const strictest = (list, values) => list[Math.max(...values.map((value) => list.indexOf(value)))];

/**
 * @param {object} composed result of composeTemplate
 * @param {{languages?: string[]}} [options]
 */
export function buildCard(composed, { languages = composed.languages ?? [] } = {}) {
  const labels = composed.zones.map((zone) => ({ ...NOTE_DEFAULTS, ...zone.defaults }));
  // Zones without vocabulary (Templates, Attachments) are plumbing, not somewhere to route a question.
  const zones = composed.zones.filter((zone) => (zone.vocabulary ?? []).length > 0);
  const raw = {
    schema: 'cairn.brain-card/1',
    scope: composed.scope ?? '',
    topics: zones.map((zone) => zone.title),
    // The card-level list is capped; take words from every zone in turn so each zone is represented.
    // The full lists stay under `zones`, which the router reads too.
    vocabulary: roundRobin(zones.map((zone) => zone.vocabulary), MAX_CARD_WORDS),
    languages,
    privacyCeiling: strictest(PRIVACY_LEVELS, labels.map(({ privacy }) => privacy)),
    encryption: 'none',
    template: { id: composed.id, version: composed.version },
    zones: zones.map((zone) => ({
      folder: zone.folder,
      title: zone.title,
      purpose: zone.purpose,
      vocabulary: [...zone.vocabulary],
      types: [...(zone.types ?? [])],
      ...(zone.defaults ? { defaults: { ...zone.defaults } } : {}),
    })),
  };
  const { card, problems } = normalizeCard(raw);
  if (problems.length) throw new Error(`Template ${composed.id} makes an invalid brain card: ${problems.join('; ')}`);
  return card;
}

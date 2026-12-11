// The compact text of a brand. This is the token-cheap path: an agent that builds a deck loads this
// card (about 300 words at most) instead of brand.json, its tokens file and sources.md, and opens
// those only for the detail it actually needs. The budget is enforced, not hoped for: sections are
// added in order of importance and the card says what it left out.
import { aliasTarget } from './tokens.mjs';

export const SUMMARY_WORD_LIMIT = 300;

const words = (text) => (text.trim() === '' ? 0 : text.trim().split(/\s+/).length);
const short = (value) => aliasTarget(value) ?? value;
const firstFont = (stack) => stack.split(',')[0].trim().replace(/^"|"$/g, '');
const clip = (text, max) => {
  const parts = text.trim().split(/\s+/);
  return parts.length <= max ? text.trim() : `${parts.slice(0, max).join(' ')}...`;
};

/**
 * @param {object} brand the normalised brand of `validateBrand` or `readBrand` (/1 or /2)
 * @param {{limit?: number}} [options] word budget, 300 by default
 * @returns {string} a card of at most `limit` words
 */
export function brandSummary(brand, { limit = SUMMARY_WORD_LIMIT } = {}) {
  if (!brand) return '';
  const head = [`Brand: ${brand.name ?? '(unnamed)'} (${brand.schema})`];
  if (brand.voice) head.push(`Voice: ${clip(brand.voice, 30)}`);
  // Most important first; each entry is a whole section or a list that can be cut item by item.
  const sections = [];
  const identity = brand.identity ?? { idea: null, signatures: [], motion: null, avoid: [] };
  if (identity.idea) head.push(`Idea: ${clip(identity.idea, 40)}`);
  if (identity.signatures.length > 0) sections.push({ title: 'Signature moves:', items: identity.signatures.map((line) => `- ${clip(line, 20)}`), rest: (left) => `- and ${left} more` });
  if (brand.musts.length > 0) sections.push({ title: 'Musts (every deck):', items: brand.musts.map((must) => `- ${must.id}: ${clip(must.rule, 32)}`), rest: (left) => `- and ${left} more: read "musts" in brand.json` });
  const colors = Object.entries(brand.colors);
  if (colors.length > 0) sections.push({ title: 'Colours:', inline: colors.map(([name, value]) => `${name} ${value}`), rest: (left) => `+${left} more` });
  const fonts = Object.entries(brand.fonts);
  if (fonts.length > 0) sections.push({ title: 'Fonts:', inline: fonts.map(([name, stack]) => `${name} ${firstFont(stack)}`), rest: (left) => `+${left} more` });
  const knobs = Object.entries(brand.knobs);
  if (knobs.length > 0) sections.push({ title: 'Knobs (choose within these; default first):', items: knobs.map(([id, knob]) => `- ${id}: ${[knob.default, ...knob.values.filter((value) => value !== knob.default)].map(short).join(' | ')}`), rest: (left) => `- and ${left} more knobs` });
  const defaults = Object.entries(brand.defaults).filter(([key]) => !brand.knobs[key]);
  if (defaults.length > 0) sections.push({ title: 'Defaults:', inline: defaults.map(([key, value]) => `${key} ${Array.isArray(value) ? value.map(short).join('/') : short(value)}`), rest: (left) => `+${left} more` });
  if (identity.motion) sections.push({ title: 'Motion:', inline: [clip(identity.motion, 40)], rest: () => '' });
  if (identity.avoid.length > 0) sections.push({ title: 'Avoid:', items: identity.avoid.map((line) => `- ${clip(line, 16)}`), rest: (left) => `- and ${left} more` });
  if (brand.freedom.may.length > 0) sections.push({ title: 'You may invent:', items: brand.freedom.may.map((line) => `- ${clip(line, 24)}`), rest: (left) => `- and ${left} more` });
  if (brand.freedom.limits.length > 0) sections.push({ title: 'Limits:', items: brand.freedom.limits.map((line) => `- ${clip(line, 24)}`), rest: (left) => `- and ${left} more` });
  const moods = Object.entries(brand.variety.moods);
  if (moods.length > 0 || brand.variety.rotate.length > 0 || brand.variety.guidance.length > 0) {
    const lines = [];
    if (brand.variety.rotate.length > 0) lines.push(`- rotate between decks: ${brand.variety.rotate.join(', ')}`);
    for (const [name, preset] of moods) lines.push(`- mood ${name}: ${Object.entries(preset).map(([id, value]) => `${id}=${short(value)}`).join(', ')}`);
    for (const line of brand.variety.guidance) lines.push(`- ${clip(line, 24)}`);
    sections.push({ title: 'Variety (no two decks alike):', items: lines, rest: (left) => `- and ${left} more` });
  }
  const engines = Object.entries(brand.engines);
  if (engines.length > 0) sections.push({ title: 'Engines:', inline: engines.map(([id, entry]) => `${id} ${entry.theme ?? entry.template}`), rest: (left) => `+${left} more` });
  const logos = Object.keys(brand.logos);
  if (logos.length > 0) sections.push({ title: 'Logos (rules in brand.json):', inline: logos, rest: (left) => `+${left} more` });

  const lines = [...head];
  let used = words(lines.join(' '));
  let dropped = 0;
  // Words kept back for the "left out" notes, so the card never ends over budget.
  const reserve = 16;
  for (const section of sections) {
    const entries = section.items ?? section.inline;
    const separator = section.items ? '\n' : ', ';
    let kept = [];
    let count = words(section.title);
    for (const entry of entries) {
      const cost = words(entry);
      if (used + count + cost > limit - reserve) break;
      kept.push(entry);
      count += cost;
    }
    if (kept.length === 0) { dropped += 1; continue; }
    if (kept.length < entries.length) {
      const note = section.rest(entries.length - kept.length);
      kept = [...kept, note];
      count += words(note);
    }
    lines.push(section.items ? `${section.title}\n${kept.join(separator)}` : `${section.title} ${kept.join(separator)}`);
    used += count;
  }
  if (dropped > 0) lines.push(`(${dropped} section${dropped > 1 ? 's' : ''} left out to stay short: read brand.json)`);
  return `${lines.join('\n')}\n`;
}

/** The number of whitespace-separated words of a text (how the summary budget is counted). */
export const countWords = words;

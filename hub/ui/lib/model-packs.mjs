// View model of the Packs screen (screens/packs.mjs), on top of the pack rows of lib/model-setup.mjs.
import { fmtInt, plural } from './format.mjs';

export const PACK_FILTERS = ['all', 'on', 'off', 'updates'];

// The layer word of a pack row ("Organization") as a stable id for its tint (pack-art.css).
const LAYER_ID = { Core: 'core', Team: 'core', Skill: 'skill', Organization: 'org', Community: 'community', Personal: 'personal' };

/**
 * packsView(rows) -> { packs, stats, filters, fromGit }
 * Each pack gets `layerId` (tint), `counts` (from its contents) and `stones` (one per agent, dashed when off; a pack
 * without agents gets one per skill, at most six), so the card can draw what it holds.
 */
export function packsView(rows = []) {
  const packs = rows.map((p) => {
    const c = p.contents || null;
    const agents = c ? c.agents : [];
    const stones = agents.length ? agents.map((a) => ({ off: a.off || !!a.out }))
      : Array.from({ length: Math.min(6, Math.max(1, c ? c.counts.skills : 1)) }, () => ({ off: false }));
    return { ...p, layerId: LAYER_ID[p.layer] || 'community', counts: c ? c.counts : null, stones };
  });
  const on = packs.filter((p) => p.enabled);
  const agentsOn = on.reduce((s, p) => s + (p.counts ? p.counts.agentsOn : 0), 0);
  const agentsOff = on.reduce((s, p) => s + (p.counts ? p.counts.agents - p.counts.agentsOn : 0), 0);
  const words = on.reduce((s, p) => s + (typeof p.words === 'number' ? p.words : 0), 0);
  const updates = packs.filter((p) => p.update && p.update.available).length;
  const stats = [
    { id: 'on', label: 'Packs on', value: `${fmtInt(on.length)}`, hint: `of ${plural(packs.length, 'pack')} on this laptop` },
    { id: 'agents', label: 'Agents at work', value: fmtInt(agentsOn), hint: agentsOff ? `${fmtInt(agentsOff)} turned off` : 'Every agent of your packs' },
    { id: 'skills', label: 'Skills ready', value: fmtInt(on.reduce((s, p) => s + (p.counts ? p.counts.skills : 0), 0)), hint: 'Loaded only when a task needs them' },
    { id: 'words', label: 'Words they add', value: words ? `+${fmtInt(words)}` : '–', hint: words ? 'Always loaded, on top of the base' : 'Measured after the next install' },
  ];
  const count = (f) => packFilter(packs, f).length;
  const filters = [
    { value: 'all', label: `All ${count('all')}` },
    { value: 'on', label: `On ${count('on')}` },
    { value: 'off', label: `Off ${count('off')}` },
    ...(updates ? [{ value: 'updates', label: `To update ${updates}` }] : []),
  ];
  return { packs, stats, filters, fromGit: packs.some((p) => p.kind === 'external' && p.fromGit) };
}

/** The packs a filter shows: all, on, off (with nothing to show for the personal pack while empty) or updates. */
export function packFilter(packs, filter) {
  if (filter === 'on') return packs.filter((p) => p.enabled);
  if (filter === 'off') return packs.filter((p) => !p.enabled);
  if (filter === 'updates') return packs.filter((p) => p.update && p.update.available);
  return packs;
}

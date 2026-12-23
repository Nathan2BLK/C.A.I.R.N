// The panels of the Control screen that other parts of Cairn bring. One file per panel in this folder, named
// after its slot: a part of Cairn fills its own file and touches nothing else (no route, no rail, no shared style).
// An empty slot (`export default null`) shows nothing.
//
// A panel is one object, the default export of `panels/<id>.mjs`:
//   id         the slot's name; the panel's own page is at #/control/<id>
//   title      a few plain words ("Guarantees")
//   lede       one plain sentence: what the person sees and can set here
//   icon?      an Icon name (components/icons.mjs)
//   feature?   the feature switch it waits for (core/features.mjs); none = shown
//   Tile       a component without props: the body of the tile on Control. Short: one or two <Readout>, one line
//   Page?      a component ({ route }): the whole view at #/control/<id>; route.params.rest holds deeper segments
//   useSignal? a hook without arguments: null while all is well, or { tone: 'attention' | 'warn' | 'error',
//              text, href? } for the one line Control and Home show when the panel needs the person
// Its styles go in styles/panels/<id>.css (already linked from index.html); prefix classes with `cp-<id>-`.
// Building blocks: components/control-panel.mjs (Readout, ReadoutRow, Lever), Card, Badge, AgentFace, meter-bar.
import guarantees from './guarantees.mjs';
import proof from './proof.mjs';
import learning from './learning.mjs';
import cost from './cost.mjs';
import compare from './compare.mjs';
import portability from './portability.mjs';

/** The slots, in the order Control shows them. A new slot: a file here, a stylesheet, a line in this list. */
export const PANEL_SLOTS = Object.freeze(['guarantees', 'proof', 'cost', 'compare', 'learning', 'portability']);
const FILED = { guarantees, proof, learning, cost, compare, portability };
const TONES = ['attention', 'warn', 'error'];

/** Why a filed panel cannot be shown, in plain words; null when it can (test/hub-control.test.mjs runs it on each). */
export function panelProblem(slot, panel) {
  if (panel === null || panel === undefined) return null;
  if (typeof panel !== 'object') return `${slot}: the default export is an object or null`;
  if (panel.id !== slot) return `${slot}: id is "${panel.id}", it must be the file's name`;
  for (const key of ['title', 'lede']) if (typeof panel[key] !== 'string' || !panel[key].trim()) return `${slot}: ${key} is missing`;
  if (typeof panel.Tile !== 'function') return `${slot}: Tile is a component`;
  for (const key of ['Page', 'useSignal']) if (panel[key] !== undefined && typeof panel[key] !== 'function') return `${slot}: ${key} is a function`;
  for (const key of ['icon', 'feature']) if (panel[key] !== undefined && typeof panel[key] !== 'string') return `${slot}: ${key} is a name`;
  return null;
}

/** A signal as Control shows it, or null: an unknown tone or an empty text is dropped, never drawn half. */
export function cleanSignal(signal, from) {
  if (!signal || typeof signal.text !== 'string' || !signal.text.trim()) return null;
  return { from, tone: TONES.includes(signal.tone) ? signal.tone : 'attention', text: signal.text.trim(), href: typeof signal.href === 'string' && signal.href.startsWith('#/') ? signal.href : `#/control/${from}` };
}

/** The filed panels that can be shown, in slot order. */
export const PANELS = Object.freeze(PANEL_SLOTS.map((slot) => FILED[slot]).filter((panel, i) => panel && !panelProblem(PANEL_SLOTS[i], panel)));

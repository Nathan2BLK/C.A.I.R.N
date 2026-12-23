// The contract of a Control panel, without the panels themselves: this file imports nothing, so a test or the
// hub server can read it under Node while a filled panel imports components that need a browser.
// What a panel is: see the top of panels/index.mjs.

/** The slots, in the order Control shows them. A new slot: a file here, a stylesheet, a line in this list. */
export const PANEL_SLOTS = Object.freeze(['guarantees', 'proof', 'cost', 'compare', 'learning', 'portability']);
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

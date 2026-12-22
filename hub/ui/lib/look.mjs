// How the hub looks beyond theme, accent and density: motion, text size, corners and the rail's labels.
// Kept in hub-settings/1 under `look` (null until the person changes one). Pure and DOM-free, so the server
// validates the same shape (core/hub/settings.mjs) and the Workspace window can read the same choices.
//
// Each choice lands on <html> as a data attribute (data-motion, data-text, data-corners, data-rail) that
// styles/tokens.css turns into tokens; components never read the settings themselves.

export const LOOK_OPTIONS = Object.freeze({
  // full: transitions and the pointer effects (magnetic buttons, card light, ripples); calm: transitions only;
  // still: nothing moves. The system's "reduce motion" always wins over full and calm.
  motion: Object.freeze(['full', 'calm', 'still']),
  text: Object.freeze(['small', 'default', 'large']),
  corners: Object.freeze(['sharp', 'stone', 'round']),
  rail: Object.freeze(['labels', 'icons']),
  // hover: resting the pointer on an agent, a pack, a brain… shows its preview card; key: only Space does.
  previews: Object.freeze(['hover', 'key']),
});

export const DEFAULT_LOOK = Object.freeze({ motion: 'full', text: 'default', corners: 'stone', rail: 'labels', previews: 'hover' });

/** Any value -> a complete look. Unknown keys and values fall back to the defaults (a newer hub's choices). */
export function normalizeLook(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [key, allowed] of Object.entries(LOOK_OPTIONS)) out[key] = allowed.includes(value[key]) ? value[key] : DEFAULT_LOOK[key];
  return out;
}

/** Problems with a look sent to the server: [] when it is valid. null is valid (the defaults). */
export function lookProblems(raw) {
  if (raw === null || raw === undefined) return [];
  if (typeof raw !== 'object' || Array.isArray(raw)) return ['look must be null or an object'];
  const problems = [];
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(LOOK_OPTIONS, key)) problems.push(`look has an unknown key: ${key}`);
    else if (!LOOK_OPTIONS[key].includes(raw[key])) problems.push(`look.${key} must be one of ${LOOK_OPTIONS[key].join(', ')}`);
  }
  return problems;
}

/** The look worth saving: null when every choice is the default, so an untouched file stays as it was. */
export function lookToSave(look) {
  const n = normalizeLook(look);
  return Object.keys(DEFAULT_LOOK).every((k) => n[k] === DEFAULT_LOOK[k]) ? null : n;
}

/** The motion that applies: the person's choice, lowered to still when the system asks for less motion. */
export function effectiveMotion(look, systemReduced = false) {
  const m = normalizeLook(look).motion;
  return systemReduced ? 'still' : m;
}

/** The data attributes for <html>: { motion, text, corners, rail }. */
export function lookAttributes(look, systemReduced = false) {
  const n = normalizeLook(look);
  return { motion: effectiveMotion(n, systemReduced), text: n.text, corners: n.corners, rail: n.rail };
}

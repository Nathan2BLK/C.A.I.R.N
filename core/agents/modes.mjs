import { rosterTextProblems } from './roster-text.mjs';

// Coordinator modes come from pack data (`contributes.modes`, schema `cairn.modes/1`), so a profile
// without a pack does not carry that pack's modes. A mode is a name, a one-line route and a few
// one-line rules. Every text lands in the coordinator's always-loaded contract, so it goes through
// the same scans as a roster line and the counts are capped: pack data may add a mode, it must not
// be able to reshape the contract. This module is pure (validation and rendering); `core/packs.mjs`
// reads the files and resolves collisions, `core/agents/roster.mjs` wires the result into the render.

export const MODES_SCHEMA = 'cairn.modes/1';
// UPPER_SNAKE, 3 to 24 characters, starting with a letter.
export const MODE_NAME = /^[A-Z][A-Z0-9_]{2,23}$/;
export const MAX_MODES_PER_PACK = 6;
export const MAX_RULES_PER_MODE = 4;
// `flow` (optional): a tool-neutral role sequence a tool with a native runner renders (core/agents/flows.mjs).
// It never enters the coordinator contract, and a flow that does not validate only loses its rendering.
const MODE_KEYS = ['name', 'route', 'rules', 'flow'];

// The coordinator contract keeps two fixed anchors: the classification sentence of its workflow and
// the `## Mode routing` heading. Both must appear exactly once.
export const CLASSIFY_ANCHOR = 'Classify the request as exactly one mode.';
export const MODES_ANCHOR = /^## Mode routing[ \t]*$/gm;
export const MODE_RULES_HEADING = '### Mode rules';

const textProblems = (text) => {
  const { shape, suspicious } = rosterTextProblems(text);
  return [...shape, ...suspicious];
};

/**
 * The modes of one modes file value and why it cannot be used. Any problem refuses the whole file
 * (the pack is skipped): a partly loaded mode list would silently change what the coordinator routes.
 * @returns {{modes: Array<{name: string, route: string, rules: string[], flow?: object}>, problems: string[]}}
 */
export function readModes(value) {
  const problems = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { modes: [], problems: ['modes file must be an object'] };
  if (value.schema !== MODES_SCHEMA) problems.push(`"schema" must be "${MODES_SCHEMA}"`);
  if (!Array.isArray(value.modes)) return { modes: [], problems: [...problems, 'modes file needs a "modes" array'] };
  if (value.modes.length > MAX_MODES_PER_PACK) problems.push(`a pack contributes at most ${MAX_MODES_PER_PACK} modes (found ${value.modes.length})`);
  const modes = [];
  const seen = new Set();
  for (const [index, mode] of value.modes.entries()) {
    if (!mode || typeof mode !== 'object' || Array.isArray(mode)) { problems.push(`mode ${index + 1} is not an object`); continue; }
    const { name, route, rules = [] } = mode;
    if (typeof name !== 'string' || !MODE_NAME.test(name)) {
      problems.push(`mode name ${JSON.stringify(name ?? null)} must be UPPER_SNAKE (letters, digits and underscores, 3 to 24 characters, starting with a letter)`);
      continue;
    }
    if (seen.has(name)) { problems.push(`mode ${name} is defined twice in this pack`); continue; }
    seen.add(name);
    for (const key of Object.keys(mode)) if (!MODE_KEYS.includes(key)) problems.push(`mode ${name}: unknown key "${key}"`);
    for (const problem of textProblems(route)) problems.push(`route of mode ${name}: ${problem}`);
    if (!Array.isArray(rules)) { problems.push(`mode ${name}: "rules" must be an array of lines`); continue; }
    if (rules.length > MAX_RULES_PER_MODE) problems.push(`mode ${name} has ${rules.length} rules; at most ${MAX_RULES_PER_MODE}`);
    for (const [position, rule] of rules.entries()) {
      for (const problem of textProblems(rule)) problems.push(`rule ${position + 1} of mode ${name}: ${problem}`);
    }
    if (mode.flow !== undefined && (!mode.flow || typeof mode.flow !== 'object' || Array.isArray(mode.flow))) {
      problems.push(`mode ${name}: "flow" must be an object`);
    }
    modes.push({ name, route, rules: [...rules], ...(mode.flow !== undefined ? { flow: mode.flow } : {}) });
  }
  return problems.length > 0 ? { modes: [], problems } : { modes, problems };
}

// Enforced at render too, not only when the pack loads: nothing unchecked reaches the contract.
function assertMode({ name, route, rules = [] }) {
  if (typeof name !== 'string' || !MODE_NAME.test(name)) throw new Error(`Mode name ${JSON.stringify(name ?? null)} cannot go into the coordinator contract`);
  for (const [label, text] of [[`Route of mode ${name}`, route], ...rules.map((rule) => [`Rule of mode ${name}`, rule])]) {
    const problems = textProblems(text);
    if (problems.length > 0) throw new Error(`${label} cannot go into the coordinator contract: ${problems.join('; ')}`);
  }
}

/** `A`, `A or B`, `A, B or C`: the mode names as the classification sentence lists them. */
export function modeList(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/** The generated body of `## Mode routing`: one route line per mode, then the rules of all modes (each once). */
export function modeSection(modes) {
  const routes = modes.map(({ name, route }) => `- ${name}: ${route}`).join('\n');
  const rules = [...new Set(modes.flatMap(({ rules: lines = [] }) => lines))];
  return rules.length === 0 ? routes : `${routes}\n\n${MODE_RULES_HEADING}\n\n${rules.map((rule) => `- ${rule}`).join('\n')}`;
}

/**
 * The coordinator contract with its mode list and `## Mode routing` section generated from `modes`
 * (already ordered: base pack first, then packs by layer and id). With modes to render, throws unless
 * each anchor appears exactly once, so a contract edit cannot silently drop the modes.
 */
export function withModes(contract, modes) {
  // A pack set without modes (a fixture, a coordinator from another pack) renders the contract as written.
  if (modes.length === 0) return contract;
  for (const mode of modes) assertMode(mode);
  const sentences = contract.split(CLASSIFY_ANCHOR).length - 1;
  if (sentences !== 1) throw new Error(`Coordinator contract needs exactly one "${CLASSIFY_ANCHOR}" sentence; found ${sentences}`);
  // The sentence is completed before the generated section is inserted, so pack text is never searched for it.
  const names = modeList(modes.map(({ name }) => name));
  const classified = contract.replace(CLASSIFY_ANCHOR, () => `${CLASSIFY_ANCHOR.slice(0, -1)}: ${names}.`);
  const anchors = [...classified.matchAll(MODES_ANCHOR)];
  if (anchors.length !== 1) throw new Error(`Coordinator contract needs exactly one "## Mode routing" heading; found ${anchors.length}`);
  const start = anchors[0].index + anchors[0][0].length;
  const next = classified.slice(start).search(/^## /m);
  const end = next === -1 ? classified.length : start + next;
  const head = classified.slice(0, end).replace(/\s+$/, '');
  const rest = classified.slice(end);
  return `${head}\n\n${modeSection(modes)}${rest ? `\n\n${rest}` : ''}`;
}

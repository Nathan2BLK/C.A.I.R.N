// `requires.engines` of a pack manifest (docs/SPEC.md, "Engines"). Pure.
//   "requires": { "engines": { "slidev": ">=52", "python-pptx": "*",
//                              "pandoc": { "range": ">=3", "optional": true } } }
// An engine requirement never decides whether a pack loads: a pack whose tool is missing still loads,
// so its agents can say what is missing. It is checked by `cairn doctor`.
import { isValidRange } from '../spec/semver.mjs';
import { ENGINE_IDS, isCustomEngine } from './registry.mjs';

/**
 * @param {unknown} value the `requires.engines` object of a manifest
 * @returns {{engines: Record<string, {range: string, optional: boolean}>, problems: string[]}}
 * Strict: an unknown id, an invalid range or an unexpected key is a problem, and that entry is left out.
 */
export function parseEngineRequirements(value) {
  const engines = {};
  const problems = [];
  if (value === undefined) return { engines, problems };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { engines, problems: ['"requires.engines" must be an object: {"<engine id>": "<version range>"}.'] };
  }
  for (const [id, entry] of Object.entries(value)) {
    const where = `"requires.engines.${id}"`;
    if (!ENGINE_IDS.includes(id) && !isCustomEngine(id)) {
      problems.push(`"requires.engines" names an unknown engine ${JSON.stringify(id)} (known: ${ENGINE_IDS.join(', ')}; use an "x-" id for your own).`);
      continue;
    }
    const detailed = entry && typeof entry === 'object' && !Array.isArray(entry);
    if (detailed) {
      const extra = Object.keys(entry).filter((key) => key !== 'range' && key !== 'optional');
      if (extra.length > 0) { problems.push(`${where} has unknown key${extra.length > 1 ? 's' : ''} ${extra.join(', ')} (allowed: range, optional).`); continue; }
      if (entry.optional !== undefined && typeof entry.optional !== 'boolean') { problems.push(`${where}: "optional" must be true or false.`); continue; }
    } else if (typeof entry !== 'string') {
      problems.push(`${where} must be a version range or {"range": "<range>", "optional": true}.`);
      continue;
    }
    const range = detailed ? entry.range ?? '*' : entry;
    if (!isValidRange(range)) { problems.push(`${where} is not a valid version range.`); continue; }
    engines[id] = { range, optional: detailed ? entry.optional === true : false };
  }
  return { engines, problems };
}

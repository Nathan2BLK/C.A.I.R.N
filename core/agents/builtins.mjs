import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rosterTextProblems } from './roster-text.mjs';
import { parseJson } from '../fs/json.mjs';

// Harness built-in agents (for example Copilot's `rubber-duck`) are facts of each adapter
// (`builtinAgents` in adapters/<id>/manifest.json); which ones the coordinator may use is policy,
// kept in pack data (`contributes.builtins`, `{ "allow": [{ name, harnesses, purpose }] }`).
// Only harnesses that render a coordinator get a roster; VS Code shares the Copilot rendering.
export const ROSTER_HARNESSES = ['copilot', 'kiro', 'claude-code', 'codex'];
const WHEN_CUE = /\b(when|use|after|before|once|if|whenever|during)\b/i;

const adaptersRoot = new URL('../../adapters/', import.meta.url);

/** The built-in agent names a harness ships, from its adapter manifest. */
export function harnessBuiltins(harness) {
  const manifest = parseJson(readFileSync(fileURLToPath(new URL(`${harness}/manifest.json`, adaptersRoot)), 'utf8'));
  if (!Array.isArray(manifest.builtinAgents)) throw new Error(`Adapter ${harness} manifest has no builtinAgents list`);
  return manifest.builtinAgents;
}

/** Problems of one allowlist entry, as plain messages. `agentNames` are the Cairn agent names (no collisions). */
export function builtinProblems(entry, { agentNames = new Set() } = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return ['entry is not an object'];
  const problems = [];
  const name = entry.name;
  if (typeof name !== 'string' || !name) problems.push('name is required');
  if (typeof entry.purpose !== 'string' || !WHEN_CUE.test(entry.purpose)) problems.push('purpose must say when to use it');
  if (typeof entry.purpose === 'string') {
    const { shape, suspicious } = rosterTextProblems(entry.purpose);
    for (const problem of [...shape, ...suspicious]) problems.push(`purpose ${problem}`);
  }
  if (!Array.isArray(entry.harnesses) || entry.harnesses.length === 0) problems.push('harnesses must be a non-empty list');
  for (const harness of Array.isArray(entry.harnesses) ? entry.harnesses : []) {
    if (!ROSTER_HARNESSES.includes(harness)) problems.push(`unknown harness "${harness}" (one of ${ROSTER_HARNESSES.join(', ')})`);
    else if (typeof name === 'string' && !harnessBuiltins(harness).includes(name)) problems.push(`"${name}" is not a ${harness} built-in agent`);
  }
  if (typeof name === 'string' && agentNames.has(name)) problems.push(`"${name}" is also a Cairn agent name`);
  for (const key of Object.keys(entry)) if (!['name', 'harnesses', 'purpose'].includes(key)) problems.push(`unknown key "${key}"`);
  return problems;
}

/** The `allow` list of a builtins file value; anything else is a problem, not an empty list. */
export function allowList(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.allow)) throw new Error('builtins file needs an "allow" array');
  return value.allow;
}

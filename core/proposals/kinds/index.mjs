import { assertKeyPattern } from '../config-root.mjs';
import { WRITE_ROOTS } from '../descriptor.mjs';
import { refuse } from '../guards.mjs';
import instructionAdd from './instruction-add.mjs';
import note from './note.mjs';
import skillAdd from './skill-add.mjs';

// Registry of kind modules. A kind is a module exporting:
//   kind: 'kebab-name', title, writeRoot: 'personal' | 'config', configKeys (config root only)
//   draft?({ content }) -> [{ path, content }]   (paths may contain {id}); lets `propose new --file` build the files
//   validate(proposal, ctx) -> target            throws Refused; runs at intake, preview and accept
//   preview(proposal, ctx) -> { summary, changes, undo, ... }   (registry returns the frozen descriptor)
//   apply(proposal, ctx) -> { written }          only through ctx.personal / ctx.config
//   revert(record, ctx) -> { restored }          usually ctx.undo(record)
// Built-in kinds are registered below; add yours by importing it here (see docs/AUDIT.md).
const NAME = /^[a-z][a-z0-9-]{1,40}$/;
const registry = new Map();

export function assertKindModule(mod) {
  if (!mod || typeof mod !== 'object') throw new Error('A kind module must be an object');
  if (!NAME.test(String(mod.kind))) throw new Error(`Invalid kind name: ${JSON.stringify(mod.kind)} (kebab-case, 2 to 41 characters)`);
  if (typeof mod.title !== 'string' || !mod.title) throw new Error(`Kind ${mod.kind} needs a title`);
  if (!WRITE_ROOTS.includes(mod.writeRoot)) throw new Error(`Kind ${mod.kind} needs writeRoot ${WRITE_ROOTS.join(' or ')}`);
  for (const fn of ['validate', 'preview', 'apply', 'revert']) if (typeof mod[fn] !== 'function') throw new Error(`Kind ${mod.kind} needs a ${fn} function`);
  if (mod.draft !== undefined && typeof mod.draft !== 'function') throw new Error(`Kind ${mod.kind}: draft must be a function`);
  if (mod.writeRoot === 'config') {
    if (!Array.isArray(mod.configKeys) || mod.configKeys.length === 0) throw new Error(`Kind ${mod.kind} writes config and must declare configKeys`);
    mod.configKeys.forEach(assertKeyPattern);
  } else if (mod.configKeys !== undefined) {
    throw new Error(`Kind ${mod.kind} writes the personal pack and cannot declare configKeys`);
  }
  return mod;
}

export function registerKind(mod) {
  assertKindModule(mod);
  if (registry.has(mod.kind)) throw new Error(`Kind ${mod.kind} is already registered`);
  registry.set(mod.kind, mod);
  return mod;
}

export const BUILTIN_KINDS = Object.freeze([instructionAdd.kind, skillAdd.kind, note.kind]);
for (const mod of [instructionAdd, skillAdd, note]) registerKind(mod);

/** Removes a kind registered at run time (tests, tools); built-in kinds stay. */
export function unregisterKind(name) {
  if (BUILTIN_KINDS.includes(name)) throw new Error(`Kind ${name} is built in and cannot be unregistered`);
  return registry.delete(name);
}

export const kindNames = () => [...registry.keys()];

export function getKind(name, { optional = false } = {}) {
  const mod = registry.get(name);
  if (mod) return mod;
  if (optional) return null;
  return refuse(`unknown kind "${name}" (expected ${kindNames().join(', ')})`);
}

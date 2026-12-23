// Optional modules of a pack (docs/SPEC.md, "Modules"): a module names parts of the pack (agents, skills, modes,
// MCP servers, recipes) a person can leave out. A part no module names is the base of the pack and is always there.
// A profile is a named list of modules, to choose them in one go. The person's choice lives in the config
// (`packChoices.<pack>.modules`), never in the pack, so an update keeps it.
//
// Pure: core/packs.mjs reads the packs and the config, and applies what this file decides.
import { requestedServers } from './mcp/declarations.mjs';
import { PACK_CHOICES_KEY, agentNeeds, splitNeeds } from './pack-choices.mjs';

/** The manifest key of each kind of part, and where core/packs.mjs keeps those parts. */
export const MODULE_PARTS = Object.freeze({ agents: 'agents', skills: 'skills', modes: 'modes', mcp: 'servers', recipes: 'recipes' });
/** The first Cairn that knows modules: an older one ignores them and turns the whole pack on. */
export const MODULES_SINCE = '1.3.0';
const PART_KEYS = Object.keys(MODULE_PARTS);
const PART_WORD = { agents: 'agent', skills: 'skill', modes: 'mode', mcp: 'MCP server', recipes: 'recipe' };
export const MODULE_LIMITS = Object.freeze({ modules: 12, profiles: 8, title: 60, description: 200, parts: 100 });

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isId = (value) => typeof value === 'string' && /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(value) && value.length <= 40 && !['default', 'on', 'off'].includes(value);
// These words are shown to a person who decides, so a character nobody sees is refused.
const isLine = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max && !/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/u.test(value);

/** What is wrong with `modules` and `profiles` of a manifest, as plain sentences (empty when valid or absent). */
export function moduleProblems(manifest) {
  const problems = [];
  const { modules, profiles } = manifest ?? {};
  if (modules === undefined) return profiles === undefined ? [] : ['"profiles" needs "modules": a profile is a list of modules.'];
  if (!isObject(modules) || !Object.keys(modules).length) return ['"modules" must be an object of module ids.'];
  if (Object.keys(modules).length > MODULE_LIMITS.modules) problems.push(`At most ${MODULE_LIMITS.modules} modules: a pack that needs more is several packs.`);
  const owner = new Map();
  for (const [id, module] of Object.entries(modules)) {
    const where = `Module "${id}"`;
    if (!isId(id)) problems.push(`${where}: an id is lower-case words joined by dashes, at most 40 characters, and not "default", "on" or "off".`);
    if (!isObject(module)) { problems.push(`${where} must be an object.`); continue; }
    for (const key of Object.keys(module)) if (!['title', 'description', 'default', ...PART_KEYS].includes(key) && !key.startsWith('x-')) problems.push(`${where} has an unknown field "${key}".`);
    if (!isLine(module.title, MODULE_LIMITS.title)) problems.push(`${where} needs a "title" of 1 to ${MODULE_LIMITS.title} characters.`);
    if (!isLine(module.description, MODULE_LIMITS.description)) problems.push(`${where} needs a "description" of 1 to ${MODULE_LIMITS.description} characters that says who it is for.`);
    if (module.default !== undefined && typeof module.default !== 'boolean') problems.push(`${where}: "default" is true or false.`);
    let count = 0;
    for (const key of PART_KEYS) {
      if (module[key] === undefined) continue;
      if (!Array.isArray(module[key]) || module[key].length > MODULE_LIMITS.parts || module[key].some((name) => typeof name !== 'string' || !name)) { problems.push(`${where}: "${key}" must be a list of names.`); continue; }
      for (const name of module[key]) {
        count += 1;
        const mark = `${key}\0${name}`;
        if (owner.has(mark)) problems.push(owner.get(mark) === id ? `${where} names the ${PART_WORD[key]} "${name}" twice.` : `The ${PART_WORD[key]} "${name}" is in the modules "${owner.get(mark)}" and "${id}": keep it in one, or in none so it is always there.`);
        else owner.set(mark, id);
      }
    }
    if (!count) problems.push(`${where} names nothing: list its ${PART_KEYS.join(', ')}.`);
  }
  if (profiles !== undefined) {
    if (!isObject(profiles)) return [...problems, '"profiles" must be an object of profile ids.'];
    if (Object.keys(profiles).length > MODULE_LIMITS.profiles) problems.push(`At most ${MODULE_LIMITS.profiles} profiles.`);
    for (const [id, profile] of Object.entries(profiles)) {
      const where = `Profile "${id}"`;
      if (!isId(id)) problems.push(`${where}: an id is lower-case words joined by dashes, at most 40 characters, and not "default", "on" or "off".`);
      if (!isObject(profile)) { problems.push(`${where} must be an object.`); continue; }
      for (const key of Object.keys(profile)) if (!['title', 'description', 'modules'].includes(key) && !key.startsWith('x-')) problems.push(`${where} has an unknown field "${key}".`);
      if (!isLine(profile.title, MODULE_LIMITS.title)) problems.push(`${where} needs a "title" of 1 to ${MODULE_LIMITS.title} characters.`);
      if (profile.description !== undefined && !isLine(profile.description, MODULE_LIMITS.description)) problems.push(`${where}: "description" is 1 to ${MODULE_LIMITS.description} characters.`);
      if (!Array.isArray(profile.modules)) { problems.push(`${where} needs "modules", the list of modules it turns on (an empty list keeps the base only).`); continue; }
      if (new Set(profile.modules).size !== profile.modules.length) problems.push(`${where} names a module twice.`);
      for (const name of profile.modules) if (typeof name !== 'string' || !Object.hasOwn(modules, name)) problems.push(`${where} names the module "${name}", which does not exist.`);
    }
  }
  return problems;
}

/** The modules of a valid manifest: `[{ id, title, description, default, parts: { agents: [...], ... } }]`, in the author's order. */
export function readModules(manifest) {
  if (!isObject(manifest?.modules) || moduleProblems(manifest).length) return [];
  return Object.entries(manifest.modules).map(([id, module]) => ({
    id, title: module.title, description: module.description, default: module.default !== false,
    parts: Object.fromEntries(PART_KEYS.map((key) => [key, [...(module[key] ?? [])]])),
  }));
}

/** The profiles of a valid manifest: `[{ id, title, description, modules }]`. */
export function readProfiles(manifest) {
  if (!isObject(manifest?.profiles) || moduleProblems(manifest).length) return [];
  return Object.entries(manifest.profiles).map(([id, profile]) => ({ id, title: profile.title, description: profile.description ?? '', modules: [...profile.modules] }));
}

const nameOf = (item) => item.name;
const ownerOf = (modules, key, name) => modules.find((module) => module.parts[key].includes(name))?.id ?? null;

/**
 * What the modules say that the pack's parts contradict. `problems` skip the pack: a name that is not there, or a
 * mode whose steps need an agent a person could leave out. `warnings` are for its author.
 */
export function modulePartProblems(modules, artifacts) {
  const problems = [];
  const warnings = [];
  for (const module of modules) {
    for (const [key, field] of Object.entries(MODULE_PARTS)) {
      const known = new Set((artifacts[field] ?? []).map(nameOf));
      for (const name of module.parts[key]) if (!known.has(name)) problems.push(`Module "${module.id}" names the ${PART_WORD[key]} "${name}", which the pack does not have.`);
    }
  }
  const says = (id) => (id ? `the module "${id}"` : 'the base of the pack');
  for (const mode of artifacts.modes ?? []) {
    const home = ownerOf(modules, 'modes', mode.name);
    for (const agent of artifacts.agents ?? []) {
      const needed = ownerOf(modules, 'agents', agent.name);
      if (!needed || needed === home) continue;
      const { blocking, named } = splitNeeds(agentNeeds(agent.name, { modes: [mode] }));
      if (blocking.length) problems.push(`The mode "${mode.name}" (${says(home)}) has a step for the agent "${agent.name}", which is in ${says(needed)}: keep them together.`);
      else if (named.length) warnings.push(`The mode "${mode.name}" (${says(home)}) names the agent "${agent.name}", which is in ${says(needed)}: without that module the coordinator is told the agent is off.`);
    }
  }
  for (const agent of artifacts.agents ?? []) {
    const home = ownerOf(modules, 'agents', agent.name);
    for (const server of requestedServers(agent.tools)) {
      const needed = ownerOf(modules, 'mcp', server);
      if (needed && needed !== home) warnings.push(`The agent "${agent.name}" (${says(home)}) uses the MCP server "${server}", which is in ${says(needed)}: without that module it works without it.`);
    }
  }
  return { problems, warnings };
}

/**
 * The module choices of a config: `Map<pack, Map<module, boolean>>`. A value of the wrong shape is ignored with a
 * problem, so one hand-edited mistake never stops every command.
 */
export function readModuleChoices(config) {
  const choices = new Map();
  const problems = [];
  const all = config?.[PACK_CHOICES_KEY];
  if (!isObject(all)) return { choices, problems };
  for (const [pack, mine] of Object.entries(all)) {
    if (!isObject(mine) || mine.modules === undefined) continue;
    if (!isObject(mine.modules) || Object.values(mine.modules).some((value) => typeof value !== 'boolean')) {
      problems.push(`Config "${PACK_CHOICES_KEY}.${pack}.modules" must give true or false for each module; it is ignored.`);
      continue;
    }
    choices.set(pack, new Map(Object.entries(mine.modules)));
  }
  return { choices, problems };
}

/** Each module with `on`: the person's choice, else what the author proposes. */
export const moduleStates = (modules, chosen) => modules.map((module) => ({ ...module, on: chosen?.get(module.id) ?? module.default, chosen: chosen?.has(module.id) ?? false }));

/** The profile the states match exactly, or null. */
export function activeProfile(profiles, states) {
  const on = states.filter((module) => module.on).map(({ id }) => id).sort().join();
  return profiles.find((profile) => [...profile.modules].sort().join() === on)?.id ?? null;
}

/** The artifacts of a pack without the parts of the modules that are off. The same object when none is. */
export function withoutModules(artifacts, states) {
  const off = states.filter((module) => !module.on);
  if (!off.length) return artifacts;
  const next = { ...artifacts };
  for (const [key, field] of Object.entries(MODULE_PARTS)) {
    const names = new Set(off.flatMap((module) => module.parts[key]));
    if (names.size) next[field] = (artifacts[field] ?? []).filter((item) => !names.has(item.name));
  }
  return next;
}

/** Only the parts of one module, in the shape core/packs.mjs gives a pack's parts. */
export const modulePart = (module, artifacts) => Object.fromEntries(Object.entries(MODULE_PARTS).map(([key, field]) => [field, (artifacts[field] ?? []).filter(({ name }) => module.parts[key].includes(name))]));

/**
 * The config with the modules of `pack` set as `set` says (`{ module: boolean }`, or null to follow the author
 * again). Every other choice is kept; an entry left empty is removed.
 */
export function withModuleChoice(config, { pack, set }) {
  const all = isObject(config?.[PACK_CHOICES_KEY]) ? { ...config[PACK_CHOICES_KEY] } : {};
  const mine = isObject(all[pack]) ? { ...all[pack] } : {};
  const next = set === null ? {} : { ...(isObject(mine.modules) ? mine.modules : {}), ...set };
  if (Object.keys(next).length) mine.modules = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1))); else delete mine.modules;
  if (Object.keys(mine).length) all[pack] = mine; else delete all[pack];
  const { [PACK_CHOICES_KEY]: _previous, ...rest } = config ?? {};
  return Object.keys(all).length ? { ...rest, [PACK_CHOICES_KEY]: all } : rest;
}

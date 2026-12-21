// Per-person choices inside a pack (config `packChoices`): one object per pack id, the one place where a person
// shapes a pack they turned on without forking it. Today it holds `agentsOff`, the pack's agents this person
// does not want rendered. Other keys are kept as written, so later choices (optional modules, profiles, tools)
// can join the same object without a schema change; a key this version does not know is never dropped.
//
// Pure: reading and writing the config, and the checks that need the resolved packs, live in core/packs.mjs.

export const PACK_CHOICES_KEY = 'packChoices';

const AGENT_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The agents each pack has turned off, from a config: `Map<pack, Set<agent>>`. A value that is not the right
 * shape is ignored (with a problem), so one hand-edited mistake never stops every command.
 * @returns {{ off: Map<string, Set<string>>, problems: string[] }}
 */
export function readAgentsOff(config) {
  const off = new Map();
  const problems = [];
  const value = config?.[PACK_CHOICES_KEY];
  if (value === undefined) return { off, problems };
  if (!isObject(value)) return { off, problems: [`Config "${PACK_CHOICES_KEY}" must be an object of pack ids; it is ignored.`] };
  for (const [pack, choices] of Object.entries(value)) {
    if (!isObject(choices)) { problems.push(`Config "${PACK_CHOICES_KEY}.${pack}" must be an object; it is ignored.`); continue; }
    if (choices.agentsOff === undefined) continue;
    if (!Array.isArray(choices.agentsOff) || choices.agentsOff.some((name) => typeof name !== 'string' || !AGENT_NAME.test(name))) {
      problems.push(`Config "${PACK_CHOICES_KEY}.${pack}.agentsOff" must be a list of agent names; it is ignored.`);
      continue;
    }
    if (choices.agentsOff.length > 0) off.set(pack, new Set(choices.agentsOff));
  }
  return { off, problems };
}

/** True when `agent` of `pack` is turned off in `off` (from readAgentsOff). */
export const agentIsOff = (off, pack, agent) => Boolean(off?.get(pack)?.has(agent));

/**
 * The config with `agent` of `pack` turned on or off. Other packs' choices and any other key of this pack's
 * choices are kept; an empty `agentsOff` and then an empty pack entry are removed, so turning everything back
 * on leaves the config as it was.
 */
export function withAgentChoice(config, { pack, agent, enabled }) {
  const all = isObject(config?.[PACK_CHOICES_KEY]) ? { ...config[PACK_CHOICES_KEY] } : {};
  const mine = isObject(all[pack]) ? { ...all[pack] } : {};
  const current = Array.isArray(mine.agentsOff) ? mine.agentsOff.filter((name) => typeof name === 'string') : [];
  const next = enabled ? current.filter((name) => name !== agent) : [...new Set([...current, agent])].sort();
  if (next.length > 0) mine.agentsOff = next; else delete mine.agentsOff;
  if (Object.keys(mine).length > 0) all[pack] = mine; else delete all[pack];
  const { [PACK_CHOICES_KEY]: _previous, ...rest } = config ?? {};
  return Object.keys(all).length > 0 ? { ...rest, [PACK_CHOICES_KEY]: all } : rest;
}

// "planner if needed, then developer" names developer; "developer-lite" does not name developer.
const escapeRegExp = (value) => String(value).replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
const names = (text, agent) => new RegExp(`(^|[^a-z0-9-])${escapeRegExp(agent)}([^a-z0-9-]|$)`, 'i').test(String(text ?? ''));

/**
 * What still needs `agent` among the coordinator modes that stay loaded: a mode whose route or rules name it, or
 * whose flow has a step for that role. Each need says where it is, so a refusal can name it.
 * @returns {Array<{ kind: 'mode', pack: string, name: string, where: 'route'|'rules'|'flow' }>}
 */
export function agentNeeds(agent, { modes = [] } = {}) {
  const needs = [];
  for (const mode of modes) {
    const where = names(mode.route, agent) ? 'route'
      : (mode.rules ?? []).some((rule) => names(rule, agent)) ? 'rules'
        : (mode.flow?.steps ?? []).some((step) => step?.role === agent) ? 'flow' : null;
    if (where) needs.push({ kind: 'mode', pack: mode.pack, name: mode.name, where });
  }
  return needs;
}

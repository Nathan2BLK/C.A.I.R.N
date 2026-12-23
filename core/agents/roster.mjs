import { BASE_PACK, resolvePackSet, selectedPackAgents, shippedPackOrder } from '../packs.mjs';
import { agentNeeds, agentsOffLine } from '../pack-choices.mjs';
import { ROSTER_HARNESSES } from './builtins.mjs';
import { withModes } from './modes.mjs';
import { assertRosterText } from './roster-text.mjs';

// The coordinator's team list is generated from pack data, so a new pack or agent never needs a
// contract or adapter edit. The coordinator contract keeps one fixed anchor (`## Team` and its rule);
// the roster is appended to that section. Its modes are generated the same way (./modes.mjs). Pure function of the pack files (render determinism).

export const COORDINATOR = 'coordinator';
export const TEAM_ANCHOR = /^## Team[ \t]*$/gm;
export const HARNESS_HEADING = '### Harness agents (this tool only)';
// Said only where a harness agent is listed: without one, the `## Team` rule already keeps dispatch to the roles.
export const HARNESS_RULE = 'Use a harness agent only if no role fits, and name it in the report.';

/**
 * Harness built-in agents the selected packs allow for this harness. Entries were validated when the
 * packs resolved (a pack with an invalid entry is skipped with a finding, not thrown here).
 */
export function allowedBuiltins({ packs, harness }) {
  if (!ROSTER_HARNESSES.includes(harness)) throw new Error(`No roster for harness ${harness}`);
  const allowed = [];
  for (const { pack, entries } of resolvePackSet([...packs]).builtins) {
    for (const entry of entries) {
      if (entry.harnesses.includes(harness) && !allowed.some(({ name }) => name === entry.name)) allowed.push({ ...entry, pack });
    }
  }
  return allowed;
}

/**
 * The roster entries: core roles (base pack, definition order, coordinator excluded), then one group
 * per other pack by name, then the harness agents allowed for this harness. `roster: false` hides an
 * agent (it stays dispatchable by name); an agent without a roster line is listed by name only.
 */
export function rosterEntries({ packs, harness, builtins = allowedBuiltins({ packs, harness }), agents: definitions = selectedPackAgents(packs) }) {
  const agents = definitions.filter(({ name, roster }) => name !== COORDINATOR && roster !== false);
  // Enforced here too, not only by lint: pack data must not reshape the coordinator contract.
  const line = ({ name, roster }) => ({
    name,
    line: typeof roster === 'string' ? `- ${name}: ${assertRosterText(roster, `Roster line of ${name}`)}` : `- ${name}`,
  });
  const groups = [];
  for (const pack of shippedPackOrder(packs)) {
    const members = agents.filter((agent) => agent.pack === pack).map(line);
    if (members.length > 0) groups.push({ pack, heading: pack === BASE_PACK ? null : `### ${pack}`, members });
  }
  const harnessAgents = builtins.map(({ name, purpose }) => ({ name, line: `- ${name}: ${assertRosterText(purpose, `Purpose of harness agent ${name}`)}` }));
  if (harnessAgents.length > 0) groups.push({ pack: null, heading: HARNESS_HEADING, rule: HARNESS_RULE, members: harnessAgents, builtin: true });
  return groups;
}

/** Names the coordinator may dispatch on this harness: listed roles, then allowed harness agents. */
export function rosterNames(options) {
  const groups = rosterEntries(options);
  return {
    roles: groups.filter(({ builtin }) => !builtin).flatMap(({ members }) => members.map(({ name }) => name)),
    builtins: groups.filter(({ builtin }) => builtin).flatMap(({ members }) => members.map(({ name }) => name)),
  };
}

/**
 * Every role the coordinator may start on a harness that enforces an allowlist (Kiro `subagent/<name>`,
 * Claude Code `Agent(...)`): the roster roles first, then the roles hidden with `roster: false`. A hidden
 * role is left out of the team list, never out of reach: it stays dispatchable by name (docs/DEFINITION-LINT.md).
 */
export function dispatchableRoles({ packs, harness, agents: definitions = selectedPackAgents(packs), ...rest }) {
  const listed = rosterNames({ packs, harness, agents: definitions, ...rest }).roles;
  const hidden = definitions
    .filter(({ name, roster }) => name !== COORDINATOR && roster === false && !listed.includes(name))
    .map(({ name }) => name);
  return [...listed, ...hidden];
}

export function rosterSection(options) {
  return rosterEntries(options)
    .map(({ heading, rule, members }) => [heading, rule, members.map(({ line }) => line).join('\n')].filter(Boolean).join('\n\n'))
    .join('\n\n');
}

/** The coordinator contract with the roster appended to its `## Team` section. Throws unless there is exactly one anchor. */
export function withRoster(contract, roster) {
  const anchors = [...contract.matchAll(TEAM_ANCHOR)];
  if (anchors.length !== 1) throw new Error(`Coordinator contract needs exactly one "## Team" heading; found ${anchors.length}`);
  if (!roster) return contract;
  const start = anchors[0].index + anchors[0][0].length;
  const next = contract.slice(start).search(/^## /m);
  const end = next === -1 ? contract.length : start + next;
  const section = contract.slice(0, end).replace(/\s+$/, '');
  const rest = contract.slice(end);
  return `${section}\n\n${roster}${rest ? `\n\n${rest}` : ''}`;
}

/**
 * The agent as the harness renders it: the coordinator gets its generated roster and the modes the
 * enabled packs contribute (its mode list and `## Mode routing` section). Agents the person turned off are
 * named in one line above the roster, so a mode or a skill that mentions one still has an answer.
 */
export function renderableAgent(agent, { packs, harness }) {
  if (agent.name !== COORDINATOR) return agent;
  const { modes, agents, agentsOff, modulesOff } = resolvePackSet([...packs]);
  const contract = withModes(agent.contract, modes);
  // An agent of a module the person left out is named only when a mode still mentions it: nobody else asks for it.
  const here = new Set(agents.map(({ name }) => name));
  const missing = modulesOff.flatMap((module) => module.agents).filter((name) => !here.has(name) && agentNeeds(name, { modes }).length > 0);
  const off = agentsOffLine([...new Set([...agentsOff.map(({ name }) => name), ...missing])]);
  return { ...agent, contract: withRoster(contract, [off, rosterSection({ packs, harness })].filter(Boolean).join('\n\n')) };
}

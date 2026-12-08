import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_PACK, selectedPackAgents, shippedPackOrder } from '../packs.mjs';
import { ROSTER_HARNESSES, allowList, builtinProblems } from './builtins.mjs';
import { assertRosterText } from './roster-text.mjs';

// The coordinator's team list is generated from pack data, so a new pack or agent never needs a
// contract or adapter edit. The coordinator contract keeps one fixed anchor (`## Team` and its rule);
// the roster is appended to that section. Pure function of the pack files (render determinism).

const packsRoot = fileURLToPath(new URL('../../packs/', import.meta.url));
export const COORDINATOR = 'coordinator';
export const TEAM_ANCHOR = /^## Team[ \t]*$/gm;
export const HARNESS_HEADING = '### Harness agents (this tool only)';

/** Harness built-in agents the selected packs allow for this harness (validated; a bad entry throws). */
export function allowedBuiltins({ packs, harness }) {
  if (!ROSTER_HARNESSES.includes(harness)) throw new Error(`No roster for harness ${harness}`);
  const agentNames = new Set(selectedPackAgents(packs).map(({ name }) => name));
  const allowed = [];
  for (const pack of shippedPackOrder(packs)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(packsRoot, pack, 'pack.json'), 'utf8'));
    } catch {
      continue;
    }
    const file = manifest?.contributes?.builtins;
    if (typeof file !== 'string') continue;
    const path = join(packsRoot, pack, file);
    if (!existsSync(path)) throw new Error(`Pack ${pack} contributes builtins ${file}, which is missing`);
    for (const entry of allowList(JSON.parse(readFileSync(path, 'utf8')))) {
      const problems = builtinProblems(entry, { agentNames });
      if (problems.length > 0) throw new Error(`Invalid built-in agent entry in ${pack}/${file}: ${problems.join('; ')}`);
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
  if (harnessAgents.length > 0) groups.push({ pack: null, heading: HARNESS_HEADING, members: harnessAgents, builtin: true });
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

export function rosterSection(options) {
  return rosterEntries(options)
    .map(({ heading, members }) => [heading, members.map(({ line }) => line).join('\n')].filter(Boolean).join('\n\n'))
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

/** The agent as the harness renders it: the coordinator gets its generated roster. */
export function renderableAgent(agent, { packs, harness }) {
  if (agent.name !== COORDINATOR) return agent;
  return { ...agent, contract: withRoster(agent.contract, rosterSection({ packs, harness })) };
}

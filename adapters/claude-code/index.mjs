import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withModes } from '../../core/agents/modes.mjs';
import { dispatchableRoles, rosterNames, rosterSection, withRoster } from '../../core/agents/roster.mjs';
import { agentModel, effectiveTier, readModelsConfig } from '../../core/config/models.mjs';
import { withPackModels } from '../../core/config/pack-models.mjs';
import { agentPassthrough, FILE_TOOLS, frontmatterLines, readPassthrough } from '../../core/config/passthrough.mjs';
import { sha256 } from '../../core/install/state.mjs';
import { requestedServers, serverEntry } from '../../core/mcp/declarations.mjs';
import { selectedMcpServers, selectedModes, selectedPackAgents, selectedPackModels, withDefaultPacksHome } from '../../core/packs.mjs';
import { currentVersion } from '../../core/version.mjs';
import { PERSONAL_HEADING } from '../../core/personal/pack.mjs';
import { availableServers, renderAndInstallEntries } from '../pack-data.mjs';
import { renderedInstructions, renderedSkills, skillFile } from '../skills.mjs';
import {
  CLAUDE_CODE, COORDINATOR, PLUGIN_NAME, claudeCodeModel, claudeCodeTools, scopedAgent,
} from './tools.mjs';

// Cairn generates one thin Claude Code plugin from the enabled packs and regenerates it whenever
// they change. The plugin is a skills-directory plugin (~/.claude/skills/cairn): Claude Code loads
// it in place at session start, so there is no marketplace, no install step and no cached copy to
// refresh. It holds no logic of its own: agents and skills are pack data, hooks call the cairn CLI.

export const HARNESS = 'claude-code';
const MARKER = '<!-- cairn:managed-file -->';

const packRoot = fileURLToPath(new URL('../../packs/core/', import.meta.url));
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

// The operating rules start with the core heading, or the personal heading when the core pack is off.
export const RULES_HEADINGS = Object.freeze([instructions.split(/\r?\n/)[0], PERSONAL_HEADING]);

/**
 * Reads back an agent file this adapter wrote, for the context budget: `{ name, description, prompt,
 * rules }`. `prompt` is the agent's own part of the body (marker, title, contract, Claude Code note);
 * `rules` is the operating rules appended to every agent (null when none were rendered). Only the
 * first frontmatter block is read; values are the JSON strings agentFile() writes.
 */
export function agentFileParts(content) {
  const text = String(content);
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const field = (key) => {
    const line = header ? new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(header[1]) : null;
    if (!line) return null;
    try { return JSON.parse(line[1]); } catch { return line[1].trim(); }
  };
  const body = header ? text.slice(header[0].length) : text;
  let start = -1;
  for (const heading of RULES_HEADINGS) {
    // Line endings follow the pack files, which may be CRLF in a Windows checkout.
    const at = Math.max(body.lastIndexOf(`\n${heading}\n`), body.lastIndexOf(`\n${heading}\r\n`));
    if (at >= 0) {
      start = at + 1;
      break;
    }
  }
  return {
    name: field('name'),
    description: field('description'),
    frontmatter: header ? header[0] : '',
    prompt: start >= 0 ? body.slice(0, start) : body,
    rules: start >= 0 ? body.slice(start).trimEnd() : null,
  };
}

function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

/** Where the generated plugin is installed. */
export function pluginDirectory(home) {
  return join(userHome(resolve(home)), '.claude', 'skills', PLUGIN_NAME);
}

const coordinatorNote = `## Claude Code note

Dispatch a role with the Agent tool, using its scoped name \`${PLUGIN_NAME}:<role>\` (for example \`${scopedAgent('researcher')}\`). Roles cannot start agents themselves.`;

// A plugin cannot ship a CLAUDE.md, so the operating rules travel inside every agent prompt. A
// role then has them even when it starts without the user's CLAUDE.md files.
// `extra` are the user's passthrough options (core/config/passthrough.mjs), after Cairn's own keys.
function agentFile(agent, { tools, disallowedTools, model: cairnModel, rules, extra: { model: userModel, ...extra } = {} }) {
  // A passthrough `model` exists only when the user allowed it; it then replaces Cairn's (one key, not two).
  const model = userModel !== undefined ? userModel : cairnModel;
  const frontmatter = [
    `name: ${agent.name}`,
    `description: ${JSON.stringify(agent.description)}`,
    tools ? `tools: ${JSON.stringify(tools.join(', '))}` : null,
    disallowedTools ? `disallowedTools: ${JSON.stringify(disallowedTools.join(', '))}` : null,
    model ? `model: ${JSON.stringify(model)}` : null,
    ...frontmatterLines(extra),
  ].filter(Boolean).join('\n');
  const body = [
    MARKER,
    `# ${agent.name}`,
    agent.contract,
    agent.name === COORDINATOR ? coordinatorNote : null,
    rules,
  ].filter(Boolean).join('\n\n');
  return `---\n${frontmatter}\n---\n\n${body}\n`;
}

// Managed stdio servers a pack declares for this harness, written inline in plugin.json. Same rule
// as the other adapters: a server is shipped when an enabled agent requests it or its pack is enabled.
function bundledServers(packs, agents) {
  const requested = new Set(agents.flatMap(({ tools }) => requestedServers(tools)));
  return selectedMcpServers(packs)
    .filter((server) => server.managed && server.transport === 'stdio' && server.harnesses.includes(HARNESS)
      && (requested.has(server.name) || packs.has(server.pack)));
}

// How the plugin starts the Cairn CLI. Claude Code starts MCP servers without a shell and runs hooks
// in Git Bash on Windows: neither can start the `cairn.cmd` shim by its bare name. So the plugin
// names the Node that runs this install and the CLI file next to this adapter, both absolute (the
// plugin is regenerated by every install, so the paths follow a moved or updated Cairn). Forward
// slashes work for both Windows and Git Bash. A path a shell could expand falls back to `cairn`.
const CLI_FILE = fileURLToPath(new URL('../../cli/bin/cairn.mjs', import.meta.url));
const slashes = (path) => path.replaceAll('\\', '/');
export function cairnLauncher({ node = process.execPath, cli = CLI_FILE } = {}) {
  const paths = [slashes(node), slashes(cli)];
  if (paths.some((path) => /["$`\\\n]/.test(path))) return { command: 'cairn', args: [], shell: 'cairn' };
  return { command: paths[0], args: [paths[1]], shell: paths.map((path) => `"${path}"`).join(' ') };
}

function hooksConfig(launcher) {
  const { events, timeoutSeconds } = CLAUDE_CODE.hooks;
  return Object.fromEntries(Object.entries(events).map(([event, spec]) => {
    const { command, matcher } = typeof spec === 'string' ? { command: spec } : spec;
    return [event, [{
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: 'command', command: command.replace(/^cairn /, `${launcher.shell} `), timeout: timeoutSeconds }],
    }]];
  }));
}

function mcpEntry(server, launcher) {
  const entry = serverEntry(server, HARNESS);
  if (entry.command !== 'cairn') return entry;
  return { ...entry, command: launcher.command, args: [...launcher.args, ...entry.args] };
}

function pluginManifest({ packs, servers, launcher }) {
  const manifest = {
    name: PLUGIN_NAME,
    displayName: 'Cairn',
    version: currentVersion(),
    description: 'Agents, skills and session hooks generated by Cairn from the enabled packs. Do not edit: run `cairn install --apply` to regenerate.',
    author: { name: 'Cairn' },
    license: 'Apache-2.0',
    keywords: ['cairn', 'agents', 'brain'],
    metadata: {
      generator: 'cairn:managed-file',
      packs: [...packs].sort((left, right) => left.localeCompare(right)),
      capabilitiesVerified: CLAUDE_CODE.verified,
    },
    hooks: hooksConfig(launcher),
  };
  if (servers.length > 0) {
    manifest.mcpServers = Object.fromEntries(servers.map((server) => [
      server.name,
      mcpEntry(server, launcher),
    ]));
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function readme({ packs, agents, skills }) {
  return `# Cairn

${MARKER}

This Claude Code plugin is generated by Cairn from the enabled packs (${[...packs].sort((left, right) => left.localeCompare(right)).join(', ')}). It provides ${agents} agents and ${skills} skills, and two session hooks that call the \`cairn\` command. Do not edit these files: change the packs or the Cairn configuration, then run \`cairn install --apply\` to regenerate the plugin.

Start a session led by the coordinator with \`claude --agent ${scopedAgent(COORDINATOR)}\`. The coordinator dispatches the other roles; the roles cannot start agents themselves. To turn the plugin off, run \`claude plugin disable ${PLUGIN_NAME}@skills-dir\`.
`;
}

export const claudeCodeAdapter = Object.freeze({
  id: HARNESS,
  // External packs are read from this home unless the caller already chose one (see the Kiro adapter).
  render(options) {
    return withDefaultPacksHome(resolve(options.home), () => this.renderIn(options));
  },
  // `launcher` ({ node, cli }) is a test seam; the default is the Node and CLI running this install.
  async renderIn({ home, packs = new Set(['core', 'dev', 'brain-skill']), models, launcher, passthrough }) {
    const root = resolve(home);
    const plugin = pluginDirectory(root);
    const rendered = join(root, 'rendered', HARNESS);
    // The user's tiers layered on the tier set and catalogues the enabled packs contribute.
    const modelConfig = withPackModels(models ?? readModelsConfig({ home: root }), selectedPackModels(packs));
    const agents = selectedPackAgents(packs);
    const declared = availableServers(packs);
    const shipped = bundledServers(packs, agents);
    const bundled = new Set(shipped.map(({ name }) => name));
    const managed = new Set(selectedMcpServers(packs).filter((server) => server.managed).map(({ name }) => name));
    const rules = renderedInstructions(root, packs, instructions);
    const native = passthrough ?? readPassthrough({ home: root });
    // Harness built-in agents (Explore, Plan...) join the roster only when an enabled pack allows them here.
    const roster = { packs, harness: HARNESS, agents };
    // Cairn roles by their plugin-scoped name; allowed harness agents by their own name.
    const dispatchable = [...dispatchableRoles(roster).map(scopedAgent), ...rosterNames(roster).builtins];

    const generated = [{
      relative: join('.claude-plugin', 'plugin.json'),
      content: pluginManifest({ packs, servers: shipped, launcher: cairnLauncher(launcher) }),
    }];
    for (const agent of agents) {
      const tier = effectiveTier(agent.name, agent.tier, modelConfig);
      const renderable = agent.name === COORDINATOR
        // The coordinator's mode list and routing come from the enabled packs, as on every harness.
        ? { ...agent, contract: withRoster(withModes(agent.contract, selectedModes(packs)), rosterSection(roster)) }
        : agent;
      generated.push({
        relative: join('agents', `${agent.name}.md`),
        content: agentFile(renderable, {
          ...claudeCodeTools(agent, { servers: declared, managed, bundled, dispatchable }),
          model: claudeCodeModel(tier, agentModel(HARNESS, agent.name, tier, modelConfig)),
          rules,
          extra: agentPassthrough(native, FILE_TOOLS[HARNESS], agent.name).set,
        }),
      });
    }
    const skills = renderedSkills(root, packs).skills;
    for (const entry of skills) generated.push({
      relative: join('skills', entry.name, 'SKILL.md'),
      content: skillFile(entry.content),
    });
    generated.push({ relative: 'README.md', content: readme({ packs, agents: agents.length, skills: skills.length }) });
    for (const entry of generated) {
      entry.target = join(plugin, entry.relative);
      entry.operation = 'file';
    }

    const manifest = {
      schemaVersion: 1,
      adapter: HARNESS,
      plugin: { name: PLUGIN_NAME, directory: plugin, id: `${PLUGIN_NAME}@skills-dir` },
      files: generated.map(({ relative: path, target, content, operation }) => ({
        rendered: path.replaceAll('\\', '/'),
        target,
        hash: sha256(Buffer.from(content)),
        operation,
      })),
    };
    const entries = renderAndInstallEntries(generated, rendered);
    entries.push({
      path: join(rendered, 'manifest.json'),
      name: 'manifest',
      content: `${JSON.stringify(manifest, null, 2)}\n`,
      operation: 'file',
    });
    return entries;
  },
});

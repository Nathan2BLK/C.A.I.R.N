import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { pluginDirectory } from '../../adapters/claude-code/index.mjs';
import { CLAUDE_CODE, claudeCodeModel, scopedAgent } from '../../adapters/claude-code/tools.mjs';
import { COPILOT_HOOKS } from '../../adapters/copilot/index.mjs';
import { CODEX_HOOKS, CODEX_PROFILE, codexAgentName, codexHome } from '../../adapters/codex/index.mjs';
import { readOwnToml } from '../../adapters/codex/toml.mjs';
import { KIRO_HOOK_LINES, kiroAgentName } from '../../adapters/kiro/index.mjs';
import { isBareCairn } from '../../adapters/cairn-launcher.mjs';
import { managedMcpEntries } from '../../adapters/pack-data.mjs';
import { COORDINATOR, dispatchableRoles, rosterNames } from '../agents/roster.mjs';
import { requestedServers } from '../mcp/declarations.mjs';
import { MODEL_TOOLS, effectiveTier, readModelsConfig, resolveModel } from '../config/models.mjs';
import { withPackModels } from '../config/pack-models.mjs';
import { checkDrift } from '../install/drift.mjs';
import { userHome } from '../install/paths.mjs';
import { cairnHome, readJson } from '../install/state.mjs';
import { parseJson, readJsonFile } from '../fs/json.mjs';
import { installPackNames, selectedMcpServers, selectedPackAgents, selectedPackModels, withPackReads, withPacksHome } from '../packs.mjs';

// `cairn verify`: a static, free proof that each tool really sees what Cairn installed. Nothing is
// started and no model is called: the files each tool reads are parsed and compared with what the
// enabled packs, the coordinator roster, the model tiers and the install manifest say they must be.
// Every check is a row (ok, warn or fail) with a fix; a check that cannot run says so (no silent skip).

export const VERIFY_TOOLS = Object.freeze(['copilot', 'vscode', 'kiro', 'claude-code', 'codex']);
const NAMES = { copilot: 'Copilot CLI', vscode: 'VS Code', kiro: 'Kiro', 'claude-code': 'Claude Code', codex: 'Codex' };
const REINSTALL = 'cairn install --apply';
const RANK = { ok: 0, warn: 1, fail: 2 };

const worst = (rows) => rows.reduce((status, row) => (RANK[row.status] > RANK[status] ? row.status : status), 'ok');

/** Front matter of a Markdown agent file as { key: value }; values in JSON form are parsed. Null when there is none. */
export function frontmatter(text) {
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!pair) continue;
    let value = pair[2].trim();
    if (/^"/.test(value)) {
      try { value = parseJson(value); } catch { return null; }
    }
    fields[pair[1]] = value;
  }
  return fields;
}

const codexProfile = (user) => join(codexHome(user), `${CODEX_PROFILE}.config.toml`);

// Where each tool reads one Cairn agent, and how to read its name and model there.
function agentLayout(tool, user, plugin) {
  if (tool === 'kiro') {
    return {
      path: (name) => join(user, '.kiro', 'agents', `${kiroAgentName(name)}.json`),
      folder: join(user, '.kiro', 'agents'),
      owned: (file, text) => file.startsWith('cairn-') && file.endsWith('.json') && /cairn:managed-file/.test(text),
      parse: (text) => {
        const value = parseJson(text.replace(/^﻿/, ''));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not a JSON object');
        return { name: value.name, model: value.model ?? null, tools: Array.isArray(value.tools) ? value.tools : [] };
      },
      expectedName: kiroAgentName,
    };
  }
  if (tool === 'codex') {
    // The coordinator is the profile file, not an agent file: Codex cannot start it as a sub-agent.
    const lead = codexProfile(user);
    return {
      path: (name) => (name === COORDINATOR ? lead : join(codexHome(user), 'agents', `${codexAgentName(name)}.toml`)),
      folder: join(codexHome(user), 'agents'),
      owned: (file, text) => file.endsWith('.toml') && /cairn:managed-file/.test(text),
      parse: (text, path) => {
        const { name, model } = readOwnToml(text)[''];
        return { name: path === lead ? codexAgentName(COORDINATOR) : name, model: model ?? null, tools: null, body: text };
      },
      expectedName: codexAgentName,
    };
  }
  const claude = tool === 'claude-code';
  const folder = claude ? join(plugin, 'agents') : join(user, '.copilot', 'agents');
  return {
    path: (name) => join(folder, claude ? `${name}.md` : `${name}.agent.md`),
    folder,
    owned: (file, text) => file.endsWith(claude ? '.md' : '.agent.md') && /cairn:managed-file/.test(text),
    parse: (text) => {
      const fields = frontmatter(text);
      if (!fields) throw new Error('no front matter');
      return { name: fields.name, model: fields.model || null, tools: fields.tools ?? null, body: text };
    },
    expectedName: (name) => name,
  };
}

function readAgents(tool, layout, agents) {
  const found = new Map();
  const missing = [];
  const broken = [];
  for (const agent of agents) {
    const path = layout.path(agent.name);
    if (!existsSync(path)) { missing.push({ agent: agent.name, path }); continue; }
    try {
      const parsed = layout.parse(readFileSync(path, 'utf8'), path);
      if (parsed.name !== layout.expectedName(agent.name)) throw new Error(`name is "${parsed.name}", expected "${layout.expectedName(agent.name)}"`);
      found.set(agent.name, { ...parsed, path });
    } catch (error) {
      broken.push({ agent: agent.name, path, problem: error.message });
    }
  }
  return { found, missing, broken };
}

function agentsRow(tool, agents, read) {
  const problems = [...read.missing.map(({ agent, path }) => `${agent}: missing (${path})`), ...read.broken.map(({ agent, path, problem }) => `${agent}: cannot be read (${problem}) in ${path}`)];
  if (problems.length > 0) {
    return { check: 'agents', status: 'fail', message: `${problems.length} of ${agents.length} enabled agent(s) are not where ${NAMES[tool]} reads them, or do not parse.`, items: problems, fix: REINSTALL };
  }
  return { check: 'agents', status: 'ok', message: `${agents.length} enabled agent(s) rendered where ${NAMES[tool]} reads them, all parse.` };
}

function staleRow(tool, layout, agents) {
  const expected = new Set(agents.map(({ name }) => layout.path(name)));
  const stale = [];
  if (existsSync(layout.folder)) {
    for (const file of readdirSync(layout.folder)) {
      const path = join(layout.folder, file);
      if (expected.has(path) || !statSync(path).isFile()) continue;
      let text = '';
      try { text = readFileSync(path, 'utf8'); } catch { continue; }
      if (layout.owned(file, text)) stale.push(path);
      // A backup copy left next to the agents (`coordinator.json.bak.<time>`, `cairn-x.md.bak`): not read by
      // the tool, but it holds an old roster and looks like a second coordinator to a person.
      else if (/\.bak(?:[.-]|$)/i.test(file) && (/^(?:cairn-|coordinator)/i.test(file) || /cairn:managed-file/.test(text))) stale.push(path);
    }
  }
  if (stale.length === 0) return { check: 'stale-agents', status: 'ok', message: 'No Cairn agent file left over from a pack that is no longer enabled.' };
  return { check: 'stale-agents', status: 'warn', message: `${stale.length} Cairn agent file(s) belong to no enabled agent; ${NAMES[tool]} still offers them.`, items: stale, fix: `${REINSTALL} (removes files Cairn wrote that no pack renders now)` };
}

function compareLists(expected, actual) {
  const want = new Set(expected);
  const have = new Set(actual);
  return { absent: expected.filter((name) => !have.has(name)), extra: actual.filter((name) => !want.has(name)) };
}

// The coordinator's dispatch list must match the rendered roster: every role it may start exists, and nothing else.
function dispatchRow(tool, packs, agents, read) {
  const coordinator = read.found.get(COORDINATOR);
  if (!agents.some(({ name }) => name === COORDINATOR)) return { check: 'dispatch', status: 'ok', message: 'No coordinator is enabled: nothing dispatches.' };
  if (!coordinator) return { check: 'dispatch', status: 'fail', message: 'The coordinator file is missing or unreadable, so its dispatch list cannot be checked.', fix: REINSTALL };
  const harness = tool === 'vscode' ? 'copilot' : tool;
  const roster = { packs, harness, agents };
  const names = rosterNames(roster);
  let expected;
  let actual;
  let where;
  if (tool === 'kiro') {
    expected = dispatchableRoles(roster).map(kiroAgentName);
    actual = coordinator.tools.filter((entry) => typeof entry === 'string' && entry.startsWith('subagent/')).map((entry) => entry.slice('subagent/'.length));
    where = 'its subagent/<name> tools';
  } else if (tool === 'claude-code') {
    expected = [...dispatchableRoles(roster).map(scopedAgent), ...names.builtins];
    const tools = typeof coordinator.tools === 'string' ? coordinator.tools : '';
    const match = new RegExp(`(?:^|,\\s*)${CLAUDE_CODE.agents.dispatch.tool}\\(([^)]*)\\)`).exec(tools);
    actual = match ? match[1].split(',').map((name) => name.trim()).filter(Boolean) : [];
    where = `its ${CLAUDE_CODE.agents.dispatch.tool}(...) tool`;
  } else {
    expected = [...names.roles, ...names.builtins];
    const team = /^## Team[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(coordinator.body ?? '');
    actual = team ? [...team[1].matchAll(/^- ([a-z][a-z0-9-]*)(?::|\s*$)/gm)].map((line) => line[1]) : [];
    where = 'its ## Team list';
  }
  const { absent, extra } = compareLists(expected, actual);
  // Every Cairn role the coordinator names must have its own rendered file.
  const roleNames = new Set(agents.map(({ name }) => name));
  const unrendered = actual
    .map((name) => (tool === 'kiro' ? name.replace(/^cairn-/, '') : tool === 'claude-code' ? name.replace(/^[^:]+:/, '') : name))
    .filter((name) => roleNames.has(name) && !read.found.has(name));
  const items = [
    ...absent.map((name) => `${name}: in the roster, not in ${where}`),
    ...extra.map((name) => `${name}: in ${where}, not in the roster`),
    ...unrendered.map((name) => `${name}: dispatchable, but its agent file is missing`),
  ];
  if (items.length > 0) return { check: 'dispatch', status: 'fail', message: `The coordinator's dispatch list does not match the rendered roster (${expected.length} expected).`, items, fix: REINSTALL };
  return { check: 'dispatch', status: 'ok', message: `The coordinator may dispatch exactly the ${expected.length} roster agent(s), each rendered.` };
}

// `cairn` (a bare name) is looked up on PATH like a shell would; an absolute path must exist.
function onPath(command, env, platform) {
  const extensions = platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const path = env.PATH ?? env.Path ?? '';
  for (const directory of path.split(platform === 'win32' ? ';' : delimiter).filter(Boolean)) {
    for (const extension of platform === 'win32' ? ['', ...extensions] : extensions) {
      const candidate = join(directory, `${command}${extension}`);
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

const looksAbsolute = (value) => isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value);

function commandProblems(name, entry, env, platform, tool) {
  const problems = [];
  const warnings = [];
  if (!entry || typeof entry !== 'object') return { problems: [`${name}: entry is not an object`], warnings };
  if (entry.type && entry.type !== 'stdio') return { problems, warnings };
  if (typeof entry.command !== 'string' || !entry.command) return { problems: [`${name}: no command`], warnings };
  if (looksAbsolute(entry.command)) {
    if (!existsSync(entry.command)) problems.push(`${name}: command ${entry.command} does not exist`);
  } else {
    const found = onPath(entry.command, env, platform);
    if (!found) warnings.push(`${name}: command "${entry.command}" is not on this PATH (the tool cannot start the server unless its own PATH has it)`);
    // Kiro starts MCP servers without a shell: a Windows .cmd/.bat shim found by its bare name does not start.
    else if (tool === 'kiro' && platform === 'win32' && /\.(?:cmd|bat)$/i.test(found)) warnings.push(`${name}: "${entry.command}" is only a ${found.slice(-4)} shim here, which Kiro cannot start without a shell (run cairn install --apply again: Cairn now names Node and its CLI file)`);
  }
  for (const argument of Array.isArray(entry.args) ? entry.args : []) {
    if (typeof argument === 'string' && /\.(?:m?js|cjs)$/i.test(argument) && looksAbsolute(argument) && !existsSync(argument)) problems.push(`${name}: script ${argument} does not exist`);
  }
  return { problems, warnings };
}

function mcpRow(tool, packs, user, plugin, env, platform) {
  let expected;
  let file;
  let servers;
  if (tool === 'claude-code') {
    // The same rule as the adapter's bundled servers (adapters/claude-code/index.mjs).
    const requested = new Set(selectedPackAgents(packs).flatMap(({ tools }) => requestedServers(tools)));
    expected = selectedMcpServers(packs).filter((server) => server.managed && server.transport === 'stdio' && server.harnesses.includes('claude-code')
      && (requested.has(server.name) || packs.has(server.pack))).map(({ name }) => name);
    file = join(plugin, '.claude-plugin', 'plugin.json');
  } else {
    // VS Code reads the MCP servers the Copilot adapter writes in ~/.copilot.
    const harness = tool === 'vscode' ? 'copilot' : tool;
    file = tool === 'kiro' ? join(user, '.kiro', 'settings', 'mcp.json') : tool === 'codex' ? codexProfile(user) : join(user, '.copilot', 'mcp-config.json');
    expected = managedMcpEntries({ packs, harness, relative: 'mcp.json', target: file }).map(({ name }) => name);
  }
  if (expected.length === 0) return { check: 'mcp', status: 'ok', message: 'No enabled pack asks for a Cairn MCP server here.' };
  if (!existsSync(file)) return { check: 'mcp', status: 'fail', message: `${file} is missing: the ${expected.join(', ')} server(s) are not configured.`, fix: REINSTALL };
  try {
    const text = readFileSync(file, 'utf8').replace(/^﻿/, '');
    if (tool === 'codex') {
      servers = Object.fromEntries(Object.entries(readOwnToml(text)).flatMap(([table, entry]) => (/^mcp_servers\.[^.]+$/.test(table) ? [[table.slice('mcp_servers.'.length), entry]] : [])));
    } else {
      const config = parseJson(text);
      servers = config?.mcpServers ?? config?.servers ?? {};
    }
  } catch (error) {
    return { check: 'mcp', status: 'fail', message: `${file} is not valid JSON (${error.message}): ${NAMES[tool]} reads no server from it.`, fix: `fix the JSON by hand, then ${REINSTALL}` };
  }
  const problems = [];
  const warnings = [];
  for (const name of expected) {
    if (!servers || typeof servers !== 'object' || !Object.hasOwn(servers, name)) { problems.push(`${name}: no entry in ${file}`); continue; }
    const result = commandProblems(name, servers[name], env, platform, tool);
    problems.push(...result.problems);
    warnings.push(...result.warnings);
  }
  if (problems.length > 0) return { check: 'mcp', status: 'fail', message: `MCP server entries are missing or point at nothing (${file}).`, items: [...problems, ...warnings], fix: REINSTALL };
  if (warnings.length > 0 && warnings.every((warning) => warning.includes(' shim here'))) return { check: 'mcp', status: 'warn', message: `MCP server entries present in ${file}; ${NAMES[tool]} cannot start their command without a shell.`, items: warnings, fix: `${REINSTALL}, then restart the tool` };
  if (warnings.length > 0) return { check: 'mcp', status: 'warn', message: `MCP server entries present in ${file}; a command was not found on PATH.`, items: warnings, fix: 'put the cairn command on PATH (the desktop app does it; from a clone: npm link), then restart the tool' };
  return { check: 'mcp', status: 'ok', message: `${expected.join(', ')} configured in ${file}, command found.` };
}

// The words of a hook command line: "quoted" parts or plain runs.
const commandWords = (line) => [...String(line).matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2]);

// Hooks Cairn wrote must start Node and the Cairn CLI by absolute path, and both must exist. A bare `cairn`
// depends on the PATH of the process that starts the tool (and on Windows runs a cairn.cmd of the open
// folder first); a missing file means every session runs a hook that fails, and the tool shows nothing.
function hookCommandProblems(label, command) {
  if (typeof command !== 'string' || !command.trim()) return [`${label}: no command`];
  if (isBareCairn(command)) return [`${label}: runs a bare "${commandWords(command)[0]}" that is looked up on PATH (${command})`];
  const [program, script] = commandWords(command);
  const problems = [];
  if (!looksAbsolute(program ?? '')) problems.push(`${label}: program "${program}" is not an absolute path`);
  else if (!existsSync(program)) problems.push(`${label}: program ${program} does not exist`);
  if (script && /\.(?:m?js|cjs)$/i.test(script) && looksAbsolute(script) && !existsSync(script)) problems.push(`${label}: script ${script} does not exist`);
  return problems;
}

function hooksRow(tool, user, plugin) {
  let file;
  let hooks;
  let expected;
  try {
    if (tool === 'kiro') {
      file = join(user, '.kiro', 'hooks', 'cairn.json');
      if (!existsSync(file)) return { check: 'hooks', status: 'fail', message: `${file} is missing: the brain digest and the note lint never run in Kiro.`, fix: REINSTALL };
      const value = readJsonFile(file);
      hooks = (Array.isArray(value?.hooks) ? value.hooks : [])
        .filter((hook) => /cairn:managed-file/.test(hook?.description ?? ''))
        .map((hook) => ({ label: hook.name ?? hook.trigger ?? '?', command: hook?.action?.command }));
      expected = KIRO_HOOK_LINES.length;
    } else if (tool === 'claude-code') {
      file = join(plugin, '.claude-plugin', 'plugin.json');
      if (!existsSync(file)) return { check: 'hooks', status: 'fail', message: `${file} is missing: no Cairn hook runs in Claude Code.`, fix: REINSTALL };
      const value = readJsonFile(file);
      hooks = Object.entries(value?.hooks ?? {}).flatMap(([event, groups]) => (Array.isArray(groups) ? groups : [])
        .flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []).map((hook) => ({ label: event, command: hook?.command }))));
      expected = Object.keys(CLAUDE_CODE.hooks.events).length;
    } else if (tool === 'codex') {
      file = codexProfile(user);
      if (!existsSync(file)) return { check: 'hooks', status: 'fail', message: `${file} is missing: no Cairn hook runs in Codex.`, fix: REINSTALL };
      hooks = Object.entries(readOwnToml(readFileSync(file, 'utf8'))).flatMap(([table, { command }]) => (/^hooks\.[A-Za-z]+\.hooks$/.test(table) ? [{ label: table.split('.')[1], command }] : []));
      expected = CODEX_HOOKS.length;
    } else if (tool === 'copilot') {
      file = join(user, '.copilot', 'hooks', 'cairn.json');
      if (!existsSync(file)) return { check: 'hooks', status: 'warn', message: `${file} is missing: a Copilot session starts without the summary of the brain, and an edited note is not checked.`, fix: REINSTALL };
      hooks = Object.entries(readJsonFile(file)?.hooks ?? {}).flatMap(([event, list]) => (Array.isArray(list) ? list : []).map((hook) => ({ label: event, command: hook?.bash ?? String(hook?.powershell ?? '').replace(/^& /, '').replaceAll("'", '"') })));
      expected = COPILOT_HOOKS.length;
    } else {
      return null;
    }
  } catch (error) {
    return { check: 'hooks', status: 'fail', message: `${file} cannot be read (${error.message}): ${NAMES[tool]} runs no Cairn hook.`, fix: `fix or delete the file, then ${REINSTALL}` };
  }
  const problems = hooks.flatMap(({ label, command }) => hookCommandProblems(label, command));
  if (problems.length > 0) return { check: 'hooks', status: 'fail', message: `${problems.length} Cairn hook command(s) in ${file} cannot start Cairn: the hooks fail at every session, silently.`, items: problems, fix: `${REINSTALL}, then restart ${NAMES[tool]}` };
  if (hooks.length < expected) return { check: 'hooks', status: 'warn', message: `${hooks.length} of ${expected} Cairn hook(s) in ${file}; the others were left out (a path the shell cannot take safely) or removed.`, fix: REINSTALL };
  return { check: 'hooks', status: 'ok', message: `${hooks.length} hook(s) start Node and the Cairn CLI by absolute path; both exist.` };
}

function modelsRow(tool, agents, read, modelConfig) {
  const items = [];
  const notes = [];
  for (const agent of agents) {
    const rendered = read.found.get(agent.name);
    if (!rendered) continue; // reported by the agents check
    const tier = effectiveTier(agent.name, agent.tier, modelConfig);
    const resolved = resolveModel(tool, agent.name, tier, modelConfig);
    const expected = tool === 'claude-code' ? claudeCodeModel(tier, resolved.model) : resolved.model;
    if ((rendered.model ?? null) !== (expected ?? null)) {
      items.push(`${agent.name}: renders ${rendered.model ? `"${rendered.model}"` : 'no model (tool default)'}, its tier ${tier ?? '(none)'} resolves to ${expected ? `"${expected}"` : 'no model (tool default)'}`);
    } else if (resolved.candidates.length > 0 && resolved.model === null) {
      notes.push(`${agent.name}: no model of tier ${tier} is in the models you declared available for ${tool}; the tool default applies`);
    }
  }
  if (items.length > 0) return { check: 'models', status: 'warn', message: `${items.length} agent(s) run on another model than the model tiers say (the tiers changed since install).`, items: [...items, ...notes], fix: `${REINSTALL} (or cairn team model apply)` };
  if (notes.length > 0) return { check: 'models', status: 'warn', message: 'Some tiers have no available model for this tool.', items: notes, fix: 'cairn team model set-model, or declare the models the tool offers' };
  return { check: 'models', status: 'ok', message: `Every rendered agent's model matches its tier for ${tool}.` };
}

function driftRow(tool, drift) {
  const own = drift.files.filter((entry) => entry.adapter === tool);
  const bad = own.filter(({ status }) => status !== 'ok');
  if (own.length === 0) return { check: 'drift', status: 'warn', message: 'The install manifest lists nothing for this tool.', fix: REINSTALL };
  if (bad.length === 0) return { check: 'drift', status: 'ok', message: `${own.length} installed file(s) and entries unchanged since install.` };
  const missing = bad.filter(({ status }) => status === 'missing');
  return {
    check: 'drift',
    status: missing.length > 0 ? 'fail' : 'warn',
    message: `${bad.length} of ${own.length} installed item(s) changed since install (${missing.length} missing).`,
    items: bad.map(({ path, status }) => `${path} [${status}]`),
    fix: `${REINSTALL} (rewrites them; the backup keeps your version)`,
  };
}

/**
 * Verifies each installed tool (or only `tool`). Returns { home, ok, status, tools: [{ id, name, installed,
 * status, checks: [{ check, status, message, items?, fix? }] }], summary: { ok, warn, fail } }.
 * `env` and `platform` are test seams (PATH lookup).
 */
export function verifyInstall(options = {}) {
  return withPacksHome(cairnHome(options.home), () => withPackReads(() => verifyIn(options)));
}

function verifyIn({ home, tool, env = process.env, platform = process.platform } = {}) {
  if (tool !== undefined && !VERIFY_TOOLS.includes(tool)) throw new Error(`Unknown tool: ${tool} (one of ${VERIFY_TOOLS.join(', ')})`);
  const root = cairnHome(home);
  const user = userHome(root);
  const plugin = pluginDirectory(root);
  let manifest = null;
  let manifestError = null;
  try { manifest = readJson(join(root, 'rendered', 'install', 'manifest.json')); } catch (error) { manifestError = error.message; }
  const entries = Array.isArray(manifest?.files) ? manifest.files : [];
  const installedTools = new Set(entries.map(({ adapter }) => adapter));
  const drift = checkDrift({ home: root });
  const byPath = new Map(entries.map((entry) => [`${entry.path}\0${entry.name}`, entry.adapter]));
  drift.files = drift.files.map((file) => ({ ...file, adapter: byPath.get(`${file.path}\0${file.name}`) }));
  const packs = new Set(installPackNames({ home: root }));
  const agents = selectedPackAgents(packs);
  const modelConfig = withPackModels(readModelsConfig({ home: root }), selectedPackModels(packs));

  const tools = [];
  for (const id of tool ? [tool] : VERIFY_TOOLS) {
    const name = NAMES[id];
    if (!installedTools.has(id)) {
      // Only a tool asked for by name fails when it is not installed; the others are listed as not installed.
      tools.push({
        id, name, installed: false, status: tool ? 'fail' : 'ok',
        checks: [{ check: 'installed', status: tool ? 'fail' : 'ok', message: manifestError ? `The install manifest cannot be read (${manifestError}).` : `Cairn is not installed for ${name}: nothing to verify.`, fix: REINSTALL }],
      });
      continue;
    }
    const checks = [];
    if (id === 'vscode') checks.push({ check: 'shared', status: 'ok', message: 'VS Code reads the agents, skills and MCP servers Cairn writes in ~/.copilot: those are checked here.' });
    const layout = agentLayout(id, user, plugin);
    const read = readAgents(id, layout, agents);
    checks.push(agentsRow(id, agents, read));
    checks.push(staleRow(id, layout, agents));
    checks.push(dispatchRow(id, packs, agents, read));
    checks.push(mcpRow(id, packs, user, plugin, env, platform));
    const hooks = hooksRow(id, user, plugin);
    if (hooks) checks.push(hooks);
    if (MODEL_TOOLS.includes(id)) checks.push(modelsRow(id, agents, read, modelConfig));
    else checks.push({ check: 'models', status: 'ok', message: 'Uses the Copilot agent files and their models (checked under copilot).' });
    checks.push(driftRow(id === 'vscode' ? 'copilot' : id, drift));
    tools.push({ id, name, installed: true, status: worst(checks), checks });
  }
  const rows = tools.flatMap(({ checks }) => checks);
  const summary = { ok: rows.filter(({ status }) => status === 'ok').length, warn: rows.filter(({ status }) => status === 'warn').length, fail: rows.filter(({ status }) => status === 'fail').length };
  const status = tools.length === 0 ? 'ok' : worst(tools);
  return {
    home: root,
    installed: installedTools.size > 0,
    status: !tool && installedTools.size === 0 ? 'warn' : status,
    ok: status !== 'fail',
    packs: [...packs].sort(),
    tools,
    summary,
  };
}

/** Plain text for `cairn verify`. */
export function formatVerify(result) {
  const lines = [];
  if (!result.installed) lines.push(`Cairn is not installed in any tool yet (${result.home}). Run: ${REINSTALL}`);
  for (const tool of result.tools) {
    lines.push(`${tool.name} (${tool.id}): ${tool.installed ? tool.status : 'not installed'}`);
    if (!tool.installed) continue;
    for (const row of tool.checks) {
      lines.push(`  ${row.status.padEnd(4)}  ${row.check.padEnd(12)} ${row.message}`);
      for (const item of row.items ?? []) lines.push(`          - ${item}`);
      if (row.fix && row.status !== 'ok') lines.push(`          fix: ${row.fix}`);
    }
  }
  lines.push(`${result.summary.ok} ok, ${result.summary.warn} warn, ${result.summary.fail} fail.`);
  return lines.join('\n');
}

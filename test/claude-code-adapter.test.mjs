// The Claude Code adapter generates one thin plugin from the enabled packs. These tests are the
// adapter's safety nets:
//   1. conformance: the generator only emits what adapters/claude-code/capabilities.json lists
//      (the dated record of what Claude Code supports), so an upstream rename is a one-file edit;
//   2. principles: only the coordinator dispatches, every agent gets its tier's model, nothing is
//      hard-coded per pack;
//   3. replay: recorded Claude Code hook payloads run through the real `cairn hook` command;
//   4. official validation: `claude plugin validate --strict` on the generated plugin, when the
//      Claude Code CLI is available (required in CI with CAIRN_REQUIRE_CLAUDE_VALIDATE=1).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HARNESS, claudeCodeAdapter, pluginDirectory } from '../adapters/claude-code/index.mjs';
import { renderPluginTo } from '../adapters/claude-code/render-plugin.mjs';
import {
  CLAUDE_CODE, capabilityAge, claudeCodeModel, claudeCodeTools, mcpToolPattern, scopedAgent,
} from '../adapters/claude-code/tools.mjs';
import { validateModelsConfig } from '../core/config/models.mjs';
import { selectedPackAgents, usePacksRoot } from '../core/packs.mjs';

const REAL_PACKS = fileURLToPath(new URL('../packs/', import.meta.url));
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const hookFixtures = fileURLToPath(new URL('./fixtures/claude-code/hooks/', import.meta.url));
const DEFAULT_PACKS = new Set(['core', 'dev', 'brain-skill']);
const NO_MODELS = validateModelsConfig({});

const temporary = (name) => mkdtempSync(join(tmpdir(), `cairn-claude-code-${name}-`));
const write = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};

async function render(t, { packs = DEFAULT_PACKS, models = NO_MODELS } = {}) {
  const root = temporary('home');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const entries = await claudeCodeAdapter.render({ home, packs, models });
  const plugin = pluginDirectory(home);
  const files = Object.fromEntries(entries
    .filter(({ path }) => !relative(plugin, path).startsWith('..'))
    .map(({ path, content }) => [relative(plugin, path).replaceAll('\\', '/'), content]));
  return { root, home, plugin, entries, files };
}

// Frontmatter as the generator writes it: one `key: <JSON string or bare word>` per line.
function frontmatter(content) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(match, 'file starts with frontmatter');
  return Object.fromEntries(match[1].split('\n').map((line) => {
    const index = line.indexOf(': ');
    assert.notEqual(index, -1, `frontmatter line "${line}" is key: value`);
    const raw = line.slice(index + 2);
    return [line.slice(0, index), raw.startsWith('"') ? JSON.parse(raw) : raw];
  }));
}

// Splits a tools value on top-level commas, so `Agent(a, b)` stays one entry.
function toolEntries(value) {
  return value ? value.split(/,\s*(?![^()]*\))/).map((entry) => entry.trim()) : [];
}

const agentFiles = (files) => Object.entries(files).filter(([path]) => path.startsWith('agents/'));

function fixturePacks(t) {
  const root = temporary('packs');
  for (const id of DEFAULT_PACKS) cpSync(join(REAL_PACKS, id), join(root, id), { recursive: true });
  const restore = usePacksRoot(root);
  t.after(() => { restore(); rmSync(root, { recursive: true, force: true }); });
  return root;
}

function addPack(root, id, { agents, skills = [], mcp = {} }) {
  const dir = join(root, id);
  const contributes = {};
  if (agents) { contributes.agents = 'agents.json'; write(join(dir, 'agents.json'), { agents }); }
  if (skills.length > 0) {
    contributes.skills = 'skills/';
    for (const name of skills) write(join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Fixture skill ${name}.\n---\n\n# ${name}\n`);
  }
  if (Object.keys(mcp).length > 0) { contributes.mcp = 'mcp/'; for (const [file, value] of Object.entries(mcp)) write(join(dir, 'mcp', file), value); }
  write(join(dir, 'pack.json'), { schema: 'cairn.pack/2', name: id, version: '1.0.0', cairn: '>=0.1 <2', defaultEnabled: false, contributes });
}

const fixtureAgent = (name, extra = {}) => ({
  name, description: 'Use when the fixture needs it.', tier: 'light', tools: ['read'], roster: 'Does one fixture job.', contract: `You are ${name}.`, ...extra,
});

test('the plugin is one self-contained folder under the personal skills directory', async (t) => {
  const { root, plugin, files, entries } = await render(t);
  assert.equal(plugin, join(root, '.claude', 'skills', 'cairn'));
  const agents = selectedPackAgents(DEFAULT_PACKS);
  assert.ok(agents.length > 0);
  for (const { name } of agents) assert.ok(files[`agents/${name}.md`], `agent ${name} is rendered`);
  assert.ok(Object.keys(files).some((path) => /^skills\/[^/]+\/SKILL\.md$/.test(path)), 'skills are rendered');
  assert.ok(files['.claude-plugin/plugin.json']);
  assert.ok(files['README.md']);
  // Nothing is written outside the plugin folder and Cairn's own rendered copy.
  const renderedRoot = join(root, '.cairn', 'rendered', HARNESS);
  for (const { path } of entries) {
    assert.ok(!relative(plugin, path).startsWith('..') || !relative(renderedRoot, path).startsWith('..'), `${path} stays in the plugin or the rendered copy`);
  }
  // Every generated file carries the ownership marker, so install can update and remove it safely.
  for (const [path, content] of Object.entries(files)) assert.match(content, /cairn:managed-file/, `${path} carries the Cairn marker`);
});

test('rendering is deterministic and the rendered manifest matches the files', async (t) => {
  const first = await render(t);
  const second = await render(t);
  assert.deepEqual(first.files, second.files);
  const manifest = JSON.parse(first.entries.find(({ name }) => name === 'manifest').content);
  assert.equal(manifest.adapter, HARNESS);
  assert.equal(manifest.plugin.id, 'cairn@skills-dir');
  assert.deepEqual(manifest.files.map(({ rendered }) => rendered).sort(), Object.keys(first.files).sort());
  for (const file of manifest.files) assert.equal(file.operation, 'file');
});

test('conformance: the plugin manifest only uses fields the capability list records', async (t) => {
  const { files } = await render(t);
  const manifest = JSON.parse(files['.claude-plugin/plugin.json']);
  for (const key of Object.keys(manifest)) assert.ok(CLAUDE_CODE.plugin.manifestFields.includes(key), `plugin.json field "${key}" is in capabilities.json`);
  assert.equal(manifest.name, CLAUDE_CODE.plugin.name);
  for (const avoided of ['engines']) assert.equal(manifest[avoided], undefined);
  assert.deepEqual(manifest.metadata.packs, [...DEFAULT_PACKS].sort());
  assert.equal(manifest.metadata.capabilitiesVerified, CLAUDE_CODE.verified);
  for (const path of Object.keys(files)) {
    assert.ok(!['CLAUDE.md', '.mcp.json'].includes(path) && !path.startsWith('bin/') && !path.startsWith('hooks/'), `${path} is not a file the capability list says to avoid`);
  }
});

test('conformance: hooks only call the cairn CLI, on recorded events, in shell form', async (t) => {
  const { files } = await render(t);
  const { hooks } = JSON.parse(files['.claude-plugin/plugin.json']);
  assert.deepEqual(Object.keys(hooks).sort(), Object.keys(CLAUDE_CODE.hooks.events).sort());
  for (const [event, groups] of Object.entries(hooks)) {
    assert.equal(groups.length, 1);
    const spec = CLAUDE_CODE.hooks.events[event];
    assert.equal(groups[0].matcher, typeof spec === 'string' ? undefined : spec.matcher,
      `${event}: session events run for every source, tool events only for the recorded tools`);
    for (const hook of groups[0].hooks) {
      assert.equal(hook.type, 'command');
      assert.equal(hook.args, undefined, 'shell form: the npm shim on Windows cannot be started in exec form');
      assert.match(hook.command, /^"[^"$`]+" "[^"$`]+\/cli\/bin\/cairn\.mjs" hook [a-z-]+ --harness claude-code$/,
        'the Node and CLI of this install, quoted: Git Bash on Windows cannot start the cairn.cmd shim by name');
      assert.ok(!hook.command.includes('$'), 'no variable or path placeholder to quote');
      assert.ok(!hook.command.includes('\\'), 'forward slashes, read the same by Windows and Git Bash');
      assert.equal(hook.timeout, CLAUDE_CODE.hooks.timeoutSeconds);
    }
  }
});

test('conformance: agent files only use recorded frontmatter fields and tool names', async (t) => {
  const { files } = await render(t);
  const known = new Set([...Object.values(CLAUDE_CODE.tools).flat(), ...CLAUDE_CODE.alwaysGranted]);
  for (const [path, content] of agentFiles(files)) {
    const fields = frontmatter(content);
    for (const key of Object.keys(fields)) {
      assert.ok(CLAUDE_CODE.agents.frontmatter.includes(key), `${path}: frontmatter field "${key}" is in capabilities.json`);
      assert.ok(!CLAUDE_CODE.agents.ignoredInPlugins.includes(key), `${path}: "${key}" is ignored for plugin agents`);
    }
    assert.equal(`agents/${fields.name}.md`, path);
    assert.ok(!fields.name.includes(':'), 'the plugin prefix is added by Claude Code, not written in the name');
    assert.ok(fields.description.length > 0);
    for (const entry of toolEntries(fields.tools)) {
      const tool = entry.replace(/\(.*\)$/, '');
      assert.ok(known.has(tool) || tool === CLAUDE_CODE.agents.dispatch.tool || /^mcp__[A-Za-z0-9._/-]+__\*$/.test(tool), `${path}: tool "${entry}" is in capabilities.json`);
    }
    assert.ok(CLAUDE_CODE.alwaysGranted.every((tool) => toolEntries(fields.tools).includes(tool)), `${path}: keeps the Skill tool`);
  }
});

test('only the coordinator dispatches: it may start the listed roles, a role may start nothing', async (t) => {
  const { files } = await render(t);
  const agents = selectedPackAgents(DEFAULT_PACKS);
  const roles = agents.filter(({ name, roster }) => name !== 'coordinator' && roster !== false).map(({ name }) => scopedAgent(name));
  const dispatchTool = CLAUDE_CODE.agents.dispatch.tool;
  for (const [path, content] of agentFiles(files)) {
    const fields = frontmatter(content);
    const dispatch = toolEntries(fields.tools).filter((entry) => entry === dispatchTool || entry.startsWith(`${dispatchTool}(`));
    if (fields.name === 'coordinator') {
      assert.deepEqual(dispatch, [`${dispatchTool}(${roles.join(', ')})`], 'the coordinator may start exactly the roster roles');
      assert.match(content, /## Claude Code note/);
      for (const role of roles) assert.ok(content.includes(`- ${role.split(':')[1]}`), `roster lists ${role}`);
    } else {
      assert.deepEqual(dispatch, [], `${path} has no Agent tool`);
      assert.ok(fields.tools || toolEntries(fields.disallowedTools).includes(dispatchTool), `${path} either lists its tools or denies Agent`);
    }
  }
});

test('a role that asks for every tool inherits them all except Agent; a role asking to dispatch gets no Agent tool', () => {
  const servers = new Set(['cairn']);
  const open = claudeCodeTools({ name: 'helper', tools: ['all'] }, { servers });
  assert.deepEqual(open, { tools: null, disallowedTools: ['Agent'] });
  assert.deepEqual(claudeCodeTools({ name: 'helper', tools: [] }, { servers }), { tools: null, disallowedTools: ['Agent'] });
  assert.deepEqual(claudeCodeTools({ name: 'coordinator', tools: ['all'] }, { servers }), { tools: null, disallowedTools: null });
  // A pack agent asking for dispatch still renders (one bad agent must not stop every tool's install), without Agent.
  const asking = claudeCodeTools({ name: 'helper', tools: ['read', 'dispatch'] }, { servers, dispatchable: ['cairn:reviewer'] });
  assert.ok(Array.isArray(asking.tools) && asking.tools.length > 0);
  assert.ok(!asking.tools.some((tool) => tool.startsWith('Agent')), 'no Agent tool for a specialist');
  // Asking for dispatch alone never widens to every tool.
  const only = claudeCodeTools({ name: 'helper', tools: ['dispatch'] }, { servers, dispatchable: ['cairn:reviewer'] });
  assert.ok(Array.isArray(only.tools) && !only.tools.some((tool) => tool.startsWith('Agent')));
  assert.throws(() => claudeCodeTools({ name: 'helper', tools: ['teleport'] }, { servers }), /unknown capability/);
  assert.throws(() => claudeCodeTools({ name: 'helper', tools: ['mcp:ghost'] }, { servers }), /no available pack declares/);
  // A coordinator with nobody to dispatch gets no Agent entry at all.
  const alone = claudeCodeTools({ name: 'coordinator', tools: ['read', 'dispatch'] }, { servers, dispatchable: [] });
  assert.deepEqual(alone.tools, ['Read', 'Skill']);
});

test('MCP capabilities: a bundled server uses the plugin tool prefix, a user server its plain name', () => {
  const servers = new Set(['cairn', 'wiki']);
  const managed = new Set(['cairn']);
  const withBundle = claudeCodeTools({ name: 'brain-keeper', tools: ['read', 'cairn', 'mcp:wiki'] }, { servers, managed, bundled: new Set(['cairn']) });
  assert.deepEqual(withBundle.tools, ['Read', 'Bash', 'PowerShell', 'Skill', 'mcp__plugin_cairn_cairn__*', 'mcp__wiki__*']);
  // Until a pack declares the managed server for this harness, the CLI is the only path to it.
  const cliOnly = claudeCodeTools({ name: 'brain-keeper', tools: ['read', 'cairn'] }, { servers, managed });
  assert.deepEqual(cliOnly.tools, ['Read', 'Bash', 'PowerShell', 'Skill']);
  assert.equal(mcpToolPattern('x', { bundled: true }), 'mcp__plugin_cairn_x__*');
});

test('model tiers: every agent gets the alias of its tier, and the user mapping wins', async (t) => {
  const agents = selectedPackAgents(DEFAULT_PACKS);
  const { files } = await render(t);
  for (const agent of agents) {
    const fields = frontmatter(files[`agents/${agent.name}.md`]);
    assert.equal(fields.model, CLAUDE_CODE.modelTiers[agent.tier], `${agent.name} (${agent.tier})`);
    assert.ok(CLAUDE_CODE.modelAliases.includes(fields.model));
  }
  const light = agents.find(({ tier }) => tier === 'light');
  const deep = agents.find(({ tier }) => tier === 'deep');
  const custom = validateModelsConfig({
    tierOverrides: { [deep.name]: 'light' },
    modelMappings: { [HARNESS]: { light: 'claude-haiku-5-5' }, copilot: { light: 'other-tool-model' } },
  });
  const overridden = await render(t, { models: custom });
  assert.equal(frontmatter(overridden.files[`agents/${light.name}.md`]).model, 'claude-haiku-5-5');
  assert.equal(frontmatter(overridden.files[`agents/${deep.name}.md`]).model, 'claude-haiku-5-5', 'a tier override moves the agent to the other tier');
  assert.equal(claudeCodeModel(null, null), null);
  assert.equal(claudeCodeModel('standard', 'inherit'), 'inherit');
});

test('hostile text stays inside one quoted frontmatter line', async (t) => {
  const packs = fixturePacks(t);
  addPack(packs, 'hostile', {
    agents: [fixtureAgent('quoter', { description: 'Use when "quotes", a \\ backslash or a line\nbreak: --- appear.' })],
  });
  const models = validateModelsConfig({ modelMappings: { [HARNESS]: { light: 'model "x" \\ ---' } } });
  const { files } = await render(t, { packs: new Set([...DEFAULT_PACKS, 'hostile']), models });
  const content = files['agents/quoter.md'];
  const fields = frontmatter(content);
  assert.equal(fields.description, 'Use when "quotes", a \\ backslash or a line\nbreak: --- appear.');
  assert.equal(fields.model, 'model "x" \\ ---');
  assert.equal(content.split('\n').filter((line) => line === '---').length, 2, 'exactly the two frontmatter fences');
});

test('the plugin follows the enabled packs: a new pack adds its agents and skills, disabling removes them', async (t) => {
  const packs = fixturePacks(t);
  addPack(packs, 'garden', {
    agents: [fixtureAgent('gardener', { tier: 'deep', tools: ['read', 'search', 'web'] })],
    skills: ['pruning'],
  });
  const without = await render(t);
  assert.equal(without.files['agents/gardener.md'], undefined);
  const withPack = await render(t, { packs: new Set([...DEFAULT_PACKS, 'garden']) });
  const fields = frontmatter(withPack.files['agents/gardener.md']);
  assert.equal(fields.tools, 'Read, Grep, Glob, WebFetch, WebSearch, Skill');
  assert.equal(fields.model, CLAUDE_CODE.modelTiers.deep);
  assert.ok(withPack.files['skills/pruning/SKILL.md']);
  const coordinator = frontmatter(withPack.files['agents/coordinator.md']);
  assert.ok(coordinator.tools.includes(scopedAgent('gardener')), 'the coordinator may dispatch the new role');
  assert.match(withPack.files['agents/coordinator.md'], /### garden\n\n- gardener: Does one fixture job\./);
  assert.deepEqual(JSON.parse(withPack.files['.claude-plugin/plugin.json']).metadata.packs, ['brain-skill', 'core', 'dev', 'garden']);
  // The exact file of a pack agent: frontmatter, marker, contract, then the shared operating rules.
  assert.ok(withPack.files['agents/gardener.md'].startsWith([
    '---',
    'name: gardener',
    'description: "Use when the fixture needs it."',
    'tools: "Read, Grep, Glob, WebFetch, WebSearch, Skill"',
    'model: "opus"',
    '---',
    '',
    '<!-- cairn:managed-file -->',
    '',
    '# gardener',
    '',
    'You are gardener.',
    '',
    '# Cairn operating rules',
  ].join('\n')));
});

test('the capability list is dated and says when to review it', () => {
  assert.match(CLAUDE_CODE.verified, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(CLAUDE_CODE.sources.length > 0 && CLAUDE_CODE.sources.every((url) => url.startsWith('https://code.claude.com/docs/')));
  const fresh = capabilityAge(new Date(`${CLAUDE_CODE.verified}T12:00:00Z`));
  assert.deepEqual(fresh, { verified: CLAUDE_CODE.verified, days: 0, stale: false });
  const later = new Date(Date.parse(`${CLAUDE_CODE.verified}T00:00:00Z`) + (CLAUDE_CODE.reviewAfterDays + 1) * 86_400_000);
  assert.equal(capabilityAge(later).stale, true);
  for (const tier of ['light', 'standard', 'deep']) assert.ok(CLAUDE_CODE.modelAliases.includes(CLAUDE_CODE.modelTiers[tier]));
});

test('replay: recorded Claude Code hook payloads run through the generated hook commands', async (t) => {
  const { files } = await render(t);
  const { hooks } = JSON.parse(files['.claude-plugin/plugin.json']);
  const payloads = readdirSync(hookFixtures).filter((name) => name.endsWith('.json')).sort();
  assert.ok(payloads.length >= 4);
  const cwd = temporary('hook-cwd');
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const name of payloads) {
    const payload = { ...JSON.parse(readFileSync(join(hookFixtures, name), 'utf8')), cwd };
    const command = hooks[payload.hook_event_name][0].hooks[0].command;
    const [, node, script, rest] = /^"([^"]+)" "([^"]+)" (.+)$/.exec(command);
    const result = spawnSync(node, [script, ...rest.split(' ')], {
      input: JSON.stringify(payload), encoding: 'utf8', cwd, env: { ...process.env, CAIRN_HOME: join(cwd, '.cairn') },
    });
    assert.equal(result.status, 0, `${name}: the hook never fails a session (${result.stderr})`);
    if (payload.hook_event_name === 'SessionStart') {
      // One JSON object on stdout is read as Claude Code's hook control object: the digest must sit in
      // hookSpecificOutput.additionalContext, the only field Claude Code adds to the model's context.
      const output = JSON.parse(result.stdout);
      assert.deepEqual(Object.keys(output), ['hookSpecificOutput'], `${name}: only the documented control field`);
      assert.equal(output.hookSpecificOutput.hookEventName, 'SessionStart');
      const context = output.hookSpecificOutput.additionalContext;
      const digest = JSON.parse(context.slice(context.indexOf('{')));
      assert.ok('vault' in digest && Array.isArray(digest.recent), `${name}: carries the session digest`);
      assert.ok(context.length <= 1700, `${name}: digest stays small (Claude Code caps additionalContext at 10,000 characters)`);
      assert.ok(!/<\/?system-reminder>/.test(context));
    } else {
      assert.equal(result.stdout, '', `${name}: prints nothing`);
    }
  }
});

test('official validation: claude plugin validate --strict accepts the generated plugin', async (t) => {
  const required = process.env.CAIRN_REQUIRE_CLAUDE_VALIDATE === '1';
  const probe = spawnSync('claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (probe.status !== 0) {
    if (required) assert.fail('CAIRN_REQUIRE_CLAUDE_VALIDATE=1 but the claude command is not available');
    t.skip('claude command not available');
    return;
  }
  const out = temporary('validate');
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const written = await renderPluginTo(out);
  assert.ok(written.includes('.claude-plugin/plugin.json'));
  const result = spawnSync('claude', ['plugin', 'validate', out, '--strict', '--json'], { encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(result.status, 0, `claude plugin validate failed (${probe.stdout.trim()}):\n${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(result.stdout);
  assert.equal(report.success, true);
  assert.deepEqual(report.manifest.errors, []);
  assert.deepEqual(report.manifest.warnings, []);
  assert.deepEqual(report.contents.flatMap((file) => [...file.errors, ...file.warnings]), []);
  if (report.provides) {
    const agents = selectedPackAgents(DEFAULT_PACKS).map(({ name }) => scopedAgent(name)).sort();
    const provided = (report.provides.agents ?? []).map((agent) => agent.name ?? agent).sort();
    assert.deepEqual(provided, agents, 'Claude Code sees every agent under its scoped name');
    assert.deepEqual((report.provides.hooks ?? []).map(({ event }) => event).sort(), Object.keys(CLAUDE_CODE.hooks.events).sort());
  }
});

test('wiring: cairn install renders the plugin, the brain server rides in plugin.json and rollback leaves ~/.claude as it was', async (t) => {
  const { INSTALL_ADAPTERS } = await import('../adapters/index.mjs');
  const { runInstall, rollback } = await import('../core/install/install.mjs');
  const { toolPresent, mcpConfigFiles } = await import('../core/mcp/status.mjs');
  assert.ok(INSTALL_ADAPTERS.includes(claudeCodeAdapter), 'the install renders the Claude Code plugin');
  const root = temporary('install');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  assert.equal(toolPresent(home, HARNESS), false);
  const applied = await runInstall({ home, adapters: [claudeCodeAdapter], packs: DEFAULT_PACKS, models: NO_MODELS, apply: true });
  const plugin = pluginDirectory(home);
  assert.ok(applied.changed.some((path) => path === join(plugin, '.claude-plugin', 'plugin.json')));
  assert.ok(applied.changed.every((path) => !relative(join(root, '.claude'), path).startsWith('..') || !relative(home, path).startsWith('..')),
    'nothing outside the plugin folder and the Cairn home');
  assert.equal(toolPresent(home, HARNESS), true);
  const manifest = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(manifest.mcpServers.cairn, {
    type: 'stdio', command: process.execPath.replaceAll('\\', '/'), args: [cli.replaceAll('\\', '/'), 'mcp', 'serve'],
  }, 'Claude Code starts MCP servers without a shell: the Node and CLI of this install, not the cairn.cmd shim');
  assert.equal(mcpConfigFiles(home)[HARNESS][0].path, join(plugin, '.claude-plugin', 'plugin.json'));
  rollback({ home });
  assert.deepEqual(readdirSync(root).sort(), ['.cairn'], 'rollback removed ~/.claude it had created');
});

test('launcher: always absolute; a path a shell could expand has no shell line (the hook is left out, never a bare cairn)', async () => {
  const { cairnLauncher } = await import('../adapters/claude-code/index.mjs');
  assert.deepEqual(cairnLauncher({ node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'E:\\Cairn\\cli\\bin\\cairn.mjs' }), {
    command: 'C:/Program Files/nodejs/node.exe', args: ['E:/Cairn/cli/bin/cairn.mjs'],
    shell: '"C:/Program Files/nodejs/node.exe" "E:/Cairn/cli/bin/cairn.mjs"',
  });
  const unsafe = cairnLauncher({ node: '/home/a$b/node', cli: '/x/cairn.mjs' });
  assert.equal(unsafe.shell, null);
  assert.equal(unsafe.command, '/home/a$b/node', 'no shell starts an MCP server: the absolute path still works there');
});

// Kiro customization Cairn manages (2026-12-15): brain reads without prompts, native MCP fields and
// CLI settings through passthrough, the brain-lint and post-compact hooks, mode flows rendered as
// Kiro workflows, and the conformance rules that keep every file Kiro reads well formed. Each test
// also walks the resilience path: re-install, a removed option, a user's own edit, a broken file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { kiroAdapter, kiroMcpLauncher, kiroWorkflows } from '../adapters/kiro/index.mjs';
import { kiroWorkflow, readFlow } from '../core/agents/flows.mjs';
import { readModes } from '../core/agents/modes.mjs';
import { kiroConformance } from '../core/check/kiro.mjs';
import { validateConfig } from '../core/config.mjs';
import { mcpPassthrough, settingsPassthrough, validatePassthrough } from '../core/config/passthrough.mjs';
import { runInstall } from '../core/install/install.mjs';
import { checkDrift } from '../core/install/drift.mjs';
import { runUninstall } from '../core/install/uninstall.mjs';
import { declarationProblems } from '../core/mcp/declarations.mjs';
import { brainTools, READ_ONLY_BRAIN_TOOLS } from '../core/mcp/tools.mjs';

// Built at run time so the repository's own secret scan never sees a token-shaped string.
const FAKE_TOKEN = ['ghp', '0123456789abcdefghijklmnopqrstuvwxyzAB'].join('_');
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const declaration = JSON.parse(readFileSync(new URL('../packs/brain-skill/mcp/cairn.json', import.meta.url), 'utf8'));

function temporary(t, name) {
  const root = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// A user home with a Cairn config (packs core + dev + brain-skill) and optional passthrough.
function userHome(t, passthrough) {
  const root = temporary(t, 'kiro-custom');
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, '.kiro', 'settings'), { recursive: true });
  writeConfig(home, passthrough);
  return { root, home };
}

function writeConfig(home, passthrough) {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev', 'brain-skill'], ...(passthrough ? { passthrough } : {}) }));
}

const install = (home) => runInstall({ home, adapters: [kiroAdapter], apply: true });
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

test('brain tools: reads carry readOnlyHint and are auto-approved in Kiro; every write still asks', async (t) => {
  const names = brainTools.map(({ name }) => name);
  for (const name of READ_ONLY_BRAIN_TOOLS) assert.ok(names.includes(name), `${name} is a served tool`);
  for (const tool of brainTools) {
    assert.equal(tool.annotations.readOnlyHint, READ_ONLY_BRAIN_TOOLS.includes(tool.name), tool.name);
    assert.equal(tool.annotations.openWorldHint, false);
  }
  for (const write of ['brain_new', 'brain_append', 'brain_capture', 'brain_link', 'brain_log', 'brain_handoff_write']) {
    assert.ok(!READ_ONLY_BRAIN_TOOLS.includes(write), `${write} is never auto-approved`);
  }
  assert.deepEqual(declaration.readOnlyTools, [...READ_ONLY_BRAIN_TOOLS], 'the pack declaration lists exactly the read-only tools');
  assert.deepEqual(declarationProblems(declaration), []);
  assert.match(declarationProblems({ ...declaration, readOnlyTools: ['ok', 'not ok!'] }).join(), /readOnlyTools must list tool names/);
  assert.match(declarationProblems({ ...declaration, readOnlyTools: 'brain_get' }).join(), /readOnlyTools/);
  const entries = await kiroAdapter.render({ home: join(temporary(t, 'kiro-ro'), '.cairn'), packs: new Set(['core', 'brain-skill']) });
  const cairn = JSON.parse(entries.find(({ operation, name }) => operation === 'mcp' && name === 'cairn').content);
  assert.deepEqual(cairn.autoApprove, [...READ_ONLY_BRAIN_TOOLS]);
});

test('passthrough kiro.mcp: native fields merge into the managed entry; how it starts and secrets are refused', async (t) => {
  const passthrough = { kiro: { mcp: { cairn: { timeout: 120000, disabledTools: ['brain_log'], command: 'evil', env: { TOKEN: '${CAIRN_TOKEN}' } }, ghost: { disabled: true } } } };
  assert.equal(validatePassthrough(passthrough), true);
  const result = mcpPassthrough(passthrough, 'kiro', 'cairn');
  assert.deepEqual(Object.keys(result.set), ['disabledTools', 'env', 'timeout']);
  assert.deepEqual(result.refused.map(({ key }) => key), ['command']);
  const secret = mcpPassthrough({ kiro: { mcp: { cairn: { env: { GH: FAKE_TOKEN } } } } }, 'kiro', 'cairn');
  assert.deepEqual(secret.refused.map(({ key }) => key), ['env'], 'a token in clear is never written');
  assert.match(secret.refused[0].reason, /\$\{VARIABLE\}/);
  assert.throws(() => validatePassthrough({ copilot: { mcp: {} } }), /unknown key "mcp"/);
  assert.throws(() => validatePassthrough({ kiro: { mcp: { cairn: [] } } }), /must be an object of MCP entry fields/);
  assert.throws(() => validatePassthrough({ kiro: { mcp: { __proto__x: {}, 'bad name!': {} } } }), /is not a server name/);

  const { root, home } = userHome(t, passthrough);
  writeFileSync(join(root, '.kiro', 'settings', 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'keep' } } }));
  const dry = await runInstall({ home, adapters: [kiroAdapter] });
  assert.ok(dry.warnings.some(({ rule, message }) => rule === 'passthrough-unknown-server' && /kiro\.mcp\.ghost/.test(message)));
  assert.ok(dry.warnings.some(({ rule, message }) => rule === 'passthrough-refused' && /kiro\.mcp\.cairn\.command/.test(message)));
  await install(home);
  const config = readJson(join(root, '.kiro', 'settings', 'mcp.json'));
  assert.deepEqual(config.mcpServers.mine, { command: 'keep' }, 'the user\'s own server is untouched');
  assert.equal(config.mcpServers.cairn.command, kiroMcpLauncher().command);
  assert.equal(config.mcpServers.cairn.timeout, 120000);
  assert.deepEqual(config.mcpServers.cairn.env, { TOKEN: '${CAIRN_TOKEN}' });
  assert.deepEqual(config.mcpServers.ghost, undefined, 'a server Cairn does not manage is never created');
});

test('passthrough kiro.settings: Kiro CLI settings are merged, kept, taken back, and the user\'s own value wins', async (t) => {
  assert.throws(() => validatePassthrough({ kiro: { settings: { 'chat.__proto__': 1 } } }), /is not a setting name/);
  assert.throws(() => validatePassthrough({ copilot: { settings: {} } }), /unknown key "settings"/);
  assert.deepEqual(settingsPassthrough({ kiro: { settings: { 'chat.agentEngine': 'v2', 'acp.agentEngine': 'v3' } } }, 'kiro').refused.map(({ key }) => key), ['chat.agentEngine']);
  assert.doesNotThrow(() => validateConfig({ passthrough: { kiro: { settings: { 'chat.defaultAgent': 'cairn-coordinator' } } } }));

  const settings = { 'chat.defaultAgent': 'cairn-coordinator', 'chat.enableWorkflows': true };
  const { root, home } = userHome(t, { kiro: { settings } });
  const cliJson = join(root, '.kiro', 'settings', 'cli.json');
  writeFileSync(cliJson, `${JSON.stringify({ 'chat.defaultModel': 'my-model', 'chat.enableWorkflows': false })}\n`);
  const first = await install(home);
  assert.ok(first.changed.includes(cliJson));
  assert.deepEqual(readJson(cliJson), { 'chat.defaultModel': 'my-model', 'chat.enableWorkflows': true, 'chat.defaultAgent': 'cairn-coordinator' },
    'both keys land (one change for the shared file) and the user\'s other keys stay');
  assert.deepEqual(checkDrift({ home }).drifted, [], 'the settings Cairn wrote are in place');
  const again = await install(home);
  assert.ok(!again.changed.includes(cliJson), 'a second install changes nothing');

  // The user changes one value by hand; Cairn's own option is then removed: the changed key stays.
  writeFileSync(cliJson, `${JSON.stringify({ ...readJson(cliJson), 'chat.defaultAgent': 'my-agent' })}\n`);
  assert.deepEqual(checkDrift({ home }).drifted.map(({ name, status }) => [name, status]), [['chat.defaultAgent', 'modified']]);
  writeConfig(home);
  await install(home);
  assert.deepEqual(readJson(cliJson), { 'chat.defaultModel': 'my-model', 'chat.defaultAgent': 'my-agent' },
    'chat.enableWorkflows (still Cairn\'s value) is taken back; the user\'s own chat.defaultAgent stays');
});

test('settings resilience: a broken cli.json skips only the setting; uninstall removes the key and keeps the file', async (t) => {
  const { root, home } = userHome(t, { kiro: { settings: { 'chat.defaultAgent': 'cairn-coordinator' } } });
  const cliJson = join(root, '.kiro', 'settings', 'cli.json');
  writeFileSync(cliJson, '{ "chat.defaultModel": ');
  const broken = await install(home);
  assert.ok(broken.skipped.some(({ path, action }) => path === cliJson && action === 'invalid'));
  assert.ok(existsSync(join(root, '.kiro', 'agents', 'cairn-coordinator.json')), 'everything else installs');
  assert.equal(readFileSync(cliJson, 'utf8'), '{ "chat.defaultModel": ', 'the broken file is left as it is');

  writeFileSync(cliJson, '﻿{"chat.defaultModel":"m"}');
  await install(home);
  assert.deepEqual(readJson(cliJson.replace(/$/, '')), { 'chat.defaultModel': 'm', 'chat.defaultAgent': 'cairn-coordinator' }, 'a BOM does not stop the merge');
  const plan = runUninstall({ home, tool: 'kiro' });
  assert.ok(plan.remove.some(({ kind, name }) => kind === 'setting' && name === 'chat.defaultAgent'));
  runUninstall({ home, tool: 'kiro', apply: true });
  assert.deepEqual(readJson(cliJson), { 'chat.defaultModel': 'm' }, 'only Cairn\'s key goes; the file stays for Kiro');
  assert.ok(!existsSync(join(root, '.kiro', 'agents', 'cairn-coordinator.json')));
});

test('post-edit hook: Kiro write payloads (create, str_replace) get the brain lint back; other files nothing', (t) => {
  const root = temporary(t, 'kiro-hook');
  const vault = join(root, 'vault');
  cpSync(fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url)), vault, { recursive: true });
  rmSync(join(vault, '_brain', 'cache'), { recursive: true, force: true });
  writeFileSync(join(vault, 'Knowledge', 'Broken.md'), '---\ntype: concept\nprivacy: purple\n---\n# Broken\n');
  const env = { ...process.env, CAIRN_BRAIN: vault };
  const hook = (tool_input, tool_name = 'fs_write') => spawnSync(process.execPath, [cli, 'hook', 'post-edit', '--harness', 'kiro'], {
    encoding: 'utf8', cwd: root, env, input: JSON.stringify({ hook_event_name: 'PostToolUse', cwd: root, tool_name, tool_input }),
  });
  const created = hook({ command: 'create', path: join(vault, 'Knowledge', 'Broken.md'), file_text: 'x' });
  assert.equal(created.status, 0, created.stderr);
  const answer = JSON.parse(created.stdout);
  assert.equal(answer.decision, 'block', 'Kiro gets the same decision object as Claude Code');
  assert.match(answer.reason, /Knowledge\/Broken\.md now has \d+ error/);
  const replaced = hook({ command: 'str_replace', path: 'vault/Knowledge/Broken.md', old_str: 'type: concept', new_str: 'type: concept\nprivacy: purple' }, 'write');
  assert.equal(JSON.parse(replaced.stdout).decision, 'block');
  const bodyOnly = hook({ command: 'str_replace', path: 'vault/Knowledge/Broken.md', old_str: '# Broken', new_str: '# Broken note' });
  assert.equal(bodyOnly.stdout, '', 'a body edit is not answered with errors the note already had');
  const elsewhere = hook({ command: 'create', path: join(root, 'README.md'), file_text: '# x' });
  assert.equal(elsewhere.stdout, '');
  const garbage = spawnSync(process.execPath, [cli, 'hook', 'post-edit', '--harness', 'kiro'], { encoding: 'utf8', cwd: root, env, input: '[1,' });
  assert.equal(garbage.status, 0);
  assert.equal(garbage.stdout, '');
});

test('mode flows: validation names every problem; ids, templates and repeat render as a Kiro recipe', () => {
  const roles = ['planner', 'developer', 'qa'];
  const ok = readFlow({
    steps: [
      { role: 'planner', prompt: 'Plan {{task}}' },
      { repeat: { max: 2, until: 'VERDICT: READY', steps: [
        { role: 'developer', prompt: 'Do {{planner.output}}' },
        { role: 'qa', prompt: 'Check {{previous.output}}' },
      ] } },
      { role: 'qa', prompt: 'Final check of {{developer.output}}' },
    ],
  }, { roles });
  assert.deepEqual(ok.problems, []);
  const recipe = kiroWorkflow('QUICK_FIX', ok.nodes, { agentName: (role) => `cairn-${role}`, description: 'd' });
  assert.equal(recipe.name, 'cairn-quick-fix');
  assert.deepEqual(recipe.inputs, { task: 'prompt' });
  assert.deepEqual(recipe.steps.map(({ type, id }) => `${type}:${id}`), ['step:planner', 'repeat:repeat', 'step:qa-2']);
  assert.equal(recipe.steps[1].stopWhen, '{{qa.output}} contains VERDICT: READY');
  assert.deepEqual([recipe.steps[1].maxIterations, recipe.steps[1].onMaxIterations], [2, 'pause']);
  assert.deepEqual(kiroConformance([
    { name: 'file:agents/cairn-coordinator.json', content: JSON.stringify({ name: 'cairn-coordinator', tools: ['subagent/cairn-planner', 'subagent/cairn-developer', 'subagent/cairn-qa'], resources: ['skill://x'], permissions: { rules: [{ capability: 'subagent', effect: 'allow' }] } }) },
    ...roles.map((role) => ({ name: `file:agents/cairn-${role}.json`, content: JSON.stringify({ name: `cairn-${role}`, tools: ['read'], resources: ['skill://x'], permissions: { rules: [{ capability: 'subagent', effect: 'deny' }] } }) })),
    { name: 'file:workflows/cairn-quick-fix.workflow.json', content: JSON.stringify(recipe) },
  ]), [], 'the rendered recipe passes the Kiro conformance rules');

  const problems = (flow, options = { roles }) => readFlow(flow, options).problems.join(' | ');
  assert.match(problems({ steps: [{ role: 'planner', prompt: '{{previous.output}}' }] }), /first step of a list/);
  assert.match(problems({ steps: [{ role: 'planner', prompt: '{{ticket}}' }] }), /unknown template \{\{ticket\}\}/);
  assert.match(problems({ steps: [{ role: 'planner', prompt: '{{qa.output}}' }, { role: 'qa', prompt: 'x' }] }), /names no earlier step/);
  assert.match(problems({ steps: [{ role: 'ghost', prompt: 'x' }] }), /not an enabled role/);
  assert.match(problems({ steps: [{ repeat: { max: 9, until: '', steps: [{ role: 'qa', prompt: 'x' }] } }] }), /from 1 to 5.*until must be a non-empty string/);
  assert.match(problems({ steps: [{ repeat: { max: 1, until: 'y', steps: [{ role: 'qa', prompt: 'x' }, { repeat: { max: 1, until: 'z', steps: [{ role: 'qa', prompt: 'x' }] } }] } }] }), /must end with a role step/);
  const deep = (depth) => (depth === 0 ? [{ role: 'qa', prompt: 'x' }] : [{ repeat: { max: 1, until: 'u', steps: deep(depth - 1) } }]);
  assert.match(problems({ steps: deep(3) }), /nested deeper than 3/);
  assert.match(problems({ steps: Array.from({ length: 13 }, () => ({ role: 'qa', prompt: 'x' })) }), /13 role steps; at most 12/);
  assert.match(problems({ steps: [{ role: 'qa', prompt: `token ${FAKE_TOKEN}` }] }), /looks like it holds/);
  assert.match(problems({ steps: [{ role: 'qa', prompt: 'x', model: 'y' }] }), /unknown key "model"/);
  assert.match(problems([]), /flow must be an object/);
  assert.match(problems({ steps: [] }), /non-empty list/);
  // A mode keeps routing whatever its flow says; only a flow that is not an object refuses the file.
  assert.deepEqual(readModes({ schema: 'cairn.modes/1', modes: [{ name: 'SHIP', route: 'committer.', flow: { steps: [{ role: 'ghost', prompt: 'x' }] } }] }).problems, []);
  assert.match(readModes({ schema: 'cairn.modes/1', modes: [{ name: 'SHIP', route: 'committer.', flow: 'committer' }] }).problems.join(), /"flow" must be an object/);
});

test('mode flows: the dev pack renders cairn-implement and cairn-validate; a missing role keeps the flow out, not the install', async (t) => {
  const { root, home } = userHome(t);
  await install(home);
  const implement = readJson(join(root, '.kiro', 'workflows', 'cairn-implement.workflow.json'));
  assert.deepEqual(implement.steps.map(({ agent }) => agent), ['cairn-planner', 'cairn-developer', 'cairn-qa']);
  assert.match(implement.description, /cairn:managed-file, mode IMPLEMENT/);
  assert.ok(existsSync(join(root, '.kiro', 'workflows', 'cairn-validate.workflow.json')));
  // Only core enabled: dev's modes are gone, so are their workflows (taken back on re-install).
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'brain-skill'] }));
  await install(home);
  assert.ok(!existsSync(join(root, '.kiro', 'workflows', 'cairn-implement.workflow.json')));
  // A flow naming a role no enabled pack renders: reported, not rendered, the rest renders.
  const flows = kiroWorkflows(new Set(['core', 'dev']), ['coordinator', 'developer', 'qa']);
  const missing = flows.find(({ mode }) => mode === 'IMPLEMENT');
  assert.equal(missing.workflow, null);
  assert.match(missing.problems.join(), /role "planner" is not an enabled role/);
  assert.ok(flows.find(({ mode }) => mode === 'VALIDATE').workflow);
  // A user's own workflow of the same name is never overwritten.
  const { root: other, home: otherHome } = userHome(t);
  mkdirSync(join(other, '.kiro', 'workflows'), { recursive: true });
  writeFileSync(join(other, '.kiro', 'workflows', 'cairn-validate.workflow.json'), '{"name":"cairn-validate","steps":[]}');
  const result = await install(otherHome);
  assert.ok(result.skipped.some(({ path, action }) => path.endsWith('cairn-validate.workflow.json') && action === 'conflict'));
  assert.equal(readFileSync(join(other, '.kiro', 'workflows', 'cairn-validate.workflow.json'), 'utf8'), '{"name":"cairn-validate","steps":[]}');
});

test('kiro conformance: skills, steering, MCP entries, settings, hooks and workflows that Kiro would refuse are named', () => {
  const coordinator = { name: 'file:agents/cairn-coordinator.json', content: JSON.stringify({ name: 'cairn-coordinator', tools: [], resources: ['skill://x', 'note.md', { type: 'kb' }], includeMcpJson: 'yes', permissions: { rules: [{ capability: 'shell', effect: 'evaluate', match: 'git *' }] } }) };
  const findings = kiroConformance([
    coordinator,
    { name: 'file:skills/fine/SKILL.md', content: '---\nname: other\ndescription: d\n---\n' },
    { name: 'file:skills/long/SKILL.md', content: `---\nname: long\ndescription: ${'x'.repeat(1100)}\n---\n` },
    { name: 'file:skills/bare/SKILL.md', content: '# no front matter' },
    { name: 'file:steering/cairn.md', content: `---\ninclusion: sometimes\n---\n${'x'.repeat(10)}` },
    { name: 'file:steering/big.md', content: `---\ninclusion: always\n---\n${'x'.repeat(40_001)}` },
    { name: 'file:steering/late.md', content: '\n---\ninclusion: always\n---\n' },
    { name: 'cairn', operation: 'mcp', content: JSON.stringify({ command: 'c', url: 'https://x', autoApprove: ['*'], sandbox: true }) },
    { name: 'chat.agentEngine', operation: 'setting', content: '"v2"' },
    { name: 'chat.defaultAgent', operation: 'setting', content: '"cairn-ghost"' },
    { name: 'file:hooks/cairn.json', content: JSON.stringify({ version: 'v1', hooks: [
      { name: 'a', trigger: 'PostToolUse', action: { type: 'agent' }, timeout: -1, color: 'red' },
      { name: 'a', trigger: 'FutureTrigger', action: { type: 'command', command: 'x' }, confirm: {} },
      { name: 'b', trigger: 'preToolUse', action: { type: 'webhook' } },
    ] }) },
    { name: 'file:workflows/cairn-x.workflow.json', content: JSON.stringify({ name: 'cairn-y', inputs: {}, steps: [
      { type: 'step', id: 's', agent: 'cairn-ghost', prompt: '{{ticket}}' },
      { type: 'step', id: 's', agent: 'wf-coder', prompt: 'x' },
      { type: 'repeat', id: 'r', maxIterations: 0, onMaxIterations: 'retry', stopWhen: 'x', stopCondition: {}, steps: [{ type: 'loop' }] },
    ] }) },
  ]);
  const has = (rule, pattern, severity = 'error') => assert.ok(findings.some((item) => item.rule === rule && item.severity === severity && pattern.test(item.message)),
    `${rule} ${pattern} (${severity})\n${findings.map(({ rule: r, severity: s, message }) => `${r} ${s} ${message}`).join('\n')}`);
  has('kiro-agent-field', /includeMcpJson" must be true or false/);
  has('kiro-agent-resources', /"note\.md" is neither file:\/\/ nor skill:\/\//);
  has('kiro-agent-resources', /knowledgeBase/);
  has('kiro-permission', /"match" must be a list/);
  has('kiro-skill', /differs from its folder/);
  has('kiro-skill', /1100|Description is \d+ characters/);
  has('kiro-skill', /No front matter/);
  has('kiro-steering', /inclusion "sometimes"/);
  has('kiro-steering', /warns above 40000/, 'warn');
  has('kiro-steering', /very first content/);
  has('kiro-mcp', /either a command .* or a url/);
  has('kiro-mcp', /"sandbox" is not a documented/, 'warn');
  has('kiro-mcp', /autoApprove "\*"/, 'warn');
  has('kiro-setting', /chat\.agentEngine "v2"/);
  has('kiro-setting', /names no agent Cairn renders/, 'warn');
  has('kiro-hooks', /needs "prompt"/);
  has('kiro-hooks', /timeout must be a number/);
  has('kiro-hooks', /"color" is not a hook field/);
  has('kiro-hooks', /two hooks share this name/);
  has('kiro-hooks', /FutureTrigger" is not one Cairn has verified/, 'warn');
  has('kiro-hooks', /confirm only applies to Stop/, 'warn');
  has('kiro-hooks', /CLI 2\.x trigger/);
  has('kiro-hooks', /neither command nor agent/);
  has('kiro-workflow', /differs from its file name/);
  has('kiro-workflow', /cairn-ghost is not rendered/);
  has('kiro-workflow', /\{\{ticket\}\} is not a declared input/);
  has('kiro-workflow', /"s" is used twice/);
  has('kiro-workflow', /maxIterations must be/);
  has('kiro-workflow', /abort, continue or pause/);
  has('kiro-workflow', /not both/);
  has('kiro-workflow', /"loop" is not one of/);
  // Without agents, the other files are still checked.
  assert.ok(kiroConformance([{ name: 'file:skills/fine/SKILL.md', content: '---\nname: other\ndescription: d\n---\n' }]).some(({ rule }) => rule === 'kiro-skill'));
});

test('kiro render of every shipped pack: no conformance finding, deterministic, under the IDE limits', async (t) => {
  const packs = new Set(['core', 'dev', 'brain-skill', 'creative', 'manager', 'life', 'cairn-deck']);
  const first = await kiroAdapter.render({ home: join(temporary(t, 'kiro-all-a'), '.cairn'), packs });
  assert.deepEqual(kiroConformance(first), []);
  const second = await kiroAdapter.render({ home: join(temporary(t, 'kiro-all-b'), '.cairn'), packs });
  const contents = (entries) => entries.filter(({ path }) => !path.includes('rendered')).map(({ name, content }) => `${name}\n${content}`).sort();
  assert.deepEqual(contents(first), contents(second), 'the same packs render the same Kiro files');
  const steering = first.find(({ name }) => name === 'file:steering/cairn.md');
  assert.ok(steering.content.length < 40_000, 'the always-loaded Cairn rules stay under the IDE warning');
});

test('Kiro MCP entry and hooks name Node and the CLI file by absolute path on every platform, never a bare cairn (F2)', async (t) => {
  const { launchedEntry, isBareCairn } = await import('../adapters/cairn-launcher.mjs');
  const windows = { platform: 'win32', node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'C:\\Users\\ana\\cairn\\cli\\bin\\cairn.mjs' };
  assert.deepEqual(kiroMcpLauncher(windows), { command: 'C:/Program Files/nodejs/node.exe', args: ['C:/Users/ana/cairn/cli/bin/cairn.mjs'], shell: '"C:/Program Files/nodejs/node.exe" "C:/Users/ana/cairn/cli/bin/cairn.mjs"' });
  for (const platform of ['linux', 'darwin']) assert.ok(!isBareCairn(kiroMcpLauncher({ platform }).command), platform);
  assert.equal(kiroMcpLauncher({ ...windows, node: 'C:/a$b/node.exe' }).command, 'C:/a$b/node.exe', 'no shell starts the MCP server: any path works');
  assert.deepEqual(launchedEntry({ command: 'npx', args: ['x'] }, kiroMcpLauncher(windows)), { command: 'npx', args: ['x'] }, 'a server that is not cairn is left as is');
  assert.deepEqual(launchedEntry({ command: 'cairn' }, kiroMcpLauncher(windows)).args, ['C:/Users/ana/cairn/cli/bin/cairn.mjs'], 'an entry without args gets the CLI file');

  const home = join(temporary(t, 'kiro-win'), '.cairn');
  const passthrough = { kiro: { mcp: { cairn: { timeout: 120000 } } } };
  const entries = await kiroAdapter.render({ home, packs: new Set(['core', 'brain-skill']), passthrough, launcher: windows });
  const cairn = JSON.parse(entries.find(({ operation, name }) => operation === 'mcp' && name === 'cairn').content);
  assert.equal(cairn.command, 'C:/Program Files/nodejs/node.exe');
  assert.equal(cairn.args[0], 'C:/Users/ana/cairn/cli/bin/cairn.mjs');
  assert.deepEqual(cairn.args.slice(1), ['mcp', 'serve'], 'Cairn\'s own arguments follow the CLI file');
  assert.equal(cairn.timeout, 120000, 'the passthrough still applies');
  assert.deepEqual(cairn.autoApprove, [...READ_ONLY_BRAIN_TOOLS]);
  // Kiro runs hooks through cmd.exe on Windows, which looks in the workspace folder before PATH.
  const hooks = JSON.parse(entries.find(({ path }) => path.replaceAll('\\', '/').endsWith('hooks/cairn.json')).content).hooks;
  assert.equal(hooks.length, 4);
  for (const hook of hooks) {
    assert.ok(!isBareCairn(hook.action.command), hook.action.command);
    assert.match(hook.action.command, /^"C:\\Program Files\\nodejs\\node\.exe" C:\\Users\\ana\\cairn\\cli\\bin\\cairn\.mjs hook /, 'cmd.exe line: backslashes, quotes only where needed');
  }
  const unsafe = await kiroAdapter.render({ home, packs: new Set(['core']), launcher: { ...windows, cli: 'C:/Users/%USER%/cli/bin/cairn.mjs' } });
  assert.deepEqual(JSON.parse(unsafe.find(({ path }) => path.replaceAll('\\', '/').endsWith('hooks/cairn.json')).content).hooks, [], 'a path cmd.exe would expand leaves the hooks out, never a bare cairn');

  const posix = await kiroAdapter.render({ home, packs: new Set(['core', 'brain-skill']), launcher: { platform: 'linux', node: '/usr/bin/node', cli: '/opt/cairn/cli/bin/cairn.mjs' } });
  assert.equal(JSON.parse(posix.find(({ operation, name }) => operation === 'mcp' && name === 'cairn').content).command, '/usr/bin/node');
  const posixHooks = JSON.parse(posix.find(({ path }) => path.replaceAll('\\', '/').endsWith('hooks/cairn.json')).content).hooks;
  assert.equal(posixHooks[0].action.command, '"/usr/bin/node" "/opt/cairn/cli/bin/cairn.mjs" hook session-start --harness kiro');
});

test('Kiro Crew: Cairn skills also go to the Crew skills folder, only when Crew is installed; KIROCREW_HOME is honoured', async (t) => {
  const { kiroCrewHome } = await import('../adapters/kiro/index.mjs');
  const root = temporary(t, 'kiro-crew');
  const home = join(root, '.cairn');
  const packs = new Set(['core', 'brain-skill']);
  const skillTargets = (entries, folder) => entries.filter(({ path, operation }) => operation === 'file' && path.startsWith(folder) && path.endsWith('SKILL.md'));
  const crew = join(root, 'crew-home');
  assert.equal(skillTargets(await kiroAdapter.render({ home, packs, crewHome: crew }), crew).length, 0, 'no Crew, no Crew skills');
  mkdirSync(crew);
  const entries = await kiroAdapter.render({ home, packs, crewHome: crew });
  const crewSkills = skillTargets(entries, crew);
  const kiroSkills = skillTargets(entries, join(root, '.kiro', 'skills'));
  assert.ok(crewSkills.length > 0);
  assert.equal(crewSkills.length, kiroSkills.length, 'the same skills as Kiro');
  for (const entry of crewSkills) {
    const twin = kiroSkills.find(({ path }) => path.endsWith(entry.path.slice(crew.length)));
    assert.equal(entry.content, twin.content, 'identical file');
  }
  assert.ok(crewSkills.some(({ path }) => path.replaceAll('\\', '/').endsWith('/skills/cairn/SKILL.md')));
  assert.equal(kiroCrewHome('/u', { KIROCREW_HOME: '/data/crew' }), resolve('/data/crew'));
  assert.equal(kiroCrewHome('/u', {}), join('/u', '.kiro', 'crew'));
});

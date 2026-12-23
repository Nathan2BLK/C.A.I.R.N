// Codex: what `cairn install` writes for it, in the TOML Codex reads, checked against the dated record
// adapters/codex/capabilities.json. `cairn portability check codex` tries the same files on the real program.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { codexAdapter, codexRoleNote } from '../adapters/codex/index.mjs';
import { readOwnToml, serverTable, tomlKey, tomlServers, tomlString, tomlText } from '../adapters/codex/toml.mjs';
import { cairnLauncher, shellCommand } from '../adapters/cairn-launcher.mjs';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { runInstall } from '../core/install/install.mjs';
import { runUninstall } from '../core/install/uninstall.mjs';
import { defaultModelsConfig, TIERS } from '../core/config/models.mjs';
import { READ_ONLY_BRAIN_TOOLS } from '../core/mcp/declarations.mjs';
import { mcpStatus } from '../core/mcp/status.mjs';
import { verifyInstall } from '../core/verify/verify.mjs';

const RECORD = JSON.parse(readFileSync(new URL('../adapters/codex/capabilities.json', import.meta.url), 'utf8'));
const slash = (path) => path.replaceAll('\\', '/');
const place = (t) => {
  const user = mkdtempSync(join(tmpdir(), 'cairn-codex-'));
  t.after(() => rmSync(user, { recursive: true, force: true }));
  return user;
};
const render = (user, options = {}) => codexAdapter.render({ home: join(user, '.cairn'), present: true, ...options });
const installed = (entries, user) => new Map(entries.filter(({ path }) => !slash(path).startsWith(`${slash(user)}/.cairn/`)).map((entry) => [slash(entry.path).slice(slash(user).length + 1), entry]));

// The multi-line string of `key`, decoded by the rules of TOML 1.0.
function multiline(text, key) {
  const body = new RegExp(`^${key} = """\\n([\\s\\S]*?[^\\\\])"""$`, 'm').exec(text)[1];
  return body.replace(/\\(u([0-9a-f]{4})|["\\])/g, (all, escape, hex) => (hex ? String.fromCharCode(Number.parseInt(hex, 16)) : escape));
}

test('toml: every text reads back exactly, and none can close its string early', () => {
  for (const text of ['plain', 'a "quoted" word', '"""', 'ends with "', '""""""', 'C:\\Users\\me \\u0041', 'tab\tline\nnext', 'bell \u0007 del \u007f', 'é 日本 🚀', "'''"]) {
    assert.equal(multiline(`x = 1\nk = ${tomlText(text)}\n`, 'k'), text, JSON.stringify(text));
    assert.equal(JSON.parse(tomlString(text)), text);
    assert.doesNotMatch(tomlText(text).slice(4, -3), /"""/);
    assert.doesNotMatch(tomlString(text), /[\u0000-\u001f\u007f]/);
  }
  assert.doesNotMatch(tomlText('lone \ud800'), /\ud800/);
  assert.equal(tomlKey('my server'), '"my server"');
  assert.deepEqual(readOwnToml(serverTable('cairn', { command: '/n', args: ['a "b"'] }).join('\n'))['mcp_servers.cairn'], { command: '/n', args: ['a "b"'] });
});

test('toml: server names are found in every way a person writes them', () => {
  const text = 'mcp_servers.dotted.command = "x"\n[mcp_servers.plain]\ncommand = "a"\n[mcp_servers."with space".env]\nA = "1"\n# [mcp_servers.comment]\nnote = """\n[mcp_servers.text]\n"""\n[mcp_servers]\ninline = { command = "b" }\n';
  assert.deepEqual([...tomlServers(text)].sort(), ['dotted', 'inline', 'plain', 'with space']);
});

test('codex is written only when it is on this computer', async (t) => {
  const user = place(t);
  assert.deepEqual(await render(user, { present: undefined }), []);
  mkdirSync(join(user, '.codex'));
  assert.ok((await render(user, { present: undefined })).length > 10);
});

test('codex conformance: files, keys, MCP fields and hooks are the ones the record declares', async (t) => {
  const user = place(t);
  const models = defaultModelsConfig();
  models.modelMappings = { codex: Object.fromEntries(TIERS.map((tier) => [tier, `model-${tier}`])) };
  const files = installed(await render(user, { models }), user);
  for (const { url, checked } of RECORD.sources) {
    assert.match(url, /^https:\/\/developers\.openai\.com\//);
    assert.ok(checked <= RECORD.verified);
  }
  const agents = [...files].filter(([path]) => path.startsWith('.codex/agents/'));
  assert.equal(agents.length, 8);
  for (const [path, { content }] of agents) {
    const keys = [...content.matchAll(/^([a-z_]+) = /gm)].map((match) => match[1]).filter((key) => content.indexOf(`\n${key} = `) <= content.indexOf('"""'));
    for (const key of keys) assert.ok(key in RECORD.agents.fields, `${path}: ${key}`);
    for (const key of RECORD.agents.cannotSet) assert.doesNotMatch(content, new RegExp(`^${key}`, 'm'));
    const { name, model } = readOwnToml(content)[''];
    assert.equal(`.codex/agents/${name}.toml`, path, 'the file is named after the agent');
    assert.match(model, /^model-/);
    assert.match(multiline(content, 'developer_instructions'), /Never start another agent: only the coordinator does\./);
  }
  const profile = files.get(RECORD.profile.location.slice(2)).content;
  const tables = readOwnToml(profile);
  for (const table of Object.keys(tables).filter(Boolean)) assert.ok(RECORD.profile.keys.includes(table.split('.')[0]), table);
  for (const key of Object.keys(tables['mcp_servers.cairn'])) assert.ok(key in RECORD.mcp.serverFields, key);
  assert.deepEqual(Object.keys(tables).filter((name) => /^hooks\.\w+$/.test(name)), RECORD.hooks.events.map((event) => `hooks.${event}`));
  const lead = multiline(profile, 'developer_instructions');
  assert.match(lead, /^# coordinator\n/);
  assert.match(lead, /- planner: /);
  assert.match(lead, /The user asks you to delegate/, 'Codex starts no agent unless it is asked to');
});

test('codex: only the shipped read tools of the brain are approved in advance, and Cairn starts by absolute path', async (t) => {
  const user = place(t);
  const tables = readOwnToml(installed(await render(user, { launcher: { node: '/opt/n o/node', cli: '/opt/c/cairn.mjs', platform: 'linux' } }), user).get('.codex/cairn.config.toml').content);
  const approved = Object.entries(tables).filter(([table]) => table.startsWith('mcp_servers.cairn.tools.'));
  assert.ok(approved.length > 0);
  for (const [table, value] of approved) {
    assert.ok(READ_ONLY_BRAIN_TOOLS.includes(table.slice('mcp_servers.cairn.tools.'.length)), table);
    assert.deepEqual(value, { approval_mode: 'approve' });
  }
  assert.deepEqual(tables['mcp_servers.cairn'], { command: '/opt/n o/node', args: ['/opt/c/cairn.mjs', 'mcp', 'serve'], env_vars: ['CAIRN_BRAIN', 'CAIRN_HOME'] });
  assert.equal(tables['hooks.SessionStart.hooks'].command, '"/opt/n o/node" "/opt/c/cairn.mjs" hook session-start --harness codex');
  assert.equal(tables['hooks.PostToolUse.hooks'].command, '"/opt/n o/node" "/opt/c/cairn.mjs" hook post-edit --harness codex');
  assert.equal(tables['hooks.PostToolUse'].matcher, '^apply_patch$', 'the hook follows edits only');
  const unsafe = readOwnToml(installed(await render(user, { launcher: { node: '/opt/$(x)/node', cli: '/c.mjs', platform: 'linux' } }), user).get('.codex/cairn.config.toml').content);
  assert.equal('hooks.SessionStart' in unsafe, false, 'a path the shell would expand leaves the hook out');
});

test('codex: a skill kept for the person is hidden from the model the way Codex understands', async (t) => {
  const files = installed(await render(place(t)), '');
  const all = [...files.values()].filter(({ path }) => /\.agents/.test(path) && !/\.cairn/.test(path));
  for (const { path, content } of all.filter(({ path: file }) => file.endsWith('SKILL.md'))) {
    const hidden = all.find((entry) => entry.path === join(path, '..', 'agents', 'openai.yaml'));
    assert.equal(!!hidden, /^disable-model-invocation: true$/m.test(content), path);
    if (hidden) assert.match(hidden.content, /policy:\n {2}allow_implicit_invocation: false\n$/);
  }
});

test('codex: the limits of a role are said in its instructions', () => {
  const planner = codexRoleNote({ name: 'planner', tools: ['read', 'search'] }, { servers: new Set() });
  assert.match(planner, /You may read files, search\./);
  assert.match(planner, /Do not create, change or delete any file\./);
  assert.doesNotMatch(codexRoleNote({ name: 'developer', tools: ['read', 'edit'] }, { servers: new Set() }), /Do not create/);
});

test('codex: install, verify, drift and uninstall leave the user\'s own files as they were', async (t) => {
  const user = place(t);
  const home = join(user, '.cairn');
  const codex = join(user, '.codex');
  mkdirSync(codex);
  const config = '# mine\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "y"\n';
  writeFileSync(join(codex, 'config.toml'), config);
  writeFileSync(join(codex, 'AGENTS.md'), '# My own rules\n');
  await runInstall({ home, adapters: [codexAdapter], apply: true });
  assert.equal(readFileSync(join(codex, 'config.toml'), 'utf8'), config, 'config.toml is never written');
  assert.match(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), /^# My own rules\n<!-- cairn:begin cairn-instructions -->/);
  const checks = () => Object.fromEntries(verifyInstall({ home, tool: 'codex' }).tools[0].checks.map(({ check, status }) => [check, status]));
  assert.deepEqual([...new Set(Object.values(checks()))], ['ok'], JSON.stringify(checks()));
  const status = mcpStatus({ root: home, packs: new Set(['core', 'dev', 'brain-skill']), harnesses: ['codex'], env: {} });
  assert.equal(status.servers.find(({ server }) => server === 'cairn').status.codex, 'configured');

  rmSync(join(codex, 'agents', 'cairn-qa.toml'));
  assert.equal(checks().agents, 'fail');
  await runInstall({ home, adapters: [codexAdapter], apply: true });
  assert.equal(checks().agents, 'ok');

  await runUninstall({ home, apply: true });
  assert.equal(readFileSync(join(codex, 'config.toml'), 'utf8'), config);
  assert.equal(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), '# My own rules\n');
  assert.equal(existsSync(join(codex, 'cairn.config.toml')), false);
  assert.equal(existsSync(join(codex, 'agents', 'cairn-planner.toml')), false);
  assert.equal(existsSync(join(user, '.agents', 'skills', 'review', 'SKILL.md')), false);
});

test('copilot: specialists get your rules, and a session starts with the summary of the brain', async (t) => {
  const user = place(t);
  const files = installed(await copilotAdapter.render({ home: join(user, '.cairn'), launcher: { node: "C:/it's/node.exe", cli: 'C:/c/cairn.mjs' } }), user);
  assert.match(files.get('.copilot/agents/planner.agent.md').content, /^include-custom-instructions: true$/m);
  assert.doesNotMatch(files.get('.copilot/agents/coordinator.agent.md').content, /include-custom-instructions/);
  const { sessionStart: [hook], postToolUse: [after] } = JSON.parse(files.get('.copilot/hooks/cairn.json').content).hooks;
  assert.match(after.bash, /hook post-edit --harness copilot$/);
  for (const [name, follows] of [['create', true], ['edit', true], ['apply_patch', true], ['view', false], ['bash', false]]) assert.equal(new RegExp(after.matcher).test(name), follows, name);
  assert.equal(hook.bash, '"C:/it\'s/node.exe" "C:/c/cairn.mjs" hook session-start --harness copilot');
  assert.equal(hook.powershell, "& 'C:/it''s/node.exe' 'C:/c/cairn.mjs' hook session-start --harness copilot");
  assert.equal(shellCommand(cairnLauncher({ node: 'C:/a\u2019b/node', cli: '/c' }), ['hook'], { shell: 'powershell' }), null, 'PowerShell takes a curly quote as a quote');
});

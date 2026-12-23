import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { INSTALL_ADAPTERS } from '../adapters/index.mjs';
import { pluginDirectory } from '../adapters/claude-code/index.mjs';
import { runInstall } from '../core/install/install.mjs';
import { frontmatter, verifyInstall } from '../core/verify/verify.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const adapters = [...INSTALL_ADAPTERS];

// A fake home with every tool installed, and a PATH whose only entry holds a `cairn` command.
async function installed(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-verify-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['.copilot', '.kiro', '.claude', join('AppData', 'Roaming', 'Code', 'User')]) mkdirSync(join(root, folder), { recursive: true });
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'cairn'), '#!/bin/sh\n');
  writeFileSync(join(bin, 'cairn.cmd'), '@echo off\r\n');
  const home = join(root, '.cairn');
  await runInstall({ home, adapters, apply: true });
  const env = { PATH: bin, PATHEXT: '.CMD' };
  return { root, home, env, verify: (options = {}) => verifyInstall({ home, env, ...options }) };
}

// Kiro's `cairn` MCP entry as a bare command, whatever this platform installed (Node and the CLI file on Windows).
function bareKiroEntry(root) {
  const file = join(root, '.kiro', 'settings', 'mcp.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.mcpServers.cairn = { ...config.mcpServers.cairn, command: 'cairn', args: ['mcp', 'serve'] };
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

const tool = (result, id) => result.tools.find((entry) => entry.id === id);
const row = (result, id, check) => tool(result, id).checks.find((entry) => entry.check === check);

test('verify: a fresh install is ok for every tool, with one row per check', async (t) => {
  const { verify } = await installed(t);
  const result = verify();
  assert.equal(result.status, 'ok', JSON.stringify(result.tools.flatMap(({ checks }) => checks).filter(({ status }) => status !== 'ok'), null, 2));
  assert.equal(result.ok, true);
  assert.deepEqual(result.tools.map(({ id, installed: present }) => [id, present]), [['copilot', true], ['vscode', true], ['kiro', true], ['claude-code', true], ['codex', false]]);
  for (const entry of result.tools.filter(({ installed: present }) => present)) {
    const hooks = ['copilot', 'kiro', 'claude-code'].includes(entry.id) ? ['hooks'] : [];
    assert.deepEqual(entry.checks.map(({ check }) => check).filter((check) => check !== 'shared'), ['agents', 'stale-agents', 'dispatch', 'mcp', ...hooks, 'models', 'drift']);
  }
  assert.equal(result.summary.fail, 0);
});

test('verify copilot: a missing agent, a coordinator roster that drifted and a left-over agent are reported', async (t) => {
  const { root, verify } = await installed(t);
  const agents = join(root, '.copilot', 'agents');
  unlinkSync(join(agents, 'qa.agent.md'));
  const coordinator = join(agents, 'coordinator.agent.md');
  writeFileSync(coordinator, readFileSync(coordinator, 'utf8').replace(/^- researcher:.*\n/m, ''));
  writeFileSync(join(agents, 'old-role.agent.md'), '---\nname: old-role\n---\n\n<!-- cairn:managed-file -->\n');
  writeFileSync(join(agents, 'mine.agent.md'), '---\nname: mine\n---\n');
  const result = verify({ tool: 'copilot' });
  assert.equal(result.ok, false);
  assert.equal(row(result, 'copilot', 'agents').status, 'fail');
  assert.match(row(result, 'copilot', 'agents').items.join('\n'), /qa: missing/);
  assert.equal(row(result, 'copilot', 'agents').fix, 'cairn install --apply');
  const dispatch = row(result, 'copilot', 'dispatch');
  assert.equal(dispatch.status, 'fail');
  assert.match(dispatch.items.join('\n'), /researcher: in the roster, not in its ## Team list/);
  assert.match(dispatch.items.join('\n'), /qa: dispatchable, but its agent file is missing/);
  const stale = row(result, 'copilot', 'stale-agents');
  assert.equal(stale.status, 'warn');
  assert.deepEqual(stale.items, [join(agents, 'old-role.agent.md')], 'a file without the Cairn marker is the user\'s');
  assert.equal(row(result, 'copilot', 'drift').status, 'fail');
});

test('verify vscode: it checks the ~/.copilot files VS Code reads, including the MCP server', async (t) => {
  const { root, verify } = await installed(t);
  const config = join(root, '.copilot', 'mcp-config.json');
  writeFileSync(config, `${JSON.stringify({ mcpServers: { other: { command: 'other' } } }, null, 2)}\n`);
  const result = verify();
  for (const id of ['copilot', 'vscode']) {
    assert.equal(row(result, id, 'mcp').status, 'fail', id);
    assert.match(row(result, id, 'mcp').items[0], /cairn: no entry/);
  }
  assert.equal(row(result, 'vscode', 'shared').status, 'ok');
  assert.equal(row(result, 'kiro', 'mcp').status, 'ok');
});

test('verify kiro: an unparseable agent and a coordinator that cannot start a role fail; cairn off PATH warns', async (t) => {
  const { root, home, verify } = await installed(t);
  const agents = join(root, '.kiro', 'agents');
  writeFileSync(join(agents, 'cairn-developer.json'), '{ not json');
  const coordinator = join(agents, 'cairn-coordinator.json');
  const value = JSON.parse(readFileSync(coordinator, 'utf8'));
  value.tools = value.tools.filter((entry) => entry !== 'subagent/cairn-planner');
  writeFileSync(coordinator, `${JSON.stringify(value, null, 2)}\n`);
  const result = verify({ tool: 'kiro' });
  assert.match(row(result, 'kiro', 'agents').items.join('\n'), /developer: cannot be read/);
  assert.match(row(result, 'kiro', 'dispatch').items.join('\n'), /cairn-planner: in the roster, not in its subagent\/<name> tools/);
  bareKiroEntry(root);
  const offPath = verifyInstall({ home, tool: 'kiro', env: { PATH: join(root, 'nowhere') } });
  assert.equal(row(offPath, 'kiro', 'mcp').status, 'warn');
  assert.match(row(offPath, 'kiro', 'mcp').items[0], /"cairn" is not on this PATH/);
});

test('verify claude-code: dispatch list, MCP command path and models follow the roster, the launcher and the tiers', async (t) => {
  const { root, home, verify } = await installed(t);
  const plugin = join(root, '.claude', 'skills', 'cairn');
  const coordinator = join(plugin, 'agents', 'coordinator.md');
  writeFileSync(coordinator, readFileSync(coordinator, 'utf8').replace('Agent(cairn:brain-keeper, ', 'Agent(cairn:brain-keeper, cairn:intruder, '));
  const manifest = join(plugin, '.claude-plugin', 'plugin.json');
  const plugged = JSON.parse(readFileSync(manifest, 'utf8'));
  plugged.mcpServers.cairn.command = join(root, 'missing', 'node.exe');
  writeFileSync(manifest, `${JSON.stringify(plugged, null, 2)}\n`);
  // The tiers change after install: agents now render on another model than the files say.
  writeFileSync(join(home, 'config.json'), `${JSON.stringify({ models: { modelMappings: { 'claude-code': { standard: 'opus', deep: 'opus', light: 'opus' } } } }, null, 2)}\n`);
  const result = verify({ tool: 'claude-code' });
  assert.deepEqual(result.tools.map(({ id }) => id), ['claude-code']);
  assert.match(row(result, 'claude-code', 'dispatch').items.join('\n'), /cairn:intruder: in its Agent\(\.\.\.\) tool, not in the roster/);
  assert.equal(row(result, 'claude-code', 'mcp').status, 'fail');
  assert.match(row(result, 'claude-code', 'mcp').items.join('\n'), /node\.exe does not exist/);
  const models = row(result, 'claude-code', 'models');
  assert.equal(models.status, 'warn');
  assert.match(models.items.join('\n'), /renders "sonnet", its tier standard resolves to "opus"/);
  assert.equal(row(result, 'claude-code', 'drift').status, 'warn', 'edited files are drift');
});

test('cairn verify CLI: exit 1 on fail, --json, a named tool that is not installed fails, doctor shows the summary', async (t) => {
  const { root, home, env } = await installed(t);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  const ok = run('verify', '--home', home, '--json');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).status, 'ok');
  const text = run('verify', 'kiro', '--home', home);
  assert.match(text.stdout, /^Kiro \(kiro\): ok\n {2}ok {4}agents/);
  assert.match(text.stdout, /\d+ ok, 0 warn, 0 fail\.$/m);
  assert.equal(run('verify', 'emacs', '--home', home).status, 1);
  assert.equal(run('verify', '--bogus', '--home', home).status, 1);
  const doctor = JSON.parse(run('doctor', '--json', '--home', home).stdout);
  assert.equal(doctor.verify.status, 'ok');
  assert.deepEqual(doctor.verify.tools.map(({ id }) => id), ['copilot', 'vscode', 'kiro', 'claude-code']);
  assert.match(run('doctor', '--home', home).stdout, /Verify \(cairn verify for details\): copilot ok, vscode ok, kiro ok, claude-code ok/);
  unlinkSync(join(root, '.kiro', 'steering', 'cairn.md'));
  const failed = run('verify', '--home', home);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /fail {2}drift/);
  assert.match(failed.stdout, /fix: cairn install --apply/);

  const empty = mkdtempSync(join(tmpdir(), 'cairn-verify-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const none = run('verify', '--home', join(empty, '.cairn'), '--json');
  assert.equal(none.status, 0);
  assert.equal(JSON.parse(none.stdout).installed, false);
  assert.equal(run('verify', 'copilot', '--home', join(empty, '.cairn')).status, 1);
});

test('frontmatter parses JSON-quoted values and refuses a file without front matter', () => {
  assert.deepEqual(frontmatter('---\r\nname: qa\r\nmodel: "sonnet"\r\ntools: [read, search]\r\n---\r\n\nbody'), { name: 'qa', model: 'sonnet', tools: '[read, search]' });
  assert.equal(frontmatter('# no front matter'), null);
});

test('verify kiro on Windows: a cairn entry that only finds the .cmd shim warns, a Node entry is ok', async (t) => {
  const { home, env, root } = await installed(t);
  const windowsOnly = join(root, 'winbin');
  mkdirSync(windowsOnly);
  writeFileSync(join(windowsOnly, 'cairn.cmd'), '@echo off\r\n');
  bareKiroEntry(root);
  const shim = verifyInstall({ home, tool: 'kiro', env: { PATH: windowsOnly, PATHEXT: '.EXE;.cmd' }, platform: 'win32' });
  assert.equal(row(shim, 'kiro', 'mcp').status, 'warn');
  assert.match(row(shim, 'kiro', 'mcp').items.join('\n'), /\.cmd shim here, which Kiro cannot start without a shell/);
  assert.match(row(shim, 'kiro', 'mcp').fix, /cairn install --apply/);
  const file = join(root, '.kiro', 'settings', 'mcp.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.mcpServers.cairn = { ...config.mcpServers.cairn, command: process.execPath, args: [cli, 'mcp', 'serve'] };
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  assert.equal(row(verifyInstall({ home, tool: 'kiro', env, platform: 'win32' }), 'kiro', 'mcp').status, 'ok');
});

test('verify hooks: a bare cairn, a missing program or a missing hook file fails (Kiro, Claude Code)', async (t) => {
  const { root, home, verify } = await installed(t);
  assert.equal(row(verify(), 'kiro', 'hooks').status, 'ok');
  assert.equal(row(verify(), 'claude-code', 'hooks').status, 'ok');
  const kiroFile = join(root, '.kiro', 'hooks', 'cairn.json');
  const kiro = JSON.parse(readFileSync(kiroFile, 'utf8'));
  kiro.hooks[0].action.command = 'cairn hook session-start --harness kiro';
  kiro.hooks[1].action.command = '"/no/such/node" "/no/such/cairn.mjs" hook session-start';
  writeFileSync(kiroFile, `\uFEFF${JSON.stringify(kiro)}`);
  const failed = row(verify(), 'kiro', 'hooks');
  assert.equal(failed.status, 'fail');
  assert.match(failed.items.join('\n'), /bare "cairn"/);
  assert.match(failed.items.join('\n'), /program \/no\/such\/node does not exist/);
  unlinkSync(kiroFile);
  assert.equal(row(verify(), 'kiro', 'hooks').status, 'fail');
  const plugin = join(pluginDirectory(home), '.claude-plugin', 'plugin.json');
  const pluginFile = JSON.parse(readFileSync(plugin, 'utf8'));
  const [event] = Object.keys(pluginFile.hooks);
  pluginFile.hooks[event][0].hooks[0].command = 'cairn hook session-start';
  writeFileSync(plugin, JSON.stringify(pluginFile));
  assert.equal(row(verify(), 'claude-code', 'hooks').status, 'fail');
});

test('verify: a backup copy of a Cairn agent left in the agents folder is reported as left over', async (t) => {
  const { root, verify } = await installed(t);
  writeFileSync(join(root, '.kiro', 'agents', 'coordinator.json.bak.1765890000'), '{"name":"coordinator"}');
  const stale = row(verify(), 'kiro', 'stale-agents');
  assert.equal(stale.status, 'warn');
  assert.match(stale.items.join('\n'), /coordinator\.json\.bak\.1765890000/);
});

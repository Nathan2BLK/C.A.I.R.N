import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { rollback, runInstall } from '../core/install/install.mjs';

const adapters = [copilotAdapter, kiroAdapter];
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function temporary(testName) {
  return mkdtempSync(join(tmpdir(), `cairn-${testName}-`));
}

function snapshot(root) {
  const result = {};
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else result[path.slice(root.length + 1)] = readFileSync(path);
    }
  }
  if (existsSync(root)) visit(root);
  return result;
}

test('adapter rendering is deterministic and has per-tool manifests', async (t) => {
  const root = temporary('adapter-determinism');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const first = await runInstall({ home, adapters });
  const second = await runInstall({ home, adapters });
  assert.deepEqual(first.changed, second.changed);
  await runInstall({ home, adapters, apply: true });
  for (const adapter of adapters) {
    const manifest = JSON.parse(readFileSync(join(home, 'rendered', adapter.id, 'manifest.json'), 'utf8'));
    assert.equal(manifest.adapter, adapter.id);
    assert.ok(manifest.files.length >= 10 || adapter.id === 'copilot');
  }
  const renderedCopilotMcp = JSON.parse(readFileSync(join(home, 'rendered', 'copilot', 'mcp-config.json'), 'utf8'));
  assert.equal(renderedCopilotMcp.mcpServers.cairn.command, 'cairn');
  const renderedKiroMcp = JSON.parse(readFileSync(join(home, 'rendered', 'kiro', 'settings', 'mcp.json'), 'utf8'));
  assert.deepEqual(renderedKiroMcp.mcpServers.cairn.args, ['mcp', 'serve']);
});

test('install preserves user content outside marked instructions', async (t) => {
  const root = temporary('adapter-block');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const instructions = join(root, '.copilot', 'copilot-instructions.md');
  mkdirSync(join(root, '.copilot'), { recursive: true });
  writeFileSync(instructions, 'user-before\n');
  await runInstall({ home, adapters, apply: true });
  const installed = readFileSync(instructions, 'utf8');
  assert.match(installed, /^user-before\n<!-- cairn:begin cairn-instructions -->/);
  writeFileSync(instructions, installed.replace('user-before', 'user-edited'));
  await runInstall({ home, adapters, apply: true });
  assert.match(readFileSync(instructions, 'utf8'), /^user-edited\n/);
});

test('install preserves a pre-existing unowned agent file', async (t) => {
  const root = temporary('adapter-ownership');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const developer = join(root, '.copilot', 'agents', 'developer.agent.md');
  mkdirSync(join(root, '.copilot', 'agents'), { recursive: true });
  writeFileSync(developer, '# My developer\n\nUser-managed content.\n');

  const result = await runInstall({ home, adapters, apply: true });
  assert.equal(readFileSync(developer, 'utf8'), '# My developer\n\nUser-managed content.\n');
  assert.ok(result.skipped.some((entry) => entry.path === developer && entry.action === 'conflict'));
});

test('install is idempotent and rollback restores byte-exact user files', async (t) => {
  const root = temporary('adapter-rollback');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const copilotMcp = join(root, '.copilot', 'mcp-config.json');
  mkdirSync(join(root, '.copilot'), { recursive: true });
  writeFileSync(copilotMcp, '{"mcpServers":{"other":{"command":"other"}}}\r\n');
  const before = snapshot(join(root, '.copilot'));
  const applied = await runInstall({ home, adapters, apply: true });
  assert.equal((await runInstall({ home, adapters, apply: true })).changed.length, 0);
  rollback({ home, to: applied.backup });
  assert.deepEqual(snapshot(join(root, '.copilot')), before);
});

test('install writes only under the selected user home and merges valid MCP JSON', async (t) => {
  const work = temporary('adapter-footprint');
  const selectedHome = join(work, 'selected');
  const repository = join(work, 'repository');
  t.after(() => rmSync(work, { recursive: true, force: true }));
  mkdirSync(join(repository, '.git'), { recursive: true });
  writeFileSync(join(repository, 'tracked.txt'), 'unchanged\n');
  mkdirSync(join(selectedHome, '.copilot'), { recursive: true });
  mkdirSync(join(selectedHome, '.kiro', 'settings'), { recursive: true });
  writeFileSync(join(selectedHome, '.copilot', 'mcp-config.json'), '{"mcpServers":{"existing":{"command":"keep"}}}\n');
  writeFileSync(join(selectedHome, '.kiro', 'settings', 'mcp.json'), '{"mcpServers":{}}\n');
  const workBefore = snapshot(repository);

  await runInstall({ home: selectedHome, adapters, apply: true });

  assert.deepEqual(snapshot(repository), workBefore);
  const copilot = JSON.parse(readFileSync(join(selectedHome, '.copilot', 'mcp-config.json'), 'utf8'));
  assert.deepEqual(copilot.mcpServers.cairn, { type: 'stdio', command: 'cairn', args: ['mcp', 'serve'] });
  assert.deepEqual(copilot.mcpServers.existing, { command: 'keep' });
  const kiro = JSON.parse(readFileSync(join(selectedHome, '.kiro', 'settings', 'mcp.json'), 'utf8'));
  assert.deepEqual(kiro.mcpServers.cairn, { command: 'cairn', args: ['mcp', 'serve'] });
  assert.equal(existsSync(join(selectedHome, 'rendered', 'copilot', 'manifest.json')), true);
  assert.equal(existsSync(join(selectedHome, 'rendered', 'kiro', 'manifest.json')), true);
});

test('CLI install previews and applies both adapters only under --home', (t) => {
  const root = temporary('adapter-cli');
  const home = join(root, 'home');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preview = spawnSync(process.execPath, [cli, 'install', '--dry-run', '--home', home], { encoding: 'utf8' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(existsSync(home), false);
  const apply = spawnSync(process.execPath, [cli, 'install', '--apply', '--home', home], { encoding: 'utf8' });
  assert.equal(apply.status, 0, apply.stderr);
  assert.equal(existsSync(join(home, '.copilot', 'agents', 'coordinator.agent.md')), true);
  assert.equal(existsSync(join(home, '.kiro', 'steering', 'cairn.md')), true);
});

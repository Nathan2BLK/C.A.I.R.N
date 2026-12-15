import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { INSTALL_ADAPTERS } from '../adapters/index.mjs';
import { rollback, runInstall } from '../core/install/install.mjs';
import { runUninstall } from '../core/install/uninstall.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const adapters = [...INSTALL_ADAPTERS];

// Every file (with its bytes) and every folder under the fake home, except the install backups.
function snapshot(root) {
  const result = {};
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const key = relative(root, path).split(sep).join('/');
      if (key === '.cairn/backups') continue;
      if (entry.isDirectory()) { result[`${key}/`] = 'dir'; visit(path); } else result[key] = readFileSync(path).toString('base64');
    }
  };
  visit(root);
  return result;
}

// A fake user home with the four tools present and content of the user's own next to Cairn's places.
function fakeHome(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-uninstall-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.copilot', 'agents'), { recursive: true });
  mkdirSync(join(root, '.kiro', 'settings'), { recursive: true });
  mkdirSync(join(root, '.claude', 'skills', 'mine'), { recursive: true });
  mkdirSync(join(root, 'AppData', 'Roaming', 'Code', 'User'), { recursive: true });
  mkdirSync(join(root, 'brain', 'notes'), { recursive: true });
  writeFileSync(join(root, '.copilot', 'copilot-instructions.md'), 'My own rules.\n');
  writeFileSync(join(root, '.copilot', 'agents', 'mine.agent.md'), '# Mine\n');
  writeFileSync(join(root, '.copilot', 'mcp-config.json'), `${JSON.stringify({ mcpServers: { other: { command: 'other' } } }, null, 2)}\n`);
  writeFileSync(join(root, '.kiro', 'settings', 'mcp.json'), `${JSON.stringify({ mcpServers: { keep: { command: 'keep' } }, theme: 'dark' }, null, 2)}\n`);
  writeFileSync(join(root, '.claude', 'skills', 'mine', 'SKILL.md'), '# My skill\n');
  writeFileSync(join(root, 'brain', 'notes', 'idea.md'), '# Idea\n');
  mkdirSync(join(root, '.cairn'), { recursive: true });
  writeFileSync(join(root, '.cairn', 'config.json'), `${JSON.stringify({ vault: join(root, 'brain') }, null, 2)}\n`);
  return { root, home: join(root, '.cairn') };
}

test('uninstall after install leaves the fake home as it was before install (except backups)', async (t) => {
  const { root, home } = fakeHome(t);
  const before = snapshot(root);
  await runInstall({ home, adapters, apply: true });
  assert.ok(existsSync(join(root, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json')));
  const installed = snapshot(root);

  const preview = runUninstall({ home });
  assert.equal(preview.dryRun, true);
  assert.deepEqual(snapshot(root), installed, 'a dry run changes nothing');
  assert.deepEqual(preview.tools, ['claude-code', 'copilot', 'kiro', 'vscode']);
  const kinds = new Set(preview.remove.map(({ tool, kind }) => `${tool}:${kind}`));
  for (const expected of ['copilot:file', 'copilot:block', 'copilot:mcp entry', 'kiro:mcp entry', 'kiro:file', 'claude-code:file', 'vscode:file', 'install:state']) {
    assert.ok(kinds.has(expected), `dry run lists ${expected}`);
  }
  assert.ok(preview.folders.includes(join(root, '.claude', 'skills', 'cairn')), 'the plugin folder goes');
  assert.deepEqual(preview.keep, []);
  assert.ok(preview.never.some((line) => /config\.json/.test(line)));

  const result = runUninstall({ home, apply: true });
  assert.equal(result.applied, true);
  assert.match(result.backup, /^\d{14}/);
  assert.deepEqual(snapshot(root), before, 'everything install wrote is gone, everything else is as it was');
  assert.ok(existsSync(join(home, 'backups', result.backup, 'manifest.json')));

  const again = runUninstall({ home, apply: true });
  assert.equal(again.installed, false);
  assert.equal(again.backup, null);
});

test('uninstall keeps a file edited after install unless --force, and says why', async (t) => {
  const { root, home } = fakeHome(t);
  await runInstall({ home, adapters, apply: true });
  const agent = join(root, '.copilot', 'agents', 'qa.agent.md');
  writeFileSync(agent, `${readFileSync(agent, 'utf8')}\nMy note.\n`);
  const instructions = join(root, '.copilot', 'copilot-instructions.md');
  writeFileSync(instructions, readFileSync(instructions, 'utf8').replace(/(cairn:begin cairn-instructions -->\n)/, '$1Edited inside.\n'));

  const result = runUninstall({ home, apply: true });
  assert.deepEqual(result.keep.map(({ path, kind }) => [path, kind]).sort(), [[instructions, 'block'], [agent, 'file']].sort());
  assert.ok(result.keep.every(({ reason }) => /edited after install/.test(reason) && /--force/.test(reason)));
  assert.match(readFileSync(agent, 'utf8'), /My note\./);
  assert.match(readFileSync(instructions, 'utf8'), /Edited inside\./);
  assert.equal(existsSync(join(root, '.copilot', 'agents', 'developer.agent.md')), false);
  // The manifest keeps what stays installed, so a later uninstall still knows about it.
  const manifest = JSON.parse(readFileSync(join(home, 'rendered', 'install', 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.files.map(({ path }) => path).sort(), [instructions, agent].sort());

  const forced = runUninstall({ home, apply: true, force: true });
  assert.deepEqual(forced.keep, []);
  assert.ok(forced.removed.some(({ path, note }) => path === agent && /--force/.test(note)));
  assert.equal(existsSync(agent), false);
  assert.equal(readFileSync(instructions, 'utf8'), 'My own rules.\n');
  assert.equal(existsSync(join(home, 'rendered', 'install', 'manifest.json')), false);
});

test('cairn rollback after uninstall restores the install byte for byte', async (t) => {
  const { root, home } = fakeHome(t);
  await runInstall({ home, adapters, apply: true });
  const installed = snapshot(root);
  const result = runUninstall({ home, apply: true });
  rollback({ home, to: result.backup });
  // Folders uninstall removed come back with the files; nothing else differs.
  assert.deepEqual(snapshot(root), installed);
  assert.equal((await runInstall({ home, adapters })).changed.length, 0, 'install sees nothing to do');
});

test('uninstall --tool removes one tool and leaves the others installed', async (t) => {
  const { root, home } = fakeHome(t);
  await runInstall({ home, adapters, apply: true });
  const result = runUninstall({ home, tool: 'kiro', apply: true });
  assert.ok(result.removed.length > 0);
  assert.ok(result.removed.every(({ tool }) => tool === 'kiro' || tool === 'install'));
  assert.equal(existsSync(join(root, '.kiro', 'steering', 'cairn.md')), false);
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.kiro', 'settings', 'mcp.json'), 'utf8')), { mcpServers: { keep: { command: 'keep' } }, theme: 'dark' });
  assert.ok(existsSync(join(root, '.copilot', 'agents', 'coordinator.agent.md')));
  assert.ok(existsSync(join(root, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json')));
  assert.ok(existsSync(join(home, 'packs.lock.json')), 'the pack lock stays while other tools are installed');
  const manifest = JSON.parse(readFileSync(join(home, 'rendered', 'install', 'manifest.json'), 'utf8'));
  assert.ok(manifest.files.length > 0 && manifest.files.every(({ adapter }) => adapter !== 'kiro'));
});

test('cairn uninstall CLI: dry run by default, --json, unknown options and tools refused', async (t) => {
  const { root, home } = fakeHome(t);
  await runInstall({ home, adapters, apply: true });
  const installed = snapshot(root);
  const dry = spawnSync(process.execPath, [cli, 'uninstall', '--home', home, '--json'], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  const report = JSON.parse(dry.stdout);
  assert.equal(report.dryRun, true);
  assert.ok(report.remove.length > 0);
  assert.deepEqual(snapshot(root), installed);
  const text = spawnSync(process.execPath, [cli, 'uninstall', '--home', home], { encoding: 'utf8' });
  assert.match(text.stdout, /^Dry run: cairn uninstall --apply would remove \d+ item\(s\)/);
  assert.match(text.stdout, /Never touched: brains/);
  for (const args of [['--tool', 'emacs'], ['--apply', '--dry-run'], ['--bogus']]) {
    const refused = spawnSync(process.execPath, [cli, 'uninstall', '--home', home, ...args], { encoding: 'utf8' });
    assert.equal(refused.status, 1, args.join(' '));
  }
  const applied = spawnSync(process.execPath, [cli, 'uninstall', '--apply', '--home', home], { encoding: 'utf8' });
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /^Removed \d+ item\(s\)\. Backup: \S+ \(cairn rollback restores it\)\./);
});

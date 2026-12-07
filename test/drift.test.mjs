import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { vscodeAdapter } from '../adapters/vscode/index.mjs';
import { checkDrift } from '../core/install/drift.mjs';
import { runInstall } from '../core/install/install.mjs';

const adapters = [copilotAdapter, vscodeAdapter, kiroAdapter];
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

test('drift detection reports ok, modified and missing; doctor warns without failing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-drift-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  await runInstall({ home, adapters, apply: true });

  assert.equal(checkDrift({ home }).drifted.length, 0);
  const doctor = () => spawnSync(process.execPath, [cli, 'doctor', '--json', '--home', home], { encoding: 'utf8' });
  assert.equal(JSON.parse(doctor().stdout).drift.count, 0);

  const files = checkDrift({ home }).files;
  const agent = files.find(({ operation }) => operation === 'file');
  const mcp = files.find(({ operation }) => operation === 'mcp');
  const other = files.find(({ operation, path }) => operation === 'file' && path !== agent.path);

  writeFileSync(agent.path, `${readFileSync(agent.path, 'utf8')}\nuser edit\n`);
  rmSync(other.path);
  writeFileSync(mcp.path, '{"mcpServers":{},"servers":{}}\n');

  const status = (path, name) => checkDrift({ home }).files.find((file) => file.path === path && (!name || file.name === name)).status;
  assert.equal(status(agent.path, agent.name), 'modified');
  assert.equal(status(other.path, other.name), 'missing');
  assert.equal(status(mcp.path, mcp.name), 'missing');

  const preview = await runInstall({ home, adapters });
  assert.match(preview.changed.find(({ path }) => path === agent.path).note, /modified since install/);

  const result = doctor();
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.ok(report.drift.count >= 3);
  assert.ok(report.drift.files.some(({ path, status: s }) => path === agent.path && s === 'modified'));

  const text = spawnSync(process.execPath, [cli, 'doctor', '--home', home], { encoding: 'utf8' });
  assert.equal(text.status, 0);
  assert.match(text.stdout, /Drift/);
});

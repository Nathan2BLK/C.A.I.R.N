import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repository = fileURLToPath(new URL('..', import.meta.url));
const cairnCli = join(repository, 'cli', 'bin', 'cairn.mjs');
const brainCli = join(repository, 'cli', 'bin', 'brain.mjs');
const fixture = fileURLToPath(new URL('./fixtures/vault-retrieval', import.meta.url));

function hashTree(root) {
  const hash = createHash('sha256');
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(directory, entry.name);
      const name = relative(root, path).replaceAll('\\', '/');
      if (entry.isDirectory()) {
        hash.update(`directory\0${name}\0`);
        visit(path);
      } else if (entry.isFile()) {
        hash.update(`file\0${name}\0`);
        hash.update(readFileSync(path));
      } else {
        const target = lstatSync(path);
        hash.update(`other\0${name}\0${target.mode}\0`);
      }
    }
  }
  if (existsSync(root)) visit(root);
  return hash.digest('hex');
}

function realHomeMtimes() {
  const home = homedir();
  const appData = process.env.APPDATA;
  const paths = [
    join(home, '.cairn'),
    join(home, '.copilot'),
    join(home, '.kiro'),
    ...(appData ? [join(appData, 'Code', 'User', 'mcp.json')] : []),
  ];
  return paths.map((path) => [path, existsSync(path) ? statSync(path, { bigint: true }).mtimeNs : null]);
}

function parseRun(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function childEnv(home, vault) {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    CAIRN_HOME: join(home, '.cairn'),
    CAIRN_BRAIN: vault,
    CAIRN_BRAIN_FORCE_JSON: '1',
  };
}

function run(command, args, env) {
  return spawnSync(process.execPath, [command, ...args], {
    cwd: repository,
    encoding: 'utf8',
    env,
  });
}

function startMcp(vault, env) {
  const child = spawn(process.execPath, [cairnCli, 'mcp', 'serve', '--vault', vault], {
    cwd: repository,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiters = new Map();
  const messages = [];
  let buffer = '';
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    while (buffer.includes('\n')) {
      const lineEnd = buffer.indexOf('\n');
      const line = buffer.slice(0, lineEnd).trim();
      buffer = buffer.slice(lineEnd + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter(message);
      } else messages.push(message);
    }
  });
  return {
    stderr: () => stderr,
    send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    response(id) {
      const found = messages.findIndex((message) => message.id === id);
      if (found >= 0) return Promise.resolve(messages.splice(found, 1)[0]);
      return new Promise((resolveResponse, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`Timed out waiting for MCP response ${id}; stderr: ${stderr}`));
        }, 3_000);
        waiters.set(id, (message) => {
          clearTimeout(timer);
          resolveResponse(message);
        });
      });
    },
    async close() {
      child.stdin.end();
      if (child.exitCode !== null) return;
      await new Promise((resolveClose) => child.once('exit', resolveClose));
    },
  };
}

function inside(root, path) {
  const relation = relative(resolve(root), resolve(path));
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..');
}

test('clean profile end-to-end install stays isolated and rolls back exactly', async (t) => {
  const realHomeBefore = realHomeMtimes();
  const temporary = mkdtempSync(join(tmpdir(), 'cairn clean profile e2e '));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const home = join(temporary, 'Profile With Spaces');
  const cairnHome = join(home, '.cairn');
  const vault = join(home, 'Fixture Vault With Spaces');
  mkdirSync(home, { recursive: true });
  cpSync(fixture, vault, { recursive: true });
  const env = childEnv(home, vault);

  const copilotConfig = join(home, '.copilot', 'mcp-config.json');
  const kiroConfig = join(home, '.kiro', 'settings', 'mcp.json');
  const vscodeConfig = join(home, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json');
  mkdirSync(join(home, '.copilot', 'agents'), { recursive: true });
  mkdirSync(join(home, '.kiro', 'settings'), { recursive: true });
  mkdirSync(join(home, 'AppData', 'Roaming', 'Code', 'User'), { recursive: true });
  const developer = join(home, '.copilot', 'agents', 'developer.agent.md');
  writeFileSync(developer, '# Personal developer\n\nDo not replace me.\n');
  writeFileSync(copilotConfig, '{"mcpServers":{"personal-copilot":{"command":"keep"}}}\r\n');
  writeFileSync(kiroConfig, '{"mcpServers":{"personal-kiro":{"command":"keep"}}}\r\n');
  writeFileSync(vscodeConfig, '{"servers":{"personal-vscode":{"command":"keep"}}}\r\n');

  const doctor = parseRun(run(cairnCli, ['doctor', '--json', '--home', cairnHome, '--vault', vault], env));
  assert.equal(doctor.vault.v2, true);

  const index = parseRun(run(brainCli, ['index', '--json'], env));
  assert.equal(index.notes, 3);
  const search = parseRun(run(brainCli, ['search', 'Azure SQL failover DNS', '--json'], env));
  assert.equal(search[0].path, 'Knowledge/SQL failover.md');
  const get = parseRun(run(brainCli, ['get', 'Kubernetes probes', '--json'], env));
  assert.equal(get.title, 'Kubernetes probes');

  const server = startMcp(vault, env);
  try {
    server.send({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } },
    });
    assert.equal((await server.response(1)).result.protocolVersion, '2025-03-26');
    server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    server.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.ok((await server.response(2)).result.tools.some(({ name }) => name === 'brain_search'));
    server.send({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'brain_search', arguments: { query: 'Kubernetes probes', limit: 2 } },
    });
    const result = (await server.response(3)).result;
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.results[0].path, 'Knowledge/Kubernetes probes.md');
  } finally {
    await server.close();
    assert.equal(server.stderr(), '');
  }

  const beforeInstall = hashTree(home);
  const preview = parseRun(run(cairnCli, ['install', '--dry-run', '--home', cairnHome], env));
  assert.ok(preview.changed.length > 0);
  assert.ok(preview.changed.every(({ path }) => inside(home, path)));
  assert.equal(hashTree(home), beforeInstall, 'dry-run wrote to the clean profile');

  const applied = parseRun(run(cairnCli, ['install', '--apply', '--home', cairnHome], env));
  assert.ok(applied.changed.length > 0);
  assert.ok(applied.changed.every((path) => inside(home, path)));
  assert.equal(readFileSync(developer, 'utf8'), '# Personal developer\n\nDo not replace me.\n');
  assert.deepEqual(JSON.parse(readFileSync(copilotConfig, 'utf8')).mcpServers['personal-copilot'], { command: 'keep' });
  assert.deepEqual(JSON.parse(readFileSync(kiroConfig, 'utf8')).mcpServers['personal-kiro'], { command: 'keep' });
  assert.deepEqual(JSON.parse(readFileSync(vscodeConfig, 'utf8')).servers['personal-vscode'], { command: 'keep' });

  const reapplied = parseRun(run(cairnCli, ['install', '--apply', '--home', cairnHome], env));
  assert.deepEqual(reapplied.changed, []);

  parseRun(run(cairnCli, ['rollback', '--home', cairnHome], env));
  assert.equal(hashTree(home), beforeInstall, 'rollback did not restore the byte-identical clean profile');
  const repeated = parseRun(run(cairnCli, ['rollback', '--home', cairnHome], env));
  assert.deepEqual(repeated.restored, []);

  assert.deepEqual(realHomeMtimes(), realHomeBefore, 'the e2e test changed a real home profile path');
});

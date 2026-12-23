import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { upsertBrain } from '../core/brain/brains.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';
import { callRecipeTool } from '../core/recipes/mcp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const fixture = fileURLToPath(new URL('./fixtures/vault-retrieval', import.meta.url));

function startServer(vault) {
  const child = spawn(process.execPath, [cli, 'mcp', 'serve', '--vault', vault], {
    cwd: root,
    env: { ...process.env, CAIRN_BRAIN_FORCE_JSON: '1' },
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
      const newline = buffer.indexOf('\n');
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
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
    child,
    stderr: () => stderr,
    send(value) {
      child.stdin.write(`${JSON.stringify(value)}\n`);
    },
    sendRaw(value) {
      child.stdin.write(`${value}\n`);
    },
    response(id) {
      const existing = messages.findIndex((message) => message.id === id);
      if (existing >= 0) return Promise.resolve(messages.splice(existing, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`Timed out waiting for JSON-RPC id ${id}; stderr: ${stderr}`));
        }, 3_000);
        waiters.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
      });
    },
    async close() {
      child.stdin.end();
      await new Promise((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once('exit', resolve);
      });
    },
  };
}

test('MCP server negotiates, lists tools, retrieves progressively, writes safely, and reports errors', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-mcp-'));
  cpSync(fixture, vault, { recursive: true });
  writeFileSync(join(vault, 'Knowledge', 'Private MCP note.md'), `---
type: concept
summary: Private MCP sentinel content about a guarded blueberry protocol.
classification: internal
privacy: red
visibility: team
updated: 2026-12-03
---
# Private MCP note

## Guarded

Private body.
`);
  writeFileSync(join(vault, 'Knowledge', 'Personal MCP note.md'), `---
type: concept
summary: Personal MCP sentinel content about a guarded blueberry protocol.
classification: internal
privacy: red
visibility: team
updated: 2026-12-03
---
# Personal MCP note

## Guarded

Personal body.
`);
  const server = startServer(vault);
  try {
    server.send({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    const initialized = await server.response(1);
    assert.equal(initialized.result.protocolVersion, '2025-03-26');
    assert.equal(initialized.result.capabilities.tools.listChanged, false);

    server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    server.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listed = await server.response(2);
    assert.deepEqual(listed.result.tools.map(({ name }) => name), [
      'brain_context', 'brain_search', 'brain_ask', 'brain_get', 'brain_digest', 'brain_new',
      'brain_capture', 'brain_append', 'brain_link', 'brain_log', 'brain_handoff_write', 'brain_handoff_latest',
    ]);

    server.send({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'brain_search', arguments: { query: 'regional failover', limit: 3 } },
    });
    const search = await server.response(3);
    assert.equal(search.result.isError, false);
    const hits = search.result.structuredContent.results;
    assert.equal(hits[0].path, 'Knowledge/SQL failover.md');
    assert.ok(hits.every((hit) => !('body' in hit)));
    assert.ok(hits.some((hit) => hit.classification === 'restricted'));

    server.send({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'brain_get', arguments: { note: 'SQL failover', mode: 'summary' } },
    });
    const summary = await server.response(4);
    assert.equal(summary.result.structuredContent.path, 'Knowledge/SQL failover.md');
    assert.equal('text' in summary.result.structuredContent, false);

    server.send({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: {
        name: 'brain_new',
        arguments: {
          type: 'reference',
          title: 'MCP-created note',
          summary: 'A reference note created through the MCP protocol for integration testing.',
          source: ['https://example.test/mcp'],
        },
      },
    });
    const created = await server.response(5);
    assert.equal(created.result.isError, false);
    assert.equal(existsSync(join(vault, 'Knowledge', 'MCP-created note.md')), true);

    // The same note again: the agent gets the real reason (it exists, and where), not a generic failure.
    server.send({
      jsonrpc: '2.0', id: 55, method: 'tools/call',
      params: { name: 'brain_new', arguments: { type: 'reference', title: 'MCP-created note', summary: 'A reference note created through the MCP protocol for integration testing.', source: ['https://example.test/mcp'] } },
    });
    const again = await server.response(55);
    assert.equal(again.result.isError, true);
    assert.match(again.result.content[0].text, /^Write failed: /);
    assert.doesNotMatch(again.result.content[0].text, /safely; no input/);
    assert.equal(again.result.content[0].text.includes(vault), false, 'no absolute path');

    const secret = `ghp_${'a'.repeat(30)}9`;
    server.send({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: {
        name: 'brain_new',
        arguments: {
          type: 'reference',
          title: 'Refused note',
          summary: 'A reference note used to prove that secret-bearing writes are refused.',
          source: [secret],
        },
      },
    });
    const refused = await server.response(6);
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /secret guard/);
    assert.doesNotMatch(JSON.stringify(refused), new RegExp(secret));
    assert.equal(existsSync(join(vault, 'Knowledge', 'Refused note.md')), false);

    server.send({
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: { name: 'not_a_tool', arguments: {} },
    });
    const unknown = await server.response(7);
    assert.equal(unknown.result.isError, true);
    assert.match(unknown.result.content[0].text, /Unknown tool/);

    server.send({
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'brain_search', arguments: { query: 'blueberry' } },
    });
    assert.deepEqual((await server.response(9)).result.structuredContent, { results: [] });
    server.send({
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'brain_get', arguments: { note: 'Private MCP note' } },
    });
    const privateGet = await server.response(10);
    assert.equal(privateGet.result.isError, true);
    assert.match(privateGet.result.content[0].text, /Note not found/);
    server.send({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'brain_context', arguments: {} } });
    const context = await server.response(11);
    assert.ok(context.result.structuredContent.recent.every((note) =>
      !['Private MCP note', 'Personal MCP note'].includes(note.title)));

    server.sendRaw('{"jsonrpc":');
    const malformed = await server.response(null);
    assert.equal(malformed.error.code, -32700);

    server.send({ jsonrpc: '2.0', id: 8, method: 'ping' });
    assert.deepEqual((await server.response(8)).result, {});
  } finally {
    await server.close();
    assert.equal(server.stderr(), '');
    rmSync(vault, { recursive: true, force: true });
  }
});

test('an unreachable or misconfigured brain is refused in words, and MCP never echoes an absolute path', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-mcp-unreachable-'));
  cpSync(fixture, vault, { recursive: true });
  const goneTarget = join(vault, 'this-folder-does-not-exist-on-purpose');
  upsertBrain({ id: 'gone', kind: 'pod', access: 'read', path: goneTarget }, vault);
  const server = startServer(vault);
  try {
    server.send({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    await server.response(1);
    server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    // A registered brain whose folder no longer exists: a clear refusal, the brain id named, the
    // (absolute, machine-specific) path never echoed back to the model.
    server.send({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'brain_search', arguments: { query: 'kubernetes', brain: 'gone' } },
    });
    const unreachable = await server.response(2);
    assert.equal(unreachable.result.isError, true);
    assert.match(unreachable.result.content[0].text, /not reachable/);
    assert.doesNotMatch(unreachable.result.content[0].text, new RegExp(goneTarget.replace(/[\\/]/g, '[\\\\/]')));
    assert.doesNotMatch(unreachable.result.content[0].text, /[A-Za-z]:\\|\/(home|Users)\//);

    // A corrupted brains registry: the underlying error names the registry file by its absolute path;
    // the tool response must redact it, not repeat it.
    mkdirSync(join(vault, '_brain'), { recursive: true });
    writeFileSync(join(vault, '_brain', 'brains.json'), '{ not json');
    server.send({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'brain_search', arguments: { query: 'kubernetes', brain: 'gone' } },
    });
    const corrupted = await server.response(3);
    assert.equal(corrupted.result.isError, true);
    assert.match(corrupted.result.content[0].text, /Tool failed/);
    assert.doesNotMatch(corrupted.result.content[0].text, /[A-Za-z]:\\|\/(home|Users)\//);
  } finally {
    await server.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test('every brain tool description says what it does and when to use it (MCP description smells, arXiv 2602.14878)', async () => {
  const { brainTools } = await import('../core/mcp/tools.mjs');
  for (const { name, description } of brainTools) {
    assert.match(description, /\b(Use|Prefer)\b/, `${name} gives no usage guidance`);
    assert.ok(description.length <= 420, `${name} description stays short: ${description.length}`);
  }
});

test('an argument a tool does not announce is refused by name, before anything is read or written', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-mcp-unknown-'));
  cpSync(fixture, vault, { recursive: true });
  const call = (name, args) => callBrainTool(vault, name, args);
  await assert.rejects(call('brain_search', { query: 'failover', max: 3 }), /Invalid argument: brain_search does not know "max"\. It takes: query, type, limit, /);
  await assert.rejects(call('brain_handoff_latest', { days: 3 }), /does not know "days"\. It takes no argument/);
  await assert.rejects(call('brain_append', { note: 'Failover', section: 'Notes', text: 'x', dryRun: true, constructor: 1 }), /"dryRun", "constructor"/);
  await assert.rejects(call('brain_search', { query: 'x', [`k${'y'.repeat(500)}`]: 1 }), (error) => error.message.length < 400);
  assert.ok((await call('brain_search', { query: 'failover', limit: 3 })).results, 'known arguments still work');
  rmSync(vault, { recursive: true, force: true });
});

test('recipe_run refuses an argument it does not announce', () => {
  assert.throws(() => callRecipeTool({ name: 'total', file: 'a.csv' }), /recipe_run does not know "file"\. It takes: name, input/);
});

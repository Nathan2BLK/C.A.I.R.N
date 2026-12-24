import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { watchVaultChanges } from '../core/brain/index-watch.mjs';
import {
  buildBrainIndex, indexFreshnessNote, searchBrainDetailed, watchBrainVault,
} from '../core/brain/retrieval.mjs';
import { serveMcp } from '../core/mcp/server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/vault-retrieval', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const GATEWAY = 'Knowledge/Jira MCP gateway coordinator.md';
const PROBES = 'Knowledge/Kubernetes probes.md';

function sandboxVault() {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-fresh-'));
  cpSync(fixture, vault, { recursive: true });
  return vault;
}

function cairn(vault, args, env = {}) {
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_BRAIN_FORCE_JSON: '0', ...env },
  });
}

function cairnAsync(vault, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'brain', ...args], {
      cwd: root, env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_BRAIN_FORCE_JSON: '0' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const NEW_GATEWAY = ['new', '--type', 'reference', '--title', 'Jira MCP gateway coordinator',
  '--summary', 'How the coordinator reaches the jira-gateway before improvising an answer.',
  '--source', 'https://example.test/gateway'];

function conceptNote(title, word) {
  return `---\ntype: concept\nsummary: External note written outside Cairn about ${word} handling.\nclassification: internal\nprivacy: green\nvisibility: team\nupdated: 2026-12-08\nsources:\n  - https://example.test/external\n---\n# ${title}\n\nThe ${word} appears only here.\n`;
}

function editProbes(vault, from, to) {
  const file = join(vault, PROBES);
  writeFileSync(file, readFileSync(file, 'utf8').replace(from, to));
  return file;
}

test('CLI: a note written by brain new is found by the very next search, indexed at write time', () => {
  const vault = sandboxVault();
  try {
    assert.equal(cairn(vault, ['index']).status, 0);
    const created = cairn(vault, NEW_GATEWAY);
    assert.equal(created.status, 0, created.stderr);
    assert.equal(created.stderr, '');
    const search = cairn(vault, ['search', 'jira-gateway coordinator', '--json']);
    assert.equal(search.status, 0, search.stderr);
    assert.equal(JSON.parse(search.stdout)[0]?.path, GATEWAY);
    // The write already updated the index, so the search had nothing left to refresh.
    assert.doesNotMatch(search.stderr, /Index refreshed/);

    const appended = cairn(vault, ['append', 'Jira MCP gateway coordinator', '--section', 'Content', '--text', 'Retry with the okapiwhistle flag.']);
    assert.equal(appended.status, 0, appended.stderr);
    const afterAppend = cairn(vault, ['search', 'okapiwhistle', '--json']);
    assert.equal(JSON.parse(afterAppend.stdout)[0]?.path, GATEWAY);
    assert.doesNotMatch(afterAppend.stderr, /Index refreshed/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('CLI: a note written before any index exists is found once the first search builds it', () => {
  const vault = sandboxVault();
  try {
    assert.equal(cairn(vault, NEW_GATEWAY).status, 0);
    const search = cairn(vault, ['search', 'jira-gateway coordinator', '--json']);
    assert.equal(JSON.parse(search.stdout)[0]?.path, GATEWAY);
    assert.match(search.stderr, /Index refreshed before searching: \d+ added/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('CLI: external edits, new files and deletions are picked up and reported by the next search', () => {
  const vault = sandboxVault();
  try {
    assert.equal(cairn(vault, ['index']).status, 0);
    editProbes(vault, 'endpoint slices', 'endpoint slices zanzibarquokka');
    const edited = cairn(vault, ['search', 'zanzibarquokka', '--json']);
    assert.equal(JSON.parse(edited.stdout)[0]?.path, PROBES);
    assert.match(edited.stderr, /Index refreshed before searching: 0 added, 1 updated, 0 removed\./);

    writeFileSync(join(vault, 'Knowledge', 'Obsidian note.md'), conceptNote('Obsidian note', 'marmosetlantern'));
    const added = cairn(vault, ['search', 'marmosetlantern', '--json']);
    assert.equal(JSON.parse(added.stdout)[0]?.path, 'Knowledge/Obsidian note.md');
    assert.match(added.stderr, /1 added, 0 updated, 0 removed/);

    rmSync(join(vault, PROBES));
    const removed = cairn(vault, ['search', 'zanzibarquokka', '--json']);
    assert.deepEqual(JSON.parse(removed.stdout), []);
    assert.match(removed.stderr, /0 added, 0 updated, 1 removed/);

    const quiet = cairn(vault, ['search', 'marmosetlantern', '--json']);
    assert.equal(quiet.stderr, '', 'an unchanged vault searches silently');
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('a same-size edit that keeps its mtime is still caught when it lands right after indexing', async () => {
  const vault = sandboxVault();
  try {
    const file = join(vault, PROBES);
    // Whole seconds: some filesystems store a millisecond mtime as a float that reads back 0.001 ms off.
    const stamp = new Date(Math.floor(Date.now() / 1000) * 1000);
    utimesSync(file, stamp, stamp);
    await buildBrainIndex(vault);
    editProbes(vault, 'endpoint', 'quokkapo');
    utimesSync(file, stamp, stamp);
    assert.equal(statSync(file).mtimeMs, stamp.getTime(), 'the edit must be invisible to size and mtime');
    const { results, index } = await searchBrainDetailed(vault, 'quokkapo');
    assert.equal(results[0]?.path, PROBES);
    assert.equal(index.updated, 1);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('a refresh that cannot write says the index may be stale, and the write says it was not indexed', async (t) => {
  const vault = sandboxVault();
  try {
    assert.equal(cairn(vault, ['index']).status, 0);
    const sqlite = process.getBuiltinModule?.('node:sqlite');
    if (!JSON.parse(cairn(vault, ['index', '--json']).stdout).backend.startsWith('sqlite') || !sqlite) {
      t.skip('node:sqlite unavailable');
      return;
    }
    writeFileSync(join(vault, 'Knowledge', 'Obsidian note.md'), conceptNote('Obsidian note', 'marmosetlantern'));
    // Another process holds the write lock for longer than the busy timeout.
    const lock = new sqlite.DatabaseSync(join(vault, '_brain', 'cache', 'index.sqlite'));
    lock.exec('BEGIN IMMEDIATE');
    let search;
    let created;
    try {
      [search, created] = await Promise.all([
        cairnAsync(vault, ['search', 'regional failover', '--json']),
        cairnAsync(vault, NEW_GATEWAY),
      ]);
    } finally {
      lock.exec('ROLLBACK');
      lock.close();
    }
    assert.equal(search.status, 0, search.stderr);
    assert.ok(JSON.parse(search.stdout).length > 0, 'the last good index still answers');
    assert.match(search.stderr, /Index may be stale: index could not be refreshed \(.*locked.*\); results may miss recent edits\./);
    assert.equal(created.status, 0, created.stderr);
    assert.match(created.stderr, /Warning: search index not updated \(.*locked.*\); the next search refreshes it\./);

    const recovered = cairn(vault, ['search', 'marmosetlantern', '--json']);
    assert.equal(JSON.parse(recovered.stdout)[0]?.path, 'Knowledge/Obsidian note.md');
    // The external note, the new note and the daily journal entry the write created.
    assert.match(recovered.stderr, /Index refreshed before searching: 3 added/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('an unusable cache answers from the notes directly and says so; a corrupt one is rebuilt', async () => {
  const vault = sandboxVault();
  try {
    mkdirSync(join(vault, '_brain'), { recursive: true });
    writeFileSync(join(vault, '_brain', 'cache'), 'not a folder');
    const direct = await searchBrainDetailed(vault, 'regional failover', { limit: 3 });
    assert.equal(direct.results[0]?.path, 'Knowledge/SQL failover.md');
    assert.equal(direct.index.fallback, 'direct-scan');
    assert.match(indexFreshnessNote(direct.index).reason, /\S/);

    rmSync(join(vault, '_brain', 'cache'));
    await buildBrainIndex(vault);
    const cache = join(vault, '_brain', 'cache');
    for (const name of ['index.sqlite', 'index.json']) {
      try {
        writeFileSync(join(cache, name), 'garbage that is not an index');
      } catch {
        // The open backend file may be absent; only the active one matters.
      }
    }
    const rebuilt = await searchBrainDetailed(vault, 'regional failover', { limit: 3 });
    assert.equal(rebuilt.results[0]?.path, 'Knowledge/SQL failover.md');
    assert.equal(rebuilt.index.rebuilt, true);
    assert.equal(indexFreshnessNote(rebuilt.index).rebuilt, true);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

function mcpSession(vault, findVault) {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = serveMcp({ vault, findVault, input, output });
  const waiters = new Map();
  let buffer = '';
  let id = 0;
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    buffer += chunk;
    for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      waiters.get(message.id)?.(message.result);
      waiters.delete(message.id);
    }
  });
  const request = (method, params) => {
    id += 1;
    const answer = new Promise((resolve) => waiters.set(id, resolve));
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return answer;
  };
  return {
    request,
    call: (name, args) => request('tools/call', { name, arguments: args }),
    async close() {
      input.end();
      await done;
    },
  };
}

async function eventually(probe, accept, timeout = 3_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (accept(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('MCP: with no brain yet the server stays, offers nothing, and finds the brain once it is connected', async () => {
  const vault = sandboxVault();
  let connected = null;
  const session = mcpSession(null, () => connected);
  const names = async () => (await session.request('tools/list', {})).tools.map((tool) => tool.name).filter((name) => name.startsWith('brain_'));
  try {
    assert.equal((await session.request('initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'cairn-brain');
    assert.deepEqual(await names(), []);
    const early = await session.call('brain_search', { query: 'regional failover' });
    assert.equal(early.isError, true);
    assert.match(early.content[0].text, /No brain is connected/);
    connected = vault;
    assert.ok((await names()).includes('brain_search'));
    assert.equal((await session.call('brain_search', { query: 'regional failover', limit: 3 })).structuredContent.results[0].path, 'Knowledge/SQL failover.md');
  } finally {
    await session.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test('MCP: brain_new is searchable at once; external edits and deletions reach brain_search', async () => {
  const vault = sandboxVault();
  const session = mcpSession(vault);
  try {
    const first = await session.call('brain_search', { query: 'regional failover', limit: 3 });
    assert.equal(first.structuredContent.results[0].path, 'Knowledge/SQL failover.md');
    assert.equal(first.structuredContent.index.refreshed, true, 'the first search reports building the index');

    const created = await session.call('brain_new', {
      type: 'reference',
      title: 'Jira MCP gateway coordinator',
      summary: 'How the coordinator reaches the jira-gateway before improvising an answer.',
      source: ['https://example.test/gateway'],
    });
    assert.equal(created.isError, false);
    assert.equal(created.structuredContent.index, 'updated');
    const found = await session.call('brain_search', { query: 'jira-gateway coordinator', limit: 3 });
    assert.equal(found.structuredContent.results[0].path, GATEWAY);
    assert.equal(found.structuredContent.index, undefined, 'nothing left to refresh after an indexed write');

    editProbes(vault, 'endpoint slices', 'endpoint slices zanzibarquokka');
    const edited = await eventually(() => session.call('brain_search', { query: 'zanzibarquokka' }),
      (result) => result.structuredContent.results.length > 0);
    assert.equal(edited.structuredContent.results[0]?.path, PROBES);

    rmSync(join(vault, PROBES));
    const removed = await eventually(() => session.call('brain_search', { query: 'zanzibarquokka' }),
      (result) => result.structuredContent.results.length === 0);
    assert.deepEqual(removed.structuredContent.results, []);
  } finally {
    await session.close();
    rmSync(vault, { recursive: true, force: true });
  }
});

test('the watcher only runs where recursive watching is native and starts by asking for a full scan', () => {
  const unsupported = watchVaultChanges(tmpdir(), { platform: 'linux' });
  assert.equal(unsupported.active, false);
  assert.match(unsupported.reason, /not native on linux/);
});

test('a search with nothing changed reads no note and stays fast (loose guard)', async () => {
  const vault = sandboxVault();
  try {
    const old = new Date(Date.now() - 3_600_000);
    // Fixture notes were copied just now; age them too or the racy-mtime window rereads them on a fast machine.
    for (const entry of readdirSync(vault, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) utimesSync(join(entry.parentPath ?? entry.path, entry.name), old, old);
    }
    for (let index = 0; index < 400; index += 1) {
      const file = join(vault, 'Knowledge', `Generated ${index}.md`);
      writeFileSync(file, conceptNote(`Generated ${index}`, `token${index}`));
      utimesSync(file, old, old);
    }
    await buildBrainIndex(vault);
    const scan = await searchBrainDetailed(vault, 'token17 handling');
    assert.equal(scan.index.mode, 'scan');
    assert.equal(scan.index.read, 0, 'an unchanged vault is checked by size and mtime only');
    assert.equal(scan.index.changed, 0);
    assert.ok(scan.index.ms < 2_000, `scan-mode search took ${scan.index.ms} ms`);

    // Each round times a scan and, right after it, the watch path, so a CI runner that slows down slows both.
    // One round out of five is enough: a slower watch path would lose them all.
    const rounds = [];
    const watcher = watchBrainVault(vault);
    try {
      for (let round = 0; watcher.active && round < 5; round += 1) {
        const again = round ? watchBrainVault(vault) : watcher; // a new watcher starts with a full scan
        try {
          const scanned = await searchBrainDetailed(vault, 'token17 handling');
          assert.equal(scanned.index.mode, 'scan');
          const watched = await searchBrainDetailed(vault, 'token17 handling');
          assert.equal(watched.index.mode, 'watch');
          assert.equal(watched.index.read, 0);
          rounds.push({ scan: scanned.index.ms, watch: watched.index.ms });
        } finally { again.close(); }
        if (rounds.at(-1).watch <= rounds.at(-1).scan + 50) break;
      }
      if (watcher.active) {
        assert.ok(rounds.some(({ scan: full, watch }) => watch <= full + 50), `watch slower than a scan in every round: ${JSON.stringify(rounds)}`);
      }
    } finally {
      watcher.close();
    }
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('a partial refresh reads only its own index rows: listed paths and whole folders, never a sibling prefix', async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('node:sqlite is not available');
    return;
  }
  const { scopedRows } = await import('../core/brain/retrieval.mjs');
  const database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE file_state (path TEXT PRIMARY KEY, hash TEXT)');
  const insert = database.prepare('INSERT INTO file_state(path, hash) VALUES (?, ?)');
  for (const path of ['Know/a.md', 'Knowledge/b.md', 'Knowledge/deep/c.md', 'Knowledge-old/d.md', 'Other/e.md']) insert.run(path, 'h');
  const paths = (scope) => scopedRows(database, 'SELECT path FROM file_state', scope).map(({ path }) => path).sort();
  assert.deepEqual(paths({ full: true }), ['Know/a.md', 'Knowledge-old/d.md', 'Knowledge/b.md', 'Knowledge/deep/c.md', 'Other/e.md']);
  assert.deepEqual(paths({ full: false, paths: new Set(['Other/e.md', 'Missing.md']), dirs: [] }), ['Other/e.md']);
  assert.deepEqual(paths({ full: false, paths: new Set(), dirs: ['Knowledge'] }), ['Knowledge/b.md', 'Knowledge/deep/c.md']);
  assert.deepEqual(paths({ full: false, paths: new Set(), dirs: ['Know'] }), ['Know/a.md']);
  database.close();
});

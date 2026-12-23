// One pass over the install state reads each pack once (core/packs.mjs, withPackReads): on a computer whose
// antivirus looks at every file, reading them again for each agent and each tool took most of the hub's start.
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BUDGET_ADAPTERS, INSTALL_ADAPTERS } from '../adapters/index.mjs';
import { computeInstallView } from '../core/hub/data.mjs';
import { readPackRecords, selectedPackAgents, usePacksRoot, withPackReads } from '../core/packs.mjs';

const temporary = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-pack-reads-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
};

function writePack(root, agents) {
  mkdirSync(join(root, 'mine'), { recursive: true });
  writeFileSync(join(root, 'mine', 'pack.json'), JSON.stringify({ schema: 'cairn.pack/2', name: 'mine', version: '0.1.0', cairn: '>=0.1 <2', contributes: { agents: 'agents.json' } }));
  writeFileSync(join(root, 'mine', 'agents.json'), JSON.stringify({ schemaVersion: 1, agents: agents.map((name) => ({ name, description: 'd', roster: 'r', contract: 'c' })) }));
}

test('pack reads: inside a scope a pack is read once, outside it a change is seen at once', async (t) => {
  const root = temporary(t);
  t.after(usePacksRoot(root));
  writePack(root, ['one']);
  const names = () => selectedPackAgents(['mine']).map(({ name }) => name);
  await withPackReads(async () => {
    assert.deepEqual(names(), ['one']);
    writePack(root, ['one', 'two']);
    await null;
    assert.deepEqual(names(), ['one'], 'the pass keeps the state it started with');
    readPackRecords().length = 0;
    assert.equal(readPackRecords().length, 1, 'a caller that changes its list changes nobody else\'s');
  });
  assert.deepEqual(names(), ['one', 'two']);
});

test('pack reads: the install state reads no pack file again and again', async (t) => {
  const home = temporary(t);
  const reads = new Map();
  const original = fs.readFileSync;
  fs.readFileSync = function readFileSync(path, ...rest) {
    if (typeof path === 'string' && /[\\/]packs[\\/][^\\/]+[\\/]pack\.json$/.test(path)) reads.set(path, (reads.get(path) ?? 0) + 1);
    return original.call(this, path, ...rest);
  };
  syncBuiltinESMExports();
  try { await computeInstallView({ home, adapters: INSTALL_ADAPTERS, budgetAdapters: BUDGET_ADAPTERS }); } finally {
    fs.readFileSync = original;
    syncBuiltinESMExports();
  }
  assert.ok(reads.size > 0);
  // It was several hundred. A few readers of single packs stay outside the shared records.
  for (const [path, count] of reads) assert.ok(count <= 30, `${path} was read ${count} times in one pass`);
});

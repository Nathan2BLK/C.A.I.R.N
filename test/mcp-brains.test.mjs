import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdtempSync, readFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { upsertBrain } from '../core/brain/brains.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';

const fixture = fileURLToPath(new URL('./fixtures/vault-retrieval', import.meta.url));

function vaultCopy(sandbox, name) {
  const target = join(sandbox, name);
  cpSync(fixture, target, { recursive: true });
  return target;
}

test('brain_search/brain_get/brain_context take an optional registered brain and gate cross-brain reads by classification', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-mcp-brains-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const own = vaultCopy(sandbox, 'own');
  const team = vaultCopy(sandbox, 'team');
  upsertBrain({
    id: 'team', kind: 'team', access: 'read', path: team,
  }, own);

  // Own vault: unrestricted, as before adding brains.
  const ownResults = (await callBrainTool(own, 'brain_search', { query: 'failover' })).results;
  assert.ok(ownResults.some((result) => result.path === 'Knowledge/SQL failover.md'));

  // Cross-brain: a restricted note never crosses the boundary, even though the team vault holds it too.
  const crossRestricted = (await callBrainTool(own, 'brain_search', { query: 'failover', brain: 'team' })).results;
  assert.deepEqual(crossRestricted, []);

  // Cross-brain: an internal note is shareable and is tagged with the brain it came from.
  const crossInternal = (await callBrainTool(own, 'brain_search', { query: 'kubernetes', brain: 'team' })).results;
  assert.equal(crossInternal.length, 1);
  assert.equal(crossInternal[0].brain, 'team');
  // Reading another brain never builds or reuses its index cache.
  assert.equal(existsSync(join(team, '_brain', 'cache')), false);

  // brain_get: restricted is hidden (reported the same as "not found", not as "forbidden").
  await assert.rejects(
    () => callBrainTool(own, 'brain_get', { note: 'SQL failover', brain: 'team' }),
    /Note not found/,
  );
  // brain_get: internal crosses and is tagged.
  const got = await callBrainTool(own, 'brain_get', { note: 'Kubernetes probes', brain: 'team' });
  assert.equal(got.path, 'Knowledge/Kubernetes probes.md');
  assert.equal(got.brain, 'team');

  // brain_context: counts only the notes that cross the boundary.
  const context = await callBrainTool(own, 'brain_context', { brain: 'team' });
  const total = Object.values(context.counts).reduce((sum, count) => sum + count, 0);
  assert.equal(total, 2); // Kubernetes probes (internal) + Vitest isolation (public), not SQL failover (restricted)

  // An unregistered brain id is refused.
  await assert.rejects(
    () => callBrainTool(own, 'brain_search', { query: 'x', brain: 'does-not-exist' }),
    /not registered/,
  );

  // A URL-backed brain is refused with a clear, stable message.
  upsertBrain({
    id: 'remote', kind: 'provider', access: 'read', url: 'https://example.test/brain',
  }, own);
  await assert.rejects(
    () => callBrainTool(own, 'brain_search', { query: 'x', brain: 'remote' }),
    /URL-backed/,
  );
});

test('write tools refuse a brain registered without write access, and accept one with it', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-mcp-brains-write-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const own = vaultCopy(sandbox, 'own');
  const readOnlyTarget = vaultCopy(sandbox, 'read-only-team');
  const writableTarget = vaultCopy(sandbox, 'writable-team');
  upsertBrain({
    id: 'read-only-team', kind: 'team', access: 'read', path: readOnlyTarget,
  }, own);
  upsertBrain({
    id: 'writable-team', kind: 'team', access: 'write', path: writableTarget,
  }, own);

  const note = {
    type: 'reference',
    title: 'Cross-brain write test',
    summary: 'A note used to prove write-access enforcement across registered brains.',
    source: ['https://example.test/mcp-brains'],
  };

  for (const toolCall of [
    ['brain_new', { ...note, brain: 'read-only-team' }],
    ['brain_append', { note: 'Kubernetes probes', text: 'x', brain: 'read-only-team' }],
    ['brain_link', { note: 'Kubernetes probes', target: 'Vitest isolation', brain: 'read-only-team' }],
    ['brain_log', { message: 'blocked', brain: 'read-only-team' }],
  ]) {
    await assert.rejects(
      () => callBrainTool(own, toolCall[0], toolCall[1]),
      /does not grant write access/,
      `${toolCall[0]} must refuse a read-only brain`,
    );
  }
  assert.equal(existsSync(join(readOnlyTarget, 'Knowledge', 'Cross-brain write test.md')), false);
  assert.equal(existsSync(join(own, 'Knowledge', 'Cross-brain write test.md')), false);

  const created = await callBrainTool(own, 'brain_new', { ...note, brain: 'writable-team' });
  assert.equal(existsSync(join(writableTarget, created.created)), true);
  assert.equal(existsSync(join(own, created.created)), false);

  const appended = await callBrainTool(own, 'brain_append', {
    note: created.id, section: 'Log', text: 'Appended through a registered writable brain.', brain: 'writable-team',
  });
  assert.match(readFileSync(join(writableTarget, appended.appended), 'utf8'), /Appended through a registered writable brain\./);
});

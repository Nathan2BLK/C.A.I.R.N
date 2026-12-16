import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { upsertBrain } from '../core/brain/brains.mjs';

function call(port, method, path, body, token) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: {
        host: `127.0.0.1:${port}`,
        'content-type': 'application/json',
        ...(token ? { 'x-cairn-token': token } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('GET /api/brain/brains lists own plus registered brains; brain-use switches and is reflected in context/health', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-brains-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });

  const vault = join(sandbox, 'vault');
  mkdirSync(join(vault, 'Knowledge'), { recursive: true });
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'v', owner: 'tester', schema_version: 2 }), { flag: 'wx' });
  writeFileSync(join(vault, 'Knowledge', 'Own note.md'), '---\ntype: concept\ntitle: Own note\nsummary: Lives only in the own vault.\nclassification: internal\nupdated: 2026-12-01\n---\n\n# Own note\n');

  const pod = join(sandbox, 'pod');
  mkdirSync(join(pod, 'Knowledge'), { recursive: true });
  mkdirSync(join(pod, '_brain'), { recursive: true });
  writeFileSync(join(pod, '_brain', 'config.json'), JSON.stringify({ vault_id: 'pod', owner: 'pod-owner', schema_version: 2 }));
  writeFileSync(join(pod, 'Knowledge', 'Pod public note.md'), '---\ntype: concept\ntitle: Pod public note\nsummary: Lives only in the pod, shareable.\nclassification: internal\nupdated: 2026-12-02\n---\n\n# Pod public note\n');
  writeFileSync(join(pod, 'Knowledge', 'Pod secret note.md'), '---\ntype: concept\ntitle: Pod secret note\nsummary: Lives only in the pod, not shareable.\nclassification: confidential\nupdated: 2026-12-02\n---\n\n# Pod secret note\n');
  upsertBrain({
    id: 'data-pod', kind: 'pod', access: 'read', path: pod,
  }, vault);
  upsertBrain({
    id: 'remote', kind: 'provider', access: 'read', url: 'https://example.test/brain',
  }, vault);

  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const hub = createHub({
    home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'),
  });
  await hub.warm();
  const { port } = await hub.listen(0);
  try {
    const brains = await call(port, 'GET', '/api/brain/brains');
    assert.equal(brains.status, 200, JSON.stringify(brains.json));
    assert.equal(brains.json.data.active.id, null);
    const ids = brains.json.data.brains.map((b) => b.id);
    assert.deepEqual(ids.sort(), ['data-pod', 'own', 'remote']);
    const own = brains.json.data.brains.find((b) => b.id === 'own');
    assert.equal(own.active, true);
    const remote = brains.json.data.brains.find((b) => b.id === 'remote');
    assert.equal(remote.urlBacked, true);

    const context0 = await call(port, 'GET', '/api/brain/context');
    assert.deepEqual(context0.json.data.activeBrain, { id: null, kind: 'own', access: 'write' });

    const missing = await call(port, 'POST', '/api/actions/brain-use', { id: 'does-not-exist' }, hub.token);
    assert.equal(missing.status, 404);

    const badFormat = await call(port, 'POST', '/api/actions/brain-use', { id: '../escape' }, hub.token);
    assert.equal(badFormat.status, 400, JSON.stringify(badFormat.json));

    const urlBacked = await call(port, 'POST', '/api/actions/brain-use', { id: 'remote' }, hub.token);
    assert.equal(urlBacked.status, 400);
    assert.match(urlBacked.json.error.message, /URL-backed/);

    const preview = await call(port, 'POST', '/api/actions/brain-use', { id: 'data-pod', preview: true }, hub.token);
    assert.equal(preview.status, 200);
    assert.equal(preview.json.data.preview, true);

    const used = await call(port, 'POST', '/api/actions/brain-use', { id: 'data-pod' }, hub.token);
    assert.equal(used.status, 200, JSON.stringify(used.json));
    assert.equal(used.json.data.result.activeBrain.id, 'data-pod');
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).activeBrain, 'data-pod');
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(home, 'config.json')).mode & 0o777, 0o600, 'activeBrain is written 0600, like core/config.mjs');
    }

    const context1 = await call(port, 'GET', '/api/brain/context');
    assert.equal(context1.json.data.activeBrain.id, 'data-pod');
    assert.equal(context1.json.data.activeBrain.kind, 'pod');
    assert.equal(context1.json.data.activeBrain.access, 'read');
    // Content, not just the label: the pod's own vault id/owner and its (shareable) note, never the
    // confidential one, and never a note that lives only in the own vault.
    assert.equal(context1.json.data.vault.id, 'pod');
    const recentTitles = context1.json.data.recent.map((note) => note.title);
    assert.ok(recentTitles.includes('Pod public note'), JSON.stringify(recentTitles));
    assert.ok(!recentTitles.includes('Pod secret note'), JSON.stringify(recentTitles));
    assert.ok(!recentTitles.includes('Own note'), JSON.stringify(recentTitles));

    const search1 = await call(port, 'GET', '/api/brain/search?q=note', undefined, hub.token);
    assert.equal(search1.status, 200, JSON.stringify(search1.json));
    const searchTitles = search1.json.data.results.map((result) => result.title);
    assert.ok(searchTitles.includes('Pod public note'), JSON.stringify(searchTitles));
    assert.ok(!searchTitles.includes('Pod secret note'), JSON.stringify(searchTitles));
    assert.ok(!searchTitles.includes('Own note'), JSON.stringify(searchTitles));
    assert.ok(search1.json.data.results.every((result) => result.brain === 'data-pod'));
    // Reading another brain never writes a cache in it.
    assert.equal(existsSync(join(pod, '_brain', 'cache')), false);

    const note1 = await call(port, 'GET', '/api/brain/note?path=Knowledge%2FPod%20public%20note.md', undefined, hub.token);
    assert.equal(note1.status, 200, JSON.stringify(note1.json));
    assert.equal(note1.json.data.title, 'Pod public note');
    const secret1 = await call(port, 'GET', '/api/brain/note?path=Knowledge%2FPod%20secret%20note.md', undefined, hub.token);
    assert.equal(secret1.status, 404, JSON.stringify(secret1.json));

    const health = await call(port, 'GET', '/api/brain/health');
    assert.equal(health.json.data.activeBrain.id, 'data-pod');
    assert.equal(health.json.data.vault.id, 'pod');
    assert.equal(health.json.data.notes.eligible, 1, 'only the shareable pod note is counted');

    const reset = await call(port, 'POST', '/api/actions/brain-use', { id: 'own' }, hub.token);
    assert.equal(reset.status, 200, JSON.stringify(reset.json));
    assert.equal(reset.json.data.result.activeBrain.id, null);

    // Back to the own vault: its own note returns, the pod's notes are gone.
    const context2 = await call(port, 'GET', '/api/brain/context');
    assert.equal(context2.json.data.vault.id, 'v');
    const ownTitles = context2.json.data.recent.map((note) => note.title);
    assert.ok(ownTitles.includes('Own note'), JSON.stringify(ownTitles));
    assert.ok(!ownTitles.includes('Pod public note'), JSON.stringify(ownTitles));
  } finally {
    await hub.close();
  }
});

test('active brain stale (removed from the registry, or unreachable) is refused with a clear message, not silently shown as the own vault or empty', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-brains-stale-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });

  const vault = join(sandbox, 'vault');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'v', owner: 'tester', schema_version: 2 }));
  const pod = join(sandbox, 'pod');
  mkdirSync(join(pod, '_brain'), { recursive: true });
  writeFileSync(join(pod, '_brain', 'config.json'), '{}');
  upsertBrain({
    id: 'data-pod', kind: 'pod', access: 'read', path: pod,
  }, vault);

  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const hub = createHub({
    home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'),
  });
  await hub.warm();
  const { port } = await hub.listen(0);
  try {
    assert.equal((await call(port, 'POST', '/api/actions/brain-use', { id: 'data-pod' }, hub.token)).status, 200);

    // The brain is removed from the registry while it is active.
    writeFileSync(join(vault, '_brain', 'brains.json'), JSON.stringify({ schemaVersion: 1, brains: [] }));
    const missing = await call(port, 'GET', '/api/brain/context');
    assert.equal(missing.status, 409, JSON.stringify(missing.json));
    assert.equal(missing.json.error.code, 'active_brain_missing');
    assert.match(missing.json.error.message, /no longer registered/);
    assert.match(missing.json.error.message, /cairn brain use own/);

    // Re-register it, but at a path that no longer exists.
    upsertBrain({
      id: 'data-pod', kind: 'pod', access: 'read', path: join(sandbox, 'gone'),
    }, vault);
    const unreachable = await call(port, 'GET', '/api/brain/health');
    assert.equal(unreachable.status, 409, JSON.stringify(unreachable.json));
    assert.equal(unreachable.json.error.code, 'active_brain_unreachable');
    assert.match(unreachable.json.error.message, /not reachable/);

    const reset = await call(port, 'POST', '/api/actions/brain-use', { id: 'own' }, hub.token);
    assert.equal(reset.status, 200, JSON.stringify(reset.json));
    const recovered = await call(port, 'GET', '/api/brain/context');
    assert.equal(recovered.status, 200, JSON.stringify(recovered.json));
  } finally {
    await hub.close();
  }
});

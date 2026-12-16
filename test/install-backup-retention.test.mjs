import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { KEEP_BACKUPS, pruneBackups } from '../core/install/install.mjs';

test('install backups: the newest are kept, older Cairn backups removed, other folders never touched', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-backups-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const backups = join(home, 'backups');
  const names = Array.from({ length: KEEP_BACKUPS + 5 }, (_, index) => `202612${String(10 + Math.floor(index / 10)).padStart(2, '0')}1200${String(index % 10).padStart(2, '0')}`);
  for (const name of names) {
    mkdirSync(join(backups, name, 'files'), { recursive: true });
    writeFileSync(join(backups, name, 'manifest.json'), '{"files":[]}');
  }
  mkdirSync(join(backups, 'my-notes'));
  mkdirSync(join(backups, '20260101000000-no-manifest'));
  const removed = pruneBackups(home);
  assert.deepEqual(removed, names.slice(0, 5));
  const left = readdirSync(backups).sort();
  assert.equal(left.filter((name) => names.includes(name)).length, KEEP_BACKUPS);
  assert.ok(left.includes('my-notes') && left.includes('20260101000000-no-manifest'), 'only folders that are Cairn backups are removed');
  assert.ok(existsSync(join(backups, names.at(-1))), 'the newest is kept');
  assert.deepEqual(pruneBackups(join(home, 'nowhere')), []);
});

test('update --apply installs in a new process (the pulled code), and says what to do when that fails', async () => {
  const { installInFreshProcess } = await import('../core/install/update.mjs');
  const calls = [];
  const ok = installInFreshProcess({ home: '/h', cli: '/c/cairn.mjs', run: (program, args) => { calls.push([program, args]); return { status: 0, stdout: '{"schema":"cairn.install/1","applied":true}' }; } });
  assert.equal(ok.applied, true);
  assert.deepEqual(calls[0], [process.execPath, ['/c/cairn.mjs', 'install', '--apply', '--home', '/h']]);
  assert.throws(() => installInFreshProcess({ run: () => ({ status: 1, stdout: '', stderr: 'boom\n' }) }), /pulled, but the install failed \(boom\).*cairn install --apply/);
  assert.throws(() => installInFreshProcess({ run: () => ({ error: new Error('ENOENT') }) }), /could not start/);
});

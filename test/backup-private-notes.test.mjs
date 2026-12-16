// `cairn backup run` and private (privacy-red) notes (H3): they follow the brain's "Private notes on push"
// rule like `cairn brain sync --push`. A public remote, or one that cannot be checked, stops the backup
// (fail closed); 'local' and 'block' keep them on this computer. The visibility answer comes from a seam.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { initBackup, runBackup } from '../core/install/backup.mjs';

const note = (privacy) => `---\nid: x\ntype: concept\nprivacy: ${privacy}\n---\n# Note\n`;

function setup(t, card = null) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-backup-private-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const vault = join(root, 'vault');
  const remote = join(root, 'remote.git');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), '{"schema_version":2}\n');
  if (card) writeFileSync(join(vault, '_brain', 'card.json'), JSON.stringify(card));
  writeFileSync(join(vault, 'open.md'), note('green'));
  writeFileSync(join(vault, 'health.md'), note('Red # private'));
  execFileSync('git', ['init', '--quiet', '--bare', remote]);
  initBackup({ home, remote });
  const files = () => {
    try {
      return execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'refs/heads/cairn-backup'], { encoding: 'utf8' }).trim().split('\n').filter((file) => file.startsWith('vault/') && file.endsWith('.md')).sort();
    } catch {
      return null;
    }
  };
  return { home, vault, files };
}

test('a public or unknown remote stops a backup that holds a private note; nothing is pushed', (t) => {
  for (const visibility of ['public', 'unknown']) {
    const { home, vault, files } = setup(t);
    assert.throws(() => runBackup({ home, vault, visibility: () => ({ visibility }) }), /Backup refused: 1 private \(privacy-red\) note.*Nothing was pushed/);
    assert.equal(files(), null, visibility);
  }
});

test('a private remote or a folder takes private notes', (t) => {
  for (const visibility of ['private', 'local']) {
    const { home, vault, files } = setup(t);
    const result = runBackup({ home, vault, visibility: () => ({ visibility }) });
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(files(), ['vault/health.md', 'vault/open.md'], visibility);
  }
});

test('privateNotes local or block keeps private notes on this computer, whatever the remote', (t) => {
  for (const privateNotes of ['local', 'block']) {
    const { home, vault, files } = setup(t, { privateNotes });
    const result = runBackup({ home, vault, visibility: () => ({ visibility: 'public' }) });
    assert.deepEqual(result.skipped, [{ file: 'health.md', reason: 'private (privacy-red) note: kept on this computer' }]);
    assert.deepEqual(files(), ['vault/open.md'], privateNotes);
  }
});

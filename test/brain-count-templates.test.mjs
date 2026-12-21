// The brains list counts a brain's notes: the Templates folder holds blueprints, not notes, and is left out
// (the brain screen and the map already do), so the list, Home and the map show the same number.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { countFiles, countFilesAsync } from '../core/hub/brains.mjs';

test('countFiles leaves the top-level Templates folder out, but not a folder of that name deeper down', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-count-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['Templates', 'Knowledge', 'Knowledge/Templates']) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ['Home.md', 'Templates/person.md', 'Templates/system.md', 'Knowledge/a.md', 'Knowledge/Templates/b.md']) writeFileSync(join(root, file), '# x\n');
  const sync = countFiles(root);
  assert.equal(sync.total, 3);
  assert.deepEqual(sync.byFolder, { '': 1, Knowledge: 2 });
  assert.deepEqual(await countFilesAsync(root), sync);
});

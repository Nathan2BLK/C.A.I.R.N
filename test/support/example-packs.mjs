// A packs root for tests that need an organisation pack: Cairn's own packs plus the neutral
// fixture pack `example-org` (test/fixtures/packs/example-org). Real organisation packs are left
// out, so these tests give the same result before and after the public cut deletes them.
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { usePacksRoot } from '../../core/packs.mjs';
import { ORG_PACKS, useOrgPacks } from '../../core/spec/layers.mjs';

export const REAL_PACKS = fileURLToPath(new URL('../../packs/', import.meta.url));
export const EXAMPLE_ORG_PACK = fileURLToPath(new URL('../fixtures/packs/example-org/', import.meta.url));
export const EXAMPLE_ORG = 'example-org';

/** Creates the root and returns it; `restore()` puts the previous packs root back and deletes it. */
export function makeExamplePacksRoot() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-example-packs-'));
  for (const entry of readdirSync(REAL_PACKS, { withFileTypes: true })) {
    if (entry.isDirectory() && !ORG_PACKS.includes(entry.name)) cpSync(join(REAL_PACKS, entry.name), join(root, entry.name), { recursive: true });
  }
  cpSync(EXAMPLE_ORG_PACK, join(root, EXAMPLE_ORG), { recursive: true });
  const previousRoot = usePacksRoot(root);
  const previousOrg = useOrgPacks([...ORG_PACKS, EXAMPLE_ORG]);
  return { root, restore: () => { previousOrg(); previousRoot(); rmSync(root, { recursive: true, force: true }); } };
}

/** Uses the example packs root for one test (`t.after` restores it) or, with no `t`, until process exit. */
export function useExamplePacks(t) {
  const { root, restore } = makeExamplePacksRoot();
  if (t) t.after(restore);
  else process.once('exit', restore);
  return root;
}

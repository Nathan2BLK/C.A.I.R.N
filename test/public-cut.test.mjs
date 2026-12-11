// The public cut (docs/SPEC.md, "Leak guard"): the repository without its organisation packs must
// still lint, check, document itself and pass the leak guard with the organisation's own terms.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ORG_PACKS } from '../core/spec/layers.mjs';
import { checkPublicCut, exportPublicCut, publicCutPlan } from '../scripts/public-cut.mjs';

test('public cut: drops exactly the organisation packs and the cut-delete files', () => {
  const plan = publicCutPlan();
  for (const { path } of plan.drop) {
    const pack = /^packs\/([^/]+)\//.exec(path)?.[1];
    assert.ok((pack && ORG_PACKS.includes(pack)) || path === 'core/spec/org-packs.json', path);
  }
  assert.ok(plan.keep.includes('core/packs.mjs') && plan.keep.includes('packs/core/pack.json'));
  assert.ok(!plan.keep.some((path) => ORG_PACKS.some((id) => path.startsWith(`packs/${id}/`))));
  assert.deepEqual(plan.allowlistProblems, []);
});

test('public cut: the copy lints, checks, documents itself and names no organisation term', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'cairn-public-cut-test-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const plan = exportPublicCut(out);
  assert.ok(!existsSync(join(out, 'core', 'spec', 'org-packs.json')));
  assert.ok(!JSON.parse(readFileSync(join(out, 'leak-allowlist.json'), 'utf8')).entries.some(({ cut }) => cut === 'delete'));
  const results = checkPublicCut(out, { terms: plan.terms });
  for (const { name, ok, detail } of results) assert.ok(ok, `${name}\n${detail}`);
});

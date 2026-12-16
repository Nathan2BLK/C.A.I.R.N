import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// A git hook run from a linked worktree exports GIT_DIR; tests that create temporary
// repositories then wrote into this repository (core.bare=true, test commits on the branch).
test('pre-push hook clears git environment variables before running tests', () => {
  const hook = readFileSync(fileURLToPath(new URL('../.githooks/pre-push', import.meta.url)), 'utf8');
  const unset = hook.indexOf('unset GIT_DIR');
  assert.ok(unset > 0, 'hook unsets GIT_DIR');
  for (const name of ['GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) assert.match(hook, new RegExp(`unset [^\\n]*\\b${name}\\b`));
  const tests = hook.lastIndexOf('npm run test:fast');
  assert.ok(tests > 0, 'the hook runs the fast suite');
  assert.ok(unset < tests, 'unset happens before the tests run');
});

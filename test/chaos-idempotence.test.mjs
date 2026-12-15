// Chaos suite, idempotence: every command that changes the Cairn home or a tool folder, run twice on an
// installed home, leaves the same files after the second run as after the first (the whole user folder is
// hashed: ~/.cairn, ~/.claude and the brain), exits as the first did, and says the second time that there is
// nothing to do.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { runCliBatch, STACK_TRACE } from './support/cli-batch.mjs';
import { hashHome, makeTemplate } from './support/chaos-home.mjs';

// Files a run rewrites on purpose with the time in them, whatever it did: left out of the comparison.
const VOLATILE = [/(^|\/)hub\/service\.log/, /\.lock$/, /^\.cairn\/support\//];

// [id, args (`<brain>` is the copy's brain folder), what the second run says]
const COMMANDS = [
  ['install --apply', ['install', '--apply', '--json'], /"changes": \[\]|"files": \[\]|"unchanged"|"action": "unchanged"/],
  ['uninstall --apply', ['uninstall', '--apply'], /Nothing installed by Cairn was found|Removed 0 item/i],
  ['doctor --fix --apply', ['doctor', '--fix', '--apply', '--json'], /"steps": \[\]/],
  ['preset apply --apply', ['preset', 'apply', 'core:developer', '--apply'], /already|nothing to (do|change)|no change/i],
  ['setup --yes', ['setup', '--yes', '--brain', '<brain>'], /already|nothing to (do|change)|no change|up to date|unchanged/i],
  ['config set', ['config', 'set', 'preferences.chaos', 'yes'], null],
  ['changelog --mark-seen', ['changelog', '--mark-seen'], /already marked as seen: nothing to do/],
  ['pack enable', ['pack', 'enable', 'life'], /already enabled: nothing to do/],
  ['pack disable', ['pack', 'disable', 'dev'], /already disabled: nothing to do/],
  ['backup init', ['backup', 'init', '--remote', '<root>/backup.git'], null],
];

let world;
const runs = new Map();

before(async () => {
  world = await makeTemplate();
  const calls = [];
  for (const [id, args] of COMMANDS) {
    const box = world.copy(`idem-${calls.length}`);
    const expand = (list) => list.map((item) => item.replace('<brain>', box.vault).replace('<root>', box.root));
    const base = { root: box.root, home: box.home, timeoutMs: 60_000 };
    runs.set(id, { box, first: calls.length });
    calls.push({ ...base, args: expand(args) });
  }
  // The home is hashed after each run: the same call twice, one child process per run.
  // The copies' paths were rewritten: one install makes each copy's install manifest match its files.
  await runCliBatch([...runs.values()].map(({ box }) => ({ root: box.root, home: box.home, args: ['install', '--apply'], timeoutMs: 60_000 })), { workers: 2 });
  for (const [id, run] of runs) {
    const [first] = await runCliBatch([calls[run.first]]);
    run.firstResult = first;
    run.middle = hashHome(run.box.root, { ignore: VOLATILE });
    const [second] = await runCliBatch([calls[run.first]]);
    run.secondResult = second;
    run.end = hashHome(run.box.root, { ignore: VOLATILE });
    runs.set(id, run);
  }
}, { timeout: 170_000 });

after(() => world?.cleanup());

for (const [id, , nothing] of COMMANDS) {
  test(`idempotence: cairn ${id} twice changes nothing the second time`, () => {
    const run = runs.get(id);
    for (const result of [run.firstResult, run.secondResult]) {
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, STACK_TRACE);
      assert.deepEqual(result.crash, []);
    }
    assert.equal(run.firstResult.code, 0, `first run: ${run.firstResult.stderr || run.firstResult.stdout.slice(0, 300)}`);
    assert.equal(run.secondResult.code, 0, `second run: ${run.secondResult.stderr || run.secondResult.stdout.slice(0, 300)}`);
    assert.equal(run.end, run.middle, 'the second run leaves every file as the first left it');
    if (nothing) assert.match(`${run.secondResult.stdout}\n${run.secondResult.stderr}`, nothing, `the second run says there is nothing to do: ${run.secondResult.stdout.slice(0, 600)}`);
  });
}

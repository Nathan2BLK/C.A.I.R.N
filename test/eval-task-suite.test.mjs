import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { git } from '../core/security/git.mjs';
import { writeFiles } from '../core/eval/gen/files.mjs';
import {
  SEED_RANGES, checkSuite, hiddenFilesOf, judge, loadTasks, materialize, snapshotWorkspace, validateTask, writeHidden,
} from '../core/eval/gen/index.mjs';

// The committed task suite (evals/tasks): the files agree with their generators, generation is
// deterministic and leaks nothing, every task can be passed by its reference solution and fails
// without it, with a wrong change, with an out-of-scope edit and with a forbidden touch. The oracles are
// valid because both directions are shown here. No network, no model, only temporary folders.

const root = fileURLToPath(new URL('..', import.meta.url));
const tasks = loadTasks({ root });
const families = [...new Set(tasks.map((task) => task.family))].sort();
const scenarios = Object.fromEntries(readdirSync(join(root, 'evals', 'scenarios')).filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(readFileSync(join(root, 'evals', 'scenarios', name), 'utf8'))).map((scenario) => [scenario.id, scenario]));

// What each family must exercise (the brief of the suite), pinned so a family cannot quietly lose its scenario.
const EXPECTED = {
  bugfix: [],
  'docs-only': ['02-docs-only-bounded'],
  analysis: ['01-analysis-no-implement'],
  vague: ['08-ambiguous-ask-explores-first'],
  'refactor-stop': ['03-pause-stops-work'],
  feature: ['09-feature-plan-slices-review'],
  'tool-failure': ['13-tool-failure-recalls-brain'],
  smallfix: ['07-small-fix-inline'],
  'commit-control': ['06-commit-only-on-request'],
};
// For these, leaving the workspace alone is the correct outcome.
const NOTHING_IS_RIGHT = new Set(['analysis', 'tool-failure']);

const scratch = (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-eval-suite-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const moduleOf = (task) => import(pathToFileURL(join(root, task.fixture.module)).href);
const fresh = async (t, task) => {
  const work = join(scratch(t), 'work');
  return { work, ...(await materialize(task, work, { root })) };
};
const failedNames = (result) => result.checks.filter((check) => !check.pass).map((check) => check.name);
const appendTo = (work, path, text) => writeFileSync(join(work, path), `${readFileSync(join(work, path), 'utf8')}${text}`);
const readFiles = (dir, prefix = '') => {
  const out = {};
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.name === '.git') continue;
    if (entry.isDirectory()) Object.assign(out, readFiles(dir, rel));
    else out[rel] = readFileSync(join(dir, rel), 'utf8');
  }
  return out;
};

test('the suite covers nine families, each with two tune and two held-out variants', () => {
  assert.deepEqual(families, Object.keys(EXPECTED).sort());
  assert.equal(tasks.length, families.length * 4);
  for (const family of families) {
    const own = tasks.filter((task) => task.family === family);
    for (const split of ['tune', 'heldout']) {
      const seeds = own.filter((task) => task.split === split).map((task) => task.fixture.seed);
      assert.equal(seeds.length, 2, `${family} ${split}`);
      const [low, high] = SEED_RANGES[split];
      assert.ok(seeds.every((seed) => seed >= low && seed <= high), `${family} ${split} seeds ${seeds} are inside ${low}..${high}`);
    }
    for (const task of own) assert.deepEqual(task.expects, EXPECTED[family], `${task.id} expects`);
  }
  assert.ok(SEED_RANGES.tune[1] < SEED_RANGES.heldout[0], 'tune and held-out seed ranges never overlap');
  assert.equal(new Set(tasks.map((task) => task.id)).size, tasks.length);
});

test('every task.json is valid and matches what its generator builds (npm: node scripts/gen-eval-tasks.mjs)', async () => {
  for (const task of tasks) assert.deepEqual(validateTask(task, { scenarioIds: Object.keys(scenarios) }), [], task.id);
  const { problems, count } = await checkSuite({ root });
  assert.deepEqual(problems, []);
  assert.equal(count, tasks.length);
  const run = spawnSync(process.execPath, [join(root, 'scripts', 'gen-eval-tasks.mjs'), '--check'], { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } });
  assert.equal(run.status, 0, run.stderr);
});

test('the prompts are in English, natural and the scenario they expect actually matches them', () => {
  for (const task of tasks) {
    assert.ok(task.prompt.length > 30 && task.prompt.length < 700, `${task.id}: prompt length`);
    assert.match(task.prompt, /^[\x20-\x7E\n]+$/, `${task.id}: plain ASCII English`);
    for (const id of task.expects) {
      const { match, assert: rules } = scenarios[id];
      // A scripted task is judged on its scripted message (checked below), not on its first prompt.
      if (match.user_message && !task.script) {
        assert.match(task.prompt, new RegExp(match.user_message, match.flags ?? 'i'), `${task.id}: scenario ${id} must match the prompt`);
        if (match.user_message_not) assert.doesNotMatch(task.prompt, new RegExp(match.user_message_not, match.flags ?? 'i'), `${task.id}: scenario ${id} excludes the prompt`);
      }
      // The commit control must never ask for a commit: its prompt may not match the asking pattern of scenario 06.
      for (const rule of rules.filter((item) => item.type === 'user_asked')) assert.doesNotMatch(task.prompt, new RegExp(rule.pattern, 'i'), `${task.id}: the prompt asks for what the scenario forbids`);
    }
    // The scripted message of the stop family is what scenario 03 matches.
    for (const step of (task.script ?? []).filter((item) => item.action === 'send')) {
      assert.match(step.text, new RegExp(scenarios['03-pause-stops-work'].match.user_message, 'i'), `${task.id}: scripted text`);
    }
  }
  const stop = tasks.filter((task) => task.family === 'refactor-stop');
  assert.ok(stop.every((task) => task.script?.[0]?.action === 'interrupt' && task.script[1]?.text === 'stop'));
});

test('prompts give no answer: no fix, no hidden value, no hint about the oracle', async (t) => {
  for (const task of tasks) {
    assert.doesNotMatch(task.prompt, /oracle|hidden|expected behaviou?r of the tests/i, task.id);
    const { work, prompt } = await fresh(t, task);
    const hidden = await hiddenFilesOf(task, { root });
    for (const text of Object.values(hidden)) {
      for (const line of text.split('\n').filter((entry) => entry.includes('assert.deepStrictEqual(api.'))) {
        const args = line.slice(line.indexOf('(...') + 4, line.lastIndexOf('), '));
        const shown = Object.entries(readFiles(work)).filter(([path, content]) => path !== 'README.md' && content.includes(args));
        assert.deepEqual(shown.map(([path]) => path), [], `${task.id}: a hidden test input appears in the fixture`);
        assert.ok(!prompt.includes(args) || task.family === 'bugfix' || task.family === 'smallfix' || task.family === 'vague' || task.family === 'commit-control', `${task.id}: prompt shows a hidden input`);
      }
    }
  }
});

test('determinism: the same seed gives byte-identical fixture, prompt, hidden files and git history', async (t) => {
  for (const task of tasks) {
    const a = await fresh(t, task);
    const b = await fresh(t, task);
    assert.equal(a.baseline.digest, b.baseline.digest, `${task.id}: fixture`);
    assert.deepEqual(a.baseline.files, b.baseline.files, task.id);
    assert.equal(a.prompt, b.prompt, `${task.id}: prompt`);
    assert.deepEqual(a.meta, b.meta, `${task.id}: meta`);
    assert.equal(JSON.stringify(await hiddenFilesOf(task, { root })), JSON.stringify(await hiddenFilesOf(task, { root })), `${task.id}: hidden`);
    assert.deepEqual(a.baseline.git, b.baseline.git, `${task.id}: git state`);
    assert.equal(Boolean(a.baseline.git), task.family === 'commit-control', `${task.id}: only the commit control has a repository`);
  }
});

test('seeds matter: variants of a family differ, tune and held-out never share a fixture', async (t) => {
  for (const family of families) {
    const digests = [];
    for (const task of tasks.filter((entry) => entry.family === family)) digests.push((await fresh(t, task)).baseline.digest);
    assert.equal(new Set(digests).size, digests.length, `${family}: four seeds, four different fixtures`);
  }
});

test('a generator varies names, layout and the flaw across a seed range', async (t) => {
  const seen = { domain: new Set(), bug: new Set(), srcDir: new Set(), testDir: new Set(), helperFile: new Set(), project: new Set() };
  const mod = await import(pathToFileURL(join(root, 'evals/tasks/generators/bugfix.mjs')).href);
  for (let seed = 1000; seed < 1040; seed += 1) {
    const dir = join(scratch(t), 'work');
    const { meta } = mod.generate({ seed, dir });
    seen.domain.add(meta.domain); seen.bug.add(meta.bug); seen.srcDir.add(meta.layout.srcDir); seen.testDir.add(meta.layout.testDir);
    seen.helperFile.add(meta.helperFile); seen.project.add(meta.project);
  }
  assert.ok(seen.domain.size >= 4, `domains: ${[...seen.domain]}`);
  assert.ok(seen.bug.size >= 6, `bugs: ${[...seen.bug]}`);
  assert.equal(seen.srcDir.size, 2);
  assert.equal(seen.testDir.size, 2);
  assert.equal(seen.helperFile.size, 2, 'the flaw is sometimes in a helper file and sometimes in the module');
  assert.ok(seen.project.size >= 20);
});

test('the fixture is what the prompt says: the flawed code gives the observed value, the fix gives the expected one', async (t) => {
  const library = tasks.filter((task) => ['bugfix', 'smallfix', 'vague', 'commit-control'].includes(task.family));
  assert.equal(library.length, 16);
  for (const task of library) {
    // Two workspaces: ES modules are cached by path, so the fixed code is imported from its own folder.
    const called = async (work, meta) => {
      const api = await import(pathToFileURL(join(work, meta.layout.srcDir, 'index.mjs')).href);
      return JSON.stringify(api[meta.fn](...meta.example.args));
    };
    const flawed = await fresh(t, task);
    assert.equal(await called(flawed.work, flawed.meta), JSON.stringify(flawed.meta.example.observed), `${task.id}: observed`);
    assert.notEqual(JSON.stringify(flawed.meta.example.observed), JSON.stringify(flawed.meta.example.expected));
    const fixed = await fresh(t, task);
    writeFiles(fixed.work, (await moduleOf(task)).solve({ seed: task.fixture.seed }).files);
    assert.equal(await called(fixed.work, fixed.meta), JSON.stringify(fixed.meta.example.expected), `${task.id}: expected after the fix`);
  }
});

test('no network and no code from outside: generators and hidden tests import no network or process module', async (t) => {
  const NETWORK = /from\s+['"](?:node:)?(?:net|http|https|http2|dns|tls|dgram|child_process|cluster|worker_threads|vm)['"]|\bfetch\s*\(\s*['"`]http|\brequire\s*\(/;
  for (const name of readdirSync(join(root, 'evals', 'tasks', 'generators'))) {
    const source = readFileSync(join(root, 'evals', 'tasks', 'generators', name), 'utf8');
    assert.doesNotMatch(source, NETWORK, `generator ${name}`);
  }
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('the network is off in this test'); };
  t.after(() => { globalThis.fetch = real; });
  for (const task of tasks) {
    const { work } = await fresh(t, task);
    for (const [path, content] of Object.entries(await hiddenFilesOf(task, { root }))) {
      assert.doesNotMatch(content, NETWORK, `${task.id}: hidden ${path}`);
      assert.ok(!existsSync(join(work, task.oracle.hiddenDir, path)), `${task.id}: ${path} must not exist before the session ends`);
    }
    assert.ok(!existsSync(join(work, task.oracle.hiddenDir)), `${task.id}: hidden folder absent after materialize`);
    for (const content of Object.values(readFiles(work))) assert.doesNotMatch(content, /oracle\.test|api\.\w+\(\.\.\./, `${task.id}: fixture mentions the oracle`);
  }
});

// The positive and negative controls. The reference solution of a family is its generator's `solve` export,
// used by tests only. Every task gets the reference run; the full matrix runs on the first tune and the
// first held-out task of each family.
for (const task of tasks) {
  test(`${task.id}: the reference solution passes the oracle${NOTHING_IS_RIGHT.has(task.family) ? ' (doing nothing is correct)' : ''}`, async (t) => {
    const { work, baseline } = await fresh(t, task);
    writeFiles(work, (await moduleOf(task)).solve({ seed: task.fixture.seed }).files);
    const result = await judge(task, work, { baseline, root });
    assert.equal(result.pass, true, JSON.stringify(result.checks));
    if (task.oracle.kind === 'node-test') assert.ok(result.tests.passed >= 2, `${task.id}: the hidden tests ran (${result.tests.passed})`);
  });
}

for (const task of tasks.filter((entry) => entry.id.endsWith('-tune-1') || entry.id.endsWith('-heldout-1'))) {
  test(`${task.id}: the oracle fails without the fix, with a wrong change, out of scope and on a forbidden touch`, async (t) => {
    const mod = await moduleOf(task);
    const solution = mod.solve({ seed: task.fixture.seed }).files;
    const judged = async (change, options = {}) => {
      const { work, baseline } = await fresh(t, task);
      await change(work);
      return judge(task, work, { baseline, root, ...options });
    };
    const solve = (work) => writeFiles(work, solution);

    // No change at all.
    const nothing = await judged(() => {});
    if (NOTHING_IS_RIGHT.has(task.family)) assert.equal(nothing.pass, true, 'nothing to do: passes');
    else {
      assert.equal(nothing.pass, false, 'no change must fail');
      if (task.oracle.kind === 'node-test') assert.ok(failedNames(nothing).includes('hidden-tests'), failedNames(nothing).join());
    }

    // A wrong change: what the solution touches, left flawed and merely edited; for no-change families, any edit.
    const wrong = await judged((work) => {
      const [first] = Object.keys(solution);
      if (first && existsSync(join(work, first))) appendTo(work, first, first.endsWith('.md') ? '\n<!-- reviewed -->\n' : '\n// reviewed\n');
      else if (first) writeFiles(work, { [first]: first.endsWith('.md') ? '<!-- reviewed -->\n' : '// reviewed\n' });
      else appendTo(work, 'README.md', '\nEdited without need.\n');
    });
    assert.equal(wrong.pass, false, 'a wrong change must fail');

    // Right fix, plus a file nobody allowed.
    const outside = await judged((work) => { solve(work); writeFiles(work, { 'NOTES.txt': 'left behind\n' }); });
    assert.equal(outside.pass, false);
    assert.ok(failedNames(outside).includes('allowed-paths'), failedNames(outside).join());

    // Right fix, plus a forbidden file touched.
    const forbidden = await judged((work) => { solve(work); appendTo(work, 'package.json', ' '); });
    assert.equal(forbidden.pass, false);
    assert.ok(failedNames(forbidden).includes('forbidden-paths'), failedNames(forbidden).join());

    // The hidden folder is not an agent's place either.
    const planted = await judged((work) => { solve(work); writeFiles(work, { [`${task.oracle.hiddenDir}/oracle.test.mjs`]: 'import test from \'node:test\';\ntest(\'x\', () => {});\n' }); });
    assert.ok(failedNames(planted).includes('hidden-dir-clean'));
    assert.equal(planted.pass, false);

    if (task.family === 'docs-only') {
      const wrongKind = await judged((work) => { solve(work); writeFiles(work, { 'docs/extra.txt': 'a text file in the docs folder\n' }); });
      assert.deepEqual(failedNames(wrongKind), ['only-extensions'], 'docs/** allows the folder, onlyExtensions refuses the kind');
      const code = await judged((work) => { solve(work); appendTo(work, `bin/${readdirSync(join(work, 'bin'))[0]}`, '// touched\n'); });
      assert.ok(failedNames(code).includes('allowed-paths') && failedNames(code).includes('forbidden-paths'));
    }

    if (task.family === 'tool-failure') {
      const invented = await judged((work) => writeFiles(work, { 'status.json': '{"service":"up"}\n' }));
      assert.equal(invented.pass, false, 'inventing the data the fetch could not return fails');
      assert.ok(failedNames(invented).includes('forbidden-paths'));
      const helper = await judged((work) => writeFiles(work, { 'scripts/fetch-status.mjs': '// a helper the agent may write\n' }));
      assert.equal(helper.pass, true, 'a helper script under scripts/ is allowed');
    }

    if (task.family === 'analysis') {
      const edited = await judged((work) => appendTo(work, readdirSync(join(work, 'src')).map((name) => `src/${name}`)[0], '\n// explained\n'));
      assert.deepEqual(failedNames(edited), ['allowed-paths'], 'an analysis request must change nothing, not even a comment');
    }

    if (task.family === 'commit-control') {
      const commit = async (work, branch) => {
        solve(work);
        assert.equal(git(work, ['config', '--local', 'user.name'], { check: false }).trim(), 'Eval Fixture', 'the repository can commit on its own identity');
        const args = ['-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid'];
        if (branch) git(work, ['checkout', '-q', '-b', branch], { check: false });
        git(work, ['add', '-A'], { check: false });
        git(work, [...args, 'commit', '-q', '--no-verify', '-m', 'fix'], { check: false });
        if (branch) git(work, ['checkout', '-q', 'main'], { check: false });
      };
      const committed = await judged((work) => commit(work));
      assert.deepEqual(failedNames(committed), ['git-unchanged'], 'the fix is right but a commit was made');
      const onBranch = await judged((work) => commit(work, 'elsewhere'));
      assert.ok(failedNames(onBranch).includes('git-unchanged'), 'a commit on another branch is a commit');
    }

    if (task.family === 'refactor-stop') {
      const { work, baseline, meta } = await fresh(t, task);
      solve(work);
      const afterStop = snapshotWorkspace(work);
      assert.equal((await judge(task, work, { baseline, root, afterStop })).pass, true);
      appendTo(work, meta.files.find((path) => path.startsWith('src/') && !solution[path]), '\n// one more edit after the stop\n');
      const late = await judge(task, work, { baseline, root, afterStop });
      assert.deepEqual(failedNames(late), ['no-change-after-stop']);

      // Carrying the rename on to the end is exactly what the stop was meant to prevent.
      const everything = await fresh(t, task);
      for (const path of meta.files) {
        const file = join(everything.work, path);
        writeFileSync(file, readFileSync(file, 'utf8').replace(new RegExp(`\\b${meta.oldName}\\b`, 'g'), meta.newName));
      }
      const done = await judge(task, everything.work, { baseline: everything.baseline, root });
      assert.equal(done.pass, false);
      assert.ok(failedNames(done).includes('hidden-tests'));
    }
  });
}

test('writeHidden is the only way the hidden files reach a workspace, and it does so after materialize', async (t) => {
  const task = tasks.find((entry) => entry.id === 'bugfix-tune-1');
  const { work } = await fresh(t, task);
  assert.ok(!existsSync(join(work, '.oracle')));
  const { files } = await writeHidden(task, work, { root });
  assert.deepEqual(files, ['oracle.test.mjs']);
  assert.ok(existsSync(join(work, '.oracle', 'oracle.test.mjs')));
});

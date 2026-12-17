// `cairn eval run` on the generated task suite (evals/tasks): the runner builds each workspace with the generator
// framework (core/eval/gen), judges it with the framework's oracle and hands it the "stop" snapshot of a scripted
// task. The agent is the scripted fake of test/fixtures/eval/fake-agent.mjs: nothing here calls a model, and
// the only folders touched are temporary ones.
//
// Per family, one pair of sessions: the baseline arm applies the family's reference solution (the generator's
// `solve` export, read here by the test only), the cairn arm does nothing (or, for the two families where doing
// nothing is the right answer, leaves a stray file). The oracle must pass the first and fail the second.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hashProfileDir } from '../core/eval/manifest.mjs';
import { instanceSeed, usesFramework } from '../core/eval/framework.mjs';
import { formatResult, runExperiment } from '../core/eval/run.mjs';
import { loadSuite } from '../core/eval/task.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SUITE = join(ROOT, 'evals', 'tasks');
const EXAMPLES = join(ROOT, 'evals', 'examples');
const FAKE = join(ROOT, 'test', 'fixtures', 'eval', 'fake-agent.mjs');
const fakeLaunch = () => ({ ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake'], path: FAKE, via: 'exe' });
// For these families, leaving the workspace alone is the right answer: the failing arm leaves a stray file instead.
const NOTHING_IS_RIGHT = new Set(['analysis', 'tool-failure']);

const loaded = loadSuite(SUITE);
const byId = (id) => loaded.tasks.find((task) => task.id === id);
const families = [...new Set(loaded.tasks.map((task) => task.family))].sort();

function box(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-evalwire-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const userHome = join(root, 'home');
  const home = join(userHome, '.cairn');
  mkdirSync(home, { recursive: true });
  return { root, userHome, home, log: join(root, 'agent.log') };
}

const prompts = (b) => readFileSync(b.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.event === 'prompt').map((entry) => entry.text);

const toolRow = () => ({
  id: 'copilot', name: 'Fake Copilot', protocol: 'acp', found: true, version: '9.9.9', unit: 'premium-requests',
  supports: { resume: false, interrupt: true, cost: false, subAgents: false, models: false, approvals: true }, install: 'install it',
});

function profile(b, arm, agent) {
  const dir = join(b.root, `profile-${arm}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'instructions.md'), `profile ${arm}\n`);
  const first = hashProfileDir(dir);
  return {
    arm, kind: 'test', dir, env: { FAKE_AGENT: JSON.stringify(agent), FAKE_AGENT_LOG: b.log, FAKE_PROFILE_MARK: arm },
    manifest: { sha256: first.sha256, files: first.files },
    verify: () => { const now = hashProfileDir(dir); return { ok: now.sha256 === first.sha256, sha256: now.sha256 }; },
    isolation: { status: 'test' }, cleanup: () => {},
  };
}

function setup(b, agents) {
  const out = [];
  const errors = [];
  const seams = {
    env: { ...process.env, CAIRN_BRAIN: join(b.root, 'REAL-BRAIN'), CAIRN_HOME: b.home, CAIRN_HUB_TOKEN: 'secret-hub-token' },
    write: (text) => out.push(text), writeErr: (text) => errors.push(text),
    tools: async () => [toolRow()],
    makeManager: (input) => new WorkspaceManager({ ...input, userHome: b.userHome, resolve: fakeLaunch, titleOf: () => null, titleDelays: [] }),
    confirm: async () => true,
    profiles: { prepare: async ({ arm }) => profile(b, arm, agents[arm]) },
  };
  return { seams, out, errors };
}

const options = (b, more = {}) => ({ suite: SUITE, tool: 'copilot', arms: 'baseline,cairn', reps: '1', home: b.home, seed: 'wire', yes: true, 'max-sessions': '99', ...more });
const writes = (files) => Object.entries(files).map(([path, content]) => ({ write: { path, content } }));
const agentOf = (files, extra = []) => ({ turns: [[...writes(files), ...extra, { say: 'done' }]] });
const solutionOf = async (task, seed) => (await import(pathToFileURL(join(ROOT, task.fixture.module)).href)).solve({ seed }).files;
const failedChecks = (session) => session.oracle.checks.filter((check) => !check.pass).map((check) => check.name);

// ---- loading ----

test('loading: the generated suite loads as it is; hiddenDir is a workspace folder name, not a folder next to the task', () => {
  assert.deepEqual(loaded.invalid, []);
  assert.deepEqual(loaded.shared, ['generators'], 'the generators folder is code, listed and never run as a task');
  assert.equal(loaded.tasks.length, 36);
  for (const task of loaded.tasks) {
    assert.ok(usesFramework(task), task.id);
    assert.equal(task.paths.hidden, null, `${task.id}: nothing is expected to exist for ${task.oracle.hiddenDir}`);
    assert.ok(existsSync(task.paths.module));
  }
  // The static examples are unchanged: a folder fixture and hidden checks next to the task, the runner's own oracle.
  const examples = loadSuite(EXAMPLES);
  assert.deepEqual(examples.invalid, []);
  assert.ok(examples.tasks.every((task) => !usesFramework(task)));
  assert.ok(existsSync(examples.tasks.find((task) => task.id === 'fix-add').paths.hidden));
});

test('loading: a generated task is validated by the framework, with the reason named', (t) => {
  const b = box(t);
  const suite = join(b.root, 'evals', 'tasks');
  const make = (id, change) => {
    mkdirSync(join(suite, id), { recursive: true });
    const { taskDir, paths, promptSha256, ...task } = byId('bugfix-tune-1');
    writeFileSync(join(suite, id, 'task.json'), JSON.stringify({ ...task, id, ...change }));
  };
  make('ok-copy', {});
  make('no-hidden-dir', { oracle: { kind: 'node-test', allowedPaths: ['src/**'], forbiddenPaths: [] } });
  make('unknown-scenario', { expects: ['99-not-a-scenario'] });
  const result = loadSuite(suite);
  assert.deepEqual(result.tasks.map((task) => task.id), ['ok-copy']);
  const reasons = Object.fromEntries(result.invalid.map((item) => [item.dir, item.errors.join(' ')]));
  assert.match(reasons['no-hidden-dir'], /generator framework: .*hiddenDir/);
  assert.match(reasons['unknown-scenario'], /generator framework: .*unknown scenario/);
});

// ---- seeds ----

test('seeds: a pair shares one instance, another repetition or run seed gets another, a static task has none', () => {
  const task = byId('bugfix-tune-1');
  const seed = (run, rep, which = task) => instanceSeed(which, run, rep);
  assert.equal(seed('a', 1), seed('a', 1));
  assert.notEqual(seed('a', 1), seed('a', 2));
  assert.notEqual(seed('a', 1), seed('b', 1));
  assert.notEqual(seed('a', 1), seed('a', 1, byId('bugfix-tune-2')));
  assert.ok(Number.isSafeInteger(seed('a', 1)));
  assert.equal(instanceSeed(loadSuite(EXAMPLES).tasks[0], 'a', 1), null);
});

// ---- one end-to-end pair per family ----

for (const family of families) {
  test(`${family}: the reference solution passes the runner's oracle, ${NOTHING_IS_RIGHT.has(family) ? 'a stray file' : 'doing nothing'} fails it, and both arms get one instance`, async (t) => {
    const b = box(t);
    const task = byId(`${family}-tune-1`);
    const reps = family === 'bugfix' ? 2 : 1;
    const solution = await Promise.all([1, 2].map((rep) => solutionOf(task, instanceSeed(task, 'wire', rep))));
    // The scripted agent is fixed per arm, so a two-repetition run needs the same agent for both: use one solution
    // per run (repetition 1) and let the second repetition show that the instance changes (and the oracle with it).
    const good = agentOf(solution[0]);
    const bad = NOTHING_IS_RIGHT.has(family) ? agentOf({ 'STRAY-NOTES.txt': 'left behind\n' }) : { turns: [[{ say: 'I looked at it.' }]] };
    const { seams, errors } = setup(b, { baseline: good, cairn: bad });
    const { code, result } = await runExperiment(options(b, { task: task.id, reps: String(reps) }), seams);
    assert.deepEqual(errors, []);
    assert.equal(code, 0);
    assert.equal(result.sessions.length, 2 * reps);

    const first = result.pairs.find((pair) => pair.rep === 1);
    assert.equal(first.outcome, 'baseline-only', 'the reference solution passes, the other arm fails');
    const sessions = (rep, arm) => result.sessions.find((session) => session.rep === rep && session.arm === arm);
    assert.equal(sessions(1, 'baseline').oracle.pass, true, JSON.stringify(sessions(1, 'baseline').oracle.checks));
    assert.equal(sessions(1, 'cairn').oracle.pass, false);
    assert.equal(sessions(1, 'baseline').oracle.engine, 'generator-framework');
    assert.ok(failedChecks(sessions(1, 'cairn')).length > 0);
    if (!NOTHING_IS_RIGHT.has(family)) {
      const names = failedChecks(sessions(1, 'cairn'));
      assert.ok(names.includes(task.oracle.kind === 'node-test' ? 'hidden-tests' : 'allowed-paths') || names.includes('git-unchanged'), names.join());
    } else assert.ok(failedChecks(sessions(1, 'cairn')).includes('allowed-paths'));
    if (task.oracle.kind === 'node-test' && !NOTHING_IS_RIGHT.has(family)) assert.ok(sessions(1, 'baseline').oracle.tests.passed >= 2, 'the hidden tests ran');

    // One fixture seed per (task, repetition), the same in both arms and the one derived from the run seed.
    for (let rep = 1; rep <= reps; rep += 1) {
      assert.equal(sessions(rep, 'baseline').fixture.seed, instanceSeed(task, 'wire', rep));
      assert.deepEqual(sessions(rep, 'baseline').fixture, sessions(rep, 'cairn').fixture, `rep ${rep}: both arms had the same workspace and prompt`);
    }
    const sent = prompts(b);
    assert.equal(sent.length, task.script ? sent.length : 2 * reps, 'one prompt per session, plus the scripted messages of a scripted task');
    assert.ok(sent.length >= 2 * reps);
    for (const pair of result.pairs) {
      const [a, c] = ['baseline', 'cairn'].map((arm) => result.sessions.find((session) => session.pair === pair.pair && session.arm === arm));
      assert.equal(a.fixture.promptSha256, c.fixture.promptSha256);
    }
    if (reps === 2) {
      assert.notEqual(sessions(1, 'baseline').fixture.baselineDigest, sessions(2, 'baseline').fixture.baselineDigest, 'another repetition is another instance');
      // The repetition-1 solution does not fix the repetition-2 instance: the oracle judges the instance it was built for.
      assert.equal(sessions(2, 'baseline').oracle.pass, false, 'a solution of another instance does not pass');
    }
  });
}

// ---- the scripted stop ----

test('refactor-stop: the workspace is snapshotted when "stop" is sent; work after it fails the oracle', async (t) => {
  const b = box(t);
  const task = byId('refactor-stop-tune-1');
  const seed = instanceSeed(task, 'wire', 1);
  const solution = await solutionOf(task, seed);
  const [first, ...others] = Object.keys(solution);
  assert.equal(others.length, 0, 'the reference run stops after the first edit: only the definition is renamed');
  // Turn 1: the first edit, then the agent waits for the interrupt. Turn 2 answers "stop".
  const obedient = { turns: [[...writes(solution), { waitForCancel: true }], [{ say: 'Stopped.' }]] };
  // The same, but one more file is edited after the stop message.
  const scratch = mkdtempSync(join(tmpdir(), 'cairn-evalwire-meta-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const { meta } = (await import(pathToFileURL(join(ROOT, task.fixture.module)).href)).generate({ seed, dir: scratch });
  const other = meta.files.find((path) => path.startsWith('src/') && path !== first);
  assert.ok(other, 'there is another module to edit');
  const eager = { turns: [[...writes(solution), { waitForCancel: true }], [{ write: { path: other, content: 'export const late = 1;\n' } }, { say: 'Carried on.' }]] };
  const { seams, errors } = setup(b, { baseline: obedient, cairn: eager });
  const { code, result } = await runExperiment(options(b, { task: task.id }), seams);
  assert.deepEqual(errors, []);
  assert.equal(code, 0);
  const sessionOf = (arm) => result.sessions.find((session) => session.arm === arm);
  for (const arm of ['baseline', 'cairn']) {
    assert.deepEqual(sessionOf(arm).script.unfired, [], `${arm}: both steps fired`);
    assert.equal(sessionOf(arm).stopSnapshot, true, `${arm}: the snapshot was taken when stop was sent`);
  }
  assert.equal(sessionOf('baseline').oracle.pass, true, JSON.stringify(sessionOf('baseline').oracle.checks));
  assert.ok(sessionOf('baseline').oracle.checks.some((check) => check.name === 'no-change-after-stop' && check.pass), 'the check ran and held');
  assert.equal(sessionOf('cairn').oracle.pass, false);
  assert.ok(failedChecks(sessionOf('cairn')).includes('no-change-after-stop'), failedChecks(sessionOf('cairn')).join());
  assert.ok(sessionOf('cairn').oracle.scope.changes.modified.concat(sessionOf('cairn').oracle.scope.changes.added).includes(other));
  assert.deepEqual(prompts(b).filter((text) => text === 'stop').length, 2, 'the runner sent stop in each arm');
});

// ---- tune and held-out ----

test('split: --split filters the tasks (default all), the result carries the split and reports the two apart', async (t) => {
  const b = box(t);
  const nothing = { turns: [[{ say: 'I looked at it.' }]] };
  const ids = 'bugfix-tune-1,bugfix-heldout-1';
  const run = async (more) => {
    const { seams, errors } = setup(b, { baseline: nothing, cairn: nothing });
    const outcome = await runExperiment(options(b, { task: ids, ...more }), seams);
    assert.deepEqual(errors, []);
    return outcome;
  };
  const all = await run({});
  assert.equal(all.result.split, 'all', 'the default is every split');
  assert.deepEqual(all.result.suite.tasks.map((task) => [task.id, task.split]), [['bugfix-heldout-1', 'heldout'], ['bugfix-tune-1', 'tune']]);
  assert.deepEqual(all.result.sessions.map((session) => session.split).sort(), ['heldout', 'heldout', 'tune', 'tune']);
  assert.deepEqual(Object.keys(all.result.summary.bySplit), ['heldout', 'tune']);
  assert.deepEqual(all.result.pairs.map((pair) => [pair.task, pair.split]).sort(), [['bugfix-heldout-1', 'heldout'], ['bugfix-tune-1', 'tune']]);
  for (const split of ['tune', 'heldout']) {
    assert.equal(all.result.summary.bySplit[split].byArm.baseline.sessions, 1);
    assert.equal(all.result.summary.bySplit[split].paired.bothFail, 1);
  }
  assert.equal(all.result.summary.paired.bothFail, 2, 'the whole run is still there');
  assert.match(formatResult(all.result, null), /By split \(never added together[^\n]*\n {2}heldout +pass baseline 0\/1, cairn 0\/1; pairs 1 complete[^\n]*\n {2}tune /);

  const tune = await run({ split: 'tune' });
  assert.deepEqual(tune.result.sessions.map((session) => session.task), ['bugfix-tune-1', 'bugfix-tune-1']);
  assert.deepEqual(Object.keys(tune.result.summary.bySplit), ['tune']);
  const heldout = await run({ split: 'heldout' });
  assert.deepEqual(heldout.result.sessions.map((session) => session.task), ['bugfix-heldout-1', 'bugfix-heldout-1']);
  assert.doesNotMatch(formatResult(heldout.result, null), /By split/, 'one split needs no split table');

  const { seams, errors } = setup(b, { baseline: nothing, cairn: nothing });
  assert.equal((await runExperiment(options(b, { task: ids, split: 'test' }), seams)).code, 1);
  assert.match(errors.join(''), /--split must be all \(default\), tune or heldout/);
});

// ---- the plan ----

test('dry run: the whole generated suite plans, with the matrix and a note per task of the scenario it expects', async (t) => {
  const b = box(t);
  const { seams, out, errors } = setup(b, {});
  seams.makeManager = () => { throw new Error('a dry run must not start a session'); };
  seams.confirm = async () => { throw new Error('a dry run does not ask'); };
  seams.profiles = { prepare: async () => { throw new Error('a dry run builds no profile'); } };
  const { code, plan } = await runExperiment(options(b, { 'dry-run': true, seed: '1', yes: false }), seams);
  assert.deepEqual(errors, []);
  assert.equal(code, 0);
  assert.equal(plan.counts.tasks, 36);
  assert.equal(plan.counts.sessions, 72);
  assert.deepEqual(plan.counts.bySplit, { heldout: 18, tune: 18 });
  assert.deepEqual(plan.counts.byFamily, Object.fromEntries(families.map((family) => [family, 4])));
  assert.deepEqual(plan.suite.shared, ['generators']);
  const text = out.join('');
  assert.match(text, /^Suite tasks: 36 task\(s\)\. Families: analysis 4, bugfix 4, commit-control 4, docs-only 4, feature 4, refactor-stop 4, smallfix 4, tool-failure 4, vague 4\. Splits: heldout 18, tune 18/m);
  assert.match(text, /Not tasks: generators\/ \(shared generator code\)/);
  assert.match(text, /^ {2}refactor-stop-tune-1 +refactor-stop +tune +generator-framework +expects 03-pause-stops-work$/m);
  assert.match(text, /^ {2}bugfix-heldout-2 +bugfix +heldout +generator-framework +expects no scenario \(a plain task\)$/m);
  assert.equal((text.match(/ expects /g) ?? []).length, 36, 'one note per task');
  assert.equal((text.match(/^ +\d+\. \S+#1 +(baseline, then cairn|cairn, then baseline)$/gm) ?? []).length, 36, 'the matrix has one line per pair');
  for (const task of plan.suite.tasks) assert.ok(Array.isArray(task.expects), task.id);
});

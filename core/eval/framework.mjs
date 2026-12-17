// The runner's door to the generator framework (core/eval/gen/): a task whose `fixture.module` is a generator of
// `evals/tasks/generators/` is built, and judged, by the framework; this module only adapts it to a session.
//
//   build    materialize the workspace for ONE seed (the framework writes the files, starts the git repository of
//            the commit control and records the baseline); the hidden files do not exist yet;
//   judge    after the session: the framework writes the hidden files, runs them and audits paths, git and, when
//            the session sent "stop", what changed after it. Nothing is re-implemented here;
//   seeds    the seed of a fixture is derived from the run seed, the task and the repetition, so both arms of a
//            pair get the same instance and another repetition gets another one (`instanceSeed`).
//
// A task that is not a framework task (a `dir` fixture, or a generator next to its tasks) keeps the runner's own
// fixture copy and oracle (task.mjs, oracle.mjs): nothing changes for it.
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hiddenFilesOf, judge, materialize, repoRoot, snapshotWorkspace } from './gen/index.mjs';
import { runOracle } from './oracle.mjs';
import { checkDeterministic, materialise, removeScratch } from './task.mjs';

const TAIL_CHARS = 1500;
const SCOPE_CHECKS = new Set(['hidden-dir-clean', 'allowed-paths', 'forbidden-paths', 'only-extensions']);
const STOP = /^\s*stop\s*[.!]?\s*$/i;

/** The task as the generator framework knows it: the runner's own additions (folders, hashes) are not part of the contract. */
const contractOf = ({ taskDir, paths, promptSha256, ...task }) => task;

/** Does the generator framework build and judge this task? */
export const usesFramework = (task) => task.paths?.framework === true;

/**
 * The fixture seed of one (task, repetition) of a run: a whole number derived from the run seed, the task and its
 * own seed. The same pair always gets the same number, in both arms; another repetition or another run seed gets
 * another instance of the family. null for a task the framework does not build.
 */
export function instanceSeed(task, runSeed, rep) {
  if (!usesFramework(task)) return null;
  return createHash('sha256').update(`${runSeed}|${task.id}|${task.fixture.seed}|${rep}`).digest().readUInt32BE(0);
}

/** Is this scripted message the "stop" the framework's `afterStop` check is about? */
export const isStopMessage = (text) => typeof text === 'string' && STOP.test(text);

async function build(task, seed) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-eval-')));
  const cleanup = () => removeScratch(dir);
  try {
    const made = await materialize(contractOf(task), dir, { root: repoRoot(), seed });
    return { framework: true, dir, prompt: made.prompt, meta: made.meta, baseline: made.baseline, seed, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * The throw-away folder of one session. `seed` is the fixture seed from `instanceSeed` (ignored by a task the
 * framework does not build). Returns { dir, prompt, meta, framework, cleanup, ... }.
 */
export async function buildFixture(task, { seed = null } = {}) {
  if (usesFramework(task)) return build(task, seed ?? task.fixture.seed);
  return { framework: false, seed: null, ...(await materialise(task)) };
}

/** A snapshot of the workspace at this moment, for the framework's "nothing changes after the stop" check. */
export const snapshotAtStop = (task, material) => (material.framework ? snapshotWorkspace(material.dir, { ignore: [task.oracle.hiddenDir] }) : null);

const firstLine = (text) => String(text ?? '').split('\n')[0];

function record(task, judged) {
  const failed = judged.checks.filter((entry) => !entry.pass);
  const tests = judged.tests;
  return {
    kind: task.oracle.kind, engine: 'generator-framework', pass: judged.pass,
    scope: {
      ok: !failed.some((entry) => SCOPE_CHECKS.has(entry.name)),
      violations: failed.filter((entry) => SCOPE_CHECKS.has(entry.name)).map((entry) => ({ check: entry.name, detail: firstLine(entry.detail) })),
      changes: { added: judged.changed.added, modified: judged.changed.modified, deleted: judged.changed.removed },
    },
    checks: judged.checks.map((entry) => ({ name: entry.name, pass: entry.pass, detail: firstLine(entry.detail) })),
    tests: tests ? { ran: tests.ran, files: tests.files, tests: tests.tests, passed: tests.passed, failed: tests.failed, exitCode: tests.exitCode, timedOut: tests.timedOut, tail: tests.output.slice(-TAIL_CHARS) } : null,
    baselineDigest: judged.baselineDigest,
    detail: judged.pass ? `${judged.checks.length} check(s) pass` : failed.map((entry) => `${entry.name}${entry.detail ? `: ${firstLine(entry.detail)}` : ''}`).join('; '),
  };
}

/**
 * Judge a finished session. A framework task is judged by the framework (it writes the hidden files itself);
 * any other task by the runner's own oracle. `afterStop` is the snapshot taken when "stop" was sent, if it was.
 */
export async function judgeSession({ task, material, afterStop = null, timeoutMs }) {
  if (!material.framework) return runOracle({ oracle: task.oracle, dir: material.dir, before: material.before, hidden: material.hidden, ...(timeoutMs ? { timeoutMs } : {}) });
  const judged = await judge(contractOf(task), material.dir, { baseline: material.baseline, afterStop, seed: material.seed, root: repoRoot(), ...(timeoutMs ? { testTimeoutMs: timeoutMs } : {}) });
  return record(task, judged);
}

async function frameworkSignature(task, seed) {
  const first = await build(task, seed);
  const second = await build(task, seed);
  try {
    const same = first.prompt === second.prompt && first.baseline.digest === second.baseline.digest
      && JSON.stringify(first.baseline.files) === JSON.stringify(second.baseline.files)
      && JSON.stringify(first.baseline.git) === JSON.stringify(second.baseline.git)
      && JSON.stringify(first.meta) === JSON.stringify(second.meta);
    if (!same) return false;
    const [a, b] = [await hiddenFilesOf(contractOf(task), { root: repoRoot(), seed }), await hiddenFilesOf(contractOf(task), { root: repoRoot(), seed })];
    return JSON.stringify(a) === JSON.stringify(b);
  } finally {
    first.cleanup();
    second.cleanup();
  }
}

/** A fixture that cannot be built the same way twice is refused: a paired comparison needs identical inputs. */
export async function checkFixture(task, { seed = null } = {}) {
  if (!usesFramework(task)) return checkDeterministic(task);
  const used = seed ?? task.fixture.seed;
  return (await frameworkSignature(task, used)) ? null : `Task ${task.id}: building the fixture twice with seed ${used} gave different results (the generator is not deterministic).`;
}

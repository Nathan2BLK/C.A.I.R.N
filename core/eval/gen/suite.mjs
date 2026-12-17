// The committed task suite: evals/tasks/<id>/task.json files built from the families in
// evals/tasks/generators/*.mjs. Each generator module exports `generate` (the contract) and `spec` (the
// family's oracle, approvals, script and seeds), so a task.json is never written by hand and can never
// disagree with its generator: `node scripts/gen-eval-tasks.mjs` writes them, `--check` fails when one is stale.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeTree } from './files.mjs';
import { GENERATORS_DIR, TASKS_DIR, TASK_SCHEMA, loadTasks, materialize, repoRoot, validateTask, scenarioIdsOf } from './task.mjs';

/** Seeds of the tune split and of the held-out split never overlap: a family draws its variants from these ranges. */
export const SEED_RANGES = Object.freeze({ tune: [1000, 1999], heldout: [9000, 9999] });

const generatorFiles = (root) => readdirSync(join(root, ...GENERATORS_DIR.split('/')))
  .filter((name) => name.endsWith('.mjs') && !name.startsWith('_')).sort();

/** The generator modules of the suite as { file, module, spec }. */
export async function loadGenerators(root = repoRoot()) {
  const out = [];
  for (const file of generatorFiles(root)) {
    const module = await import(pathToFileURL(join(root, ...GENERATORS_DIR.split('/'), file)).href);
    if (typeof module.generate !== 'function') throw new Error(`${GENERATORS_DIR}/${file} must export generate({ seed, dir }).`);
    const problems = specProblems(module.spec, file);
    if (problems.length) throw new Error(`${GENERATORS_DIR}/${file}: ${problems.join(' ')}`);
    out.push({ file, module, spec: module.spec });
  }
  return out;
}

function specProblems(spec, file) {
  if (!spec || typeof spec !== 'object') return ['it must export a `spec` object.'];
  const problems = [];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(spec.family ?? '')) problems.push('spec.family must be lower-case letters, digits and dashes.');
  else if (spec.family !== file.replace(/\.mjs$/, '')) problems.push('spec.family must equal the file name.');
  for (const split of Object.keys(SEED_RANGES)) {
    const seeds = spec.seeds?.[split];
    const [low, high] = SEED_RANGES[split];
    if (!Array.isArray(seeds) || seeds.length < 2) problems.push(`spec.seeds.${split} needs at least two seeds (two variants).`);
    else if (new Set(seeds).size !== seeds.length || seeds.some((seed) => !Number.isInteger(seed) || seed < low || seed > high)) {
      problems.push(`spec.seeds.${split} must be distinct integers from ${low} to ${high}.`);
    }
  }
  return problems;
}

/** The task documents the suite should hold, in id order: [{ id, task }]. */
export async function buildSuite({ root = repoRoot() } = {}) {
  const tasks = [];
  for (const { file, spec } of await loadGenerators(root)) {
    for (const split of Object.keys(SEED_RANGES)) {
      spec.seeds[split].forEach((seed, index) => {
        const task = {
          schema: TASK_SCHEMA,
          id: `${spec.family}-${split}-${index + 1}`,
          family: spec.family,
          split,
          prompt: '(set below)',
          fixture: { kind: 'generator', module: `${GENERATORS_DIR}/${file}`, seed },
          oracle: spec.oracle,
          approvals: spec.approvals,
          ...(spec.script ? { script: spec.script } : {}),
          expects: spec.expects,
          timeoutSec: spec.timeoutSec,
          maxTurns: spec.maxTurns,
        };
        tasks.push(task);
      });
    }
  }
  const scenarioIds = scenarioIdsOf(root);
  const out = [];
  for (const task of tasks) {
    const problems = validateTask(task, { scenarioIds });
    if (problems.length) throw new Error(`${task.id}: ${problems.join(' ')}`);
    const scratch = mkdtempSync(join(tmpdir(), 'cairn-eval-suite-'));
    try {
      const { prompt } = await materialize(task, join(scratch, 'work'), { root });
      out.push({ id: task.id, task: { ...task, prompt } });
    } finally {
      removeTree(scratch);
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export const renderTask = (task) => `${JSON.stringify(task, null, 2)}\n`;

const generatedIds = (root) => loadTasks({ root }).filter((task) => task.fixture.kind === 'generator').map((task) => task.id);

/** Compare the suite on disk with what the generators build. Returns { problems } (empty when they agree). */
export async function checkSuite({ root = repoRoot() } = {}) {
  const wanted = await buildSuite({ root });
  const problems = [];
  const ids = new Set(wanted.map((item) => item.id));
  for (const { id, task } of wanted) {
    const file = join(root, ...TASKS_DIR.split('/'), id, 'task.json');
    if (!existsSync(file)) problems.push(`${id}: task.json is missing (run node scripts/gen-eval-tasks.mjs).`);
    else if (readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== renderTask(task)) problems.push(`${id}: task.json is out of date (run node scripts/gen-eval-tasks.mjs).`);
  }
  for (const id of generatedIds(root)) if (!ids.has(id)) problems.push(`${id}: no generator builds this task any more (run node scripts/gen-eval-tasks.mjs).`);
  return { problems, count: wanted.length };
}

/** Write every task.json and remove those of generator tasks no generator builds. Returns { written, removed }. */
export async function writeSuite({ root = repoRoot() } = {}) {
  const wanted = await buildSuite({ root });
  const ids = new Set(wanted.map((item) => item.id));
  const removed = [];
  for (const id of generatedIds(root)) {
    if (ids.has(id)) continue;
    rmSync(join(root, ...TASKS_DIR.split('/'), id), { recursive: true, force: true });
    removed.push(id);
  }
  for (const { id, task } of wanted) {
    const dir = join(root, ...TASKS_DIR.split('/'), id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'task.json'), renderTask(task), 'utf8');
  }
  return { written: wanted.map((item) => item.id), removed };
}

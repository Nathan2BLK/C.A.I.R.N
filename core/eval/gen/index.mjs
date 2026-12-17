// Deterministic task generators and oracles for controlled agent experiments. See docs/EVAL.md,
// "Task suites and generators".
export { createRng, seedToUint32 } from './prng.mjs';
export { diffSnapshots, globToRegExp, matchesAny, safeRelativePath, snapshot as snapshotWorkspace } from './files.mjs';
export {
  BASELINE_SCHEMA, GENERATORS_DIR, ORACLE_KINDS, SCRIPT_ACTIONS, SPLITS, TASKS_DIR, TASK_SCHEMA,
  hiddenFilesOf, loadTask, loadTasks, materialize, repoRoot, validateTask, writeHidden,
} from './task.mjs';
export { DEFAULT_TEST_TIMEOUT_MS, judge, runHiddenTests } from './judge.mjs';
export { SEED_RANGES, buildSuite, checkSuite, loadGenerators, renderTask, writeSuite } from './suite.mjs';

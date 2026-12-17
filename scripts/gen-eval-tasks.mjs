#!/usr/bin/env node
// Writes evals/tasks/<id>/task.json from the generator families in evals/tasks/generators/.
//   node scripts/gen-eval-tasks.mjs           write (and remove task.json files no generator builds)
//   node scripts/gen-eval-tasks.mjs --check   fail when a task.json is missing or out of date (nothing is written)
// Offline, no model calls. See docs/EVAL.md, "Task suites and generators".
import { checkSuite, writeSuite } from '../core/eval/gen/index.mjs';

const check = process.argv.includes('--check');
if (check) {
  const { problems, count } = await checkSuite();
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`eval tasks: ${count} task.json files are up to date.`);
} else {
  const { written, removed } = await writeSuite();
  console.log(`eval tasks: wrote ${written.length} task.json files${removed.length ? `, removed ${removed.length}` : ''}.`);
}

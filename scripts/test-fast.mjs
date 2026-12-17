#!/usr/bin/env node
// `npm run test:fast`: the suite without its slowest, broadest files (the chaos suite, the brain bench,
// the clean-profile end-to-end run, the every-`--json`-command sweep and the performance budgets). It is
// what the pre-push hook runs, so a push takes a couple of minutes instead of the whole suite; CI still runs
// everything (`npm test`) on Linux and Windows before a merge. Extra arguments go to `node --test`.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SLOW = [/^chaos-/, /^brain-bench\./, /^e2e-/, /^json-schema-ids\./, /^hub-performance\./, /^eval-task-suite\./, /^eval-wire\./];

const root = fileURLToPath(new URL('..', import.meta.url));
export const fastFiles = () => readdirSync(join(root, 'test'))
  .filter((name) => name.endsWith('.test.mjs') && !SLOW.some((pattern) => pattern.test(name)))
  .sort()
  .map((name) => join('test', name));

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...fastFiles()], { cwd: root, stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

// The oracle: judges a finished session from the folder alone, never by asking a model.
//
//   1. scope   what the agent changed (added, modified, deleted files, from a snapshot taken before it started)
//              must match `allowedPaths`, must not match `forbiddenPaths`, and must have an allowed extension;
//   2. tests   for `node-test`, the hidden tests are written into the folder NOW (after the session) and run with
//              `node --test`. Pass needs the tests to pass AND the scope to hold. `files` judges the scope only
//              (so `allowedPaths: []` means "change nothing").
import { execFile } from 'node:child_process';
import { extname } from 'node:path';
import { childEnv } from '../security/child-env.mjs';
import { diffSnapshots, matchesAny, snapshotDir, writeHidden } from './task.mjs';

const TAIL_CHARS = 1500;
// Hidden files that are run: *.test.*, *.spec.*, *.check.* or anything under test/, tests/ or checks/. Static hidden
// tests are best named *.check.mjs (or kept under checks/): `node --test` of this repository then does not discover them.
const TEST_FILE = /(^|\/)((tests?|checks?)\/.*|[^/]*\.(test|spec|check)\.[cm]?js)$/i;

/** Which changed paths break the task's rules. */
export function scopeViolations(oracle, changes) {
  const out = [];
  const only = oracle.onlyExtensions?.map((ext) => ext.toLowerCase());
  const check = (kind, paths) => {
    for (const path of paths) {
      if (!matchesAny(oracle.allowedPaths, path)) out.push({ path, change: kind, why: 'outside allowedPaths' });
      else if (matchesAny(oracle.forbiddenPaths, path)) out.push({ path, change: kind, why: 'matches forbiddenPaths' });
      else if (only && !only.includes(extname(path).toLowerCase())) out.push({ path, change: kind, why: `extension not in onlyExtensions (${only.join(', ')})` });
    }
  };
  check('added', changes.added);
  check('modified', changes.modified);
  check('deleted', changes.deleted);
  return out;
}

function runNodeTests(dir, files, { timeoutMs, execFileImpl = execFile }) {
  const started = Date.now();
  return new Promise((done) => {
    const env = childEnv(process.env);
    // An outer `node --test` marks its children; without removing it the inner run does not behave as a runner.
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    execFileImpl(process.execPath, ['--test', ...files], { cwd: dir, env, timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      const text = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
      done({
        ran: true,
        exitCode: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        timedOut: Boolean(error?.killed),
        ms: Date.now() - started,
        tail: text.slice(-TAIL_CHARS),
      });
    });
  });
}

/**
 * Judge the folder `dir` after the session.
 * @param {{ oracle: object, dir: string, before: Map<string,string>, hidden: Map<string, Buffer>, timeoutMs?: number, execFileImpl?: Function }} input
 * @returns {Promise<{ kind: string, pass: boolean, scope: { ok: boolean, violations: object[], changes: object }, tests: object|null, detail: string }>}
 */
export async function runOracle({ oracle, dir, before, hidden, timeoutMs = 120_000, execFileImpl }) {
  const changes = diffSnapshots(before, snapshotDir(dir));
  const violations = scopeViolations(oracle, changes);
  const scope = { ok: violations.length === 0, violations, changes };
  if (oracle.kind === 'files') {
    return { kind: oracle.kind, pass: scope.ok, scope, tests: null, detail: scope.ok ? 'every change is inside the task\'s scope' : `scope: ${violations.slice(0, 5).map((item) => `${item.change} ${item.path} (${item.why})`).join('; ')}` };
  }
  const written = writeHidden(dir, hidden);
  const files = written.filter((path) => TEST_FILE.test(path));
  const tests = await runNodeTests(dir, files, { timeoutMs, execFileImpl });
  const pass = tests.exitCode === 0 && scope.ok;
  const detail = pass ? 'hidden tests pass, scope holds'
    : [tests.exitCode === 0 ? null : (tests.timedOut ? 'hidden tests timed out' : `hidden tests failed (exit ${tests.exitCode})`), scope.ok ? null : `scope: ${violations.slice(0, 5).map((item) => `${item.change} ${item.path} (${item.why})`).join('; ')}`].filter(Boolean).join('; ');
  return { kind: oracle.kind, pass, scope, tests: { ...tests, files: files.length ? files : null }, detail };
}

// Run many `cairn` calls in one child process: the chaos suites (test/chaos-*.test.mjs) make hundreds of
// calls, and one Node start per call would take minutes. Each call goes through the same `main()` the
// `cairn` binary runs, with its own HOME, CAIRN_HOME, TMPDIR and working folder; stdout, stderr, the exit
// code and any crash that escaped `main()` (an uncaught exception or an unhandled rejection: a stack
// trace a user would see) are recorded per call.
//
// runCliBatch(calls) -> results, in order. A call: { args, home, cwd, env, timeoutMs }.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CAIRN_CLI = fileURLToPath(new URL('../../cli/bin/cairn.mjs', import.meta.url));
const CHILD = fileURLToPath(import.meta.url);

/** A stack frame line as Node prints it: "    at fn (file:line:col)". */
export const STACK_TRACE = /^\s+at .+(:\d+:\d+\)?|\(native\)|<anonymous>\)?)$/m;

/** Run `calls` in `workers` child processes (calls are split in contiguous chunks); results keep the order. */
export async function runCliBatch(calls, { workers = 1, timeoutMs = 120_000 } = {}) {
  const size = Math.ceil(calls.length / Math.max(1, workers)) || 1;
  const chunks = [];
  for (let at = 0; at < calls.length; at += size) chunks.push(calls.slice(at, at + size));
  // Windows runners start processes (git, tool lookups) several times slower than Linux ones.
  const budget = process.platform === 'win32' ? timeoutMs * 3 : timeoutMs;
  const results = await Promise.all(chunks.map((chunk) => runChunk(chunk, budget)));
  return results.flat();
}

function runChunk(calls, timeoutMs) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-cli-batch-'));
  const input = join(dir, 'calls.json');
  const output = join(dir, 'results.json');
  writeFileSync(input, JSON.stringify(calls));
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [CHILD, input, output], {
      stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, CAIRN_CLI_BATCH_CHILD: '1' },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    let killed = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        // The child appends one JSON line per finished call: a child killed on the timeout still reports
        // the calls it finished, and the call it was running is named instead of failing the whole batch.
        let done = [];
        try {
          done = readFileSync(output, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
        } catch { /* no call finished */ }
        if (!killed && code !== 0 && !done.length) throw new Error('no results');
        const missing = calls.slice(done.length).map((call, index) => ({
          args: call.args, code: index === 0 ? 'hung' : 'not-run', ms: 0, stdout: '', stderr: '',
          crash: index === 0 ? [`batch child ${killed ? `killed after ${timeoutMs} ms` : `exited ${code}`} while running this call: ${stderr.slice(-500)}`] : [],
        }));
        resolvePromise([...done, ...missing]);
      } catch {
        reject(new Error(`cli batch child exited ${code} without results: ${stderr.slice(-2000)}`));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

async function child([input, output]) {
  const { main } = await import('../../cli/bin/cairn.mjs');
  const calls = JSON.parse(readFileSync(input, 'utf8'));
  const baseEnv = { ...process.env };
  const baseCwd = process.cwd();
  writeFileSync(output, '');
  let current = null;
  const escaped = (kind) => (error) => {
    if (current) current.crash.push(`${kind}: ${error?.stack ?? error}`);
  };
  process.on('uncaughtException', escaped('uncaughtException'));
  process.on('unhandledRejection', escaped('unhandledRejection'));
  const out = process.stdout.write;
  const err = process.stderr.write;
  for (const call of calls) {
    current = { stdout: '', stderr: '', crash: [] };
    for (const key of Object.keys(process.env)) if (!(key in baseEnv)) delete process.env[key];
    Object.assign(process.env, baseEnv, {
      HOME: call.root, USERPROFILE: call.root, CAIRN_HOME: call.home, TMPDIR: call.tmp ?? call.root,
      CAIRN_BRAIN: '', XDG_CONFIG_HOME: join(call.root, '.config'), GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0',
      BROWSER: 'true', CAIRN_NO_OPEN: '1',
    }, call.env ?? {});
    for (const [key, value] of Object.entries(call.env ?? {})) if (value === null) delete process.env[key];
    process.chdir(call.cwd ?? call.root);
    const record = current;
    process.stdout.write = function write(chunk, ...rest) {
      if (record.stdout.length < 200_000) record.stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const done = rest.find((value) => typeof value === 'function');
      if (done) done();
      return true;
    };
    process.stderr.write = function write(chunk, ...rest) {
      if (record.stderr.length < 200_000) record.stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const done = rest.find((value) => typeof value === 'function');
      if (done) done();
      return true;
    };
    // CAIRN_CLI_BATCH_TRACE=<file>: the call running now, to find one that never returns.
    if (process.env.CAIRN_CLI_BATCH_TRACE) appendFileSync(`${process.env.CAIRN_CLI_BATCH_TRACE}.${process.pid}`, `${new Date().toISOString()} ${JSON.stringify(call.args)}\n`);
    const started = Date.now();
    let code;
    try {
      code = await Promise.race([
        main(call.args),
        new Promise((resolveTimeout) => setTimeout(() => resolveTimeout('timeout'), call.timeoutMs ?? 20_000).unref()),
      ]);
    } catch (error) {
      record.crash.push(`main threw: ${error?.stack ?? error}`);
      code = 'threw';
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
    }
    // Let a rejection fired right after the command settle into this call's record.
    await new Promise((resolveTick) => setImmediate(resolveTick));
    appendFileSync(output, `${JSON.stringify({ args: call.args, code, ms: Date.now() - started, ...record })}\n`);
  }
  current = null;
  process.chdir(baseCwd);
  process.exit(0);
}

// `node --test` also loads this file as a test file: only the spawned child runs the calls.
if (process.argv[1] === CHILD && process.env.CAIRN_CLI_BATCH_CHILD === '1') {
  delete process.env.CAIRN_CLI_BATCH_CHILD;
  await child(process.argv.slice(2));
}

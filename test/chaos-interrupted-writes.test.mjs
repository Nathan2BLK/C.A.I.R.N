// Chaos suite, interrupted writes: the process is killed (SIGKILL) in the middle of a write, or just before
// the rename that publishes a new file, as a power cut or a closed laptop would. The atomic write helper
// (core/fs/atomic.mjs) keeps the old file whole; and for the commands that change state, every file that
// existed before is either untouched or completely written, doctor still answers calmly, and the same
// command run again succeeds.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';

import { CAIRN_CLI, STACK_TRACE } from './support/cli-batch.mjs';
import { makeTemplate } from './support/chaos-home.mjs';

const PRELOAD = fileURLToPath(new URL('./support/crash-preload.mjs', import.meta.url));
const ATOMIC = fileURLToPath(new URL('../core/fs/atomic.mjs', import.meta.url));

function node(args, { env = {}, cwd } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(PRELOAD).href, ...args], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code, rawSignal) => {
      const signal = rawSignal ?? (stderr.includes('CAIRN_CRASH_CUT') ? 'SIGKILL' : null);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

/* ---------- the atomic write helper ---------- */

const scratch = mkdtempSync(join(tmpdir(), 'cairn-chaos-crash-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

for (const mode of ['write', 'rename']) {
  test(`writeFileAtomic killed during the ${mode}: the old file stays whole, and the next write works`, async () => {
    const dir = mkdtempSync(join(scratch, `atomic-${mode}-`));
    const target = join(dir, 'state.json');
    const old = `${JSON.stringify({ version: 'old', items: Array.from({ length: 50 }, (_, index) => index) })}\n`;
    writeFileSync(target, old);
    const script = `import { writeFileAtomic } from ${JSON.stringify(pathToFileURL(ATOMIC).href)};
      writeFileAtomic(${JSON.stringify(target)}, JSON.stringify({ version: 'new', pad: 'n'.repeat(200000) }));`;
    const killed = await node(['--input-type=module', '-e', script], { env: { CAIRN_CRASH_AT: '1', CAIRN_CRASH_MODE: mode, CAIRN_CRASH_ROOT: dir } });
    assert.equal(killed.signal, 'SIGKILL', `the write was cut (${killed.stderr})`);
    assert.equal(readFileSync(target, 'utf8'), old, 'the old file is intact');
    const leftovers = readdirSync(dir).filter((name) => name !== 'state.json');
    assert.ok(leftovers.every((name) => /^\.state\.json\..+\.tmp$/.test(name)), `only a temporary file is left: ${leftovers}`);
    // The next writer is not disturbed by the leftover.
    const done = await node(['--input-type=module', '-e', script]);
    assert.equal(done.code, 0, done.stderr);
    assert.equal(JSON.parse(readFileSync(target, 'utf8')).version, 'new');
  });
}

/* ---------- commands that change state ---------- */

// [id, args, setup args run first without a crash (or null)]
const COMMANDS = [
  ['config set', ['config', 'set', 'preferences.chaos', 'yes'], null],
  ['pack enable', ['pack', 'enable', 'life'], null],
  ['changelog --mark-seen', ['changelog', '--mark-seen'], null],
  ['install --apply', ['install', '--apply'], ['pack', 'enable', 'life']],
  ['uninstall --apply', ['uninstall', '--apply'], null],
  ['preset apply --apply', ['preset', 'apply', 'core:product', '--apply'], null],
  ['backup init', ['backup', 'init', '--remote', '<root>/backup.git'], null],
  ['propose reject', ['propose', 'reject', '20260101000000-0a1b2c3d', '--reason', 'chaos'], null],
];

let world;
before(async () => { world = await makeTemplate(); });
after(() => world?.cleanup());

function snapshot(root) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.set(relative(root, path), readFileSync(path));
    }
  };
  walk(root);
  return files;
}

const cli = (box, args, env = {}) => node([CAIRN_CLI, ...args.map((item) => item.replace('<root>', box.root))], {
  cwd: box.root,
  env: { HOME: box.root, USERPROFILE: box.root, CAIRN_HOME: box.home, CAIRN_BRAIN: '', TMPDIR: box.root, CAIRN_CRASH_ROOT: box.root, GIT_ALLOW_PROTOCOL: 'none', ...env },
});

/** Crash points to try out of `count` writes: all of a few, else the first three, the middle and the last two. */
function points(count) {
  if (count <= 6) return Array.from({ length: count }, (_, index) => index + 1);
  return [...new Set([1, 2, 3, Math.ceil(count / 2), count - 1, count])];
}

for (const [id, args, setup] of COMMANDS) {
  test(`interrupted ${id}: every earlier file whole or fully replaced, doctor calm, a re-run succeeds`, async () => {
    // How many writes and renames the command makes under the user folder.
    const probe = world.copy(`probe-${id.replace(/\W+/g, '-')}`);
    if (setup) assert.equal((await cli(probe, setup)).code, 0);
    const logFile = join(probe.root, 'crash.log');
    const counted = await cli(probe, args, { CAIRN_CRASH_LOG: logFile, CAIRN_CRASH_MODE: 'write' });
    assert.equal(counted.code, 0, `${id} runs: ${counted.stderr}`);
    const writes = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0;
    assert.ok(writes > 0, `${id} writes something`);
    const plan = [...points(writes).map((at) => ['write', at]), ['rename', 1]];
    const problems = [];
    for (const [mode, at] of plan) {
      const box = world.copy(`crash-${id.replace(/\W+/g, '-')}-${mode}-${at}`);
      if (setup) await cli(box, setup);
      const before = snapshot(box.root);
      const killed = await cli(box, args, { CAIRN_CRASH_AT: String(at), CAIRN_CRASH_MODE: mode });
      const label = `${mode} #${at}`;
      if (killed.signal !== 'SIGKILL') {
        // No rename under the folder (the command writes in place or appends): nothing to cut.
        if (mode === 'rename' && killed.code === 0) continue;
        problems.push(`${label}: not cut (exit ${killed.code}, ${killed.stderr.trim().split('\n')[0]})`);
        continue;
      }
      for (const [path, bytes] of before) {
        const full = join(box.root, path);
        if (!existsSync(full) || !statSync(full).isFile()) continue;
        const now = readFileSync(full);
        if (now.equals(bytes) || !/\.json$/.test(path)) continue;
        try { JSON.parse(now.toString('utf8').replace(/^﻿/, '')); } catch { problems.push(`${label}: ${path} was left half written`); }
      }
      const doctor = await cli(box, ['doctor', '--json']);
      if (![0, 2].includes(doctor.code) || STACK_TRACE.test(doctor.stderr)) problems.push(`${label}: doctor exit ${doctor.code}: ${doctor.stderr.slice(0, 200)}`);
      else JSON.parse(doctor.stdout);
      // A backup cut while being written never blocks `cairn rollback` (it restores the newest readable one).
      if (id === 'install --apply' || id === 'uninstall --apply') {
        const rollback = await cli(box, ['rollback']);
        if (rollback.code !== 0 || STACK_TRACE.test(rollback.stderr)) problems.push(`${label}: rollback exit ${rollback.code}: ${rollback.stderr.trim().slice(0, 300)}`);
      }
      const again = await cli(box, args);
      if (again.code !== 0 || STACK_TRACE.test(again.stderr)) problems.push(`${label}: re-run exit ${again.code}: ${again.stderr.trim().slice(0, 300)}`);
    }
    assert.deepEqual(problems, []);
  });
}

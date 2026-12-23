// The check a person runs on the results of a comparison ("npm test"): the same command on each copy, one after
// the other. It runs code the agents just wrote, with the person's rights, so it only ever starts from the
// person's own click, with the command they typed and see in full (core/hub/compare-routes.mjs); no agent, no
// schedule and no stored text can start it. No shell: the words are split here, and only "&&" joins commands.
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isInside, realPathOf } from '../security/real-path.mjs';
import { redactSecrets } from '../security/secrets.mjs';
import { resolveLaunch, spawnLaunch, stopTree } from './launch.mjs';

export const CHECK_MINUTES = 10;
export const MAX_COMMAND = 500;
export const MAX_STEPS = 5;
const KEEP_OUTPUT = 12_000;

export class CheckError extends Error {
  constructor(code, message) { super(message); this.code = code; this.status = 400; }
}

/** Split a command line into steps of words. Refuses what would need a shell, and says so. */
export function parseCommand(line) {
  const text = String(line ?? '').trim();
  if (!text) throw new CheckError('invalid_command', 'Write the command to run, for example: npm test');
  if (text.length > MAX_COMMAND || /[\0\r\n]/.test(text)) throw new CheckError('invalid_command', `The command must be one line of at most ${MAX_COMMAND} characters.`);
  const steps = [[]];
  let word = null; let quote = null;
  const end = () => { if (word !== null) { steps.at(-1).push(word); word = null; } };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; else word += c; continue; }
    if (c === '"' || c === "'") { quote = c; word ??= ''; continue; }
    if (/\s/.test(c)) { end(); continue; }
    if (c === '&' && text[i + 1] === '&') { end(); steps.push([]); i += 1; continue; }
    if ('&|;<>`$()'.includes(c)) throw new CheckError('needs_shell', `Cairn runs the command itself, without a shell, so "${c}" cannot be used here. Join commands with &&, or put them in a script of your project and run that.`);
    word = (word ?? '') + c;
  }
  if (quote) throw new CheckError('invalid_command', 'A quote is opened and never closed.');
  end();
  if (steps.some((words) => !words.length)) throw new CheckError('invalid_command', 'Something is missing around &&.');
  if (steps.length > MAX_STEPS) throw new CheckError('invalid_command', `At most ${MAX_STEPS} commands joined with &&.`);
  if (steps.some(([first]) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(first))) throw new CheckError('needs_shell', 'Setting a variable before a command needs a shell. Put it in a script of your project and run that.');
  return steps;
}

/** What to start for the first word of a step: a program on PATH, or a file of the copy ("./gradlew"). */
export function checkLaunch(name, { cwd, platform = process.platform, env = process.env, resolveSeam = resolveLaunch } = {}) {
  let command = name;
  if (/[\\/]/.test(name) && !isAbsolute(name)) {
    const path = resolve(cwd, name);
    if (!isInside(realPathOf(cwd) ?? cwd, realPathOf(path) ?? path)) return { ok: false, why: `${name} is outside the copy.` };
    command = path;
  }
  const launch = resolveSeam(command, { platform, env });
  if (launch.ok) return launch;
  // npm and npx on Windows start through a script Cairn does not read as a shim: run their own file with Node.
  const npm = /(?:^|[\\/])(npm|npx)\.cmd$/i.exec(launch.path ?? '');
  if (npm) {
    const script = join(dirname(launch.path), 'node_modules', 'npm', 'bin', `${npm[1].toLowerCase()}-cli.js`);
    if (existsSync(script)) return { ok: true, file: process.execPath, prefix: [script], path: launch.path, via: 'shim' };
  }
  return { ok: false, why: launch.reason === 'shim-unreadable' ? `${name} starts through a script (${launch.path}) Cairn cannot run without a shell.` : `${name} was not found on this computer.` };
}

/** The end of what a command printed, without colour codes and with secrets masked. */
export function outputTail(text) {
  // eslint-disable-next-line no-control-regex
  const plain = String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r(?!\n)/g, '\n');
  const cut = plain.length > KEEP_OUTPUT;
  const tail = cut ? plain.slice(-KEEP_OUTPUT).replace(/^[^\n]*\n/, '') : plain;
  return `${cut ? '… (only the end is kept)\n' : ''}${redactSecrets(tail).text}`.trimEnd();
}

/**
 * Run the steps in `cwd`, stopping at the first that fails.
 * @returns {{ done: Promise<{ status: 'passed'|'failed'|'timeout'|'stopped'|'error', code, ms, step, output }>, stop: () => void }}
 */
export function runCheck(steps, { cwd, env = process.env, platform = process.platform, spawnImpl, resolveSeam, timeoutMs = CHECK_MINUTES * 60_000, clock = Date.now } = {}) {
  const started = clock();
  let child = null; let ended = null; let output = '';
  const halt = (why) => {
    if (ended) return;
    ended = why;
    const running = child;
    if (!running) return;
    stopTree(running, { platform });
    setTimeout(() => stopTree(running, { platform, signal: 'SIGKILL' }), 4000).unref?.();
  };
  const timer = setTimeout(() => halt('timeout'), timeoutMs);
  timer.unref?.();
  const one = (words) => new Promise((finish) => {
    const launch = checkLaunch(words[0], { cwd, platform, env, ...(resolveSeam ? { resolveSeam } : {}) });
    if (!launch.ok) { output += `${launch.why}\n`; finish({ error: true }); return; }
    // CI=1: test runners finish instead of waiting for someone to press a key.
    try { child = spawnLaunch(launch, words.slice(1), { cwd, env: { ...env, CI: '1' }, ...(spawnImpl ? { spawnImpl } : {}) }); } catch (error) { output += `${error.message}\n`; finish({ error: true }); return; }
    const keep = (chunk) => { output = (output + chunk).slice(-4 * KEEP_OUTPUT); };
    for (const stream of [child.stdout, child.stderr]) { stream?.setEncoding?.('utf8'); stream?.on('data', keep); }
    child.stdin?.on?.('error', () => {});
    child.stdin?.end?.();
    child.once('error', (error) => { output += `${error.message}\n`; finish({ error: true }); });
    child.once('close', (code) => finish({ code }));
  });
  const done = (async () => {
    let status = 'passed'; let code = null; let step = 0;
    for (const [n, words] of steps.entries()) {
      if (ended) break;
      step = n + 1;
      const result = await one(words);
      child = null;
      if (ended) break;
      code = result.code ?? null;
      if (result.error) { status = 'error'; break; }
      if (code !== 0) { status = 'failed'; break; }
    }
    clearTimeout(timer);
    return { status: ended ?? status, code, ms: Math.max(0, clock() - started), step, output: outputTail(output) };
  })();
  return { done, stop: () => halt('stopped') };
}

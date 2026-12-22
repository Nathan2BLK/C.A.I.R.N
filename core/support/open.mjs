// Opens a file in the system's own app, or its folder with the file selected: a support report the hub just wrote
// (only a report file name in ~/.cairn/support is accepted) or a Workspace creation (core/workspace/creations.mjs
// checks it). The program gets an argument array (no shell; SEC-01).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cairnHome } from '../install/state.mjs';
import { childEnv } from '../security/child-env.mjs';
import { resolveExecutable } from '../security/executable.mjs';
import { isInsideReal } from '../security/real-path.mjs';

export const REPORT_FILE = /^cairn-report-[0-9A-Za-z-]{1,64}\.json$/;
export const OPEN_WAYS = Object.freeze(['folder', 'file']);

export class SupportOpenError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const supportDir = (home, env = process.env) => join(cairnHome(home, env), 'support');

/**
 * supportOpenPlan(home, { file, open }, { platform, env }) -> { path, program, args, verbatim }
 * file: a report file name (not a path) in the support folder; open: 'folder' or 'file'.
 */
export function supportOpenPlan(home, { file, open } = {}, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (typeof file !== 'string' || file !== basename(file) || !REPORT_FILE.test(file)) throw new SupportOpenError('bad_file', 'file must be the name of a support report (cairn-report-<time>.json)');
  if (!OPEN_WAYS.includes(open)) throw new SupportOpenError('bad_open', `open must be ${OPEN_WAYS.join(' or ')}`);
  const dir = supportDir(home, env);
  const path = join(dir, file);
  if (!exists(path)) throw new SupportOpenError('not_found', `${file} is not in the support folder any more.`);
  if (exists === existsSync && !isInsideReal(dir, path)) throw new SupportOpenError('bad_file', `${file} is not inside the support folder.`);
  return pathOpenPlan(path, open, platform);
}

/**
 * How the system opens `path` (absolute, checked by the caller): 'folder' shows it in its folder, 'file' opens it
 * in the app the system uses for that kind of file. -> { path, program, args, verbatim }
 */
export function pathOpenPlan(path, open, platform = process.platform) {
  if (platform === 'win32') {
    if (path.includes('"')) throw new SupportOpenError('bad_file', 'This file name cannot be opened from Cairn.');
    // Explorer wants `/select,"<path>"` as written: verbatim arguments, on a checked path (a Windows path holds no quote).
    return open === 'folder'
      ? { path, program: 'explorer', args: [`/select,"${path}"`], verbatim: true }
      : { path, program: 'explorer', args: [`"${path}"`], verbatim: true };
  }
  if (platform === 'darwin') return { path, program: 'open', args: open === 'folder' ? ['-R', path] : [path], verbatim: false };
  return { path, program: 'xdg-open', args: [open === 'folder' ? dirname(path) : path], verbatim: false };
}

/** openSupportReport(home, body, seams) -> { path, open, program }: starts the program and does not wait. */
export function openSupportReport(home, body, { platform = process.platform, env = process.env, spawnProcess = spawn, resolve = resolveExecutable, exists = existsSync } = {}) {
  const plan = supportOpenPlan(home, body, { platform, env, exists });
  return startOpening(plan, body.open, { platform, env, spawnProcess, resolve });
}

/** Open a file Cairn listed (a Workspace creation), or show it in its folder. Same seams as openSupportReport. */
export function openPath(path, open, { platform = process.platform, env = process.env, spawnProcess = spawn, resolve = resolveExecutable } = {}) {
  return startOpening(pathOpenPlan(path, open, platform), open, { platform, env, spawnProcess, resolve });
}

function startOpening(plan, open, { platform, env, spawnProcess, resolve }) {
  // By absolute path: never a program of that name in the folder the hub was started from.
  const program = resolve(plan.program, { platform, env });
  if (!program) throw new SupportOpenError('no_program', `Could not find ${plan.program} to open ${plan.path}; open it yourself.`);
  const child = spawnProcess(program, plan.args, { detached: true, stdio: 'ignore', shell: false, windowsVerbatimArguments: plan.verbatim, env: childEnv(env) });
  child.on?.('error', () => {});
  child.unref?.();
  return { path: plan.path, open, program: plan.program };
}

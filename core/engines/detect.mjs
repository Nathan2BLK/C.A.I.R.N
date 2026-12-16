// Detecting an engine on this machine. Detection only asks a tool for its version (or looks for its
// install folder); it never installs, downloads or changes anything, and it never throws: a missing
// binary, a timeout or unreadable output all come back as a result.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { engineFor } from './registry.mjs';
import { isAbsolute } from 'node:path';
import { resolveExecutable } from '../security/executable.mjs';

export const DETECT_TIMEOUT_MS = 8000;

/**
 * The default `run` seam: one process, no shell unless the registry marks an npm shim on Windows.
 * @returns {{status: number|null, stdout: string, stderr: string, error?: string, timedOut?: boolean}}
 */
export function runProcess(command, args, { timeoutMs = DETECT_TIMEOUT_MS, shell = false } = {}) {
  const options = { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024 };
  // Through a shell the command is one string (Node warns about separate arguments there). Only the
  // registry's constant npm-shim probes take this path, and a test pins them to plain characters.
  // A bare name is resolved from absolute PATH folders only (never a program in the working folder).
  const program = shell || isAbsolute(command) ? command : resolveExecutable(command);
  if (!program) return { status: null, stdout: '', stderr: '', error: 'ENOENT', timedOut: false };
  const result = shell ? spawnSync([command, ...args].join(' '), { ...options, shell: true }) : spawnSync(program, args, options);
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error ? { error: result.error.code ?? result.error.message, timedOut: result.error.code === 'ETIMEDOUT' } : {}),
  };
}

const listDir = (dir) => { try { return readdirSync(dir); } catch { return []; } };

/** "3.1" or "24.2.7.2" inside tool output as x.y.z, or null. */
export function parseEngineVersion(text, pattern) {
  const match = typeof text === 'string' ? pattern.exec(text) : null;
  if (!match) return null;
  return [match[1], match[2], match[3] ?? '0'].map((part) => String(Number(part))).join('.');
}

/**
 * @param {string} id an engine id of the registry
 * @param {{run?: typeof runProcess, list?: (dir: string) => string[], platform?: string,
 *          env?: Record<string, string|undefined>, home?: string, nodeVersion?: string, timeoutMs?: number}} [seams]
 *   `run` and `list` are the test seams: no real process or folder is touched when they are given.
 * @returns {{id: string, known: boolean, found: boolean, version: string|null, via: string|null,
 *            reason: null|'unknown-engine'|'not-found'|'timeout'|'incomplete', detail?: string}}
 * `found` with `version: null` means the tool answered but no version could be read from it.
 */
export function detectEngine(id, {
  run = runProcess, list = listDir, platform = process.platform, env = process.env, home, nodeVersion = process.versions.node, timeoutMs = DETECT_TIMEOUT_MS,
} = {}) {
  const engine = engineFor(id);
  const result = (fields) => ({ id, known: Boolean(engine), found: false, version: null, via: null, reason: null, ...fields });
  if (!engine) return result({ reason: 'unknown-engine' });
  const { detect } = engine;
  if (detect.current) return result({ found: true, version: parseEngineVersion(nodeVersion, /(\d+)\.(\d+)(?:\.(\d+))?/), via: 'the running Node.js' });

  let probed = { found: false, version: null, via: null };
  let timedOut = false;
  let probes = [];
  try { probes = detect.probes({ platform, env }); } catch { probes = []; }
  for (const probe of probes) {
    let output;
    try {
      output = run(probe.command, [...probe.args], { timeoutMs, shell: Boolean(probe.shim) && platform === 'win32' });
    } catch {
      continue; // a seam or a spawn that throws is a tool that is not there
    }
    if (!output || typeof output !== 'object') continue;
    if (output.timedOut || output.error === 'ETIMEDOUT') { timedOut = true; continue; }
    if (output.error || output.status !== 0) continue;
    const text = `${typeof output.stdout === 'string' ? output.stdout : ''}\n${typeof output.stderr === 'string' ? output.stderr : ''}`;
    probed = { found: true, version: parseEngineVersion(text, detect.version), via: [probe.command, ...probe.args.filter((arg) => arg.startsWith('-') && arg.length < 16)].join(' ') };
    if (probed.version) break;
  }

  let files = null;
  if (detect.files) {
    let wanted = [];
    try { wanted = detect.files({ platform, env, home: home ?? env.USERPROFILE ?? env.HOME ?? homedir() }); } catch { wanted = []; }
    files = wanted.find(({ dir, match }) => {
      try { return list(dir).some((name) => match.test(name)); } catch { return false; }
    }) ?? null;
  }
  if (detect.filesRequired) {
    if (files) return result({ found: true, version: probed.version, via: files.dir });
    return result(probed.found ? { reason: 'incomplete', detail: detect.filesMissing, version: probed.version, via: probed.via } : { reason: timedOut ? 'timeout' : 'not-found' });
  }
  if (probed.found) return result(probed);
  if (files) return result({ found: true, via: files.dir });
  return result({ reason: timedOut ? 'timeout' : 'not-found' });
}

// What the open sessions weigh on this computer: the memory of each tool Cairn started, with the programs that
// tool started in turn. Read only when the panel is open (GET /api/workspace/machine), never in the background.
//
// The numbers are what the system reports per process; memory that processes share is counted in each, so a total
// is a little high. Where the system does not say, the memory is null and the panel says so.
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';
import { childEnv } from '../security/child-env.mjs';
import { resolveExecutable } from '../security/executable.mjs';

const KB = 1024;

/** `ps -axo pid=,ppid=,rss=` (macOS): rss in kilobytes. */
export function parsePs(text) {
  return String(text ?? '').split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line)).filter(Boolean)
    .map(([, pid, parent, rss]) => ({ pid: Number(pid), parent: Number(parent), bytes: Number(rss) * KB }));
}

/** The CSV of WINDOWS_QUERY: "pid","parent","bytes", with a header line. */
export function parseWindows(text) {
  return String(text ?? '').split(/\r?\n/).map((line) => /^"?(\d+)"?,"?(\d+)"?,"?(\d+)"?$/.exec(line.trim())).filter(Boolean)
    .map(([, pid, parent, bytes]) => ({ pid: Number(pid), parent: Number(parent), bytes: Number(bytes) }));
}
const WINDOWS_QUERY = 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Csv -NoTypeInformation';

function linuxProcesses({ list = () => readdirSync('/proc'), read = (path) => readFileSync(path, 'utf8') } = {}) {
  const rows = [];
  for (const name of list()) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const text = read(`/proc/${name}/status`);
      const parent = /^PPid:\s+(\d+)/m.exec(text);
      const rss = /^VmRSS:\s+(\d+) kB/m.exec(text);
      if (parent) rows.push({ pid: Number(name), parent: Number(parent[1]), bytes: rss ? Number(rss[1]) * KB : 0 });
    } catch { /* it ended meanwhile */ }
  }
  return rows;
}

const ask = (file, args, exec) => new Promise((resolve) => {
  if (!file) { resolve(''); return; }
  exec(file, args, { timeout: 8000, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * KB * KB, env: childEnv() }, (error, stdout) => resolve(error ? '' : stdout));
});

/** Every process of this computer: `[{ pid, parent, bytes }]`, or an empty list when the system does not say. */
export async function processes({ platform = process.platform, exec = execFile, proc, find = (name) => resolveExecutable(name, { platform }) } = {}) {
  if (platform === 'linux') { try { return linuxProcesses(proc); } catch { return []; } }
  if (platform === 'win32') return parseWindows(await ask(find('powershell'), ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_QUERY], exec));
  return parsePs(await ask(find('ps'), ['-axo', 'pid=,ppid=,rss='], exec));
}

/** Memory and number of programs under each root process, itself included: `Map(pid -> { bytes, programs })`. */
export function weigh(rows, roots) {
  const children = new Map();
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  for (const row of rows) children.set(row.parent, [...(children.get(row.parent) ?? []), row.pid]);
  return new Map(roots.filter((pid) => byPid.has(pid)).map((root) => {
    const seen = new Set();
    const queue = [root];
    let bytes = 0;
    while (queue.length) {
      const pid = queue.pop();
      if (seen.has(pid) || !byPid.has(pid)) continue;
      seen.add(pid);
      bytes += byPid.get(pid).bytes;
      queue.push(...(children.get(pid) ?? []));
    }
    return [root, { bytes, programs: seen.size }];
  }));
}

/** Total and free memory. On Linux "free" leaves out what the system would give back, so MemAvailable is read. */
export function memory({ platform = process.platform, read = (path) => readFileSync(path, 'utf8') } = {}) {
  let free = freemem();
  if (platform === 'linux') { try { free = Number(/^MemAvailable:\s+(\d+) kB/m.exec(read('/proc/meminfo'))[1]) * KB; } catch { /* keep freemem */ } }
  return { total: totalmem(), free };
}

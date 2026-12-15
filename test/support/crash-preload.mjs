// Preload (node --import) that kills the process in the middle of a file write, as a power cut or a
// killed terminal would: the chaos suite (test/chaos-interrupted-writes.test.mjs) checks that Cairn's state
// survives it. Does nothing unless CAIRN_CRASH_AT is set.
//
//   CAIRN_CRASH_AT=<n>        the n-th write (1-based) under CAIRN_CRASH_ROOT is cut: half the bytes, then SIGKILL
//   CAIRN_CRASH_MODE=write    (default) cut inside the write
//   CAIRN_CRASH_MODE=rename   the n-th rename under the root does not happen: SIGKILL just before it
//   CAIRN_CRASH_ROOT=<dir>    only paths under this folder count
//   CAIRN_CRASH_LOG=<file>    each counted operation is appended there (path), to know how many there are
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';

const at = Number(process.env.CAIRN_CRASH_AT ?? 0);
const root = process.env.CAIRN_CRASH_ROOT ? resolve(process.env.CAIRN_CRASH_ROOT) : null;
const mode = process.env.CAIRN_CRASH_MODE ?? 'write';
const log = process.env.CAIRN_CRASH_LOG ?? null;

if (root && (at > 0 || log)) {
  const original = {
    openSync: fs.openSync, writeSync: fs.writeSync, writeFileSync: fs.writeFileSync, appendFileSync: fs.appendFileSync,
    renameSync: fs.renameSync, appendLog: fs.appendFileSync, realpathNative: fs.realpathSync.native,
  };
  const fds = new Map();
  let count = 0;
  // Node's own fs functions call each other through the exports (appendFileSync -> writeFileSync): only the
  // outermost call counts.
  let depth = 0;
  const logPath = log ? resolve(log) : null;
  const roots = [root];
  try { roots.push(original.realpathNative(root)); } catch { /* the root is made later */ }
  const inside = (path) => {
    if (depth > 0 || (typeof path !== 'string' && !(path instanceof URL))) return false;
    const full = resolve(String(path instanceof URL ? fileURLToPath(path) : path));
    if (full === logPath) return false;
    // Windows: the same folder can be spelled short (RUNNER~1) or long, in any letter case.
    const fold = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
    return roots.some((base) => fold(full) === fold(base) || fold(full).startsWith(fold(base) + sep));
  };
  const outer = (fn) => (...args) => {
    depth += 1;
    try { return fn(...args); } finally { depth -= 1; }
  };
  const note = (kind, path) => {
    if (log) outer(() => original.appendLog.call(fs, log, `${kind} ${path}\n`))();
  };
  const bytes = (data, encoding) => (Buffer.isBuffer(data) ? data : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(String(data), typeof encoding === 'string' ? encoding : encoding?.encoding ?? 'utf8'));
  // Windows has no signals: a self-kill there ends with an exit code, so the cut is also announced on
  // stderr first (test/chaos-interrupted-writes.test.mjs reads either).
  const die = () => {
    try { original.writeSync.call(fs, 2, '\nCAIRN_CRASH_CUT\n'); } catch { /* stderr closed */ }
    process.kill(process.pid, 'SIGKILL');
  };

  fs.openSync = function openSync(path, ...rest) {
    const fd = original.openSync.call(fs, path, ...rest);
    if (inside(path)) fds.set(fd, String(path));
    return fd;
  };
  const cutWrite = (kind, path, data, encoding, write) => {
    if (mode !== 'write') return false;
    count += 1;
    note(kind, path);
    if (count !== at) return false;
    const buffer = bytes(data, encoding);
    outer(write)(buffer.subarray(0, Math.floor(buffer.length / 2)));
    die();
    return true;
  };
  fs.writeFileSync = function writeFileSync(path, data, options) {
    if (inside(path) && cutWrite('writeFile', path, data, options, (half) => original.writeFileSync.call(fs, path, half))) return undefined;
    return outer(() => original.writeFileSync.call(fs, path, data, options))();
  };
  fs.appendFileSync = function appendFileSync(path, data, options) {
    if (inside(path) && cutWrite('append', path, data, options, (half) => original.appendFileSync.call(fs, path, half))) return undefined;
    return outer(() => original.appendFileSync.call(fs, path, data, options))();
  };
  fs.writeSync = function writeSync(fd, data, ...rest) {
    const path = depth === 0 ? fds.get(fd) : undefined;
    if (path && Buffer.isBuffer(data) && cutWrite('write', path, data, null, (half) => original.writeSync.call(fs, fd, half))) return 0;
    return original.writeSync.call(fs, fd, data, ...rest);
  };
  fs.renameSync = function renameSync(from, to) {
    if (mode === 'rename' && inside(to)) {
      count += 1;
      note('rename', to);
      if (count === at) die();
    }
    return outer(() => original.renameSync.call(fs, from, to))();
  };
  syncBuiltinESMExports();
}

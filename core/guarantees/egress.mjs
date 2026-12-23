// The egress journal: each time Cairn itself reaches the network, one line in ~/.cairn/state/egress.jsonl.
// It is what makes "nothing goes online unless you started it or turned it on" checkable on a person's own
// computer (`cairn guarantees`). A line holds a time, the way out (git, https, gh), the verb and the host.
// Never a path, a whole address, a login, a branch or anything a person typed. The file stays on this
// computer, is 0600, is bounded, and is not part of the support bundle.
//
// What it does not see: the AI tools themselves (Claude Code, Copilot, Kiro, Codex) and what they start.
// They go online as they do when you use them without Cairn.
//
// Writing never fails and never waits: every error is swallowed, no lock is taken and no program is started.
import { closeSync, fchmodSync, fstatSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseJson, readFileWithStat, readJsonFile } from '../fs/json.mjs';
import { cairnHome } from '../install/state.mjs';
import { safeHomePath } from '../security/home-path.mjs';

export const EGRESS_SCHEMA = 'cairn.egress/1';
export const EGRESS_CONFIG_SCHEMA = 'cairn.egress-config/1';
export const MAX_EGRESS_BYTES = 512 * 1024;
export const MAX_HOST_LENGTH = 80;
/** The git verbs that can talk to another computer. Everything else git does is local. */
export const GIT_NETWORK_VERBS = Object.freeze(['clone', 'fetch', 'pull', 'push', 'ls-remote']);
export const EGRESS_WAYS = Object.freeze(['git', 'https', 'gh']);

export const egressPath = (home) => join(resolve(home), 'state', 'egress.jsonl');
export const egressConfigPath = (home) => join(resolve(home), 'state', 'egress-config.json');

// Under `node --test` nothing is written unless the test asks for it: tests must not write into the
// person's own ~/.cairn (the same rule as the diagnostic journal).
function isOff(env) {
  const flag = String(env.CAIRN_EGRESS_JOURNAL ?? process.env.CAIRN_EGRESS_JOURNAL ?? '').toLowerCase();
  if (flag === 'off' || flag === '0') return true;
  if (flag === 'on' || flag === '1') return false;
  return Boolean(env.NODE_TEST_CONTEXT || process.env.NODE_TEST_CONTEXT);
}

/** { enabled, since }: the journal is on unless the person turned it off (`cairn guarantees journal off`). */
export function readEgressConfig(home) {
  try {
    const value = readJsonFile(egressConfigPath(home));
    return { enabled: value?.enabled !== false, since: typeof value?.since === 'string' ? value.since : null };
  } catch {
    return { enabled: true, since: null };
  }
}

/** Turn the journal on or off. Returns the new { enabled, since }. */
export function writeEgressConfig(home, enabled, now = new Date()) {
  const path = safeHomePath(home, egressConfigPath(home));
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const config = { schema: EGRESS_CONFIG_SCHEMA, enabled: Boolean(enabled), since: now.toISOString() };
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return { enabled: config.enabled, since: config.since };
}

/** Empty the journal (the person's own choice). Returns true when a file was removed. */
export function clearEgress(home) {
  const path = safeHomePath(home, egressPath(home));
  let fd;
  try { fd = openSync(path, 'r+'); } catch { return false; }
  try { ftruncateSync(fd, 0); } finally { closeSync(fd); }
  return true;
}

// The first word of a git argument list that is not an option: `-c k=v` and `-C dir` take a value.
function verbIndex(args) {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (typeof argument !== 'string') return -1;
    if (argument === '-c' || argument === '-C' || argument === '--git-dir' || argument === '--work-tree' || argument === '--namespace') { index += 1; continue; }
    if (argument.startsWith('-')) continue;
    return index;
  }
  return -1;
}

/**
 * gitNetworkCall(args) -> { verb, remote } when the argument list is a git command that can reach another
 * computer, else null. `remote` is the address or remote name the command names (null when it names none,
 * which for fetch, pull and push means the branch's own remote, usually `origin`).
 */
export function gitNetworkCall(args) {
  if (!Array.isArray(args)) return null;
  const at = verbIndex(args);
  if (at < 0) return null;
  const verb = args[at];
  if (!GIT_NETWORK_VERBS.includes(verb)) return null;
  let remote = null;
  for (let index = at + 1; index < args.length; index += 1) {
    const argument = args[index];
    if (typeof argument !== 'string') break;
    if (argument === '--') { remote = typeof args[index + 1] === 'string' ? args[index + 1] : null; break; }
    if (argument === '-o' || argument === '--upload-pack' || argument === '--receive-pack' || argument === '--depth' || argument === '-b' || argument === '--branch' || argument === '--origin' || argument === '--reference' || argument === '--filter' || argument === '--shallow-since' || argument === '-j' || argument === '--jobs' || argument === '--refmap' || argument === '--push-option' || argument === '--exec' || argument === '--sort' || argument === '--server-option') { index += 1; continue; }
    if (argument.startsWith('-')) continue;
    remote = argument;
    break;
  }
  return { verb, remote };
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;

// A host as it may be written to the journal and shown: letters, digits, dots, dashes, colons (a port or an
// IPv6 address) and brackets; anything else is not a host Cairn will repeat.
function cleanHost(host) {
  const value = String(host ?? '').toLowerCase();
  if (!value || value.length > MAX_HOST_LENGTH || CONTROL.test(value) || !/^[a-z0-9.\-:[\]_]+$/.test(value)) return 'unknown';
  return value;
}

/**
 * hostOf(address) -> the host (and port) of a remote address, 'local' for a path on this computer,
 * 'file-share' for a network share, 'unknown' when it cannot be read. A login or a token written in the
 * address before the host, and the path after it, are dropped.
 */
export function hostOf(address) {
  const value = String(address ?? '').trim();
  if (!value || CONTROL.test(value)) return 'unknown';
  if (/^\\\\/.test(value) || /^\/\/[^/]/.test(value)) return 'file-share';
  if (/^file:/i.test(value)) return /^file:\/\/[^/]/i.test(value) && !/^file:\/\/localhost\//i.test(value) ? 'file-share' : 'local';
  if (/^[a-z]:[\\/]/i.test(value) || value.startsWith('/') || value.startsWith('.') || value.startsWith('~')) return 'local';
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[0-9a-f:.]+\]|[^/:?#]+)(?::(\d{1,5}))?(?:[/?#]|$)/i.exec(value);
  if (url) return cleanHost(url[2] && !['22', '80', '443', '9418'].includes(url[2]) ? `${url[1]}:${url[2]}` : url[1]);
  // scp form: [user@]host:path (a single letter before the colon is a Windows drive, handled above).
  const scp = /^(?:[^@/\s]+@)?([^/:\s]+):(?!\/\/)/.exec(value);
  if (scp) return cleanHost(scp[1]);
  // No scheme and no colon: a folder beside the current one.
  return 'local';
}

// `[remote "name"] url = …` read from the repository's own config file, without starting git.
function configUrl(configText, name) {
  let inside = false;
  for (const raw of configText.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (section) { inside = section[1].toLowerCase() === 'remote' && (section[2] ?? '').replace(/\\(.)/g, '$1') === name; continue; }
    if (!inside) continue;
    const url = /^url\s*=\s*(.*)$/i.exec(line);
    if (url) return url[1].replace(/^"(.*)"$/, '$1').trim();
  }
  return null;
}

// The text of a small regular file, read through one open handle (the size that is checked is the size of
// the file that is read); null for a folder, a missing file or a larger one.
function smallText(path, maxBytes) {
  try { return readFileWithStat(path, { maxBytes }).text; } catch { return null; }
}

/**
 * remoteHost(repo, remote) -> the host a remote name or address leads to. A name (`origin`) is looked up
 * in the repository's config file (a worktree's `.git` file and `commondir` are followed). Reads at most
 * three small files; any failure answers 'unknown'.
 */
export function remoteHost(repo, remote) {
  try {
    const named = remote ?? 'origin';
    if (/[/\\:]/.test(named) || named.startsWith('.')) return hostOf(named);
    if (!repo) return 'unknown';
    let gitDir = join(repo, '.git');
    // A linked worktree has a `.git` file that points to its git folder; a plain repository has a folder there.
    const pointerText = smallText(gitDir, 4096);
    if (pointerText !== null) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(pointerText);
      if (!pointer) return 'unknown';
      gitDir = isAbsolute(pointer[1].trim()) ? pointer[1].trim() : resolve(repo, pointer[1].trim());
      const common = (smallText(join(gitDir, 'commondir'), 4096) ?? '').trim();
      if (common) gitDir = isAbsolute(common) ? common : resolve(gitDir, common);
    }
    const configText = smallText(join(gitDir, 'config'), 256 * 1024);
    if (configText === null) return 'unknown';
    const url = configUrl(configText, named);
    return url ? hostOf(url) : 'unknown';
  } catch {
    return 'unknown';
  }
}

// Where the repository sits, in words that say nothing about the person's folders.
function placeOf(repo, home) {
  if (!repo) return 'none';
  try {
    const root = resolve(home);
    const path = resolve(repo);
    const under = (folder) => path === join(root, folder) || path.startsWith(join(root, folder) + (process.platform === 'win32' ? '\\' : '/'));
    if (under('packs')) return 'pack';
    if (under(join('workspace', 'copies'))) return 'copy';
    if (under('backup') || under('backups')) return 'backup';
    if (path === root || path.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) return 'cairn-home';
  } catch { /* fall through */ }
  return 'folder';
}

const WORD = /^[a-z][a-z0-9-]{0,39}$/;
const RESTARTED = 'restarted';

// The journal's text when it grew past its limit, read through one open handle; null while it is small or
// missing. A file far beyond the limit is not the journal Cairn wrote: it is not read, and starts again empty.
function oversized(path) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const { size } = fstatSync(fd);
    if (size <= MAX_EGRESS_BYTES) return null;
    return size > 8 * MAX_EGRESS_BYTES ? '' : readFileSync(fd, 'utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* nothing to do */ } }
  }
}

/**
 * noteEgress({ via, verb, host, place }, { home, env, now }) -> the written line or null.
 * Never throws, never waits. A call to this computer itself ('local') is not egress and is not written.
 */
export function noteEgress({ via, verb, host, place = 'none' } = {}, { home, env = process.env, now = new Date() } = {}) {
  try {
    if (isOff(env)) return null;
    if (!EGRESS_WAYS.includes(via) || !WORD.test(String(verb))) return null;
    const cleaned = host === 'local' || host === 'file-share' || host === 'unknown' ? host : cleanHost(host);
    if (cleaned === 'local') return null;
    const root = cairnHome(home, env);
    if (!readEgressConfig(root).enabled) return null;
    const path = safeHomePath(root, egressPath(root));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const large = oversized(path);
    if (large !== null) {
      // Keep the newer half: the journal is a recent window, not an archive.
      // A file far beyond the limit was not read: the list starts again, and says so in its first line, so
      // that an empty list is never read as "nothing left".
      const lines = large.split('\n').filter(Boolean);
      const kept = large === ''
        ? [JSON.stringify({ schema: EGRESS_SCHEMA, t: now.toISOString(), event: RESTARTED })]
        : lines.slice(Math.floor(lines.length / 2));
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, kept.length > 0 ? `${kept.join('\n')}\n` : '', { mode: 0o600 });
      renameSync(temp, path);
    }
    const line = { schema: EGRESS_SCHEMA, t: now.toISOString(), via, verb, host: cleaned, place: WORD.test(String(place)) ? place : 'none' };
    const fd = openSync(path, 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(line)}\n`);
      if (process.platform !== 'win32') { try { fchmodSync(fd, 0o600); } catch { /* best effort */ } }
    } finally {
      closeSync(fd);
    }
    return line;
  } catch {
    return null;
  }
}

/** The one call the git runner makes: writes a line when `args` is a network command. Never throws. */
export function noteGitEgress(repo, args, { home, env = process.env, now } = {}) {
  try {
    const call = gitNetworkCall(args);
    if (!call) return null;
    if (isOff(env)) return null;
    const root = cairnHome(home, env);
    return noteEgress({ via: 'git', verb: call.verb, host: remoteHost(repo, call.remote), place: placeOf(repo, root) }, { home: root, env, ...(now ? { now } : {}) });
  } catch {
    return null;
  }
}

const validLine = (value) => value && value.schema === EGRESS_SCHEMA && typeof value.t === 'string' && EGRESS_WAYS.includes(value.via)
  && WORD.test(String(value.verb)) && typeof value.host === 'string' && value.host.length <= MAX_HOST_LENGTH && !CONTROL.test(value.host);

/**
 * readEgress(home, { days, now }) -> { enabled, since, first, restarted, entries, unreadable }.
 * `entries` are the lines of the last `days` days, oldest first; `first` is the time of the oldest line
 * kept in the file (how far back the journal can answer); `restarted` is the last time the list had to start
 * again because the file found in its place was far too large to be Cairn's own (null: never); a line that
 * does not parse is counted, never shown.
 */
export function readEgress(home, { days = 30, now = new Date() } = {}) {
  const root = resolve(home);
  const config = readEgressConfig(root);
  const entries = [];
  let unreadable = 0;
  let first = null;
  let restarted = null;
  let text = '';
  try { text = readFileSync(egressPath(root), 'utf8'); } catch { /* no journal yet */ }
  const floor = now.getTime() - days * 86_400_000;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let value = null;
    try { value = parseJson(raw); } catch { unreadable += 1; continue; }
    const marker = value?.schema === EGRESS_SCHEMA && value.event === RESTARTED && typeof value.t === 'string';
    if (!marker && !validLine(value)) { unreadable += 1; continue; }
    const time = Date.parse(value.t);
    if (!Number.isFinite(time)) { unreadable += 1; continue; }
    if (first === null || time < Date.parse(first)) first = value.t;
    if (marker) {
      if (restarted === null || time > Date.parse(restarted)) restarted = new Date(time).toISOString();
      continue;
    }
    if (time >= floor) entries.push({ t: value.t, via: value.via, verb: value.verb, host: value.host, place: typeof value.place === 'string' && WORD.test(value.place) ? value.place : 'none' });
  }
  return { enabled: config.enabled, since: config.since, first, restarted, entries, unreadable };
}

/** Group entries as [{ via, verb, host, place, count, last }], most frequent first. */
export function summarizeEgress(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = `${entry.via} ${entry.verb} ${entry.host} ${entry.place}`;
    const group = groups.get(key) ?? { via: entry.via, verb: entry.verb, host: entry.host, place: entry.place, count: 0, last: entry.t };
    group.count += 1;
    if (entry.t > group.last) group.last = entry.t;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
}

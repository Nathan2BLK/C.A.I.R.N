// `cairn doctor --report`: a support bundle a person can read, then send to whoever helps them.
// One JSON file: versions, the doctor report, the install state, enabled packs, a brain registry
// summary (ids, kinds, counts; never note titles or bodies), the diagnostic journal (findings LOG-xx and
// the last 7 days of events) and the last log lines. Everything
// goes through redaction before it is written (home folder, user and machine names, emails,
// secrets, URL logins), and the written text is scanned again: a leftover finding refuses the write.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, homedir, hostname, platform as osPlatform, release, userInfo } from 'node:os';
import { dirname, join, posix, resolve, sep, win32 } from 'node:path';
import { loadBrains } from '../brain/brains.mjs';
import { findVault } from '../brain/config.mjs';
import { findSecretCategory, redactSecrets } from '../brain/secrets.mjs';
import { doctorReport } from '../doctor.mjs';
import { cairnHome, readJson } from '../install/state.mjs';
import { resolvePackSet, withPacksHome } from '../packs.mjs';
import { scanText } from '../security/scan.mjs';
import { lockPath } from '../spec/lock.mjs';
import { serviceLogPath } from '../service/state.mjs';
import { currentVersion } from '../version.mjs';
import { logEvent, logStatus, readEvents } from '../log/events.mjs';
import { summarizeEvents } from '../log/summary.mjs';

export const SUPPORT_SCHEMA = 'cairn.support-bundle/1';
export const LOG_LINES = 50;
export const JOURNAL_DAYS = 7;
export const JOURNAL_EVENTS = 5000;
const MAX_NOTES_WALK = 100_000;
// Account names too common to replace as words: replaced only as a path segment.
const COMMON_NAMES = new Set(['user', 'users', 'root', 'admin', 'administrator', 'runner', 'test', 'home', 'owner', 'guest']);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A string longer than this is cut before it is redacted: a bundle is read by a person, and the email and
// secret patterns take quadratic time on one huge run of word characters (a 5 MB state file hung doctor --report).
export const MAX_REDACTED_STRING = 16_384;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A path in every spelling it may take in a string: as is, with the other separator, and (Windows)
// in any case. Longest first so a sub-folder is replaced before its parent.
function pathPattern(path, windows) {
  const variants = new Set([path, path.split('\\').join('/'), path.split('/').join('\\')]);
  return new RegExp([...variants].sort((a, b) => b.length - a.length).map(escape).join('|'), windows ? 'gi' : 'g');
}

/**
 * createRedactor({ userHome, cairnHome, username, machine, platform }) -> { redact(value), counts }
 * redact() returns a deep copy with every string (keys included) redacted, in this order: secrets
 * (core/brain/secrets.mjs rules), emails, the Cairn home (`<cairn-home>`), the user's home (`~`),
 * the user name and the machine name. `counts` says how many of each were replaced.
 */
export function createRedactor({ userHome = homedir(), cairnHome: cairnRoot, username, machine, platform = process.platform } = {}) {
  const windows = platform === 'win32';
  const counts = { secrets: 0, emails: 0, cairnHome: 0, home: 0, username: 0, machine: 0 };
  const categories = new Set();
  const rules = [];
  const add = (key, pattern, replacement) => { if (pattern) rules.push({ key, pattern, replacement }); };
  const paths = windows ? win32 : posix;
  const home = userHome ? paths.resolve(userHome) : null;
  const cairn = cairnRoot ? paths.resolve(cairnRoot) : null;
  // The Cairn home under the user's home is just ~/.cairn after the home rule; elsewhere (a test or
  // sandbox home) it is named, so its path never leaks either.
  if (cairn && (!home || !(cairn + paths.sep).toLowerCase().startsWith((home + paths.sep).toLowerCase()))) add('cairnHome', pathPattern(cairn, windows), '<cairn-home>');
  if (home && home.length > 1) add('home', pathPattern(home, windows), '~');
  const name = typeof username === 'string' ? username.trim() : '';
  if (name.length >= 2) {
    const segment = new RegExp(`(?<=[\\\\/])${escape(name)}(?=[\\\\/]|$|\\b)`, windows ? 'gi' : 'g');
    add('username', segment, '<user>');
    if (name.length >= 3 && !COMMON_NAMES.has(name.toLowerCase())) add('username', new RegExp(`\\b${escape(name)}\\b`, 'gi'), '<user>');
  }
  const host = typeof machine === 'string' ? machine.trim() : '';
  if (host.length >= 3 && !COMMON_NAMES.has(host.toLowerCase()) && host !== 'localhost') add('machine', new RegExp(`\\b${escape(host)}\\b`, 'gi'), '<machine>');

  const text = (whole) => {
    const value = whole.length > MAX_REDACTED_STRING ? `${whole.slice(0, MAX_REDACTED_STRING)}… [${whole.length - MAX_REDACTED_STRING} characters cut]` : whole;
    const secrets = redactSecrets(value);
    let result = secrets.text;
    counts.secrets += secrets.count;
    for (const category of secrets.categories) categories.add(category);
    result = result.replace(EMAIL, () => { counts.emails += 1; return '<email>'; });
    for (const { key, pattern, replacement } of rules) {
      result = result.replace(pattern, () => { counts[key] += 1; return replacement; });
    }
    // A secret only visible once the rest was replaced, or a rule the replacement missed: the whole value goes.
    const left = findSecretCategory(result);
    if (left) { counts.secrets += 1; categories.add(left); return `[redacted: ${left}]`; }
    return result;
  };
  const redact = (value) => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), redact(item)]));
    return value;
  };
  return { redact, counts, categories };
}

function tail(path, lines = LOG_LINES) {
  if (!existsSync(path)) return null;
  try {
    const all = readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => line.trim());
    return { lines: all.slice(-lines), total: all.length, omitted: Math.max(0, all.length - lines) };
  } catch (error) {
    return { lines: [], total: 0, omitted: 0, error: error.message };
  }
}

// Markdown notes under a brain folder, counted only (names and content are never read).
function countNotes(root) {
  let notes = 0;
  let truncated = false;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!['.git', 'node_modules', '.obsidian', '.trash'].includes(entry.name) && !(entry.name === 'cache' && dir.endsWith(`${sep}_brain`))) stack.push(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        notes += 1;
        if (notes >= MAX_NOTES_WALK) { truncated = true; return { notes, truncated }; }
      }
    }
  }
  return { notes, truncated };
}

function brainSummary(vault) {
  const own = vault && existsSync(vault) ? { found: true, ...countNotes(vault) } : { found: false, notes: 0, truncated: false };
  let registry;
  try {
    registry = loadBrains(vault ?? undefined);
  } catch (error) {
    return { vault: own, registry: { readable: false, error: error.message, brains: [], byKind: {} } };
  }
  const brains = registry.brains.map((entry) => {
    const local = Boolean(entry.path);
    const present = local && existsSync(entry.path);
    return {
      id: entry.id,
      kind: entry.kind,
      access: entry.access,
      location: entry.location ?? (local ? 'local' : 'remote'),
      format: entry.format ?? 'cairn',
      present: local ? present : null,
      ...(present ? countNotes(entry.path) : { notes: null }),
    };
  });
  const byKind = {};
  for (const { kind } of brains) byKind[kind] = (byKind[kind] ?? 0) + 1;
  return { vault: own, registry: { readable: true, count: brains.length, byKind, brains } };
}

function installSummary(root, doctor) {
  const manifest = readJson(join(root, 'rendered', 'install', 'manifest.json'), null);
  const blocks = doctor?.installedBlocks?.files ?? [];
  const changed = blocks.filter(({ intact }) => !intact).map(({ path }) => path);
  const lock = readJson(lockPath(root), null);
  return {
    installed: Boolean(manifest),
    files: manifest?.files?.length ?? 0,
    intact: changed.length === 0,
    changed,
    drift: doctor?.drift ? { count: doctor.drift.count, checked: doctor.drift.checked } : null,
    lock: lock ? { packs: Array.isArray(lock.packs) ? lock.packs.length : 0 } : null,
    tools: (doctor?.tools ?? []).map(({ id, present, configured, status }) => ({ id, present, configured, status })),
  };
}

function packSummary(root, doctor) {
  const enabled = doctor?.packs?.enabled ?? [];
  try {
    const { records } = withPacksHome(root, () => resolvePackSet(enabled, { home: root }));
    return enabled.map((id) => ({ id, version: records.get(id)?.version ?? null, origin: records.get(id)?.origin ?? null, loaded: records.has(id) }));
  } catch (error) {
    return enabled.map((id) => ({ id, version: null, origin: null, loaded: false, error: error.message }));
  }
}

/**
 * supportBundle(options) -> { bundle, redaction }: the bundle object, already redacted.
 * Options: home (Cairn home), vault, env, now, plus the doctor seams (detectEngine, detectTools,
 * platform) and the identity seams (userHome, username, machine) for tests.
 */
export function supportBundle({
  home, vault: explicitVault, env = process.env, now = new Date(), detectEngine, detectTools, platform = process.platform,
  userHome = homedir(), username = safeUsername(), machine = hostname(),
} = {}) {
  const root = cairnHome(home, env);
  const omitted = [];
  let doctor = null;
  try {
    doctor = doctorReport({ home: root, vault: explicitVault, env, detectEngine, platform, ...(detectTools ? { detectTools } : {}) });
  } catch (error) {
    omitted.push({ part: 'doctor', reason: error.message });
  }
  const vault = explicitVault ? (existsSync(explicitVault) ? resolve(explicitVault) : null) : (doctor?.vault?.path ?? findVault());
  const logs = {};
  for (const [id, path] of [['service', serviceLogPath(root)], ['service.previous', `${serviceLogPath(root)}.1`]]) {
    const read = tail(path);
    if (read) logs[id] = read;
    else omitted.push({ part: `logs.${id}`, reason: 'no log file' });
  }
  const maintenance = readJson(join(root, 'hub', 'maintenance-state.json'), null);
  if (maintenance) logs.jobs = maintenance;
  else omitted.push({ part: 'logs.jobs', reason: 'no maintenance-state.json (background jobs never ran); hub job logs are kept in memory only' });
  // The diagnostic journal (core/log/events.mjs): its findings first, then its events of the last days.
  let journal = null;
  try {
    const since = new Date(now.getTime() - JOURNAL_DAYS * 86_400_000);
    const events = readEvents(root, { since, level: 'debug' });
    journal = {
      status: logStatus(root, { env, now }),
      summary: summarizeEvents(events, { now, days: JOURNAL_DAYS }),
      events: events.slice(-JOURNAL_EVENTS),
      eventsOmitted: Math.max(0, events.length - JOURNAL_EVENTS),
    };
  } catch (error) {
    omitted.push({ part: 'journal', reason: error.message });
  }
  const raw = {
    schema: SUPPORT_SCHEMA,
    generated: now.toISOString(),
    versions: { cairn: currentVersion(), node: process.version, os: { platform: osPlatform(), release: release(), arch: arch() } },
    findings: journal?.summary.findings ?? [],
    install: installSummary(root, doctor),
    packs: packSummary(root, doctor),
    brains: brainSummary(vault),
    journal,
    logs,
    doctor,
    omitted,
  };
  const redactor = createRedactor({ userHome, cairnHome: root, username, machine, platform });
  const bundle = redactor.redact(raw);
  const redaction = {
    counts: { ...redactor.counts },
    categories: [...redactor.categories].sort(),
    note: 'Home folder shown as ~, Cairn home outside it as <cairn-home>; user and machine names, emails, tokens and URL logins replaced. Read the file before you share it.',
  };
  return { bundle: { ...bundle, redaction }, redaction };
}

function safeUsername() {
  try { return userInfo().username; } catch { return process.env.USERNAME ?? process.env.USER ?? ''; }
}

export const defaultReportPath = (home, now = new Date(), env = process.env) => join(cairnHome(home, env), 'support', `cairn-report-${now.toISOString().replace(/[:.]/g, '-')}.json`);

/**
 * writeSupportReport({ out, ...supportBundle options }) -> { path, bytes, redaction, scan }
 * Writes the bundle as one JSON file (default ~/.cairn/support/cairn-report-<time>.json). The text
 * is scanned with Cairn's secret scanner first; any finding refuses the write.
 */
export function writeSupportReport({ out, ...options } = {}) {
  const now = options.now ?? new Date();
  const { bundle, redaction } = supportBundle({ ...options, now });
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  const findings = scanText(text);
  if (findings.length > 0) {
    throw new Error(`Refused: the report still holds ${findings.length} line(s) that look like secrets (${[...new Set(findings.map(({ category }) => category))].join(', ')}); nothing was written.`);
  }
  const path = resolve(out ?? defaultReportPath(options.home, now, options.env));
  if (existsSync(path) && lstatSync(path).isDirectory()) throw new Error(`--out ${path} is a folder; give a file name`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  logEvent('support.report', { bytes: Buffer.byteLength(text), events: bundle.journal?.events?.length ?? 0, findings: bundle.findings?.length ?? 0 }, { home: options.home, env: options.env });
  return { path, bytes: Buffer.byteLength(text), redaction, scan: { findings: 0 } };
}

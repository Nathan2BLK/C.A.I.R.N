// The state files Cairn keeps in its home besides config.json and the install manifest (doctor checks
// those two itself): hub settings, background jobs, the background hub, caches and last results. Their
// readers are permissive on purpose: a file they cannot use reads as "none" (defaults, not running, no
// result yet), so nothing crashes. Doctor names such a file here, once, with what Cairn does instead.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from '../fs/json.mjs';

// A larger file is not parsed by doctor (it is not damaged for that): the ledger grows with use.
const MAX_CHECKED_BYTES = 32 * 1024 * 1024;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const schemaIs = (expected) => (value) => (value.schema === expected ? null : `schema is ${JSON.stringify(value.schema ?? null)}, expected "${expected}"`);
const jobsObject = (value) => (value.jobs === undefined || isObject(value.jobs) ? null : '"jobs" must be an object');

/** Each file: path in the home, an extra check of a parsed object, and what Cairn does while it is unusable. */
export const STATE_FILE_CHECKS = Object.freeze([
  { path: 'hub/settings.json', check: (value) => (value.schema === undefined || value.schema === 'hub-settings/1' ? null : schemaIs('hub-settings/1')(value)),
    effect: 'the hub uses its default settings', fix: 'Save the settings again in the hub, or delete the file.' },
  { path: 'hub/maintenance.json', check: (value) => jobsObject(value) ?? (value.schema === undefined ? null : schemaIs('cairn.hub-maintenance/1')(value)),
    effect: 'every background job is off', fix: 'Turn the jobs on again in the hub (Scheduled), or delete the file.' },
  { path: 'hub/maintenance-state.json', check: jobsObject,
    effect: 'background jobs show as never run and run at their next turn', fix: 'Delete the file: the jobs write it again.' },
  { path: 'hub/schedules.json', check: (value) => schemaIs('cairn.schedules/1')(value) ?? (Array.isArray(value.tasks) ? null : '"tasks" must be a list'),
    effect: 'no scheduled task runs', fix: 'Open Scheduled in the hub and repair it (the old file is kept), or delete the file.' },
  { path: 'hub/schedules-state.json', check: (value) => (value.tasks === undefined || isObject(value.tasks) ? null : '"tasks" must be an object'),
    effect: 'scheduled tasks show no past runs', fix: 'Delete the file: the next run writes it again.' },
  { path: 'hub/service.json', check: schemaIs('cairn.hub-service/1'),
    effect: 'the background hub reads as not running', fix: 'Run `cairn service restart` (it rewrites the file), or delete it.' },
  { path: 'hub/sessions.json', check: schemaIs('cairn.hub-sessions/1'),
    effect: 'the session summary is rebuilt', fix: 'Delete the file: the hub rebuilds it.' },
  { path: 'state/changelog.json', check: (value) => (typeof value.lastSeen === 'string' ? null : '"lastSeen" must be a version string'),
    effect: '`cairn changelog` shows every release as unseen', fix: 'Run `cairn changelog --mark-seen`, or delete the file.' },
  { path: 'state/app-update-request.json', check: (value) => (typeof value.requestedAt === 'string' ? null : '"requestedAt" must be a date string'),
    effect: 'the desktop app ignores the update request', fix: 'Delete the file.' },
  { path: 'audit/latest.json', check: schemaIs('cairn.audit/1'),
    effect: 'the brief and the status line show no audit result', fix: 'Run `cairn audit` (it rewrites the file), or delete it.' },
  { path: 'packs-updates.json', check: (value) => schemaIs('cairn.pack-updates/1')(value) ?? (Array.isArray(value.packs) ? null : '"packs" must be a list'),
    effect: 'no pack update is shown until the next check', fix: 'Run `cairn pack outdated` (it rewrites the file), or delete it.' },
  { path: 'usage/github-quota.json', check: schemaIs('cairn.github-quota/1'),
    effect: 'the GitHub quota reads as never fetched', fix: 'Delete the file: the next quota read writes it again.' },
  { path: 'logs/config.json', check: schemaIs('cairn.log-config/1'),
    effect: 'the diagnostic journal uses its defaults (on, not detailed)', fix: 'Run `cairn logs on` (it rewrites the file), or delete it.' },
]);

function problemOf(path, check) {
  let stat;
  try {
    stat = statSync(path);
  } catch (error) {
    return error.code === 'ENOENT' ? null : `cannot be read (${error.code ?? error.message})`;
  }
  if (stat.isDirectory()) return 'is a folder, not a file';
  if (!stat.isFile() || stat.size > MAX_CHECKED_BYTES) return null;
  let text;
  try {
    text = readFileSync(path, 'utf8').replace(/^﻿/, '');
  } catch (error) {
    return `cannot be read (${error.code ?? error.message})`;
  }
  if (!text.trim()) return null;
  let value;
  try {
    value = parseJson(text);
  } catch (error) {
    return `is not valid JSON (${error.message})`;
  }
  if (!isObject(value)) return `must hold a JSON object, not ${value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value}`;
  return check ? check(value) : null;
}

/** Rows of the usage ledger Cairn cannot read (each JSON line needs tool, session_id, ts, model and unit). */
function ledgerProblem(path) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return 'is a folder, not a file';
  if (!stat.isFile() || stat.size > MAX_CHECKED_BYTES) return null;
  let invalid = 0;
  let rows = 0;
  for (const line of readFileSync(path, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    rows += 1;
    try {
      const row = parseJson(line);
      if (!(isObject(row) && typeof row.tool === 'string' && typeof row.session_id === 'string' && typeof row.ts === 'string'
        && Number.isFinite(new Date(row.ts).getTime()) && typeof row.model === 'string' && typeof row.unit === 'string')) invalid += 1;
    } catch {
      invalid += 1;
    }
  }
  return invalid ? `has ${invalid} of ${rows} row(s) Cairn cannot read` : null;
}

/** Doctor findings (rule `state-file-unreadable`, severity warn) for every state file Cairn cannot use. */
export function stateFileFindings(root) {
  const findings = [];
  const add = (path, problem, effect, fix) => findings.push({
    check: 'state', rule: 'state-file-unreadable', severity: 'warn', path, message: `${path} ${problem}: ${effect}.`, fix,
  });
  for (const { path: relativePath, check, effect, fix } of STATE_FILE_CHECKS) {
    const path = join(root, relativePath);
    const problem = problemOf(path, check);
    if (problem) add(path, problem, effect, fix);
  }
  const ledger = join(root, 'usage', 'ledger.jsonl');
  const ledgerIssue = ledgerProblem(ledger);
  if (ledgerIssue) add(ledger, ledgerIssue, 'those rows are left out of usage and the audit', 'Run `cairn usage collect`; rows that stay unreadable can be deleted from the file.');
  // This machine's copies of brain registries (core/brain/brains.mjs): used when the main brain is away.
  const mirrors = join(root, 'state', 'brains');
  let names = [];
  try { names = existsSync(mirrors) ? readdirSync(mirrors).filter((name) => name.endsWith('.json')) : []; } catch { names = []; }
  for (const name of names.sort()) {
    const path = join(mirrors, name);
    const problem = problemOf(path, (value) => (Array.isArray(value.brains) ? null : '"brains" must be a list'));
    if (problem) add(path, problem, 'this copy of a brain list is not used when its main brain is away', 'Delete the file: the next save of the brain list writes it again.');
  }
  return findings;
}

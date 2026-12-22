import { plural } from './plural.mjs';
// `cairn brief`: a deterministic "today" summary for a person starting the day, and for the hub's Home.
// Every section reads what Cairn already saved (doctor, the brain's note dates, proposals, the latest
// audit, replay and baseline results, the usage ledger, the background jobs' last results). No model,
// no network: the update section reads the last cached check only. A section without data says
// "No data" with status `none`; it is never left out.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, relative } from 'node:path';

import { defaultLedgerPath, latestAuditPath } from './audit/audit.mjs';
import { parseNote } from './brain/frontmatter.mjs';
import { listNotes } from './brain/vault.mjs';
import { doctorReport } from './doctor.mjs';
import { MAINTENANCE_IDS, MAINTENANCE_JOBS, readMaintenanceConfig, readMaintenanceState } from './hub/maintenance.mjs';
import { weekView } from './hub/usage.mjs';
import { appManaged } from './install/update.mjs';
import { cairnHome } from './install/state.mjs';
import { listProposals } from './proposals/store.mjs';
import { CHANGELOG_PATH, readChangelogReport, readSeen } from './release/changelog.mjs';
import { compareVersions, parseVersion } from './spec/semver.mjs';
import { latestResultFile } from './transcripts/run.mjs';
import { readLedgerReport } from './usage/ledger.mjs';
import { readIgnoredTools, withoutIgnoredRows } from './tools/ignored.mjs';
import { NEUTRAL_NAME } from './tools/presence.mjs';
import { currentVersion } from './version.mjs';
import { parseJson } from './fs/json.mjs';

export const BRIEF_SCHEMA = 'cairn.brief/1';
export const BRIEF_SECTIONS = Object.freeze(['setup', 'brain', 'proposals', 'audit', 'replay', 'baseline', 'usage', 'updates', 'maintenance']);
export const BRIEF_STATUSES = Object.freeze(['ok', 'attention', 'none']);
const DAY = 86_400_000;
// A saved result older than this is called out (same limits as the hub's overview).
const STALE = { audit: 7 * DAY, replay: 7 * DAY, baseline: 30 * DAY, ledger: DAY, updateCheck: 7 * DAY };
const DATE = /^(\d{4}-\d{2}-\d{2})/;

function section(id, title, status, text, command, extra = {}) {
  return { id, title, status, text, command, at: extra.at ?? null, ...(extra.data ? { data: extra.data } : {}) };
}

const noData = (id, title, why, command) => section(id, title, 'none', `No data: ${why}.`, command);

function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function age(at, now) {
  const time = new Date(at).getTime();
  if (!Number.isFinite(time)) return null;
  const days = Math.floor((now.getTime() - time) / DAY);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

function readJson(file) {
  return parseJson(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function setupSection(report, error) {
  const command = 'cairn doctor';
  if (!report) return noData('setup', 'Setup health', error ? `doctor failed (${error})` : 'doctor has not run yet', command);
  const issues = [
    !report.node.supported && `Node ${report.node.version ?? ''} is not supported`.replace('  ', ' '),
    report.drift.count > 0 && `${plural(report.drift.count, 'installed file')} changed or missing`,
    !report.installedBlocks.intact && 'an installed instruction block was edited',
    !report.vault.found && 'no brain vault found',
    !report.sqlite.fts5 && 'full-text search unavailable',
  ];
  const present = report.tools.filter((tool) => tool.present ?? tool.detected);
  const configured = present.filter((tool) => tool.configured);
  if (!present.length) issues.push('no AI tool found on this computer');
  else if (!configured.length) issues.push(`Cairn is not installed in the ${plural(present.length, 'AI tool')} found (cairn install)`);
  else if (configured.length < present.length) issues.push(`${plural(present.length - configured.length, 'AI tool')} found without Cairn`);
  issues.splice(0, issues.length, ...issues.filter(Boolean));
  const data = { issues: issues.length, tools: present.length, configured: configured.length, drift: report.drift.count };
  if (issues.length) return section('setup', 'Setup health', 'attention', `${issues.join('; ')}.`, command, { data });
  return section('setup', 'Setup health', 'ok', `Healthy: Cairn set up in ${plural(configured.length, 'AI tool')}, nothing drifted.`, command, { data });
}

/** Notes created and updated since `since` (YYYY-MM-DD), from their own dates: counts only, no titles. */
export function brainChangeCounts(vault, since) {
  const counts = { created: 0, updated: 0, byType: {}, unreadable: 0 };
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    if (/^log\.md$/i.test(path)) continue;
    let props;
    try {
      ({ props } = parseNote(readFileSync(file, 'utf8')));
    } catch {
      counts.unreadable += 1;
      continue;
    }
    if (!props.type) continue;
    const created = DATE.exec(String(props.created ?? ''))?.[1] ?? null;
    const updated = DATE.exec(String(props.updated ?? ''))?.[1] ?? null;
    const change = created && created >= since ? 'created' : updated && updated >= since ? 'updated' : null;
    if (!change) continue;
    counts[change] += 1;
    const type = String(props.type);
    counts.byType[type] = (counts.byType[type] ?? 0) + 1;
  }
  return counts;
}

function brainSection(vault, now) {
  const command = 'cairn brain query --limit 20';
  if (!vault || !existsSync(vault)) return noData('brain', 'Brain changes', 'no brain vault found', 'cairn init');
  const since = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  let counts;
  try {
    counts = brainChangeCounts(vault, since);
  } catch (error) {
    return noData('brain', 'Brain changes', `the brain could not be read (${error.message})`, command);
  }
  const types = Object.entries(counts.byType).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type, count]) => `${type} ${count}`).join(', ');
  const unreadable = counts.unreadable ? ` ${plural(counts.unreadable, 'file')} could not be read.` : '';
  const text = counts.created + counts.updated === 0
    ? `Nothing created or updated since yesterday (${since}).${unreadable}`
    : `Since yesterday: ${plural(counts.created, 'note')} created, ${counts.updated} updated (${types}).${unreadable}`;
  return section('brain', 'Brain changes', counts.unreadable ? 'attention' : 'ok', text, command, { data: { since, ...counts } });
}

function proposalsSection(home) {
  const command = 'cairn propose list';
  let listed;
  try {
    listed = listProposals(home);
  } catch (error) {
    return noData('proposals', 'Pending proposals', `proposals could not be listed (${error.message})`, command);
  }
  const pending = listed.proposals.filter(({ status }) => status === 'proposed').length;
  const unreadable = listed.unreadable.length;
  const data = { pending, total: listed.proposals.length, unreadable };
  const tail = unreadable ? ` ${plural(unreadable, 'proposal file')} unreadable.` : '';
  if (pending || unreadable) {
    return section('proposals', 'Pending proposals', 'attention', `${plural(pending, 'proposal')} waiting for your review.${tail}`, command, { data });
  }
  return section('proposals', 'Pending proposals', 'ok', 'No proposal waiting for review.', command, { data });
}

function auditSection(home, now) {
  const command = 'cairn audit';
  const file = latestAuditPath(home);
  if (!existsSync(file)) return noData('audit', 'Last audit', 'no audit has run yet', command);
  let audit;
  try {
    audit = readJson(file);
  } catch (error) {
    return section('audit', 'Last audit', 'attention', `The last audit could not be read (${error.message}).`, command);
  }
  const warn = audit.counts?.warn ?? 0;
  const info = audit.counts?.info ?? 0;
  const notRun = (audit.notRun ?? []).length;
  const stale = ageOver(audit.generated, now, STALE.audit);
  const text = `${plural(warn, 'warning')}, ${plural(info, 'note')}${notRun ? `, ${plural(notRun, 'check')} not run` : ''}; ${age(audit.generated, now) ?? 'date unknown'}.`;
  return section('audit', 'Last audit', warn > 0 || stale ? 'attention' : 'ok', `${text}${stale ? ' Older than a week.' : ''}`, command,
    { at: audit.generated ?? null, data: { warn, info, notRun } });
}

function ageOver(at, now, limit) {
  const time = new Date(at).getTime();
  return Number.isFinite(time) && now.getTime() - time > limit;
}

function replaySection(home, now) {
  const command = 'cairn eval replay';
  const file = latestResultFile(home, 'replay');
  if (!file) return noData('replay', 'Last replay', 'no replay result saved yet', command);
  let result;
  try {
    result = readJson(file);
  } catch (error) {
    return section('replay', 'Last replay', 'attention', `${basename(file)} could not be read (${error.message}).`, command);
  }
  const summary = result.summary ?? {};
  const at = result.generated ?? statSync(file).mtime.toISOString();
  const rate = typeof summary.passRate === 'number' ? `${(summary.passRate * 100).toFixed(1)}%` : 'no pass rate';
  const fail = summary.fail ?? 0;
  const stale = ageOver(at, now, STALE.replay);
  const text = `${rate} (${summary.pass ?? 0} pass, ${fail} fail, ${summary.noEvidence ?? 0} without evidence); ${age(at, now) ?? 'date unknown'}.${stale ? ' Older than a week.' : ''}`;
  return section('replay', 'Last replay', fail > 0 || stale ? 'attention' : 'ok', text, command,
    { at, data: { passRate: summary.passRate ?? null, pass: summary.pass ?? 0, fail, noEvidence: summary.noEvidence ?? 0 } });
}

function baselineSection(home, now) {
  const command = 'cairn eval baseline --split YYYY-MM-DD';
  const file = latestResultFile(home, 'baseline');
  if (!file) return noData('baseline', 'Last baseline', 'no baseline report saved yet', command);
  let result;
  try {
    result = readJson(file);
  } catch (error) {
    return section('baseline', 'Last baseline', 'attention', `${basename(file)} could not be read (${error.message}).`, command);
  }
  // A gate the sessions cannot settle is said as such, and does not ask for attention.
  const g1 = result.gates?.g1?.verdict ?? null;
  const g2 = result.gates?.g2?.verdict ?? null;
  const words = (gate) => (gate?.unclear ? 'no clear change' : gate?.verdict ?? 'no verdict');
  const regressions = (result.gates?.g2?.regressions ?? []).filter((item) => item.significant !== false).length;
  const at = result.generated ?? statSync(file).mtime.toISOString();
  const stale = ageOver(at, now, STALE.baseline);
  const text = `Cost per session: ${words(result.gates?.g1)}; behaviour: ${words(result.gates?.g2)}${regressions ? ` (${plural(regressions, 'check')} got worse)` : ''}; ${age(at, now) ?? 'date unknown'}.${stale ? ' Older than a month.' : ''}`;
  const attention = g1 === 'not met' || (g2 === 'not met' && !result.gates.g2.unclear) || regressions > 0 || stale;
  return section('baseline', 'Last baseline', attention ? 'attention' : 'ok', text, command, { at, data: { g1, g2, regressions } });
}

// 1840000 -> "1.84M", 12500 -> "12.5k", 1.6 -> "1.6": short, at most three significant digits past a thousand.
function shortAmount(value) {
  const n = Number(value) || 0;
  const scaled = (div, suffix) => `${Number((n / div).toPrecision(3))}${suffix}`;
  if (Math.abs(n) >= 1e9) return scaled(1e9, 'B');
  if (Math.abs(n) >= 1e6) return scaled(1e6, 'M');
  if (Math.abs(n) >= 1e4) return scaled(1e3, 'k');
  return String(Math.round(n * 100) / 100);
}

/** One tool's amount in its own unit: "1.84M tokens", "1 credit", "203 AIU" (an acronym stays as it is). */
export function usageAmount(total, unit) {
  // Copilot records nano-AIU; people read AIU (1 AIU = 1e9 nano-AIU), as the hub shows it.
  if (unit === 'nano_aiu') return usageAmount((Number(total) || 0) / 1e9, 'AIU');
  const word = String(unit);
  const one = Number(total) === 1 || /^[A-Z]+$/.test(word) || word.endsWith('s') || word.includes(' ');
  return `${shortAmount(total)} ${one ? word : `${word}s`}`;
}

/** "Claude Code 1.84M tokens": the tool's usual name and its native units, never summed across units. */
export function usageLine(id, units = {}) {
  return `${NEUTRAL_NAME[id] ?? id} ${Object.entries(units).map(([unit, { total }]) => usageAmount(total, unit)).join(' + ')}`;
}

// `loaded` is a ledger the caller already read ({ rows, invalid, mtime }: the hub's cached copy), so a
// brief does not read and parse a large ledger file again.
function usageSection(ledgerPath, now, ignored = [], loaded = null) {
  const command = 'cairn usage report --by tool';
  if (loaded ? !loaded.exists : !existsSync(ledgerPath)) return noData('usage', 'Usage this week', 'no usage collected yet (cairn usage collect)', 'cairn usage collect');
  let report;
  let mtime;
  try {
    report = loaded ? { rows: loaded.rows, invalid: loaded.invalid } : readLedgerReport(ledgerPath);
    mtime = loaded ? loaded.mtime : statSync(ledgerPath).mtime.toISOString();
  } catch (error) {
    return section('usage', 'Usage this week', 'attention', `The usage ledger could not be read (${error.message}).`, command);
  }
  const { week } = weekView({ ledger: { rows: withoutIgnoredRows(report.rows, ignored) }, now });
  const tools = Object.entries(week.tools ?? {}).sort((a, b) => b[1].sessions - a[1].sessions || a[0].localeCompare(b[0]));
  // Native units only, per tool, never added across tools or converted to money.
  const perTool = tools.map(([id, item]) => usageLine(id, item.units));
  const stale = ageOver(mtime, now, STALE.ledger);
  const invalid = report.invalid ? ` ${plural(report.invalid, 'unreadable ledger row')} skipped.` : '';
  const text = week.sessions === 0
    ? `No session recorded in the last 7 days.${stale ? ` Ledger last collected ${age(mtime, now)}.` : ''}${invalid}`
    : `${plural(week.sessions, 'session')} in the last 7 days: ${perTool.join('; ')}.${stale ? ` Ledger last collected ${age(mtime, now)}.` : ''}${invalid}`;
  return section('usage', 'Usage this week', stale || report.invalid ? 'attention' : 'ok', text, command,
    { at: mtime, data: { sessions: week.sessions, units: week.units, tools: Object.fromEntries(tools.map(([id, item]) => [id, { sessions: item.sessions, units: item.units }])) } });
}

/**
 * Release notes not read yet: null when nothing was ever marked seen (a first install is not nagged),
 * when this Cairn is not newer than the version marked seen, or when either version cannot be read.
 * Reads the state file and the local CHANGELOG.md only; never writes, never goes online.
 */
export function unreadReleaseNotes(home, { version = currentVersion(), changelogPath = CHANGELOG_PATH } = {}) {
  const seen = readSeen(home);
  const current = parseVersion(version);
  const last = seen && parseVersion(seen.version);
  if (!current || !last || compareVersions(current, last) <= 0) return null;
  let unread = null;
  try {
    unread = readChangelogReport({ path: changelogPath, current: version, home }).versions.length;
  } catch {
    unread = null;
  }
  return { current: version, lastSeen: seen.version, unread };
}

function releaseNotesText(notes) {
  if (!notes) return '';
  const what = notes.unread ? `${plural(notes.unread, 'version')} with release notes you have not read` : 'release notes you have not read';
  return ` Since ${notes.lastSeen}: ${what} (cairn changelog).`;
}

function updatesSection(home, now, env, release = {}) {
  const command = 'cairn update --check';
  let releaseNotes = null;
  try {
    releaseNotes = unreadReleaseNotes(home, release);
  } catch {
    releaseNotes = null;
  }
  const notesText = releaseNotesText(releaseNotes);
  const jobs = readMaintenanceState(home).jobs ?? {};
  const packs = jobs['packs-update'];
  const packMatch = /(\d+) update\(s\) available/.exec(packs?.lastStatus === 'done' ? packs.summary ?? '' : '');
  const packUpdates = packMatch ? Number(packMatch[1]) : 0;
  const packText = packs?.lastStatus === 'done' ? ` Packs: ${packs.summary} (${age(packs.finishedAt, now) ?? 'date unknown'}).` : '';
  if (appManaged(env)) {
    return section('updates', 'Updates', packUpdates ? 'attention' : 'none',
      `The Cairn app checks for Cairn updates itself.${packText || ' Packs: No data: no pack update check recorded.'}${notesText}`, packUpdates ? 'cairn pack outdated' : command,
      { data: { cairn: null, packUpdates, appManaged: true, releaseNotes } });
  }
  const check = jobs['update-check'];
  if (!check?.update || check.lastStatus !== 'done') {
    const why = check?.lastStatus === 'failed' ? `the last update check failed (${check.error ?? 'no reason recorded'})` : 'no update check recorded (the hub job "Check for Cairn updates" keeps one; this brief never goes online)';
    return section('updates', 'Updates', packUpdates ? 'attention' : 'none', `No data: ${why}.${packText}${notesText}`, command, { data: { cairn: null, packUpdates, releaseNotes } });
  }
  const at = check.finishedAt ?? check.lastRun ?? null;
  const stale = ageOver(at, now, STALE.updateCheck);
  const cairn = check.update.update
    ? `Cairn update available: ${check.update.available ?? `${plural(check.update.behind, 'new commit')}`}`
    : 'Cairn is up to date';
  const text = `${cairn} (checked ${age(at, now) ?? 'at an unknown date'}).${packText}${stale ? ' The check is older than a week.' : ''}${notesText}`;
  return section('updates', 'Updates', check.update.update || packUpdates ? 'attention' : 'ok', text, command,
    { at, data: { cairn: check.update, packUpdates, releaseNotes } });
}

function maintenanceSection(home) {
  const command = 'cairn hub';
  const { jobs: config, notes } = readMaintenanceConfig(home);
  const state = readMaintenanceState(home).jobs ?? {};
  const enabled = MAINTENANCE_IDS.filter((id) => config[id].enabled);
  const ran = MAINTENANCE_IDS.filter((id) => state[id]?.lastRun);
  if (!enabled.length && !ran.length) {
    return noData('maintenance', 'Background jobs', notes.length ? notes.join('; ') : 'no background job is on', command);
  }
  const failed = MAINTENANCE_IDS.filter((id) => state[id]?.lastStatus === 'failed')
    .map((id) => ({ id, title: MAINTENANCE_JOBS[id].title, error: state[id].error ?? null, at: state[id].finishedAt ?? state[id].lastRun ?? null }));
  const data = { enabled: enabled.length, failed };
  if (failed.length) {
    return section('maintenance', 'Background jobs', 'attention',
      `${plural(failed.length, 'job')} failed on their last run: ${failed.map(({ title, error }) => `${title}${error ? ` (${error})` : ''}`).join('; ')}.`, command, { data });
  }
  return section('maintenance', 'Background jobs', notes.length ? 'attention' : 'ok',
    `${plural(enabled.length, 'job')} on, none failed on its last run.${notes.length ? ` ${notes.join('; ')}.` : ''}`, command, { data });
}

/**
 * The brief. `doctor` is a doctor report already computed (the hub passes its cached one); when it is
 * undefined, doctor runs here. `doctorError` says why there is none.
 */
export function buildBrief({ home, vault = null, now = new Date(), doctor, doctorError = null, ledgerPath, ledger = null, env = process.env, release = {} } = {}) {
  const root = cairnHome(home);
  let report = doctor;
  let failure = doctorError;
  if (report === undefined) {
    try {
      report = doctorReport({ home: root, vault: vault ?? undefined, env });
    } catch (error) {
      report = null;
      failure = error.message;
    }
  }
  const brainVault = vault ?? report?.vault?.path ?? null;
  // One failing section never hides the others: it becomes a "No data" section with its reason.
  const guarded = (id, title, command, build) => {
    try {
      return build();
    } catch (error) {
      return noData(id, title, `could not be read (${error.message})`, command);
    }
  };
  const sections = [
    guarded('setup', 'Setup health', 'cairn doctor', () => setupSection(report, failure)),
    guarded('brain', 'Brain changes', 'cairn brain query --limit 20', () => brainSection(brainVault, now)),
    guarded('proposals', 'Pending proposals', 'cairn propose list', () => proposalsSection(root)),
    guarded('audit', 'Last audit', 'cairn audit', () => auditSection(root, now)),
    guarded('replay', 'Last replay', 'cairn eval replay', () => replaySection(root, now)),
    guarded('baseline', 'Last baseline', 'cairn eval baseline --split YYYY-MM-DD', () => baselineSection(root, now)),
    guarded('usage', 'Usage this week', 'cairn usage report --by tool', () => usageSection(ledgerPath ?? defaultLedgerPath(root, env), now, readIgnoredTools({ home: root, env }), ledger)),
    guarded('updates', 'Updates', 'cairn update --check', () => updatesSection(root, now, env, release)),
    guarded('maintenance', 'Background jobs', 'cairn hub', () => maintenanceSection(root)),
  ];
  const counts = Object.fromEntries(BRIEF_STATUSES.map((status) => [status, sections.filter((item) => item.status === status).length]));
  return {
    schema: BRIEF_SCHEMA,
    generatedAt: now.toISOString(),
    day: localDay(now),
    status: counts.attention ? 'attention' : counts.ok ? 'ok' : 'none',
    counts,
    sections,
  };
}

const MARK = { ok: 'ok', attention: '!!', none: '--' };

export function formatBrief(brief) {
  const lines = [`Cairn brief for ${brief.day}: ${brief.counts.attention} to look at, ${brief.counts.ok} ok, ${brief.counts.none} without data.`];
  for (const item of brief.sections) {
    lines.push(`[${MARK[item.status]}] ${item.title}: ${item.text}`);
    lines.push(`     more: ${item.command}`);
  }
  return `${lines.join('\n')}\n`;
}

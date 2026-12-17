// Reads the diagnostic journal back as an audit: findings with ids (LOG-01, LOG-02 ...), most frequent
// first, for the head of the support report and for `cairn logs --summary`. Deterministic, no model.
import { readEvents } from './events.mjs';

export const SUMMARY_SCHEMA = 'cairn.log-summary/1';
const DAY = 86_400_000;

const TITLES = {
  'cli.crash': 'A command crashed',
  'cli.command': 'A command failed',
  'hub.request': 'The hub answered with an error',
  'hub.request.slow': 'The hub answered slowly',
  'hub.warm': 'The hub took long to get ready',
  'hub.doctor': 'The health check (doctor) was slow',
  'hub.install': 'Reading the install state was slow',
  'service.hub.exit': 'The hub stopped unexpectedly',
  'service.giveup': 'The background service gave up restarting the hub',
  'job.end': 'A background job failed',
  'workspace.session.end': 'A Workspace session ended with an error',
  'update.check': 'An update check failed',
  'update.apply': 'An update failed',
  'backup.run': 'A brain backup failed',
  'brain.sync': 'A brain sync (push, pull or fetch) failed',
  'app.hub.fail': 'The app could not start the hub',
  'app.update': 'The app could not update',
  'app.export': 'The app could not export the diagnostics',
  'app.open': 'The app could not open the documentation or the browser',
};

// What tells two problems of one event apart: the command, the route, the job kind, the tool.
const SUBJECT = ['command', 'sub', 'route', 'kind', 'tool', 'reason'];

function keyOf(line) {
  const subject = SUBJECT.map((key) => line[key]).filter((value) => value !== undefined).join(' ');
  return [line.ev, subject, line.error ?? (line.exit !== undefined ? `exit ${line.exit}` : '')].join('|');
}

/**
 * summarizeEvents(events, { now, days }) -> { schema, window, counts, versions, findings, recentErrors }.
 * A finding groups warn and error lines by event, subject and error code.
 */
export function summarizeEvents(events, { now = new Date(), days = 7 } = {}) {
  const counts = { error: 0, warn: 0, info: 0, debug: 0 };
  const versions = new Map();
  const groups = new Map();
  for (const line of events) {
    counts[line.lvl] = (counts[line.lvl] ?? 0) + 1;
    if (line.v) {
      const seen = versions.get(line.v);
      versions.set(line.v, { version: line.v, first: seen?.first ?? line.t, last: line.t });
    }
    if (line.lvl !== 'error' && line.lvl !== 'warn') continue;
    const key = keyOf(line);
    const group = groups.get(key) ?? {
      event: line.ev, level: line.lvl, title: TITLES[line.ev] ?? line.ev,
      subject: Object.fromEntries(SUBJECT.filter((name) => line[name] !== undefined).map((name) => [name, line[name]])),
      error: line.error ?? null, count: 0, first: line.t, last: line.t, versions: new Set(), frames: line.frames ?? null,
    };
    group.count += 1;
    group.last = line.t;
    if (line.lvl === 'error') group.level = 'error';
    if (line.v) group.versions.add(line.v);
    if (!group.frames && line.frames) group.frames = line.frames;
    groups.set(key, group);
  }
  const findings = [...groups.values()]
    .sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1) || b.count - a.count || b.last.localeCompare(a.last))
    .map((group, index) => ({ id: `LOG-${String(index + 1).padStart(2, '0')}`, ...group, versions: [...group.versions].sort() }));
  const dropped = events.reduce((sum, line) => sum + (line.dropped ?? 0), 0);
  return {
    schema: SUMMARY_SCHEMA,
    window: { days, from: new Date(now.getTime() - days * DAY).toISOString(), to: now.toISOString(), events: events.length },
    counts,
    versions: [...versions.values()],
    findings,
    // Fields refused by the journal: a Cairn bug to fix (a caller passed something not declared), never data.
    droppedFields: dropped,
    recentErrors: events.filter((line) => line.lvl === 'error').slice(-20),
  };
}

export function summarizeJournal(home, { now = new Date(), days = 7 } = {}) {
  return summarizeEvents(readEvents(home, { since: new Date(now.getTime() - days * DAY), level: 'debug' }), { now, days });
}

/** Plain text for a terminal. */
export function formatSummary(summary) {
  const lines = [`Diagnostic journal, last ${summary.window.days} days: ${summary.window.events} events (${summary.counts.error} errors, ${summary.counts.warn} warnings).`];
  if (summary.versions.length) lines.push(`Cairn versions seen: ${summary.versions.map(({ version }) => version).join(', ')}.`);
  if (!summary.findings.length) lines.push('No problem recorded.');
  for (const finding of summary.findings) {
    const subject = Object.values(finding.subject).join(' ');
    lines.push(`${finding.id} ${finding.level.padEnd(5)} ${finding.title}${subject ? ` (${subject})` : ''}${finding.error ? `: ${finding.error}` : ''}, ${finding.count}x, last ${finding.last}`);
  }
  if (summary.droppedFields) lines.push(`${summary.droppedFields} field(s) were refused by the journal (a Cairn bug worth reporting, no data was written).`);
  return lines.join('\n');
}

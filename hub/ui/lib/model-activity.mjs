// Live activity view models: the jobs dock, the notifications centre and the "Recent activity" feed.
// Pure functions over API data (GET /api/jobs, /api/overview, /api/proposals, /api/maintenance,
// /api/brain/brains, /api/install, /api/usage): no fetch, no DOM, so they run in node tests.
import { relTime, fmtDurationMs, plural, plainNote, fmtTime, fmtDate, proposalTitle } from './format.mjs';

/** Job kinds (core/hub/jobs.mjs JOB_KINDS + MAINTENANCE_KINDS) -> a noun, a past-tense line and where its result shows. */
export const JOB_META = {
  audit: { label: 'Audit', done: 'Audit finished', href: '#/improvements', see: 'See findings' },
  replay: { label: 'Behaviour checks', done: 'Behaviour checks ran', href: '#/quality', see: 'See checks' },
  baseline: { label: 'Before and after comparison', done: 'Before and after compared', href: '#/quality', see: 'See goals' },
  collect: { label: 'Usage collection', done: 'Usage collected', href: '#/usage', see: 'See usage' },
  'brain-index': { label: 'Brain index rebuild', done: 'Brain index rebuilt', href: '#/brain', see: 'Open brain' },
  'brains-pull': { label: 'Brain sync', done: 'Brains synced from their remotes', href: '#/brain', see: 'Open brain' },
  'brains-share': { label: 'Team brains', done: 'Team brains shared', href: '#/brain', see: 'Open brain' },
  'brains-index': { label: 'Brain indexes', done: 'Brain indexes refreshed', href: '#/brain', see: 'Open brain' },
  'learn-sessions': { label: 'Reading your sessions', done: 'Sessions read', href: '#/control/learning', see: 'See what waits' },
  'architecture-check': { label: 'Setup checks', done: 'Setup checked', href: '#/setup/health', see: 'See health' },
  'packs-update': { label: 'Pack update check', done: 'Packs checked for updates', href: '#/setup/packs', see: 'See packs' },
  'packs-apply': { label: 'Pack updates', done: 'Packs updated', href: '#/setup/packs', see: 'See packs' },
  'update-check': { label: 'Cairn update check', done: 'Checked for a Cairn update', href: '#/setup/updates', see: 'See updates' },
  'update-apply': { label: 'Cairn update', done: 'Cairn updated', href: '#/setup/updates', see: 'See updates' },
  'doctor-fix': { label: 'Safe fixes', done: 'Safe fixes ran', href: '#/setup/health', see: 'See health' },
  install: { label: 'Apply to my tools', done: 'Cairn applied to your tools', href: '#/setup/tools', see: 'See tools' },
};
// Maintenance job ids (GET /api/maintenance) that differ from the job kind they start.
const MAINT_KIND = { 'usage-collect': 'collect' };
// Kinds a person can start again from a failure (direct actions start at once, the others preview first).
const RETRY_ACTION = { audit: 'audit', replay: 'replay', collect: 'collect', 'brain-index': 'brain-index', 'update-check': 'update-check', install: 'install' };

export const jobMeta = (kind) => JOB_META[MAINT_KIND[kind] || kind] || { label: String(kind || 'Job'), done: `${kind || 'Job'} finished`, href: null, see: null };

const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };
// A job's own result in one line when the kind has a known shape (as the maintenance summaries say it), else its last log line.
function resultLine(job) {
  const r = job && job.result;
  if (r && typeof r === 'object') {
    if (job.kind === 'brains-pull') return `${plural(r.updated ?? 0, 'brain')} updated, ${fmtCount(r.unchanged ?? 0)} up to date${r.skipped && r.skipped.length ? `, ${fmtCount(r.skipped.length)} skipped` : ''}`;
    if (job.kind === 'brains-share') return r.brains && r.brains.length ? `${plural(r.shared ?? 0, 'brain')} shared, ${fmtCount(r.unchanged ?? 0)} up to date` : 'No brain is set to Shared';
    if (job.kind === 'brains-index') return `${plural(r.changed ?? 0, 'note')} changed in ${plural(r.brains ?? 0, 'brain')}`;
    if (job.kind === 'packs-update') return r.available ? `${plural(r.available, 'pack update')} available` : 'Every pack is up to date';
    if (job.kind === 'update-check') return r.update ? `An update is available${r.available ? `: ${r.available}` : ''}` : 'Cairn is up to date';
  }
  return trimLead(lastLine(job), job.kind);
}
const fmtCount = (n) => String(n);
// "Audit finished: 3 warnings" under the title "Audit finished" reads twice: drop a lead that repeats the job's name.
function trimLead(text, kind) {
  if (!text) return text;
  const word = jobMeta(kind).label.split(' ')[0].toLowerCase();
  const m = /^([^:]{1,32}):\s+(.+)$/.exec(text);
  if (!m || m[1].split(' ')[0].toLowerCase() !== word) return text;
  return m[2].charAt(0).toUpperCase() + m[2].slice(1);
}
const lastLine = (job) => { const log = Array.isArray(job && job.log) ? job.log.filter((l) => String(l).trim()) : []; return log.length ? plainNote(log[log.length - 1]) : null; };
const errorText = (e) => plainNote((e && (e.message || e)) || 'The job stopped with no message; see the job log.');

/**
 * The last log lines of a job, as the dock shows them under a failure: { lines, omitted } with blank lines
 * dropped and each line cut at 400 characters; null when the job logged nothing.
 */
export function logTail(job, max = 50) {
  const lines = (Array.isArray(job && job.log) ? job.log : []).map((l) => String(l ?? '').replace(/\s+$/, '')).filter((l) => l.trim());
  if (!lines.length) return null;
  const kept = lines.slice(-max).map((l) => (l.length > 400 ? `${l.slice(0, 399)}…` : l));
  return { lines: kept, omitted: Math.max(0, Number(job.logOmitted) || 0) + (lines.length - kept.length) };
}

/** How long a finished job stays in the dock before it leaves for the notifications centre. */
export const DOCK_LINGER_MS = 6000;

/**
 * The jobs dock: every running job, plus jobs that ended in the last DOCK_LINGER_MS (done) or that failed
 * and were not dismissed. Running first (oldest first: the one that has waited longest), then ended ones.
 * Rows: {id, kind, label, state: running|done|failed, glyph, elapsed, step, steps, href, see, leaving, retry, log}
 * (`log`: logTail() for a failed job, else null).
 * `messages` maps a job id to the result line trackJob already wrote (resultMessage), when there is one.
 */
export function dockRows(jobs = [], { now = new Date(), dismissed = new Set(), messages = {} } = {}) {
  const t = now.getTime();
  const rows = [];
  for (const j of jobs || []) {
    if (!j || !j.id || dismissed.has(j.id)) continue;
    const started = ms(j.startedAt);
    const ended = ms(j.finishedAt);
    const running = j.status === 'running';
    if (!running) {
      if (j.status === 'done' && (ended === null || t - ended > DOCK_LINGER_MS)) continue;
      if (j.status === 'failed' && ended !== null && t - ended > 30 * 60000) continue; // an old failure lives in the centre only
    }
    const meta = jobMeta(j.kind);
    const elapsed = started === null ? null : (running ? t : ended ?? t) - started;
    rows.push({
      id: j.id, kind: j.kind, label: meta.label,
      state: running ? 'running' : j.status === 'failed' ? 'failed' : 'done',
      glyph: running ? 'pending' : j.status === 'failed' ? 'problem' : 'ok',
      elapsed: elapsed === null ? '' : fmtDurationMs(Math.max(0, elapsed)).replace(/\.\ds$/, 's'),
      step: running ? lastLine(j) || 'Starting…' : j.status === 'failed' ? errorText(j.error) : (messages[j.id] || resultLine(j) || meta.done),
      steps: (j.logOmitted || 0) + (Array.isArray(j.log) ? j.log.length : 0),
      href: meta.href, see: meta.see,
      leaving: !running && j.status === 'done' && ended !== null && t - ended > DOCK_LINGER_MS - 1200,
      retry: j.status === 'failed' ? RETRY_ACTION[j.kind] || null : null,
      // A failed job opens its last log lines in place (the API keeps the last 50): no trip to a terminal.
      log: j.status === 'failed' ? logTail(j) : null,
      started,
    });
  }
  const rank = { running: 0, failed: 1, done: 2 };
  return rows.sort((a, b) => rank[a.state] - rank[b.state] || (a.started ?? 0) - (b.started ?? 0));
}

/** One line for the dock header: "2 jobs running", "1 job failed", "Done". */
export function dockSummary(rows) {
  const running = rows.filter((r) => r.state === 'running').length;
  const failed = rows.filter((r) => r.state === 'failed').length;
  if (running) return { text: `${plural(running, 'job')} running`, glyph: 'pending' };
  if (failed) return { text: `${plural(failed, 'job')} failed`, glyph: 'problem' };
  return { text: 'Finished', glyph: 'ok' };
}

/* ---------------- Notifications centre ---------------- */

// Runs of a scheduled task worth telling; a skipped, missed or stopped one is not news.
const TASK_OUTCOME = { done: ['ok', 'done'], failed: ['problem', 'failed'], timeout: ['problem', 'stopped at its time limit'], interrupted: ['problem', 'interrupted'] };

const TONE = { ok: 'ok', problem: 'problem', needs: 'needs', info: 'info', check: 'check', pending: 'pending' };

/**
 * Notifications, newest first: finished and failed jobs (with a recovery action), maintenance runs that failed,
 * improvements waiting, a Cairn or pack update, a brain behind its remote, behaviour checks that got worse.
 * Each: {id, glyph, title, body, at, action: {label, href} | {label, run, params}, unread}.
 * Ids are stable per event (a new replay run or a new update makes a new id), so read state survives reloads.
 */
export function notifications({ jobs = [], overview = null, proposals = null, maintenance = null, schedules = null, brains = null, install = null } = {}, { read = new Set(), readBefore = null, now = new Date() } = {}) {
  const list = [];
  const before = ms(readBefore);
  // Unread: not marked read, and not older than the first visit's baseline (no wall of old news on day one).
  const isUnread = (n) => !read.has(n.id) && !(before !== null && ms(n.at) !== null && ms(n.at) < before);
  const push = (n) => { if (n && !list.some((x) => x.id === n.id)) list.push({ ...n, glyph: TONE[n.glyph] || 'info', unread: isUnread(n) }); };

  // Jobs this hub ran (kept in memory by the hub: the last 20).
  for (const j of jobs || []) {
    if (!j || j.status === 'running' || !j.finishedAt) continue;
    const meta = jobMeta(j.kind);
    if (j.status === 'failed') {
      const retry = RETRY_ACTION[j.kind];
      push({ id: `job:${j.id}`, glyph: 'problem', title: `${meta.label} failed`, body: errorText(j.error), at: j.finishedAt,
        action: retry ? { label: 'Try again', run: retry } : meta.href ? { label: meta.see, href: meta.href } : null });
    } else {
      push({ id: `job:${j.id}`, glyph: 'ok', title: meta.done, body: resultLine(j), at: j.finishedAt, action: meta.href ? { label: meta.see, href: meta.href } : null });
    }
  }

  // Background maintenance that failed on its last run (the scheduler's own record, survives restarts).
  for (const m of (maintenance && maintenance.jobs) || []) {
    if (m.lastStatus !== 'failed' && m.lastStatus !== 'interrupted') continue;
    push({ id: `maint:${m.id}:${m.lastRun}`, glyph: 'problem', title: `${m.title || jobMeta(m.id).label}: ${m.lastStatus === 'interrupted' ? 'interrupted' : 'failed'}`,
      body: m.lastStatus === 'interrupted' ? 'The hub stopped while it ran. It runs again at its next turn, or now.' : errorText(m.error), at: m.lastRun,
      action: { label: 'Run now', run: 'maintenance-run', params: { job: m.id } } });
  }

  // The person's scheduled tasks: the last run of each (what it said, or why it failed), and one Cairn turned off.
  for (const task of (schedules && schedules.tasks) || []) {
    const href = `#/scheduled/${encodeURIComponent(task.id)}`;
    const run = (task.runs || []).find((r) => TASK_OUTCOME[r.status]);
    if (!run && !task.pausedWhy) continue;
    if (task.pausedWhy) {
      push({ id: `task-off:${task.id}:${run ? run.at : ''}`, glyph: 'needs', title: `${task.name} was turned off`, at: (run && run.at) || task.armedAt || null,
        body: task.pausedWhy === 'script-changed' ? 'Its script changed since you approved it.' : 'It failed several times in a row.', action: { label: 'See the task', href } });
      continue;
    }
    const [glyph, word] = TASK_OUTCOME[run.status];
    push({ id: `task:${run.id}`, glyph, title: `${task.name}: ${word}`, body: run.error || run.summary || '', at: run.endedAt || run.at, action: { label: 'See the run', href } });
  }

  // Improvements waiting: one notification per proposal, the newest first (at most 4, then a summary).
  const waiting = ((proposals && proposals.proposals) || []).filter((p) => p.status === 'proposed').sort((a, b) => (ms(b.created) ?? 0) - (ms(a.created) ?? 0));
  waiting.slice(0, 4).forEach((p) => push({ id: `proposal:${p.id}`, glyph: 'needs', title: 'New improvement to review', body: proposalTitle(p), at: p.created, action: { label: 'Review', href: `#/improvements/${encodeURIComponent(p.id)}` } }));
  if (waiting.length > 4) push({ id: `proposals:more:${waiting.length}`, glyph: 'needs', title: `${plural(waiting.length - 4, 'more improvement')} waiting`, body: 'Older proposals, still waiting for a decision.', at: waiting[4].created, action: { label: 'Open the list', href: '#/improvements' } });

  // Behaviour checks that got worse (overview: quality.gates.g2.regressions), keyed by the replay run.
  const q = overview && overview.quality;
  const regressions = (q && q.gates && q.gates.g2 && q.gates.g2.regressions) || [];
  if (regressions.length) {
    const names = regressions.map((r) => r.title || r.id).filter(Boolean);
    push({ id: `checks:${(q.replay && q.replay.generatedAt) || 'latest'}:${regressions.map((r) => r.id).join(',')}`, glyph: 'problem',
      title: `${plural(regressions.length, 'check')} got worse`, body: names.slice(0, 2).join(' · ') + (names.length > 2 ? ` and ${names.length - 2} more` : ''),
      at: (q.replay && q.replay.generatedAt) || null, action: { label: 'See checks', href: '#/quality' } });
  }

  // A Cairn update (the update-check maintenance summary) and pack updates (GET /api/install packs[].update).
  const upd = ((maintenance && maintenance.jobs) || []).find((m) => m.id === 'update-check');
  if (upd && upd.lastStatus === 'done' && /update available/i.test(upd.summary || '')) {
    push({ id: `update:${upd.summary}`, glyph: 'info', title: 'A Cairn update is available', body: plainNote(upd.summary.replace(/^update available:\s*/i, 'New: ')), at: upd.lastRun, action: { label: 'See the update', href: '#/setup/updates' } });
  }
  for (const p of (install && Array.isArray(install.packs) ? install.packs : [])) {
    if (!p || typeof p !== 'object' || !p.update || !p.update.available) continue;
    const name = p.title || p.name || p.id;
    push({ id: `pack-update:${p.name || p.id}:${p.update.latestRef || p.update.latestCommit}`, glyph: 'info', title: `${name}: a newer version`, body: `${p.version ? `${p.version} → ` : ''}${p.update.latestRef || 'newer commit'}`, at: p.update.checkedAt || null, action: { label: 'See packs', href: '#/setup/packs' } });
  }

  // A brain behind its remote (GET /api/brain/brains brains[].git.behind).
  for (const b of (brains && brains.brains) || []) {
    const g = b && b.git;
    if (!g || !(g.behind > 0)) continue;
    const name = b.title || b.name || b.id;
    push({ id: `brain-behind:${b.id}:${(g.upstreamCommit && g.upstreamCommit.date) || g.behind}`, glyph: 'check', title: `${name} is behind its remote`,
      body: `${plural(g.behind, 'new commit')} to bring in${g.upstreamCommit && g.upstreamCommit.subject ? `, the newest: ${g.upstreamCommit.subject}` : ''}.`,
      at: g.fetchedAt || (g.upstreamCommit && g.upstreamCommit.date) || null, action: { label: 'Open the brain', href: '#/brain' } });
  }

  const t = now.getTime();
  return list.sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0))
    .map((n) => ({ ...n, when: n.at ? relTime(n.at, new Date(t)) : 'recently' }));
}

export const unreadCount = (list) => list.filter((n) => n.unread).length;

/** Read state kept in the browser: a capped list of ids. Returns the next list after marking `ids` read. */
export function markRead(readIds = [], ids = [], cap = 300) {
  const next = [...readIds.filter((id) => !ids.includes(id)), ...ids];
  return next.slice(-cap);
}

/* ---------------- Recent activity ---------------- */

const DAY = 86400000;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * What happened on this laptop, newest first, grouped by local day: sessions recorded (one line per day,
 * per tool counts ordered by count, never summed across units), notes changed, improvements decided,
 * jobs run (hub memory and the maintenance record), scheduled tasks run, and when Cairn was last applied to the tools.
 * Returns {days: [{day, label, items: [{id, at, time, glyph, kind, title, detail, href}]}], empty}.
 */
export function activityFeed({ sessions = [], toolNames = {}, notes = [], proposals = [], jobs = [], maintenance = null, schedules = null, sources = null } = {}, { now = new Date(), days = 7 } = {}) {
  const from = new Date(now); from.setHours(0, 0, 0, 0); const cutoff = from.getTime() - (days - 1) * DAY;
  const items = [];
  const add = (it) => { const t = ms(it.at); if (t === null || t < cutoff || t > now.getTime() + 60000) return; items.push({ ...it, t }); };

  // Sessions: one line per day, tools by count (then name), so no tool comes first by a fixed order.
  const perDay = new Map();
  for (const s of sessions || []) {
    const t = ms(s.start); if (t === null) continue;
    const key = ymd(new Date(t));
    const d = perDay.get(key) || { n: 0, last: 0, by: {} };
    d.n += 1; d.last = Math.max(d.last, ms(s.lastActivity) ?? t);
    const name = toolNames[s.harness] || s.harness || 'a tool';
    d.by[name] = (d.by[name] || 0) + 1;
    perDay.set(key, d);
  }
  for (const [key, d] of perDay) {
    const by = Object.entries(d.by).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    add({ id: `sessions:${key}`, at: new Date(d.last).toISOString(), glyph: 'info', kind: 'sessions', title: `${plural(d.n, 'session')} recorded`,
      detail: by.length > 1 ? by.map(([n, c]) => `${n} ${c}`).join(' · ') : by[0][0], href: '#/usage' });
  }

  // Notes changed (overview brain.recent: dates only, so they sit at the end of their day, untimed).
  const notesByDay = new Map();
  for (const n of notes || []) { const key = String(n.updated || '').slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue; (notesByDay.get(key) || notesByDay.set(key, []).get(key)).push(n); }
  for (const [key, list] of notesByDay) {
    const t = new Date(`${key}T00:00:00`).getTime() + 1000;
    add({ id: `notes:${key}`, at: new Date(t).toISOString(), untimed: true, glyph: 'info', kind: 'notes', title: `${plural(list.length, 'note')} changed in your brain`,
      detail: list.slice(0, 3).map((n) => n.title).join(' · ') + (list.length > 3 ? ` and ${list.length - 3} more` : ''), href: '#/brain' });
  }

  // Improvements decided or reverted.
  for (const p of proposals || []) {
    if (p.status === 'proposed') continue;
    const at = p.status === 'reverted' ? p.reverted || p.decided : p.decided;
    if (!at) continue;
    const verb = { accepted: 'Improvement accepted', rejected: 'Improvement rejected', reverted: 'Improvement reverted' }[p.status] || `Improvement ${p.status}`;
    add({ id: `decided:${p.id}:${p.status}`, at, glyph: p.status === 'accepted' ? 'ok' : 'info', kind: 'improvement', title: verb, detail: proposalTitle(p), href: `#/improvements/${encodeURIComponent(p.id)}` });
  }

  // Jobs this hub ran, then the maintenance record for runs older than the hub's memory.
  const seenKinds = new Map();
  for (const j of jobs || []) {
    if (!j.finishedAt && j.status !== 'running') continue;
    const meta = jobMeta(j.kind);
    seenKinds.set(j.kind, Math.max(seenKinds.get(j.kind) || 0, ms(j.startedAt) || 0));
    add({ id: `job:${j.id}`, at: j.finishedAt || j.startedAt, glyph: j.status === 'failed' ? 'problem' : j.status === 'running' ? 'pending' : 'ok', kind: 'job',
      title: j.status === 'running' ? `${meta.label} running` : j.status === 'failed' ? `${meta.label} failed` : meta.done,
      detail: j.status === 'failed' ? errorText(j.error) : resultLine(j), href: meta.href });
  }
  for (const m of (maintenance && maintenance.jobs) || []) {
    if (!m.lastRun || !m.lastStatus || m.lastStatus === 'running') continue;
    const kind = MAINT_KIND[m.id] || m.id;
    if ((seenKinds.get(kind) || 0) >= (ms(m.lastRun) || 0) - 60000 && seenKinds.has(kind)) continue; // the hub's own record already shows it
    const meta = jobMeta(kind);
    add({ id: `maint:${m.id}:${m.lastRun}`, at: m.lastRun, glyph: m.lastStatus === 'done' ? 'ok' : 'problem', kind: 'job',
      title: m.lastStatus === 'done' ? meta.done : `${m.title || meta.label}: ${m.lastStatus}`, detail: m.lastStatus === 'done' ? (m.summary ? `Background · ${plainNote(m.summary)}` : 'Background') : errorText(m.error), href: meta.href });
  }

  for (const task of (schedules && schedules.tasks) || []) {
    for (const run of task.runs || []) {
      if (!TASK_OUTCOME[run.status]) continue;
      const [glyph, word] = TASK_OUTCOME[run.status];
      add({ id: `task:${run.id}`, at: run.endedAt || run.at, glyph, kind: 'job', title: `${task.name}: ${word}`, detail: run.error || run.summary || 'Scheduled task', href: `#/scheduled/${encodeURIComponent(task.id)}` });
    }
  }

  // When Cairn last checked or applied to the tools (overview sources): doctor is a check, install an apply.
  if (sources && sources.install) add({ id: `install:${sources.install}`, at: sources.install, glyph: 'ok', kind: 'install', title: 'Cairn applied to your tools', detail: 'Files written with a backup', href: '#/setup/tools' });

  items.sort((a, b) => b.t - a.t);
  const today = ymd(now); const yesterday = ymd(new Date(now.getTime() - DAY));
  const groups = [];
  for (const it of items) {
    const key = ymd(new Date(it.t));
    let g = groups[groups.length - 1];
    if (!g || g.day !== key) { g = { day: key, label: key === today ? 'Today' : key === yesterday ? 'Yesterday' : fmtDate(new Date(it.t).toISOString(), { weekday: 'long', day: 'numeric', month: 'short' }), items: [] }; groups.push(g); }
    g.items.push({ ...it, time: it.untimed ? '' : fmtTime(it.at) });
  }
  return { days: groups, empty: groups.length === 0, count: items.length };
}

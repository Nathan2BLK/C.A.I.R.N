// Settings > Background and maintenance: pure text helpers (tested in node).
import { plainNote, relTime } from './format.mjs';

export const every = (hours) => (hours < 24 ? `Every ${hours} h` : hours === 24 ? 'Daily' : hours === 168 ? 'Weekly' : `Every ${hours / 24} days`);

/** One line under a job: what happened last and when it runs next. Exported for tests. */
export function jobStatusLine(job, now = new Date()) {
  const parts = [];
  if (job.lastStatus === 'running') parts.push('Running now');
  else if (job.lastRun) {
    const outcome = job.lastStatus === 'failed' ? `failed: ${job.error || 'see the job log'}` : job.lastStatus === 'interrupted' ? 'interrupted (Cairn stopped)' : plainNote(job.summary || 'done'); // X10: no "(s)" plurals on screen
    parts.push(`Last run ${relTime(job.lastRun, now)}: ${outcome}`);
  } else parts.push('Never run');
  if (job.enabled && job.nextRun && job.lastStatus !== 'running') parts.push(`next ${new Date(job.nextRun) <= now ? 'soon' : relTime(job.nextRun, now)}`);
  return parts.join('; '); // X8: no middle-dot meta strings
}

/**
 * GET /api/maintenance notes -> notices for Settings › Background jobs. An unreadable maintenance.json is a
 * warning that names the file (every job reads as off because of it, not because you turned them off);
 * a job setting out of range is a note.
 */
export function maintenanceNotices(notes = []) {
  return (Array.isArray(notes) ? notes : []).map((raw) => String(raw || '')).filter(Boolean).map((note) => {
    const bad = /^(.*maintenance\.json) is not valid JSON/.exec(note);
    return bad
      ? { tone: 'warn', repair: 'maintenance', text: `Your background jobs file ${bad[1]} could not be read, so every job shows as off. Repair moves it aside and starts from the defaults; turning a job on does the same. Either way the old file is kept next to it as maintenance.json.broken-<date>.` }
      : { tone: 'info', text: `${note.charAt(0).toUpperCase()}${note.slice(1)}.` };
  });
}

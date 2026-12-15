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

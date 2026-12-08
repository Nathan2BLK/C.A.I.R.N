// Background jobs for the Usage and Quality screens (replay, audit, baseline, collect): start, follow with
// progress on the page, then refresh the data and toast the result. Jobs keep running when you leave the
// screen; coming back shows them again. Mutating jobs (collect, baseline) always pass the preview dialog first.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { action, waitJob } from '../lib/api.mjs';
import { createStore, useStore, invalidate } from '../lib/hooks.mjs';
import { resultMessage } from '../lib/model.mjs';
import { toast } from './toast.mjs';
import { ConfirmDialog } from './overlay.mjs';
import { Icon } from './icons.mjs';

export const JOB_META = {
  replay: { label: 'Behaviour checks', running: 'Replaying your recorded sessions against the behaviour checks', invalidates: ['/api/quality', '/api/overview', '/api/audit'] },
  audit: { label: 'Audit', running: 'Collecting usage, then auditing your install and sessions', invalidates: ['/api/audit', '/api/proposals', '/api/overview', '/api/usage'] },
  baseline: { label: 'Before and after comparison', running: 'Comparing the window before Cairn with the window after', invalidates: ['/api/quality', '/api/overview', '/api/usage'] },
  collect: { label: 'Usage collection', running: 'Reading usage from your Copilot and Kiro session files', invalidates: ['/api/usage', '/api/overview', '/api/audit'] },
};

const jobs = createStore({}); // kind -> { id, status, startedAt, log[], error }

async function follow(kind, id) {
  const meta = JOB_META[kind] || { label: kind, invalidates: ['/api/'] };
  jobs.set({ [kind]: { id, status: 'running', startedAt: Date.now(), log: [] } });
  try {
    const job = await waitJob(id, { onTick: (j) => jobs.set({ [kind]: { ...jobs.get()[kind], status: j.status, log: j.log || [] } }) });
    meta.invalidates.forEach((p) => invalidate(p));
    if (job.status === 'failed') {
      toast({ tone: 'error', title: `${meta.label} failed`, body: (job.error && (job.error.message || job.error)) || 'See the job log in the terminal.', timeout: 10000 });
    } else {
      toast({ tone: 'ok', title: `${meta.label}: done`, body: resultMessage(kind, job), timeout: 8000 });
    }
  } catch (err) {
    toast({ tone: 'error', title: `${meta.label}: lost track of the job`, body: err.message, timeout: 10000 });
  } finally {
    jobs.set({ [kind]: null });
  }
}

/** Start a job that needs no preview (replay, audit). A job of the same kind already running is followed instead. */
export async function startJob(kind, params = {}) {
  const running = jobs.get()[kind];
  if (running && running.status === 'running') return;
  try {
    const env = await action(kind, params);
    if (env.data && env.data.jobId) follow(kind, env.data.jobId);
    else { (JOB_META[kind]?.invalidates || ['/api/']).forEach((p) => invalidate(p)); toast({ tone: 'ok', title: resultMessage(kind, env.data || {}) }); }
  } catch (err) {
    if (err.code === 'job_running' && err.jobId) { follow(kind, err.jobId); return; }
    toast({ tone: 'error', title: `${(JOB_META[kind] || { label: kind }).label} did not start`, body: err.message, timeout: 9000 });
  }
}

/** Handle the reply of an applied preview dialog: follow the job, or refresh and toast. */
export function afterApply(kind, data) {
  if (data && data.jobId) { follow(kind, data.jobId); return; }
  (JOB_META[kind]?.invalidates || ['/api/']).forEach((p) => invalidate(p));
  toast({ tone: 'ok', title: resultMessage(kind, data || {}) });
}

/** useJob('replay') -> the running job of that kind or null. */
export const useJob = (kind) => useStore(jobs, (s) => s[kind] || null);

function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.round((now - since) / 1000));
  return html`<span class="num">${s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`}</span>`;
}

/** <JobProgress kinds={['replay','audit']} />: one row per running job, with the latest log line. Polite live region. */
export function JobProgress({ kinds }) {
  const all = useStore(jobs);
  const running = kinds.map((k) => [k, all[k]]).filter(([, j]) => j && j.status === 'running');
  return html`<div class="job-progress" aria-live="polite">
    ${running.map(([k, j]) => {
      const meta = JOB_META[k] || { label: k, running: '' };
      const last = j.log && j.log.length ? j.log[j.log.length - 1] : `${meta.running}…`;
      return html`<div class="job-row" key=${k} role="status">
        <span class="job-spinner" aria-hidden="true"></span>
        <div class="job-text">
          <p class="job-title">${meta.label} running · <${Elapsed} since=${j.startedAt} /></p>
          <p class="job-log">${last}</p>
        </div>
        <span class="job-track" aria-hidden="true"><span class="job-bar"></span></span>
        <span class="job-note faint small"><${Icon} name="info" size=${12} /> Keep using the hub; you will get a notice when it ends.</span>
      </div>`;
    })}
  </div>`;
}

/**
 * <JobConfirm request={{kind, params, title, verb}} onClose /> mounts the shared preview dialog for a job
 * that writes (collect, baseline) and follows the job with progress on this screen after confirmation.
 */
export function JobConfirm({ request, onClose }) {
  return html`<${ConfirmDialog} key=${request ? request.key : 'none'} open=${!!request} action=${request && request.kind}
    params=${request ? request.params || {} : {}} title=${request && request.title} verb=${request && request.verb} tone="primary"
    onClose=${() => onClose(false)}
    onDone=${(data) => { const kind = request.kind; onClose(true); afterApply(kind, data); }} />`;
}

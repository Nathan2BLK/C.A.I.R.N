// Cairn's own jobs (GET /api/maintenance): each with its switch, its schedule and "Run now". On the Scheduled
// screen and in the guided setup. Actions: maintenance-set, maintenance-run.
import { html, useState } from '../vendor/preact-htm.mjs';
import { invalidate } from '../lib/hooks.mjs';
import { action } from '../lib/api.mjs';
import { cronOf } from '../lib/cron.mjs';
import { trackJob, repairFile } from '../lib/ui.mjs';
import { jobStatusLine, maintenanceNotices } from '../lib/model-maintenance.mjs';
import { cronError, jobChoice, jobWhen } from '../lib/model-scheduled.mjs';
import { Button, Switch } from './controls.mjs';
import { Icon } from './icons.mjs';
import { Notice } from './page.mjs';
import { SchedulePicker } from './schedule-picker.mjs';
import { toast } from './toast.mjs';

const JOB_GAP = 60; // minutes: core/hub/maintenance.mjs refuses anything closer

function JobRow({ job, busy, run }) {
  const [choice, setChoice] = useState(null); // null: the schedule is not being changed
  if (job.managedBy === 'app') {
    return html`<li class="sj-row"><div class="sj-text"><h3>${job.title}</h3><p class="muted small">${job.detail}</p></div><span class="faint small">Done by the Cairn app</span></li>`;
  }
  const save = async () => { if (await run(`${job.id}-when`, 'maintenance-set', { job: job.id, cron: cronOf(choice) })) setChoice(null); };
  return html`<li class=${`sj-row ${job.enabled ? '' : 'is-off'}`}>
    <div class="sj-text"><h3>${job.title}</h3><p class="muted small">${job.detail}</p><p class="sj-status small">${jobStatusLine(job)}</p></div>
    <button type="button" class="sj-when" aria-expanded=${String(Boolean(choice))} aria-label=${`${job.title}: ${jobWhen(job)}. Change when it runs`} onClick=${() => setChoice(choice ? null : jobChoice(job))}>
      <${Icon} name="clock" size=${14} /><span>${jobWhen(job)}</span><${Icon} name="chevronDown" size=${12} /></button>
    <${Button} size="sm" variant="ghost" icon="play" busy=${busy === `${job.id}-run`} disabled=${job.lastStatus === 'running'} aria-label=${`Run now: ${job.title}`}
      onClick=${() => run(`${job.id}-run`, 'maintenance-run', { job: job.id }, job.title)}>Run now</${Button}>
    <${Switch} label=${job.title} checked=${Boolean(job.enabled)} disabled=${busy === `${job.id}-on`} onChange=${(on) => run(`${job.id}-on`, 'maintenance-set', { job: job.id, enabled: on })} />
    ${choice ? html`<div class="sj-edit">
      <${SchedulePicker} id=${`when-${job.id}`} choice=${choice} minGap=${JOB_GAP} onChange=${setChoice} />
      <div class="row">
        <${Button} size="sm" variant="secondary" busy=${busy === `${job.id}-when`} disabled=${Boolean(cronError(cronOf(choice), JOB_GAP))} onClick=${save}>Save the schedule</${Button}>
        <${Button} size="sm" variant="ghost" onClick=${() => setChoice(null)}>Cancel</${Button}>
      </div>
    </div>` : null}
  </li>`;
}

/** <CairnJobs env />: `env` is the answer of GET /api/maintenance. */
export function CairnJobs({ env }) {
  const [busy, setBusy] = useState(null);
  const run = async (key, name, body, job = null) => {
    setBusy(key);
    try {
      const answer = await action(name, body);
      if (job && answer.data.jobId) trackJob(answer.data.jobId, job, { invalidates: ['/api/maintenance', '/api/'] });
      invalidate('/api/maintenance');
      return true;
    } catch (error) {
      toast({ tone: 'error', title: 'Not changed', body: error.message, timeout: 9000 });
      return false;
    } finally { setBusy(null); }
  };
  return html`<div class="sj">
    ${maintenanceNotices(env.notes).map((n) => html`<${Notice} key=${n.text} tone=${n.tone} className="set-notice"
      action=${n.repair ? { label: 'Repair…', onClick: () => repairFile(n.repair, { after: () => invalidate('/api/maintenance') }) } : null}>${n.text}</${Notice}>`)}
    <ul class="sj-list">${env.data.jobs.map((job) => html`<${JobRow} key=${job.id} job=${job} busy=${busy} run=${run} />`)}</ul>
    <p class="faint small">One job at a time, at low priority, only while Cairn runs. They use no AI.</p>
  </div>`;
}

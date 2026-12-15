// Settings > "Background and maintenance": how the hub runs (in the background or started by hand),
// start at sign-in, and the opt-in maintenance jobs (GET /api/maintenance; actions maintenance-set,
// maintenance-run, service-autostart, hub-restart).
import { html, useState } from '../vendor/preact-htm.mjs';
import { useResource, invalidate } from '../lib/hooks.mjs';
import { action } from '../lib/api.mjs';
import { trackJob, repairFile } from '../lib/ui.mjs';
import { every, jobStatusLine, maintenanceNotices } from '../lib/model-maintenance.mjs';
import { Card } from './card.mjs';
import { Switch, Button } from './controls.mjs';
import { toast } from './toast.mjs';
import { Notice } from './page.mjs';

function Row({ title, body, status, children }) {
  return html`<div class="setting">
    <div class="setting-text"><h3>${title}</h3><p class="muted">${body}</p>${status ? html`<p class="small setting-status">${status}</p>` : null}</div>
    <div class="setting-control setting-stack">${children}</div>
  </div>`;
}

export function BackgroundCard() {
  const res = useResource('/api/maintenance');
  const [busy, setBusy] = useState(null);
  const data = res.data;
  const run = async (key, name, body, { ok, job } = {}) => {
    setBusy(key);
    try {
      const env = await action(name, body);
      if (job && env.data.jobId) trackJob(env.data.jobId, job, { invalidates: ['/api/maintenance', '/api/'] });
      else if (ok) toast({ tone: 'ok', title: ok, body: (env.notes || [])[0] });
      invalidate('/api/maintenance');
    } catch (error) {
      toast({ tone: 'error', title: 'Not changed', body: error.message, timeout: 9000 });
    } finally { setBusy(null); }
  };
  const service = data?.service;
  const autostart = service?.autostart;
  return html`<${Card} id="background" title="Background jobs" status=${res.status} error=${res.error} onRetry=${res.reload}
    source="cairn service status">
    ${data ? maintenanceNotices(res.env && res.env.notes).map((n, i) => html`<${Notice} key=${`n${i}`} tone=${n.tone} className="set-notice"
      action=${n.repair ? { label: 'Repair…', onClick: () => repairFile(n.repair, { after: () => invalidate('/api/maintenance') }) } : null}>${n.text}</${Notice}>`) : null}
    ${data ? html`<div class="settings-rows">
      <${Row} title="How Cairn runs"
        body=${service.app ? `In the Cairn app (version ${service.version}). The app tells you when a new version is out; you choose when to install it.`
          : service.supervised ? `In the background (Cairn ${service.version}). It restarts by itself after an update; this page reloads on its own.`
          : 'Started by hand with cairn hub: it stops when that terminal closes. Run cairn service install to keep it in the background.'}>
        ${service.supervised ? html`<${Button} size="sm" variant="ghost" icon="refresh" busy=${busy === 'restart'}
          onClick=${() => run('restart', 'hub-restart', {}, { ok: 'Restarting Cairn' })}>Restart Cairn</${Button}>` : null}
      </${Row}>
      <${Row} title="Start when I sign in"
        body=${autostart?.available ? service.app ? 'Opens the Cairn app in the tray when you sign in, without a window and without admin rights. Turn it off at any time.' : 'Runs Cairn in the background from sign-in, without a window and without admin rights. Turn it off at any time.' : `Not available here: ${autostart?.reason || 'unknown platform'}.`}>
        ${autostart?.available ? html`<${Switch} label="Start when I sign in" checked=${!!autostart.enabled} disabled=${busy === 'autostart'}
          onChange=${(on) => run('autostart', 'service-autostart', { enabled: on }, { ok: on ? 'Cairn starts when you sign in' : 'Sign-in start is off' })} />` : null}
      </${Row}>
      ${data.jobs.map((job) => job.managedBy === 'app' ? html`<${Row} key=${job.id} title=${job.title} body=${job.detail} status="Done by the Cairn app" />`
      : html`<${Row} key=${job.id} title=${job.title} body=${job.detail} status=${jobStatusLine(job)}>
        <${Switch} label=${job.title} checked=${!!job.enabled} disabled=${busy === `${job.id}-on`}
          onChange=${(on) => run(`${job.id}-on`, 'maintenance-set', { job: job.id, enabled: on })} />
        <select class="input field-select" aria-label=${`${job.title}: how often`} value=${job.everyHours} disabled=${!job.enabled}
          onChange=${(e) => run(`${job.id}-every`, 'maintenance-set', { job: job.id, everyHours: Number(e.currentTarget.value) })}>
          ${data.intervals.map((hours) => html`<option value=${hours} selected=${hours === job.everyHours}>${every(hours)}</option>`)}
        </select>
        <${Button} size="sm" variant="ghost" icon="play" busy=${busy === `${job.id}-run`} disabled=${job.lastStatus === 'running'}
          onClick=${() => run(`${job.id}-run`, 'maintenance-run', { job: job.id }, { job: job.title })}>Run now</${Button}>
      </${Row}>`)}
      <p class="muted small">Jobs run one at a time, at low priority, never while another Cairn job runs, and only while Cairn runs. A new job starts off; you choose which run.</p>
    </div>` : null}
  </${Card}>`;
}

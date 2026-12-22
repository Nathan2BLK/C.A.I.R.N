// Settings > "Running in the background": how the hub runs (in the background or started by hand) and start
// at sign-in (GET /api/maintenance; actions service-autostart, hub-restart). The jobs themselves are on
// Scheduled (cairn-jobs.mjs); the guided setup shows both (`jobs`).
import { html, useState } from '../vendor/preact-htm.mjs';
import { useResource, invalidate } from '../lib/hooks.mjs';
import { action } from '../lib/api.mjs';
import { href } from '../lib/router.mjs';
import { Card } from './card.mjs';
import { Switch, Button } from './controls.mjs';
import { toast } from './toast.mjs';
import { CairnJobs } from './cairn-jobs.mjs';

function Row({ title, body, children }) {
  return html`<div class="setting">
    <div class="setting-text"><h3>${title}</h3><p class="muted">${body}</p></div>
    <div class="setting-control setting-stack">${children}</div>
  </div>`;
}

export function BackgroundCard({ jobs = false }) {
  const res = useResource('/api/maintenance');
  const [busy, setBusy] = useState(null);
  const data = res.data;
  const run = async (key, name, body, ok) => {
    setBusy(key);
    try {
      const env = await action(name, body);
      toast({ tone: 'ok', title: ok, body: (env.notes || [])[0] });
      invalidate('/api/maintenance');
    } catch (error) {
      toast({ tone: 'error', title: 'Not changed', body: error.message, timeout: 9000 });
    } finally { setBusy(null); }
  };
  const service = data?.service;
  const autostart = service?.autostart;
  return html`<${Card} id="background" title="Running in the background" status=${res.status} error=${res.error} onRetry=${res.reload}
    source="cairn service status">
    ${data ? html`<div class="settings-rows">
      <${Row} title="How Cairn runs"
        body=${service.app ? `In the Cairn app (version ${service.version}). The app tells you when a new version is out; you choose when to install it.`
          : service.supervised ? `In the background (Cairn ${service.version}). It restarts by itself after an update; this page reloads on its own.`
          : 'Started by hand with cairn hub: it stops when that terminal closes. Run cairn service install to keep it in the background.'}>
        ${service.supervised ? html`<${Button} size="sm" variant="ghost" icon="refresh" busy=${busy === 'restart'}
          onClick=${() => run('restart', 'hub-restart', {}, 'Restarting Cairn')}>Restart Cairn</${Button}>` : null}
      </${Row}>
      <${Row} title="Start when I sign in"
        body=${autostart?.available ? service.app ? 'Opens the Cairn app in the tray when you sign in, without a window and without admin rights. Turn it off at any time.' : 'Runs Cairn in the background from sign-in, without a window and without admin rights. Turn it off at any time.' : `Not available here: ${autostart?.reason || 'unknown platform'}.`}>
        ${autostart?.available ? html`<${Switch} label="Start when I sign in" checked=${!!autostart.enabled} disabled=${busy === 'autostart'}
          onChange=${(on) => run('autostart', 'service-autostart', { enabled: on }, on ? 'Cairn starts when you sign in' : 'Sign-in start is off')} />` : null}
      </${Row}>
      ${jobs ? null : html`<${Row} title="What runs by itself" body="Your scheduled tasks and Cairn’s own jobs (pull your brains, rebuild the search index, collect usage) have their own screen.">
        <a class="btn btn-sm btn-secondary" href=${href('scheduled')}>Open Scheduled</a>
      </${Row}>`}
    </div>
    ${jobs ? html`<${CairnJobs} env=${res.env} />` : null}` : null}
  </${Card}>`;
}

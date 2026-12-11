// Setup: install, check and update Cairn for the Copilot app, VS Code and Kiro without the CLI.
// Reads /api/install (+ /api/overview for the version) through lib/model-setup.mjs. Every change previews first
// (components/setup-preview.mjs), then applies, toasts and refreshes. Read-only checks (doctor, update) run at once.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource, useStore, createStore, invalidate } from '../lib/hooks.mjs';
import { action as postAction, apiMode, setMockOverride } from '../lib/api.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { setupModel, doctorSummary, resultSetup, updateModel, mockAfterInstall, mockAfterPack, packSourceResult } from '../lib/model-setup.mjs';
import { freshness } from '../lib/format.mjs';
import { toast } from '../components/toast.mjs';
import { Button, CommandHint } from '../components/controls.mjs';
import { ErrorState, Skeleton, StaleNotice } from '../components/states.mjs';
import { Icon } from '../components/icons.mjs';
import { SetupPreviewDialog } from '../components/setup-preview.mjs';
import { PackSourceDialog } from '../components/pack-source-dialog.mjs';
import { ToolsCard, PacksCard, HealthCard, BudgetCard, UpdatesCard } from '../components/setup-sections.mjs';
import { Journey, useJourney } from '../components/setup-journey.mjs';
import { VaultConnect } from '../components/vault-connect.mjs';
import { PageHeader } from '../components/page.mjs';

// The last update check survives navigation within the session (the API keeps no result).
const updates = createStore({ status: 'idle', result: null, error: null });

// Sample-data mode: applied actions are replayed onto the mock /api/install so the screen reacts like the real one.
const mockSteps = [];
function recordMock(step) {
  mockSteps.push(step);
  setMockOverride('install', (env) => mockSteps.reduce((e, f) => f(e), env));
}

const HEADLINE_ICON = { ok: 'check', warn: 'alert', error: 'cross', info: 'info' };

function Loading() {
  return html`<div class="page page-setup" aria-busy="true">
    <${PageHeader} title="Setup"><div class="setup-skel-lede"><${Skeleton} lines=${1} label="Loading your setup" /></div></${PageHeader}>
    <div class="card setup-skel"><${Skeleton} lines=${4} /></div>
    <div class="setup-grid">
      <div class="card setup-skel span-main"><${Skeleton} lines=${6} /></div>
      <div class="card setup-skel span-side"><${Skeleton} lines=${4} /></div>
    </div>
  </div>`;
}

export function SetupScreen({ route }) {
  const res = useResource('/api/install');
  const overview = useResource('/api/overview');
  const u = useStore(updates);
  const [request, setRequest] = useState(null);
  const [sourceRequest, setSourceRequest] = useState(null);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const mock = apiMode().mode === 'mock';

  useEffect(() => { document.title = 'Setup · Cairn'; }, []);

  const m = res.data ? setupModel(res.data, { notes: (res.env && res.env.notes) || [], version: overview.data ? overview.data.version : null }) : null;
  const { model: jm, show: showJourney } = useJourney(m, overview.data || null);

  // #/setup/brain (palette, Home, Brain): bring the brain field into view and focus it.
  const focusBrain = route && route.params && route.params.id === 'brain';
  useEffect(() => {
    if (!focusBrain || !m) return;
    const field = document.querySelector('#journey-vault-path, #health-vault-path');
    const step = document.getElementById('step-brain') || (field && field.closest('li'));
    if (step) step.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    if (field) field.focus({ preventScroll: true });
  }, [focusBrain, !!m]);

  const runDoctor = async () => {
    setDoctorBusy(true);
    try {
      const env = await postAction('doctor', {});
      invalidate('/api/install'); invalidate('/api/overview');
      // Sample data replays applied actions onto the mock install, so summarize that rather than the static sample report.
      const s = doctorSummary(mock && res.data ? res.data.doctor : env.data.result);
      toast({ tone: s.tone, title: s.title, body: s.body, timeout: 7000 });
    } catch (err) {
      toast({ tone: 'error', title: 'The check did not run', body: err.message, timeout: 9000 });
    } finally { setDoctorBusy(false); }
  };

  const runUpdateCheck = async () => {
    updates.set({ status: 'running', error: null });
    try {
      const env = await postAction('update-check', { fetch: !mock });
      updates.set({ status: 'done', result: env.data.result, error: null });
    } catch (err) { updates.set({ status: 'error', error: err, result: null }); }
  };

  // Update now: the preview lists the commits; confirming fast-forwards to exactly the commit that was checked.
  const openUpdate = () => {
    const target = u.result && u.result.upstreamCommit;
    confirmAction({ action: 'update-apply', params: target ? { target } : {}, title: 'Update Cairn', verb: 'Update and reinstall', tone: 'primary', invalidates: ['/api/'],
      done: (data) => {
        updates.set({ status: 'done', error: null, result: { ...(data.result || {}), applied: true } });
        toast({ tone: 'ok', title: mock ? 'Sample data: nothing was updated' : 'Cairn updated: restart it', body: mock ? '' : 'Restart Cairn to use the new version (if you started it with cairn hub in a terminal: Ctrl+C, then cairn hub again).', timeout: 12000 });
      } });
  };
  const openInstall = (title = 'Apply Cairn to your tools', verb = 'Install') => setRequest({ key: Date.now(), action: 'install', params: {}, title, verb, tone: 'primary' });
  // A busy Button is disabled, which drops keyboard focus to the page; put it back when the check ends.
  const keepFocus = (fn) => async (e) => {
    const el = e && e.currentTarget;
    await fn();
    if (el && el.isConnected && (!document.activeElement || document.activeElement === document.body)) el.focus();
  };
  const doctorClick = keepFocus(runDoctor);
  const updateClick = keepFocus(runUpdateCheck);
  const openPack = (p) => {
    const on = !p.enabled;
    const packsAfter = m.packs.filter((x) => x.kind === 'shipped' && (x.name === p.name ? on : x.enabled)).map((x) => x.name);
    setRequest({ key: Date.now(), action: on ? 'pack-enable' : 'pack-disable', params: { name: p.name }, pack: p, packsAfter,
      title: `${on ? 'Turn on' : 'Turn off'} ${p.title}`, verb: on ? 'Turn on and install' : 'Turn off and install', tone: on ? 'primary' : 'danger' });
  };
  const openSource = (kind, p) => setSourceRequest({ key: Date.now(), action: kind, pack: p });
  const onSourceApplied = (req, data) => {
    setSourceRequest(null);
    invalidate('/api/');
    const t = packSourceResult(req.action, data);
    toast({ tone: mock ? 'info' : t.tone, title: t.title, body: mock ? 'Sample data: nothing was fetched or written.' : t.body, timeout: 9000 });
  };
  // Asks each pack repository what it holds now (nothing is downloaded); rows then show "Update available".
  const [packChecking, setPackChecking] = useState(false);
  const runPackCheck = async () => {
    setPackChecking(true);
    try {
      const env = await postAction('pack-check', {});
      invalidate('/api/install');
      const r = (env.data && env.data.result) || {};
      const updatesWord = r.available === 1 ? '1 pack update available' : `${r.available} pack updates available`;
      toast({ tone: r.failed ? 'warn' : 'ok', title: r.available ? updatesWord : 'Your packs are up to date',
        body: r.failed ? 'A pack repository could not be read: see the pack rows.' : r.available ? 'Use Update on each pack: you see what changes first.' : '', timeout: 8000 });
    } catch (err) {
      toast({ tone: 'error', title: 'The update check did not run', body: err.message, timeout: 9000 });
    } finally { setPackChecking(false); }
  };
  const onCheckAction = (c) => (c.actionLabel === 'Repair…' ? openInstall('Repair the installed files', 'Repair') : openInstall());

  const onApplied = (req, data) => {
    setRequest(null);
    if (mock) recordMock(req.action === 'install' ? mockAfterInstall : (e) => mockAfterPack(e, req.params.name, req.action === 'pack-enable'));
    invalidate('/api/');
    const t = resultSetup(req.action, data);
    toast({ tone: t.tone, title: t.title, body: t.body, timeout: 9000 });
  };

  if (res.status === 'loading' || res.status === 'idle') return html`<${Loading} />`;
  if (res.status === 'error') {
    return html`<div class="page page-setup">
      <${PageHeader} title="Setup" lede="Install, check and update Cairn for the Copilot app, VS Code and Kiro." />
      <${ErrorState} error=${res.error} onRetry=${res.reload} what="your setup" />
      <p class="faint small setup-fallback">Until it loads, the same facts are in a terminal: <${CommandHint} cmd="cairn doctor" /></p>
    </div>`;
  }

  const env = res.env;
  const stale = freshness(env.generatedAt, 60).stale;
  const needsInstall = !m.installed || m.pending.length > 0 || m.drift.count > 0;
  const h = m.headline;
  // One primary action per screen: the checklist owns the actions while it shows; otherwise the header does.
  const actions = showJourney ? null : html`
    ${res.refreshing ? html`<span class="faint small" role="status">Refreshing…</span>` : null}
    <${Button} variant="secondary" icon="shield" busy=${doctorBusy} onClick=${doctorClick}>Check my setup</${Button}>
    <${Button} variant=${needsInstall ? 'primary' : 'secondary'} icon="pack" onClick=${() => openInstall()}>Apply to my tools…</${Button}>`;
  return html`<div class="page page-setup">
    <${PageHeader} title="Setup" actions=${actions} sample="Sample data: previews and results are examples, and nothing on this laptop changes.">
      <p class=${`lede setup-headline is-${h.tone}`}><span class="setup-headline-glyph" aria-hidden="true"><${Icon} name=${HEADLINE_ICON[h.tone] || 'info'} size=${14} /></span><span>${h.text}</span></p>
      ${stale ? html`<${StaleNotice} text="This view is more than an hour old." onRefresh=${res.reload} busy=${res.refreshing} />` : null}
    </${PageHeader}>
    ${showJourney ? html`<${Journey} m=${m} model=${jm} onDoctor=${doctorClick} doctorBusy=${doctorBusy} onInstall=${() => openInstall()} />` : null}
    <${ToolsCard} m=${m} env=${env} onInstall=${() => openInstall()} />
    <div class="setup-grid">
      <div class="span-main setup-col">
        <${HealthCard} m=${m} env=${env} onAction=${onCheckAction} onDoctor=${doctorClick} doctorBusy=${doctorBusy} installButtons=${!showJourney}
          vaultSlot=${showJourney ? null : html`<${VaultConnect} id="health-vault" compact />`} />
        <${PacksCard} m=${m} env=${env} onToggle=${openPack} onSource=${openSource} onCheck=${keepFocus(runPackCheck)} checking=${packChecking} />
      </div>
      <div class="span-side setup-col">
        <${BudgetCard} m=${m} env=${env} />
        <${UpdatesCard} u=${updateModel(u, m.version)} version=${m.version} onCheck=${updateClick} busy=${u.status === 'running'} onUpdate=${openUpdate} />
      </div>
    </div>
    <${SetupPreviewDialog} request=${request} onClose=${() => setRequest(null)} onApplied=${onApplied} />
    <${PackSourceDialog} request=${sourceRequest} onClose=${() => setSourceRequest(null)} onApplied=${onSourceApplied} />
  </div>`;
}

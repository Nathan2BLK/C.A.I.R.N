// Setup: install, check and update Cairn for the AI tools on this laptop without the CLI.
// A control panel, not a long scroll: a sticky section nav (Get started, Your tools, Brain, Packs, Health,
// Updates; #/setup/<section>) and one section at a time.
// Reads /api/install (+ /api/overview for the version) through lib/model-setup.mjs. Every change previews first
// (components/setup-preview.mjs), then applies, toasts and refreshes. Read-only checks (doctor, update) run at once.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource, useStore, createStore, invalidate } from '../lib/hooks.mjs';
import { action as postAction, apiMode, recordInstallMock } from '../lib/api.mjs';
import { confirmAction, trackJob, repairFile } from '../lib/ui.mjs';
import { setupModel, verifyModel, doctorSummary, resultSetup, updateModel, mockAfterInstall, mockAfterPack, packSourceResult, setupSections, setupSection } from '../lib/model-setup.mjs';
import { href } from '../lib/router.mjs';
import { freshness } from '../lib/format.mjs';
import { toast } from '../components/toast.mjs';
import { Button, CommandHint } from '../components/controls.mjs';
import { ErrorState, Skeleton, StaleNotice } from '../components/states.mjs';
import { SetupPreviewDialog } from '../components/setup-preview.mjs';
import { PackSourceDialog } from '../components/pack-source-dialog.mjs';
import { ToolsCard, PacksCard, HealthCard, BudgetCard, UpdatesCard, BrainCard, verifyDrawer } from '../components/setup-sections.mjs';
import { Journey, useJourney } from '../components/setup-journey.mjs';
import { Waymark } from '../components/icons.mjs';
import { PageHeader } from '../components/page.mjs';
import { useFeature } from '../lib/features.mjs';

// The last update check survives navigation within the session (the API keeps no result).
const updates = createStore({ status: 'idle', result: null, error: null });

// Sample-data mode: applied actions are replayed onto the mock /api/install so the screen reacts like the real one.
const recordMock = recordInstallMock;

const HEADLINE_MARK = { ok: 'ok', warn: 'needs', error: 'problem', info: 'info' }; // X12: status is always a waymark

function Loading() {
  return html`<div class="page page-setup" aria-busy="true">
    <${PageHeader} title="Setup"><div class="setup-skel-lede"><${Skeleton} lines=${1} label="Loading your setup" /></div></${PageHeader}>
    <div class="setup-shell">
      <div class="setup-nav setup-skel"><${Skeleton} lines=${6} /></div>
      <div class="card setup-skel"><${Skeleton} lines=${8} /></div>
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

  // With the Packs screen on, packs live there: the section leaves Setup and its old address follows.
  const packsScreen = useFeature('packs');
  const sections = m ? setupSections(m, { journey: jm, showJourney }).filter((sec) => !(packsScreen && sec.id === 'packs')) : [];
  const askedPacks = route && route.params && route.params.id === 'packs';
  useEffect(() => {
    if (!packsScreen || !askedPacks) return;
    history.replaceState(history.state, '', href('packs'));
    dispatchEvent(new HashChangeEvent('hashchange'));
  }, [packsScreen, askedPacks]);
  const active = m ? setupSection(route && route.params && route.params.id, sections) : null;
  // #/setup/brain (palette, Home, Brain): open the Brain section and focus its first field.
  const focusBrain = route && route.params && route.params.id === 'brain';
  useEffect(() => {
    if (!focusBrain || !m) return;
    const field = document.querySelector('#setup-vault-repo, #setup-vault-path');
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
  // Remove Cairn from one tool (cairn uninstall --tool): the preview lists the exact files, then a backup is taken.
  const openRemove = (t) => setRequest({ key: Date.now(), action: 'uninstall', params: { tool: t.id }, tool: t.id, toolName: t.name, title: `Take Cairn out of ${t.name}`, verb: `Remove from ${t.name}`, tone: 'danger' });
  // Leave a tool alone (config ignoredTools), or use it again: a tool found here that the person does not use.
  const openIgnore = (t, ignore) => setRequest({ key: Date.now(), action: 'tool-ignore', params: { tool: t.id, ignore }, tool: t.id, toolName: t.name,
    title: ignore ? `Don’t use ${t.name} with Cairn` : `Use ${t.name} with Cairn again`, verb: ignore ? `Leave ${t.name} alone` : `Use ${t.name} again`, tone: 'primary' });
  // doctor --fix: the safe steps, then what is left for you.
  const openFix = () => setRequest({ key: Date.now(), action: 'doctor-fix', params: {}, title: 'Fix what can be fixed', verb: 'Run the safe fixes', tone: 'primary' });
  // Verify reads only: it runs at once and opens its result.
  const [verifying, setVerifying] = useState(null);
  const runVerify = async (t) => {
    setVerifying(t.id);
    try {
      const env = await postAction('verify', { tool: t.id });
      verifyDrawer(verifyModel(env.data.result, t.id, t.name), env.data.command || `cairn verify ${t.id}`);
    } catch (err) {
      toast({ tone: 'error', title: `${t.name} was not verified`, body: err.message, timeout: 9000 });
    } finally { setVerifying(null); }
  };
  const onCheckAction = (c) => (c.action === 'repair-file' ? repairFile(c.repair)
    : c.actionLabel === 'Repair…' ? openInstall('Repair the installed files', 'Repair') : openInstall());

  const onApplied = (req, data) => {
    setRequest(null);
    // A job (doctor-fix): the jobs dock follows its steps and toasts the result when it ends.
    if (data && data.jobId) { trackJob(data.jobId, req.action); return; }
    if (mock && req.action === 'install') recordMock(mockAfterInstall);
    else if (mock && req.action.startsWith('pack-')) recordMock((e) => mockAfterPack(e, req.params.name, req.action === 'pack-enable'));
    invalidate('/api/');
    const t = resultSetup(req.action, data, { tool: req.tool, toolName: req.toolName });
    toast({ tone: t.tone, title: t.title, body: t.body, timeout: 9000 });
  };

  if (res.status === 'loading' || res.status === 'idle') return html`<${Loading} />`;
  if (res.status === 'error') {
    return html`<div class="page page-setup">
      <${PageHeader} title="Setup" lede="Install, check and update Cairn for the AI tools on this laptop." />
      <${ErrorState} error=${res.error} onRetry=${res.reload} what="your setup" />
      <p class="faint small setup-fallback">Until it loads, the same facts are in a terminal: <${CommandHint} cmd="cairn doctor" /></p>
    </div>`;
  }

  const env = res.env;
  const stale = freshness(env.generatedAt, 60).stale;
  const needsInstall = !m.installed || m.pending.length > 0 || m.drift.count > 0;
  const h = m.headline;
  // One primary action per screen: the checklist owns it while it shows; on Your tools the tool row does (X7); otherwise the header.
  const noTool = !!(m.toolFacts && m.toolFacts.known) && !m.shownTools.length;
  const actions = html`
    ${res.refreshing ? html`<span class="faint small" role="status">Refreshing…</span>` : null}
    <${Button} variant=${noTool ? 'primary' : 'secondary'} icon="refresh" busy=${doctorBusy} onClick=${doctorClick}>Check again</${Button}>
    ${noTool ? null : html`<${Button} variant=${needsInstall && !showJourney && active !== 'tools' ? 'primary' : 'secondary'} icon="pack" onClick=${() => openInstall()}>Apply to my tools…</${Button}>`}`;
  const pane = {
    // S2: the section nav already says what each section holds; no second set of tiles under the steps.
    start: () => html`<${Journey} m=${m} model=${jm} onDoctor=${doctorClick} doctorBusy=${doctorBusy} onInstall=${() => openInstall()} />`,
    tools: () => html`<div class="setup-grid">
      <div class="span-main setup-col"><${ToolsCard} m=${m} env=${env} onInstall=${openInstall} onRemove=${openRemove} onVerify=${runVerify} onIgnore=${openIgnore} verifying=${verifying} /></div>
      <div class="span-side setup-col"><${BudgetCard} m=${m} env=${env} /></div>
    </div>`,
    brain: () => html`<${BrainCard} m=${m} env=${env} />`,
    packs: () => html`<${PacksCard} m=${m} env=${env} onToggle=${openPack} onSource=${openSource} onCheck=${keepFocus(runPackCheck)} checking=${packChecking} />`,
    health: () => html`<${HealthCard} m=${m} env=${env} onAction=${onCheckAction} onDoctor=${doctorClick} doctorBusy=${doctorBusy} onFix=${openFix} installButtons=${!showJourney}
      vaultSlot=${html`<a class="btn btn-sm btn-secondary" href=${href('setup', 'brain')}>Connect a brain</a>`} />`,
    updates: () => html`<div class="setup-grid">
      <div class="span-main setup-col"><${UpdatesCard} u=${updateModel(u, m.version)} version=${m.version} onCheck=${updateClick} busy=${u.status === 'running'} onUpdate=${openUpdate} /></div>
      <aside class="span-side setup-aside">
        <h2 class="sub-head">Keeping Cairn tidy</h2>
        <p class="small muted">Background jobs (pull your brains, rebuild the search index, collect usage) are switched on and timed in Settings.</p>
        <a class="card-link" href=${href('settings')}>Open Settings</a>
      </aside>
    </div>`,
  };
  return html`<div class="page page-setup">
    <${PageHeader} title="Setup" actions=${actions} sample="Sample data: previews and results are examples, and nothing on this laptop changes.">
      <p class=${`lede setup-headline is-${h.tone}`}><span class="setup-headline-glyph" aria-hidden="true"><${Waymark} kind=${HEADLINE_MARK[h.tone] || 'info'} size=${16} /></span><span>${h.text}</span></p>
      ${stale ? html`<${StaleNotice} text="This view is more than an hour old." onRefresh=${res.reload} busy=${res.refreshing} />` : null}
    </${PageHeader}>
    <div class="setup-shell">
      <nav class="setup-nav" aria-label="Setup sections">
        <ol>${sections.map((sec) => html`<li key=${sec.id}>
          <a class=${`setup-nav-item kind-${sec.kind} ${sec.id === active ? 'is-active' : ''}`} href=${href('setup', sec.id)} aria-current=${sec.id === active ? 'page' : undefined}>
            <${Waymark} kind=${sec.kind} size=${14} />
            <span class="setup-nav-label">${sec.label}</span>
            <span class="setup-nav-meta">${sec.meta}</span>
          </a></li>`)}</ol>
      </nav>
      <div class="setup-pane fade-in" key=${active} role="region" aria-label=${(sections.find((x) => x.id === active) || {}).label}>${pane[active]()}</div>
    </div>
    <${SetupPreviewDialog} request=${request} onClose=${() => setRequest(null)} onApplied=${onApplied} />
    <${PackSourceDialog} request=${sourceRequest} onClose=${() => setSourceRequest(null)} onApplied=${onSourceApplied} />
  </div>`;
}

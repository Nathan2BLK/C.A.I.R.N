// Guided setup (#/welcome/<step>): the first-run path, one step per screen, each one done in place with the
// same previews as Setup. It opens by itself on a real first run (app.mjs, lib/model-guide.mjs shouldOpenGuide),
// can be left at any time ("Finish later") and picked up again from Home, Settings › Help and the palette.
// Steps and their state: lib/model-guide.mjs, from the same facts as Home's and Setup's checklist, so the three
// never disagree. Where the person is: the `guide` key of the hub settings.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource, useStore, invalidate, useMediaQuery } from '../lib/hooks.mjs';
import { action as postAction, apiMode, setMockOverride } from '../lib/api.mjs';
import { onboardingFacts } from '../lib/model.mjs';
import { guideModel, guideSummary, nextLabel, GUIDE_IDS } from '../lib/model-guide.mjs';
import { setupModel, doctorSummary, resultSetup, mockAfterInstall } from '../lib/model-setup.mjs';
import { settings, updateSettings, themeOptions } from '../lib/settings.mjs';
import { href, navigate } from '../lib/router.mjs';
import { runAction } from '../lib/ui.mjs';
import { startTour } from '../lib/tour.mjs';
import { PageHeader, Notice } from '../components/page.mjs';
import { Button, Segmented } from '../components/controls.mjs';
import { Icon, Stones, Waymark } from '../components/icons.mjs';
import { ErrorState, Skeleton } from '../components/states.mjs';
import { toast } from '../components/toast.mjs';
import { journey } from '../components/setup-journey.mjs';
import { ToolsCard, toolDrawer } from '../components/setup-sections.mjs';
import { SetupPreviewDialog } from '../components/setup-preview.mjs';
import { VaultConnect } from '../components/vault-connect.mjs';
import { BackgroundCard } from '../components/background.mjs';

const FIRST_MESSAGE = 'Hello! Tell me in a few lines who is on the team and what each of you is good at.';
const MARK = { done: 'ok', skipped: 'pending', todo: 'pending' };

/** Where the person is, saved with their settings; the address follows. */
function goTo(id, state = 'started') {
  updateSettings({ guide: { state, step: id } });
  navigate('welcome', id);
}

function StepList({ m }) {
  return html`<nav class="wl-steps" aria-label="Setup steps">
    <${Stones} placed=${Math.min(4, Math.round((m.doneCount / m.total) * 4))} size=${56} className="wl-stones" />
    <p class="wl-count small"><span class="num">${m.doneCount}</span> of <span class="num">${m.total}</span> done</p>
    <ol>${m.steps.map((s) => html`<li key=${s.id} class=${`wl-step is-${s.status} ${s.current ? 'is-current' : ''}`}>
      <a href=${href('welcome', s.id)} aria-current=${s.current ? 'step' : undefined} onClick=${(e) => { e.preventDefault(); goTo(s.id); }}>
        <span class="wl-step-node" aria-hidden="true">${s.status === 'done' ? html`<${Icon} name="check" size=${12} />` : html`<span class="num">${s.index + 1}</span>`}</span>
        <span class="wl-step-name">${s.nav}</span>
        <span class="wl-step-word small">${s.status === 'done' ? 'Done' : s.status === 'skipped' ? 'Skipped' : s.optional ? 'Optional' : s.info ? '' : 'To do'}</span>
      </a>
    </li>`)}</ol>
  </nav>`;
}

function NameField({ value, onCommit }) {
  const [draft, setDraft] = useState(value || '');
  useEffect(() => { setDraft(value || ''); }, [value]);
  const commit = () => { const next = draft.trim() || null; if (next !== (value || null)) onCommit(next); };
  return html`<input id="wl-name" type="text" class="input wl-name" placeholder="Your first name" maxlength="80" value=${draft} autocomplete="off"
    onInput=${(e) => setDraft(e.currentTarget.value)} onBlur=${commit} onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />`;
}

/* ---------- The steps ---------- */

function Welcome({ s }) {
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  return html`<div class="wl-body">
    <ul class="wl-points">
      <li><span class="wl-point-glyph" aria-hidden="true"><${Icon} name="team" size=${20} /></span>
        <div><h3>A team, in the AI tools you already use</h3><p class="muted">A coordinator and its specialists are added to Claude Code, Copilot, VS Code or Kiro. You keep working where you work today.</p></div></li>
      <li><span class="wl-point-glyph" aria-hidden="true"><${Icon} name="brain" size=${20} /></span>
        <div><h3>A brain that remembers</h3><p class="muted">Your notes, in plain files you own. The team searches them and keeps what it learns.</p></div></li>
      <li><span class="wl-point-glyph" aria-hidden="true"><${Icon} name="usage" size=${20} /></span>
        <div><h3>What it costs, and how well it goes</h3><p class="muted">Cairn counts what each session used and checks the team’s behaviour, on this laptop, without calling a model.</p></div></li>
    </ul>
    <${Notice} tone="info">About five minutes. Every change is shown before it is written and a backup is kept, so each step can be undone. You can stop at any time and come back.</${Notice}>
    <div class="wl-fields">
      <div class="wl-field">
        <label class="field-label" for="wl-name">What should Cairn call you? <span class="faint">(optional)</span></label>
        <${NameField} value=${s.displayName} onCommit=${(displayName) => { updateSettings({ displayName }); invalidate('/api/overview'); }} />
      </div>
      <div class="wl-field">
        <span class="field-label" id="wl-theme-label">How should it look?</span>
        <${Segmented} label="Theme" value=${s.theme} onChange=${(theme) => updateSettings({ theme })}
          options=${themeOptions(systemDark).map((t) => ({ ...t, icon: t.value === 'dark' ? 'moon' : t.value === 'light' ? 'sun' : undefined }))} />
      </div>
    </div>
  </div>`;
}

function Tools({ sm, env, ctx }) {
  return html`<div class="wl-body">
    <p class="wl-lede muted">Cairn works inside the AI tools on this laptop. It looked for them; nothing was changed. Switch off one you do not want Cairn to touch.</p>
    <${ToolsCard} quiet m=${sm} env=${env} onInstall=${ctx.openInstall} onIgnore=${ctx.openIgnore} onDoctor=${ctx.runDoctor} doctorBusy=${ctx.doctorBusy} />
  </div>`;
}

function Install({ m, sm, ctx }) {
  const done = m.step.status === 'done';
  const packs = sm.packs.filter((p) => p.enabled);
  return html`<div class="wl-body">
    <p class="wl-lede muted">${m.noTool ? 'This step waits for an AI tool: once one is found, Cairn adds the coordinator and its specialists to it.'
      : `Cairn adds the coordinator and its specialists to ${m.toolNames || 'your tools'}: agents, skills and a short set of instructions. You read the list of files first; a backup is kept, and Setup can take everything out again.`}</p>
    ${done ? html`<${Notice} tone="ok">The team is installed${m.toolNames ? ` in ${m.toolNames}` : ''}. Open a new session in your tool to see it.</${Notice}>` : null}
    <div class="wl-card">
      <h3>What gets installed</h3>
      <ul class="wl-packs">${packs.map((p) => html`<li key=${p.name}><${Waymark} kind="ok" size=${14} /><span><strong>${p.title}</strong>${p.adds.length ? html` <span class="muted">adds ${p.adds.join(', ')}</span>` : null}</span></li>`)}</ul>
      <p class="faint small">Packs are sets of agents and skills. More of them, and your own, are on <a href=${href('setup', 'packs')}>Setup › Packs</a> whenever you want.</p>
      <div class="wl-acts">
        ${m.noTool ? html`<${Button} variant="secondary" icon="arrowLeft" onClick=${() => goTo('tools')}>Back to your tools</${Button}>`
          : html`<${Button} variant=${done ? 'secondary' : 'primary'} icon="pack" onClick=${() => ctx.openInstall()}>${done ? 'Preview again…' : 'Preview the install…'}</${Button}>`}
      </div>
    </div>
  </div>`;
}

function Brain({ m, sm }) {
  const vault = sm.checks.find((c) => c.id === 'vault') || null;
  const st = m.step.status;
  return html`<div class="wl-body">
    <p class="wl-lede muted">A brain is a folder of notes the team searches and writes what it learns into: plain Markdown files you own, readable in Obsidian. The agents work without one, so you can skip this and add it later.</p>
    ${st === 'done' ? html`<${Notice} tone="ok">Your brain is connected${vault && vault.detail ? `: ${vault.detail}` : '.'}</${Notice}>
      <p class="small muted">Read it on the <a href=${href('brain')}>Brain</a> screen. More brains (a team one, a personal one) are added there too.</p>`
      : html`<div class="wl-card">
        <h3>Where is it?</h3>
        <p class="small muted">Already have notes in a GitHub repository or an Obsidian vault? Point at them. Starting from nothing? Create an empty folder and give its path: the team writes its first notes there.</p>
        <${VaultConnect} id="wl-vault" primary />
      </div>
      ${st === 'skipped' ? html`<p class="faint small">Skipped for now. <button type="button" class="link-btn" onClick=${() => journey.set({ brainSkip: false })}>Undo</button></p>` : null}`}
  </div>`;
}

function Session({ m, sm }) {
  const done = m.step.status === 'done';
  const tools = sm.shownTools.filter((t) => t.detected);
  const installed = sm.installed;
  return html`<div class="wl-body">
    <p class="wl-lede muted">The coordinator is the one agent you talk to: it hands each part of the work to the right specialist. Say hello once, to see the team answer.</p>
    ${installed ? null : html`<${Notice} tone="warn" action=${{ label: 'Go to the install', onClick: () => goTo('install') }}>The team is not installed in your tools yet, so no coordinator will answer.</${Notice}>`}
    <div class="wl-choices">
      <div class="wl-card">
        <h3>Here, in Cairn</h3>
        <p class="small muted">The Workspace runs a session of your tool inside this window. A first message is ready; you can change it before you send it.</p>
        <div class="wl-acts"><a class=${`btn btn-${done ? 'secondary' : 'primary'}`} href=${`#/workspace/new?text=${encodeURIComponent(FIRST_MESSAGE)}`}>Open a first session</a></div>
        <p class="faint small">The guided setup waits: a line at the top of the window brings you back.</p>
      </div>
      <div class="wl-card">
        <h3>Or in your own tool</h3>
        <p class="small muted">Open a new session and pick the coordinator.</p>
        ${tools.length ? html`<ul class="wl-tool-how">${tools.map((t) => html`<li key=${t.id}><strong>${t.name}</strong>${t.agent ? html`<span class="muted">agent <code>${t.agent}</code></span>` : null}
          <${Button} size="sm" variant="ghost" onClick=${() => toolDrawer(t)} aria-label=${`How to start with ${t.name}`}>How to start</${Button}></li>`)}</ul>`
          : html`<p class="faint small">No AI tool found yet.</p>`}
      </div>
    </div>
    <label class="wl-tick"><input type="checkbox" checked=${done} onChange=${(e) => journey.set({ open: e.currentTarget.checked })} />
      <span><strong>I talked to the coordinator</strong><span class="muted small"> Cairn cannot see this by itself, so you say it.</span></span></label>
  </div>`;
}

function Measure({ m }) {
  const { collect, replay } = m.parts;
  return html`<div class="wl-body">
    <p class="wl-lede muted">Two readings of the session files your tools already write. Both stay on this laptop, call no model and cost nothing. They are more telling after a few sessions: run them now or later.</p>
    <ul class="wl-rows">
      <li class="wl-row"><${Waymark} kind=${collect ? 'ok' : 'pending'} size=${16} />
        <div><h3>Count your usage</h3><p class="muted small">What each session used, in each tool’s own unit (tokens, credits). Message text is never read or stored. Shown on Usage.</p></div>
        <${Button} size="sm" variant=${collect ? 'ghost' : 'secondary'} icon="usage" onClick=${() => runAction('collect')}>${collect ? 'Collect again…' : 'Collect…'}</${Button}></li>
      <li class="wl-row"><${Waymark} kind=${replay ? 'ok' : 'pending'} size=${16} />
        <div><h3>Run the behaviour checks</h3><p class="muted small">Replays your recorded sessions against 12 rules of good teamwork. Shown on Quality.</p></div>
        <${Button} size="sm" variant=${replay ? 'ghost' : 'secondary'} icon="quality" onClick=${() => runAction('replay', { label: 'Behaviour checks' })}>${replay ? 'Run again' : 'Run the checks'}</${Button}></li>
    </ul>
    <details class="wl-more">
      <summary><${Icon} name="chevronRight" size=${14} /><span><strong>Let Cairn keep this current by itself</strong><span class="muted small"> Start at sign-in and the background jobs. Optional; Settings has them all later.</span></span></summary>
      <${BackgroundCard} />
    </details>
  </div>`;
}

function Done({ m }) {
  const rows = guideSummary(m);
  const left = rows.filter((r) => r.kind === 'needs').length;
  return html`<div class="wl-body">
    <p class="wl-lede muted">${left ? `Cairn is ready to use. ${left === 1 ? 'One step is' : `${left} steps are`} left for later: each line says where to find it.` : 'Everything is in place. Here is what you set up, and where each part lives.'}</p>
    <ul class="wl-summary">${rows.map((r) => html`<li key=${r.id}><${Waymark} kind=${r.kind} size=${16} /><span class="wl-summary-text">${r.text}</span>
      <a class="wl-summary-where small" href=${href(r.to[0], r.to[1] || undefined)}>${r.where}</a></li>`)}</ul>
    <div class="wl-card wl-next">
      <h3>Next: a 60-second look around</h3>
      <p class="small muted">Five short stops show where everything is: the screens, search, the status at the top, Setup and Settings.</p>
      <div class="wl-acts"><${Button} variant="secondary" icon="route" onClick=${() => finish({ tour: true })}>Take the 60-second tour</${Button}></div>
    </div>
    <p class="faint small">This guide stays in Settings › Help and support. The same steps are on Setup › Get started.</p>
  </div>`;
}

/** The end: the guide is done, Home shows the dashboard, and the tour either starts or is never offered again. */
function finish({ tour = false } = {}) {
  updateSettings({ guide: { state: 'done', step: 'done' }, ...(tour ? {} : { tour: 'done' }) });
  journey.set({ homeSkip: true });
  navigate('home');
  if (tour) setTimeout(() => startTour({ from: document.getElementById('main') }), 250);
}

const PANES = { welcome: Welcome, tools: Tools, install: Install, brain: Brain, session: Session, measure: Measure, done: Done };

export function WelcomeScreen({ route }) {
  const res = useResource('/api/install');
  const overview = useResource('/api/overview');
  const s = useStore(settings);
  const ticks = useStore(journey);
  const [request, setRequest] = useState(null);
  const [doctorBusy, setDoctorBusy] = useState(false);
  const mock = apiMode().mode === 'mock';
  const asked = route && route.params && GUIDE_IDS.includes(route.params.id) ? route.params.id : null;

  useEffect(() => { document.title = 'Guided setup · Cairn'; }, []);
  // Opening the guide starts it (or starts it again); a guide already under way keeps its step.
  useEffect(() => {
    const g = settings.get().guide;
    const step = asked || (g && g.state !== 'done' ? g.step : GUIDE_IDS[0]);
    if (!g || g.state !== 'started' || g.step !== step) updateSettings({ guide: { state: 'started', step } });
  }, [asked]);

  if (res.status === 'loading' || res.status === 'idle') {
    return html`<div class="page page-welcome" aria-busy="true"><${PageHeader} title="Set up Cairn" sample=${false} />
      <div class="wl-shell"><div class="wl-steps"><${Skeleton} lines=${7} label="Looking at this laptop" /></div><div class="wl-pane"><${Skeleton} lines=${8} /></div></div></div>`;
  }
  if (res.status === 'error') {
    return html`<div class="page page-welcome"><${PageHeader} title="Set up Cairn" lede="Cairn could not look at this laptop yet." sample=${false} />
      <${ErrorState} error=${res.error} onRetry=${res.reload} what="your setup" />
      <p class="wl-leave"><a class="btn btn-ghost btn-sm" href=${href('home')}>Leave the guided setup</a></p></div>`;
  }

  const sm = setupModel(res.data, { notes: (res.env && res.env.notes) || [], version: overview.data ? overview.data.version : null });
  const m = guideModel(onboardingFacts({ overview: overview.data || null, install: sm }), ticks, s.guide, asked);
  const step = m.step;

  const runDoctor = async () => {
    setDoctorBusy(true);
    try {
      const env = await postAction('doctor', {});
      invalidate('/api/install'); invalidate('/api/overview');
      const d = doctorSummary(mock && res.data ? res.data.doctor : env.data.result);
      toast({ tone: d.tone, title: d.title, body: d.body, timeout: 7000 });
    } catch (err) {
      toast({ tone: 'error', title: 'The check did not run', body: err.message, timeout: 9000 });
    } finally { setDoctorBusy(false); }
  };
  const openInstall = (title = 'Install the team in your tools', verb = 'Install') => setRequest({ key: Date.now(), action: 'install', params: {}, title, verb, tone: 'primary' });
  const openIgnore = (t, ignore) => setRequest({ key: Date.now(), action: 'tool-ignore', params: { tool: t.id, ignore }, tool: t.id, toolName: t.name,
    title: ignore ? `Don’t use ${t.name} with Cairn` : `Use ${t.name} with Cairn again`, verb: ignore ? `Leave ${t.name} alone` : `Use ${t.name} again`, tone: 'primary' });
  const onApplied = (req, data) => {
    setRequest(null);
    if (mock && req.action === 'install') setMockOverride('install', mockAfterInstall);
    invalidate('/api/');
    const t = resultSetup(req.action, data, { tool: req.tool, toolName: req.toolName });
    toast({ tone: t.tone, title: t.title, body: t.body, timeout: 9000 });
    // The install is the one step with a single outcome: once it is written, the next step opens.
    if (req.action === 'install' && step.id === 'install') goTo('brain');
  };

  const forward = () => {
    if (m.last) { finish(); return; }
    // Passing an optional step that is not done is a choice: it is kept, and shows as skipped.
    if (step.status === 'todo' && step.id === 'brain') journey.set({ brainSkip: true });
    if (step.status === 'todo' && step.id === 'measure') journey.set({ measureSkip: true });
    goTo(m.steps[m.index + 1].id);
  };
  const later = () => {
    updateSettings({ guide: { state: 'later', step: step.id } });
    navigate('home');
    toast({ tone: 'info', title: 'The guided setup waits for you', body: 'Pick it up from Home, or from Settings › Help and support.', timeout: 7000 });
  };
  const Pane = PANES[step.id];
  const ctx = { openInstall, openIgnore, runDoctor, doctorBusy };
  const waits = step.status === 'todo' && !step.info;

  return html`<div class="page page-welcome">
    <${PageHeader} title="Set up Cairn" lede="One step at a time. Nothing is written before you have seen it."
      sample="Sample data: previews and results are examples, and nothing on this laptop changes."
      actions=${m.last ? null : html`<${Button} variant="ghost" onClick=${later}>Finish later</${Button}>`} />
    <div class="wl-shell">
      <${StepList} m=${m} />
      <section class="wl-pane" aria-labelledby="wl-title">
        <div class="wl-pane-in lift-in" key=${step.id}>
          <p class="wl-kicker small">${m.label}${step.optional ? ', optional' : ''}${step.status === 'done' && !step.info ? ', done' : step.status === 'skipped' ? ', skipped' : ''}</p>
          <h2 id="wl-title" class="wl-title" tabindex="-1">${step.id === 'welcome' && s.displayName ? `Welcome to Cairn, ${s.displayName}` : step.title}</h2>
          <${Pane} m=${m} sm=${sm} s=${s} env=${res.env} ctx=${ctx} />
        </div>
        <footer class="wl-foot">
          ${m.first ? html`<span></span>` : html`<${Button} variant="ghost" icon="arrowLeft" onClick=${() => goTo(m.steps[m.index - 1].id)}>Back</${Button}>`}
          <span class="wl-foot-end">
            ${waits && !step.optional ? html`<span class="faint small">Not done yet: you can come back to it.</span>` : null}
            <${Button} variant=${waits ? 'secondary' : 'primary'} iconRight=${m.last ? undefined : 'arrowRight'} onClick=${forward}>${nextLabel(step)}</${Button}>
          </span>
        </footer>
      </section>
    </div>
    <${SetupPreviewDialog} request=${request} onClose=${() => setRequest(null)} onApplied=${onApplied} />
  </div>`;
}

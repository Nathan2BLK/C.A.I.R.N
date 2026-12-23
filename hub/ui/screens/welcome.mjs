// Guided setup (#/welcome/<step>): the first-run path, one step per screen, each one done in place with the
// same previews as Setup. It opens by itself on a real first run (app.mjs, lib/model-guide.mjs shouldOpenGuide),
// can be left at any time ("Finish later") and picked up again from Home, Settings › Help and the palette.
// Steps and their state: lib/model-guide.mjs, from the same facts as Home's and Setup's checklist, so the three
// never disagree. Where the person is: the `guide` key of the hub settings.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useAsk, useResource, useStore, invalidate, useMediaQuery } from '../lib/hooks.mjs';
import { action as postAction, apiMode, setMockOverride } from '../lib/api.mjs';
import { onboardingFacts } from '../lib/model.mjs';
import { guideModel, guideSummary, nextLabel, GUIDE_IDS, NEW_BRAIN_NAME, backupRequest, backupCreateRequest, githubOffer, brainCreateRequest, brainNameFrom, brainStarts, guideBackup, ownTemplateLinks } from '../lib/model-guide.mjs';
import { setupModel, doctorSummary, resultSetup, mockAfterInstall } from '../lib/model-setup.mjs';
import { settings, updateSettings, themeOptions } from '../lib/settings.mjs';
import { href, navigate } from '../lib/router.mjs';
import { confirmAction, runAction } from '../lib/ui.mjs';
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
import { SignInCard, SignInNotice, useSignIns } from '../components/ws-signin.mjs';
import { signInSummary } from '../lib/model-signin.mjs';
import { BackgroundCard } from '../components/background.mjs';
import { startSync } from '../components/brain-switcher.mjs';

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
    <${SignInCard} />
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
      <p class="faint small">Packs are sets of agents and skills. More of them, and your own, are on <a href=${href('packs')}>Packs</a> whenever you want.</p>
      <div class="wl-acts">
        ${m.noTool ? html`<${Button} variant="secondary" icon="arrowLeft" onClick=${() => goTo('tools')}>Back to your tools</${Button}>`
          : html`<${Button} variant=${done ? 'secondary' : 'primary'} icon="pack" onClick=${() => ctx.openInstall()}>${done ? 'Preview again…' : 'Preview the install…'}</${Button}>`}
      </div>
    </div>
  </div>`;
}

// Where a person makes a repository themselves, opened in their browser (nothing is loaded from it here).
const NEW_REPOSITORY = 'https://github.com/new';
const GITHUB_CLI = 'https://cli.github.com';
const HAVE = [
  { value: 'new', label: 'No, make me one', icon: 'plus', title: 'Cairn makes a personal brain on this computer' },
  { value: 'have', label: 'Yes, I have one', icon: 'brain', title: 'A GitHub repository, an Obsidian vault or a folder' },
];

/** None of the starting points fits: make a template of one's own in Team › Create, by the form or with the coach. */
function OwnTemplate({ chosen }) {
  const to = ownTemplateLinks(chosen);
  const link = (l) => `${href(l.route)}?${new URLSearchParams(l.query).toString()}`;
  return html`<details class="wl-more wl-own">
    <summary><${Icon} name="chevronRight" size=${14} /><strong>None of these fits?</strong><span class="muted small">Make your own starting point</span></summary>
    <p class="small muted">A starting point is a template: the folders of the brain, what each one holds, and the words that send a question there. Yours is checked as you write it, saved in a pack of your own, and then listed here with the others.</p>
    <div class="wl-acts">
      <a class="btn btn-secondary btn-sm" href=${link(to.form)}><${Icon} name="edit" size=${14} /> ${to.form.label}</a>
      <a class="btn btn-secondary btn-sm" href=${link(to.coach)}><${Icon} name="spark" size=${14} /> ${to.coach.label}</a>
    </div>
    <p class="faint small">The form explains each field and starts from the folders you were looking at. The coach is the agent who knows how Cairn templates are made: describe the brain you want and it builds the template with you (it needs the team installed in one of your tools, step 3). The guided setup waits: the line at the top of the window brings you back.</p>
  </details>`;
}

/** "I have no brain yet": a personal brain made on this computer from a shipped template, previewed first. */
function BrainCreate({ owner }) {
  const res = useResource('/api/brain/templates');
  const starts = brainStarts(res.env || (res.data ? { data: res.data } : null), { own: true });
  const [template, setTemplate] = useState('life');
  const [name, setName] = useState(NEW_BRAIN_NAME);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const chosen = starts.find((t) => t.id === template) || starts[0] || null;
  const folder = brainNameFrom(name) || NEW_BRAIN_NAME;

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const request = brainCreateRequest({ template: chosen && chosen.id, name: folder, owner });
    if (request.error) { setError(request.error); return; }
    setBusy(true);
    try {
      // Checked first, so a folder that already exists is explained here, next to the field.
      await postAction('config-vault', { ...request.params, preview: true });
      confirmAction({ action: 'config-vault', params: request.params, title: 'Make your personal brain', verb: 'Make it and connect it', tone: 'primary', invalidates: ['/api/'] });
    } catch (err) {
      setError(err.message || 'The new brain could not be checked.');
    } finally { setBusy(false); }
  };

  return html`<form class="wl-card" onSubmit=${submit} noValidate>
    <h3>Make your personal brain</h3>
    <p class="small muted">Cairn makes a folder of notes on this computer, already organised, with a history of every change. It is yours: plain files, no account, nothing sent anywhere.</p>
    ${res.status === 'error' ? html`<${Notice} tone="warn">The starting points could not be read: ${res.error && res.error.message}</${Notice}>`
      : !starts.length ? html`<${Skeleton} lines=${3} label="Reading the starting points" />`
        : html`<fieldset class="wl-starts"><legend class="field-label">It starts from</legend>
          ${starts.map((t) => html`<label key=${t.id} class=${`wl-start ${chosen && chosen.id === t.id ? 'is-on' : ''}`}>
            <input type="radio" name="wl-start" value=${t.id} checked=${Boolean(chosen && chosen.id === t.id)} onChange=${() => setTemplate(t.id)} />
            <span><strong>${t.title}</strong>${t.personal ? html` <span class="wl-start-tag small">For a personal brain</span>` : t.pack ? html` <span class="wl-start-tag small">From the ${t.pack} pack</span>` : null}
              <span class="muted small wl-start-text">${t.description}</span></span>
          </label>`)}
        </fieldset>
        ${chosen && chosen.folders.length ? html`<p class="faint small">Its folders: ${chosen.folders.slice(0, 10).join(', ')}${chosen.folders.length > 10 ? ` and ${chosen.folders.length - 10} more` : ''}. You can rename or remove any of them later.</p>` : null}`}
    ${starts.length ? html`<${OwnTemplate} chosen=${chosen} />` : null}
    <label class="field-label" for="wl-brain-name">Its name</label>
    <div class="vault-row">
      <input id="wl-brain-name" class="input wl-brain-name" type="text" value=${name} spellcheck="false" autocomplete="off" maxlength="40"
        aria-invalid=${error ? 'true' : undefined} aria-describedby=${`wl-brain-help${error ? ' wl-brain-err' : ''}`}
        onInput=${(e) => { setName(e.currentTarget.value); if (error) setError(null); }} />
      <${Button} type="submit" variant="primary" icon="brain" busy=${busy} disabled=${!chosen}>Preview…</${Button}>
    </div>
    ${error ? html`<p id="wl-brain-err" class="field-error small" role="alert">${error}</p>` : null}
    <p id="wl-brain-help" class="faint small">It is made in <code>~/Cairn/brains/${folder}</code>. You see every file before anything is written.</p>
  </form>`;
}

/** The backup of the main brain, in three steps. Cairn holds no GitHub account or token: the GitHub CLI already signed in on this computer may make the repository, or the person does. */
function BrainBackup({ res }) {
  const b = guideBackup(res.env || (res.data ? { data: res.data } : null));
  const [repo, setRepo] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const gh = useResource('/api/github', { skip: b.stage !== 'remote' });
  const offer = githubOffer(gh.env || (gh.data ? { data: gh.data } : null));
  if (res.status === 'error') return html`<${Notice} tone="warn" action=${{ label: 'Try again', onClick: res.reload }}>The backup state of your brain could not be read.</${Notice}>`;
  if (b.stage === 'unknown') return res.status === 'ready' ? null : html`<${Skeleton} lines=${3} label="Looking at your brain" />`;

  const tie = async (e) => {
    e.preventDefault();
    setError(null);
    const request = backupRequest(repo);
    if (request.error) { setError(request.error); return; }
    setBusy(true);
    try {
      // Checked first: a repository git cannot read, one that is public or one that already holds files is said here.
      await postAction('brain-remote', { ...request.params, preview: true });
      confirmAction({ action: 'brain-remote', params: request.params, title: 'Tie your brain to its backup', verb: 'Set the backup', tone: 'primary', invalidates: ['/api/brain/', '/api/install'] });
    } catch (err) {
      setError(err.message || 'The repository could not be checked.');
    } finally { setBusy(false); }
  };
  const make = async () => {
    setError(null);
    const request = backupCreateRequest(b.name);
    if (request.error) { setError(request.error); return; }
    setMaking(true);
    try {
      // Checked first: the GitHub CLI's sign-in, a name already taken, a folder that is not a plain brain.
      await postAction('brain-remote', { ...request.params, preview: true });
      confirmAction({ action: 'brain-remote', params: request.params, title: 'Make your private repository', verb: 'Make it and tie the brain', tone: 'primary', invalidates: ['/api/brain/', '/api/install', '/api/github'] });
    } catch (err) {
      setError(err.message || 'The repository could not be prepared.');
    } finally { setMaking(false); }
  };
  const mark = (st) => html`<span class=${`wl-backup-node is-${st}`} aria-hidden="true">${st === 'done' ? html`<${Icon} name="check" size=${12} />` : null}</span>`;
  const [one, two, three] = b.steps;
  const suggested = brainNameFrom(b.name) || NEW_BRAIN_NAME;

  return html`<div class="wl-card">
    <h3>Back it up to GitHub <span class="faint small wl-optional">Optional</span></h3>
    ${b.stage === 'done' ? html`<${Notice} tone="ok">${b.text} If this computer is lost, your notes are not.</${Notice}>`
      : b.stage === 'attention' ? html`<${Notice} tone="warn">${b.text} Bring them in from the Backup tab before you save again.</${Notice}>`
        : html`<p class="small muted">${b.stage === 'push' ? b.text : 'Your brain lives on this computer only: one broken disk and it is gone.'} A private repository keeps a copy, with the full history, that only you can read.</p>`}
    <ol class="wl-backup">
      <li class=${`is-${one.state}`}>${mark(one.state)}<div>
        <h4>${one.title}</h4>
        ${one.state === 'done' ? null : html`
          ${offer.mode === 'create' ? html`<p class="small muted">You are signed in to GitHub as <strong>${offer.login}</strong>, through the GitHub CLI on this computer. Cairn can make the private, empty repository <code>${offer.login}/${suggested}</code> for you and tie your brain to it. You see what it will do first. Cairn never sees your token: the GitHub CLI keeps the sign-in.</p>
            <div class="wl-acts"><${Button} variant="primary" icon="plus" busy=${making} onClick=${make}>Make it for me…</${Button}></div>
            ${error ? html`<p class="field-error small" role="alert">${error}</p>` : null}` : null}
          <details class="wl-more" open=${offer.mode !== 'create'}>
            <summary><${Icon} name="chevronRight" size=${14} /><strong>${offer.mode === 'create' ? 'Or make it yourself on GitHub' : 'Make it on GitHub'}</strong></summary>
            <p class="small muted">Name it <code>${suggested}</code>, keep <strong>Private</strong>, and leave everything else unticked (no README, no licence): it must be empty. The page opens with the name and Private already filled in.</p>
            <div class="wl-acts"><a class="btn btn-secondary btn-sm" href=${`${NEW_REPOSITORY}?name=${encodeURIComponent(suggested)}&visibility=private`} target="_blank" rel="noopener noreferrer"><${Icon} name="external" size=${14} /> Open GitHub: new repository</a></div>
          </details>
          ${offer.mode === 'signin' || offer.mode === 'install' ? html`<p class="faint small">${offer.mode === 'signin' ? 'The GitHub CLI is installed but not signed in. Run gh auth login in a terminal, then check again, and Cairn can make the repository for you.' : html`Optional: install the <a href=${GITHUB_CLI} target="_blank" rel="noopener noreferrer">GitHub CLI</a> and sign in once (gh auth login), and Cairn can make the repository for you.`}
            <${Button} variant="ghost" size="sm" icon="refresh" onClick=${() => gh.reload()}>Check again</${Button}></p>` : null}`}
      </div></li>
      <li class=${`is-${two.state}`}>${mark(two.state)}<div>
        <h4>${two.title}</h4>
        ${two.state === 'done' ? html`<p class="small muted"><code>${b.repo}</code></p>` : html`<form onSubmit=${tie} noValidate>
          <label class="field-label small" for="wl-backup-repo">The repository you made</label>
          <div class="vault-row">
            <input id="wl-backup-repo" class="input vault-input" type="text" value=${repo} spellcheck="false" autocomplete="off" maxlength="1024" placeholder=${`you/${suggested}`}
              aria-invalid=${error ? 'true' : undefined} aria-describedby=${`wl-backup-help${error ? ' wl-backup-err' : ''}`}
              onInput=${(e) => { setRepo(e.currentTarget.value); if (error) setError(null); }} />
            <${Button} type="submit" variant="secondary" busy=${busy}>Preview…</${Button}>
          </div>
          ${error ? html`<p id="wl-backup-err" class="field-error small" role="alert">${error}</p>` : null}
          <p id="wl-backup-help" class="faint small"><strong>owner/name</strong>, as GitHub shows it at the top of the repository. Cairn checks that it is empty and private, then only records its address. Git signs in with the account already set up on this computer: Cairn never asks for a password or token and keeps none.</p>
        </form>`}
      </div></li>
      <li class=${`is-${three.state}`}>${mark(three.state)}<div>
        <h4>${three.title}</h4>
        ${three.state === 'done' ? html`<p class="small muted">Later, save again whenever you like from <a href="#/brain/own?tab=backup">your brain’s Backup tab</a>. Cairn never pushes on its own.</p>`
          : html`<p class="small muted">You see every file before it leaves. Each one is checked first for passwords, keys and notes marked private.</p>
            <div class="wl-acts"><${Button} variant=${three.state === 'current' ? 'primary' : 'secondary'} size="sm" icon="arrowUp" disabled=${three.state !== 'current'}
              onClick=${() => startSync({ id: 'own', own: true }, 'push')}>${b.never ? 'Back up now…' : 'Save what changed…'}</${Button}>
              ${three.state === 'current' ? null : html`<span class="faint small">After the step above.</span>`}</div>`}
      </div></li>
    </ol>
  </div>`;
}

function Brain({ m, sm, s }) {
  const vault = sm.checks.find((c) => c.id === 'vault') || null;
  const st = m.step.status;
  const [have, setHave] = useState('new');
  const brains = useResource('/api/brain/brains', { skip: st !== 'done' });
  return html`<div class="wl-body">
    <p class="wl-lede muted">A brain is a folder of notes the team searches and writes what it learns into: plain Markdown files you own, readable in Obsidian. The agents work without one, so you can skip this and add it later.</p>
    ${st === 'done' ? html`<${Notice} tone="ok">Your brain is connected${vault && vault.detail ? `: ${vault.detail}` : '.'}</${Notice}>
      <p class="small muted">Read it on the <a href=${href('brain')}>Brain</a> screen. More brains (a team one, another personal one) are added there too.</p>
      <${BrainBackup} res=${brains} />`
      : html`<div class="wl-ask"><span class="field-label" id="wl-have">Do you already have a brain?</span>
        <${Segmented} label="Do you already have a brain?" value=${have} options=${HAVE} onChange=${setHave} /></div>
      ${have === 'new' ? html`<${BrainCreate} owner=${s && s.displayName} />`
        : html`<div class="wl-card">
          <h3>Where is it?</h3>
          <p class="small muted">Notes in a GitHub repository, an Obsidian vault or a folder on this computer: point at them, and Cairn reads them where they are.</p>
          <${VaultConnect} id="wl-vault" primary />
        </div>`}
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
    <${SignInNotice} ids=${['claude-code', 'copilot', 'kiro', 'codex']} />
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
    ${m.step.seen ? html`<${Notice} tone="ok">The coordinator answered you in the Workspace.</${Notice}>` : html`<label class="wl-tick"><input type="checkbox" checked=${done} onChange=${(e) => journey.set({ open: e.currentTarget.checked })} />
      <span><strong>I talked to the coordinator</strong><span class="muted small"> A session in the Workspace ticks this by itself. Cairn cannot see one in your own tool, so you say it.</span></span></label>`}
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
      <summary><${Icon} name="chevronRight" size=${14} /><span><strong>Let Cairn keep this current by itself</strong><span class="muted small"> Start at sign-in and Cairn’s own jobs. Optional; Scheduled has them all later.</span></span></summary>
      <${BackgroundCard} jobs />
    </details>
  </div>`;
}

function Done({ m }) {
  const brain = m.steps.find((x) => x.id === 'brain');
  const brains = useResource('/api/brain/brains', { skip: !(brain && brain.status === 'done') });
  const rows = guideSummary(m, brains.status === 'ready' ? guideBackup(brains.env || { data: brains.data }) : null);
  const out = signInSummary(useSignIns().rows);
  if (out) rows.splice(1, 0, out);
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
  const setup = useAsk();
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
      await Promise.all([invalidate('/api/install'), invalidate('/api/overview')]);
      const d = doctorSummary(mock && res.data ? res.data.doctor : env.data.result);
      toast({ tone: d.tone, title: d.title, body: d.body, timeout: 7000 });
    } catch (err) {
      toast({ tone: 'error', title: 'The check did not run', body: err.message, timeout: 9000 });
    } finally { setDoctorBusy(false); }
  };
  const openInstall = (title = 'Install the team in your tools', verb = 'Install') => setup.ask({ action: 'install', params: {}, title, verb, tone: 'primary' });
  const openIgnore = (t, ignore) => setup.ask({ action: 'tool-ignore', params: { tool: t.id, ignore }, tool: t.id, toolName: t.name,
    title: ignore ? `Don’t use ${t.name} with Cairn` : `Use ${t.name} with Cairn again`, verb: ignore ? `Leave ${t.name} alone` : `Use ${t.name} again`, tone: 'primary' });
  const onApplied = (req, data) => {
    if (mock && req.action === 'install') setMockOverride('install', mockAfterInstall);
    setup.finish(invalidate('/api/'));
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
    <${SetupPreviewDialog} request=${setup.request} onClose=${setup.close} onApplied=${onApplied} />
  </div>`;
}

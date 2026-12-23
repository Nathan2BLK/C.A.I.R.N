// Add a brain to the hub: register a folder that already is a brain (a Cairn brain, an Obsidian vault,
// or a foreign one that does not follow Cairn's format, read-only), clone one from a git repository into
// the Cairn home, or create a new one from a brain template (life, product, base, work) and register it. The same steps
// as `cairn init --template` and `cairn brain brains add`; the server checks everything and shows a
// preview first, and nothing is written until you confirm.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { action as postAction } from '../lib/api.mjs';
import { useResource } from '../lib/hooks.mjs';
import { BRAIN_KIND, BRAIN_POLICY, brainAddPreview, brainAddProblem, brainTemplatesModel } from '../lib/model-brain.mjs';
import { GithubConnect, makeGithubBackup, RepoPicker, useGithub } from './github-connect.mjs';
import { Dialog } from './overlay.mjs';
import { toast } from './toast.mjs';
import { Badge } from './badge.mjs';
import { Button, CommandHint, Segmented } from './controls.mjs';
import { Icon, Waymark } from './icons.mjs';
import { PLATFORM, examplePath } from '../lib/platform.mjs';

// GitHub (any git address) first: most brains already live in a repository.
// The same three ways, in the same words, as the "Add a brain" card on the Brains screen (B4).
const MODES = [
  { value: 'clone', label: 'From GitHub', icon: 'arrowDown' },
  { value: 'create', label: 'Start a new one', icon: 'plus' },
  { value: 'register', label: 'Use a folder', icon: 'note' },
];
// B2: one question instead of two overlapping ones (privacy ceiling + sensitivity class).
const TREAT_AS = [
  { value: '', label: 'Private, until a page says otherwise (safest)', privacyCeiling: '', classification: '' },
  { value: 'personal', label: 'Personal: my own agents may read it', privacyCeiling: 'orange', classification: 'internal' },
  { value: 'shareable', label: 'Shareable: any agent may read and quote it', privacyCeiling: 'green', classification: 'public' },
];

const FORMATS = [
  { value: 'auto', label: 'Detect it' },
  { value: 'cairn', label: 'A Cairn brain' },
  { value: 'foreign', label: 'Another format (read-only, limited support)' },
];
const CLONE_USES = [
  { value: 'edit', label: 'My brain: I edit it', icon: 'edit' },
  { value: 'read', label: 'Read only (team, reference)', icon: 'eye' },
];

/** <BrainProblem error asked? /> B3: one plain line, a sign-in help disclosure, and git's own words behind "Details". */
export function BrainProblem({ error, asked = '' }) {
  const p = brainAddProblem(error, asked);
  return html`<div class="state state-error is-compact brain-problem" role="alert">
    <span class="state-glyph" aria-hidden="true"><${Waymark} kind="problem" size=${18} /></span>
    <div class="state-text">
      <p class="state-title">${p.title}</p>
      <p class="state-body">${p.body}</p>
      ${p.help ? html`<details class="brain-problem-more"><summary>${p.help.label}</summary><p class="small muted">${p.help.text}</p><${CommandHint} cmd=${p.help.cmd} /></details>` : null}
      ${p.raw ? html`<details class="brain-problem-more"><summary>Details</summary><pre class="brain-problem-raw">${p.raw}</pre></details>` : null}
    </div>
  </div>`;
}

function Preview({ p }) {
  return html`<div class="preview setup-preview brain-add-preview">
    <p class="preview-summary"><${Icon} name="info" size=${16} /><span>${p.summary}</span></p>
    ${p.scope ? html`<p class="small muted">${p.scope}</p>` : null}
    ${p.zones.length ? html`<ul class="brain-zones is-compact" aria-label="Zones">${p.zones.map((z) => html`<li class="brain-zone">
      <span>${z.title}</span>${z.privacy ? html`<${Badge} tone=${z.privacyTone}>${z.privacy}</${Badge}>` : null}</li>`)}</ul>` : null}
    ${p.warnings.map((w) => html`<p class="preview-blocked" role="note"><${Icon} name="alert" size=${16} /><span>${w}</span></p>`)}
    <ul class="preview-facts">${p.facts.map((f) => html`<li><${Icon} name=${f.icon} size=${14} /> <span>${f.text}</span></li>`)}</ul>
    ${p.next.length ? html`<div class="brain-add-next">
      <p class="small"><strong>Then, to keep it in a private repository</strong> (run these yourself; Cairn does not push):</p>
      ${p.next.map((cmd) => html`<${CommandHint} cmd=${cmd} />`)}
    </div>` : null}
  </div>`;
}

/** <BrainAddDialog open mode? url? onClose onAdded={(result) => …} /> mode: clone (default), create or register; url prefills the repository. */
export function BrainAddDialog({ open, mode: startMode = 'clone', url: startUrl = '', onClose, onAdded }) {
  const templatesRes = useResource(open ? '/api/brain/templates' : null);
  const templates = templatesRes.env ? brainTemplatesModel(templatesRes.env) : [];
  const [mode, setMode] = useState('create');
  const [form, setForm] = useState({});
  const [check, setCheck] = useState({ status: 'idle' });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(null);
  const toGithub = mode === 'create' && !!form.github;
  const github = useGithub({ skip: !open || !toGithub });

  useEffect(() => {
    if (!open) return;
    const m0 = MODES.some((x) => x.value === startMode) ? startMode : 'clone';
    setMode(m0);
    setForm({ id: m0 === 'create' ? 'life' : '', path: '', template: 'life', kind: 'own', policy: m0 === 'create' ? 'confirm' : 'auto', git: false, github: false, repo: '', url: startUrl || '', ref: '', use: 'edit', format: 'auto', treat: '' });
    setCheck({ status: 'idle' }); setApplying(false); setApplyError(null);
  }, [open]);

  const set = (key) => (e) => {
    const value = e.currentTarget.type === 'checkbox' ? e.currentTarget.checked : e.currentTarget.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (check.status !== 'loading') setCheck({ status: 'idle' });
  };
  const pickMode = (value) => {
    setMode(value);
    setForm((f) => ({
      ...f, policy: value === 'create' && f.template === 'life' ? 'confirm' : 'auto', git: false, github: false,
      ...(value === 'clone' ? { kind: f.use === 'read' ? 'team' : 'own', id: f.id === 'life' ? '' : f.id } : {}),
    }));
    setCheck({ status: 'idle' });
  };

  const treat = TREAT_AS.find((t) => t.value === (form.treat || '')) || TREAT_AS[0];
  const params = () => ({
    id: (form.id || '').trim(),
    ...(mode === 'clone' ? { source: 'git', url: (form.url || '').trim(), ...((form.ref || '').trim() ? { ref: form.ref.trim() } : {}), ...(form.use === 'edit' ? { access: 'write' } : {}) } : { path: (form.path || '').trim() }),
    kind: form.kind || 'own',
    policy: form.policy || 'auto',
    ...(mode === 'create' ? { template: form.template, ...(form.git || form.github ? { git: true } : {}) } : {}),
    ...(mode !== 'create' && form.format && form.format !== 'auto' ? { format: form.format } : {}),
    ...(mode !== 'create' && treat.privacyCeiling ? { privacyCeiling: treat.privacyCeiling } : {}),
    ...(mode !== 'create' && form.format !== 'cairn' && treat.classification ? { classification: treat.classification } : {}),
    ...(mode !== 'clone' && !form.github && (form.repo || '').trim() ? { repo: form.repo.trim() } : {}),
  });

  const runCheck = async (e) => {
    if (e) e.preventDefault();
    const asked = params();
    // From git, the short name may stay empty: the server takes the repository name.
    if ((mode !== 'clone' && !asked.id) || (mode === 'clone' ? !asked.url : !asked.path)) { setCheck({ status: 'error', error: { message: mode === 'clone' ? 'Give the repository first: owner/name on GitHub, or its https address.' : 'Give the brain a short name and the full path of its folder first.' } }); return; }
    setCheck({ status: 'loading' }); setApplyError(null);
    try {
      const env = await postAction('brain-add', { ...asked, preview: true });
      setCheck({ status: 'ready', asked, preview: brainAddPreview(env.data, env.notes) });
    } catch (error) { setCheck({ status: 'error', error }); }
  };

  const apply = async () => {
    setApplying(true); setApplyError(null);
    try {
      const env = await postAction('brain-add', check.asked);
      setApplying(false);
      const result = env.data && env.data.result;
      onAdded(result, env.notes || []);
      // The brain exists; its repository is a second step, with its own preview and confirmation.
      if (toGithub && result) makeGithubBackup(result.id).catch((error) => toast({ tone: 'error', title: 'The brain is there, its repository is not made yet', body: `${error.message} You can make it later from the brain’s Backup tab.` }));
    } catch (error) { setApplying(false); setApplyError(error); }
  };

  const idField = html`
      <label class="field-label" for="brain-add-id">Short name</label>
      <input id="brain-add-id" class="input brain-id-input" type="text" value=${form.id} spellcheck="false" autocomplete="off" maxlength="64"
        placeholder=${mode === 'clone' ? 'team-docs' : 'life'} onInput=${set('id')} aria-describedby="brain-add-id-help" />
      <p id="brain-add-id-help" class="faint small">How you and your agents name it: letters, numbers, dots, dashes (life, finance, team-docs).${mode === 'clone' ? ' Leave it empty to use the repository name.' : ''}</p>`;
  const ready = check.status === 'ready';
  const chosen = templates.find((t) => t.id === form.template);
  return html`<${Dialog} open=${open} title="Add a brain" onClose=${applying ? undefined : onClose} size="lg" className="setup-dialog brain-add-dialog"
    description="Each brain is a folder of notes with a card that says what it holds. Cairn checks the folder first: nothing is written until you confirm."
    footer=${html`
      ${ready && check.preview.command ? html`<${CommandHint} cmd=${check.preview.command} />` : html`<span></span>`}
      <div class="row">
        <${Button} variant="ghost" onClick=${onClose} disabled=${applying}>Cancel</${Button}>
        ${!ready
          ? html`<${Button} variant="primary" icon="shield" busy=${check.status === 'loading'} onClick=${runCheck}>Check</${Button}>`
          : html`<${Button} variant="primary" icon="plus" busy=${applying} onClick=${apply}>${mode === 'create' ? 'Create and add' : mode === 'clone' ? 'Clone and add' : 'Add the brain'}</${Button}>`}
      </div>`}>
    ${open ? html`<form class="pack-source-form brain-add-form" onSubmit=${runCheck} noValidate>
      <${Segmented} label="What to add" value=${mode} options=${MODES} onChange=${pickMode} />

      ${mode === 'create' ? html`
        <label class="field-label" for="brain-add-template">Template</label>
        <select id="brain-add-template" class="input" value=${form.template} onChange=${(e) => { set('template')(e); const t = e.currentTarget.value; setForm((f) => ({ ...f, template: t, policy: t === 'life' ? 'confirm' : f.policy })); }}>
          ${templates.length ? templates.map((t) => html`<option value=${t.id}>${t.title} (${t.id}${t.pack ? `, from the ${t.pack} pack` : ''})</option>`) : html`<option value=${form.template}>${form.template}</option>`}
        </select>
        ${chosen ? html`<p class="faint small">${chosen.description}</p>` : null}` : null}

      ${mode !== 'clone' ? idField : null}
      ${mode === 'clone' ? html`
        <label class="field-label" for="brain-add-url">Repository</label>
        <input id="brain-add-url" class="input code" type="text" value=${form.url} spellcheck="false" autocomplete="off" maxlength="1024"
          placeholder="you/life-brain  or  https://github.com/your-team/team-brain" onInput=${set('url')} aria-describedby="brain-add-url-help" />
        <${RepoPicker} onPick=${(r) => { setForm((f) => ({ ...f, url: r.name, ...(r.tags.includes('Read only') || r.tags.includes('Archived') ? { use: 'read', kind: 'team' } : {}) })); setCheck({ status: 'idle' }); document.getElementById('brain-add-url')?.focus(); }} />
        <p id="brain-add-url-help" class="faint small">owner/name on GitHub, or the https address for another host. A private repository works when git on this computer is signed in; Cairn checks access first and keeps no password.</p>
        <${Segmented} label="How you use it" value=${form.use} options=${CLONE_USES} onChange=${(v) => { setForm((f) => ({ ...f, use: v, kind: v === 'read' ? 'team' : 'own' })); setCheck({ status: 'idle' }); }} size="sm" />
        <p class="faint small">${form.use === 'edit'
          ? 'A normal git clone in ~/Cairn/brains that you and your agents write to. Cairn keeps it pulled and pushes only when you ask.'
          : 'A pinned copy Cairn never edits or pushes; it updates when you ask.'}</p>` : html`
      <label class="field-label" for="brain-add-path">Folder</label>
      <input id="brain-add-path" class="input code" type="text" value=${form.path} spellcheck="false" autocomplete="off" maxlength="1024"
        placeholder=${examplePath(PLATFORM, mode === 'create' ? 'Documents/life-brain' : 'Documents/team-brain')} onInput=${set('path')} aria-describedby="brain-add-path-help" />
      <p id="brain-add-path-help" class="faint small">${mode === 'create'
        ? 'The full path of an empty folder, or of one to create (its parent must exist). Not inside your main vault.'
        : 'The full path of a brain already on this computer, for example a git clone: a Cairn brain, an Obsidian vault, or a folder of Markdown pages in another format.'}</p>
      ${mode === 'create' ? html`<label class="pack-org small"><input type="checkbox" checked=${form.github} onChange=${set('github')} />
        <span><strong>Back it up to a private GitHub repository</strong>: once the brain is made, Cairn shows the repository it would make in your account and waits for your yes.</span></label>
        ${toGithub ? html`<div class="gh-panel"><${GithubConnect} g=${github} /></div>` : null}` : null}`}

      <details class="brain-add-options">
        <summary>Options <span class="faint small">${mode === 'clone' ? 'branch, short name, privacy, when it opens' : 'privacy, whose it is, when it opens'}</span></summary>
        <div class="stack">
        ${mode === 'clone' ? html`
          <label class="field-label" for="brain-add-ref">${form.use === 'edit' ? 'Branch' : 'Tag, branch or commit'} <span class="faint">(empty: its default branch)</span></label>
          <input id="brain-add-ref" class="input" type="text" value=${form.ref} spellcheck="false" autocomplete="off" maxlength="200"
            placeholder="main" onInput=${set('ref')} />
          ${idField}` : null}
        ${mode !== 'create' ? html`<div class="brain-add-grid">
          <div>
            <label class="field-label" for="brain-add-treat">Until a page says otherwise, treat it as</label>
            <select id="brain-add-treat" class="input" value=${form.treat} onChange=${set('treat')}>
              ${TREAT_AS.map((t) => html`<option value=${t.value}>${t.label}</option>`)}
            </select>
            <p class="faint small">Pages with their own privacy label keep it. Private pages are never read by agents unless you name the brain.</p>
          </div>
          <div>
            <label class="field-label" for="brain-add-format">Format</label>
            <select id="brain-add-format" class="input" value=${form.format} onChange=${set('format')}>
              ${FORMATS.map((f) => html`<option value=${f.value}>${f.label}</option>`)}
            </select>
            <p class="faint small">Another format is still read and searched, read-only, without an index.</p>
          </div>
        </div>` : null}
        <div class="brain-add-grid">
          <div>
            <label class="field-label" for="brain-add-kind">Whose is it</label>
            <select id="brain-add-kind" class="input" value=${form.kind} onChange=${set('kind')}>
              ${Object.entries(BRAIN_KIND).map(([value, k]) => html`<option value=${value}>${k.label}</option>`)}
            </select>
            <p class="faint small">${(BRAIN_KIND[form.kind] || BRAIN_KIND.own).hint}</p>
          </div>
          <div>
            <label class="field-label" for="brain-add-policy">When Cairn opens it</label>
            <select id="brain-add-policy" class="input" value=${form.policy} onChange=${set('policy')}>
              ${Object.entries(BRAIN_POLICY).map(([value, p]) => html`<option value=${value}>${p.label}</option>`)}
            </select>
            <p class="faint small">${(BRAIN_POLICY[form.policy] || BRAIN_POLICY.auto).hint}</p>
          </div>
        </div>
        ${mode === 'create' && !form.github ? html`<label class="pack-org small"><input type="checkbox" checked=${form.git} onChange=${set('git')} />
          <span><strong>Keep it in git</strong>: start a git repository in the new folder, so you can push it to a private repository of yours.</span></label>` : null}
        ${(mode === 'register' && form.format !== 'foreign') || (form.git && !form.github) ? html`
          <label class="field-label" for="brain-add-repo">Private repository address <span class="faint">(optional)</span></label>
          <input id="brain-add-repo" class="input code" type="text" value=${form.repo} spellcheck="false" autocomplete="off" maxlength="1024"
            placeholder="https://github.com/you/life-brain.git" onInput=${set('repo')} aria-describedby="brain-add-repo-help" />
          <p id="brain-add-repo-help" class="faint small">Recorded on the brain so Cairn can tell you where to clone it on another computer. Never put a password in the address.</p>` : null}
        </div>
      </details>
      <button type="submit" hidden></button>
    </form>` : null}
    ${check.status === 'loading' ? html`<p class="small muted" role="status"><${Icon} name="refresh" size=${14} /> Checking the folder…</p>` : null}
    ${check.status === 'error' ? html`<${BrainProblem} error=${check.error} asked=${form.url} />` : null}
    ${ready ? html`<${Preview} p=${check.preview} />` : null}
    ${applyError ? html`<${BrainProblem} error=${applyError} asked=${form.url} />` : null}
  </${Dialog}>`;
}

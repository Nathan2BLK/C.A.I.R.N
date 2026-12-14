// Add a brain to the hub: register a folder that already is a brain (a Cairn brain, an Obsidian vault,
// or a foreign one that does not follow Cairn's format, read-only), clone one from a git repository into
// the Cairn home, or create a new one from a brain template (life, base, work) and register it. The same steps
// as `cairn init --template` and `cairn brain brains add`; the server checks everything and shows a
// preview first, and nothing is written until you confirm.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { action as postAction } from '../lib/api.mjs';
import { useResource } from '../lib/hooks.mjs';
import { BRAIN_KIND, BRAIN_POLICY, brainAddPreview, brainTemplatesModel } from '../lib/model-brain.mjs';
import { Dialog } from './overlay.mjs';
import { Badge } from './badge.mjs';
import { Button, CommandHint, Segmented } from './controls.mjs';
import { Icon } from './icons.mjs';

// GitHub (any git address) first: most brains already live in a repository.
const MODES = [
  { value: 'clone', label: 'From GitHub or git', icon: 'arrowDown' },
  { value: 'create', label: 'A new one from a template', icon: 'plus' },
  { value: 'register', label: 'A folder on this computer', icon: 'note' },
];

const FORMATS = [
  { value: 'auto', label: 'Detect it' },
  { value: 'cairn', label: 'A Cairn brain' },
  { value: 'foreign', label: 'Another format (read-only, limited support)' },
];
const CLASSIFICATIONS = ['confidential', 'internal', 'public'];
const CLONE_USES = [
  { value: 'edit', label: 'My brain: I edit it', icon: 'edit' },
  { value: 'read', label: 'Read only (team, reference)', icon: 'eye' },
];

function Problem({ error }) {
  return html`<div class="state state-error is-compact" role="alert">
    <span class="state-glyph" aria-hidden="true"><${Icon} name="alert" size=${18} /></span>
    <div class="state-text">
      <p class="state-title">${error && error.detail && error.detail.error && error.detail.error.code === 'exists' ? 'Already registered' : 'This brain cannot be added yet'}</p>
      <p class="state-body">${String((error && error.message) || 'Unknown error.').replace(/^Refused: /, '')}</p>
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

  useEffect(() => {
    if (!open) return;
    const m0 = MODES.some((x) => x.value === startMode) ? startMode : 'clone';
    setMode(m0);
    setForm({ id: m0 === 'create' ? 'life' : '', path: '', template: 'life', kind: 'own', policy: m0 === 'create' ? 'confirm' : 'auto', git: false, repo: '', url: startUrl || '', ref: '', use: 'edit', format: 'auto', privacyCeiling: '', classification: '' });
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
      ...f, policy: value === 'create' && f.template === 'life' ? 'confirm' : 'auto', git: false,
      ...(value === 'clone' ? { kind: f.use === 'read' ? 'team' : 'own', id: f.id === 'life' ? '' : f.id } : {}),
    }));
    setCheck({ status: 'idle' });
  };

  const params = () => ({
    id: (form.id || '').trim(),
    ...(mode === 'clone' ? { source: 'git', url: (form.url || '').trim(), ...((form.ref || '').trim() ? { ref: form.ref.trim() } : {}), ...(form.use === 'edit' ? { access: 'write' } : {}) } : { path: (form.path || '').trim() }),
    kind: form.kind || 'own',
    policy: form.policy || 'auto',
    ...(mode === 'create' ? { template: form.template, ...(form.git ? { git: true } : {}) } : {}),
    ...(mode !== 'create' && form.format && form.format !== 'auto' ? { format: form.format } : {}),
    ...(mode !== 'create' && form.privacyCeiling ? { privacyCeiling: form.privacyCeiling } : {}),
    ...(mode !== 'create' && form.format !== 'cairn' && form.classification ? { classification: form.classification } : {}),
    ...(mode !== 'clone' && (form.repo || '').trim() ? { repo: form.repo.trim() } : {}),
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
      onAdded(env.data && env.data.result, env.notes || []);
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
          ${templates.length ? templates.map((t) => html`<option value=${t.id}>${t.title} (${t.id})</option>`) : html`<option value=${form.template}>${form.template}</option>`}
        </select>
        ${chosen ? html`<p class="faint small">${chosen.description}</p>` : null}` : null}

      ${mode !== 'clone' ? idField : null}
      ${mode === 'clone' ? html`
        <label class="field-label" for="brain-add-url">Repository</label>
        <input id="brain-add-url" class="input code" type="text" value=${form.url} spellcheck="false" autocomplete="off" maxlength="1024"
          placeholder="you/life-brain  or  https://github.com/your-team/team-brain" onInput=${set('url')} aria-describedby="brain-add-url-help" />
        <p id="brain-add-url-help" class="faint small">owner/name for GitHub, or the https address for another host. A private repository works when git on this computer is signed in (your git credential manager): Cairn checks access first, never asks for a password or token and keeps none.</p>
        <${Segmented} label="How you use it" value=${form.use} options=${CLONE_USES} onChange=${(v) => { setForm((f) => ({ ...f, use: v, kind: v === 'read' ? 'team' : 'own' })); setCheck({ status: 'idle' }); }} size="sm" />
        <p class="faint small">${form.use === 'edit'
          ? 'A normal git clone in ~/Cairn/brains that you and your agents write to. Cairn keeps it pulled (fast-forward only, never over your changes) and pushes only when you ask, from its Backup tab.'
          : 'Cairn keeps a pinned copy in its home, read-only: it never edits or pushes it, and updates it when you ask (or with "Pull connected brains").'}</p>
        <label class="field-label" for="brain-add-ref">${form.use === 'edit' ? 'Branch' : 'Tag, branch or commit'} <span class="faint">(optional)</span></label>
        <input id="brain-add-ref" class="input" type="text" value=${form.ref} spellcheck="false" autocomplete="off" maxlength="200"
          placeholder="main" onInput=${set('ref')} />
        ${idField}` : html`
      <label class="field-label" for="brain-add-path">Folder</label>
      <input id="brain-add-path" class="input code" type="text" value=${form.path} spellcheck="false" autocomplete="off" maxlength="1024"
        placeholder=${mode === 'create' ? 'C:\\Users\\you\\Documents\\life-brain' : 'C:\\Users\\you\\Documents\\team-brain'} onInput=${set('path')} aria-describedby="brain-add-path-help" />
      <p id="brain-add-path-help" class="faint small">${mode === 'create'
        ? 'The full path of an empty folder, or of one to create (its parent must exist). Not inside your main vault.'
        : 'The full path of a brain already on this computer, for example a git clone: a Cairn brain, an Obsidian vault, or a folder of Markdown pages in another format.'}</p>`}

      ${mode !== 'create' ? html`<div class="brain-add-grid">
        <div>
          <label class="field-label" for="brain-add-format">Format</label>
          <select id="brain-add-format" class="input" value=${form.format} onChange=${set('format')}>
            ${FORMATS.map((f) => html`<option value=${f.value}>${f.label}</option>`)}
          </select>
          <p class="faint small">A brain that does not follow Cairn's format is still read and searched, read-only, with best-effort parsing and no index. Cairn marks it "Not Cairn-native".</p>
        </div>
        <div>
          <label class="field-label" for="brain-add-privacy">Privacy of pages without labels</label>
          <select id="brain-add-privacy" class="input" value=${form.privacyCeiling} onChange=${set('privacyCeiling')}>
            <option value="">Red, until you know (safest)</option>
            <option value="orange">Orange</option>
            <option value="green">Green</option>
          </select>
          <label class="field-label" for="brain-add-classification">Sensitivity of pages without labels</label>
          <select id="brain-add-classification" class="input" value=${form.classification} onChange=${set('classification')}>
            <option value="">Confidential, until you know (safest)</option>
            ${CLASSIFICATIONS.filter((c) => c !== 'confidential').map((c) => html`<option value=${c}>${c[0].toUpperCase()}${c.slice(1)}</option>`)}
          </select>
          <p class="faint small">For a foreign brain only: agents read its pages once they are orange or green and internal or public.</p>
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

      ${mode === 'create' ? html`<label class="pack-org small"><input type="checkbox" checked=${form.git} onChange=${set('git')} />
        <span><strong>Keep it in git</strong>: start a git repository in the new folder, so you can push it to a private repository of yours.</span></label>` : null}
      ${(mode === 'register' && form.format !== 'foreign') || form.git ? html`
        <label class="field-label" for="brain-add-repo">Private repository address <span class="faint">(optional)</span></label>
        <input id="brain-add-repo" class="input code" type="text" value=${form.repo} spellcheck="false" autocomplete="off" maxlength="1024"
          placeholder="https://github.com/you/life-brain.git" onInput=${set('repo')} aria-describedby="brain-add-repo-help" />
        <p id="brain-add-repo-help" class="faint small">Recorded on the brain so Cairn can tell you where to clone it on another computer. Create the repository as private first; never put a password in the address.</p>` : null}
      <button type="submit" hidden></button>
    </form>` : null}
    ${check.status === 'loading' ? html`<p class="small muted" role="status"><${Icon} name="refresh" size=${14} /> Checking the folder…</p>` : null}
    ${check.status === 'error' ? html`<${Problem} error=${check.error} />` : null}
    ${ready ? html`<${Preview} p=${check.preview} />` : null}
    ${applyError ? html`<${Problem} error=${applyError} />` : null}
  </${Dialog}>`;
}

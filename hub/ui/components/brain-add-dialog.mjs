// Add a brain to the hub: register a folder that already is a brain (a Cairn brain or an Obsidian
// vault), or create a new one from a brain template (life, product, base, work) and register it. The same steps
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

const MODES = [
  { value: 'create', label: 'A new brain from a template', icon: 'plus' },
  { value: 'register', label: 'An existing folder', icon: 'brain' },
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
      <p class="small"><strong>Then, to keep it in a private repository</strong> (run these yourself; the hub does not push):</p>
      ${p.next.map((cmd) => html`<${CommandHint} cmd=${cmd} />`)}
    </div>` : null}
  </div>`;
}

/** <BrainAddDialog open onClose onAdded={(result) => …} /> */
export function BrainAddDialog({ open, onClose, onAdded }) {
  const templatesRes = useResource(open ? '/api/brain/templates' : null);
  const templates = templatesRes.env ? brainTemplatesModel(templatesRes.env) : [];
  const [mode, setMode] = useState('create');
  const [form, setForm] = useState({});
  const [check, setCheck] = useState({ status: 'idle' });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setMode('create');
    setForm({ id: 'life', path: '', template: 'life', kind: 'own', policy: 'confirm', git: false, repo: '' });
    setCheck({ status: 'idle' }); setApplying(false); setApplyError(null);
  }, [open]);

  const set = (key) => (e) => {
    const value = e.currentTarget.type === 'checkbox' ? e.currentTarget.checked : e.currentTarget.value;
    setForm((f) => ({ ...f, [key]: value }));
    if (check.status !== 'loading') setCheck({ status: 'idle' });
  };
  const pickMode = (value) => {
    setMode(value);
    setForm((f) => ({ ...f, policy: value === 'create' && f.template === 'life' ? 'confirm' : 'auto', git: false }));
    setCheck({ status: 'idle' });
  };

  const params = () => ({
    id: (form.id || '').trim(),
    path: (form.path || '').trim(),
    kind: form.kind || 'own',
    policy: form.policy || 'auto',
    ...(mode === 'create' ? { template: form.template, ...(form.git ? { git: true } : {}) } : {}),
    ...((form.repo || '').trim() ? { repo: form.repo.trim() } : {}),
  });

  const runCheck = async (e) => {
    if (e) e.preventDefault();
    const asked = params();
    if (!asked.id || !asked.path) { setCheck({ status: 'error', error: { message: 'Give the brain a short name and the full path of its folder first.' } }); return; }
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
          : html`<${Button} variant="primary" icon="plus" busy=${applying} onClick=${apply}>${mode === 'create' ? 'Create and add' : 'Add the brain'}</${Button}>`}
      </div>`}>
    ${open ? html`<form class="pack-source-form brain-add-form" onSubmit=${runCheck} noValidate>
      <${Segmented} label="What to add" value=${mode} options=${MODES} onChange=${pickMode} />

      ${mode === 'create' ? html`
        <label class="field-label" for="brain-add-template">Template</label>
        <select id="brain-add-template" class="input" value=${form.template} onChange=${(e) => { set('template')(e); const t = e.currentTarget.value; setForm((f) => ({ ...f, template: t, policy: t === 'life' ? 'confirm' : f.policy })); }}>
          ${templates.length ? templates.map((t) => html`<option value=${t.id}>${t.title} (${t.id})</option>`) : html`<option value=${form.template}>${form.template}</option>`}
        </select>
        ${chosen ? html`<p class="faint small">${chosen.description}</p>` : null}` : null}

      <label class="field-label" for="brain-add-id">Short name</label>
      <input id="brain-add-id" class="input brain-id-input" type="text" value=${form.id} spellcheck="false" autocomplete="off" maxlength="64"
        placeholder="life" onInput=${set('id')} aria-describedby="brain-add-id-help" />
      <p id="brain-add-id-help" class="faint small">How you and your agents name it: letters, numbers, dots, dashes (life, finance, team-docs).</p>

      <label class="field-label" for="brain-add-path">Folder</label>
      <input id="brain-add-path" class="input" type="text" value=${form.path} spellcheck="false" autocomplete="off" maxlength="1024"
        placeholder=${mode === 'create' ? 'C:\\Users\\you\\Documents\\life-brain' : 'C:\\Users\\you\\Documents\\team-brain'} onInput=${set('path')} aria-describedby="brain-add-path-help" />
      <p id="brain-add-path-help" class="faint small">${mode === 'create'
        ? 'The full path of an empty folder, or of one to create (its parent must exist). Not inside your main vault.'
        : 'The full path of a Cairn brain or an Obsidian vault already on this computer, for example a git clone.'}</p>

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
      ${mode === 'register' || form.git ? html`
        <label class="field-label" for="brain-add-repo">Private repository address <span class="faint">(optional)</span></label>
        <input id="brain-add-repo" class="input" type="text" value=${form.repo} spellcheck="false" autocomplete="off" maxlength="1024"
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

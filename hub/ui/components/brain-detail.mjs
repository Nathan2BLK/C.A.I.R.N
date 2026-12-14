// One brain's page (#/brain/<id>?tab=…): what it is, its notes, its settings, its backup and its health,
// one tab each, with a plain explanation on every tab. Reads GET /api/brain/brains; every change goes
// through a preview (brain-use, brain-settings, brain-sync, brain-remove).
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { BRAIN_POLICY, BRAIN_TABS, PRIVACY_WORD, brainsModel, healthModel, settingsChanges, settingsForm } from '../lib/model-brain.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { Badge } from './badge.mjs';
import { Button, CommandHint } from './controls.mjs';
import { BrainHealthDetails } from './brain-health.mjs';
import { BrainSync, startSync, Zones } from './brain-switcher.mjs';
import { Card } from './card.mjs';
import { Icon } from './icons.mjs';
import { PageHeader } from './page.mjs';
import { ErrorState, Skeleton } from './states.mjs';
import { Term } from './term.mjs';

const enc = encodeURIComponent;
const tabHref = (id, tab) => `#/brain/${enc(id)}${tab && tab !== 'overview' ? `?tab=${tab}` : ''}`;

function readHere(b) {
  confirmAction({
    action: 'brain-use', params: { id: b.id },
    title: b.own ? 'Show your main vault’s notes' : `Show the notes of ${b.id}`,
    verb: 'Show its notes', tone: 'primary', invalidates: ['/api/brain/'],
  });
}

function Overview({ b }) {
  const policy = b.own ? 'Read first, for every question, with every note it holds.' : `${b.policyLabel}. ${(BRAIN_POLICY[b.policy] || BRAIN_POLICY.auto).hint}`;
  return html`<div class="brain-tab-grid">
    <${Card} id="brain-about" title="What it holds">
      ${b.scope ? html`<p>${b.scope}</p>` : html`<p class="muted">No description yet. Write one in <a href=${tabHref(b.id, 'settings')}>Settings</a>: Cairn reads it to know when this brain can answer.</p>`}
      ${b.zones.length ? html`<h3 class="bn-sub-head"><${Term} id="zone">Zones</${Term}></h3><${Zones} zones=${b.zones} />` : null}
      ${b.card && b.card.topics.length ? html`<p class="small muted">Topics: ${b.card.topics.join(', ')}</p>` : null}
      ${b.filesText ? html`<p class="small faint">${b.filesText}.</p>` : null}
    </${Card}>
    <${Card} id="brain-how" title="How Cairn uses it">
      <dl class="brain-card-facts small">
        <dt><${Term} id="policy">Opened</${Term}></dt><dd>${policy}</dd>
        <dt><${Term} id="privacy">Privacy</${Term}></dt><dd>Up to ${PRIVACY_WORD[b.privacyCeiling] || b.privacyCeiling}${b.privacyCeiling === 'red' ? ': an agent opens it only when you name it.' : '.'}</dd>
        <dt>Access</dt><dd>${b.access === 'write' ? 'Agents may write notes here.' : 'Read only: agents never write here.'}</dd>
        <dt>Encryption</dt><dd>${b.encryption === 'none' ? 'None' : b.encryption}</dd>
        ${b.facts.filter((f) => f.label !== 'Opened').map((f) => html`<dt>${f.label}</dt><dd title=${f.hint || ''}>${f.code ? html`<code>${f.value}</code>` : f.value}</dd>`)}
      </dl>
    </${Card}>
  </div>`;
}

function Field({ label, hint, children, id }) {
  return html`<label class="field" for=${id}>
    <span class="field-label">${label}</span>
    ${children}
    ${hint ? html`<span class="field-hint small faint">${hint}</span>` : null}
  </label>`;
}

function Select({ id, value, options, onChange, disabled }) {
  return html`<select id=${id} class="input" value=${value} disabled=${disabled} onChange=${(e) => onChange(e.currentTarget.value)}>
    ${options.map((o) => html`<option value=${o.value} selected=${o.value === value}>${o.label}</option>`)}
  </select>`;
}

function Settings({ b }) {
  const form = settingsForm(b);
  const [v, setV] = useState(form.values);
  useEffect(() => setV(settingsForm(b).values), [b.id, JSON.stringify(form.values)]);
  const set = (key) => (value) => setV({ ...v, [key]: value });
  const changes = settingsChanges(form, v);
  const dirty = Object.keys(changes).length > 0;
  const save = () => confirmAction({ action: 'brain-settings', params: { id: b.id, ...changes }, title: `Change the settings of ${b.own ? 'your main vault' : b.id}`, verb: 'Save', tone: 'primary', invalidates: ['/api/brain/'] });
  const id = (k) => `bs-${b.id}-${k}`;
  return html`<div class="brain-tab-grid">
    <${Card} id="brain-card-edit" title="What it holds (its card)">
      <p class="small muted">Cairn compares a question with these words to decide whether to open this brain. ${form.cardWhere}</p>
      <${Field} id=${id('scope')} label="In one or two sentences" hint="For example: my health, my car, the house and family paperwork.">
        <textarea id=${id('scope')} class="input" rows="3" maxlength="400" value=${v.scope} onInput=${(e) => set('scope')(e.currentTarget.value)}></textarea>
      </${Field}>
      <${Field} id=${id('topics')} label="Topics" hint="Comma-separated.">
        <input id=${id('topics')} class="input" value=${v.topics} onInput=${(e) => set('topics')(e.currentTarget.value)} />
      </${Field}>
      <${Field} id=${id('vocabulary')} label="Words that point to it" hint="Words a question about this brain would use, in every language you write in (car, voiture, insurance, assurance…).">
        <textarea id=${id('vocabulary')} class="input" rows="3" value=${v.vocabulary} onInput=${(e) => set('vocabulary')(e.currentTarget.value)}></textarea>
      </${Field}>
      <${Field} id=${id('languages')} label="Languages" hint="Codes such as fr, en.">
        <input id=${id('languages')} class="input" value=${v.languages} onInput=${(e) => set('languages')(e.currentTarget.value)} />
      </${Field}>
    </${Card}>
    <${Card} id="brain-rules" title="How Cairn treats it">
      ${form.registry ? html`<${Field} id=${id('policy')} label="When it opens" hint=${(BRAIN_POLICY[v.policy] || BRAIN_POLICY.auto).hint}>
        <${Select} id=${id('policy')} value=${v.policy} onChange=${set('policy')} options=${Object.entries(BRAIN_POLICY).map(([value, p]) => ({ value, label: p.label }))} />
      </${Field}>` : html`<p class="small muted">Your main vault is always read first; its opening rule cannot change.</p>`}
      <${Field} id=${id('privacy')} label="Most private note it may hold" hint="Red: an agent opens it only when you name it, and a push refuses red notes unless the brain is encrypted.">
        <${Select} id=${id('privacy')} value=${v.privacyCeiling} onChange=${set('privacyCeiling')} options=${['green', 'orange', 'red'].map((value) => ({ value, label: PRIVACY_WORD[value] }))} />
      </${Field}>
      <${Field} id=${id('encryption')} label="Encryption" hint="Say how its remote copy is encrypted, if it is. Cairn does not encrypt by itself.">
        <${Select} id=${id('encryption')} value=${v.encryption} onChange=${set('encryption')} options=${['none', 'git-crypt', 'sops', 'age', 'other'].map((value) => ({ value, label: value === 'none' ? 'None' : value }))} />
      </${Field}>
      ${form.registry ? html`<${Field} id=${id('access')} label="Agents may" hint=${form.accessLocked ? 'This brain is read-only in Cairn.' : 'Write lets agents add notes here (the brain keeper).'}>
        <${Select} id=${id('access')} value=${v.access} onChange=${set('access')} disabled=${form.accessLocked} options=${[{ value: 'read', label: 'Read only' }, { value: 'write', label: 'Read and write' }]} />
      </${Field}>` : null}
      <div class="brain-settings-actions">
        <${Button} variant="primary" disabled=${!dirty} onClick=${save}>Save…</${Button}>
        <${Button} variant="ghost" disabled=${!dirty} onClick=${() => setV(form.values)}>Undo changes</${Button}>
        ${dirty ? html`<span class="small muted">${Object.keys(changes).length} change${Object.keys(changes).length === 1 ? '' : 's'} not saved</span>` : null}
      </div>
    </${Card}>
    ${!b.own ? html`<${Card} id="brain-remove" title="Remove from Cairn">
      <p class="small muted">Cairn forgets this brain; its folder and notes stay where they are. Add it again at any time.</p>
      <${Button} variant="ghost" icon="minus" onClick=${() => confirmAction({ action: 'brain-remove', params: { id: b.id }, title: `Remove ${b.id} from your brains`, verb: 'Remove', tone: 'danger', invalidates: ['/api/brain/'] })}>Remove…</${Button}>
    </${Card}>` : null}
  </div>`;
}

function Backup({ b, reload }) {
  const s = b.sync;
  return html`<div class="brain-tab-grid">
    <${Card} id="brain-backup" title="Backup">
      <p class="small muted">A brain kept in git is safe once its notes are pushed to its remote. Cairn reads the state on this computer; it reaches the remote only when you ask (check, pull or push) and never pushes on its own.</p>
      ${s ? html`<${BrainSync} b=${b} onSync=${(brain, op) => startSync(brain, op, reload)} />` : html`<p class="muted">${b.reachable ? 'This brain is not a folder on this computer.' : 'This brain is not on this computer.'}</p>`}
    </${Card}>
    <${Card} id="brain-backup-checks" title="Checked before every push">
      <ul class="brain-checks small">
        <li><${Icon} name="shield" size=${14} /> Lines that look like a password, a key or a token (named by file and line, never shown).</li>
        <li><${Icon} name="shield" size=${14} /> Key, certificate and <code>.env</code> files.</li>
        <li><${Icon} name="shield" size=${14} /> Privacy-red notes, unless the brain is encrypted.</li>
        <li><${Icon} name="shield" size=${14} /> Commits made earlier and not pushed yet; on a first push, every file.</li>
      </ul>
      <p class="small faint">One finding stops the push before anything is committed. Same in a terminal: <${CommandHint} cmd=${b.own ? 'cairn brain sync --push' : `cairn brain sync --brain ${b.id} --push`} /></p>
    </${Card}>
  </div>`;
}

function Health({ b }) {
  const res = useResource(b.active ? '/api/brain/health' : null);
  const h = res && res.env ? healthModel(res.env) : null;
  return html`<div class="brain-tab-stack">
    <${Card} id="brain-reach" title="Can Cairn read it?">
      ${b.problem ? html`<p class="preview-blocked small" role="note"><${Icon} name="alert" size=${14} /><span>${b.problem.text}${b.problem.fix ? html`. <strong>Fix:</strong> ${b.problem.fix}` : null}</span></p>`
        : html`<p class="small"><${Badge} tone="ok">Ready</${Badge}> Cairn can read this brain on this computer.</p>`}
      ${b.noCard ? html`<p class="small muted">No card: Cairn opens it only when you name it. Describe it in <a href=${tabHref(b.id, 'settings')}>Settings</a>.</p>` : null}
      ${b.cardProblems.length ? html`<p class="small muted">Card problems: ${b.cardProblems.join('; ')}</p>` : null}
    </${Card}>
    <${Card} id="brain-notes-health" title="Its notes">
      ${!b.active ? html`<p class="small muted">Notes are checked for the brain shown in Notes. <button type="button" class="link-button" onClick=${() => readHere(b)}>Show this brain’s notes</button> to check them here.</p>`
        : !h ? html`<${Skeleton} lines=${4} />` : html`<${BrainHealthDetails} h=${h} hidden=${h.hidden || 0} showRestricted=${false} />`}
      <p class="small faint">Same in a terminal: <${CommandHint} cmd="cairn brain doctor" /></p>
    </${Card}>
  </div>`;
}

/** <BrainDetail id tab notes /> id null = the brain whose notes are shown; notes() renders the Notes tab. */
export function BrainDetail({ id, tab, notes }) {
  const res = useResource('/api/brain/brains');
  const m = res.env ? brainsModel(res.env) : null;
  const activeId = m ? (m.brains.find((x) => x.active) || {}).id : null;
  const wanted = id || activeId;
  const b = m ? m.brains.find((x) => x.id === wanted) : null;
  const current = BRAIN_TABS.some((t) => t.id === tab) ? tab : 'overview';
  useEffect(() => { document.title = `${b ? b.title : 'Brain'} · Cairn`; }, [b && b.title]);

  if (res.status === 'loading' && !res.env) return html`<div class="page"><${Skeleton} lines=${6} /></div>`;
  if (!m) return html`<div class="page"><${ErrorState} error=${res.error} onRetry=${res.reload} what="this brain" /></div>`;
  if (!b) {
    return html`<div class="page">
      <p><a href="#/brain" class="small"><${Icon} name="arrowLeft" size=${12} /> All brains</a></p>
      <${ErrorState} error=${{ message: `No brain named ${wanted}. It may have been removed.` }} what="this brain" />
    </div>`;
  }
  return html`<div class="page page-brain-detail">
    <p class="brain-back"><a href="#/brain" class="small"><${Icon} name="arrowLeft" size=${12} /> All brains</a></p>
    <${PageHeader} title=${b.title} lede=${b.scope || (b.own ? 'Your main vault: Cairn reads it first.' : 'No description yet.')}
      actions=${html`<div class="brain-card-badges">${b.badges.map((x) => html`<${Badge} tone=${x.tone} title=${x.title}>${x.text}</${Badge}>`)}</div>`} />
    <nav class="brain-tabs" role="tablist" aria-label=${`${b.title}: sections`}>
      ${BRAIN_TABS.map((t) => html`<a role="tab" class=${`brain-tab ${t.id === current ? 'is-current' : ''}`} aria-selected=${String(t.id === current)} href=${tabHref(b.id, t.id)}>
        <${Icon} name=${t.icon} size=${14} /> ${t.label}${t.id === 'backup' && b.sync && ['changes', 'ahead', 'diverged', 'no-upstream'].includes(b.sync.summary) ? html` <span class="brain-tab-dot" aria-label="needs a look"></span>` : null}
      </a>`)}
    </nav>
    <div class="brain-tab-panel" role="tabpanel">
      ${current === 'overview' ? html`<${Overview} b=${b} />` : null}
      ${current === 'notes' ? (b.active ? notes() : html`<${Card} id="brain-notes-other" title="Notes">
        <p class="muted">Cairn shows one brain’s notes at a time; ${activeId === 'own' ? 'your main vault' : activeId} is shown now.</p>
        ${b.canRead ? html`<${Button} variant="primary" icon="eye" onClick=${() => readHere(b)}>Show the notes of ${b.own ? 'your main vault' : b.id}…</${Button}>` : html`<p class="small muted">${b.reachable ? 'This brain cannot be read here.' : 'This brain is not on this computer.'}</p>`}
      </${Card}>`) : null}
      ${current === 'settings' ? html`<${Settings} b=${b} />` : null}
      ${current === 'backup' ? html`<${Backup} b=${b} reload=${res.reload} />` : null}
      ${current === 'health' ? html`<${Health} b=${b} />` : null}
    </div>
  </div>`;
}

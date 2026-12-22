// Your brains: every brain the hub knows (the main vault first, then the ones registered with
// "Add a brain…" or `cairn brain brains add`), each with its card: what it holds, its zones and how
// many files each has, where it lives, how private it may be and when Cairn opens it. From here you
// read one (switch the Brain screen to it), add one, or remove one from the list (its folder stays).
// Reads GET /api/brain/brains; every change goes through a preview (brain-use, brain-add, brain-remove).
import { html, useState } from '../vendor/preact-htm.mjs';
import { invalidate, useResource } from '../lib/hooks.mjs';
import { brainsModel, cardIssue } from '../lib/model-brain.mjs';
import { action } from '../lib/api.mjs';
import { confirmAction, handleApplied } from '../lib/ui.mjs';
import { Button, CommandHint } from './controls.mjs';
import { Badge } from './badge.mjs';
import { ErrorState } from './states.mjs';
import { Icon } from './icons.mjs';
import { BrainAddDialog } from './brain-add-dialog.mjs';
import { toast } from './toast.mjs';

export function Zones({ zones }) {
  return html`<ul class="brain-zones" aria-label="Zones">
    ${zones.map((z) => html`<li class="brain-zone" title=${z.purpose}>
      <span class="brain-zone-title">${z.title}</span>
      ${z.files !== null ? html`<span class="num faint">${z.files}</span>` : null}
      ${z.privacy ? html`<${Badge} tone=${z.privacyTone} icon=${null}>${z.privacy}</${Badge}>` : null}
    </li>`)}
  </ul>`;
}

// The brain's backup: where it is saved, what is not saved yet, and Commit and push / Pull / Check.
export function BrainSync({ b, onSync }) {
  const m = b.sync;
  const [open, setOpen] = useState(false);
  if (!m) return null;
  return html`<section class="brain-sync" aria-label=${`Backup of ${b.title}`}>
    <div class="brain-sync-head">
      <span class="brain-sync-title small"><${Icon} name="route" size=${14} /> Backup</span>
      <${Badge} tone=${m.tone}>${m.label}</${Badge}>
      <span class="small muted">${m.text}</span>
    </div>
    ${m.versioned ? html`<dl class="brain-card-facts small">
      ${m.repository ? html`<dt>Repository</dt><dd>${m.repository.name}</dd>` : null}
      ${m.remote ? html`<dt>Remote</dt><dd><code>${m.remote}</code></dd>` : null}
      ${m.branch ? html`<dt>Branch</dt><dd><code>${m.branch}</code>${m.upstream ? html` <span class="faint">→ ${m.upstream}</span>` : null}</dd>` : null}
      ${m.lastSaved ? html`<dt>On the remote</dt><dd title=${m.lastSaved.date}>${m.lastSaved.subject} <span class="faint">(${m.lastSaved.when})</span></dd>` : null}
      ${m.canCheck ? html`<dt>Last checked</dt><dd>${m.checked}</dd>` : null}
    </dl>` : null}
    ${m.changes.length ? html`<button type="button" class="brain-card-more small" aria-expanded=${String(open)} onClick=${() => setOpen(!open)}>
      <${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${12} /> ${open ? 'Hide the files' : `Show the ${m.changes.length + m.more} file${m.changes.length + m.more === 1 ? '' : 's'} not saved`}
    </button>` : null}
    ${open ? html`<ul class="brain-sync-files small">
      ${m.changes.map((c) => html`<li class=${`is-${c.op}`}><span class="brain-sync-op">${c.word}</span><code>${c.path}</code></li>`)}
      ${m.more ? html`<li class="faint">and ${m.more} more</li>` : null}
    </ul>` : null}
    ${m.unpushed.length ? html`<p class="small muted">Commits not pushed: ${m.unpushed.slice(0, 3).map((c) => c.subject).join('; ')}${m.unpushed.length > 3 ? ' …' : ''}</p>` : null}
    ${m.repository ? html`<p class="small faint">${m.repository.text}</p>` : m.pushRefusal && m.isRepo ? html`<p class="small faint">${m.pushRefusal}.</p>` : null}
    ${!m.versioned ? html`<p class="small faint">To back it up: <code>git init</code> in its folder, then add a private remote. Cairn never pushes on its own.</p>` : null}
    <div class="brain-sync-actions">
      ${m.canPush ? html`<${Button} size="sm" variant="primary" icon="arrowUp" onClick=${() => onSync(b, 'push')}>Commit and push…</${Button}>` : null}
      ${m.canPull ? html`<${Button} size="sm" variant="secondary" icon="arrowDown" onClick=${() => onSync(b, 'pull')}>Pull…</${Button}>` : null}
      ${m.canCheck ? html`<${Button} size="sm" variant="ghost" icon="refresh" onClick=${() => onSync(b, 'fetch')}>Check the remote</${Button}>` : null}
    </div>
  </section>`;
}

function BrainCard({ b, onRead, onRemove, onSync }) {
  const [open, setOpen] = useState(false);
  return html`<li class=${`brain-card ${b.active ? 'is-active' : ''}`}>
    <div class="brain-card-head">
      <div class="brain-card-title">
        <${Icon} name="brain" size=${16} />
        <strong class="brain-card-name">${b.title}</strong>
        ${b.subtitle ? html`<span class="faint small">${b.subtitle}</span>` : null}
        ${b.active ? html`<${Badge} tone="accent" icon="eye">Shown on this screen</${Badge}>` : null}
      </div>
      <div class="brain-card-actions">
        ${b.canRead ? html`<${Button} size="sm" variant="secondary" icon="eye" onClick=${() => onRead(b)}>Read this brain</${Button}>` : null}
        ${b.canRemove ? html`<${Button} size="sm" variant="ghost" icon="minus" onClick=${() => onRemove(b)}>Remove…</${Button}>` : null}
      </div>
    </div>
    <div class="brain-card-badges">${b.badges.map((x) => html`<${Badge} tone=${x.tone} title=${x.title}>${x.text}</${Badge}>`)}
      ${b.filesText ? html`<span class="faint small">${b.filesText}</span>` : null}</div>
    ${b.scope ? html`<p class="brain-card-scope small">${b.scope}</p>` : null}
    ${b.noCard ? html`<p class="small muted">No card yet: Cairn opens this brain only when you name it or read it here. <code>cairn brain card${b.own ? '' : ` --brain ${b.id}`} --suggest</code> proposes one.</p>` : null}
    ${b.problem ? html`<p class="preview-blocked small" role="note"><${Icon} name="alert" size=${14} /><span>${b.problem.text}${b.problem.fix ? html`. <strong>Fix:</strong> ${b.problem.fix}` : null}</span></p>` : null}
    ${b.zones.length ? html`<${Zones} zones=${b.zones} />` : null}
    <${BrainSync} b=${b} onSync=${onSync} />
    ${b.topics.length ? html`<p class="small muted">Topics: ${b.topics.join(', ')}</p>` : null}
    <button type="button" class="brain-card-more small" aria-expanded=${String(open)} onClick=${() => setOpen(!open)}>
      <${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${12} /> ${open ? 'Fewer details' : 'Details'}
    </button>
    ${open ? html`<dl class="brain-card-facts small">
      ${b.facts.map((f) => html`<dt>${f.label}</dt><dd title=${f.hint || ''}>${f.code ? html`<code>${f.value}</code>` : f.value}</dd>`)}
      ${b.cardProblems.length ? html`<dt>Card problems</dt><dd>${cardIssue(b).text}</dd>` : null}
    </dl>` : null}
  </li>`;
}

/** Start a backup step for a brain: fetch runs at once, push and pull open their preview first. */
export function startSync(brain, op, onDone) {
  if (op === 'fetch') {
    return action('brain-sync', { id: brain.id, op })
      .then((env) => { const shown = handleApplied('brain-sync', env.data, { invalidates: ['/api/brain/'] }); if (onDone) onDone(); return shown; })
      .catch((err) => toast({ tone: 'error', title: `Could not check ${brain.id} with its remote`, body: err.message, timeout: 9000 }));
  }
  return confirmAction({
    action: 'brain-sync',
    params: { id: brain.id, op },
    title: op === 'push' ? `Save ${brain.own ? 'your main vault' : brain.id} to its remote` : `Pull ${brain.own ? 'your main vault' : brain.id}`,
    verb: op === 'push' ? 'Commit and push' : 'Pull',
    tone: 'primary',
    ...(op === 'push' ? { reason: { label: 'Commit message', required: false, placeholder: 'What changed (a default message is used when empty)' } } : {}),
    invalidates: ['/api/brain/'],
  });
}

/** <BrainSwitcher /> the list of brains with Read, Remove and Add (lives in the Brain screen's drawer). */
export function BrainSwitcher() {
  const res = useResource('/api/brain/brains');
  const [adding, setAdding] = useState(false);

  if (res.status === 'loading' && !res.env) return html`<p class="muted small">Loading brains…</p>`;
  if (!res.env) return html`<${ErrorState} compact error=${res.error} onRetry=${res.reload} what="the brains list" />`;

  const m = brainsModel(res.env);
  const read = (brain) => {
    return confirmAction({
      action: 'brain-use',
      params: { id: brain.id },
      title: brain.own ? 'Read your main vault' : `Read the ${brain.id} brain`,
      verb: 'Read it',
      tone: 'primary',
      invalidates: ['/api/brain/'],
    });
  };
  const remove = (brain) => confirmAction({
    action: 'brain-remove',
    params: { id: brain.id },
    title: `Remove ${brain.id} from your brains`,
    verb: 'Remove',
    tone: 'danger',
    invalidates: ['/api/brain/'],
  });

  const sync = (brain, op) => startSync(brain, op, () => res.reload());

  return html`<div class="brain-manager">
    <div class="brain-manager-head">
      <p class="small muted">${m.others === 0
        ? 'Only your main vault so far. Add a brain for another part of your life or work (a life brain, a finance brain, a team brain): Cairn picks the right one from each brain’s card.'
        : 'Cairn picks which brain to open from each card. Read one here to browse and search it on this screen.'}</p>
      <${Button} variant="primary" icon="plus" onClick=${() => setAdding(true)}>Add a brain…</${Button}>
    </div>
    <ul class="brain-cards" aria-label="Your brains">
      ${m.brains.map((b) => html`<${BrainCard} key=${b.id} b=${b} onRead=${read} onRemove=${remove} onSync=${sync} />`)}
    </ul>
    <p class="faint small">Same list in a terminal: <${CommandHint} cmd="cairn brain doctor" /></p>
    <${BrainAddDialog} open=${adding} onClose=${() => setAdding(false)} onAdded=${(result, notes) => {
      setAdding(false);
      invalidate('/api/brain/');
      res.reload();
      toast({ tone: 'ok', title: `${result && result.created ? 'Created and added' : 'Added'} ${result ? result.id : 'the brain'}`,
        body: notes.length ? notes.join(' ') : 'It is in the list. Use “Read this brain” to browse it here.' });
    }} />
  </div>`;
}

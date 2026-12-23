// One brain's page (#/brain/<id>?tab=…). A head with the brain's cairn and its readouts (notes, backup,
// privacy, when it opens), then six tabs: Overview (the strata of its zones, recent notes, a search that
// jumps to Notes), Notes (search with a reading pane), Settings (its card and its rules, as a form),
// Backup (this computer and its remote, side by side, with push and pull) and Health (waymarks).
// Map (the brain explorer, components/brain-map.mjs) reads any readable brain without switching.
// Reads GET /api/brain/brains (+ /context and /health for the brain whose notes are shown); every change
// goes through a preview (brain-use, brain-settings, brain-sync, brain-remove).
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { action } from '../lib/api.mjs';
import { invalidate, useResource } from '../lib/hooks.mjs';
import {
  BRAIN_KIND, BRAIN_POLICY, BRAIN_TABS, PRIVACY_WORD, brainsModel, cardIssue, characterModel, contextModel, healthModel, settingsChanges, settingsForm, strataModel, strataSummary, timelineModel,
} from '../lib/model-brain.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { fmtInt, relDay } from '../lib/format.mjs';
import { Button, CommandHint, Segmented, Switch } from './controls.mjs';
import { BrainHealthDetails, rebuildIndex } from './brain-health.mjs';
import { BrainMap } from './brain-map.mjs';
import { useFeature } from '../lib/features.mjs';
import { startSync } from './brain-switcher.mjs';
import { BrainCairn, makeMain, RepoGlyph } from './brains-home.mjs';
import { Icon, Waymark } from './icons.mjs';
import { EmptyState, ErrorState, Skeleton } from './states.mjs';
import { Term } from './term.mjs';
import { toast } from './toast.mjs';

const enc = encodeURIComponent;
const tabHref = (id, tab, extra = '') => `#/brain/${enc(id)}${tab && tab !== 'overview' ? `?tab=${tab}${extra}` : ''}`;

function readHere(b) {
  return confirmAction({
    action: 'brain-use', params: { id: b.id },
    title: b.own ? 'Show your main vault’s notes' : `Show the notes of ${b.displayName}`,
    verb: 'Show its notes', tone: 'primary', invalidates: ['/api/brain/'],
  });
}

/** The strata: one rock layer per zone (or note type), thickness by notes, labels inside. */
function Strata({ strata }) {
  const W = 700;
  const total = strata.bands.length;
  const minH = 34; // B5: a thin layer still holds its label clear of the coloured edge
  const room = Math.max(total * minH, 300);
  const hs = strata.bands.map((b) => Math.max(minH, b.share * room));
  const H = hs.reduce((a, h) => a + h + 2, 0);
  let y = 0;
  const note = strataSummary(strata).note;
  return html`<svg class="strata" viewBox=${`0 0 ${W} ${H}`} role="img" aria-label=${`Notes per ${strata.source === 'types' ? 'note type' : strata.source === 'folders' ? 'folder' : 'zone'}: ${strata.bands.map((b) => `${b.label} ${b.count}`).join(', ')}${note ? `. ${note}` : ''}`}>
    ${strata.bands.map((b, i) => {
      const h = hs[i];
      const top = y;
      y += h + 2;
      const lean = (i % 2 ? -1 : 1) * 3;
      return html`<g class=${`strata-layer series-${b.series} settle-in`} data-k=${String(Math.min(7, i))}>
        <path class="strata-fill" d=${`M0 ${top + lean} L${W} ${top} L${W} ${top + h} L0 ${top + h + (i === total - 1 ? 0 : lean)}Z`} />
        <path class="strata-edge" d=${`M0 ${top + lean} L${W} ${top}`} />
        <text class="strata-label" x="14" y=${top + h / 2 + 7}>${b.label}${b.privacy ? html`<tspan class=${`strata-priv is-${b.privacy}`} dx="8">●</tspan>` : null}</text>
        <text class="strata-count" x=${W - 14} y=${top + h / 2 + 7} text-anchor="end">${fmtInt(b.count)}</text>
      </g>`;
    })}
  </svg>`;
}

function Overview({ b, ctx }) {
  const strata = strataModel(b, ctx ? ctx.counts : null);
  const [q, setQ] = useState('');
  const go = (e) => { e.preventDefault(); location.hash = `/brain/${enc(b.id)}?tab=notes${q.trim() ? `&q=${enc(q.trim())}` : ''}`; };
  return html`<div class="brain-ov">
    <section class="brain-ov-strata" aria-labelledby="brain-ov-strata-h">
      <h2 id="brain-ov-strata-h" class="brain-h2">What it holds</h2>
      ${strata.bands.length ? html`
        <p class="small muted">${strata.source === 'types' ? 'No zones on its card yet, so its notes are layered by type.' : strata.source === 'folders' ? 'No zones on its card yet, so its notes are layered by folder. Describe its zones in Settings, or ask your agent to (cairn brain card --suggest).' : html`One layer per <${Term} id="zone">zone</${Term}>, as thick as its notes.`}</p>
        <${Strata} strata=${strata} />`
        : html`<div class="brain-ov-empty sunk"><p class="small muted">${b.active ? 'No notes counted yet. The brain keeper writes notes as you work.' : 'Its zones are not described on its card. Show its notes to see them by type.'}</p>
          ${b.canRead ? html`<${Button} size="sm" icon="eye" onClick=${() => readHere(b)}>Show its notes…</${Button}>` : null}</div>`}
      ${b.card && b.card.topics.length ? html`<p class="small brain-ov-topics"><span class="faint">Topics</span> ${b.card.topics.map((t) => html`<span class="tag">${t}</span>`)}</p>` : null}
    </section>
    <section class="brain-ov-side">
      <form class="brain-ov-search" role="search" onSubmit=${go}>
        <${Icon} name="search" size=${18} />
        <label class="sr-only" for="brain-ov-q">Search this brain</label>
        <input id="brain-ov-q" type="search" placeholder=${`Search ${b.displayName}…`} value=${q} onInput=${(e) => setQ(e.currentTarget.value)} autocomplete="off" spellcheck="false" />
      </form>
      <h2 class="brain-h2">Recently changed</h2>
      ${!b.active ? html`<p class="small muted">Cairn reads one brain’s notes at a time.${b.canRead ? html` <button type="button" class="link-button" onClick=${() => readHere(b)}>Show the notes of ${b.displayName}</button> to list them here.` : ''}</p>`
        : !ctx ? html`<${Skeleton} lines=${5} />`
          : ctx.recent.length ? html`<ol class="brain-ov-recent">${ctx.recent.slice(0, 7).map((n, i) => html`<li class="fade-in" data-k=${String(Math.min(7, i))}>
            <a href=${tabHref(b.id, 'notes', `&note=${enc(n.path)}`)}>
              <span class="brain-ov-recent-title">${n.title}</span>
              <span class="brain-ov-recent-meta small faint"><span class="tag">${n.typeLabel}</span>${n.updated ? relDay(n.updated) : ''}</span>
            </a></li>`)}</ol>`
            : html`<p class="small muted">No notes yet.</p>`}
      <dl class="brain-ov-facts small">
        <dt><${Term} id="policy">Opens</${Term}></dt><dd>${b.own ? 'First, for every question' : b.policyLabel}</dd>
        <dt>Agents</dt><dd>${b.access === 'write' ? 'Read and write' : 'Read only'}</dd>
        ${b.facts.filter((f) => ['Folder', 'Repository', 'Address', 'Pinned at', 'Template', 'Languages'].includes(f.label)).map((f) => html`<dt>${f.label}</dt><dd title=${f.hint || ''}>${f.code ? html`<code class="code">${f.value}</code>` : f.value}</dd>`)}
      </dl>
    </section>
  </div>`;
}

// A brain set to Shared by someone else says so here, and this computer still sends nothing until it is asked to.
function ShareHere() {
  const res = useResource('/api/maintenance');
  const job = res.data?.jobs?.find((entry) => entry.id === 'brains-share');
  const [busy, setBusy] = useState(false);
  if (!job) return null;
  const change = async (enabled) => {
    setBusy(true);
    try {
      await action('maintenance-set', { job: job.id, enabled });
      invalidate('/api/maintenance');
    } catch (error) {
      toast({ tone: 'error', title: 'Not changed', body: error.message, timeout: 9000 });
    }
    setBusy(false);
  };
  return html`<div class="bs-field"><span class="bs-label">On this computer</span><div class="bs-control">
    <${Switch} checked=${Boolean(job.enabled)} disabled=${busy} label="Share team brains from this computer" word=${['Shares by itself', 'Only when I ask']} onChange=${change} />
    <p class="bs-hint">${job.enabled ? html`For every brain shared with a team. How often: <a href="#/scheduled">Scheduled</a>.` : 'This brain is shared, but this computer sends and receives nothing by itself yet.'}</p>
  </div></div>`;
}

function Settings({ b }) {
  const form = settingsForm(b);
  const [v, setV] = useState(form.values);
  useEffect(() => setV(settingsForm(b).values), [b.id, JSON.stringify(form.values)]);
  const set = (key) => (value) => setV({ ...v, [key]: value });
  const changes = settingsChanges(form, v);
  const n = Object.keys(changes).length;
  const save = () => confirmAction({ action: 'brain-settings', params: { id: b.id, ...changes }, title: `Change the settings of ${b.own ? 'your main vault' : b.displayName}`, verb: 'Save', tone: 'primary', invalidates: ['/api/brain/'] });
  const id = (k) => `bs-${b.id}-${k}`;
  const field = (k, label, hint, control) => html`<div class="bs-field">
    <label class="bs-label" for=${id(k)}>${label}</label>
    <div class="bs-control">${control}${hint ? html`<p class="bs-hint">${hint}</p>` : null}</div>
  </div>`;
  return html`<form class="brain-settings" onSubmit=${(e) => { e.preventDefault(); if (n) save(); }}>
    <fieldset class="bs-group">
      <legend class="brain-h2">Its <${Term} id="card">card</${Term}></legend>
      <p class="small muted bs-intro">Cairn compares a question with these words to decide whether to open this brain. ${form.cardWhere}</p>
      ${field('scope', 'What it holds', 'One or two sentences: my health, my car, the house and family paperwork.',
        html`<textarea id=${id('scope')} class="input" rows="3" maxlength="400" value=${v.scope} onInput=${(e) => set('scope')(e.currentTarget.value)}></textarea>`)}
      ${field('topics', 'Topics', 'Separated by commas.', html`<input id=${id('topics')} class="input" value=${v.topics} onInput=${(e) => set('topics')(e.currentTarget.value)} />`)}
      ${field('vocabulary', 'Words that point to it', 'In every language you write in: car, voiture, insurance, assurance…',
        html`<textarea id=${id('vocabulary')} class="input" rows="3" value=${v.vocabulary} onInput=${(e) => set('vocabulary')(e.currentTarget.value)}></textarea>`)}
      ${field('languages', 'Languages', 'Codes such as fr, en.', html`<input id=${id('languages')} class="input code bs-short" value=${v.languages} onInput=${(e) => set('languages')(e.currentTarget.value)} />`)}
    </fieldset>
    <fieldset class="bs-group">
      <legend class="brain-h2">How Cairn treats it</legend>
      ${form.registry ? html`<div class="bs-field"><span class="bs-label">When it opens</span><div class="bs-control">
        <${Segmented} label="When it opens" value=${v.policy} onChange=${set('policy')} options=${[{ value: 'auto', label: 'When a question fits' }, { value: 'confirm', label: 'After I confirm' }, { value: 'explicit', label: 'Only when named' }]} size="sm" />
        <p class="bs-hint">${(BRAIN_POLICY[v.policy] || BRAIN_POLICY.auto).hint}</p></div></div>`
        : html`<div class="bs-field"><span class="bs-label">When it opens</span><div class="bs-control"><p class="small muted">Your main vault is always read first; this rule does not change.</p></div></div>`}
      ${form.registry && !form.kindLocked ? html`<div class="bs-field"><span class="bs-label">Kind</span><div class="bs-control">
        <${Segmented} label="Kind of brain" value=${v.kind} onChange=${set('kind')} size="sm"
          options=${['own', 'team', 'pod', 'provider'].map((value) => ({ value, label: BRAIN_KIND[value].label }))} />
        <p class="bs-hint">${form.unknownKind && v.kind === form.unknownKind ? `“${form.unknownKind}” is not a kind Cairn knows (a pack or an agent wrote it). Pick the one that fits: Yours for a brain you own, Team for one others share with you.` : (BRAIN_KIND[v.kind] || {}).hint || ''}</p></div></div>` : null}
      <div class="bs-field"><span class="bs-label">Most private note</span><div class="bs-control">
        <${Segmented} label="Most private note it may hold" value=${v.privacyCeiling} onChange=${set('privacyCeiling')} size="sm"
          options=${['green', 'orange', 'red'].map((value) => ({ value, label: PRIVACY_WORD[value] }))} />
        <p class="bs-hint">${v.privacyCeiling === 'red' ? 'Red: an agent opens it only when you name it; what a push does with red notes is set below.' : v.privacyCeiling === 'orange' ? 'Orange: personal notes, kept out of shared outputs.' : 'Green: every note may be read and quoted.'}</p>
      </div></div>
      ${field('encryption', 'Encryption', 'How its remote copy is encrypted, if it is. Cairn does not encrypt by itself.',
        html`<select id=${id('encryption')} class="input bs-short" value=${v.encryption} onChange=${(e) => set('encryption')(e.currentTarget.value)}>
          ${['none', 'git-crypt', 'sops', 'age', 'other'].map((value) => html`<option value=${value} selected=${value === v.encryption}>${value === 'none' ? 'None' : value}</option>`)}
        </select>`)}
      <div class="bs-field"><span class="bs-label">Private notes on push</span><div class="bs-control">
        <${Segmented} label="What a push does with private (red) notes" value=${v.privateNotes} onChange=${set('privateNotes')} size="sm"
          options=${[{ value: 'auto', label: 'Private repository only' }, { value: 'local', label: 'Keep on this computer' }, { value: 'block', label: 'Encrypted only' }]} />
        <p class="bs-hint">${v.privateNotes === 'local' ? 'Red notes are never committed: a push sends the rest and leaves them here.'
          : v.privateNotes === 'block' ? 'Strict: red notes leave only encrypted (git-crypt, sops). A push stops on any other.'
            : 'Red notes go only to a repository a stranger cannot read; Cairn checks it anonymously at each push. If it is public or cannot be checked, you choose to keep them here.'}</p>
      </div></div>
      ${form.canShare ? html`<div class="bs-field"><span class="bs-label">Who writes in it</span><div class="bs-control">
        <${Segmented} label="Who writes in this brain" value=${v.collaboration} onChange=${set('collaboration')} size="sm"
          options=${[{ value: 'solo', label: 'Only me' }, { value: 'shared', label: 'Shared with a team' }]} />
        <p class="bs-hint">${v.collaboration === 'shared' ? 'One journal per day and per person. Every hour, Cairn saves your notes under your name, merges those of the others and pushes; the same checks as a push you start can stop it.'
          : 'One journal per day; a push happens only when you ask.'}</p>
      </div></div>` : null}
      ${form.canShare && b.collaboration === 'shared' && v.collaboration === 'shared' ? html`<${ShareHere} />` : null}
      ${form.registry ? html`<div class="bs-field"><span class="bs-label">Agents may write</span><div class="bs-control">
        <${Switch} checked=${v.access === 'write'} disabled=${form.accessLocked} label="Agents may write notes here" word=${['Read and write', 'Read only']} onChange=${(on) => set('access')(on ? 'write' : 'read')} />
        <p class="bs-hint">${form.accessLocked ? 'This brain is read-only in Cairn (a clone or another format).' : 'On: the brain keeper may add notes here.'}</p>
      </div></div>` : null}
    </fieldset>
    <div class=${`bs-bar ${n ? 'is-dirty' : ''}`}>
      <span class="small">${n ? html`<${Waymark} kind="needs" size=${12} /> ${n} ${n === 1 ? 'change' : 'changes'} not saved` : html`<span class="faint">No changes</span>`}</span>
      <${Button} variant="ghost" disabled=${!n} onClick=${() => setV(form.values)}>Undo</${Button}>
      <${Button} type="submit" variant="primary" disabled=${!n}>Save…</${Button}>
    </div>
    ${b.foreign && !b.managed && b.reachable ? html`<div class="bs-remove">
      <div><strong>Adopt it in Cairn’s format</strong><p class="small muted">Writes two small files into its _brain folder; no note is changed. Its notes are then searched, indexed and can be written to; the older ones stay as they are.</p></div>
      <${Button} variant="ghost" icon="plus" onClick=${() => confirmAction({ action: 'brain-adopt', params: { id: b.id }, title: `Adopt ${b.displayName} in Cairn’s format`, verb: 'Adopt it', tone: 'primary', invalidates: ['/api/brain/'] })}>Adopt it…</${Button}>
    </div>` : null}
    ${b.canBeMain ? html`<div class="bs-remove">
      <div><strong>Make it the main vault</strong><p class="small muted">Cairn writes here first and keeps the list of your brains here. Your current main vault stays in the list.</p></div>
      <${Button} variant="ghost" icon="arrowUp" onClick=${() => makeMain(b)}>Make it the main vault…</${Button}>
    </div>` : null}
    ${!b.own ? html`<div class="bs-remove">
      <div><strong>Remove from Cairn</strong><p class="small muted">Cairn forgets this brain; its folder and notes stay where they are.</p></div>
      <${Button} variant="ghost" icon="minus" onClick=${() => confirmAction({ action: 'brain-remove', params: { id: b.id }, title: `Remove ${b.displayName} from your brains`, verb: 'Remove', tone: 'danger', invalidates: ['/api/brain/'] })}>Remove…</${Button}>
    </div>` : null}
  </form>`;
}

function Backup({ b, reload }) {
  const s = b.sync;
  const c = b.character;
  const [open, setOpen] = useState(false);
  if (!s) {
    return html`<div class="brain-backup"><div class="brain-ov-empty sunk"><p class="muted">${b.reachable ? 'This brain is not a folder on this computer, so there is nothing to back up from here.' : 'This brain is not on this computer.'}</p></div></div>`;
  }
  const out = (s.changes.length + s.more) || 0;
  const remoteName = c.kept && c.kept.kind !== 'folder' ? c.kept.label : s.remote;
  return html`<div class="brain-backup">
    <section class="bk-link" aria-label="This computer and its remote">
      <div class="bk-node">
        <span class="bk-node-label faint small">This computer</span>
        <strong>${s.branch ? html`<code class="code">${s.branch}</code>` : 'No branch'}</strong>
        <span class="small muted">${s.lastCommit ? `Last commit ${s.lastCommit.when}` : 'No commit yet'}</span>
      </div>
      <div class=${`bk-path is-${s.summary}`}>
        <span class="bk-flow is-out">${out ? html`<span class="num">${out}</span> not saved` : null}${out && s.unpushed.length ? ', ' : ''}${s.unpushed.length ? html`<span class="num">${s.unpushed.length}</span> to push` : null}${!out && !s.unpushed.length ? html`<span class="faint">nothing to push</span>` : null} <${Icon} name="arrowRight" size=${14} /></span>
        <svg class="bk-line" viewBox="0 0 200 8" preserveAspectRatio="none" aria-hidden="true"><path d="M0 4H200" class=${s.remote ? '' : 'is-dashed'} /></svg>
        <span class="bk-flow is-in"><${Icon} name="arrowLeft" size=${14} /> ${s.canPull || (b.sync && b.sync.summary === 'behind') ? html`to pull` : html`<span class="faint">nothing to pull</span>`}</span>
      </div>
      <div class=${`bk-node ${s.remote ? '' : 'is-missing'}`}>
        <span class="bk-node-label faint small">${s.remote ? (c.kept && c.kept.kind === 'github' ? 'On GitHub' : 'Remote') : 'No remote'}</span>
        <strong>${s.remote ? html`<span class="bk-remote"><${RepoGlyph} size=${14} /><code class="code">${remoteName}</code></span>` : 'Not backed up'}</strong>
        <span class="small muted">${s.lastSaved ? `Last saved ${s.lastSaved.when}` : s.remote ? 'Never pushed' : s.repository ? 'Add a remote to that repository' : 'Add a private remote to back it up'}</span>
      </div>
    </section>
    <p class=${`bk-state wm-word wm-${c.sync.kind}`}><${Waymark} kind=${c.sync.kind} size=${16} /> <strong>${s.label}.</strong> <span class="muted">${s.text}</span></p>
    <div class="bk-actions">
      ${s.canPush ? html`<${Button} variant="primary" icon="arrowUp" onClick=${() => startSync(b, 'push', reload)}>Commit and push…</${Button}>` : null}
      ${s.canPull ? html`<${Button} variant="secondary" icon="arrowDown" onClick=${() => startSync(b, 'pull', reload)}>Pull…</${Button}>` : null}
      ${s.canCheck ? html`<${Button} variant="ghost" icon="refresh" onClick=${() => startSync(b, 'fetch', reload)}>Check the remote</${Button}>` : null}
      ${s.canCheck ? html`<span class="faint small">Checked ${s.checked}</span>` : null}
    </div>
    ${s.repository ? html`<p class="small muted bk-repository">${s.repository.text}</p>` : s.pushRefusal ? html`<p class="small faint">${s.pushRefusal}.</p>` : null}
    ${!s.versioned ? html`<p class="small muted">To back it up: <code class="code">git init</code> in its folder, then add a private remote. Cairn pushes only when you ask, or every hour for a brain shared with a team.</p>` : null}
    ${s.changes.length ? html`<section class="bk-files">
      <button type="button" class="brain-card-more small" aria-expanded=${String(open)} onClick=${() => setOpen(!open)}>
        <${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${12} /> ${open ? 'Hide the files' : `Show the ${out} ${out === 1 ? 'file' : 'files'} not saved`}
      </button>
      ${open ? html`<ul class="brain-sync-files small">
        ${s.changes.map((x) => html`<li class=${`is-${x.op}`}><span class="brain-sync-op">${x.word}</span><code class="code">${x.path}</code></li>`)}
        ${s.more ? html`<li class="faint">and ${s.more} more</li>` : null}
      </ul>` : null}
    </section>` : null}
    <section class="bk-checks">
      <h2 class="brain-h2">Checked before every push</h2>
      <ul class="brain-checks small">
        <li><${Waymark} kind="ok" size=${14} /> Lines that look like a password, a key or a token (named by file and line, never shown).</li>
        <li><${Waymark} kind="ok" size=${14} /> Key, certificate and <code class="code">.env</code> files.</li>
        <li><${Waymark} kind="ok" size=${14} /> Private (privacy-red) notes: they go only to a repository nobody else can read (checked anonymously at each push, never with your login) or encrypted; otherwise you can keep them on this computer and push the rest.</li>
        <li><${Waymark} kind="ok" size=${14} /> Commits made earlier and not pushed yet; on a first push, every file.</li>
      </ul>
      <p class="small faint">One finding stops the push before anything is committed. Same in a terminal: <${CommandHint} cmd=${b.own ? 'cairn brain sync --push' : `cairn brain sync --brain ${b.id} --push`} /></p>
    </section>
  </div>`;
}

function Health({ b }) {
  const res = useResource(b.active ? '/api/brain/health' : null);
  const h = res && res.env ? healthModel(res.env) : null;
  const c = b.character;
  const rows = [
    { kind: b.reachable ? 'ok' : 'problem', title: b.reachable ? 'Cairn can read it here' : 'Cairn cannot read it here', text: b.problem ? `${b.problem.text}${b.problem.fix ? `. Fix: ${b.problem.fix}` : ''}` : 'The folder is on this computer.' },
    // A moved folder found nearby: link it there (registration only).
    ...(b.movedTo || []).map((c) => ({ kind: 'check', title: c.strong ? 'Found it in another folder' : 'Maybe this folder', text: `${c.path} (${c.match === 'vault-id' ? 'same vault id' : c.match === 'repo' ? 'same repository' : 'same folder name: check it'})`,
      action: { label: 'Link it there…', onClick: () => confirmAction({ action: 'brain-relink', params: { id: b.id, path: c.path }, title: `Link ${b.displayName} to its new folder`, verb: 'Link it there', tone: 'primary', invalidates: ['/api/brain/'] }) } })),
    { kind: b.cardProblems.length ? 'check' : b.noCard && !b.own ? 'check' : 'ok', title: b.noCard ? 'No card yet' : b.cardProblems.length ? 'Its card needs a fix' : 'Its card is readable',
      text: b.cardProblems.length ? cardIssue(b).text : b.noCard ? (b.own ? 'Your main vault is read first anyway; a card helps the other brains route.' : 'Cairn opens it only when you name it. Describe it in Settings.') : 'Cairn can route questions to it.' },
    { kind: c.sync.kind, title: `Backup: ${c.sync.word.toLowerCase()}`, text: b.sync ? b.sync.text : 'Not a folder on this computer.' },
    ...(h ? [
      { kind: h.noIndex || h.notIndexed ? 'check' : 'ok', title: h.noIndex ? 'No search index yet' : h.notIndexed ? `${h.notIndexed} notes not in the search index` : 'Every note is in the search index', text: h.lastIndexed ? `Last built ${relDay(h.lastIndexed.slice(0, 10))}.` : 'The first search builds it.', action: h.noIndex || h.notIndexed ? { label: 'Rebuild the index…', onClick: rebuildIndex } : null },
      { kind: h.errors ? 'problem' : h.warnings ? 'check' : 'ok', title: h.errors ? `${h.errors} note ${h.errors === 1 ? 'error' : 'errors'}` : h.warnings ? `${h.warnings} ${h.warnings === 1 ? 'warning' : 'warnings'} on notes` : 'Note checks all clear', text: h.errors || h.warnings ? 'The list below says which notes and how to fix them.' : 'Every note has its type, summary and valid fields.' },
    ] : []),
  ];
  return html`<div class="brain-health">
    <ul class="bhw-list">
      ${rows.map((r, i) => html`<li class=${`bhw-row wm-word wm-${r.kind} settle-in`} data-k=${String(Math.min(7, i))}>
        <${Waymark} kind=${r.kind} size=${18} />
        <span class="bhw-text"><strong>${r.title}</strong><span class="small muted">${r.text}</span></span>
        ${r.action ? html`<${Button} size="sm" onClick=${r.action.onClick}>${r.action.label}</${Button}>` : null}
      </li>`)}
    </ul>
    ${!b.active ? html`<p class="small muted">Its notes are checked once they are shown here. ${b.canRead ? html`<button type="button" class="link-button" onClick=${() => readHere(b)}>Show the notes of ${b.displayName}</button>.` : ''}</p>`
      : !h ? html`<${Skeleton} lines=${4} />` : html`<details class="bhw-more"><summary>Every detail: index, note checks, working notes left out</summary><${BrainHealthDetails} h=${h} hidden=${h.hidden || 0} showRestricted=${false} /></details>`}
    <p class="small faint">Same in a terminal: <${CommandHint} cmd="cairn brain doctor" /></p>
  </div>`;
}

/** Decisions: the brain's decisions, releases and milestones as one trail, newest first (GET /api/brain/timeline). */
function Decisions({ b }) {
  const res = useResource(b.active ? '/api/brain/timeline' : null);
  const [kind, setKind] = useState('all');
  if (!b.active) {
    return html`<div class="brain-ov-empty sunk">
      <p class="muted">The trail is read from the notes, so it shows for the brain whose notes are shown.</p>
      ${b.canRead ? html`<${Button} variant="primary" icon="eye" onClick=${() => readHere(b)}>Show the notes of ${b.displayName}…</${Button}>` : null}
    </div>`;
  }
  if (!res.env && res.status === 'error') return html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="the decision trail" />`;
  if (!res.env) return html`<${Skeleton} lines=${5} />`;
  const t = timelineModel(res.env, { kind });
  const cli = b.own ? 'cairn brain timeline' : `cairn brain timeline --brain ${b.id}`;
  if (t.empty) {
    return html`<div class="brain-trail-empty sunk">
      <${EmptyState} stones=${1} title="No decision on the trail yet"
        body="A note becomes a waymark here when its type (or a tag, or its folder) says decision, release or milestone, and it has a date. Write the next decision as a note with type: decision." />
      ${t.hidden || t.undated ? html`<p class="small muted">${t.hidden ? `${t.hidden} not shared (private notes stay off the trail). ` : ''}${t.undated ? `${t.undated} without a date.` : ''}</p>` : null}
    </div>`;
  }
  const options = [
    { value: 'all', label: `All ${t.counts.all}` },
    ...['decision', 'release', 'milestone'].filter((k) => t.counts[k]).map((k) => ({ value: k, label: `${{ decision: 'Decisions', release: 'Releases', milestone: 'Milestones' }[k]} ${t.counts[k]}` })),
  ];
  let i = 0;
  return html`<div class="brain-trail">
    <div class="brain-trail-bar">
      <${Segmented} label="Show" size="sm" value=${kind} options=${options} onChange=${setKind} />
      <p class="small faint">Newest first, from the notes’ own dates.</p>
    </div>
    ${t.groups.length === 0 ? html`<p class="muted">Nothing of this kind yet.</p>` : html`<ol class="bt-list" aria-label="Decision trail">
      ${t.groups.map((g) => html`<li class="bt-month">
        <h3 class="bt-month-label small">${g.label}</h3>
        <ol class="bt-items">
          ${g.items.map((e) => html`<li class=${`bt-item settle-in${e.retired ? ' is-retired' : ''}`} data-kind=${e.kind} data-k=${String(Math.min(7, i++))}>
            <span class="bt-day num" aria-hidden="true">${e.day}</span>
            <span class=${`bt-mark wm-word wm-${e.mark}`}><${Waymark} kind=${e.mark} size=${16} label=${e.word} /></span>
            <div class="bt-body">
              <p class="bt-title">${e.path ? html`<a href=${tabHref(b.id, 'notes', `&note=${enc(e.path)}`)}>${e.title}</a>` : e.title}</p>
              <p class="bt-meta small">
                <span class="tag">${e.word}</span>
                <time class="faint" datetime=${e.date}>${relDay(e.date)}</time>
                ${e.retired ? html`<span class="muted">${e.status || 'retired'}${e.replacedBy ? `: replaced by ${e.replacedBy}` : ''}</span>` : null}
                ${e.replaced.length ? html`<span class="muted">replaces ${e.replaced.join(', ')}</span>` : null}
              </p>
            </div>
          </li>`)}
        </ol>
      </li>`)}
    </ol>`}
    ${t.hidden || t.undated || t.cut ? html`<p class="small muted">Not on the trail: ${[t.hidden ? `${t.hidden} not shared (private notes stay off it)` : '', t.undated ? `${t.undated} without a date` : '', t.cut ? `${t.cut} older` : ''].filter(Boolean).join(', ')}.</p>` : null}
    <p class="small faint">For a slide or a review, as Mermaid or Markdown: <${CommandHint} cmd=${cli} /></p>
  </div>`;
}

/** <BrainDetail id tab notes /> id null = the brain whose notes are shown; notes() renders the Notes tab. */
export function BrainDetail({ id, tab, notes }) {
  const res = useResource('/api/brain/brains');
  const m = res.env ? brainsModel(res.env) : null;
  const activeId = m ? (m.brains.find((x) => x.active) || {}).id : null;
  const wanted = id || activeId;
  const raw = m ? m.brains.find((x) => x.id === wanted) : null;
  const ctxRes = useResource(raw && raw.active ? '/api/brain/context' : null);
  const ctx = ctxRes && ctxRes.env ? contextModel(ctxRes.env) : null;
  const b = raw ? { ...raw, character: characterModel(raw, new Date(), ctx ? ctx.counts : null) } : null;
  // The Map tab waits for its release unless it was turned on early (lib/features.mjs).
  const canMap = useFeature('brain-map');
  const tabs = BRAIN_TABS.filter((t) => t.id !== 'map' || canMap);
  const current = tabs.some((t) => t.id === tab) ? tab : 'overview';
  useEffect(() => { document.title = `${b ? b.displayName : 'Brain'} · Cairn`; }, [b && b.displayName]);

  if (res.status === 'loading' && !res.env) return html`<div class="page"><${Skeleton} lines=${6} /></div>`;
  if (!m) return html`<div class="page"><${ErrorState} error=${res.error} onRetry=${res.reload} what="this brain" /></div>`;
  if (!b) {
    return html`<div class="page">
      <p class="brain-back"><a href="#/brain" class="small"><${Icon} name="arrowLeft" size=${12} /> All brains</a></p>
      <${EmptyState} stones=${m.connected ? 2 : 1} title=${m.connected ? `No brain named ${wanted}` : 'No brain yet'}
        body=${m.connected ? 'It may have been removed, or it is connected on another computer. Your other brains are on the Brains page.' : 'A brain is a folder of notes your agents read and write. Add one from GitHub or a folder on this computer.'}
        action=${{ label: m.connected ? 'All brains' : 'Add a brain…', href: '#/brain' }} />
    </div>`;
  }
  const c = b.character;
  return html`<div class="page page-brain-detail">
    <p class="brain-back"><a href="#/brain" class="small"><${Icon} name="arrowLeft" size=${12} /> All brains</a></p>
    <header class="brain-head">
      <span class="brain-head-cairn" data-morph=${`brain:${b.id}`}><${BrainCairn} id=${b.id} stones=${c.stones} capstone=${b.active} ghost=${!b.reachable} width=${88} height=${88} /></span>
      <div class="brain-head-text">
        <div class="brain-head-title">
          <h1 id="page-title">${b.displayName}</h1>
          <code class="tag brains-row-id">${b.tag}</code>
          ${b.own ? null : html`<span class="tag">${b.kindLabel}</span>`}
        </div>
        <p class="lede">${b.scope || (b.own ? 'Your main vault: Cairn reads it first, for every question.' : 'No description yet: write its card in Settings so Cairn knows when to open it.')}</p>
      </div>
      <dl class="brain-head-read">
        <div><dt>Notes</dt><dd class="figure num">${c.notes === null ? '–' : fmtInt(c.notes)}</dd></div>
        <div><dt>Backup</dt><dd class=${`wm-word wm-${c.sync.kind}`}><${Waymark} kind=${c.sync.kind} size=${14} /> ${c.sync.word}</dd></div>
        <div><dt>Privacy</dt><dd><span class=${`privacy-dot is-${c.privacy.level}`} aria-hidden="true"></span> Up to ${c.privacy.word}</dd></div>
        <div><dt>Notes shown</dt><dd>${b.active ? html`<span class="wm-word wm-info"><${Waymark} kind="info" size=${14} /> Here</span>` : b.canRead ? html`<button type="button" class="link-button" onClick=${() => readHere(b)}>Show them…</button>` : html`<span class="faint">Not readable</span>`}</dd></div>
      </dl>
    </header>
    <nav class="brain-tabs" aria-label=${`${b.displayName}: sections`}>
      ${tabs.map((t) => html`<a class=${`brain-tab ${t.id === current ? 'is-current' : ''}`} aria-current=${t.id === current ? 'page' : undefined} href=${tabHref(b.id, t.id)}>
        ${t.label}${t.id === 'backup' && ['check', 'problem'].includes(c.sync.kind) ? html`<span class="brain-tab-mark wm-word wm-${c.sync.kind}"><${Waymark} kind=${c.sync.kind} size=${12} label="needs a look" /></span>` : null}
        ${t.id === 'health' && c.health.kind !== 'ok' ? html`<span class="brain-tab-mark wm-word wm-${c.health.kind}"><${Waymark} kind=${c.health.kind} size=${12} label="needs a look" /></span>` : null}
      </a>`)}
    </nav>
    <div class="brain-tab-panel fade-in" key=${current}>
      ${current === 'overview' ? html`<${Overview} b=${b} ctx=${ctx} />` : null}
      ${current === 'notes' ? (b.active ? notes() : html`<div class="brain-ov-empty sunk">
        <p class="muted">Cairn shows one brain’s notes at a time; ${activeId === 'own' ? 'your main vault' : activeId} is shown now.</p>
        ${b.canRead ? html`<${Button} variant="primary" icon="eye" onClick=${() => readHere(b)}>Show the notes of ${b.displayName}…</${Button}>` : html`<p class="small muted">${b.reachable ? 'This brain cannot be read here.' : 'This brain is not on this computer.'}</p>`}
      </div>`) : null}
      ${current === 'map' ? (b.active || b.canRead || b.own ? html`<${BrainMap} key=${b.id} b=${b} />` : html`<div class="brain-ov-empty sunk"><p class="muted">${b.reachable ? 'This brain cannot be read here, so it cannot be mapped.' : 'This brain is not on this computer, so it cannot be mapped here.'}</p></div>`) : null}
      ${current === 'settings' ? html`<${Settings} b=${b} />` : null}
      ${current === 'backup' ? html`<${Backup} b=${b} reload=${res.reload} />` : null}
      ${current === 'decisions' ? html`<${Decisions} b=${b} />` : null}
      ${current === 'health' ? html`<${Health} b=${b} />` : null}
    </div>
  </div>`;
}

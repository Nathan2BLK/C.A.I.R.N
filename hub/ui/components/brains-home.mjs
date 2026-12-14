// The Brains screen (#/brain): every brain Cairn knows as a tile (what it holds, how private it may be,
// when Cairn opens it, whether its backup is up to date), a "which brain answers?" tester that shows
// how Cairn routes a question without a model, and a short explanation of the words used here.
// Each tile opens the brain's own page (#/brain/<id>). Reads GET /api/brain/brains and /api/brain/route.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { get } from '../lib/api.mjs';
import { invalidate, useResource } from '../lib/hooks.mjs';
import { brainsModel, routeModel, tileModel } from '../lib/model-brain.mjs';
import { Badge } from './badge.mjs';
import { Card } from './card.mjs';
import { Button, CommandHint } from './controls.mjs';
import { BrainAddDialog } from './brain-add-dialog.mjs';
import { Icon } from './icons.mjs';
import { PageHeader } from './page.mjs';
import { EmptyState, ErrorState, Skeleton } from './states.mjs';
import { Term } from './term.mjs';
import { toast } from './toast.mjs';
import { VaultConnect } from './vault-connect.mjs';

const enc = encodeURIComponent;

function Tile({ b }) {
  const t = tileModel(b);
  return html`<li class=${`brains-tile ${b.active ? 'is-active' : ''} ${b.reachable ? '' : 'is-unreachable'}`}>
    <a class="brains-tile-link" href=${`#/brain/${enc(b.id)}`} aria-label=${`${t.title}: open its page`}>
      <div class="brains-tile-head">
        <span class="brains-tile-icon" aria-hidden="true"><${Icon} name="brain" size=${18} /></span>
        <strong class="brains-tile-name">${t.title}</strong>
        ${b.subtitle ? html`<span class="faint small">${b.subtitle}</span>` : null}
        <${Icon} name="chevronRight" size=${14} />
      </div>
      <p class="brains-tile-role small">${t.role}</p>
      <div class="brains-tile-badges">${t.badges.map((x) => html`<${Badge} tone=${x.tone}>${x.text}</${Badge}>`)}</div>
      <dl class="brains-tile-facts small">
        <dt>Holds</dt><dd>${t.size || 'Unknown'}${t.zones ? `, ${t.zones} zone${t.zones === 1 ? '' : 's'}` : ''}</dd>
        <dt>Opened</dt><dd>${t.opens}</dd>
      </dl>
      ${t.attention ? html`<p class=${`brains-tile-attention small tone-${t.attention.tone}`}><${Icon} name="alert" size=${12} /> <span>${t.attention.text}</span></p>` : null}
    </a>
  </li>`;
}

/** Type a question: see which brains an agent would open, which ask first, which stay closed, and why. */
function RouteTester() {
  const [q, setQ] = useState('');
  const [state, setState] = useState({ status: 'idle' });
  const seq = useRef(0);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 3) { setState({ status: 'idle' }); return undefined; }
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      setState((prev) => ({ ...prev, status: 'loading' }));
      try {
        const env = await get(`/api/brain/route?q=${enc(term)}`);
        if (mine === seq.current) setState({ status: 'ready', m: routeModel(env) });
      } catch (error) {
        if (mine === seq.current) setState({ status: 'error', error });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);
  const m = state.m;
  return html`<${Card} id="brains-route" title="Which brain answers?" className="brains-route">
    <p class="small muted">Type a question as an agent would get it. Cairn compares its words with each brain’s <${Term} id="card">card</${Term}> and its <${Term} id="policy">opening policy</${Term}>, on this computer and without a model.</p>
    <label class="sr-only" for="brains-route-q">A question</label>
    <input id="brains-route-q" class="input" type="search" maxlength="300" autocomplete="off" placeholder="For example: when is the car insurance due?"
      value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
    ${state.status === 'error' ? html`<${ErrorState} compact error=${state.error} what="the routing" />` : null}
    ${m && q.trim().length >= 3 ? html`<ul class="brains-route-rows" aria-live="polite">
      ${m.rows.map((r) => html`<li class=${`brains-route-row is-${r.kind}`}>
        <${Badge} tone=${r.tone}>${r.verdict}</${Badge}>
        <a href=${`#/brain/${enc(r.id)}`}><strong>${r.id === 'own' ? 'Main vault' : r.id}</strong></a>
        <span class="small muted">${r.why}</span>
      </li>`)}
    </ul>` : html`<p class="faint small">${q.trim().length > 0 && q.trim().length < 3 ? 'Keep typing…' : 'The answer shows here as you type.'}</p>`}
    <p class="faint small">Same in a terminal: <${CommandHint} cmd=${'cairn brain route "your question"'} /></p>
  </${Card}>`;
}

const CONCEPTS = [
  { id: 'brain', icon: 'brain', title: 'A brain', text: 'A folder of Markdown notes. Your main vault is read first; other brains (life, finance, a team’s) are opened when a question is about them.' },
  { id: 'card', icon: 'note', title: 'Its card', text: 'A few lines saying what the brain holds. Cairn reads the cards to choose; edit one in the brain’s Settings.' },
  { id: 'zone', icon: 'layout', title: 'Zones', text: 'The top folders of a brain, each with a purpose and a default privacy for new notes.' },
  { id: 'privacy', icon: 'shield', title: 'Privacy', text: 'Green, orange or red per note. A brain that may hold red notes is opened only when you name it.' },
  { id: 'policy', icon: 'route', title: 'When it opens', text: 'Automatically when a question fits, after you confirm, or only when named.' },
  { id: 'backup', icon: 'arrowUp', title: 'Backup', text: 'A brain in git is safe once pushed. Each page shows what is not saved and pushes it after a check.' },
];

function HowItWorks() {
  return html`<${Card} id="brains-how" title="How brains work" className="brains-how">
    <ul class="brains-how-list">
      ${CONCEPTS.map((c) => html`<li><span class="brains-how-icon" aria-hidden="true"><${Icon} name=${c.icon} size=${16} /></span>
        <div><strong><${Term} id=${c.id}>${c.title}</${Term}></strong><p class="small muted">${c.text}</p></div></li>`)}
    </ul>
  </${Card}>`;
}

/** <BrainsHome /> the Brains screen. */
export function BrainsHome() {
  const res = useResource('/api/brain/brains');
  const [adding, setAdding] = useState(false);
  useEffect(() => { document.title = 'Brains · Cairn'; }, []);

  const noVault = res.error && res.error.code === 'no_vault';
  const m = res.env ? brainsModel(res.env) : null;
  const toLook = m ? m.brains.filter((b) => tileModel(b).attention).length : 0;

  return html`<div class="page page-brains">
    <${PageHeader} title="Brains"
      lede="Each brain is a folder of notes your agents read and write. Cairn picks which one answers from each brain’s card; nothing goes to a model to decide."
      actions=${noVault ? null : html`<${Button} variant="primary" icon="plus" onClick=${() => setAdding(true)}>Add a brain…</${Button}>`} />

    ${noVault ? html`<section class="state state-empty bn-connect" aria-labelledby="bn-connect-title">
      <span class="state-glyph" aria-hidden="true"><${Icon} name="brain" size=${22} /></span>
      <div class="state-text">
        <h2 id="bn-connect-title" class="state-title">Connect your first brain</h2>
        <p class="state-body">A brain is a folder of Markdown notes (an Obsidian vault) where decisions, gotchas, procedures and systems are kept. Paste the path of your vault, or of an empty folder to start one. Agents work without it, but they will not remember what they learn.</p>
        <${VaultConnect} id="brain-vault" primary />
      </div>
    </section>` : null}

    ${!noVault && res.status === 'loading' && !res.env ? html`<div class="brains-grid" aria-busy="true"><${Skeleton} lines=${4} /><${Skeleton} lines=${4} /></div>` : null}
    ${!noVault && res.error && !res.env ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="your brains" />` : null}

    ${m ? html`
      <p class="small muted brains-count">${m.count === 1 ? 'One brain so far: your main vault.' : `${m.count} brains.`}${toLook ? ` ${toLook} need${toLook === 1 ? 's' : ''} a look.` : ''}</p>
      <ul class="brains-grid" aria-label="Your brains">${m.brains.map((b) => html`<${Tile} key=${b.id} b=${b} />`)}
        <li class="brains-tile is-add"><button type="button" class="brains-tile-link" onClick=${() => setAdding(true)}>
          <span class="brains-tile-icon" aria-hidden="true"><${Icon} name="plus" size=${18} /></span>
          <strong>Add a brain</strong>
          <span class="small muted">Start one from a template (life, finance, product…), register a folder, or clone a team’s brain.</span>
        </button></li>
      </ul>
      ${m.others === 0 ? html`<${EmptyState} compact icon="brain" title="Only your main vault so far"
        body="Keep each part of your life or work in its own brain (a life brain, a finance brain, a team brain). Cairn opens the right one from its card, and keeps private ones closed until you name them." />` : null}
      <div class="brains-lower">
        <${RouteTester} />
        <${HowItWorks} />
      </div>` : null}

    <${BrainAddDialog} open=${adding} onClose=${() => setAdding(false)} onAdded=${(result, notes) => {
      setAdding(false);
      invalidate('/api/brain/');
      res.reload();
      toast({ tone: 'ok', title: `${result && result.created ? 'Created and added' : 'Added'} ${result ? result.id : 'the brain'}`,
        body: notes.length ? notes.join(' ') : 'Open its tile to see it, set it up and read its notes.' });
    }} />
  </div>`;
}

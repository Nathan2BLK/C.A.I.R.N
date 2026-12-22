// The Brains screen (#/brain). Signature: the range, every brain drawn as a cairn on one ground line
// (stones grow with its notes, the brain whose notes are shown carries the lichen capstone, a brain not on
// this computer stands dashed). Under it the ledger: one row per brain with its character (notes, strata of
// its zones, last change, backup waymark, privacy, health), then "Which brain answers?" (live routing, no
// model), "Add a brain" with GitHub first, and "How brains work" in three steps.
// Without a brain yet, the screen teaches and invites: connect one from GitHub or from a folder.
// Reads GET /api/brain/brains and /api/brain/route; adds through brain-add (dialog) or config-vault (first brain).
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { action, get } from '../lib/api.mjs';
import { invalidate, useResource } from '../lib/hooks.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { thing } from '../lib/things.mjs';
import { brainThing } from './thing-kinds.mjs';
import { fmtInt } from '../lib/format.mjs';
import {
  brainsModel, cairnPaths, characterModel, routeExamples, routeModel, strataSummary, vaultConnectRequest, looksLikeRepoText,
} from '../lib/model-brain.mjs';
import { Button, CommandHint, Kbd } from './controls.mjs';
import { BrainAddDialog, BrainProblem } from './brain-add-dialog.mjs';
import { BrainsFolder } from './brains-folder.mjs';
import { Icon, Stones, Waymark } from './icons.mjs';
import { PageHeader } from './page.mjs';
import { ErrorState, Skeleton } from './states.mjs';
import { Term } from './term.mjs';
import { toast } from './toast.mjs';

const enc = encodeURIComponent;

/** A git repository glyph (a branch), drawn here: Cairn never uses brand logos. */
export function RepoGlyph({ size = 16 }) {
  return html`<svg class="icon repo-glyph" width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
    <circle cx="6" cy="5" r="2.2" /><circle cx="6" cy="19" r="2.2" /><circle cx="18" cy="8" r="2.2" />
    <path d="M6 7.2v9.6M18 10.2c0 4-6 3.2-11.2 7" />
  </svg>`;
}

// One stone of a brain's cairn: the slab, its lit face and its shaded lip (lib/stones.mjs).
function Stone({ p, className = '', k = 0 }) {
  return html`<g class=${`brain-stone ${className}`} data-k=${String(Math.min(7, k))}>
    <path class="stone-body" d=${p.d} /><path class="stone-face" d=${p.face} /><path class="stone-edge" d=${p.edge} />
  </g>`;
}

/** <BrainCairn id stones capstone? ghost? /> one brain's cairn, the same stones every time for the same id. */
export function BrainCairn({ id, stones, capstone = false, ghost = false, width = 64, height = 64, settle = true }) {
  const n = Math.max(1, stones || 0);
  const paths = cairnPaths(id, n, { cx: 32, base: 58, w: 46, h: 12 });
  return html`<svg class=${`brain-cairn ${ghost ? 'is-ghost' : ''}`} width=${width} height=${height} viewBox="0 0 64 64" aria-hidden="true">
    <path class="brain-cairn-ground" d="M4 59.5h56" />
    ${paths.map((p, i) => html`<${Stone} p=${p} className=${`${p.top && capstone ? 'is-cap' : ''} ${settle ? 'settle-in' : ''}`} k=${i} />`)}
  </svg>`;
}

// The range draws at most this many cairns: past it they would be a few pixels wide each and cost
// thousands of SVG elements (80 brains: ~2 000) for a picture nobody can read.
export const RANGE_MAX = 12;

/** The brains the range draws: the shown one and the largest others, in their list order. */
export function rangeBrains(brains, max = RANGE_MAX) {
  if (brains.length <= max) return brains;
  const keep = new Set([...brains].sort((a, b) => Number(b.active) - Number(a.active) || (b.notes ?? -1) - (a.notes ?? -1)).slice(0, max).map((b) => b.id));
  return brains.filter((b) => keep.has(b.id));
}

/** The range: every brain as a cairn on one ground line, with contour lines behind. Decorative; the ledger carries the facts. */
function Range({ brains: all }) {
  const brains = rangeBrains(all);
  const W = 760;
  const H = 190;
  const base = 150;
  const n = brains.length;
  const gap = Math.min(150, (W - 120) / Math.max(1, n));
  const x0 = W - 40 - gap * (n - 1) - gap / 2;
  const ground = `M0 ${base + 10} C ${W * 0.3} ${base + 6}, ${W * 0.55} ${base - 2}, ${W} ${base - 6}`;
  const yAt = (x) => base + 10 - (x / W) * 16;
  const desc = `${brains.map((b) => `${b.displayName}: ${b.notes === null ? 'not readable here' : `${fmtInt(b.notes)} notes`}`).join('; ')}${all.length > brains.length ? `; and ${all.length - brains.length} more in the list below` : ''}`;
  return html`<svg class="brains-range" viewBox=${`0 0 ${W} ${H}`} role="img" aria-labelledby="brains-range-t brains-range-d" preserveAspectRatio="xMaxYMax meet">
    <title id="brains-range-t">Your brains as cairns: the more notes, the taller</title>
    <desc id="brains-range-d">${desc}</desc>
    ${[0, 1, 2, 3, 4, 5].map((i) => html`<ellipse class=${`contour ${i === 4 ? 'is-index' : ''}`} cx=${W * 0.78} cy=${-40} rx=${180 + i * 70} ry=${90 + i * 34} />`)}
    <path class="brains-range-ground trail-draw" pathLength="1" d=${ground} />
    ${brains.map((b, i) => {
      const cx = x0 + i * gap + gap / 2;
      const by = yAt(cx);
      const stones = Math.max(1, b.character.stones);
      const paths = cairnPaths(b.id, stones, { cx, base: by, w: Math.min(76, gap * 0.62), h: 16 });
      return html`<g class=${`brains-range-cairn ${b.reachable ? '' : 'is-ghost'} ${b.active ? 'is-active' : ''}`}>
        ${paths.map((p, k) => html`<${Stone} p=${p} className=${`settle-in ${p.top && b.active ? 'is-cap' : ''}`} k=${i + k} />`)}
        <text class="brains-range-name" x=${cx} y=${by + 22} text-anchor="middle">${b.displayName}</text>
        <text class="brains-range-count" x=${cx} y=${by + 37} text-anchor="middle">${b.notes === null ? 'not here' : `${fmtInt(b.notes)} notes`}</text>
      </g>`;
    })}
  </svg>`;
}

/** A thin strata bar: one band per zone (or note type), rock layers left to right. */
export function StrataBar({ strata, label }) {
  if (!strata.bands.length) return html`<span class="strata-bar is-empty" aria-hidden="true"></span>`;
  let x = 0;
  // Colour never carries the meaning alone: the bar's name lists every band with its notes, each band has a tooltip.
  return html`<svg class="strata-bar" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label=${label || strataSummary(strata).aria}>
    ${strata.bands.map((b, i) => {
      const w = Math.max(0.8, b.share * 100);
      const r = html`<rect class=${`strata-band series-${b.series} grow-x`} x=${x.toFixed(2)} y="0" width=${Math.max(0.4, w - 0.6).toFixed(2)} height="8" data-k=${String(Math.min(7, i))}><title>${b.label}: ${b.count}</title></rect>`;
      x += w;
      return r;
    })}
  </svg>`;
}

function BrainRow({ b, k }) {
  const c = b.character;
  const sum = strataSummary(c.strata);
  const strataText = sum ? sum.text : 'No zones described';
  const strataNote = sum ? sum.note : null;
  return html`<li class=${`brains-row settle-in ${b.active ? 'is-active' : ''} ${b.reachable ? '' : 'is-unreachable'}`} data-k=${String(Math.min(7, k))} data-morph-group>
    <a class="brains-row-link" ...${thing('brain', b.id, () => brainThing(b, c, { art: html`<${BrainCairn} id=${b.id} stones=${c.stones} capstone=${b.active} ghost=${!b.reachable} settle=${false} />` }))} href=${`#/brain/${enc(b.id)}`} aria-label=${`${b.displayName} (${b.tag}): open its page`}>
      <span class="brains-row-cairn" data-morph=${`brain:${b.id}`}><${BrainCairn} id=${b.id} stones=${c.stones} capstone=${b.active} ghost=${!b.reachable} settle=${false} /></span>
      <span class="brains-row-main">
        <span class="brains-row-head">
          <strong class="brains-row-name">${b.displayName}</strong>
          <code class="tag brains-row-id">${b.tag}</code>
          ${b.own ? null : html`<span class="tag">${b.kindLabel}</span>`}
          ${b.active ? html`<span class="brains-row-shown small"><${Waymark} kind="info" size=${12} /> Notes shown</span>` : null}
        </span>
        <span class="brains-row-role small">${b.scope || (b.own ? 'Your main vault: Cairn reads it first, for every question.' : 'No card yet: Cairn opens it only when you name it.')}</span>
        <span class="brains-row-strata">
          <${StrataBar} strata=${c.strata} />
          <span class="faint small" title=${strataNote || undefined}>${strataText}</span>
        </span>
      </span>
      <span class="brains-row-read">
        <span class="brains-row-cell">
          <span class="brains-row-label">Notes</span>
          <span class="figure num brains-row-figure">${c.notes === null ? '–' : fmtInt(c.notes)}</span>
        </span>
        <span class="brains-row-cell">
          <span class="brains-row-label">Last change</span>
          <span class="brains-row-value">${c.lastChange || '–'}</span>
        </span>
        <span class="brains-row-cell">
          <span class="brains-row-label">Backup</span>
          <span class=${`brains-row-value wm-word wm-${c.sync.kind}`} title=${c.sync.detail || ''}><${Waymark} kind=${c.sync.kind} size=${14} /> ${c.sync.word}</span>
          ${c.kept ? html`<span class="brains-row-kept faint">${c.kept.kind === 'github' || c.kept.kind === 'git' ? html`<${RepoGlyph} size=${12} />` : html`<${Icon} name="note" size=${12} />`}<code class="code truncate">${c.kept.label}</code></span>` : null}
        </span>
        <span class="brains-row-cell">
          <span class="brains-row-label">Privacy</span>
          <span class="brains-row-value"><span class=${`privacy-dot is-${c.privacy.level}`} aria-hidden="true"></span> Up to ${c.privacy.word}</span>
        </span>
        <span class="brains-row-cell">
          <span class="brains-row-label">Health</span>
          <span class=${`brains-row-value wm-word wm-${c.health.kind}`} title=${c.health.detail || ''}><${Waymark} kind=${c.health.kind} size=${14} /> ${c.health.word}</span>
          ${c.health.reason ? html`<span class="brains-row-reason small muted" title=${c.health.detail || ''}>${c.health.reason}</span>` : null}
        </span>
      </span>
      <${Icon} name="chevronRight" size=${16} className="brains-row-go" />
    </a>
  </li>`;
}

/** Type a question: see which brains an agent would open, which ask first, which stay closed, and why. */
function RouteTester({ brains }) {
  const [q, setQ] = useState('');
  const [state, setState] = useState({ status: 'idle' });
  const seq = useRef(0);
  const input = useRef(null);
  const examples = routeExamples(brains);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 3) { setState({ status: 'idle' }); return undefined; }
    const mine = ++seq.current;
    setState((prev) => ({ ...prev, status: 'loading' }));
    const timer = setTimeout(async () => {
      try {
        const env = await get(`/api/brain/route?q=${enc(term)}`);
        if (mine === seq.current) setState({ status: 'ready', m: routeModel(env) });
      } catch (error) {
        if (mine === seq.current) setState({ status: 'error', error });
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [q]);
  const m = state.m;
  const byId = Object.fromEntries(brains.map((b) => [b.id, b]));
  const shown = m && q.trim().length >= 3;
  const opened = shown ? m.rows.filter((r) => r.kind === 'selected') : [];
  const asks = shown ? m.rows.filter((r) => r.kind === 'confirm') : [];
  const nameOf = (id) => (byId[id] ? byId[id].displayName : id === 'own' ? 'Main vault' : id);
  const verdict = !shown ? null
    : opened.length ? `${opened.map((r) => nameOf(r.id)).join(' and ')} ${opened.length === 1 ? 'answers' : 'answer'}.`
      : asks.length ? `${nameOf(asks[0].id)} could answer, once you say yes.`
        : 'No brain answers this one: agents would work without notes.';
  return html`<section class="brains-route" aria-labelledby="brains-route-h">
    <div class="brains-route-head">
      <h2 id="brains-route-h">Which brain answers?</h2>
      <p class="small muted">Ask as an agent would. Cairn compares the words with each brain’s <${Term} id="card">card</${Term}> and its <${Term} id="policy">opening policy</${Term}>, here, without a model.</p>
    </div>
    <div class="brains-route-ask">
      <${Icon} name="search" size=${20} />
      <label class="sr-only" for="brains-route-q">A question</label>
      <input id="brains-route-q" ref=${input} class="brains-route-input" type="search" maxlength="300" autocomplete="off" spellcheck="false"
        placeholder="Ask something: when is the car insurance due?" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
      ${state.status === 'loading' ? html`<span class="btn-spinner" aria-hidden="true"></span>` : null}
    </div>
    <div class="brains-route-try" role="group" aria-label="Questions to try">
      <span class="faint small">Try</span>
      ${examples.map((ex) => html`<button type="button" class="brains-route-chip" onClick=${() => { setQ(ex); if (input.current) input.current.focus(); }}>${ex}</button>`)}
    </div>
    ${state.status === 'error' ? html`<${ErrorState} compact error=${state.error} what="the routing" />` : null}
    <p class="brains-route-verdict" aria-live="polite">${verdict || (q.trim().length > 0 && q.trim().length < 3 ? 'Keep typing…' : '')}</p>
    <ol class=${`brains-route-fork ${shown ? 'is-answered' : ''}`} aria-label="Every brain, and what it would do">
      ${(shown ? m.rows : brains.map((b) => ({ id: b.id, kind: 'idle', verdict: '', why: b.own ? 'Read first, for every question' : (b.policyLabel || '') }))).map((r, i) => {
        const b = byId[r.id];
        const mark = { selected: 'ok', confirm: 'check', unreachable: 'problem', skipped: 'pending', idle: 'pending' }[r.kind];
        return html`<li class=${`brains-route-row is-${r.kind} ${shown ? 'fade-in' : ''}`} data-k=${String(Math.min(7, i))} key=${`${r.id}-${r.kind}`}>
          <span class="brains-route-cairn">${b ? html`<${BrainCairn} id=${b.id} stones=${Math.min(4, b.character.stones)} capstone=${r.kind === 'selected'} ghost=${r.kind === 'skipped' || r.kind === 'idle' || r.kind === 'unreachable'} width=${36} height=${36} settle=${r.kind === 'selected'} />` : null}</span>
          <a class="brains-route-name" href=${`#/brain/${enc(r.id)}`}>${nameOf(r.id)}</a>
          <span class=${`brains-route-verdict-word wm-word wm-${mark}`}>${r.kind === 'idle' ? null : html`<${Waymark} kind=${mark} size=${14} /> ${r.verdict}`}</span>
          <span class="brains-route-why small muted">${r.why}</span>
        </li>`;
      })}
    </ol>
    <p class="faint small cli-line">Same in a terminal: <${CommandHint} cmd=${'cairn brain route "your question"'} /></p>
  </section>`;
}

const STEPS = [
  { mark: 'info', title: 'A question arrives', text: 'An agent gets a task or a question.' },
  { mark: 'check', title: html`Cairn reads the <${Term} id="card">cards</${Term}>`, text: 'Words against each brain’s scope, topics and vocabulary. No model.' },
  { mark: 'ok', title: 'The right brain opens', text: html`As its <${Term} id="policy">policy</${Term}> says. A <${Term} id="privacy">private</${Term}> brain opens only when named.` },
];

function HowItWorks() {
  return html`<section class="brains-how" aria-labelledby="brains-how-h">
    <h2 id="brains-how-h">How brains work</h2>
    <ol class="brains-how-steps">
      ${STEPS.map((s, i) => html`<li class="brains-how-step">
        <span class=${`brains-how-mark wm-${s.mark}`}><${Waymark} kind=${s.mark} size=${18} /></span>
        <span class="brains-how-n faint num">${i + 1}</span>
        <strong>${s.title}</strong>
        <span class="small muted">${s.text}</span>
      </li>`)}
    </ol>
    <p class="small muted brains-how-foot">Each brain is a folder of Markdown notes, in <${Term} id="zone">zones</${Term}>. Kept in git, it is safe once pushed: its <${Term} id="backup">Backup</${Term}> tab shows what is not saved.</p>
  </section>`;
}

/** Add a brain: GitHub first (paste owner/name, the dialog checks access), then a template, then a folder. */
function AddBrain({ onAdd }) {
  const [repo, setRepo] = useState('');
  const submit = (e) => { e.preventDefault(); onAdd('clone', repo.trim()); };
  return html`<section class="brains-add" aria-labelledby="brains-add-h">
    <h2 id="brains-add-h">Add a brain</h2>
    <form class="brains-add-gh" onSubmit=${submit}>
      <span class="brains-add-gh-title"><${RepoGlyph} size=${18} /> <strong>From GitHub</strong> <span class="faint small">or any git address; the rest has safe defaults</span></span>
      <div class="brains-add-gh-row">
        <label class="sr-only" for="brains-add-repo">Repository</label>
        <input id="brains-add-repo" class="input code" type="text" spellcheck="false" autocomplete="off" maxlength="1024"
          placeholder="owner/name" value=${repo} onInput=${(e) => setRepo(e.currentTarget.value)} />
        <${Button} type="submit" variant=${repo.trim() ? 'primary' : 'secondary'} icon="arrowDown">Clone…</${Button}>
      </div>
      <span class="faint small">Git signs in with this computer’s account. Cairn checks access first and never keeps a password.</span>
    </form>
    <div class="brains-add-more">
      <button type="button" class="brains-add-opt" onClick=${() => onAdd('create')}>
        <${Icon} name="plus" size=${16} /><span><strong>Start a new one</strong><span class="small muted">From a template: life, finance, work…</span></span>
      </button>
      <button type="button" class="brains-add-opt" onClick=${() => onAdd('register')}>
        <${Icon} name="note" size=${16} /><span><strong>Use a folder</strong><span class="small muted">An Obsidian vault or a clone on this computer.</span></span>
      </button>
    </div>
    <h3 class="sub-head">All your brains in one folder?</h3>
    <${BrainsFolder} id="brains-add-folder" />
  </section>`;
}

/** Ask to make a brain the main vault (config-vault): the list of brains moves with it, the old main vault stays listed. */
export function makeMain(b) {
  return confirmAction({
    action: 'config-vault', params: { path: b.path },
    title: `Make ${b.displayName || b.id} your main vault`, verb: 'Make it the main vault', tone: 'primary', invalidates: ['/api/'],
  });
}

/** The main vault is not on this computer: say so, keep the other brains in view, offer a way on. */
function MainMissing({ m }) {
  const candidates = m.brains.filter((b) => b.canBeMain);
  return html`<section class="brains-missing preview-blocked" role="alert"><${Waymark} kind="problem" size=${18} /><div>
    <p><strong>Your main vault is not on this computer now.</strong> Cairn looked for it at <code class="code">${m.mainMissing.path}</code>.</p>
    <p class="small">${m.mainMissing.listNote} Nothing was removed: when the drive or folder comes back, reload and everything is as before.</p>
    ${candidates.length ? html`<p class="small">Or carry on with another brain as the main vault; the list of brains goes with it and the old main vault stays in it:</p>
      <p class="row">${candidates.slice(0, 6).map((b) => html`<${Button} size="sm" variant="secondary" onClick=${() => makeMain(b)}>${b.displayName || b.id}</${Button}>`)}</p>`
      : html`<p class="small">To carry on with another folder, connect it in Setup › Brain: the brains listed here come with it.</p>`}
  </div></section>`;
}

/** No brain yet: what a brain is, and the two ways in (GitHub first, then a folder). Uses config-vault. */
function FirstBrain() {
  const [repo, setRepo] = useState('');
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState({});
  const connect = async (source, e) => {
    if (e) e.preventDefault();
    const req = vaultConnectRequest(source === 'repo' ? { source, repo } : { source, path });
    if (req.error) { setError({ [source]: req.error }); return; }
    setBusy(source); setError({});
    try {
      await action('config-vault', { ...req.params, preview: true });
      confirmAction({ action: 'config-vault', params: req.params, title: source === 'repo' ? 'Connect your brain from GitHub' : 'Connect your brain',
        verb: source === 'repo' ? 'Clone and connect' : 'Connect', tone: 'primary', invalidates: ['/api/'] });
    } catch (err) {
      setError({ [source]: source === 'repo' ? err : String(err.message || 'It could not be checked.').replace(/^Refused: /, '') });
    } finally { setBusy(null); }
  };
  const onPath = (value) => { if (looksLikeRepoText(value)) { setRepo(value.trim()); setPath(''); document.getElementById('first-brain-repo')?.focus(); } else setPath(value); };
  return html`<section class="first-brain" aria-labelledby="first-brain-h">
    <div class="first-brain-intro">
      <${Stones} placed=${1} size=${72} />
      <h2 id="first-brain-h" class="display">Your brain starts here</h2>
      <p class="muted">A brain is a folder of Markdown notes where your agents keep what they learn: decisions, gotchas, procedures. Without one they work, but forget. Connect the one you have; Cairn reads it at once, no restart.</p>
    </div>
    <div class="first-brain-ways">
      <form class="first-brain-way is-primary" onSubmit=${(e) => connect('repo', e)} noValidate>
        <span class="first-brain-way-title"><${RepoGlyph} size=${20} /> <strong>From GitHub</strong></span>
        <p class="small muted">Your brain lives in a repository. Cairn clones it into <code class="code">~/Cairn/brains</code> and keeps it pulled; it pushes only when you ask.</p>
        <label class="field-label" for="first-brain-repo">Repository</label>
        <div class="first-brain-row">
          <input id="first-brain-repo" class="input code" type="text" spellcheck="false" autocomplete="off" maxlength="1024" placeholder="you/brain  or  https://github.com/you/brain"
            value=${repo} onInput=${(e) => { setRepo(e.currentTarget.value); setError({}); }} aria-invalid=${error.repo ? 'true' : undefined} />
          <${Button} type="submit" variant="primary" icon="arrowDown" busy=${busy === 'repo'}>Clone…</${Button}>
        </div>
        ${error.repo ? (typeof error.repo === 'string' ? html`<p class="field-error small" role="alert">${error.repo}</p>` : html`<${BrainProblem} error=${error.repo} asked=${repo} />`) : html`<p class="faint small">A private repository works when git on this computer is signed in.</p>`}
      </form>
      <form class="first-brain-way" onSubmit=${(e) => connect('folder', e)} noValidate>
        <span class="first-brain-way-title"><${Icon} name="note" size=${20} /> <strong>From a folder</strong></span>
        <p class="small muted">An Obsidian vault on this computer, or an empty folder to start a new brain.</p>
        <label class="field-label" for="first-brain-path">Full path</label>
        <div class="first-brain-row">
          <input id="first-brain-path" class="input code" type="text" spellcheck="false" autocomplete="off" maxlength="1024" placeholder="C:\\Users\\you\\Documents\\brain"
            value=${path} onInput=${(e) => { onPath(e.currentTarget.value); setError({}); }} aria-invalid=${error.folder ? 'true' : undefined} />
          <${Button} type="submit" variant="secondary" icon="brain" busy=${busy === 'folder'}>Connect…</${Button}>
        </div>
        ${error.folder ? html`<p class="field-error small" role="alert">${error.folder}</p>` : html`<p class="faint small">In Explorer: <${Kbd}>Shift</${Kbd}> + right-click the folder, then “Copy as path”.</p>`}
      </form>
    </div>
    <h3 class="sub-head">Several brains in one folder?</h3>
    <${BrainsFolder} id="first-brains-folder" />
    <p class="faint small first-brain-cli cli-line">Prefer a terminal? <${CommandHint} cmd="cairn brain connect you/brain" /></p>
  </section>`;
}


/** <BrainsHome /> the Brains screen. */
export function BrainsHome() {
  const res = useResource('/api/brain/brains');
  const m0 = res.env ? brainsModel(res.env) : null;
  // The brain whose notes are shown gets its strata from its note types when its card has no zones.
  const ctxRes = useResource(m0 && m0.connected ? '/api/brain/context' : null);
  const [adding, setAdding] = useState(null);
  useEffect(() => { document.title = 'Brains · Cairn'; }, []);

  const legacyNoVault = res.error && res.error.code === 'no_vault';
  const m = m0;
  const counts = ctxRes && ctxRes.env && ctxRes.env.data ? ctxRes.env.data.counts : null;
  const noBrain = legacyNoVault || (m && !m.connected && !m.mainMissing);
  const brains = m ? m.brains.map((b) => ({ ...b, character: characterModel(b, new Date(), b.active ? counts : null) })) : [];
  const toLook = brains.filter((b) => b.character.health.kind !== 'ok' || ['check', 'problem'].includes(b.character.sync.kind)).length;
  const notes = brains.reduce((a, b) => a + (b.notes || 0), 0);
  const open = (mode, url) => setAdding({ mode, url: url || '' });

  return html`<div class="page page-brains">
    <div class="brains-hero">
      <${PageHeader} title="Brains" className="brains-head"
        lede=${noBrain ? 'Where your agents remember. Connect a brain and every session leaves a stone.'
          : 'Each brain is a folder of notes your agents read and write. Cairn picks the one that answers from its card; no model decides.'}
        actions=${noBrain ? null : html`<${Button} variant="primary" icon="plus" onClick=${() => open('clone')}>Add a brain…</${Button}>`}>
        ${m && !noBrain ? html`<p class="brains-sum">
          <span class="figure num">${fmtInt(brains.length)}</span><span class="figure-unit">${brains.length === 1 ? 'brain' : 'brains'}</span>
          <span class="figure num">${fmtInt(notes)}</span><span class="figure-unit">notes</span>
          ${toLook ? html`<span class="brains-sum-look wm-word wm-check"><${Waymark} kind="check" size=${14} /> ${toLook} to look at</span>` : html`<span class="brains-sum-look wm-word wm-ok"><${Waymark} kind="ok" size=${14} /> All in order</span>`}
        </p>` : null}
      </${PageHeader}>
      ${m && !noBrain ? html`<${Range} brains=${brains} />` : null}
    </div>

    ${noBrain ? html`<${FirstBrain} />` : null}
    ${m && m.mainMissing ? html`<${MainMissing} m=${m} />` : null}
    ${!noBrain && res.status === 'loading' && !res.env ? html`<div class="brains-ledger" aria-busy="true"><${Skeleton} lines=${4} /><${Skeleton} lines=${4} /></div>` : null}
    ${!noBrain && res.error && !res.env ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="your brains" />` : null}

    ${m && !noBrain ? html`
      <ul class="brains-ledger" aria-label="Your brains">${brains.map((b, i) => html`<${BrainRow} key=${b.id} b=${b} k=${i} />`)}</ul>
      ${m.others === 0 ? html`<p class="small muted brains-alone">Only your main vault so far. Keep each part of your life or work in its own brain (life, finance, a team’s): Cairn opens the right one, and keeps private ones closed until you name them.</p>` : null}
      <div class="brains-lower">
        <${RouteTester} brains=${brains} />
        <div class="brains-side">
          <${AddBrain} onAdd=${open} />
          <${HowItWorks} />
        </div>
      </div>` : null}

    <${BrainAddDialog} open=${!!adding} mode=${adding ? adding.mode : undefined} url=${adding ? adding.url : undefined} onClose=${() => setAdding(null)} onAdded=${(result, notesOut) => {
      setAdding(null);
      invalidate('/api/brain/');
      res.reload();
      toast({ tone: 'ok', title: `${result && result.created ? 'Created and added' : 'Added'} ${result ? result.id : 'the brain'}`,
        body: notesOut.length ? notesOut.join(' ') : 'Its row is in the list. Open it to set it up and read its notes.' });
    }} />
  </div>`;
}

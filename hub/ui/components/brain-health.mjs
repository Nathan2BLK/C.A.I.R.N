// Brain health: a slim instrument strip (indexed notes, lint, notes left out of search, hidden private notes,
// last index time) and the details drawer behind it. Reads the healthModel() view of GET /api/brain/health.
import { html } from '../vendor/preact-htm.mjs';
import { href } from '../lib/router.mjs';
import { fmtInt, relTime, plural, fmtDateTime, plainNote } from '../lib/format.mjs';
import { Badge, Freshness } from './badge.mjs';
import { Button, CommandHint } from './controls.mjs';
import { runAction } from '../lib/ui.mjs';
import { ErrorState } from './states.mjs';
import { Icon } from './icons.mjs';
import { StatStrip } from './page.mjs';
import { Term } from './term.mjs';

export const REINDEX_CMD = 'cairn brain index';
const INDEX_STALE_MIN = 7 * 1440; // an index a week older than the notes is worth a look

/**
 * <BrainHealthStrip res={useResource('/api/brain/health')} h={healthModel(env)} hidden={n} showRestricted onDetails={(focus) => …} />
 * The shared StatStrip; every stat opens the details drawer, the private-notes stat opens Settings.
 * Note counts are the notes you can see, the same number as Home and the list below.
 */
export function BrainHealthStrip({ res, h, hidden, showRestricted, onDetails }) {
  // Loading: the same strip with the same labels, so nothing below moves when the numbers arrive.
  if (res.status === 'loading' && !res.env) {
    return html`<${StatStrip} className="bh-strip" label="Brain health (loading)" items=${['Notes', 'Note checks', 'Working notes left out', 'Private notes hidden', 'Last indexed']
      .map((label) => ({ id: label, label, value: '–', tone: 'neutral', hint: 'Loading…' }))} />`;
  }
  if (!res.env) return html`<section class="bh-strip is-error" aria-label="Brain health"><${ErrorState} compact error=${res.error} onRetry=${res.reload} what="brain health" /></section>`;
  const old = h.lastIndexed && (Date.now() - new Date(h.lastIndexed).getTime()) / 60000 > INDEX_STALE_MIN;
  const indexTone = h.noIndex || h.indexed === null ? 'warn' : h.notIndexed ? 'warn' : 'ok';
  const lintTone = h.errors ? 'error' : h.warnings ? 'warn' : 'ok';
  const items = [
    { id: 'index', label: 'Notes', tone: indexTone, onClick: () => onDetails('index'),
      value: fmtInt(h.visible ?? h.eligible),
      hint: h.noIndex ? 'No search index yet: the first search builds it' : h.indexed === null ? 'Search index state unknown' : h.notIndexed ? `${plural(h.notIndexed, 'note')} not in the search index yet` : 'All in the search index' },
    { id: 'lint', label: 'Note checks', tone: lintTone, onClick: () => onDetails('lint'),
      value: h.errors ? plural(h.errors, 'error') : h.warnings ? plural(h.warnings, 'warning') : 'All clear',
      hint: h.errors && h.warnings ? `and ${plural(h.warnings, 'warning')}; see which notes` : h.errors || h.warnings ? 'See which notes and why' : 'No errors, no warnings' },
    { id: 'skipped', label: 'Working notes left out', tone: h.skippedCount ? 'neutral' : 'ok', onClick: () => onDetails('skipped'),
      value: fmtInt(h.skippedCount), hint: h.skippedCount ? 'Drafts kept out of search on purpose' : 'Nothing left out' },
    showRestricted
      ? { id: 'private', label: 'Private notes', tone: 'warn', value: 'Shown', href: href('settings'), hint: 'Hide them in Settings' }
      : { id: 'private', label: 'Private notes hidden', tone: 'neutral', value: fmtInt(hidden), href: hidden ? href('settings') : undefined, hint: hidden ? 'Show them in Settings' : 'None in this vault' },
    { id: 'indexed', label: 'Last indexed', tone: !h.lastIndexed || old ? 'warn' : 'ok', onClick: () => onDetails('index'),
      value: h.lastIndexed ? relTime(h.lastIndexed) : 'Never', hint: `Rebuild: ${REINDEX_CMD}` },
  ];
  return html`<${StatStrip} className="bh-strip" label="Brain health" items=${items} />`;
}

/** Rebuild the search index: the brain-index action (preview first, then a background job; the brain data refreshes after). */
export const rebuildIndex = () => runAction('brain-index', { label: 'Rebuild brain index', invalidates: ['/api/brain/'] });

/** Drawer body: what each health number means, with the lists behind it. `focus` scrolls a part into view. */
export function BrainHealthDetails({ h, hidden, showRestricted }) {
  return html`<div class="bh-details">
    <section class="bh-part" aria-labelledby="bh-active-h">
      <h3 id="bh-active-h" class="bh-part-head"><${Icon} name="brain" size=${16} />Active brain</h3>
      <p class="muted">${h.activeBrain.id
        ? html`Reading <code>${h.activeBrain.id}</code> (${h.activeBrain.kind ?? 'unknown kind'}, ${h.activeBrain.access ?? 'unknown access'}).`
        : 'Reading your own vault.'}</p>
      <a class="card-link" href="#/brain?brains=1">Your brains<${Icon} name="arrowRight" size=${14} /></a>
    </section>

    <section class="bh-part" id="bh-index" aria-labelledby="bh-index-h">
      <h3 id="bh-index-h" class="bh-part-head"><${Icon} name="search" size=${16} />Search index</h3>
      <p class="muted">Search reads a local index of your notes in <code>_brain/cache</code>. It is rebuilt when you run <code>${REINDEX_CMD}</code>, and the first search builds it if it is missing. Notes changed after the last build are found again after a re-index.</p>
      <dl class="facts">
        <div><dt>In the index</dt><dd class="num">${h.indexed === null ? 'Unknown' : fmtInt(h.indexed)}</dd></div>
        <div><dt>Knowledge notes</dt><dd><span class="num">${fmtInt(h.eligible)}</span>${h.hidden || hidden ? html`<span class="faint small">including ${plural(hidden || h.hidden, 'private note')}</span>` : null}</dd></div>
        <div><dt>Shown to you</dt><dd class="num">${fmtInt(h.visible)}</dd></div>
        <div><dt>Files scanned</dt><dd class="num">${fmtInt(h.files)}</dd></div>
        <div><dt>Index type</dt><dd>${h.backend ? html`<code>${h.backend}</code>` : 'None yet'}</dd></div>
        <div><dt>Last built</dt><dd>${h.lastIndexed ? html`<span>${relTime(h.lastIndexed)}</span><span class="faint small num">${fmtDateTime(h.lastIndexed)}</span>` : 'Never'}</dd></div>
        <div><dt>Last scan</dt><dd>${h.scannedAt ? html`<${Freshness} at=${h.scannedAt} staleAfter=${1440} prefix="Scanned" />` : '–'}${h.scanMs !== null ? html`<span class="faint small num">${fmtInt(h.scanMs)} ms</span>` : null}</dd></div>
      </dl>
      <div class="row bh-actions">
        <${Button} size="sm" variant="secondary" icon="refresh" onClick=${rebuildIndex}>Rebuild the index…</${Button}>
        <${CommandHint} cmd=${REINDEX_CMD} />
      </div>
      <p class="faint small">Rebuilding reads every note again and writes only the index in <code>_brain/cache</code>. You see what it runs before it starts.</p>
    </section>

    <section class="bh-part" id="bh-lint" aria-labelledby="bh-lint-h">
      <h3 id="bh-lint-h" class="bh-part-head"><${Icon} name="check" size=${16} /><${Term} id="lint">Note checks</${Term}></h3>
      <p class="muted">Note checks (lint) look at each note’s frontmatter: required fields, known values, notes not verified for a long time. Errors can hide a note from search or from agents.</p>
      ${h.configError ? html`<p class="bh-problem"><${Badge} tone="error">Vault settings</${Badge}> ${h.configError}</p>` : null}
      ${h.groups.length === 0
        ? html`<p class="bh-empty"><${Icon} name="check" size=${14} /> ${h.errors || h.warnings ? 'The problems are all on private notes, which are not listed here.' : 'No problems found.'}</p>`
        : html`<ul class="bh-list">
          ${h.groups.map((g) => html`<li>
            <${Badge} tone=${g.severity === 'error' ? 'error' : 'warn'}>${g.severity === 'error' ? 'Error' : 'Warning'}</${Badge}>
            <div class="bh-item">
              <span>${g.items.length > 1 ? `${plural(g.items.length, 'problem')} on this note:` : g.items[0].text}</span>
              ${g.items.length > 1 ? html`<ul class="bh-sublist">${g.items.map((f) => html`<li>${f.text}</li>`)}</ul>` : null}
              ${g.fix ? html`<div class="faint small">${g.fix}</div>` : null}
              ${g.path ? html`<code class="faint">${g.path}</code>` : null}
            </div>
          </li>`)}
        </ul>`}
      ${h.errors + h.warnings > h.findings.length && h.findings.length ? html`<p class="faint small">Showing ${fmtInt(h.findings.length)} of ${fmtInt(h.errors + h.warnings)}; problems on private notes are counted but not listed.</p>` : null}
      <${CommandHint} cmd="cairn brain lint --json" />
    </section>

    <section class="bh-part" id="bh-skipped" aria-labelledby="bh-skipped-h">
      <h3 id="bh-skipped-h" class="bh-part-head"><${Icon} name="eyeOff" size=${16} /><${Term} id="raw">Working notes</${Term}> left out of search</h3>
      <p class="muted">Working files inside <code>Tickets</code>, <code>Workstreams</code> and <code>Inbox</code> (analysis, drafts, captures) stay out of search on purpose, so agents find curated knowledge first. Each ticket or workstream keeps one hub note that is searchable. To make a working file searchable, promote what it teaches into a knowledge note.</p>
      ${h.skipped.length
        ? html`<ul class="bh-list">${h.skipped.map((s) => html`<li><span class="kind-tag">${s.typeLabel}</span><code class="bh-path">${s.path}</code></li>`)}</ul>`
        : html`<p class="bh-empty"><${Icon} name="check" size=${14} /> No typed note is left out.</p>`}
      ${h.skippedCount > h.skipped.length ? html`<p class="faint small">Showing ${fmtInt(h.skipped.length)} of ${fmtInt(h.skippedCount)}. Run <code>${REINDEX_CMD}</code> to list them all.</p>` : null}
    </section>

    <section class="bh-part" aria-labelledby="bh-private-h">
      <h3 id="bh-private-h" class="bh-part-head"><${Icon} name="shield" size=${16} />Private notes</h3>
      <p class="muted">${showRestricted
        ? 'Private notes (privacy: red) are shown on this laptop because Settings allow it. They still never reach agents, exports or shares.'
        : hidden
          ? `${plural(hidden, 'private note')} (privacy: red) ${hidden === 1 ? 'is' : 'are'} hidden here, from agents and from exports. You can show them on this laptop in Settings.`
          : 'No note in this vault is marked private (privacy: red).'}</p>
      <a class="card-link" href=${href('settings')}>Open Settings<${Icon} name="arrowRight" size=${14} /></a>
    </section>

    ${h.notes.length ? html`<section class="bh-part" aria-labelledby="bh-notes-h">
      <h3 id="bh-notes-h" class="bh-part-head"><${Icon} name="info" size=${16} />Also reported</h3>
      <ul class="bh-notes">${h.notes.map((n) => html`<li>${plainNote(n)}</li>`)}</ul>
    </section>` : null}
  </div>`;
}

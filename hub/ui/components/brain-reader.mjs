// Brain reader: opens one note progressively. Summary first, then the outline, then one section at a time
// (GET /api/brain/note?mode=outline, then mode=section). Used as the Brain screen's reading pane and in the drawer.
import { html, useState, useEffect } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { href } from '../lib/router.mjs';
import { readerModel, sectionText } from '../lib/model-brain.mjs';
import { relDay } from '../lib/format.mjs';
import { Badge } from './badge.mjs';
import { Button, IconButton, CommandHint } from './controls.mjs';
import { EmptyState, ErrorState, Skeleton } from './states.mjs';
import { Icon } from './icons.mjs';
import { toast } from './toast.mjs';
import { Markdown } from './brain-markdown.mjs';

const enc = encodeURIComponent;
// `brain` (optional) reads a note of another brain without switching (GET /api/brain/note?brain=).
export const noteUrl = (path, mode = 'outline', section, brain) => `/api/brain/note?path=${enc(path)}&mode=${mode}${section ? `&section=${enc(section)}` : ''}${brain ? `&brain=${enc(brain)}` : ''}`;

/** Copy text to the clipboard and say so; falls back to a toast that shows the text to copy by hand. */
export async function copyText(value, what) {
  try {
    await navigator.clipboard.writeText(value);
    toast({ tone: 'ok', title: `${what} copied`, body: value, timeout: 3500 });
  } catch {
    toast({ tone: 'warn', title: 'The browser blocked the clipboard', body: `Select and copy it by hand: ${value}`, timeout: 9000 });
  }
}

/** Badges for a note: classification and privacy, each a word plus a shield glyph. */
export function NoteBadges({ n }) {
  return html`${n.classification ? html`<${Badge} tone=${n.classification.tone} icon="shield" title=${n.classification.hint}>${n.classification.label}</${Badge}>` : null}
    ${n.privacy ? html`<${Badge} tone=${n.privacy.tone} icon="eyeOff" title=${n.privacy.hint}>${n.privacy.label}</${Badge}>` : null}`;
}

function SectionBody({ path, title, onWiki, brain }) {
  const res = useResource(noteUrl(path, 'section', title, brain));
  if (res.status === 'loading' || res.status === 'idle') return html`<div class="reader-section-body" aria-busy="true"><${Skeleton} lines=${4} label=${`Loading ${title}`} /></div>`;
  if (res.status === 'error') return html`<div class="reader-section-body"><${ErrorState} compact error=${res.error} onRetry=${res.reload} what=${`the section “${title}”`} /></div>`;
  const body = sectionText(res.env, title);
  if (body === null) return html`<p class="reader-section-body faint small">This section could not be read here. Open the note in Obsidian to read it.</p>`;
  if (!body.trim()) return html`<p class="reader-section-body faint small">This heading has no text of its own; its content is in the sections below it.</p>`;
  return html`<div class="reader-section-body"><${Markdown} text=${body} topLevel=${4} onWiki=${onWiki} /></div>`;
}

/**
 * <BrainReader note={{path, title, type, summary, classification, updated}} onOpenNote={(target) => …} onClose? inDrawer? brain? />
 * `brain` reads the note from that brain (id, or 'own') instead of the active one.
 * Give it key={path} so the open section resets when another note opens.
 */
export function BrainReader({ note, onOpenNote, onClose, inDrawer = false, brain = null }) {
  const res = useResource(noteUrl(note.path, 'outline', undefined, brain));
  const [open, setOpen] = useState(null);
  useEffect(() => { setOpen(null); }, [note.path]);

  const restricted = res.error && (res.error.code === 'restricted' || res.error.status === 403);
  if (restricted) {
    return html`<article class=${`reader ${inDrawer ? 'is-drawer' : ''}`} aria-label="Private note">
      ${!inDrawer && onClose ? html`<div class="reader-close"><${IconButton} icon="close" label="Close the note" onClick=${onClose} /></div>` : null}
      <${EmptyState} icon="shield" title="This note is private"
        body="It is marked privacy: red, so Cairn hides it from this screen, from agents and from exports. You can allow private notes on this laptop in Settings."
        action=${{ label: 'Open Settings', href: href('settings') }} />
    </article>`;
  }
  if (res.status === 'error') {
    const missing = res.error && res.error.status === 404;
    return html`<article class=${`reader ${inDrawer ? 'is-drawer' : ''}`} aria-label="Note">
      ${!inDrawer && onClose ? html`<div class="reader-close"><${IconButton} icon="close" label="Close the note" onClick=${onClose} /></div>` : null}
      ${missing
        ? html`<${EmptyState} icon="note" title="This note was not found" body=${`No note in the brain matches “${note.title || note.path}”. It may have been renamed or moved, or the link points to a note nobody has written yet. Search for it by its words instead.`} />`
        : html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="this note" />`}
    </article>`;
  }

  const loading = res.status === 'loading' || res.status === 'idle';
  const n = readerModel(res.env, note);
  const toggle = (title) => setOpen((cur) => (cur === title ? null : title));
  const cmd = `cairn brain get "${n.title}" --summary`;

  return html`<article tabindex="-1" class=${`reader ${inDrawer ? 'is-drawer' : ''}`} aria-labelledby=${inDrawer ? undefined : 'reader-title'} aria-label=${inDrawer ? n.title : undefined} aria-busy=${loading ? 'true' : undefined}>
    <header class="reader-head">
      <div class="reader-meta">
        ${n.type ? html`<span class="kind-tag" title=${n.typeHint}>${n.typeLabel}</span>` : null}
        <${NoteBadges} n=${n} />
        ${n.updated ? html`<span class="faint small">Updated ${relDay(n.updated)}</span>` : null}
      </div>
      ${!inDrawer ? html`<h2 id="reader-title" class="reader-title">${n.title}</h2>` : null}
      ${!inDrawer && onClose ? html`<div class="reader-close"><${IconButton} icon="close" label="Close the note" onClick=${onClose} /></div>` : null}
    </header>

    <section class="reader-step" aria-labelledby="reader-sum">
      <h3 id="reader-sum" class="reader-step-head">Summary</h3>
      ${n.summary ? html`<p class="reader-summary">${n.summary}</p>` : html`<p class="faint">This note has no summary yet. The brain keeper adds one when it next curates the note.</p>`}
    </section>

    <section class="reader-step" aria-labelledby="reader-outline">
      <h3 id="reader-outline" class="reader-step-head">In this note${!loading && n.sections.length ? html` <span class="reader-count num">${n.sections.length}</span>` : null}</h3>
      ${loading ? html`<${Skeleton} lines=${4} label="Loading the outline" />` : n.sections.length ? html`
        <p class="faint small reader-hint">Open a section to read it. Cairn loads one section at a time.</p>
        <ol class="reader-outline">
          ${n.sections.map((s, i) => {
            const isOpen = open === s.title;
            const id = `sec-${i}`;
            return html`<li class=${`reader-sec level-${s.level} ${isOpen ? 'is-open' : ''}`}>
              <button type="button" class="reader-sec-btn" aria-expanded=${String(isOpen)} aria-controls=${id} onClick=${() => toggle(s.title)}>
                <${Icon} name="chevronRight" size=${14} className="reader-chevron" />
                <span>${s.title}</span>
              </button>
              <div id=${id} class="reader-sec-panel" hidden=${!isOpen}>${isOpen ? html`<${SectionBody} path=${n.path} title=${s.title} onWiki=${onOpenNote} brain=${brain} />` : null}</div>
            </li>`;
          })}
        </ol>` : n.whole ? html`
        <p class="faint small reader-hint">This note has no sections. Read it in one piece.</p>
        ${open === n.whole
          ? html`<div class="reader-whole"><${SectionBody} path=${n.path} title=${n.whole} onWiki=${onOpenNote} brain=${brain} /></div>`
          : html`<${Button} size="sm" icon="note" onClick=${() => setOpen(n.whole)}>Read the whole note</${Button}>`}` : html`
        <p class="faint small">This note has no headings, so Cairn cannot open it in parts. Open it in Obsidian to read it.</p>`}
    </section>

    <footer class="reader-foot">
      <div class="reader-path">
        <span class="faint small">In your vault</span>
        <code class="reader-path-text" title=${n.path}>${n.path}</code>
        <${IconButton} icon="copy" size="sm" label="Copy the note path" onClick=${() => copyText(n.path, 'Path')} />
      </div>
      <div class="reader-actions">
        ${n.obsidianUri
          ? html`<a class="btn btn-primary btn-sm" href=${n.obsidianUri}><${Icon} name="external" size=${16} /><span>Open in Obsidian</span></a>`
          : html`<span class="faint small">Obsidian stays the editor: open this path in your vault to change the note.</span>`}
        <${CommandHint} cmd=${cmd} />
      </div>
    </footer>
  </article>`;
}

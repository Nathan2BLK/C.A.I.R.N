// Creations: what the sessions produced, as cards that show the real thing (the first lines of a document, the first
// cells of a table, the picture). One opens beside the page; its file opens in its own app or folder from there.
// Used by the page of all creations, by a project and by the side panel of a session.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { CREATION_WORDS, creationFilters, creationSource, creationTitle, excerptLines, fileSize, parseTable, WHY_NOT_SHOWN } from '../lib/model-ws-projects.mjs';
import { plural, relTime } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { Button } from './controls.mjs';
import { Drawer } from './overlay.mjs';
import { ErrorState, Skeleton } from './states.mjs';
import { Icon } from './icons.mjs';
import { Markdown } from './brain-markdown.mjs';
import { toast } from './toast.mjs';

const STEP = 60;
const KIND_ICONS = { document: 'note', page: 'layout', table: 'usage', picture: 'eye', diagram: 'route', slides: 'editor', code: 'terminal' };

/** Creations of a scope, asked again when `refresh` changes; what is on screen stays while the next answer comes. */
function useCreations({ project = null, session = null, kind = '', limit, refresh }) {
  const [res, setRes] = useState({ status: 'loading', data: null, error: null });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    const query = new URLSearchParams({ limit: String(limit), ...(project ? { project } : {}), ...(session ? { session } : {}), ...(kind ? { kind } : {}) });
    // A short wait: several files written in a row ask once.
    const timer = setTimeout(async () => {
      try {
        const env = await workspaceRequest(`/api/workspace/creations?${query}`);
        if (alive) setRes({ status: 'ready', data: env.data, error: null });
      } catch (error) { if (alive) setRes((r) => (r.data ? r : { status: 'error', data: null, error })); }
    }, res.data ? 400 : 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [project, session, kind, limit, refresh, again]);
  return { ...res, reload: () => setAgain((n) => n + 1) };
}

/** A picture's thumbnail, read only once the card is on screen. */
function Thumb({ creation }) {
  const box = useRef(null);
  const [data, setData] = useState(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined' || creation.size > 1_500_000) return undefined;
    let alive = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      workspaceRequest(`/api/workspace/creations/${creation.id}`).then((env) => { if (alive) setData(env.data.content.data ?? null); }, () => {});
    }, { rootMargin: '200px' });
    observer.observe(el);
    return () => { alive = false; observer.disconnect(); };
  }, [creation.id, creation.at]);
  return html`<span ref=${box} class="wc-art is-picture">${data ? html`<img src=${data} alt="" />` : html`<${Icon} name=${KIND_ICONS[creation.kind]} size=${28} />`}</span>`;
}

function Art({ creation: c }) {
  if (c.missing) return html`<span class="wc-art is-gone"><${Icon} name=${KIND_ICONS[c.kind]} size=${28} /></span>`;
  if (c.picture) return html`<${Thumb} creation=${c} />`;
  if (c.kind === 'code') return html`<span class="wc-art is-code">${c.files.slice(0, 6).map((f) => html`<span key=${f.rel}>${f.rel}</span>`)}</span>`;
  if (c.kind === 'table' && c.excerpt) {
    const table = parseTable(c.excerpt, /\.tsv$/i.test(c.name) ? '\t' : ',', 6);
    return html`<span class="wc-art is-table"><table aria-hidden="true"><tbody>${[table.head, ...table.rows].slice(0, 5).map((row, i) => html`<tr key=${i}>${row.slice(0, 4).map((cell, n) => html`<td key=${n}>${cell}</td>`)}</tr>`)}</tbody></table></span>`;
  }
  const lines = c.kind === 'document' && c.excerpt ? excerptLines(c.excerpt) : [];
  if (lines.length) return html`<span class="wc-art is-sheet"><span class="wc-sheet">${lines.map((line, i) => html`<span key=${i} class=${line.heading ? 'is-heading' : ''}>${line.text}</span>`)}</span></span>`;
  return html`<span class="wc-art"><${Icon} name=${KIND_ICONS[c.kind]} size=${28} /></span>`;
}

function Content({ creation, content }) {
  if (content.as === 'none') return html`<p class="wc-none">${WHY_NOT_SHOWN[content.why] || WHY_NOT_SHOWN.format}</p>`;
  if (content.as === 'picture') return html`<img class="wc-picture" src=${content.data} alt=${creationTitle(creation)} />`;
  const table = content.as === 'table' ? parseTable(content.text, content.separator) : null;
  return html`
    ${content.masked ? html`<p class="wc-note"><${Icon} name="shield" size=${14} />${plural(content.masked, 'value')} that ${content.masked === 1 ? 'looks' : 'look'} like a password or key ${content.masked === 1 ? 'is' : 'are'} hidden here. The file itself is unchanged.</p>` : null}
    ${table ? html`<div class="md-table-wrap wc-table"><table class="md-table"><thead><tr>${table.head.map((cell, i) => html`<th key=${i} scope="col">${cell}</th>`)}</tr></thead>
        <tbody>${table.rows.map((row, i) => html`<tr key=${i}>${table.head.map((_, n) => html`<td key=${n}>${row[n] ?? ''}</td>`)}</tr>`)}</tbody></table></div>`
      : content.as === 'markdown' ? html`<${Markdown} text=${content.text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')} topLevel=${3} />` : html`<pre class="ws-output wc-text">${content.text}</pre>`}
    ${content.cut || table?.more ? html`<p class="wc-note"><${Icon} name="info" size=${14} />Only the beginning is shown. Open the file to see it all.</p>` : null}`;
}

function CreationDrawer({ creation: c, onClose }) {
  const [res, setRes] = useState({ status: 'loading', data: null, error: null });
  const [opening, setOpening] = useState(null);
  const load = async () => {
    setRes({ status: 'loading', data: null, error: null });
    try { const env = await workspaceRequest(`/api/workspace/creations/${c.id}`); setRes({ status: 'ready', data: env.data, error: null }); } catch (error) { setRes({ status: 'error', data: null, error }); }
  };
  const isCode = c.kind === 'code';
  useEffect(() => { if (!isCode) load(); }, [c.id]);
  const open = async (how) => {
    setOpening(how);
    try { await workspaceRequest(`/api/workspace/creations/${c.id}/open`, { open: how }); } catch (error) { toast({ tone: 'error', title: how === 'folder' ? 'The folder did not open' : 'The file did not open', body: error.message }); }
    setOpening(null);
  };
  const gone = c.missing || res.data?.creation?.missing;
  return html`<${Drawer} open title=${creationTitle(c)} subtitle=${isCode ? plural(c.fileCount, 'file') : [CREATION_WORDS[c.kind].one, c.rel, fileSize(c.size)].filter(Boolean).join(', ')} onClose=${onClose}
    actions=${isCode || gone ? null : html`<${Button} variant="primary" icon="external" busy=${opening === 'file'} onClick=${() => open('file')}>${c.kind === 'page' ? 'Open in the browser' : 'Open in its app'}</${Button}>
      <${Button} variant="secondary" busy=${opening === 'folder'} onClick=${() => open('folder')}>Show in its folder</${Button}>`}>
    <div class="wc-view">
      <p class="wc-from">${c.isNew ? 'Made in' : 'Changed in'} ${c.sessions.map((s, i) => html`${i ? ', ' : ''}<a key=${s.id} href=${`#/workspace/${s.id}`} onClick=${onClose}>${s.name}</a>`)}</p>
      ${isCode ? html`<ul class="ws-files wc-files">${c.files.map((f) => html`<li key=${f.rel} class="code" title=${f.rel}>${f.rel}${f.isNew ? html` <span class="ws-tag">new</span>` : null}</li>`)}</ul>
        ${c.fileCount > c.files.length ? html`<p class="wc-note">And ${plural(c.fileCount - c.files.length, 'more file')}.</p>` : null}` : null}
      ${!isCode && res.status === 'loading' ? html`<${Skeleton} lines=${8} />` : null}
      ${res.status === 'error' ? html`<${ErrorState} error=${res.error} onRetry=${load} what="this creation" compact />` : null}
      ${res.data ? html`<${Content} creation=${c} content=${res.data.content} />` : null}
    </div>
  </${Drawer}>`;
}

/**
 * <Creations project | session refresh compact />: the gallery. `project`: a project id, or 'none' for chats without
 * a folder; neither: everything. `refresh`: changes when the listing may have changed.
 */
export function Creations({ project = null, session = null, refresh = '', compact = false, hint = true }) {
  const [kind, setKind] = useState('');
  const [limit, setLimit] = useState(STEP);
  const [shown, setShown] = useState(null);
  const now = useNow(60000);
  const res = useCreations({ project, session, kind, limit, refresh });
  if (res.status === 'loading') return html`<${Skeleton} lines=${compact ? 3 : 6} block=${!compact} />`;
  if (res.status === 'error') return html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="the creations" compact />`;
  const { creations, total, counts, outside } = res.data;
  const filters = compact ? [] : creationFilters(counts);
  const empty = session ? 'Nothing yet. Documents, pictures, tables and code this session writes appear here.' : 'Nothing yet. Documents, pictures, tables and code your sessions write appear here.';
  return html`<div class=${`wc ${compact ? 'is-compact' : ''}`}>
    ${filters.length ? html`<div class="wc-filters" role="group" aria-label="Kind of creation">${filters.map((f) => html`<button key=${f.value} type="button" aria-pressed=${String(f.value === kind)} class=${f.value === kind ? 'is-on' : ''} onClick=${() => { setKind(f.value); setLimit(STEP); }}>${f.label}<span class="ws-count">${f.count}</span></button>`)}</div>` : null}
    ${creations.length ? html`<ul class="wc-grid">${creations.map((c) => html`<li key=${c.id}><button type="button" class=${`wc-card ${c.missing ? 'is-gone' : ''}`} onClick=${() => setShown(c)}>
      <${Art} creation=${c} />
      <span class="wc-title">${creationTitle(c)}</span>
      <span class="wc-meta">${c.missing ? 'No longer in its folder' : c.kind === 'code' ? plural(c.fileCount, 'file') : c.rel}</span>
      ${session ? null : html`<span class="wc-meta">${creationSource(c)}${c.at ? `, ${relTime(c.at, now)}` : ''}</span>`}
    </button></li>`)}</ul>` : html`<p class="wo-none">${empty}</p>`}
    ${total > creations.length ? html`<button type="button" class="link-btn wo-more" onClick=${() => setLimit((n) => n + STEP)}>Show more of ${total}</button>` : null}
    ${hint ? html`<p class="wc-hint">These are your real files, where they are; Cairn keeps no copy. A file made by a command in a project folder is not listed: the tools do not report it.${outside ? ` ${plural(outside, 'file')} outside the folder of ${outside === 1 ? 'its' : 'their'} session ${outside === 1 ? 'is' : 'are'} left out.` : ''}</p>` : null}
    ${shown ? html`<${CreationDrawer} creation=${shown} onClose=${() => setShown(null)} />` : null}
  </div>`;
}

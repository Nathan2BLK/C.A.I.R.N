// The search box of the brain map: answers as you type, ranked, from the names first and then from the text of
// the notes. Up and Down light the result on the map, Enter goes to it. A combobox, like the command palette.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { get } from '../lib/api.mjs';
import { MAP_RESULTS, TEXT_MIN, WHERE_WORD, markParts, searchMap } from '../lib/map-search.mjs';
import { fmtInt, plural } from '../lib/format.mjs';
import { Kbd } from './controls.mjs';
import { Icon } from './icons.mjs';

const enc = encodeURIComponent;
const WAIT_MS = 180;

/** Asks the brain's own search for the notes whose text says it. The last question wins; a refusal leaves the names. */
function useTextHits(query, brain) {
  const term = query.trim().slice(0, 200);
  const [st, setSt] = useState({ status: 'idle', hits: null, term: '' });
  useEffect(() => {
    if (term.length < TEXT_MIN) { setSt({ status: 'idle', hits: null, term: '' }); return undefined; }
    let live = true;
    setSt((s) => ({ ...s, status: 'loading' }));
    const t = setTimeout(async () => {
      try {
        const env = await get(`/api/brain/search?q=${enc(term)}&limit=40&brain=${enc(brain)}`);
        if (live) setSt({ status: 'ready', hits: env.data.results || [], term });
      } catch { if (live) setSt({ status: 'error', hits: null, term }); }
    }, WAIT_MS);
    return () => { live = false; clearTimeout(t); };
  }, [term, brain]);
  // Answers to an earlier question never mix with the words typed now.
  return { status: st.status, hits: st.term === term ? st.hits : null };
}

/** The search of the map: what was typed, the ranked answers, and which one the arrow keys are on. */
export function useMapSearch(base, query, brain) {
  const text = useTextHits(base ? query : '', brain);
  const found = useMemo(() => (base ? searchMap(base, query, text.hits) : { hits: [], off: [], terms: [] }), [base, query, text.hits]);
  return { ...found, status: text.status };
}

const Marked = ({ text, terms }) => markParts(text, terms).map((p) => (p.hit ? html`<mark class="bn-hl">${p.text}</mark>` : p.text));

export function MapSearch({ base, view, query, onQuery, found, inputRef, onPick, onRead, onMark }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const box = useRef(null);
  const on = found.hits.filter((h) => view.visible[h.i]);
  const rows = [...on.slice(0, MAP_RESULTS).map((h) => ({ ...h, n: base.nodes[h.i] })), ...found.off.slice(0, 4).map((r) => ({ i: -1, where: 'text', n: r, off: true }))];
  const away = found.hits.length - on.length;
  const showing = open && query.trim().length > 0;
  const move = (k) => { setAt(k); onMark(k >= 0 && rows[k] && !rows[k].off ? rows[k].i : -1); };
  const close = () => { setOpen(false); setAt(-1); onMark(-1); };
  const choose = (r) => { close(); if (r.off) onRead(r.n); else onPick(r.i); };
  useEffect(() => { setAt(-1); onMark(-1); }, [query]);
  useEffect(() => {
    if (!showing) return undefined;
    const away2 = (e) => { if (box.current && !box.current.contains(e.target)) close(); };
    document.addEventListener('pointerdown', away2, true);
    return () => document.removeEventListener('pointerdown', away2, true);
  }, [showing]);
  useEffect(() => { const el = box.current && box.current.querySelector('.bm-hit.is-on'); if (el) el.scrollIntoView({ block: 'nearest' }); }, [at]);

  const onKey = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!showing) { setOpen(true); return; }
      if (rows.length) move(e.key === 'ArrowDown' ? (at + 1) % rows.length : (at <= 0 ? rows.length : at) - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = rows[Math.max(0, at)];
      if (r) choose(r);
    } else if (e.key === 'Escape' && (showing || query)) {
      // Once closes the list and keeps the notes lit; again empties the box.
      e.preventDefault(); e.stopPropagation();
      if (showing) close(); else onQuery('');
    } else if (e.key === 'Tab') close();
  };

  return html`<div class="bm-search" role="search" ref=${box}>
    <${Icon} name="search" size=${16} />
    <input id="bm-q" ref=${inputRef} type="search" role="combobox" autocomplete="off" spellcheck="false" maxlength="120" placeholder="Find a note…"
      aria-label="Find a note on the map, by name or by what it says" aria-expanded=${String(showing)} aria-controls="bm-hits" aria-autocomplete="list"
      aria-activedescendant=${showing && at >= 0 ? `bm-hit-${at}` : undefined} value=${query}
      onFocus=${() => setOpen(true)} onInput=${(e) => { setOpen(true); onQuery(e.currentTarget.value); }} onKeyDown=${onKey} />
    ${query ? html`<span class="small faint num bm-search-count" role="status">${plural(on.length, 'note')}</span>` : html`<span aria-hidden="true"><${Kbd}>/</${Kbd}></span>`}
    ${showing ? html`<div class="bm-hits">
      <ul id="bm-hits" role="listbox" aria-label="Notes found">
        ${rows.map((r, k) => html`<li key=${r.off ? r.n.path : r.n.id} id=${`bm-hit-${k}`} role="option" aria-selected=${String(k === at)} class=${`bm-hit ${k === at ? 'is-on' : ''}`}
          onPointerMove=${() => { if (at !== k) move(k); }} onClick=${() => choose(r)}>
          <span class="bm-hit-title truncate"><${Marked} text=${r.n.title} terms=${found.terms} /></span>
          <span class="bm-hit-meta faint small">${r.n.wanted ? 'not written yet' : r.n.type}${WHERE_WORD[r.where] ? `, ${WHERE_WORD[r.where]}` : ''}${r.off ? ', not on this map' : ''}</span>
          ${r.where !== 'title' && r.n.summary ? html`<span class="bm-hit-sum small truncate"><${Marked} text=${r.n.summary} terms=${found.terms} /></span>` : null}
        </li>`)}
      </ul>
      ${!rows.length ? html`<p class="bm-hits-note small muted">${found.status === 'loading' ? 'Searching the text of the notes…' : 'No note says that. Try fewer words.'}</p>` : null}
      <p class="bm-hits-foot small faint">
        ${on.length > MAP_RESULTS ? html`<span>${fmtInt(on.length - MAP_RESULTS)} more lit on the map</span>` : null}
        ${away > 0 ? html`<span>${fmtInt(away)} hidden by the filters or the local graph</span>` : null}
        ${found.status === 'error' ? html`<span>Names only: the text could not be searched</span>` : null}
        ${rows.length ? html`<span class="bm-hits-keys"><${Kbd}>↑</${Kbd}><${Kbd}>↓</${Kbd}> show on the map <${Kbd}>Enter</${Kbd}> go</span>` : null}
      </p>
    </div>` : null}
  </div>`;
}

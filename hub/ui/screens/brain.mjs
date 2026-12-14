// Brain: find and read what the team knows. Search first (as you type, type filters with counts, arrow keys),
// a reading pane that opens a note progressively, a browse mode when the search is empty, and the index health.
// Reads /api/brain/context, /search, /note and /health through lib/model-brain.mjs. Obsidian stays the editor.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { get } from '../lib/api.mjs';
import { useResource, useStore, useMediaQuery, invalidate } from '../lib/hooks.mjs';
import { settings } from '../lib/settings.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { href } from '../lib/router.mjs';
import { contextModel, searchModel, healthModel, typePlural, typeLabel, NOTE_TYPES } from '../lib/model-brain.mjs';
import { fmtInt, relDay, plural, plainNote } from '../lib/format.mjs';
import { Freshness } from '../components/badge.mjs';
import { Button, IconButton, CommandHint, Kbd } from '../components/controls.mjs';
import { EmptyState, ErrorState, Skeleton, StaleNotice } from '../components/states.mjs';
import { Icon } from '../components/icons.mjs';
import { BrainReader, NoteBadges } from '../components/brain-reader.mjs';
import { BrainHealthStrip, BrainHealthDetails } from '../components/brain-health.mjs';
import { BrainsHome } from '../components/brains-home.mjs';
import { BrainDetail } from '../components/brain-detail.mjs';
import { PageHeader } from '../components/page.mjs';
import { VaultConnect } from '../components/vault-connect.mjs';

const MIN_CHARS = 2;
const DEBOUNCE_MS = 200;
const LIMIT = 50;
const PAGE = 20; // results shown before "Show all"
const enc = encodeURIComponent;

/* ---------- URL: #/brain?q=…&type=…&note=… (read on arrival, rewritten in place, never a navigation) ---------- */
function readHashQuery() { return new URLSearchParams(location.hash.split('?')[1] || ''); }
function writeHashQuery({ q, type, note }) {
  const m = /^(#\/brain(?:\/[^?]*)?)(\?|$)/.exec(location.hash || '');
  if (!m) return;
  const p = new URLSearchParams();
  if (readHashQuery().get('tab')) p.set('tab', readHashQuery().get('tab'));
  if (q) p.set('q', q);
  if (type) p.set('type', type);
  if (note) p.set('note', note);
  const s = p.toString();
  const next = `${m[1]}${s ? `?${s}` : ''}`;
  if (location.hash !== next) history.replaceState(history.state, '', next);
}

/* ---------- Search as you type: debounced, the last answer wins, short-lived cache ---------- */
const searchCache = new Map(); // url -> {at, env}
async function cachedGet(url) {
  const hit = searchCache.get(url);
  if (hit && Date.now() - hit.at < 60000) return hit.env;
  const env = await get(url);
  searchCache.set(url, { at: Date.now(), env });
  if (searchCache.size > 60) searchCache.delete(searchCache.keys().next().value);
  return env;
}

function useSearch(q, type) {
  const term = q.trim().slice(0, 200);
  const [st, setSt] = useState({ status: 'idle' });
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    const id = ++seq.current;
    if (term.length < MIN_CHARS) { setSt({ status: 'idle' }); return undefined; }
    setSt((s) => ({ ...s, status: 'loading' }));
    const t = setTimeout(async () => {
      try {
        const base = `/api/brain/search?q=${enc(term)}&limit=${LIMIT}`;
        const [env, typedEnv] = await Promise.all([
          cachedGet(base),
          type && NOTE_TYPES.includes(type) ? cachedGet(`${base}&type=${enc(type)}`) : Promise.resolve(null),
        ]);
        if (id === seq.current) setSt({ status: 'ready', env, typedEnv, term });
      } catch (error) {
        if (id === seq.current) setSt({ status: 'error', error, term });
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [term, type, nonce]);
  return { ...st, term, retry: () => { searchCache.clear(); setNonce((n) => n + 1); } };
}

/* ---------- Small pieces ---------- */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function Highlight({ text, terms }) {
  if (!terms.length || !text) return text || null;
  const re = new RegExp(`(${terms.map(escapeRe).join('|')})`, 'gi');
  return String(text).split(re).map((part, i) => (i % 2 ? html`<mark class="bn-hl">${part}</mark>` : part));
}

function ResultItem({ r, terms, current, onOpen, onKey, onPreview, index }) {
  return html`<li>
    <button type="button" class=${`bn-result ${current ? 'is-current' : ''}`} aria-current=${current ? 'true' : undefined}
      onClick=${() => onOpen(r)} onKeyDown=${(e) => onKey(e, index)} onFocus=${() => onPreview && onPreview(r)}>
      <span class="bn-result-top">
        <span class="kind-tag" title=${r.typeHint}>${r.typeLabel}</span>
        <${NoteBadges} n=${r} />
        ${r.updated ? html`<span class="bn-result-age faint">Updated ${relDay(r.updated)}</span>` : null}
      </span>
      <span class="bn-result-title"><${Highlight} text=${r.title} terms=${terms} /></span>
      ${r.summary ? html`<span class="bn-result-sum"><${Highlight} text=${r.summary} terms=${terms} /></span>` : null}
      ${r.folder ? html`<span class="bn-result-path faint"><${Icon} name="note" size=${12} /><span class="truncate">${r.folder}</span></span>` : null}
    </button>
  </li>`;
}

function TypeChips({ chips, all, type, onType, label }) {
  return html`<div class="bn-chips" role="group" aria-label=${label}>
    <button type="button" class="bn-chip" aria-pressed=${String(!type)} onClick=${() => onType(null)}>
      <span>All</span><span class="bn-chip-count num">${fmtInt(all)}</span>
    </button>
    ${chips.map((c) => html`<button type="button" class="bn-chip" aria-pressed=${String(type === c.type)} onClick=${() => onType(type === c.type ? null : c.type)}
      title=${c.searchable ? undefined : 'Search cannot filter this type on the server; Cairn filters the results itself'}>
      <span>${c.label}</span><span class="bn-chip-count num">${fmtInt(c.count)}</span>
    </button>`)}
  </div>`;
}

function TopicBar({ value, max }) {
  const w = Math.max(2, Math.round((value / Math.max(1, max)) * 100));
  return html`<svg class="bn-topic-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
    <rect class="bn-topic-bg" x="0" y="0" width="100" height="6" rx="3" />
    <rect class="bn-topic-fill" x="0" y="0" width=${w} height="6" rx="3" />
  </svg>`;
}

function Overview({ ctx, onTopic }) {
  const max = ctx.topics.length ? ctx.topics[0].count : 1;
  return html`<aside class="bn-pane bn-overview" aria-labelledby="bn-ov-title">
    <h2 id="bn-ov-title" class="bn-pane-title">Pick a note to read it here</h2>
    <p class="muted bn-measure">The reader opens a note in steps: its summary first, then the list of its sections, then one section at a time. Nothing is edited here; Obsidian stays the editor.</p>
    <section class="bn-topics" aria-labelledby="bn-topics-h">
      <h3 id="bn-topics-h" class="bn-sub-head">Topics with the most notes</h3>
      ${ctx.topics.length
        ? html`<ul class="bn-topic-list">
          ${ctx.topics.slice(0, 8).map((t) => html`<li><button type="button" class="bn-topic" onClick=${() => onTopic(t.topic)} title=${`Search for “${t.topic}”`}>
            <span class="bn-topic-name">${t.topic}</span>
            <${TopicBar} value=${t.count} max=${max} />
            <span class="bn-topic-count num">${fmtInt(t.count)}<span class="sr-only"> notes</span></span>
          </button></li>`)}
        </ul>
        <p class="faint small">Pick a topic to search for it.</p>`
        : html`<p class="faint small">No topics yet. Notes list their topics in the <code>topics</code> field of their frontmatter.</p>`}
    </section>
  </aside>`;
}

function Head({ ctx, onHealth, onSwitchBrain }) {
  const active = ctx ? ctx.activeBrain : null;
  return html`<${PageHeader} title="Brain"
    lede="Find and read what your team knows: decisions, gotchas, procedures and systems. The notes live in your vault on this laptop; Obsidian stays the editor."
    actions=${!ctx ? html`<span class="head-reserve" aria-hidden="true"></span>` : ctx.vault ? html`
      <span class="bn-vault" title=${`Vault id ${ctx.vault.id || 'unknown'}, owner ${ctx.vault.owner || 'unknown'}, layout version ${ctx.vault.schemaVersion || 'unknown'}`}>
        <${Icon} name="brain" size=${14} /><span>Vault <strong>${ctx.vault.id || 'unnamed'}</strong></span></span>
      ${active && active.id ? html`<span class="bn-active-brain" title="The active brain: search, get and context read this by default">Reading <strong>${active.id}</strong></span>` : null}
      <span class="bn-scanned"><${Freshness} at=${ctx.scannedAt} staleAfter=${1440} prefix="Scanned" /></span>
      ${onSwitchBrain ? html`<${Button} size="sm" variant="ghost" icon="brain" onClick=${onSwitchBrain} title="See all your brains, add one, or read another one here">Your brains</${Button}>` : null}
      ${onHealth ? html`<${Button} size="sm" variant="ghost" icon="info" onClick=${onHealth}>Health details</${Button}>` : null}` : null} />`;
}

/* ---------- Notes of the brain shown (a tab of its page) ---------- */
function BrainNotes({ embedded = false }) {
  const init = useMemo(readHashQuery, []);
  const [q, setQ] = useState(init.get('q') || '');
  const [type, setType] = useState(init.get('type') || null);
  const [selected, setSelected] = useState(init.get('note') ? { path: init.get('note'), title: '' } : null);
  const [showAll, setShowAll] = useState(false);
  const ctxRes = useResource('/api/brain/context');
  const healthRes = useResource('/api/brain/health');
  const s = useStore(settings);
  const narrow = useMediaQuery('(max-width: 1099px)');
  const search = useSearch(q, type);
  const input = useRef(null);
  const list = useRef(null);

  useEffect(() => { if (!embedded) document.title = 'Brain · Cairn'; }, []);
  useEffect(() => { setShowAll(false); }, [q.trim(), type]);
  useEffect(() => { writeHashQuery({ q: q.trim(), type, note: selected && selected.path }); }, [q, type, selected && selected.path]);

  // A link pasted while this screen is open (same route, new query) updates the search and the open note.
  useEffect(() => {
    const onHash = () => {
      if (!/^#\/brain(\/[^?]*)?(\?|$)/.test(location.hash)) return;
      const p = readHashQuery();
      setQ(p.get('q') || '');
      setType(p.get('type') || null);
      setSelected(p.get('note') ? { path: p.get('note'), title: '' } : null);
      if (p.get('note') && matchMedia('(max-width: 1099px)').matches) openInDrawer({ path: p.get('note'), title: '' });
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  // A note given in the address (palette, pasted link) opens in the drawer when the window is too narrow for the reader pane.
  useEffect(() => { if (narrow && init.get('note')) openInDrawer({ path: init.get('note'), title: '' }); }, []);

  // "/" focuses the search from anywhere on this screen.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], dialog[open]')) return;
      e.preventDefault();
      if (input.current) input.current.focus();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const ctx = ctxRes.env ? contextModel(ctxRes.env) : null;
  const health = healthRes.env ? healthModel(healthRes.env) : null;
  const searching = search.term.length >= MIN_CHARS;
  const sm = searching && search.env ? searchModel(search.env, { type, typedEnv: search.typedEnv, updatedByPath: ctx ? ctx.updatedByPath : {} }) : null;
  const terms = searching ? search.term.split(/\s+/).filter((w) => w.length >= 2).slice(0, 8) : [];

  let chips = searching ? (sm ? sm.chips : []) : (ctx ? ctx.chips : []);
  if (type && !chips.some((c) => c.type === type)) chips = [...chips, { type, label: typeLabel(type), count: sm ? sm.shown.length : 0, searchable: NOTE_TYPES.includes(type) }];
  const allCount = searching ? (sm ? sm.results.length : 0) : (ctx ? ctx.total : 0);
  const items = searching ? (sm ? sm.shown : []) : (ctx ? ctx.recent.filter((r) => !type || r.type === type) : []);
  const hidden = ctx ? ctx.hidden : (health ? health.hidden : 0);

  function openHealth(part) {
    openDrawer({
      title: 'Brain health',
      subtitle: health && health.vault ? `Vault ${health.vault.id || 'unnamed'} · ${fmtInt(health.files)} files scanned` : 'GET /api/brain/health',
      render: () => (health ? html`<${BrainHealthDetails} h=${health} hidden=${hidden} showRestricted=${s.showRestricted} />` : html`<${Skeleton} lines=${6} />`),
    });
    if (part) setTimeout(() => { const el = document.getElementById(`bh-${part}`); if (el) el.scrollIntoView({ block: 'start' }); }, 80);
  }

  function openSwitcher() { location.hash = '/brain'; }

  function openInDrawer(card) {
    openDrawer({
      title: card.title || 'Note',
      subtitle: `${card.typeLabel || 'Note'} · ${card.path}`,
      render: () => html`<${BrainReader} key=${card.path} note=${card} inDrawer onOpenNote=${openTarget} />`,
    });
  }
  function openNote(card) {
    setSelected(card);
    if (narrow) {
      openInDrawer(card);
    } else {
      const slot = document.querySelector('.bn-reader-slot');
      if (slot) slot.scrollTop = 0;
    }
  }
  // Arrow keys move through the results and the pane previews the focused one (summary and outline);
  // Enter or a click opens it: the focus moves into the reader.
  const previewTimer = useRef(0);
  function preview(card) {
    if (narrow) return;
    clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => setSelected((cur) => (cur && cur.path === card.path ? cur : card)), 140);
  }
  function openAndFocus(card) {
    clearTimeout(previewTimer.current);
    openNote(card);
    if (!narrow) setTimeout(() => { const el = document.querySelector('.bn-reader-slot .reader'); if (el) el.focus(); }, 60);
  }
  function openTarget(target) { openNote({ path: target, title: target, typeLabel: 'Linked note' }); }

  // Keyboard: arrows move between the search field and the results; Escape goes back, then clears.
  const focusItem = (i) => {
    const btns = list.current ? list.current.querySelectorAll('.bn-results .bn-result') : [];
    if (!btns.length) return;
    if (i < 0) { input.current.focus(); return; }
    btns[Math.min(btns.length - 1, i)].focus();
  };
  const onItemKey = (e, i) => {
    if (e.key === 'Enter') { e.preventDefault(); openAndFocus(items[i]); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); focusItem(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusItem(i - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusItem(0); }
    else if (e.key === 'End') { e.preventDefault(); focusItem(9999); }
    else if (e.key === 'Escape') { e.preventDefault(); input.current.focus(); }
  };
  const onInputKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); focusItem(0); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[0]) openAndFocus(items[0]); }
    else if (e.key === 'Escape' && q) { e.preventDefault(); setQ(''); }
  };
  const pickTopic = (topic) => { setQ(topic); setType(null); if (input.current) input.current.focus(); };
  const refresh = () => { searchCache.clear(); invalidate('/api/brain/'); search.retry(); };

  const noVault = (ctxRes.error && ctxRes.error.code === 'no_vault') || (ctx && !ctx.vault && ctx.empty);
  const emptyVault = ctx && ctx.vault && ctx.empty;
  const loadingCtx = ctxRes.status === 'loading' && !ctxRes.env;

  const announce = !searching ? ''
    : search.status === 'loading' ? 'Searching…'
      : search.status === 'error' ? 'The search failed.'
        : sm ? `${items.length === 0 ? 'No notes match' : `${plural(items.length, 'note')} match`} “${search.term}”${type ? ` in ${typePlural(type)}` : ''}.` : '';

  if (noVault) {
    return html`<div class="page page-brain">
      <${Head} ctx=${ctx} />
      <section class="state state-empty bn-connect" aria-labelledby="bn-connect-title">
        <span class="state-glyph" aria-hidden="true"><${Icon} name="brain" size=${22} /></span>
        <div class="state-text">
          <h2 id="bn-connect-title" class="state-title">Connect your brain</h2>
          <p class="state-body">The brain is a folder of Markdown notes (an Obsidian vault) where the team keeps decisions, gotchas, procedures and systems. Paste the path of your vault, or of an empty folder to start one. Agents work without it, but they will not remember what they learn.</p>
          <${VaultConnect} id="brain-vault" primary />
        </div>
      </section>
    </div>`;
  }

  return html`<div class=${embedded ? 'page-brain is-embedded' : 'page page-brain'}>
    ${embedded ? html`<div class="bn-embedded-bar">
      ${ctx ? html`<span class="bn-scanned"><${Freshness} at=${ctx.scannedAt} staleAfter=${1440} prefix="Scanned" /></span>` : null}
      <${Button} size="sm" variant="ghost" icon="info" onClick=${() => openHealth(null)}>Health details</${Button}>
    </div>` : html`<${Head} ctx=${ctx} onHealth=${() => openHealth(null)} onSwitchBrain=${openSwitcher} />`}

    ${ctxRes.error && ctxRes.env ? html`<div class="bn-stale"><${StaleNotice} text="Showing the notes loaded earlier: Cairn did not answer the last refresh." onRefresh=${refresh} /></div>` : null}

    ${embedded ? null : html`<${BrainHealthStrip} res=${healthRes} h=${health} hidden=${hidden} showRestricted=${s.showRestricted} onDetails=${openHealth} />`}

    <div class="bn-search" role="search">
      <label class="sr-only" for="bn-q">Search the brain</label>
      <span class="bn-search-icon" aria-hidden="true">${searching && search.status === 'loading' ? html`<span class="btn-spinner"></span>` : html`<${Icon} name="search" size=${20} />`}</span>
      <input id="bn-q" ref=${input} class="bn-search-input" type="search" autocomplete="off" spellcheck="false" maxlength="200"
        placeholder=${type ? `Search ${typePlural(type)}: a word, a system, an error message…` : 'Search the brain: a word, a system, an error message…'}
        value=${q} onInput=${(e) => setQ(e.currentTarget.value)} onKeyDown=${onInputKey} aria-describedby="bn-q-hint" />
      ${q ? html`<${IconButton} icon="close" size="sm" label="Clear the search" onClick=${() => { setQ(''); input.current.focus(); }} />` : html`<span class="bn-search-key" aria-hidden="true"><${Kbd}>/</${Kbd}></span>`}
    </div>
    <p id="bn-q-hint" class="bn-hint faint small">
      ${searching ? html`<${Kbd}>↑</${Kbd}><${Kbd}>↓</${Kbd}> preview, <${Kbd}>Enter</${Kbd}> read, <${Kbd}>Esc</${Kbd}> back to the search.`
        : q.trim().length === 1 ? 'Keep typing: search starts at two letters.'
          : html`Titles, summaries, topics and text. <${Kbd}>/</${Kbd}> comes back here.`}
    </p>

    ${loadingCtx && !searching ? html`<div class="bn-chips is-loading" aria-hidden="true">${[1, 2, 3, 4, 5, 6].map(() => html`<span class="bn-chip-skel"></span>`)}</div>` : html`<${TypeChips}
      chips=${chips} all=${allCount} type=${type} onType=${setType}
      label=${searching ? 'Filter the results by type' : 'Note types in your vault'} />`}
    <p class="sr-only" aria-live="polite">${announce}</p>

    <div class=${`bn-layout ${narrow ? 'is-narrow' : ''}`}>
      <section class="bn-list" aria-labelledby="bn-list-title" ref=${list}>
        <header class="bn-list-head">
          <h2 id="bn-list-title" class="bn-pane-title">
            ${searching
              ? html`${sm ? (items.length === 0 ? 'No results' : html`<span class="num">${fmtInt(items.length)}</span> ${items.length === 1 ? 'result' : 'results'}`) : 'Searching…'}${type ? html` <span class="muted">in ${typePlural(type)}</span>` : null}`
              : type ? `Recently updated ${typePlural(type)}` : 'Recently updated'}
          </h2>
          ${!searching && ctx ? html`<span class="faint small"><span class="num">${fmtInt(ctx.total)}</span> notes in your vault</span>` : null}
          ${searching && sm && sm.limited ? html`<span class="faint small">The best <span class="num">${fmtInt(LIMIT)}</span> matches; add a word to narrow</span>` : null}
        </header>

        ${searching && search.status === 'error' ? html`<${ErrorState} error=${search.error} onRetry=${search.retry} what="the search" />` : null}
        ${(searching && !sm && search.status !== 'error') || (!searching && loadingCtx) ? html`<div class="bn-skel" aria-busy="true"><${Skeleton} lines=${3} /><${Skeleton} lines=${3} /><${Skeleton} lines=${3} /></div>` : null}
        ${!searching && ctxRes.status === 'error' && !ctxRes.env ? html`<${ErrorState} error=${ctxRes.error} onRetry=${ctxRes.reload} what="your recent notes" />` : null}

        ${searching && sm && items.length === 0 ? html`<${EmptyState} compact icon="search" title=${`Nothing matches “${search.term}”${type ? ` in ${typePlural(type)}` : ''}`}
          body=${type && sm.results.length ? `${plural(sm.results.length, 'note')} match in other types.` : 'Try fewer or broader words, another spelling, or the name of the system or tool.'}
          action=${type && sm.results.length ? { label: 'Show all types', onClick: () => setType(null) } : null} />` : null}
        ${emptyVault && !searching ? html`<${EmptyState} compact icon="brain" title="Your brain has no notes yet"
          body="The brain keeper writes notes as you work: decisions, gotchas, procedures. You can also add Markdown notes to the vault in Obsidian. They appear here after the next scan." />` : null}
        ${!searching && ctx && !ctx.empty && items.length === 0 && type ? html`<${EmptyState} compact icon="search" title=${`No recent ${typePlural(type)}`}
          body=${`Your vault has ${fmtInt(ctx.counts[type] || 0)} ${typePlural(type)}, but none is among the ten most recent notes. Type a word to search them.`} />` : null}

        ${items.length ? html`<ul class=${`bn-results ${searching && search.status === 'loading' ? 'is-refreshing' : ''}`}>
          ${(showAll ? items : items.slice(0, PAGE)).map((r, i) => html`<${ResultItem} key=${r.path} r=${r} index=${i} terms=${terms} current=${!!selected && selected.path === r.path} onOpen=${openAndFocus} onPreview=${preview} onKey=${onItemKey} />`)}
        </ul>` : null}
        ${items.length > PAGE && !showAll ? html`<div class="bn-more"><${Button} size="sm" variant="secondary" onClick=${() => setShowAll(true)}>Show all ${fmtInt(items.length)} results</${Button}><span class="faint small">Showing the best ${fmtInt(PAGE)}</span></div>` : null}

        ${searching && sm && items.length === 0 && ctx && ctx.recent.length ? html`<div class="bn-fallback">
          <h3 class="bn-sub-head">Recently updated instead</h3>
          <ul class="bn-results">${ctx.recent.slice(0, 4).map((r, i) => html`<${ResultItem} key=${r.path} r=${r} index=${i} terms=${[]} current=${!!selected && selected.path === r.path} onOpen=${openNote} onKey=${onItemKey} />`)}</ul>
        </div>` : null}

        ${searching && sm && sm.hidden && !s.showRestricted ? html`<p class="bn-private"><${Icon} name="shield" size=${14} /><span>${plural(sm.hidden, 'private result')} hidden. <a href=${href('settings')}>Show private notes in Settings</a></span></p>` : null}
        ${searching && sm && sm.notes.length ? html`<ul class="bn-notes">${sm.notes.map((n) => html`<li><${Icon} name="info" size=${12} /><span>${plainNote(n)}</span></li>`)}</ul>` : null}
        ${!searching && ctx && ctx.notes.length ? html`<ul class="bn-notes">${ctx.notes.map((n) => html`<li><${Icon} name="info" size=${12} /><span>${plainNote(n)}</span></li>`)}</ul>` : null}
      </section>

      ${!narrow ? html`<div class="bn-reader-slot">
        ${selected
          ? html`<${BrainReader} key=${selected.path} note=${selected} onOpenNote=${openTarget} onClose=${() => setSelected(null)} />`
          : ctx ? html`<${Overview} ctx=${ctx} onTopic=${pickTopic} />`
            : html`<div class="bn-pane" aria-busy="true"><${Skeleton} lines=${5} /></div>`}
      </div>` : null}
    </div>
  </div>`;
}

/* ---------- Screen: #/brain is every brain; #/brain/<id>?tab=… is one brain's page ---------- */
export function BrainScreen({ route }) {
  const id = route && route.params ? route.params.id : null;
  const query = (route && route.query) || {};
  // Links made before brains had their own page (#/brain?q=…, ?note=…, ?type=…) open the notes of the brain shown.
  const notesLink = !id && (query.q || query.note || query.type);
  if (!id && !notesLink) return html`<${BrainsHome} />`;
  const tab = query.tab || (notesLink ? 'notes' : 'overview');
  return html`<${BrainDetail} key=${id || 'shown'} id=${id ? decodeURIComponent(id) : null} tab=${tab} notes=${() => html`<${BrainNotes} embedded />`} />`;
}

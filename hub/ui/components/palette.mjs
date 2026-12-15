// Command palette (Ctrl+K, ⌘K or "/"): one input, three modes. Plain text jumps to screens, sections,
// agents, skills, brains, settings and notes of every brain; ">" runs actions (anything that writes
// shows its preview first); "?" lists the shortcuts. Fuzzy matching with highlighted letters, recent
// items on top, a preview pane for the selected row. Logic: lib/model-palette.mjs; items:
// components/palette-commands.mjs; shortcuts: lib/shortcuts.mjs.
import { html, useEffect, useLayoutEffect, useRef, useState, useMemo } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';
import { Kbd } from './controls.mjs';
import { get, apiMode } from '../lib/api.mjs';
import { useResource, useStore } from '../lib/hooks.mjs';
import { settings } from '../lib/settings.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { brainNoteHash, brainsModel } from '../lib/model-brain.mjs';
import { relDay } from '../lib/format.mjs';
import {
  MODES, parseQuery, rankItems, groupItems, highlightParts, termParts, pushRecent, readRecent, searchAllModel, RECENT_KEY,
} from '../lib/model-palette.mjs';
import { shortcutRows, keyCaps } from '../lib/shortcuts.mjs';
import { buildCommands } from './palette-commands.mjs';
import { BrainReader } from './brain-reader.mjs';
import { toast } from './toast.mjs';

const MIN_NOTE_CHARS = 2;
const EFFECT = {
  read: { word: 'Read-only', title: 'Starts at once and changes no file' },
  preview: { word: 'Preview first', title: 'Nothing changes until you confirm the preview' },
  look: { word: 'Your display only', title: 'Saved in your hub settings on this laptop' },
};
const GROUP_CAP = { Screens: 8, Sections: 5, Agents: 5, Skills: 4, Brains: 5, Settings: 3, Actions: 3, 'Needs you': 4 };

function loadRecent() { try { return readRecent(localStorage.getItem(RECENT_KEY)); } catch { return []; } }
function saveRecent(list) { try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* private mode: keep nothing */ } }

/** Letters of a fuzzy match, marked. */
function Hl({ text, indices }) {
  return highlightParts(text, indices).map((p) => (p.hit ? html`<mark class="pal-hit">${p.text}</mark>` : p.text));
}
/** Words of the query inside an excerpt, marked. */
function Terms({ text, q }) {
  return termParts(text, q).map((p) => (p.hit ? html`<mark class="pal-hit">${p.text}</mark>` : p.text));
}

/** Open a note hit: the active brain's reader, or a drawer that reads another brain without switching. */
export async function openNoteHit(hit, { obsidian = false } = {}) {
  if (obsidian) {
    try {
      const env = await get(`/api/brain/note?path=${encodeURIComponent(hit.path)}&mode=summary&brain=${encodeURIComponent(hit.brainKey || 'own')}`);
      if (env.data && env.data.obsidianUri) { location.href = env.data.obsidianUri; return; }
    } catch { /* falls through to the toast */ }
    toast({ tone: 'warn', title: 'Could not open it in Obsidian', body: 'The note opens here instead.', timeout: 5000 });
  }
  if (hit.active) { location.hash = brainNoteHash(hit.path).slice(1); return; }
  const show = (note) => openDrawer({
    title: note.title || note.path,
    subtitle: `In ${hit.brainName}, read here without switching brains`,
    render: () => html`<${BrainReader} key=${note.path} note=${note} brain=${hit.brainKey} inDrawer
      onOpenNote=${(target) => show({ path: target.path || target, title: target.title || '' })} />`,
  });
  show({ path: hit.path, title: hit.title, type: hit.type, summary: hit.summary });
}

function Preview({ item, q }) {
  if (!item) return html`<aside class="pal-preview is-empty" aria-label="Preview"><p class="faint small">Move through the list to see what each row does.</p></aside>`;
  if (item.kind === 'note') {
    return html`<aside class="pal-preview" aria-label="Preview" key=${item.id}>
      <div class="pal-pv-meta fade-in">
        ${item.typeLabel ? html`<span class="tag">${item.typeLabel}</span>` : null}
        <span class=${`tag ${item.active ? '' : 'is-dashed'}`} title=${item.active ? 'The brain shown now' : 'Opens here, without switching brains'}><${Icon} name="brain" size=${12} /> ${item.brainName}</span>
      </div>
      <h3 class="pal-pv-title settle-in">${item.title}</h3>
      ${item.summary ? html`<p class="pal-pv-excerpt fade-in" data-k="1"><${Terms} text=${item.summary} q=${q} /></p>` : html`<p class="faint small">This note has no summary yet.</p>`}
      <dl class="pal-pv-facts fade-in" data-k="2">
        <div><dt>Path</dt><dd><code class="truncate" title=${item.path}>${item.path}</code></dd></div>
        ${item.updated ? html`<div><dt>Updated</dt><dd>${relDay(item.updated)}</dd></div>` : null}
        ${item.classification ? html`<div><dt>Shared as</dt><dd>${item.classification}</dd></div>` : null}
      </dl>
      <p class="pal-pv-keys faint small"><${Kbd}>Enter</${Kbd}> read it here, <${Kbd}>${keyCaps('Ctrl')[0]}</${Kbd}><${Kbd}>Enter</${Kbd}> Obsidian</p>
    </aside>`;
  }
  if (item.kind === 'help') {
    return html`<aside class="pal-preview" aria-label="Preview" key=${item.id}>
      <div class="pal-pv-keycaps settle-in">${keyCaps(item.keys).map((k) => html`<${Kbd}>${k}</${Kbd}>`)}</div>
      <h3 class="pal-pv-title">${item.label}</h3>
      <p class="faint small">${item.group}</p>
      ${item.run ? html`<p class="pal-pv-keys faint small"><${Kbd}>Enter</${Kbd}> switch to this mode</p>` : null}
    </aside>`;
  }
  return html`<aside class="pal-preview" aria-label="Preview" key=${item.id}>
    <div class="pal-pv-glyph settle-in">${item.swatch ? html`<span class=${`swatch swatch-${item.swatch} pal-pv-swatch`}></span>` : html`<${Icon} name=${item.icon || 'arrowRight'} size=${22} />`}</div>
    <h3 class="pal-pv-title">${item.label}</h3>
    ${item.hint ? html`<p class="pal-pv-excerpt">${item.hint}</p>` : null}
    <div class="pal-pv-meta">
      <span class="tag">${item.group}</span>
      ${EFFECT[item.effect] ? html`<span class=${`tag ${item.effect === 'preview' ? 'is-dashed' : ''}`} title=${EFFECT[item.effect].title}>${EFFECT[item.effect].word}</span>` : null}
    </div>
    ${item.cli ? html`<p class="pal-pv-cli"><span class="faint small">Same as</span> <code>${item.cli}</code></p>` : null}
    ${item.shortcut ? html`<p class="pal-pv-keys faint small">Shortcut ${keyCaps(item.shortcut).map((k) => html`<${Kbd}>${k}</${Kbd}>`)}</p>` : null}
  </aside>`;
}

function PaletteBody({ onClose, proposals, inputRef, initialQuery = '' }) {
  const s = useStore(settings);
  const [q, setQ] = useState(() => String(initialQuery || '').slice(0, 200));
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState(loadRecent);
  const [notes, setNotes] = useState({ status: 'idle', env: null, q: '' });
  const [settled, setSettled] = useState(false);
  const listRef = useRef(null);
  const agentsRes = useResource('/api/agents');
  const brainsRes = useResource('/api/brain/brains');

  useEffect(() => { const t = setTimeout(() => setSettled(true), 500); return () => clearTimeout(t); }, []);

  const parsed = parseQuery(q);
  const commands = useMemo(() => buildCommands({ s, proposals, agentsEnv: agentsRes.env, brainsEnv: brainsRes.env }),
    [s, proposals, agentsRes.env, brainsRes.env]);
  const brainNames = useMemo(() => {
    const names = {};
    if (brainsRes.env) brainsModel(brainsRes.env).brains.forEach((b) => { names[b.id] = b.displayName; });
    return names;
  }, [brainsRes.env]);

  // Global note search, debounced; only in jump mode.
  const noteQuery = parsed.mode === 'jump' ? parsed.text : '';
  const noBrain = !!(brainsRes.data && brainsRes.data.connected === false);
  useEffect(() => {
    if (noteQuery.length < MIN_NOTE_CHARS) { setNotes({ status: 'idle', env: null, q: '' }); return undefined; }
    if (noBrain) { setNotes({ status: 'none', env: null, q: noteQuery }); return undefined; }
    setNotes((n) => ({ ...n, status: 'loading' }));
    const t = setTimeout(async () => {
      try {
        const env = await get(`/api/brain/search/all?q=${encodeURIComponent(noteQuery)}&limit=20`);
        setNotes({ status: 'ready', env, q: noteQuery });
      } catch (error) {
        setNotes({ status: error && error.status === 404 ? 'none' : 'error', env: null, q: noteQuery, error });
      }
    }, 160);
    return () => clearTimeout(t);
  }, [noteQuery, noBrain]);

  const noteView = useMemo(() => {
    if (!notes.env) return null;
    const m = searchAllModel(notes.env, { brainNames, only: parsed.brain });
    // Sample data answers every query with the same notes: keep the ones that contain a word typed.
    if (apiMode().mode === 'mock') {
      const words = notes.q.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
      m.hits = m.hits.filter((h) => words.some((w) => `${h.title} ${h.summary} ${h.path}`.toLowerCase().includes(w)));
    }
    return m;
  }, [notes.env, notes.q, brainNames, parsed.brain]);

  const items = useMemo(() => {
    const { mode, text } = parsed;
    if (mode === 'help') {
      const modes = [
        { id: 'help:jump', kind: 'help', group: 'Modes', label: 'Jump anywhere: just type', keys: 'a…z', run: () => setQ('') },
        { id: 'help:action', kind: 'help', group: 'Modes', label: 'Run an action', keys: '>', run: () => setQ('> ') },
        { id: 'help:in', kind: 'help', group: 'Modes', label: 'Notes of one brain', keys: 'in:', run: () => setQ('in:') },
      ];
      const rows = shortcutRows().map((r, i) => ({ id: `help:${i}`, kind: 'help', group: r.group, label: r.what, keys: r.keys, keywords: r.keys }));
      return rankItems([...modes, ...rows], text);
    }
    if (mode === 'action') {
      const acts = commands.filter((c) => c.mode === 'action');
      if (!text) {
        const recentActs = recent.map((r) => acts.find((c) => c.id === r.id)).filter(Boolean).map((c) => ({ ...c, group: 'Recent' }));
        return [...recentActs, ...acts.filter((c) => !recentActs.some((r) => r.id === c.id))].map((c) => ({ ...c, indices: [] }));
      }
      return rankItems(acts, text, { limit: 14 });
    }
    // Jump mode.
    const jumps = commands.filter((c) => c.mode === 'jump');
    if (!text && !parsed.brain) {
      const byId = new Map(commands.map((c) => [c.id, c]));
      const rec = recent.map((r) => (r.kind === 'note' && r.note ? { ...r.note, id: r.id, kind: 'note', group: 'Recent', label: r.note.title }
        : byId.get(r.id) ? { ...byId.get(r.id), group: 'Recent' } : null)).filter(Boolean);
      const lead = [...jumps.filter((c) => c.group === 'Needs you').slice(0, 4), ...jumps.filter((c) => c.group === 'Screens')];
      return [...rec, ...lead.filter((c) => !rec.some((r) => r.id === c.id))].map((c) => ({ ...c, indices: [] }));
    }
    // in:<brain> asks for notes only.
    const ranked = text && !parsed.brain ? rankItems(jumps.filter((c) => !c.minQuery || text.length >= 3), text) : [];
    const count = {};
    const capped = ranked.filter((c) => { count[c.group] = (count[c.group] || 0) + 1; return count[c.group] <= (GROUP_CAP[c.group] || 5); });
    // A few actions too, so "check setup" works without the ">".
    const acts = text.length >= 3 && !parsed.brain ? rankItems(commands.filter((c) => c.mode === 'action'), text, { limit: 3 }).filter((c) => c.score > 4).map((c) => ({ ...c, group: 'Actions' })) : [];
    const noteHits = noteView ? noteView.hits.slice(0, 8) : [];
    // Notes lead when the best one is a strong title match and no command matches well.
    const notesFirst = noteHits.length && (!capped.length || capped[0].score < 6);
    return notesFirst ? [...noteHits, ...capped, ...acts] : [...capped, ...noteHits, ...acts];
  }, [q, commands, recent, noteView]);

  useEffect(() => { if (active >= items.length) setActive(Math.max(0, items.length - 1)); }, [items.length]);
  useEffect(() => {
    const el = listRef.current && listRef.current.querySelector(`#pal-${active}`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (item, { obsidian = false } = {}) => {
    if (!item) return;
    if (item.kind === 'help') { if (item.run) { item.run(); setActive(0); inputRef.current && inputRef.current.focus(); } return; }
    const entry = item.kind === 'note'
      ? { id: item.id, kind: 'note', note: { title: item.title, path: item.path, brain: item.brain, brainKey: item.brainKey, brainName: item.brainName, active: item.active, typeLabel: item.typeLabel, type: item.type, summary: item.summary, classification: item.classification, updated: item.updated } }
      : { id: item.id, kind: 'command', label: item.label };
    const next = pushRecent(recent, entry);
    setRecent(next); saveRecent(next);
    onClose();
    setTimeout(() => (item.kind === 'note' ? openNoteHit(item, { obsidian }) : item.run()), 0);
  };

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (items.length ? (a + 1) % items.length : 0)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (items.length ? (a - 1 + items.length) % items.length : 0)); }
    else if (e.key === 'PageDown' || e.key === 'End') { e.preventDefault(); setActive(Math.max(0, items.length - 1)); }
    else if (e.key === 'PageUp' || e.key === 'Home') { if (e.key === 'PageUp' || !q) { e.preventDefault(); setActive(0); } }
    else if (e.key === 'Enter') { e.preventDefault(); choose(items[active], { obsidian: e.ctrlKey || e.metaKey }); }
    else if (e.key === 'Escape' && q) { e.preventDefault(); e.stopPropagation(); setQ(''); setActive(0); }
    else if (e.key === 'Backspace' && (q === '>' || q === '?')) { e.preventDefault(); setQ(''); setActive(0); }
  };

  const mode = MODES[parsed.mode];
  const setMode = (prefix) => { setQ(prefix ? `${prefix} ` : ''); setActive(0); if (inputRef.current) inputRef.current.focus(); };
  const groups = groupItems(items);
  const current = items[active] || null;
  let i = -1;
  const loadingNotes = notes.status === 'loading' && parsed.mode === 'jump';

  return html`<div class="pal-frame" data-mode=${parsed.mode}>
    <div class="pal-input-row">
      <span class="pal-mode-glyph" aria-hidden="true"><${Icon} name=${parsed.mode === 'action' ? 'play' : parsed.mode === 'help' ? 'keyboard' : 'search'} size=${18} /></span>
      <input ref=${inputRef} class="pal-input" type="text" role="combobox" aria-expanded=${items.length ? 'true' : 'false'} aria-controls="pal-list"
        aria-autocomplete="list" aria-activedescendant=${current ? `pal-${active}` : undefined} aria-label="Search or run a command"
        placeholder=${mode.placeholder} value=${q} onInput=${(e) => { setQ(e.currentTarget.value); setActive(0); }} onKeyDown=${onKey}
        autocomplete="off" spellcheck="false" maxlength="200" />
      ${loadingNotes ? html`<span class="pal-spin" role="status" aria-label="Searching every brain"></span>` : null}
      <${Kbd}>Esc</${Kbd}>
    </div>
    <div class="pal-modes" role="group" aria-label="Mode">
      ${[['', 'jump', 'Jump'], ['>', 'action', 'Actions'], ['?', 'help', 'Help']].map(([prefix, id, label]) => html`<button type="button" tabindex="-1"
        class=${`pal-mode ${parsed.mode === id ? 'is-on' : ''}`} aria-pressed=${String(parsed.mode === id)} onClick=${() => setMode(prefix)}>
        ${prefix ? html`<span class="pal-mode-key">${prefix}</span>` : null}${label}</button>`)}
      ${parsed.brain ? html`<span class="tag pal-filter"><${Icon} name="brain" size=${12} /> only in ${brainNames[parsed.brain] || parsed.brain}</span>` : null}
      <span class="pal-modes-end faint">${parsed.mode === 'jump' && noteView ? `${noteView.hits.length} ${noteView.hits.length === 1 ? 'note' : 'notes'} in ${noteView.brains.length} ${noteView.brains.length === 1 ? 'brain' : 'brains'} searched` : ''}</span>
    </div>
    <div class=${`pal-body ${items.length ? '' : 'is-empty'}`}>
      <div class="pal-results" ref=${listRef}>
        ${items.length ? html`<ul class="pal-list" id="pal-list" role="listbox" aria-label=${`${mode.label} results`}>
          ${groups.map((g) => html`<li class="pal-group" role="presentation"><span>${g.group}</span></li>
            ${g.items.map((it) => {
              i += 1;
              const k = i;
              const on = k === active;
              return html`<li id=${`pal-${k}`} key=${it.id} role="option" aria-selected=${String(on)}
                class=${`pal-item ${on ? 'is-active' : ''} ${!settled && k < 8 ? 'settle-in' : ''}`} data-k=${!settled && k < 8 ? String(k) : undefined}
                onMouseMove=${() => { if (!on) setActive(k); }} onClick=${(e) => choose(it, { obsidian: e.ctrlKey || e.metaKey })}>
                <span class="pal-icon">${it.kind === 'help' ? html`<span class="pal-keys-inline">${keyCaps(it.keys).map((x) => html`<${Kbd}>${x}</${Kbd}>`)}</span>`
                  : it.swatch ? html`<span class=${`swatch swatch-${it.swatch}`}></span>` : html`<${Icon} name=${it.kind === 'note' ? 'note' : it.icon || 'arrowRight'} size=${16} />`}</span>
                <span class="pal-label">
                  <span class="pal-title truncate">${it.kind === 'note' ? html`<${Terms} text=${it.title} q=${noteQuery} />` : html`<${Hl} text=${it.label} indices=${it.indices || []} />`}</span>
                  ${it.kind === 'note' ? html`<span class="pal-hint truncate"><${Terms} text=${it.summary || it.path} q=${noteQuery} /></span>`
                    : it.hint && it.kind !== 'help' ? html`<span class="pal-hint truncate">${it.hint}</span>` : null}
                </span>
                ${it.kind === 'note' ? html`<span class=${`pal-brain ${it.active ? '' : 'is-other'}`}>${it.brainName}</span>` : null}
                ${it.writes ? html`<span class="tag is-dashed pal-preview-tag">Preview</span>` : null}
                ${it.shortcut ? html`<span class="pal-shortcut">${keyCaps(it.shortcut).map((x) => html`<${Kbd}>${x}</${Kbd}>`)}</span>` : null}
                ${on ? html`<span class="pal-enter" aria-hidden="true"><${Icon} name="arrowRight" size=${14} /></span>` : null}
              </li>`;
            })}`)}
        </ul>` : null}
        ${!items.length && !loadingNotes ? html`<div class="pal-empty" role="status">
          ${parsed.brain && !parsed.text ? html`<p><strong>Type a few words to search ${brainNames[parsed.brain] || parsed.brain}.</strong></p>` : html`<p><strong>Nothing matches “${parsed.text || q}”.</strong></p>`}
          <p class="faint small">${parsed.mode === 'action' ? 'Try “check”, “collect”, “audit” or “theme”.' : parsed.mode === 'help' ? 'Try “palette”, “brain” or “go”.' : 'Try a note title, a screen, an agent, or type > for actions.'}</p>
          ${parsed.mode === 'jump' && notes.status === 'none' ? html`<p class="faint small">No brain is connected yet, so notes are not searched.</p>` : null}
          ${parsed.mode === 'jump' && notes.status === 'error' ? html`<p class="faint small">The note search did not answer: ${notes.error && notes.error.message}.</p>` : null}
        </div>` : null}
        ${parsed.mode === 'jump' && noteView && (noteView.hidden || noteView.skipped.length) ? html`<p class="pal-aside faint small">
          ${noteView.hidden ? `${noteView.hidden} private ${noteView.hidden === 1 ? 'note' : 'notes'} not shown. ` : ''}${noteView.skipped.length ? `Not searched: ${noteView.skipped.map((x) => x.name).join(', ')} (not on this computer).` : ''}
        </p>` : null}
      </div>
      ${items.length ? html`<${Preview} item=${current} q=${noteQuery} />` : null}
    </div>
    <div class="pal-foot">
      <span><${Kbd}>↑</${Kbd}><${Kbd}>↓</${Kbd}> move</span>
      <span><${Kbd}>Enter</${Kbd}> ${current && current.mode === 'action' ? (current.writes ? 'preview' : 'run') : 'open'}</span>
      <span><${Kbd}>${'>'}</${Kbd}> actions</span>
      <span><${Kbd}>?</${Kbd}> help</span>
      <span class="pal-foot-end"><code>in:life</code> one brain</span>
    </div>
  </div>`;
}

/**
 * <CommandPalette open onClose proposals query? />
 * The body (and its data: agents, brains, the global note search) mounts only while open. `query` fills the
 * input when it opens (the not-found screen's "Search for …", a recent item of the shortcuts sheet).
 */
export function CommandPalette({ open, onClose, proposals, query = '' }) {
  const ref = useRef(null);
  const input = useRef(null);
  const opener = useRef(null);
  // Layout effect: the input has the focus in the same frame, so keys typed right after Ctrl+K or "/" are kept.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      opener.current = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      el.showModal();
      if (input.current) { input.current.focus(); if (query) input.current.select(); }
    }
    if (!open && el.open) {
      el.close();
      // Back to where the person was, unless the chosen command moved the focus (a new screen, a dialog).
      const back = opener.current; opener.current = null;
      requestAnimationFrame(() => { if (back && back.isConnected && (document.activeElement === document.body || !document.activeElement)) back.focus({ preventScroll: true }); });
    }
  }, [open]);

  useEffect(() => {
    const el = ref.current;
    const onCancel = (e) => { e.preventDefault(); onClose(); };
    const onClick = (e) => { if (e.target === el) onClose(); };
    el.addEventListener('cancel', onCancel); el.addEventListener('click', onClick);
    return () => { el.removeEventListener('cancel', onCancel); el.removeEventListener('click', onClick); };
  }, [onClose]);

  return html`<dialog ref=${ref} class="palette pal" aria-label="Command palette">
    ${open ? html`<${PaletteBody} onClose=${onClose} proposals=${proposals} inputRef=${input} initialQuery=${query} />` : null}
  </dialog>`;
}

// Command palette (Ctrl+K): jump to a screen, run an action (always with preview), find a note in the brain.
import { html, useEffect, useRef, useState, useMemo } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';
import { Kbd } from './controls.mjs';
import { get } from '../lib/api.mjs';

const score = (cmd, q) => {
  if (!q) return 1;
  const hay = `${cmd.label} ${cmd.keywords || ''} ${cmd.group}`.toLowerCase();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.every((w) => hay.includes(w))) return 0;
  return cmd.label.toLowerCase().startsWith(words[0]) ? 3 : 2;
};

/**
 * <CommandPalette open onClose commands={[{id, group, label, hint?, icon, keywords?, shortcut?, run()}]}
 *                 onOpenNote={(result) => …} />
 * Typing two or more characters also searches the brain (GET /api/brain/search?q=).
 */
export function CommandPalette({ open, onClose, commands, onOpenNote }) {
  const ref = useRef(null);
  const input = useRef(null);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [notes, setNotes] = useState({ status: 'idle', items: [] });

  const opener = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      opener.current = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      el.showModal(); setQ(''); setActive(0); setTimeout(() => input.current && input.current.focus(), 0);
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

  useEffect(() => {
    if (q.trim().length < 2) { setNotes({ status: 'idle', items: [] }); return undefined; }
    setNotes((n) => ({ ...n, status: 'loading' }));
    const t = setTimeout(async () => {
      try {
        const env = await get(`/api/brain/search?q=${encodeURIComponent(q.trim())}`);
        setNotes({ status: 'ready', items: (env.data.results || []).slice(0, 6) });
      } catch { setNotes({ status: 'error', items: [] }); }
    }, 180);
    return () => clearTimeout(t);
  }, [q]);

  const items = useMemo(() => {
    const list = commands.map((c) => ({ ...c, s: score(c, q) })).filter((c) => c.s > 0).sort((a, b) => b.s - a.s).slice(0, q ? 9 : 14);
    const noteItems = notes.items.map((n) => ({ id: `note:${n.path}`, group: 'Brain', label: n.title, hint: n.summary, icon: 'note', type: n.type, run: () => onOpenNote && onOpenNote(n) }));
    return [...list, ...noteItems];
  }, [commands, q, notes]);

  useEffect(() => { if (active >= items.length) setActive(Math.max(0, items.length - 1)); }, [items.length]);

  const choose = (item) => { if (!item) return; onClose(); setTimeout(() => item.run(), 0); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(items[active]); }
  };

  let lastGroup = null;
  return html`<dialog ref=${ref} class="palette" aria-label="Command palette">
    ${open ? html`<div class="palette-frame">
      <div class="palette-input-row">
        <${Icon} name="search" size=${18} />
        <input ref=${input} class="palette-input" type="text" role="combobox" aria-expanded=${items.length ? 'true' : 'false'} aria-controls="palette-list"
          aria-activedescendant=${items[active] ? `pal-${active}` : undefined} placeholder="Jump to a screen, run an action, or search the brain…"
          value=${q} onInput=${(e) => { setQ(e.currentTarget.value); setActive(0); }} onKeyDown=${onKey} autocomplete="off" spellcheck="false" />
        <${Kbd}>Esc</${Kbd}>
      </div>
      ${items.length ? html`<ul class="palette-list" id="palette-list" role="listbox" aria-label="Results">
        ${items.map((it, i) => {
          const head = it.group !== lastGroup ? (lastGroup = it.group, html`<li class="palette-group" role="presentation">${it.group}</li>`) : null;
          return html`${head}<li id=${`pal-${i}`} role="option" aria-selected=${String(i === active)} class=${`palette-item ${i === active ? 'is-active' : ''}`}
            onMouseMove=${() => setActive(i)} onClick=${() => choose(it)}>
            <span class="palette-icon"><${Icon} name=${it.icon || 'arrowRight'} size=${16} /></span>
            <span class="palette-label grow"><span class="truncate">${it.label}</span>${it.hint ? html`<span class="palette-hint truncate">${it.hint}</span>` : null}</span>
            ${it.type ? html`<span class="palette-type">${it.type}</span>` : null}
            ${it.shortcut ? html`<span class="palette-shortcut">${it.shortcut.split(' ').map((k) => html`<${Kbd}>${k}</${Kbd}>`)}</span>` : null}
          </li>`;
        })}
      </ul>` : null}
      ${notes.status === 'loading' ? html`<p class="palette-note" role="status">Searching the brain…</p>` : null}
      ${!items.length && notes.status !== 'loading' ? html`<p class="palette-note" role="status">Nothing matches “${q}”. Try a note title, a screen name or an action like “check my setup”.</p>` : null}
      <div class="palette-foot"><span><${Kbd}>↑</${Kbd}><${Kbd}>↓</${Kbd}> move</span><span><${Kbd}>Enter</${Kbd}> open</span><span><${Kbd}>?</${Kbd}> all shortcuts</span></div>
    </div>` : null}
  </dialog>`;
}

// App shell: rail navigation, top bar (palette trigger, status chips, clock), shortcuts sheet.
import { html } from '../vendor/preact-htm.mjs';
import { Icon, CairnMark, Wordmark, Waymark } from './icons.mjs';
import { Kbd, Button } from './controls.mjs';
import { Dialog } from './overlay.mjs';
import { ROUTES, href } from '../lib/router.mjs';
import { useNow, useResource, useStore } from '../lib/hooks.mjs';
import { settings } from '../lib/settings.mjs';
import { normalizeLook } from '../lib/look.mjs';
import { whatsNewButton } from '../lib/model-whats-new.mjs';
import { useShownRoutes } from '../lib/features.mjs';
import { clock, weekdayDate } from '../lib/format.mjs';
import { SHORTCUTS, keyCaps } from '../lib/shortcuts.mjs';
import { thing } from '../lib/things.mjs';
import { screenThing } from './thing-kinds.mjs';

/** <Rail current="home" badges={{improvements: 3}} /> short labels stay visible at every width (12 px). */
export function Rail({ current, badges = {} }) {
  const groups = [null, 'observe', 'system'];
  const shown = useShownRoutes(ROUTES).split(' ');
  // The preview card names the screen; with previews on Space only, the plain tooltip does.
  const tips = useStore(settings, (s) => normalizeLook(s.look).previews === 'key');
  return html`<nav class="rail" aria-label="Main">
    <a class="rail-mark" href="#/" aria-label="Cairn, home"><${CairnMark} size=${32} /></a>
    ${groups.map((g) => html`<ul class=${`rail-group ${g === 'system' ? 'is-bottom' : ''}`} aria-label=${g ? g[0].toUpperCase() + g.slice(1) : 'Work'}>
      ${ROUTES.filter((r) => r.group === g && shown.includes(r.name)).map((r) => {
        const on = current === r.name;
        const n = badges[r.name];
        // The accessible name carries the full label and the waiting count ("Improvements, 3 waiting").
        return html`<li><a class=${`rail-item ${on ? 'is-current' : ''}`} href=${href(r.name)} aria-current=${on ? 'page' : undefined}
          aria-label=${`${r.label}${n ? `, ${n} waiting` : ''}`} title=${tips ? `${r.label}  (g then ${r.key})` : undefined} ...${thing('screen', r.name, () => screenThing(r, n))}>
          <span class="rail-icon" aria-hidden="true"><${Icon} name=${r.icon} size=${20} />${n ? html`<span class="rail-badge num">${n}</span>` : null}</span>
          <span class="rail-label" aria-hidden="true">${r.short || r.label}</span>
        </a></li>`;
      })}
    </ul>`)}
  </nav>`;
}

/**
 * <StatusChip tone="ok|warn|error|neutral|info|attention" label value href|onClick title className />
 * A top-bar signal: waymark glyph (shape = meaning), a quiet label and a strong value. No pill.
 * `icon` is still accepted for older callers but the glyph always follows the tone.
 */
export function StatusChip({ tone = 'neutral', label, value, href: to, onClick, title, className = '' }) {
  const Tag = to ? 'a' : 'button';
  return html`<${Tag} class=${`chip tone-${tone} ${className}`} href=${to} type=${to ? undefined : 'button'} onClick=${onClick} title=${title}>
    <span class="chip-glyph" aria-hidden="true"><${Waymark} tone=${tone} size=${14} /></span>
    <span class="chip-label">${label}</span>${value ? html`<span class="chip-value">${value}</span>` : null}
  </${Tag}>`;
}

/** <Clock zones={[{label:'BLR', tz:'Asia/Kolkata'}]} /> local time first; extra zones optional (P2). */
export function Clock({ zones = [] }) {
  const now = useNow(15000);
  return html`<div class="clock" aria-label=${`Local time ${clock(now)}`}>
    <span class="clock-time num">${clock(now)}</span>
    <span class="clock-date">${weekdayDate(now)}</span>
    ${zones.map((z) => html`<span class="clock-zone"><span class="faint">${z.label}</span> <span class="num">${clock(now, z.tz)}</span></span>`)}
  </div>`;
}

/**
 * <WhatsNewButton current? /> The top bar's way to the release notes (#/whats-new), with a dot while a version's
 * notes are unread (after an update, for example). Reading the page clears it.
 */
export function WhatsNewButton({ current = false }) {
  const res = useResource('/api/changelog');
  const b = whatsNewButton(res.data);
  return html`<a class=${`icon-btn whats-new-btn ${b.dot ? 'has-dot' : ''}`} href=${href('whats-new')} aria-label=${b.label} title=${b.label}
    aria-current=${current ? 'page' : undefined}><${Icon} name="spark" size=${18} />${b.dot ? html`<span class="whats-new-dot" aria-hidden="true"></span>` : null}</a>`;
}

/** <TopBar chips={vnode[]} onPalette onHelp onTheme theme dataMode live? /> `live`: the activity and notifications buttons. */
export function TopBar({ chips, onPalette, onHelp, onTheme, theme, dataMode, live = null }) {
  return html`<header class="topbar">
    <a class="brand" href="#/" aria-label="Cairn Hub, home"><${Wordmark} height=${19} label="Cairn" /><span class="brand-hub" aria-hidden="true">Hub</span></a>
    <button type="button" class="palette-trigger" onClick=${onPalette} aria-label="Open command palette">
      <${Icon} name="search" size=${16} /><span class="palette-trigger-text">Search or jump to…</span><span class="palette-trigger-keys"><${Kbd}>Ctrl</${Kbd}><${Kbd}>K</${Kbd}></span>
    </button>
    <div class="topbar-chips" role="group" aria-label="System status">${chips}</div>
    <div class="topbar-end">
      ${dataMode && dataMode.mode === 'mock' ? html`<span class="sample-flag" title=${dataMode.reason === 'unreachable' ? 'Cairn could not load your data, so it shows sample data.' : 'Sample data mode (?mock in the address).'}>
        Sample data</span>` : null}
      <${Clock} />
      ${live}
      <button type="button" class="icon-btn" onClick=${onTheme} aria-label=${theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'} title="Theme"><${Icon} name=${theme === 'light' ? 'moon' : 'sun'} size=${18} /></button>
      <a class="icon-btn" href="/docs/" target="_blank" rel="noopener" aria-label="Documentation (opens in a new window)" title="Documentation"><${Icon} name="book" size=${18} /></a>
      <button type="button" class="icon-btn" onClick=${onHelp} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><${Icon} name="keyboard" size=${18} /></button>
    </div>
  </header>`;
}

// The list lives in lib/shortcuts.mjs (one registry, also read by the palette's help mode). Above it: the tour,
// and the palette's recent items (lib/model-palette.mjs recentRows), each one reopening the palette on it.
export function ShortcutsSheet({ open, onClose, recent = [], onRecent, onTour }) {
  return html`<${Dialog} open=${open} onClose=${onClose} title="Keyboard shortcuts" description="Everything also works with the mouse.">
    <div class="shortcuts-lead">
      ${onTour ? html`<section class="shortcuts-tour"><h3>New here?</h3>
        <p class="small muted">Five short stops show where everything is.</p>
        <${Button} size="sm" variant="secondary" icon="route" onClick=${onTour}>Take the 60-second tour</${Button}>
      </section>` : null}
      <section class="shortcuts-recent"><h3>Recent in the palette</h3>
        ${recent.length ? html`<ul class="shortcuts-recent-list">
          ${recent.map((r) => html`<li key=${r.id}><button type="button" class="link-btn" onClick=${() => onRecent && onRecent(r)}>
            <${Icon} name=${r.kind === 'note' ? 'note' : 'arrowRight'} size=${13} /><span class="truncate">${r.label}</span></button></li>`)}
        </ul>` : html`<p class="small faint">Nothing yet. What you open from the palette (${keyCaps('Ctrl K').join(' ')}) shows here.</p>`}
      </section>
    </div>
    <div class="shortcuts">
      ${SHORTCUTS.map(({ group, rows }) => html`<section><h3>${group}</h3><dl>
        ${rows.map(({ keys, what }) => html`<div class="shortcut-row"><dt>${keyCaps(keys).map((x) => html`<${Kbd}>${x}</${Kbd}>`)}</dt><dd>${what}</dd></div>`)}
      </dl></section>`)}
    </div>
  </${Dialog}>`;
}

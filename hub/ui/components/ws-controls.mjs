// Small controls of the Workspace: a setting as a chip that opens a panel, the list of choices in it, and the
// picker for what a tool offers (model with its effort and speed; modes). Shared with Team › Create.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';
import { optionLabel, optionOf, searchChoices } from '../lib/model-workspace.mjs';

/** Scroll the nearest scrolling area just enough to show an open panel, without hiding the chip it belongs to. */
function showPanel(chip, panel) {
  let area = chip.parentElement;
  while (area && !/auto|scroll/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
  if (!area) return;
  const box = area.getBoundingClientRect();
  const over = panel.getBoundingClientRect().bottom - box.bottom;
  const room = chip.getBoundingClientRect().top - 8 - box.top;
  if (over <= 0) return;
  if (room > 0) area.scrollTo({ top: area.scrollTop + Math.min(over, room), behavior: 'instant' });
  // Taller than the area: the panel scrolls inside instead.
  const left = box.bottom - panel.getBoundingClientRect().top;
  if (left < panel.offsetHeight - 1) panel.style.maxHeight = `${Math.max(140, Math.floor(left))}px`;
}

/**
 * A setting shown as a chip: "Approvals  Controlled". Click opens a small panel to change it; Escape or a click
 * elsewhere closes it. Locked chips only show the value and say why it cannot change.
 * `up` opens the panel above the chip (chips at the bottom of the screen), `end` aligns it to the chip's right edge.
 */
export function Chip({ label, value, name = null, icon = null, hint = null, locked = null, attention = false, wide = false, up = false, end = false, quiet = false, children }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) ref.current.open = false; };
    // Tab out of the panel closes it. Focus lost to nothing (the pressed line went away) does not.
    const left = (e) => { if (e.relatedTarget && ref.current && !ref.current.contains(e.relatedTarget)) ref.current.open = false; };
    const chip = ref.current;
    chip?.addEventListener('focusout', left);
    document.addEventListener('mousedown', away);
    // A panel that opens or grows past the bottom of its scrolling area is brought into view.
    const panel = ref.current?.querySelector('.ws-chip-panel');
    const watch = panel && !up && typeof ResizeObserver === 'function' ? new ResizeObserver(() => showPanel(ref.current, panel)) : null;
    if (panel) panel.style.maxHeight = '';
    watch?.observe(panel);
    return () => { document.removeEventListener('mousedown', away); chip?.removeEventListener('focusout', left); watch?.disconnect(); };
  }, [open]);
  const face = html`${icon ? html`<${Icon} name=${icon} size=${14} />` : null}
    ${label && !quiet ? html`<span class="ws-chip-label">${label}</span>` : null}<span class="ws-chip-value">${value}</span>`;
  if (locked) return html`<span class="ws-chip is-locked" title=${locked} aria-label=${`${label}: ${value}. ${locked}`}>${face}</span>`;
  const close = () => { if (ref.current) { ref.current.open = false; ref.current.querySelector('summary')?.focus(); } };
  return html`<details ref=${ref} data-chip=${name} class=${`ws-chip ${attention ? 'is-attention' : ''} ${wide ? 'is-wide' : ''} ${up ? 'opens-up' : ''} ${end ? 'opens-end' : ''}`}
    onToggle=${(e) => setOpen(e.currentTarget.open)}
    onKeyDown=${(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); close(); } }}>
    <summary title=${hint} aria-label=${quiet ? (label === value ? label : `${label}: ${value}`) : undefined}>${face}<${Icon} name="chevronDown" size=${12} /></summary>
    <div class="ws-chip-panel" role="group" aria-label=${label}>${open ? children(close) : null}</div>
  </details>`;
}

/** The choices inside a chip: one line each, the current one marked, a short hint under each label. */
export function Choices({ value, options, onPick, multi = false }) {
  const isOn = (v) => (multi ? value.includes(v) : value === v);
  return html`<ul class="ws-choices">
    ${options.map((o) => html`<li key=${o.value}>
      <button type="button" class=${`ws-choice ${isOn(o.value) ? 'is-on' : ''}`} aria-pressed=${isOn(o.value)} disabled=${o.disabled}
        onClick=${() => onPick(o.value)}>
        <span class="ws-choice-mark" aria-hidden="true">${isOn(o.value) ? html`<${Icon} name="check" size=${12} />` : null}</span>
        <span class="ws-choice-text"><span>${o.label}</span>${o.hint ? html`<span class="ws-choice-hint">${o.hint}</span>` : null}</span>
      </button>
    </li>`)}
  </ul>`;
}

/** The choices of one option of a tool, with a search box when the list is long and the tool's own groups. */
export function OptionChoices({ option, value, onPick, autoFocus = false }) {
  const [query, setQuery] = useState('');
  const long = option.choices.length > 7;
  const groups = searchChoices(option, query);
  return html`<div class="ws-option">
    ${long ? html`<label class="ws-option-search"><${Icon} name="search" size=${14} /><span class="sr-only">Search ${option.name.toLowerCase()}</span>
      <input class="input" type="search" value=${query} placeholder=${`Search ${option.choices.length} choices`} autoFocus=${autoFocus} onInput=${(e) => setQuery(e.currentTarget.value)} /></label>` : null}
    ${groups.length ? groups.map((group, n) => html`<div key=${group.label ?? n}>
      ${group.label ? html`<p class="ws-option-group">${group.label}</p>` : null}
      <${Choices} value=${value} options=${group.choices.map((c) => ({ value: c.value, label: c.name, hint: c.description }))} onPick=${onPick} />
    </div>`) : html`<p class="ws-chip-note">Nothing matches “${query}”.</p>`}
  </div>`;
}

/** A short row of buttons for an option with few choices (effort, speed), inside the model panel. */
function OptionRow({ option, value, onPick, locked }) {
  return html`<div class="ws-option-row">
    <span class="ws-option-row-name">${option.name}</span>
    <div class="segmented segmented-sm" role="radiogroup" aria-label=${option.name}>
      ${option.choices.map((c) => html`<button key=${c.value} type="button" role="radio" aria-checked=${String(c.value === value)} class=${c.value === value ? 'is-on' : ''}
        title=${c.description || undefined} disabled=${Boolean(locked)} onClick=${() => onPick(c.value)}><span>${c.name}</span></button>`)}
    </div>
    ${locked ? html`<p class="ws-chip-note">${locked}</p>` : null}
  </div>`;
}

/**
 * The model chip: the tool's models (searchable, in the tool's groups), and under them its effort and speed
 * when the tool offers them. `values` are the current choices by option id; `onChange(id, value)` sets one.
 * `lockedWhy(option)` returns the reason an option cannot change now, or null.
 */
export function ModelChip({ options = [], values = {}, onChange, lockedWhy = () => null, up = false, empty = null, toolName = 'This tool' }) {
  const model = optionOf(options, 'model');
  const effort = optionOf(options, 'effort');
  const speed = optionOf(options, 'speed');
  const valueOf = (option) => values[option.id] ?? option.value;
  if (!model && !effort && !speed) {
    return html`<${Chip} label="Model" value="Tool default" icon="spark" quiet locked=${empty || `${toolName} has not offered a choice of model yet.`} />`;
  }
  const parts = [model ? optionLabel(model, valueOf(model)) : null, effort && valueOf(effort) && valueOf(effort) !== 'default' ? optionLabel(effort, valueOf(effort)) : null].filter(Boolean);
  const allLocked = [model, effort, speed].filter(Boolean).every((option) => lockedWhy(option));
  if (allLocked) return html`<${Chip} label="Model" icon="spark" quiet value=${parts.join(', ') || 'Tool default'} locked=${lockedWhy(model || effort || speed)} />`;
  return html`<${Chip} label="Model" icon="spark" quiet value=${parts.join(', ') || 'Tool default'} wide up=${up} hint="The model that answers, and how long it thinks">
    ${(close) => html`
      ${model ? (lockedWhy(model)
        ? html`<p class="ws-chip-note">Model: ${optionLabel(model, valueOf(model))}. ${lockedWhy(model)}</p>`
        : html`<${OptionChoices} option=${model} value=${valueOf(model)} autoFocus onPick=${(v) => { onChange(model.id, v); if (!effort && !speed) close(); }} />`) : null}
      ${effort ? html`<${OptionRow} option=${effort} value=${valueOf(effort)} locked=${lockedWhy(effort)} onPick=${(v) => onChange(effort.id, v)} />` : null}
      ${speed ? html`<${OptionRow} option=${speed} value=${valueOf(speed)} locked=${lockedWhy(speed)} onPick=${(v) => onChange(speed.id, v)} />` : null}`}
  </${Chip}>`;
}

/** Any other option the tool offers (its modes, a context size), as its own chip. */
export function OtherOptionChips({ options = [], values = {}, onChange, lockedWhy = () => null, up = false }) {
  return options.filter((o) => !['model', 'effort', 'speed'].includes(o.category)).map((option) => {
    const value = values[option.id] ?? option.value;
    const why = lockedWhy(option);
    if (why) return html`<${Chip} key=${option.id} label=${option.name} value=${optionLabel(option, value)} locked=${why} />`;
    return html`<${Chip} key=${option.id} label=${option.name} value=${optionLabel(option, value)} hint=${option.description} up=${up}>
      ${(close) => html`<${OptionChoices} option=${option} value=${value} onPick=${(v) => { onChange(option.id, v); close(); }} />`}
    </${Chip}>`;
  });
}

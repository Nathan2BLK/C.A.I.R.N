// Buttons and small controls. Use these instead of raw <button> so every action has the same vocabulary.
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';
import { toast } from './toast.mjs';
import { snapToStop } from '../lib/things.mjs';
import { follow } from '../lib/wait.mjs';

/**
 * useWaiting(handler) -> [waiting, run]: the loading state of one control. When the handler returns a promise
 * (an async function, confirmAction, runAction, useAsk), the control shows it is working until the promise ends
 * and ignores further clicks; an error nobody caught becomes a message. It stays focusable: not `disabled`.
 */
export function useWaiting(handler) {
  const [waiting, setWaiting] = useState(false);
  const held = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = (...args) => {
    if (held.current || !handler) return;
    held.current = follow(handler(...args), (on) => { if (!on) held.current = false; if (alive.current) setWaiting(on); },
      { failed: (error) => toast({ tone: 'error', title: 'That did not work', body: (error && error.message) || 'Cairn did not answer. Try again.', timeout: 9000 }) });
  };
  return [waiting, run];
}

/**
 * Copy text and say what happened. Resolves true when copied; when the browser refuses the clipboard
 * (permission, insecure context, no API) it shows the text to copy by hand and resolves false. Never throws.
 * `notify` is the toast function (a test seam).
 */
export async function copyText(text, { notify = toast } = {}) {
  try {
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : null;
    if (!clip || typeof clip.writeText !== 'function') throw new Error('no clipboard');
    await clip.writeText(String(text));
    return true;
  } catch {
    notify({ tone: 'warn', title: 'The browser blocked the clipboard', body: `Select and copy it by hand: ${text}`, timeout: 9000 });
    return false;
  }
}

// "Copied" for 1.5 s after a successful copy, then the label comes back.
function useCopied() {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (text) => {
    if (!(await copyText(text))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return [copied, copy];
}

/** <CopyButton text label="Copy the path" />: a Button that copies `text` and reads "Copied" for a moment. */
export function CopyButton({ text, label = 'Copy', size = 'sm', variant = 'secondary', className = '' }) {
  const [copied, copy] = useCopied();
  return html`<${Button} size=${size} variant=${variant} icon=${copied ? 'check' : 'copy'} className=${className} onClick=${() => copy(typeof text === 'function' ? text() : text)}>
    <span aria-live="polite">${copied ? 'Copied' : label}</span>
  </${Button}>`;
}

/** <Button variant="primary|secondary|ghost|danger" size="md|sm" icon? busy? …>Label</Button> */
export function Button({ variant = 'secondary', size = 'md', icon, iconRight, busy = false, disabled = false, children, className = '', type = 'button', onClick, ...rest }) {
  const [waiting, run] = useWaiting(onClick);
  const working = busy || waiting;
  return html`<button type=${type} class=${`btn btn-${variant} btn-${size} ${working ? 'is-busy' : ''} ${className}`} aria-busy=${working ? 'true' : undefined} aria-disabled=${waiting ? 'true' : undefined} disabled=${disabled || busy} onClick=${onClick ? run : undefined} ...${rest}>
    ${working ? html`<span class="btn-spinner" aria-hidden="true"></span>` : icon ? html`<${Icon} name=${icon} size=${16} />` : null}
    ${children ? html`<span>${children}</span>` : null}
    ${iconRight ? html`<${Icon} name=${iconRight} size=${16} />` : null}
  </button>`;
}

/** <IconButton icon="close" label="Close" /> label is required (accessible name and tooltip). */
export function IconButton({ icon, label, size = 'md', className = '', pressed, onClick, ...rest }) {
  const [waiting, run] = useWaiting(onClick);
  return html`<button type="button" class=${`icon-btn icon-btn-${size} ${waiting ? 'is-busy' : ''} ${className}`} aria-busy=${waiting ? 'true' : undefined} aria-disabled=${waiting ? 'true' : undefined} onClick=${onClick ? run : undefined} aria-label=${label} title=${label} aria-pressed=${pressed === undefined ? undefined : String(pressed)} ...${rest}>${waiting ? html`<span class="btn-spinner" aria-hidden="true"></span>` : html`<${Icon} name=${icon} size=${size === 'sm' ? 16 : 18} />`}</button>`;
}

/**
 * useGlide(ref, selector, key): a marker that glides to the chosen item of a group (segmented controls, tabs)
 * instead of jumping. Sets --glide-x/-y/-w/-h on the group and the `has-glide` class; the CSS draws the marker
 * (components.css, usage.css) with the motion tokens, so Motion › Still makes it jump again. Follows resizes.
 */
export function useGlide(ref, selector, key) {
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) return undefined;
    const place = () => {
      const on = group.querySelector(selector);
      if (!on) { group.classList.remove('has-glide'); return; }
      group.style.setProperty('--glide-x', `${on.offsetLeft}px`);
      group.style.setProperty('--glide-y', `${on.offsetTop}px`);
      group.style.setProperty('--glide-w', `${on.offsetWidth}px`);
      group.style.setProperty('--glide-h', `${on.offsetHeight}px`);
      // The first placement does not slide in from the corner.
      if (!group.classList.contains('has-glide')) requestAnimationFrame(() => group.classList.add('is-gliding'));
      group.classList.add('has-glide');
    };
    place();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    if (watch) watch.observe(group);
    return () => { if (watch) watch.disconnect(); };
  }, [key]);
}

/** <Segmented label="Theme" value="dark" options={[{value,label,icon?}]} onChange /> the chosen stone glides to its place. */
export function Segmented({ label, value, options, onChange, size = 'md' }) {
  const ref = useRef(null);
  useGlide(ref, 'button.is-on', `${value}|${options.map((o) => o.label).join('|')}`);
  return html`<div ref=${ref} class=${`segmented segmented-${size}`} role="radiogroup" aria-label=${label}>
    ${options.map((o) => html`<button type="button" role="radio" aria-checked=${String(o.value === value)} class=${o.value === value ? 'is-on' : ''}
      onClick=${() => onChange(o.value)} title=${o.title}>
      ${o.icon ? html`<${Icon} name=${o.icon} size=${14} />` : null}${o.swatch ? html`<span class=${`swatch swatch-${o.value}`} aria-hidden="true"></span>` : null}<span>${o.label}</span>
    </button>`)}
  </div>`;
}

/**
 * <HoldButton label="Reset" onConfirm hint? icon? variant? /> for an action that cannot be undone: press and
 * hold (pointer, Enter or Space) until the fill reaches the end (900 ms), let go earlier and nothing happens.
 * Screen readers hear the hint; the fill uses the motion tokens' curve but always takes the hold time.
 */
export const HOLD_MS = 900;
export function HoldButton({ label, onConfirm, hint = 'Press and hold to confirm', icon, variant = 'danger', size = 'sm', className = '', disabled = false }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef(0);
  const hintId = useRef(`hold-${Math.random().toString(36).slice(2, 8)}`).current;
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = () => {
    if (disabled || timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => { timer.current = 0; setHolding(false); onConfirm && onConfirm(); }, HOLD_MS);
  };
  const cancel = () => { clearTimeout(timer.current); timer.current = 0; setHolding(false); };
  const key = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (e.type === 'keydown') start(); else cancel(); } };
  return html`<button type="button" class=${`btn btn-${variant} btn-${size} hold-btn ${holding ? 'is-holding' : ''} ${className}`} disabled=${disabled}
    aria-describedby=${hintId} onPointerDown=${start} onPointerUp=${cancel} onPointerLeave=${cancel} onPointerCancel=${cancel}
    onKeyDown=${key} onKeyUp=${key} onBlur=${cancel} onClick=${(e) => e.preventDefault()}>
    <span class="hold-fill" aria-hidden="true"></span>
    ${icon ? html`<${Icon} name=${icon} size=${16} />` : null}<span>${holding ? 'Keep holding…' : label}</span>
    <span id=${hintId} class="sr-only">${hint}</span>
  </button>`;
}

/**
 * <Switch checked onChange label word? disabled? size? /> an on/off control (role="switch").
 * The knob is a small stone that settles. `word` shows On/Off (or a pair you give: ['Shown', 'Hidden']) after it;
 * `label` is the accessible name (required when no visible label sits next to it).
 */
export function Switch({ checked, onChange, label, word = true, busy = false, disabled = false, size = 'md', className = '', ...rest }) {
  const [waiting, run] = useWaiting(onChange);
  const working = busy || waiting;
  const words = Array.isArray(word) ? word : ['On', 'Off'];
  return html`<button type="button" role="switch" class=${`switch switch-${size} ${working ? 'is-busy' : ''} ${className}`} aria-checked=${String(!!checked)} aria-label=${label}
    aria-busy=${working ? 'true' : undefined} aria-disabled=${working ? 'true' : undefined} disabled=${disabled} onClick=${() => { if (!working) run(!checked); }} ...${rest}>
    <span class="switch-track" aria-hidden="true">${working ? html`<span class="btn-spinner switch-spinner"></span>` : html`<span class="switch-thumb"></span>`}</span>
    ${word ? html`<span class="switch-word" aria-hidden="true">${working ? 'Saving…' : checked ? words[0] : words[1]}</span>` : null}
  </button>`;
}

/** <Checkbox checked onChange label hint? disabled? locked? /> a 3 px square box with a label (and a hint under it). */
export function Checkbox({ checked, onChange, label, hint, disabled = false, locked = false, className = '' }) {
  return html`<label class=${`check ${disabled || locked ? 'is-disabled' : ''} ${className}`}>
    <input type="checkbox" checked=${!!checked} disabled=${disabled || locked} onChange=${(e) => onChange && onChange(e.currentTarget.checked)} />
    <span class="check-box" aria-hidden="true"></span>
    <span class="check-text"><span class="check-label">${label}</span>${hint ? html`<small class="check-hint">${hint}</small>` : null}</span>
  </label>`;
}

/**
 * <Slider value min max step onChange label display? /> a range with an accent fill and a slab thumb.
 * The fill is drawn from data-fill (0..100 in steps of 5) matched in components.css: no inline style.
 * `stops` ([{ value, label }]) are values worth landing on: a tick each, and a dragged thumb is pulled onto the one
 * it comes near (the arrow keys still reach every step). The label of the stop it rests on shows after the value.
 */
export function Slider({ value, min = 0, max = 100, step = 1, onChange, label, display, stops = null, className = '' }) {
  const dragging = useRef(false);
  const at = stops ? stops.find((s) => Math.abs(s.value - Number(value)) < step / 2) : null;
  const pct = max > min ? Math.round((((Number(value) - min) / (max - min)) * 100) / 5) * 5 : 0;
  return html`<div class=${`slider ${className}`}>
    <span class="slider-rail">
      ${stops ? html`<svg class="slider-stops" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
        ${stops.map((s) => { const x = max > min ? ((s.value - min) / (max - min)) * 100 : 0; return html`<line key=${s.value} class=${s === at ? 'is-on' : ''} x1=${x} x2=${x} y1="15" y2="20" />`; })}
      </svg>` : null}
      <input type="range" class="range" min=${min} max=${max} step=${stops ? 'any' : step} value=${value} aria-label=${label} data-fill=${String(Math.max(0, Math.min(100, pct)))}
        aria-valuetext=${at ? `${display ?? value}, ${at.label}` : display}
        onPointerDown=${() => { dragging.current = true; }} onPointerUp=${() => { dragging.current = false; }} onPointerCancel=${() => { dragging.current = false; }}
        onKeyDown=${(e) => {
          if (!stops || !['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(e.key)) return;
          e.preventDefault();
          const next = Math.max(min, Math.min(max, Number(value) + (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -step : step)));
          if (onChange) onChange(next);
        }}
        onInput=${(e) => {
          let v = Number(e.currentTarget.value);
          if (stops) {
            const on = dragging.current ? snapToStop(v, stops, { min, max }) : v;
            v = on === v ? Math.round((v - min) / step) * step + min : on;
            e.currentTarget.value = String(v);
          }
          if (onChange) onChange(v);
        }} />
    </span>
    ${display !== undefined ? html`<output class="slider-value num">${display}</output>` : null}
    ${stops ? html`<span class=${`slider-note ${at ? 'is-on' : ''}`}>${at ? at.label : ''}</span>` : null}
  </div>`;
}

/** <Field label hint? error? id>control</Field> a label over a control; the control should carry class="input" (or field-input). */
export function Field({ label, hint, error, id, children, className = '' }) {
  return html`<div class=${`field ${className}`}>
    ${label ? html`<label class="field-label" for=${id}>${label}</label>` : null}
    ${children}
    ${error ? html`<p class="field-error small" role="alert">${error}</p>` : hint ? html`<p class="field-hint">${hint}</p>` : null}
  </div>`;
}

/** <Kbd>Ctrl</Kbd> */
export const Kbd = ({ children }) => html`<kbd class="kbd">${children}</kbd>`;

/** <CommandHint cmd="cairn doctor --json" /> shows the CLI command behind a view, with copy. */
export function CommandHint({ cmd, source = false }) {
  const [copied, copy] = useCopied();
  return html`<button type="button" class=${`cmd-hint ${source ? 'is-source' : ''} ${copied ? 'is-copied' : ''}`} onClick=${() => copy(cmd)} title="Copy the CLI command behind this view">
    <${Icon} name=${copied ? 'check' : 'terminal'} size=${13} /><code>${cmd}</code><span class="cmd-hint-copied" aria-live="polite">${copied ? 'Copied' : ''}</span>
  </button>`;
}

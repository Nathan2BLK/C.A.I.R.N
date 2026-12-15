// Buttons and small controls. Use these instead of raw <button> so every action has the same vocabulary.
import { html } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';

/** <Button variant="primary|secondary|ghost|danger" size="md|sm" icon? busy? …>Label</Button> */
export function Button({ variant = 'secondary', size = 'md', icon, iconRight, busy = false, disabled = false, children, className = '', type = 'button', ...rest }) {
  return html`<button type=${type} class=${`btn btn-${variant} btn-${size} ${busy ? 'is-busy' : ''} ${className}`} aria-busy=${busy ? 'true' : undefined} disabled=${disabled || busy} ...${rest}>
    ${busy ? html`<span class="btn-spinner" aria-hidden="true"></span>` : icon ? html`<${Icon} name=${icon} size=${16} />` : null}
    ${children ? html`<span>${children}</span>` : null}
    ${iconRight ? html`<${Icon} name=${iconRight} size=${16} />` : null}
  </button>`;
}

/** <IconButton icon="close" label="Close" /> label is required (accessible name and tooltip). */
export function IconButton({ icon, label, size = 'md', className = '', pressed, ...rest }) {
  return html`<button type="button" class=${`icon-btn icon-btn-${size} ${className}`} aria-label=${label} title=${label} aria-pressed=${pressed === undefined ? undefined : String(pressed)} ...${rest}><${Icon} name=${icon} size=${size === 'sm' ? 16 : 18} /></button>`;
}

/** <Segmented label="Theme" value="dark" options={[{value,label,icon?}]} onChange /> */
export function Segmented({ label, value, options, onChange, size = 'md' }) {
  return html`<div class=${`segmented segmented-${size}`} role="radiogroup" aria-label=${label}>
    ${options.map((o) => html`<button type="button" role="radio" aria-checked=${String(o.value === value)} class=${o.value === value ? 'is-on' : ''}
      onClick=${() => onChange(o.value)} title=${o.title}>
      ${o.icon ? html`<${Icon} name=${o.icon} size=${14} />` : null}${o.swatch ? html`<span class=${`swatch swatch-${o.value}`} aria-hidden="true"></span>` : null}<span>${o.label}</span>
    </button>`)}
  </div>`;
}

/**
 * <Switch checked onChange label word? disabled? size? /> an on/off control (role="switch").
 * The knob is a small stone that settles. `word` shows On/Off (or a pair you give: ['Shown', 'Hidden']) after it;
 * `label` is the accessible name (required when no visible label sits next to it).
 */
export function Switch({ checked, onChange, label, word = true, disabled = false, size = 'md', className = '', ...rest }) {
  const words = Array.isArray(word) ? word : ['On', 'Off'];
  return html`<button type="button" role="switch" class=${`switch switch-${size} ${className}`} aria-checked=${String(!!checked)} aria-label=${label}
    disabled=${disabled} onClick=${() => onChange && onChange(!checked)} ...${rest}>
    <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
    ${word ? html`<span class="switch-word" aria-hidden="true">${checked ? words[0] : words[1]}</span>` : null}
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
 */
export function Slider({ value, min = 0, max = 100, step = 1, onChange, label, display, className = '' }) {
  const pct = max > min ? Math.round((((Number(value) - min) / (max - min)) * 100) / 5) * 5 : 0;
  return html`<div class=${`slider ${className}`}>
    <input type="range" class="range" min=${min} max=${max} step=${step} value=${value} aria-label=${label} data-fill=${String(Math.max(0, Math.min(100, pct)))}
      onInput=${(e) => onChange && onChange(Number(e.currentTarget.value))} />
    ${display !== undefined ? html`<output class="slider-value num">${display}</output>` : null}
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
  const copy = () => navigator.clipboard?.writeText(cmd);
  return html`<button type="button" class=${`cmd-hint ${source ? 'is-source' : ''}`} onClick=${copy} title="Copy the CLI command behind this view">
    <${Icon} name="terminal" size=${13} /><code>${cmd}</code>
  </button>`;
}

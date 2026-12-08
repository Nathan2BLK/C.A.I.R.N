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

/** <Kbd>Ctrl</Kbd> */
export const Kbd = ({ children }) => html`<kbd class="kbd">${children}</kbd>`;

/** <CommandHint cmd="cairn doctor --json" /> shows the CLI command behind a view, with copy. */
export function CommandHint({ cmd }) {
  const copy = () => navigator.clipboard?.writeText(cmd);
  return html`<button type="button" class="cmd-hint" onClick=${copy} title="Copy the CLI command behind this view">
    <${Icon} name="terminal" size=${13} /><code>${cmd}</code>
  </button>`;
}

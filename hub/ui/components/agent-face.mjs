// <AgentFace>: the stone character of an agent (lib/agent-face.mjs says which stone and which mood).
// <PlanCairn>: the plan of a session as a cairn, one stone set down per finished part.
// <DetailDial>: one control for how the session is shown, with a knob that slides to the chosen stop.
// Drawn in SVG with classes only (the page allows no style attribute); motion is transform and opacity,
// and stops under prefers-reduced-motion (styles/screens/workspace.css).
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { useGlide } from './controls.mjs';
import { agentFace, FACE_SHAPES, faceMood, MOOD_WORD, planCairn } from '../lib/agent-face.mjs';

/**
 * <AgentFace name status? asking? lead? look? size? /> `look`: faces, initials or none (the person's choice).
 * `quiet`: the mood shows but nothing moves (rows of a long list; only a few faces on screen may move).
 * Decorative when a name sits beside it (`label={false}`); otherwise it carries "Planner, working".
 */
export function AgentFace({ name, status = 'idle', asking = false, lead = false, look = 'faces', size = 22, label = false, quiet = false, className = '' }) {
  if (look === 'none') return null;
  const face = agentFace(name, { lead });
  const mood = faceMood(status, { asking });
  const text = `${face.name}, ${MOOD_WORD[mood]}`;
  return html`<svg class=${`agent-face face-${face.hue} mood-${mood} ${quiet ? 'is-quiet' : ''} ${className}`} width=${size} height=${size} viewBox="0 0 24 24"
    role=${label ? 'img' : null} aria-label=${label ? text : null} aria-hidden=${label ? null : 'true'}>
    ${face.crown ? html`<rect class="face-crown" x="9" y="1.200" width="6" height="3.400" rx="1.700" />` : null}
    <path class="face-stone" d=${FACE_SHAPES[face.shape]} />
    ${look === 'initials'
      ? html`<text class="face-initials" x="12" y="17.600" text-anchor="middle">${face.initials}</text>`
      : html`<g class="face-eyes">
        ${mood === 'done'
          ? html`<path class="face-lid" d="M7.800 14.600q1.500-1.900 3 0M12.900 14.600q1.500-1.900 3 0" />`
          : mood === 'resting'
            ? html`<path class="face-lid" d="M7.900 14.400h2.800M13.300 14.400h2.800" />`
            : mood === 'failed'
              ? html`<path class="face-lid" d="M8 13.300l2.400 2.200M10.400 13.300 8 15.500M13.600 13.300l2.400 2.200M16 13.300l-2.400 2.200" />`
              : html`<ellipse class="face-eye" cx="9.300" cy="14.200" rx="1.150" ry="1.500" /><ellipse class="face-eye" cx="14.700" cy="14.200" rx="1.150" ry="1.500" />`}
      </g>`}
    ${mood === 'asking' ? html`<rect class="face-flag" x="18.200" y="3.600" width="4.200" height="4.200" rx="1" />` : null}
  </svg>`;
}

/** <PlanCairn plan /> the plan as stones; the newest one drops into place when a part finishes while you watch. */
export function PlanCairn({ plan = [] }) {
  const cairn = planCairn(plan);
  const seen = useRef(null);
  const [drop, setDrop] = useState(0);
  const placed = cairn ? cairn.placed : 0;
  useEffect(() => {
    if (seen.current !== null && placed > seen.current) setDrop((n) => n + 1);
    seen.current = placed;
  }, [placed]);
  if (!cairn) return null;
  const size = 34;
  const gap = 1.400;
  const height = (size - 5) / cairn.stones - gap;
  return html`<span class=${`plan-cairn ${cairn.done === cairn.total ? 'is-done' : ''}`} role="img" aria-label=${cairn.label} title=${cairn.label}>
    <svg width=${size} height=${size} viewBox=${`0 0 ${size} ${size}`} aria-hidden="true">
      <path class="stones-ground" d=${`M1 ${size - 1}h${size - 2}`} />
      ${Array.from({ length: cairn.stones }, (_, i) => {
        const width = size * (0.920 - 0.600 * (i / Math.max(1, cairn.stones - 1)));
        const y = size - 2.500 - (i + 1) * (height + gap) + gap;
        const top = i === placed - 1;
        const state = i < placed ? (top ? 'is-placed is-top' : 'is-placed') : 'is-ghost';
        return html`<rect key=${top ? `top-${drop}` : `s-${i}`} class=${`plan-stone ${state} ${top && drop ? 'is-dropping' : ''}`}
          x=${((size - width) / 2).toFixed(2)} y=${y.toFixed(2)} width=${width.toFixed(2)} height=${height.toFixed(2)} rx=${(height / 2).toFixed(2)} />`;
      })}
    </svg>
    <span class="plan-cairn-count">${cairn.done} of ${cairn.total}</span>
  </span>`;
}

/**
 * <DetailDial label value stops onChange /> `stops`: [{ value, label, hint }], two to four of them.
 * A radio group like Segmented, with one knob that slides under the chosen stop; the hint of the chosen stop
 * shows under the dial. Arrow keys move along the stops.
 */
export function DetailDial({ label, value, stops, onChange }) {
  const at = Math.max(0, stops.findIndex((s) => s.value === value));
  const ref = useRef(null);
  useGlide(ref, 'button.is-on', `${value}|${stops.map((s) => s.label).join('|')}`);
  const onKey = (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = stops[(at + step + stops.length) % stops.length];
    onChange(next.value);
    e.currentTarget.querySelector(`[data-stop="${next.value}"]`)?.focus();
  };
  return html`<div class="ws-dial-wrap">
    <div ref=${ref} class="ws-dial" role="radiogroup" aria-label=${label} onKeyDown=${onKey}>
      <span class="ws-dial-knob" aria-hidden="true"></span>
      ${stops.map((s, i) => html`<button key=${s.value} type="button" role="radio" data-stop=${s.value} aria-checked=${String(i === at)} tabIndex=${i === at ? 0 : -1}
        class=${i === at ? 'is-on' : ''} title=${s.hint} onClick=${() => onChange(s.value)}>${s.label}</button>`)}
    </div>
  </div>`;
}

// The Team signature: the agent team as a cairn map. The coordinator sits at the top; the specialists
// sit on three ledges by tier (deep, standard, light); each trail from the coordinator is as thick as
// the work it handed out. A stone's size follows its hand-offs; an unused role is a hollow stone.
// Hover or focus a stone: its trail from the coordinator lights up with its hand-off count, the rest dim.
// Click or Enter on a stone opens the agent drawer. SVG attributes only (CSP), text alternative included.
import { html, useState } from '../vendor/preact-htm.mjs';
import { fmtInt, plural } from '../lib/format.mjs';

const W = 960;
const TIERS = [{ id: 'deep', label: 'Deep', y: 196 }, { id: 'standard', label: 'Standard', y: 300 }, { id: 'light', label: 'Light', y: 404 }];
const H = 460;
const TOP = { x: W / 2, y: 64 };

// A split stone: an irregular hexagon, seeded by the name so it stays the same between renders.
function seed(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1000) / 1000; }; }
export function stonePath(name, cx, cy, r) {
  const rnd = seed(name);
  const pts = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (Math.PI / 3) * i + (rnd() - 0.5) * 0.5 - Math.PI / 2;
    const rr = r * (0.82 + rnd() * 0.22) * (i % 3 === 0 ? 0.86 : 1.06);
    pts.push(`${(cx + Math.cos(a) * rr * 1.18).toFixed(1)},${(cy + Math.sin(a) * rr * 0.82).toFixed(1)}`);
  }
  return `M${pts.join('L')}Z`;
}

/** Layout: one ledge per tier, stones spread evenly, busiest first from the middle out. Pure (tested). */
export function graphLayout(agents = []) {
  const max = Math.max(1, ...agents.map((a) => (a.usage && a.usage.dispatches) || 0));
  return TIERS.flatMap((t) => {
    const row = agents.filter((a) => (a.tier || 'standard') === t.id)
      .sort((a, b) => ((b.usage && b.usage.dispatches) || 0) - ((a.usage && a.usage.dispatches) || 0) || a.label.localeCompare(b.label));
    // Busiest in the middle, then alternating out, so the heavy trails stay short.
    const order = [];
    row.forEach((a, i) => (i % 2 === 0 ? order.push(a) : order.unshift(a)));
    const left = 150; const right = W - 40; const span = right - left;
    return order.map((a, i) => {
      const d = (a.usage && a.usage.dispatches) || 0;
      return { a, tier: t.id, x: order.length === 1 ? left + span / 2 : left + (span * (i + 0.5)) / order.length, y: t.y, r: 16 + 14 * Math.sqrt(d / max), w: 1 + 9 * (d / max), d };
    });
  });
}

/** The trail from the coordinator to a stone, and the point halfway along it (for the hand-off label). Pure (tested). */
export function trailPath(n) {
  const p0 = [TOP.x, TOP.y + 24]; const p1 = [TOP.x, (TOP.y + n.y) / 2 + 20]; const p2 = [n.x, (TOP.y + n.y) / 2 - 10]; const p3 = [n.x, n.y - n.r * 0.8];
  const mid = [0, 1].map((k) => 0.125 * p0[k] + 0.375 * p1[k] + 0.375 * p2[k] + 0.125 * p3[k]);
  return { d: `M${p0[0]} ${p0[1]} C ${p1[0]} ${p1[1]}, ${p2[0]} ${p2[1]}, ${p3[0]} ${p3[1]}`, mid };
}

/** <TeamGraph lead agents measured days onOpen(a) mark? /> : mark(a) gives the attributes that make an agent a thing (lib/things.mjs). */
export function TeamGraph({ lead, agents, measured, days, onOpen, mark = () => ({}) }) {
  const nodes = graphLayout(agents);
  const [hot, setHot] = useState(null); // the agent name whose trail is lit (hover or keyboard focus)
  const lit = (name) => ({ onPointerEnter: () => setHot(name), onPointerLeave: () => setHot(null), onFocus: () => setHot(name), onBlur: () => setHot(null) });
  const hotNode = nodes.find((n) => n.a.name === hot);
  const key = (a) => (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(a); } };
  const total = nodes.reduce((s, n) => s + n.d, 0);
  const desc = measured
    ? `The coordinator handed out ${plural(total, 'task')} in ${days} days: ${nodes.filter((n) => n.d).sort((a, b) => b.d - a.d).map((n) => `${n.a.label} ${fmtInt(n.d)}`).join(', ') || 'none'}.`
    : 'Hand-offs are not counted yet: run an audit.';
  return html`<figure class=${`tg ${hotNode ? 'has-hot' : ''}`}>
    <svg class="tg-svg" viewBox=${`0 0 ${W} ${H}`} role="group" aria-labelledby="tg-title tg-desc">
      <title id="tg-title">Your agent team: the coordinator and ${plural(agents.length, 'specialist')} by tier</title>
      <desc id="tg-desc">${desc}</desc>
      ${TIERS.map((t) => html`<g class=${`tg-ledge tier-${t.id}`}>
        <path class="tg-ledge-line" d=${`M120 ${t.y + 40} H${W - 20}`} />
        <text class="tg-ledge-label" x="16" y=${t.y + 4}>${t.label}</text>
        <text class="tg-ledge-sub" x="16" y=${t.y + 22}>${t.id === 'deep' ? 'strongest model' : t.id === 'light' ? 'fastest model' : 'balanced model'}</text>
      </g>`)}
      ${nodes.map((n, i) => html`<path key=${`e-${n.a.name}`} class=${`tg-trail ${n.d ? '' : 'is-idle'} ${hot === n.a.name ? 'is-hot' : ''} trail-draw`} pathLength="1" data-k=${String(Math.min(7, i))}
        d=${trailPath(n).d} stroke-width=${measured ? Math.max(2, n.w) : 1.2} />`)}
      ${hotNode ? html`<text class="tg-trail-label" x=${trailPath(hotNode).mid[0] + (hotNode.x < TOP.x ? -10 : 10)} y=${trailPath(hotNode).mid[1]}
        text-anchor=${hotNode.x < TOP.x ? 'end' : 'start'} aria-hidden="true">${measured ? plural(hotNode.d, 'hand-off') : 'not counted yet'}</text>` : null}
      ${lead ? html`<g class="tg-node is-lead" tabindex="0" role="button" aria-label=${`${lead.label}: you talk to it. Open its details`} onClick=${() => onOpen(lead)} onKeyDown=${key(lead)} ...${mark(lead)}>
        <rect class="tg-hit" x=${TOP.x - 34} y=${TOP.y - 42} width="220" height="76" />
        <path class="tg-stone" d=${stonePath(lead.name, TOP.x, TOP.y, 30)} />
        <path class="tg-cap" d=${stonePath(`${lead.name}-cap`, TOP.x, TOP.y - 30, 9)} />
        <text class="tg-name is-lead" x=${TOP.x + 46} y=${TOP.y + 2}>${lead.label}</text>
        <text class="tg-meta" x=${TOP.x + 46} y=${TOP.y + 20}>You talk to it${measured && lead.usage.measured ? ` · ${plural(lead.usage.sessions, 'session')}` : ''}</text>
      </g>` : null}
      ${nodes.map((n, i) => html`<g key=${n.a.name} class=${`tg-node tier-${n.tier} ${n.a.unused ? 'is-unused' : ''} ${!n.a.core ? 'is-pack' : ''} ${hot === n.a.name ? 'is-hot' : ''}`} tabindex="0" role="button" ...${lit(n.a.name)}
          aria-label=${`${n.a.label}, ${n.tier} tier${measured ? `, ${plural(n.d, 'hand-off')}` : ''}. Open its details`} onClick=${() => onOpen(n.a)} onKeyDown=${key(n.a)} ...${mark(n.a)}>
        <rect class="tg-hit" x=${n.x - Math.max(n.r, 56)} y=${n.y - n.r - 4} width=${Math.max(n.r, 56) * 2} height=${n.r * 2 + (n.a.core ? 30 : 44)} />
        <g class="settle-in" data-k=${String(Math.min(7, i))}>
          <path class="tg-stone" d=${stonePath(n.a.name, n.x, n.y, n.r)} />
          ${measured && n.d ? html`<text class="tg-count" x=${n.x} y=${n.y + 4}>${fmtInt(n.d)}</text>` : null}
        </g>
        <text class="tg-name" x=${n.x} y=${n.y + n.r + 18}>${n.a.label}</text>
        ${!n.a.core ? html`<text class="tg-meta" x=${n.x} y=${n.y + n.r + 33}>${n.a.pack} pack</text>` : null}
      </g>`)}
    </svg>
    <figcaption class="tg-caption small">
      <span><span class="tg-key-trail" aria-hidden="true"></span>Trail width: tasks handed out${measured ? `, last ${days} days` : ''}</span>
      <span><span class="tg-key-stone" aria-hidden="true"></span>Stone size: the same count</span>
      <span><span class="tg-key-idle" aria-hidden="true"></span>Hollow: not used lately</span>
      <span class="faint">Point at a stone to follow its trail; click it to read its contract.</span>
    </figcaption>
  </figure>`;
}

// The work trace of one session: a lane for you, one for the main agent and one per agent that got work.
// Each run is a stone slab from hand-off to answer; a thin trail drops from whoever handed the work out
// and climbs back when the answer returns (rose and crossed when it came back failed, dashed while it
// has not come back). Quiet stretches are folded so the work stays readable. Hover or focus a run to
// light its trail; Enter or click selects it (the caller shows its messages). SVG attributes only (CSP).
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { traceLayout, runWords, doingText, liveUsageModel, workLogModel } from '../lib/model-work.mjs';
import { fmtTime, fmtTokens, plural } from '../lib/format.mjs';

/**
 * <WorkTrace detail selected onSelect(n) highlight? /> where detail is the data of GET /api/agents/work/session
 * (or the Workspace's live flow); highlight is a list of run numbers to light (a step of workSteps).
 */
export function WorkTrace({ detail, selected = null, onSelect = () => {}, width = 960, highlight = null }) {
  const L = traceLayout(detail, { width });
  const [hot, setHot] = useState(null);
  if (L.empty) return html`<p class="faint small wt-empty">Nothing to draw: this session has no times recorded.</p>`;
  const focus = hot ?? selected;
  const lightSet = hot !== null ? null : highlight && highlight.length ? new Set(highlight) : null;
  const isHot = (n) => (lightSet ? lightSet.has(n) : focus === n);
  const lit = (n) => ({ onPointerEnter: () => setHot(n), onPointerLeave: () => setHot(null), onFocus: () => setHot(n), onBlur: () => setHot(null) });
  const key = (n) => (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(n); } };
  const runs = L.runs;
  const failed = runs.filter((r) => r.ok === false).length;
  const desc = `${plural(runs.length, 'hand-off')} to ${plural(L.lanes.length - 2, 'agent')}${failed ? `, ${failed} came back failed` : ''}. ${runs.map(runWords).join(' ')}`;
  const usage = L.live ? liveUsageModel(detail.usage) : null;
  const running = runs.filter((r) => r.running);
  return html`<figure class=${`wt ${focus !== null || lightSet ? 'has-focus' : ''} ${L.busy ? 'is-busy' : ''} ${L.live ? 'is-live' : ''}`}>
    ${L.live ? html`<div class="wt-live" role="status" aria-live="polite">
      <span class="wt-live-dot" aria-hidden="true"></span>
      <span class="wt-live-word">${running.length ? `${plural(running.length, 'agent')} at work` : L.now.leadCurrent ? 'The main agent is working' : 'Waiting'}</span>
      ${usage && usage.tokens !== null ? html`<span class="wt-live-fig"><span class="num">${fmtTokens(usage.tokens)}</span> tokens</span>` : null}
      ${usage && usage.costUsd !== null ? html`<span class="wt-live-fig"><span class="num">$${usage.costUsd.toFixed(2)}</span> so far</span>` : null}
      ${usage && usage.context !== null ? html`<span class=${`wt-live-ctx is-${usage.contextTone}`} title=${usage.contextWord}>
        <span class="wt-live-ctx-bar" aria-hidden="true"><span class="wt-live-ctx-fill" data-pct=${String(Math.round(usage.context * 20) * 5)}></span></span>${usage.contextWord}</span>` : null}
    </div>` : null}
    <div class="wt-scroll">
      <svg class="wt-svg" viewBox=${`0 0 ${L.width} ${L.height}`} width=${L.width} height=${L.height} role="group" aria-labelledby="wt-title wt-desc">
        <title id="wt-title">Who worked when in this session</title>
        <desc id="wt-desc">${desc}</desc>
        ${L.ticks.map((t) => html`<g class="wt-tick" key=${`t${t.x}`}>
          <path class="wt-tick-line" d=${`M${t.x} 18 V${L.height - 4}`} />
          <text class="wt-tick-label" x=${t.x + 4} y="14">${fmtTime(t.ts)}</text>
        </g>`)}
        ${L.folds.map((f) => html`<g class="wt-fold" key=${`f${f.x}`} aria-hidden="true">
          <path class="wt-fold-zig" d=${`M${f.x - 4} 22 l8 6 l-8 6 l8 6`} />
          <path class="wt-fold-line" d=${`M${f.x} 44 V${L.height - 4}`} />
          <text class="wt-fold-label" x=${f.x - 9} y="30">${f.text}</text>
        </g>`)}
        ${L.lanes.map((l) => html`<g class=${`wt-lane is-${l.role}`} key=${`l-${l.name}`}>
          <path class="wt-lane-line" d=${`M${152} ${l.y} H${L.width - 8}`} />
          <text class="wt-lane-label" x="0" y=${l.y + 4}>${l.label}</text>
          ${l.runs ? html`<text class="wt-lane-count" x="0" y=${l.y + 19}>${plural(l.runs, 'run')}</text>` : null}
        </g>`)}
        ${L.asks.map((a) => html`<g class=${`wt-ask is-${a.origin}`} key=${`a${a.i}`}>
          <path class="wt-ask-link" d=${a.d} />
          <path class="wt-ask-mark" d=${`M${a.x - 5} ${L.lanes[0].y - 5} h10 v10 h-10 Z`} />
        </g>`)}
        ${(L.leadBars || []).map((b) => html`<rect class="wt-lead-bar" key=${`b${b.i}`} x=${b.x0} y=${b.y - 4} width=${b.x1 - b.x0} height="8" rx="2" />`)}
        ${L.links.map((k) => html`<path key=${`${k.kind}${k.n}`} class=${`wt-link is-${k.kind} ${isHot(k.n) ? 'is-hot' : ''}`} d=${k.d} />`)}
        ${runs.map((r, i) => html`<g key=${`r${r.n}`} class=${`wt-run ${r.ok === false ? 'is-failed' : ''} ${r.open ? 'is-open' : ''} ${r.running ? 'is-running' : ''} ${r.nested ? 'is-nested' : ''} ${isHot(r.n) ? 'is-hot' : ''} ${selected === r.n ? 'is-selected' : ''}`}
            tabindex="0" role="button" aria-pressed=${selected === r.n ? 'true' : 'false'} aria-label=${`Hand-off ${r.n}: ${runWords(r)} Show its messages`}
            onClick=${() => onSelect(r.n)} onKeyDown=${key(r.n)} ...${lit(r.n)}>
          <rect class="wt-hit" x=${r.x0 - 4} y=${r.y - 16} width=${r.x1 - r.x0 + 8} height="32" />
          <g class="settle-in" data-k=${String(Math.min(7, i))}>
            <rect class="wt-slab" x=${r.x0} y=${r.y - 10} width=${r.x1 - r.x0} height="20" rx="4" />
            <rect class="wt-slab-face" x=${r.x0 + 1} y=${r.y - 9} width=${Math.max(0, r.x1 - r.x0 - 2)} height="6" rx="3" />
          </g>
          ${r.ok === false ? html`<path class="wt-cross" d=${`M${r.x1 + 5} ${r.y - 5} l8 8 M${r.x1 + 13} ${r.y - 5} l-8 8`} />` : null}
          ${r.x1 - r.x0 > 26 ? html`<text class="wt-run-n" x=${r.x0 + 7} y=${r.y + 4}>${r.n}${r.x1 - r.x0 > 96 && Number.isFinite(r.tokens) ? ` · ${fmtTokens(r.tokens)}` : ''}</text>` : null}
        </g>`)}
        ${runs.filter((r) => r.running && r.current).map((r) => html`<text key=${`d${r.n}`} class="wt-doing" text-anchor="end" x=${r.x1 - 2} y=${r.y - 14}>${doingText(r.current)}</text>`)}
        ${L.now ? html`<g class="wt-now" aria-hidden="true">
          <path class="wt-now-line" d=${`M${L.now.x} 20 V${L.height - 4}`} />
          <text class="wt-now-label" x=${L.now.x} y="14">now</text>
          ${L.now.leadCurrent ? html`<text class="wt-doing" text-anchor="end" x=${L.now.x - 8} y=${L.now.leadY - 12}>${doingText(L.now.leadCurrent)}</text>` : null}
        </g>` : null}
      </svg>
    </div>
    <figcaption class="wt-caption small">
      <span><span class="wt-key-slab" aria-hidden="true"></span>A run, from hand-off to answer</span>
      <span><span class="wt-key-fail" aria-hidden="true"></span>Came back failed</span>
      ${L.live ? html`<span><span class="wt-key-run" aria-hidden="true"></span>Still working</span>` : html`<span><span class="wt-key-open" aria-hidden="true"></span>No answer recorded</span>`}
      ${L.folds.length ? html`<span><span class="wt-key-fold" aria-hidden="true"></span>Quiet time folded</span>` : null}
      <span class="faint">${L.live ? `Started ${fmtTime(L.t0)}, live.` : `Started ${fmtTime(L.t0)}, last activity ${fmtTime(L.t1)}.`}</span>
    </figcaption>
  </figure>`;
}

const LOG_ICON = { you: 'you', handoff: 'down', answer: 'up' };
/**
 * <WorkLog entries /> the step-by-step log of a live session, in plain words (Workspace's workLog(state)).
 * Follows the newest step unless the person scrolled up to read; announces new steps politely.
 */
export function WorkLog({ entries = [], label = 'What is happening, step by step' }) {
  const m = workLogModel(entries);
  const ref = useRef(null);
  const stick = useRef(true);
  useEffect(() => { const el = ref.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [m.entries.length]);
  const onScroll = () => { const el = ref.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; };
  return html`<section class="wl" aria-label=${label}>
    ${m.omitted ? html`<p class="faint small">${plural(m.omitted, 'earlier step')} not shown.</p>` : null}
    <ol class="wl-list" ref=${ref} onScroll=${onScroll} aria-live="polite" aria-relevant="additions">
      ${m.entries.map((e) => html`<li key=${e.id} class=${`wl-row wl-k-${e.kind}`}>
        <span class="wl-time faint num">${e.ts ? fmtTime(e.ts) : ''}</span>
        <span class=${`wl-kind is-${LOG_ICON[e.kind] || 'step'}`}>${e.kindLabel}</span>
        <span class="wl-text"><strong>${e.agentLabel}</strong> ${e.text}</span>
      </li>`)}
    </ol>
    ${m.entries.length ? null : html`<p class="muted small">Nothing has happened yet.</p>`}
  </section>`;
}

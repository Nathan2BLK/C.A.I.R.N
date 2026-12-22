// The work trace of one session: a lane for you, one for the main agent and one per agent that got work.
// Each run is a stone slab from hand-off to answer; a thin trail drops from whoever handed the work out
// and climbs back when the answer returns (rose and crossed when it came back failed, dashed while it
// has not come back). Quiet stretches are folded so the work stays readable. Hover or focus a run to
// light its trail; Enter or click selects it (the caller shows its messages). `zoomable` adds zoom on a
// passage: drag across the trace, Ctrl + wheel, the buttons, or a marker that groups close requests.
// The agents' names stay put while the time scrolls. SVG attributes only (CSP).
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { traceLayout, zoomFor, runWords, doingText, liveUsageModel, workLogModel, MAX_ZOOM } from '../lib/model-work.mjs';
import { fmtTime, fmtTokens, plural } from '../lib/format.mjs';
import { Button } from './controls.mjs';

const LABEL_W = 156;
const DRAG_FROM = 6; // px: shorter is a click

function Lanes({ L, width, line = true }) {
  return L.lanes.map((l) => html`<g class=${`wt-lane is-${l.role}`} key=${`l-${l.name}`}>
    ${line ? html`<path class="wt-lane-line" d=${`M152 ${l.y} H${width - 8}`} />` : null}
    <text class="wt-lane-label" x="0" y=${l.y + 4}>${l.label}</text>
    ${l.runs ? html`<text class="wt-lane-count" x="0" y=${l.y + 19}>${plural(l.runs, 'run')}</text>` : null}
  </g>`);
}

/**
 * Zoom of one trace: its factor, the scroller, and ways to move. `keep` holds the time that must stay
 * under the same pixel after the next layout.
 */
function useZoom(detail, zoomable, given) {
  const scroller = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState(0);
  const keep = useRef(null);
  useEffect(() => {
    const el = scroller.current;
    if (!zoomable || !el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setView(Math.floor(el.clientWidth)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [zoomable, detail === null]);
  const base = zoomable && view ? Math.max(720, view) : given;
  const L = traceLayout(detail, { width: base * zoom });
  useLayoutEffect(() => {
    const k = keep.current; const el = scroller.current;
    keep.current = null;
    if (k && el && !L.empty) el.scrollLeft = Math.max(0, L.xAt(k.t) - k.px);
  }, [zoom]);
  // Zoom by a factor, the time at `px` (from the scroller's left) staying there.
  const by = (factor, px = (view + LABEL_W) / 2) => {
    const el = scroller.current;
    const next = Math.min(MAX_ZOOM, Math.max(1, Math.round(zoom * factor * 100) / 100));
    if (!el || next === zoom) return;
    keep.current = { t: L.timeAt(el.scrollLeft + px), px };
    setZoom(next);
  };
  const to = ({ from, to: end }) => {
    const el = scroller.current;
    if (!el) return;
    const next = zoomFor(detail, { from, to: end, width: base, view });
    // Centre the passage in what the names leave free.
    const X = traceLayout(detail, { width: base * next });
    const px = Math.max(LABEL_W + 8, LABEL_W + (view - LABEL_W - (X.xAt(end) - X.xAt(from))) / 2);
    if (next === zoom) el.scrollLeft = Math.max(0, L.xAt(from) - px);
    else { keep.current = { t: from, px }; setZoom(next); }
  };
  return { L, zoom, scroller, by, to, fit: () => setZoom(1) };
}

/**
 * <WorkTrace detail selected onSelect(n) highlight? zoomable? turn? onTurn(i)? focusOn? /> where detail is the
 * data of GET /api/agents/work/session (or the Workspace's live flow); highlight is a list of run numbers to
 * light (the runs of a request); turn is the picked request and onTurn picks one; focusOn {from, to} zooms
 * there each time it changes. runMark(run, runs) and askMark(i) give the attributes of a run and of a request
 * that make them things (lib/things.mjs): a preview card and a menu.
 */
export function WorkTrace({ detail, selected = null, onSelect = () => {}, width = 960, highlight = null, zoomable = false, turn = null, onTurn = null, focusOn = null, runMark = null, askMark = null }) {
  const { L, zoom, scroller, by, to, fit } = useZoom(detail, zoomable, width);
  const [hot, setHot] = useState(null);
  const [drag, setDrag] = useState(null);
  const dragged = useRef(false);
  const act = useRef(null);
  act.current = { by };
  useEffect(() => { if (focusOn) to(focusOn); }, [focusOn]);
  useEffect(() => {
    const el = scroller.current;
    if (!zoomable || !el) return undefined;
    // Ctrl + wheel (and a touchpad pinch) zooms the trace, not the page; a plain wheel still scrolls.
    const wheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      act.current.by(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - el.getBoundingClientRect().left);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomable, L.empty]);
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
  const xOf = (e) => e.clientX - e.currentTarget.getBoundingClientRect().left;
  const pointer = zoomable ? {
    onPointerDown: (e) => {
      dragged.current = false;
      if (e.button === 0 && e.pointerType !== 'touch') setDrag({ x0: xOf(e), x1: xOf(e) });
    },
    onPointerMove: (e) => {
      if (!drag) return;
      if (!e.buttons) { setDrag(null); return; }
      const x1 = xOf(e);
      if (!dragged.current && Math.abs(x1 - drag.x0) < DRAG_FROM) return;
      // Captured only once it is a drag, so a plain click still reaches the run or request under it.
      if (!dragged.current) { dragged.current = true; e.currentTarget.setPointerCapture(e.pointerId); }
      setDrag({ ...drag, x1 });
    },
    onPointerUp: () => {
      if (drag && dragged.current) to({ from: L.timeAt(Math.min(drag.x0, drag.x1)), to: L.timeAt(Math.max(drag.x0, drag.x1)) });
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
    onClickCapture: (e) => { if (dragged.current) { dragged.current = false; e.stopPropagation(); } },
  } : {};
  const zoomKeys = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') by(1.6);
    else if (e.key === '-') by(1 / 1.6);
    else if (e.key === '0') fit();
    else return;
    e.preventDefault();
  };
  const pick = (g) => (g.asks.length > 1 && zoomable ? to({ from: Date.parse(g.asks[0].ts) - 15000, to: Date.parse(g.asks.at(-1).ts) + 15000 }) : onTurn && onTurn(g.asks[0].i));
  const enter = (g) => (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(g); } };
  const zoomed = zoomable && zoom > 1;
  return html`<figure class=${`wt ${focus !== null || lightSet ? 'has-focus' : ''} ${L.busy ? 'is-busy' : ''} ${L.live ? 'is-live' : ''} ${zoomable ? 'is-zoomable' : ''}`} onKeyDown=${zoomable ? zoomKeys : undefined}>
    ${L.live ? html`<div class="wt-live" role="status" aria-live="polite">
      <span class="wt-live-dot" aria-hidden="true"></span>
      <span class="wt-live-word">${running.length ? `${plural(running.length, 'agent')} at work` : L.now.leadCurrent ? 'The main agent is working' : 'Waiting'}</span>
      ${usage && usage.tokens !== null ? html`<span class="wt-live-fig"><span class="num">${fmtTokens(usage.tokens)}</span> tokens</span>` : null}
      ${usage && usage.costUsd !== null ? html`<span class="wt-live-fig"><span class="num">$${usage.costUsd.toFixed(2)}</span> so far</span>` : null}
      ${usage && usage.context !== null ? html`<span class=${`wt-live-ctx is-${usage.contextTone}`} title=${usage.contextWord}>
        <span class="wt-live-ctx-bar" aria-hidden="true"><span class="wt-live-ctx-fill" data-pct=${String(Math.round(usage.context * 20) * 5)}></span></span>${usage.contextWord}</span>` : null}
    </div>` : null}
    ${zoomable ? html`<div class="wt-tools">
      <span class="faint small">Drag across a passage to zoom on it (or Ctrl + scroll). Click a run or one of your requests to read it.</span>
      <span class="wt-tools-buttons">
        <${Button} size="sm" onClick=${() => by(1 / 1.6)} disabled=${zoom <= 1} aria-label="Zoom out">−</${Button}>
        <${Button} size="sm" onClick=${() => by(1.6)} disabled=${zoom >= MAX_ZOOM} aria-label="Zoom in">+</${Button}>
        <${Button} size="sm" onClick=${fit} disabled=${zoom === 1}>Whole session</${Button}>
      </span>
    </div>` : null}
    <div class="wt-frame">
    <div class="wt-scroll" ref=${scroller}>
      <svg class=${`wt-svg ${drag && dragged.current ? 'is-dragging' : ''}`} viewBox=${`0 0 ${L.width} ${L.height}`} width=${L.width} height=${L.height} role="group" aria-labelledby="wt-title wt-desc" ...${pointer}>
        <title id="wt-title">Who worked when in this session</title>
        <desc id="wt-desc">${desc}</desc>
        ${L.ticks.map((t) => html`<g class="wt-tick" key=${`t${t.x}`}>
          <path class="wt-tick-line" d=${`M${t.x} 18 V${L.height - 4}`} />
          ${t.label ? html`<text class=${`wt-tick-label ${t.atEnd ? 'is-end' : ''}`} x=${t.atEnd ? t.x - 4 : t.x + 4} y="14">${fmtTime(t.ts)}</text>` : null}
        </g>`)}
        ${L.folds.map((f) => html`<g class="wt-fold" key=${`f${f.x}`} aria-hidden="true">
          <title>${`${f.text} of quiet time`}</title>
          <path class="wt-fold-zig" d=${`M${f.x - 4} 22 l8 6 l-8 6 l8 6`} />
          <path class="wt-fold-line" d=${`M${f.x} 44 V${L.height - 4}`} />
          ${f.row >= 0 ? html`<text class="wt-fold-label" x=${f.x - 9} y=${30 + f.row * 13}>${f.text}</text>` : null}
        </g>`)}
        <${Lanes} L=${L} width=${L.width} />
        ${L.asks.map((a) => html`<path class=${`wt-ask-link ${turn === a.i ? 'is-hot' : ''}`} key=${`a${a.i}`} d=${a.d} />`)}
        ${(L.leadBars || []).map((b) => html`<rect class=${`wt-lead-bar ${turn === b.i ? 'is-selected' : ''} ${onTurn ? 'is-pickable' : ''}`} key=${`b${b.i}`} x=${b.x0} y=${b.y - 4} width=${b.x1 - b.x0} height="8" rx="2" onClick=${onTurn ? () => onTurn(b.i) : undefined} />`)}
        ${L.askGroups.map((g) => {
          const many = g.asks.length > 1; const first = g.asks[0]; const y = L.lanes[0].y;
          const can = onTurn || (many && zoomable);
          const words = many ? `${plural(g.asks.length, 'request')} from ${fmtTime(first.ts)} to ${fmtTime(g.asks.at(-1).ts)}${zoomable ? ': zoom on them' : ''}` : `${first.origin === 'user' ? 'Your request' : 'Request'} ${first.i + 1}, ${fmtTime(first.ts)}`;
          const w = many ? Math.max(18, g.x1 - g.x0 + 10) : 10;
          return html`<g class=${`wt-ask is-${first.origin} ${many ? 'is-many' : ''} ${g.asks.some((a) => a.i === turn) ? 'is-selected' : ''}`} key=${`g${first.i}`}
              tabindex=${can ? '0' : undefined} role=${can ? 'button' : undefined} aria-label=${words} onClick=${can ? () => pick(g) : undefined} onKeyDown=${can ? enter(g) : undefined} ...${askMark && !many ? askMark(first.i) : {}}>
            ${askMark && !many ? null : html`<title>${words}</title>`}
            ${can ? html`<rect class="wt-hit" x=${g.x - Math.max(w, 18) / 2} y=${y - 12} width=${Math.max(w, 18)} height="24" />` : null}
            <rect class="wt-ask-mark" x=${g.x - w / 2} y=${y - (many ? 8 : 5)} width=${w} height=${many ? 16 : 10} rx=${many ? 3 : 0} />
            ${many ? html`<text class="wt-ask-n" x=${g.x} y=${y + 4}>${g.asks.length}</text>` : null}
          </g>`;
        })}
        ${L.links.map((k) => html`<path key=${`${k.kind}${k.n}`} class=${`wt-link is-${k.kind} ${isHot(k.n) ? 'is-hot' : ''}`} d=${k.d} />`)}
        ${runs.map((r, i) => html`<g key=${`r${r.n}`} class=${`wt-run ${r.ok === false ? 'is-failed' : ''} ${r.open ? 'is-open' : ''} ${r.running ? 'is-running' : ''} ${r.nested ? 'is-nested' : ''} ${isHot(r.n) ? 'is-hot' : ''} ${selected === r.n ? 'is-selected' : ''}`}
            tabindex="0" role="button" aria-pressed=${selected === r.n ? 'true' : 'false'} aria-label=${`Hand-off ${r.n}: ${runWords(r)} Show its messages`}
            onClick=${() => onSelect(r.n)} onDblClick=${zoomable ? () => to({ from: Date.parse(r.ts) - 15000, to: (Date.parse(r.doneTs || '') || Date.parse(r.ts) + (r.ms || 0)) + 15000 }) : undefined} onKeyDown=${key(r.n)} ...${lit(r.n)} ...${runMark ? runMark(r, runs) : {}}>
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
        ${drag && dragged.current ? html`<rect class="wt-brush" x=${Math.min(drag.x0, drag.x1)} y="18" width=${Math.abs(drag.x1 - drag.x0)} height=${L.height - 22} />` : null}
      </svg>
    </div>
    ${zoomed ? html`<svg class="wt-names" viewBox=${`0 0 ${LABEL_W - 4} ${L.height}`} width=${LABEL_W - 4} height=${L.height} aria-hidden="true">
      <rect class="wt-names-bg" x="0" y="0" width=${LABEL_W - 4} height=${L.height} />
      <${Lanes} L=${L} width=${L.width} line=${false} />
    </svg>` : null}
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

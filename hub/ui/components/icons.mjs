// Line icons drawn for the hub: 24px grid, 1.6 stroke, round caps. Decorative by default (aria-hidden).
import { html } from '../vendor/preact-htm.mjs';

const P = {
  home: 'M4 11.5 12 5l8 6.5M6.5 10v9h11v-9M10 19v-5h4v5',
  improve: 'M5 19 19 5M14 5h5v5M5 9.5V5h4.5M15 19h4v-4',
  brain: 'M9 4.5a3 3 0 0 0-3 3 3 3 0 0 0-1.5 5.3A3.2 3.2 0 0 0 8 18.5a2.5 2.5 0 0 0 4 .9V6a2.5 2.5 0 0 0-3-1.5ZM15 4.5a3 3 0 0 1 3 3 3 3 0 0 1 1.5 5.3 3.2 3.2 0 0 1-3.5 5.7 2.5 2.5 0 0 1-4 .9',
  team: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.5 19a5.5 5.5 0 0 1 11 0M16 11a2.5 2.5 0 1 0-.5-4.95M17.5 19H20.5a4.5 4.5 0 0 0-4-4.47',
  usage: 'M4 19h16M6.5 16v-4M10.5 16V8M14.5 16v-6M18.5 16V5',
  quality: 'M4 15a8 8 0 0 1 16 0M12 15l3.5-4.5M7.5 15h-.01M16.5 15h-.01',
  setup: 'M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  settings: 'M5 7h9M18 7h1M5 17h3M12 17h7M16 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM10 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-3.8-3.8',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5 10 17.5 19 7',
  cross: 'M7 7l10 10M17 7 7 17',
  alert: 'M12 4 2.8 19.5h18.4L12 4ZM12 10v4.5M12 17.3v.2',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5.5M12 7.8v.2',
  pin: 'M9 4h6l-1 6 3.5 3.5h-11L10 10 9 4ZM12 13.5V20',
  dot: 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  pulse: 'M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.5V12l3 2',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2ZM10 20.5a2.2 2.2 0 0 0 4 0',
  history: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v3.8h3.8M12 8v4.2l2.8 1.8',
  arrowRight: 'M5 12h14M13 6l6 6-6 6',
  arrowLeft: 'M19 12H5M11 6l-6 6 6 6',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  external: 'M14 5h5v5M19 5l-8 8M17 13.5V19H5V7h5.5',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  play: 'M8 5.5v13l10.5-6.5L8 5.5Z',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.2h-4.2',
  edit: 'M4.5 19.5h4l10-10a2.8 2.8 0 0 0-4-4l-10 10v4ZM13.5 6.5l4 4',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  chevronRight: 'M9.5 6l6 6-6 6',
  chevronDown: 'M6 9.5l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  eyeOff: 'M4 4l16 16M10 5.8a9 9 0 0 1 2-.3c6 0 9.5 6.5 9.5 6.5a15 15 0 0 1-2.6 3.4M6.6 6.9C3.9 8.6 2.5 12 2.5 12S6 18.5 12 18.5a8.7 8.7 0 0 0 4.2-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2',
  keyboard: 'M3.5 7h17v10h-17zM7 10.5h.01M10 10.5h.01M13 10.5h.01M16 10.5h.01M8 14h8',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4',
  moon: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z',
  plane: 'M10.5 20.5 12 17l-1-5-6.5 2v-1.5L11 8.5V4.8a1.2 1.2 0 0 1 2 0v3.7l6.5 4V14L13 12l-1 5 1.5 3.5L12 20l-1.5.5Z',
  note: 'M6 3.5h8.5L19 8v12.5H6zM14 3.5V8.5h5M9 13h6M9 16.5h4',
  route: 'M5.5 18.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18.5 9.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM7 15.5C9 9 13 7.5 16.5 7.5',
  layout: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
  // Control: a compass, the instrument you steer by.
  control: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM15.6 8.400l-2.100 5.100-5.100 2.100 2.100-5.100 5.100-2.100Z',
  shield: 'M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6l-7-2.5Z',
  pack: 'M4 8l8-4 8 4v8l-8 4-8-4V8ZM4 8l8 4 8-4M12 12v8',
  terminal: 'M4 5h16v14H4zM7.5 9.5l3 2.5-3 2.5M12.5 15h4',
  spark: 'M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4M7 7l1.8 1.8M15.2 15.2 17 17M7 17l1.8-1.8M15.2 8.8 17 7',
  book: 'M12 6.5C10.5 5.2 8.2 4.5 4.5 4.5v13c3.7 0 6 .7 7.5 2 1.5-1.3 3.8-2 7.5-2v-13c-3.7 0-6 .7-7.5 2ZM12 6.5v13',
  editor: 'M4 5h16v14H4zM4 9h16M9.5 12.5 7.5 14.5l2 2M14.5 12.5l2 2-2 2',
  terminalCmd: 'M6 9l3 3-3 3M11 15h5',
};

export function Icon({ name, size = 18, label, className = '' }) {
  const d = P[name] || P.dot;
  return html`<svg class=${`icon ${className}`} width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden=${label ? undefined : 'true'} role=${label ? 'img' : undefined} aria-label=${label}><path d=${d} /></svg>`;
}

// The Cairn mark: four worn slabs, flat with rounded edges, each set a little off the one below (a trail cairn
// built by hand). Drawn once with lib/stones.mjs, the same stones as the Home trail, and frozen here.
// One colour (currentColor); the capstone takes the accent through `.mark-cap`. Works down to 16 px.
export function CairnMark({ size = 28, className = '', label }) {
  return html`<svg class=${`cairn-mark ${className}`} width=${size} height=${size} viewBox="0 0 48 48" aria-hidden=${label ? undefined : 'true'} role=${label ? 'img' : undefined} aria-label=${label}>
    <g fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">
      <path d="M41 39.5 C40.9 40.3 41 41.1 40.4 41.7 C39.7 42.2 38.7 42.5 37.1 42.8 C35.6 43.1 34.3 43.3 31 43.4 C27.7 43.6 20.4 43.6 17.1 43.5 C13.9 43.4 13.2 43 11.4 42.8 C9.6 42.6 7.3 42.6 6.4 42.1 C5.5 41.6 6.1 40.6 6.2 39.7 C6.2 38.9 5.9 37.6 6.6 36.9 C7.4 36.2 8.8 35.9 10.5 35.6 C12.2 35.2 13.5 34.9 16.8 34.8 C20.2 34.7 26.9 35.1 30.4 35.2 C33.9 35.3 36.1 35.1 37.9 35.3 C39.7 35.5 40.9 36 41.4 36.7 C41.9 37.4 41.2 38.7 41 39.5Z" />
      <path d="M35.4 29.6 C35.5 30.3 36.4 31.1 35.9 31.5 C35.3 32 33.8 32.2 32.4 32.4 C31 32.5 29.6 32.5 27.3 32.6 C25 32.6 20.7 32.9 18.6 32.7 C16.5 32.6 15.6 32.2 14.4 31.9 C13.2 31.7 12.1 31.5 11.4 31.1 C10.8 30.7 10.3 30.1 10.3 29.6 C10.4 29 11 28.2 11.7 27.7 C12.4 27.3 13.3 27 14.5 26.7 C15.7 26.5 17 26.3 19.1 26.1 C21.2 26 25.1 25.9 27.4 26 C29.6 26 31 26 32.4 26.3 C33.8 26.5 35.3 26.8 35.8 27.3 C36.3 27.9 35.4 28.9 35.4 29.6Z" />
      <path d="M33.5 20.9 C33.5 21.5 32.8 22.1 32.3 22.5 C31.8 22.9 31.3 23.1 30.6 23.3 C29.8 23.5 29.2 23.7 27.7 23.8 C26.2 23.9 23.2 24 21.7 23.9 C20.2 23.9 19.4 23.7 18.7 23.5 C17.9 23.3 17.6 23.1 17.1 22.8 C16.7 22.5 16.3 22 16.3 21.5 C16.2 21 16.5 20.2 16.9 19.8 C17.3 19.3 17.7 19.1 18.4 18.8 C19.2 18.5 19.9 18.3 21.4 18.1 C22.9 17.9 25.9 17.8 27.4 17.8 C29 17.8 29.8 17.9 30.6 18.1 C31.4 18.3 31.8 18.5 32.3 19 C32.8 19.5 33.5 20.3 33.5 20.9Z" />
      <path class="mark-cap" d="M30.3 13.2 C30.3 13.6 30.1 14 29.8 14.3 C29.5 14.6 29.1 14.8 28.7 15 C28.2 15.2 27.8 15.4 26.9 15.5 C26.1 15.6 24.5 15.7 23.6 15.6 C22.7 15.6 22.1 15.5 21.6 15.4 C21.1 15.2 20.9 15 20.7 14.7 C20.5 14.4 20.5 14 20.5 13.6 C20.5 13.2 20.3 12.6 20.4 12.2 C20.6 11.9 21.1 11.6 21.6 11.4 C22.1 11.2 22.7 11 23.5 10.9 C24.3 10.9 25.8 10.8 26.7 10.8 C27.5 10.9 28.1 10.9 28.6 11.1 C29.1 11.2 29.5 11.4 29.8 11.8 C30.1 12.1 30.3 12.8 30.3 13.2Z" />
    </g>
  </svg>`;
}

// The wordmark: lowercase "cairn" lettered from Geologica (wght 600, SHRP 100), outlined, so it needs no font.
// The tittle of the i is a split capstone (`.wordmark-cap`, accent). Height sets the size; width follows.
// The wordmark's letters, split so the "ai" in c-ai-rn can be lit apart (Cairn is an AI tool).
const WORDMARK_C = 'M615.875 30.0Q455.5 30.0 329.8125 -39.9375Q204.125 -109.875 131.75 -230.8125Q59.375 -351.75 59.375 -505.0Q59.375 -620.125 102.125 -717.5Q144.875 -814.875 222.3125 -887.4375Q299.75 -960.0 403.625 -1000.0Q507.5 -1040.0 629.375 -1040.0Q705.25 -1040.0 773.75 -1025.6875Q842.25 -1011.375 904.125 -981.25V-703.0Q849.375 -746.5 782.875 -766.75Q716.375 -787.0 643.875 -787.0Q552.75 -787.0 487.125 -753.875Q421.5 -720.75 386.0625 -657.8125Q350.625 -594.875 350.625 -505.75Q350.625 -373.0 429.25 -298.0Q507.875 -223.0 644.375 -223.0Q724.625 -223.0 796.6875 -249.125Q868.75 -275.25 925.625 -322.75V-46.25Q854.5 -9.125 775.5625 10.4375Q696.625 30.0 615.875 30.0Z';
const WORDMARK_AI = 'M1382.25 30.0Q1280.375 30.0 1200.375 -9.0625Q1120.375 -48.125 1074.3125 -120.625Q1028.25 -193.125 1028.25 -293.75Q1028.25 -379.625 1071.125 -446.5Q1114.0 -513.375 1201.5 -556.9375Q1289.0 -600.5 1423.3125 -616.0625Q1557.625 -631.625 1740.5 -614.25L1744 -428Q1635.125 -445.625 1551.5625 -445.0Q1468.0 -444.375 1411.375 -428.0625Q1354.75 -411.75 1325.625 -381.375Q1296.5 -351.0 1296.5 -308.125Q1296.5 -248.75 1340.75 -217.125Q1385.0 -185.5 1460.125 -185.5Q1525.375 -185.5 1577.375 -208.8125Q1629.375 -232.125 1660.0625 -276.125Q1690.75 -320.125 1690.75 -382.5V-625.25Q1690.75 -684.125 1666.125 -728.375Q1641.5 -772.625 1588.3125 -797.3125Q1535.125 -822.0 1448.625 -822.0Q1365.875 -822.0 1280.5 -798.75Q1195.125 -775.5 1122.25 -727.0V-955.0Q1212 -1005 1309.4375 -1027.5Q1406.875 -1050.0 1498.75 -1050.0Q1641 -1050 1746.9375 -1004.9375Q1852.875 -959.875 1911.5625 -866.625Q1970.25 -773.375 1970.25 -629.0V0.0H1715.75V-111.0Q1666.25 -43.125 1579.4375 -6.5625Q1492.625 30.0 1382.25 30.0Z M2200.875 0.0V-893.0L2492.875 -1062.5V0.0Z';
const WORDMARK_RN = 'M2736.875 0.0V-893.75L3028.875 -1062.5V-884.75Q3078.0 -968.5 3154.5 -1004.875Q3231.0 -1041.25 3316.875 -1041.25Q3337.5 -1041.25 3358.5625 -1039.4375Q3379.625 -1037.625 3399.125 -1034.0V-728.25Q3366.625 -739.875 3330.875 -746.3125Q3295.125 -752.75 3259.875 -752.75Q3159.375 -752.75 3094.125 -693.6875Q3028.875 -634.625 3028.875 -525.5V0.0Z M3561.875 0.0V-893.75L3853.875 -1062.5V-896.0Q3912.375 -971.5 3991.5625 -1005.75Q4070.75 -1040.0 4157.625 -1040.0Q4299 -1040 4390.5625 -984.25Q4482.125 -928.5 4526.5 -840.5625Q4570.875 -752.625 4570.875 -656.0V0.0H4278.875V-564.5Q4278.875 -661.375 4225.1875 -717.9375Q4171.5 -774.5 4071.375 -774.5Q4006.625 -774.5 3957.6875 -746.125Q3908.75 -717.75 3881.3125 -666.625Q3853.875 -615.5 3853.875 -548.75V0.0Z';
let wordmarkCount = 0;
/** The wordmark: "c", "rn" in the text colour, "ai" and the i's stone lit with a gradient from the accent to the second series colour. */
export function Wordmark({ height = 20, className = '', label = 'Cairn' }) {
  const id = `wordmark-ai-${(wordmarkCount += 1)}`;
  return html`<svg class=${`wordmark ${className}`} height=${height} width=${Math.round((height * 4572) / 1540)} viewBox="29 -1480 4572 1540" role="img" aria-label=${label}>
    <defs><linearGradient id=${id} gradientUnits="userSpaceOnUse" x1="1028" y1="0" x2="2560" y2="0"><stop offset="0" class="wordmark-ai-from" /><stop offset="1" class="wordmark-ai-to" /></linearGradient></defs>
    <path fill="currentColor" d=${WORDMARK_C} />
    <path class="wordmark-ai" fill=${`url(#${id})`} d=${WORDMARK_AI} />
    <path fill="currentColor" d=${WORDMARK_RN} />
    <path class="wordmark-cap" transform="translate(6 -40)" fill=${`url(#${id})`} stroke=${`url(#${id})`} stroke-width="23" stroke-linejoin="round" d="M2139 -1133 L2193 -1360 L2392 -1410 L2555 -1285 L2519 -1119 Z" />
  </svg>`;
}

// Waymarks: status glyphs from painted trail blazes. The shape carries the meaning, the colour confirms it,
// and a word always follows. 16 px grid, sits on the text baseline.
//   ok = two bars ("carry on")   check = bent bar ("turn")   problem = cross ("wrong way")
//   needs = filled blaze ("needs you")   info = ring   pending = hollow bar (scheduled, not found, not yet)
const WAYMARKS = {
  ok: html`<rect x="2.5" y="3" width="11" height="4" rx="1" opacity=".4" /><rect x="2.5" y="9" width="11" height="4" rx="1" />`,
  check: html`<path d="M2 11.5h6.5V4.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round" />`,
  problem: html`<path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" />`,
  needs: html`<rect x="3" y="3" width="10" height="10" rx="1.5" />`,
  info: html`<circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="2" />`,
  pending: html`<rect x="2.8" y="6.3" width="10.4" height="3.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.6" />`,
};
export const WAYMARK_KINDS = Object.keys(WAYMARKS);

/** Tone (ok, warn, error, attention, info, neutral) -> waymark kind. */
export const TONE_WAYMARK = { ok: 'ok', warn: 'check', error: 'problem', attention: 'needs', info: 'info', neutral: 'pending', accent: 'info' };

/** <Waymark kind="ok|check|problem|needs|info|pending" | tone="ok|warn|…" size? label? /> decorative unless labelled. */
export function Waymark({ kind, tone, size = 16, label, className = '' }) {
  const k = WAYMARKS[kind] ? kind : (TONE_WAYMARK[tone] || 'info');
  return html`<svg class=${`wm wm-${k} ${className}`} width=${size} height=${size} viewBox="0 0 16 16" fill="currentColor" aria-hidden=${label ? undefined : 'true'} role=${label ? 'img' : undefined} aria-label=${label}>${WAYMARKS[k]}</svg>`;
}

// Stones: a small stacked-stone motif for empty states and loading (n of total stones placed; the rest dashed).
export const STONE_PATHS = [
  'M41 39.5 C40.9 40.3 41 41.1 40.4 41.7 C39.7 42.2 38.7 42.5 37.1 42.8 C35.6 43.1 34.3 43.3 31 43.4 C27.7 43.6 20.4 43.6 17.1 43.5 C13.9 43.4 13.2 43 11.4 42.8 C9.6 42.6 7.3 42.6 6.4 42.1 C5.5 41.6 6.1 40.6 6.2 39.7 C6.2 38.9 5.9 37.6 6.6 36.9 C7.4 36.2 8.8 35.9 10.5 35.6 C12.2 35.2 13.5 34.9 16.8 34.8 C20.2 34.7 26.9 35.1 30.4 35.2 C33.9 35.3 36.1 35.1 37.9 35.3 C39.7 35.5 40.9 36 41.4 36.7 C41.9 37.4 41.2 38.7 41 39.5Z',
  'M35.4 29.6 C35.5 30.3 36.4 31.1 35.9 31.5 C35.3 32 33.8 32.2 32.4 32.4 C31 32.5 29.6 32.5 27.3 32.6 C25 32.6 20.7 32.9 18.6 32.7 C16.5 32.6 15.6 32.2 14.4 31.9 C13.2 31.7 12.1 31.5 11.4 31.1 C10.8 30.7 10.3 30.1 10.3 29.6 C10.4 29 11 28.2 11.7 27.7 C12.4 27.3 13.3 27 14.5 26.7 C15.7 26.5 17 26.3 19.1 26.1 C21.2 26 25.1 25.9 27.4 26 C29.6 26 31 26 32.4 26.3 C33.8 26.5 35.3 26.8 35.8 27.3 C36.3 27.9 35.4 28.9 35.4 29.6Z',
  'M33.5 20.9 C33.5 21.5 32.8 22.1 32.3 22.5 C31.8 22.9 31.3 23.1 30.6 23.3 C29.8 23.5 29.2 23.7 27.7 23.8 C26.2 23.9 23.2 24 21.7 23.9 C20.2 23.9 19.4 23.7 18.7 23.5 C17.9 23.3 17.6 23.1 17.1 22.8 C16.7 22.5 16.3 22 16.3 21.5 C16.2 21 16.5 20.2 16.9 19.8 C17.3 19.3 17.7 19.1 18.4 18.8 C19.2 18.5 19.9 18.3 21.4 18.1 C22.9 17.9 25.9 17.8 27.4 17.8 C29 17.8 29.8 17.9 30.6 18.1 C31.4 18.3 31.8 18.5 32.3 19 C32.8 19.5 33.5 20.3 33.5 20.9Z',
  'M30.3 13.2 C30.3 13.6 30.1 14 29.8 14.3 C29.5 14.6 29.1 14.8 28.7 15 C28.2 15.2 27.8 15.4 26.9 15.5 C26.1 15.6 24.5 15.7 23.6 15.6 C22.7 15.6 22.1 15.5 21.6 15.4 C21.1 15.2 20.9 15 20.7 14.7 C20.5 14.4 20.5 14 20.5 13.6 C20.5 13.2 20.3 12.6 20.4 12.2 C20.6 11.9 21.1 11.6 21.6 11.4 C22.1 11.2 22.7 11 23.5 10.9 C24.3 10.9 25.8 10.8 26.7 10.8 C27.5 10.9 28.1 10.9 28.6 11.1 C29.1 11.2 29.5 11.4 29.8 11.8 C30.1 12.1 30.3 12.8 30.3 13.2Z',
];
/** <Stones placed={0..4} size? settle? /> placed stones are solid, the rest dashed outlines ("not yet"). */
export function Stones({ placed = 1, size = 48, settle = true, className = '' }) {
  return html`<svg class=${`stones ${className}`} width=${size} height=${size} viewBox="0 0 48 48" aria-hidden="true">
    <path class="stones-ground" d="M2 45.5h44" />
    ${STONE_PATHS.map((d, i) => (i < placed
      ? html`<path class=${`stone-solid ${i === placed - 1 ? 'is-top' : ''} ${settle ? 'settle-in' : ''}`} data-k=${String(i)} d=${d} />`
      : html`<path class="stone-ghost" d=${d} />`))}
  </svg>`;
}

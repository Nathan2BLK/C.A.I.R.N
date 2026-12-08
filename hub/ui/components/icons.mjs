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
  dot: 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  pulse: 'M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.5V12l3 2',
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
  shield: 'M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6l-7-2.5Z',
  pack: 'M4 8l8-4 8 4v8l-8 4-8-4V8ZM4 8l8 4 8-4M12 12v8',
  terminal: 'M4 5h16v14H4zM7.5 9.5l3 2.5-3 2.5M12.5 15h4',
  spark: 'M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4M7 7l1.8 1.8M15.2 15.2 17 17M7 17l1.8-1.8M15.2 8.8 17 7',
  book: 'M12 6.5C10.5 5.2 8.2 4.5 4.5 4.5v13c3.7 0 6 .7 7.5 2 1.5-1.3 3.8-2 7.5-2v-13c-3.7 0-6 .7-7.5 2ZM12 6.5v13',
};

export function Icon({ name, size = 18, label, className = '' }) {
  const d = P[name] || P.dot;
  return html`<svg class=${`icon ${className}`} width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden=${label ? undefined : 'true'} role=${label ? 'img' : undefined} aria-label=${label}><path d=${d} /></svg>`;
}

// The Cairn mark: three stacked stones resting on an arc horizon. Drawn for the hub; not an Example Org asset.
export function CairnMark({ size = 28, className = '' }) {
  return html`<svg class=${`cairn-mark ${className}`} width=${size} height=${size} viewBox="0 0 32 32" aria-hidden="true">
    <path d="M3 27.5c4-2.2 8.3-3.3 13-3.3s9 1.1 13 3.3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity="0.55" />
    <ellipse cx="16" cy="20.6" rx="8.2" ry="3.4" fill="currentColor" />
    <ellipse cx="15.2" cy="14.4" rx="5.9" ry="2.8" fill="currentColor" opacity="0.82" />
    <ellipse cx="16.4" cy="9.2" rx="3.7" ry="2.2" fill="currentColor" opacity="0.64" />
  </svg>`;
}

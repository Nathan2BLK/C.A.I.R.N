#!/usr/bin/env node
// README art: draws the pictures of the repository front page (README.md) in the Waymark identity (DESIGN.md),
// one file per theme so GitHub shows the one that matches the reader's light or dark mode (<picture> with
// prefers-color-scheme). Offline, no dependency: the stones come from hub/ui/lib/stones.mjs, the wordmark from
// the cairn-deck pack, the type is the hub's own Geologica and IBM Plex Mono (SIL OFL 1.1), embedded in each SVG
// so the files look the same in every browser without a network call.
//
//   node scripts/readme-art.mjs            # writes docs/readme/{banner,how-it-works,release-notes}-{dark,light}.svg
//   node scripts/readme-art.mjs --check    # exit 1 when a committed file differs from what this script draws
//
// Screenshots (docs/readme/*.png) come from `node scripts/hub-playtest.mjs --themes dark,light` (sample data).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cairn, groundShadow, seeded } from '../hub/ui/lib/stones.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs', 'readme');

const THEMES = {
  dark: {
    ground: '#151b1e', surface: '#1c2428', raised: '#232c31', sunk: '#11171a',
    text: '#e9e7e0', text2: '#bcc3c0', text3: '#9da8a4',
    line: 'rgba(233,231,224,0.10)', lineStrong: 'rgba(233,231,224,0.18)', route: 'rgba(233,231,224,0.30)',
    contour: 'rgba(233,231,224,0.07)', strata: ['#1a2226', '#1d262a'],
    accent: '#c9d66b', accentInk: '#d5e08a', accentSoft: 'rgba(201,214,107,0.14)', onAccent: '#1b2108',
    stone: '#8e9a97', stoneOld: '#5d6b6f', tarn: '#79b8cc', heather: '#c9a0c4', ochre: '#d9a066', blaze: '#ff8a4c',
  },
  light: {
    ground: '#e6eae6', surface: '#f7f8f4', raised: '#ffffff', sunk: '#dfe5df',
    text: '#172024', text2: '#3b484d', text3: '#59676b',
    line: 'rgba(23,32,36,0.12)', lineStrong: 'rgba(23,32,36,0.22)', route: 'rgba(23,32,36,0.36)',
    contour: 'rgba(23,32,36,0.08)', strata: ['#dde3dd', '#d8dfd9'],
    accent: '#4e6212', accentInk: '#45580c', accentSoft: 'rgba(78,98,18,0.10)', onAccent: '#f7f8f4',
    stone: '#7d8a86', stoneOld: '#a3ada8', tarn: '#1f6479', heather: '#7d4a77', ochre: '#8a5414', blaze: '#a63b0a',
  },
};

const b64 = (p) => readFileSync(join(root, p)).toString('base64');
const FONTS = `@font-face{font-family:'Geologica';font-weight:100 900;src:url(data:font/woff2;base64,${b64('hub/ui/fonts/geologica-latin-full-normal.woff2')}) format('woff2')}`
  + `@font-face{font-family:'Plex';font-weight:400;src:url(data:font/woff2;base64,${b64('hub/ui/fonts/ibm-plex-mono-latin-400-normal.woff2')}) format('woff2')}`;
const SANS = "Geologica,'Segoe UI',system-ui,sans-serif";
const MONO = "Plex,'Cascadia Mono',Consolas,ui-monospace,monospace";

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const r1 = (n) => Math.round(n * 10) / 10;

// The wordmark of the cairn-deck pack (outlined Geologica, the tittle of the i a split capstone): "c", "ai"
// (lit with a gradient, like the capstone: Cairn is an AI tool), "rn", then the capstone.
function wordmark() {
  const svg = readFileSync(join(root, 'packs/cairn-deck/branding/logos/wordmark.svg'), 'utf8');
  const paths = [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
  if (paths.length !== 4) throw new Error(`wordmark.svg: expected 4 paths (c, ai, rn, capstone), found ${paths.length}`);
  return { c: paths[0], ai: paths[1], rn: paths[2], cap: paths[3], box: [29, -1480, 4572, 1540] };
}

// A worn slab drawn like the hub's trail stones: body, lit face, shaded lip.
function slab(s, tint, t, { outline = 0.8 } = {}) {
  return `<path d="${s.body}" fill="${tint}" stroke="${mix(tint, '#000000', 0.32)}" stroke-width="${outline}" stroke-linejoin="round"/>`
    + `<path d="${s.face}" fill="${mix(tint, '#ffffff', 0.3)}" opacity="0.55"/>`
    + `<path d="${s.edge}" fill="${mix(tint, '#000000', 0.45)}" opacity="0.5"/>`;
}

function mix(a, b, w) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v * (1 - w) + y[i] * w).toString(16).padStart(2, '0')).join('')}`;
}

// Contour lines: wobbly closed rings around a summit, like the hub's map texture.
function contours(cx, cy, rings, step, key) {
  const rnd = seeded(key);
  const phase = Array.from({ length: 4 }, () => rnd() * Math.PI * 2);
  let d = '';
  for (let k = 1; k <= rings; k++) {
    const r = k * step;
    const pts = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const wob = 1 + 0.09 * Math.sin(3 * a + phase[0] + k * 0.3) + 0.05 * Math.sin(5 * a + phase[1]) + 0.04 * Math.sin(2 * a + phase[2] - k * 0.2);
      pts.push([cx + Math.cos(a) * r * 1.45 * wob, cy + Math.sin(a) * r * 0.82 * wob]);
    }
    d += `M${pts.map(([x, y]) => `${r1(x)} ${r1(y)}`).join(' L')}Z `;
  }
  return d.trim();
}

function banner(t) {
  const W = 1280; const H = 400;
  const wm = wordmark();
  const wmH = 118; const scale = wmH / wm.box[3];
  const wmX = 84; const wmY = 82;
  const stones = cairn('readme-banner', 5, { cx: 1000, base: 318, w: 236, h: 50 });
  const tints = [t.stoneOld, t.stone, mix(t.stone, t.tarn, 0.35), t.stone, t.accent];
  const trail = [[640, 352], [760, 340], [880, 330], [1000, 322], [1120, 318], [1280, 312]];
  const trailD = `M${trail.map(([x, y]) => `${x} ${y}`).join(' L')}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<title id="t">Cairn</title>
<desc id="d">Cairn: one AI team and one memory, in every tool you use. A cairn of five stones on a trail map, the top stone lit.</desc>
<style>${FONTS}</style>
<defs><clipPath id="frame"><rect width="${W}" height="${H}" rx="14"/></clipPath><linearGradient id="wordmark-ai" gradientUnits="userSpaceOnUse" x1="1028" y1="0" x2="2560" y2="0"><stop offset="0" stop-color="${t.accent}"/><stop offset="1" stop-color="${t.tarn}"/></linearGradient></defs>
<g clip-path="url(#frame)">
<rect width="${W}" height="${H}" fill="${t.ground}"/>
<path d="${contours(1010, 170, 9, 34, 'readme-contours')}" fill="none" stroke="${t.contour}" stroke-width="1.2"/>
<path d="${contours(300, 470, 5, 46, 'readme-contours-2')}" fill="none" stroke="${t.contour}" stroke-width="1.2"/>
<rect y="330" width="${W}" height="${H - 330}" fill="${t.strata[0]}"/>
${Array.from({ length: 9 }, (_, i) => `<line x1="0" x2="${W}" y1="${338 + i * 7}" y2="${338 + i * 7}" stroke="${t.line}" stroke-width="1"/>`).join('')}
<path d="${trailD}" fill="none" stroke="${t.route}" stroke-width="1.4" stroke-dasharray="2 6" stroke-linecap="round"/>
<path d="${groundShadow(1000, 322, 236)}" fill="${t.sunk}" opacity="0.8"/>
${stones.map((s, i) => slab(s, tints[i], t, { outline: i === stones.length - 1 ? 1.2 : 0.8 })).join('\n')}
<g transform="translate(${wmX} ${wmY}) scale(${scale}) translate(${-wm.box[0]} ${-wm.box[1]})">
<path d="${wm.c}" fill="${t.text}"/><path d="${wm.ai}" fill="url(#wordmark-ai)"/><path d="${wm.rn}" fill="${t.text}"/>
<path d="${wm.cap}" transform="translate(6 -40)" fill="url(#wordmark-ai)" stroke="url(#wordmark-ai)" stroke-width="23" stroke-linejoin="round"/>
</g>
<text x="${wmX + 4}" y="252" font-family="${SANS}" font-size="34" font-weight="600" letter-spacing="-0.6" fill="${t.text}">One AI team and one memory,</text>
<text x="${wmX + 4}" y="294" font-family="${SANS}" font-size="34" font-weight="600" letter-spacing="-0.6" fill="${t.text3}">in every tool you use.</text>
<text x="${wmX + 6}" y="370" font-family="${MONO}" font-size="15" fill="${t.text3}" letter-spacing="0.4">CLAUDE CODE · GITHUB COPILOT · VS CODE · KIRO</text>
<text x="${W - 40}" y="370" text-anchor="end" font-family="${MONO}" font-size="15" fill="${t.text3}" letter-spacing="0.4">LOCAL · OPEN SOURCE</text>
</g>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="${t.line}"/>
</svg>
`;
}

// How it works: a trail map of four waymarks (define, install, work, measure and improve) between the packs,
// Cairn, the AI tools, your brain and the Cairn app.
function howItWorks(t) {
  const W = 1280; const H = 640;
  const box = (x, y, w, h, title, lines, { accent = false, key = '', stones = 0, foot = '' } = {}) => {
    const st = stones ? cairn(key, stones, { cx: x + w - 44, base: y + 58, w: 46, h: 11 }) : [];
    const tints = [t.stoneOld, t.stone, t.stone, t.accent];
    return `<g>
<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${t.surface}" stroke="${accent ? t.accent : t.lineStrong}" stroke-width="${accent ? 1.6 : 1}"/>
${st.map((s, i) => slab(s, i === st.length - 1 ? t.accent : tints[i], t, { outline: 0.6 })).join('')}
<text x="${x + 24}" y="${y + 40}" font-family="${SANS}" font-size="21" font-weight="600" letter-spacing="-0.3" fill="${t.text}">${esc(title)}</text>
${lines.map((l, i) => `<text x="${x + 24}" y="${y + 72 + i * 23}" font-family="${SANS}" font-size="15" fill="${t.text2}">${esc(l)}</text>`).join('\n')}
${foot ? `<line x1="${x + 24}" x2="${x + w - 24}" y1="${y + h - 46}" y2="${y + h - 46}" stroke="${t.line}"/><text x="${x + 24}" y="${y + h - 20}" font-family="${MONO}" font-size="13" fill="${accent ? t.accentInk : t.text3}">${esc(foot)}</text>` : ''}
</g>`;
  };
  const chip = (x, y, w, label, sub, color) => `<g>
<rect x="${x}" y="${y}" width="${w}" height="50" rx="8" fill="${t.raised}" stroke="${t.lineStrong}"/>
<rect x="${x + 16}" y="${y + 19}" width="12" height="12" rx="3" fill="${color}"/>
<text x="${x + 40}" y="${y + 31}" font-family="${SANS}" font-size="17" font-weight="600" fill="${t.text}">${esc(label)}</text>
<text x="${x + w - 16}" y="${y + 31}" text-anchor="end" font-family="${MONO}" font-size="12" fill="${t.text3}">${esc(sub)}</text>
</g>`;
  const mark = (x, y, n) => `<g><circle cx="${x}" cy="${y}" r="15" fill="${t.accent}"/><text x="${x}" y="${y + 6}" text-anchor="middle" font-family="${SANS}" font-size="16" font-weight="700" fill="${t.onAccent}">${n}</text></g>`;
  const label = (x, y, s, anchor = 'middle') => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${MONO}" font-size="13" fill="${t.text3}">${esc(s)}</text>`;
  const route = (d, { dashed = true } = {}) => `<path d="${d}" fill="none" stroke="${t.accent}" stroke-width="2" ${dashed ? 'stroke-dasharray="6 6"' : ''} stroke-linecap="round" stroke-linejoin="round" marker-end="url(#arrow)"/>`;

  // Columns: packs (40-330), Cairn (440-800), tools (920-1240). Rows: top (60-300), bottom (380-600).
  const tools = [
    ['Claude Code', 'plugin', t.accent], ['GitHub Copilot', 'agents', t.tarn], ['VS Code', 'agent mode', t.heather], ['Kiro', 'steering', t.ochre],
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<title id="t">How Cairn works</title>
<desc id="d">1. Packs define one AI team: a coordinator, specialists, skills and rules. 2. Cairn installs that team into Claude Code, GitHub Copilot, VS Code and Kiro, in each tool's own format, with a preview, a backup and an undo. 3. In every tool the team reads and writes your brain, Markdown notes in a folder you own, through the Cairn MCP server. 4. The Cairn app reads the session logs on your computer, measures cost and quality and proposes improvements; the ones you accept go back into the packs.</desc>
<style>${FONTS}</style>
<defs>
<marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="${t.accent}"/></marker>
<clipPath id="frame"><rect width="${W}" height="${H}" rx="14"/></clipPath>
</defs>
<g clip-path="url(#frame)">
<rect width="${W}" height="${H}" fill="${t.ground}"/>
<path d="${contours(640, 330, 10, 38, 'readme-how')}" fill="none" stroke="${t.contour}" stroke-width="1.2"/>

${box(40, 60, 300, 236, 'Packs', ['One AI team, written once:', 'a coordinator and its', 'specialists, skills, rules', 'and model tiers.'], { key: 'how-packs', stones: 3, foot: 'core · dev · creative · yours' })}
${box(450, 60, 350, 236, 'Cairn', ['Writes the team into each', 'tool, in its own format.', 'Preview first, backup,', 'one-command undo.'], { accent: true, key: 'how-cairn', stones: 4, foot: '$ cairn install --apply' })}
<g>
<rect x="910" y="40" width="330" height="276" rx="10" fill="none" stroke="${t.line}" stroke-dasharray="3 5"/>
${label(1075, 30, 'YOUR AI TOOLS')}
${tools.map(([n, s, c], i) => chip(926, 56 + i * 62, 298, n, s, c)).join('\n')}
</g>
${box(910, 384, 330, 216, 'Your brain', ['Markdown notes in a folder', 'you own. Open it in', 'Obsidian, back it up with', 'git. Several brains welcome.'], { key: 'how-brain', stones: 2, foot: 'brain_search · brain_get · brain_new' })}
${box(450, 384, 350, 216, 'Cairn app', ['Your week of AI work: usage', 'and credits per tool, quality', 'checks, the team at work.', 'Local only, nothing sent.'], { key: 'how-app', stones: 3, foot: '$ cairn hub' })}

${route('M340 178 L440 178')}
${mark(390, 150, 1)}
${label(390, 212, 'define')}
${route('M800 178 L900 178')}
${mark(850, 150, 2)}
${label(850, 212, 'install')}
${route('M1075 326 L1075 374')}
${route('M1075 374 L1075 326')}
${mark(1120, 350, 3)}
${label(1150, 355, 'MCP', 'start')}
${route('M910 300 C 860 330, 820 360, 806 384')}
${label(905, 362, 'session logs', 'end')}
${route('M450 492 C 300 492, 190 420, 190 306')}
${mark(320, 470, 4)}
${label(240, 520, 'improvements', 'middle')}
${label(240, 538, 'you accept', 'middle')}
</g>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="${t.line}"/>
</svg>
`;
}

// Release notes: the header of CHANGELOG.md and of every GitHub release body. A trail climbs left to right past
// one small cairn per version, each a stone taller than the one before; the newest is lit.
function releaseNotesBanner(t) {
  const W = 1280; const H = 260;
  const wm = wordmark();
  const wmH = 54; const scale = wmH / wm.box[3];
  const wmX = 72; const wmY = 44;
  const camps = [[780, 206, 1], [880, 192, 2], [980, 176, 3], [1080, 158, 4], [1185, 138, 5]];
  const trailD = `M640 222 ${camps.map(([x, y]) => `L${x} ${y}`).join(' ')} L1280 128`;
  const piles = camps.map(([cx, base, n], i) => {
    const stones = cairn(`release-notes-${i}`, n, { cx, base, w: 58, h: 15 });
    const last = i === camps.length - 1;
    const tints = stones.map((_, k) => (last && k === stones.length - 1 ? t.accent : k % 2 ? t.stone : (last ? t.stone : t.stoneOld)));
    return `<path d="${groundShadow(cx, base, 58)}" fill="${t.sunk}" opacity="0.8"/>`
      + stones.map((st, k) => slab(st, tints[k], t, { outline: last && k === stones.length - 1 ? 1.2 : 0.8 })).join('');
  }).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<title id="t">Cairn release notes</title>
<desc id="d">Cairn release notes: why each version is worth having and what it means for your brains, packs and settings. A trail climbs past five small cairns, one per version, the newest lit.</desc>
<style>${FONTS}</style>
<defs><clipPath id="frame"><rect width="${W}" height="${H}" rx="14"/></clipPath><linearGradient id="wordmark-ai" gradientUnits="userSpaceOnUse" x1="1028" y1="0" x2="2560" y2="0"><stop offset="0" stop-color="${t.accent}"/><stop offset="1" stop-color="${t.tarn}"/></linearGradient></defs>
<g clip-path="url(#frame)">
<rect width="${W}" height="${H}" fill="${t.ground}"/>
<path d="${contours(1060, 70, 7, 30, 'release-contours')}" fill="none" stroke="${t.contour}" stroke-width="1.2"/>
<rect y="226" width="${W}" height="${H - 226}" fill="${t.strata[0]}"/>
${Array.from({ length: 5 }, (_, i) => `<line x1="0" x2="${W}" y1="${233 + i * 7}" y2="${233 + i * 7}" stroke="${t.line}" stroke-width="1"/>`).join('')}
<path d="${trailD}" fill="none" stroke="${t.route}" stroke-width="1.4" stroke-dasharray="2 6" stroke-linecap="round"/>
${piles}
<g transform="translate(${wmX} ${wmY}) scale(${scale}) translate(${-wm.box[0]} ${-wm.box[1]})">
<path d="${wm.c}" fill="${t.text}"/><path d="${wm.ai}" fill="url(#wordmark-ai)"/><path d="${wm.rn}" fill="${t.text}"/>
<path d="${wm.cap}" transform="translate(6 -40)" fill="url(#wordmark-ai)" stroke="url(#wordmark-ai)" stroke-width="23" stroke-linejoin="round"/>
</g>
<text x="${wmX + 2}" y="150" font-family="${SANS}" font-size="44" font-weight="600" letter-spacing="-1" fill="${t.text}">Release notes</text>
<text x="${wmX + 3}" y="188" font-family="${SANS}" font-size="20" fill="${t.text3}">Why each version is worth having,</text>
<text x="${wmX + 3}" y="214" font-family="${SANS}" font-size="20" fill="${t.text3}">and what it means for your brains, packs and settings.</text>
</g>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="${t.line}"/>
</svg>
`;
}

const files = {};
for (const [name, t] of Object.entries(THEMES)) {
  files[`banner-${name}.svg`] = banner(t);
  files[`how-it-works-${name}.svg`] = howItWorks(t);
  files[`release-notes-${name}.svg`] = releaseNotesBanner(t);
}

const check = process.argv.includes('--check');
let stale = 0;
if (!check) mkdirSync(out, { recursive: true });
for (const [file, svg] of Object.entries(files)) {
  const path = join(out, file);
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== svg) { stale++; console.log(`stale: docs/readme/${file}`); }
  } else {
    writeFileSync(path, svg);
    console.log(`wrote docs/readme/${file} (${Math.round(svg.length / 1024)} KB)`);
  }
}
if (check && stale) { console.log('Run node scripts/readme-art.mjs'); process.exit(1); }

// The Today brief (GET /api/brief) and "What your brain saved" (GET /api/usage/savings) as view models.
// Pure functions, no DOM (test/hub-brief-model.test.mjs). Shapes: docs/hub/API.md.
import { fmtInt, fmtTokens, plural } from './format.mjs';

/** The nine sections, in the server's order. `jobs` is accepted as an older name of `maintenance`. */
export const BRIEF_ORDER = ['setup', 'brain', 'proposals', 'audit', 'replay', 'baseline', 'usage', 'updates', 'maintenance'];

// Where each section is handled: the screen (and section) the row links to, and its short label.
export const BRIEF_ROUTE = {
  setup: { route: 'setup', id: null, short: 'Setup', where: 'Setup' },
  brain: { route: 'brain', id: null, short: 'Brain', where: 'Brain' },
  proposals: { route: 'improvements', id: null, short: 'Proposals', where: 'Improvements' },
  audit: { route: 'quality', id: null, short: 'Audit', where: 'Quality' },
  replay: { route: 'quality', id: null, short: 'Checks', where: 'Quality' },
  baseline: { route: 'quality', id: null, short: 'Baseline', where: 'Quality' },
  usage: { route: 'usage', id: null, short: 'Usage', where: 'Usage' },
  updates: { route: 'settings', id: null, short: 'Updates', where: 'Settings' },
  maintenance: { route: 'settings', id: 'background', short: 'Jobs', where: 'Background jobs' },
};

// Waymark glyph per status: ok = solid, attention = the blaze that asks for you, none = dashed (no data).
export const BRIEF_KIND = { ok: 'ok', attention: 'needs', none: 'pending' };
const WORD = { ok: 'On track', attention: 'Needs you', none: 'No data' };

/** "No data: no baseline report saved yet." -> "No baseline report saved yet." (the glyph already says "no data"). */
export function briefText(text) {
  const t = String(text || '').trim();
  const m = /^No data:\s*(.*)$/s.exec(t);
  if (!m) return t;
  const rest = m[1].trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : 'No data yet.';
}

/**
 * briefModel(data) -> null | { status, counts, day, generatedAt, rows[], attention[], headline }
 * data: GET /api/brief `data` (cairn.brief/1). rows keep the server's order (fixed places, easy to scan);
 * row: { id, title, short, status, kind, word, text, command, at, route, routeId, where }.
 * A section the server does not send is left out; an unknown one is kept, linked to Home.
 */
export function briefModel(data) {
  if (!data || !Array.isArray(data.sections)) return null;
  const rows = data.sections.filter((s) => s && s.id).map((s) => {
    const id = s.id === 'jobs' ? 'maintenance' : s.id;
    const status = BRIEF_KIND[s.status] ? s.status : 'none';
    const to = BRIEF_ROUTE[id] || { route: 'home', id: null, short: s.title || id, where: 'Home' };
    return {
      id, title: s.title || to.short, short: to.short, status, kind: BRIEF_KIND[status], word: WORD[status],
      text: briefText(s.text), command: s.command || null, at: s.at || null,
      route: to.route, routeId: to.id, where: to.where,
    };
  }).sort((a, b) => {
    const ia = BRIEF_ORDER.indexOf(a.id); const ib = BRIEF_ORDER.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const counts = { ok: 0, attention: 0, none: 0 };
  rows.forEach((r) => { counts[r.status] += 1; });
  const status = counts.attention ? 'attention' : counts.ok ? 'ok' : 'none';
  const attention = rows.filter((r) => r.status === 'attention');
  const headline = !rows.length ? 'Nothing to report yet.'
    : attention.length ? `${listShort(attention.map((r) => r.short))} ${attention.length === 1 ? 'needs' : 'need'} a look.`
      : counts.ok ? `${plural(counts.ok, 'source')} on track${counts.none ? `, ${fmtInt(counts.none)} without data yet` : ''}.`
        : 'No data yet: each line says what fills it.';
  return { status, counts, day: data.day || null, generatedAt: data.generatedAt || null, rows, attention, headline };
}

function listShort(words) {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/* ---------- What your brain saved ---------- */

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * savingsModel(data, { requestedDays }) -> { state, days, avoided, served, sources, ratio, share, questions, answered,
 *   measured, notMeasurable, notMeasurableReason, method, sourcesUnreadable, figure, line }
 * state: 'none' (no ledger), 'quiet' (no question in the window), 'unmeasured' (questions but none measurable),
 * 'ok' (an estimate). Tokens avoided are brain tokens, an estimate, never tool units: never add them to credits.
 */
export function savingsModel(data, { requestedDays = null } = {}) {
  const days = num(data && data.days) || requestedDays || 30;
  const method = (data && data.method) || 'Estimate: tokens of the full source notes minus the tokens the answers returned; not billed tokens.';
  const base = { days, method, avoided: 0, served: 0, sources: 0, ratio: null, share: null, questions: 0, answered: 0, measured: 0, notMeasurable: 0, notMeasurableReason: null, sourcesUnreadable: 0, figure: '–', line: '' };
  if (!data || data.exists === false) {
    return { ...base, state: 'none', line: 'No brain question recorded yet. Each time an agent asks the brain, Cairn notes how much it read instead of whole notes.' };
  }
  const m = data.measured || {};
  const nm = data.notMeasurable || {};
  const out = {
    ...base,
    questions: num(data.questions), answered: num(data.answered),
    measured: num(m.questions), avoided: num(m.tokensAvoided), served: num(m.tokensServed), sources: num(m.tokensOfSources),
    ratio: typeof m.ratio === 'number' && m.ratio > 0 ? m.ratio : null, sourcesUnreadable: num(m.sourcesUnreadable),
    notMeasurable: num(nm.questions), notMeasurableReason: nm.reason || null,
  };
  out.share = out.sources > 0 ? Math.max(0, Math.min(1, out.served / out.sources)) : null;
  if (out.questions === 0) return { ...out, state: 'quiet', line: `No brain question in the last ${plural(days, 'day')}.` };
  if (out.measured === 0) {
    return { ...out, state: 'unmeasured', line: `${plural(out.questions, 'brain question')}, none measurable yet: ${out.notMeasurableReason || 'their source note sizes were not recorded'}.` };
  }
  return {
    ...out, state: 'ok', figure: fmtTokens(out.avoided),
    line: `About ${fmtTokens(out.avoided)} tokens the agents did not read, over ${plural(out.measured, 'measured question')}${out.ratio ? `: answers ${fmtRatio(out.ratio)} smaller than their notes` : ''}.`,
  };
}

export const fmtRatio = (r) => (r === null || r === undefined ? '–' : `${r >= 10 ? Math.round(r) : Math.round(r * 10) / 10}×`);

/** Home's Brain cell: one short line, or null when there is nothing honest to say. */
export function savedReadout(model) {
  if (!model || model.state !== 'ok' || !model.avoided) return null;
  return `≈${fmtTokens(model.avoided)} tokens saved in ${model.days} days`;
}

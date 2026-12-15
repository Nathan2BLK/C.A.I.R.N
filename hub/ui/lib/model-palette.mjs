// Command palette logic, pure (no DOM): query modes, fuzzy matching with highlight ranges, ranking,
// recent items and the global note search view model. Used by components/palette.mjs; tested in
// test/hub-palette.test.mjs.

/**
 * Modes, from the first character of the query:
 *   plain text  jump to screens, sections, agents, skills, brains, settings and notes
 *   ">"         run an action (anything that writes shows its preview first)
 *   "?"         help: shortcuts and modes
 * In jump mode, an `in:<brain>` token keeps the note search to one brain (`in:own` = main vault).
 */
export const MODES = {
  jump: { prefix: '', label: 'Jump', placeholder: 'Jump to a screen, an agent, a brain or a note…' },
  action: { prefix: '>', label: 'Actions', placeholder: 'Run an action: check, collect, audit, theme…' },
  help: { prefix: '?', label: 'Help', placeholder: 'Filter shortcuts and modes…' },
};

export function parseQuery(raw = '') {
  const s = String(raw).replace(/^\s+/, '');
  if (s.startsWith('>')) return { mode: 'action', text: s.slice(1).trim(), brain: null };
  if (s.startsWith('?')) return { mode: 'help', text: s.slice(1).trim(), brain: null };
  let brain = null;
  const text = s.replace(/(^|\s)in:(\S*)/i, (_, lead, id) => { brain = id ? id.toLowerCase() : null; return lead; }).replace(/\s+/g, ' ').trim();
  return { mode: 'jump', text, brain };
}

const BOUNDARY = /[\s\-_./:·,(]/;
const isBoundary = (text, i) => i === 0 || BOUNDARY.test(text[i - 1]) || (/[a-z]/.test(text[i - 1]) && /[A-Z]/.test(text[i]));

// One query word against the text: best of a contiguous run (boundary first) and greedy subsequences
// started at each occurrence of the first letter. Returns { score, indices } or null.
function matchWord(text, lower, word) {
  if (!word) return { score: 0, indices: [] };
  let best = null;
  const consider = (indices) => {
    let score = 0;
    for (let k = 0; k < indices.length; k += 1) {
      const i = indices[k];
      score += 1;
      if (isBoundary(text, i)) score += 4;
      if (i === 0) score += 3;
      if (k > 0) {
        const gap = i - indices[k - 1] - 1;
        score += gap === 0 ? 3 : -Math.min(gap, 8) * 0.25;
      }
    }
    if (!best || score > best.score) best = { score, indices };
  };
  // Contiguous occurrences.
  for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + 1)) {
    consider(Array.from({ length: word.length }, (_, k) => at + k));
  }
  // Subsequences from each start of the first letter.
  for (let start = lower.indexOf(word[0]); start !== -1; start = lower.indexOf(word[0], start + 1)) {
    const indices = [start];
    let i = start + 1;
    for (let k = 1; k < word.length; k += 1) {
      // Prefer the next boundary occurrence when the letter is not right next to the previous one.
      const next = lower.indexOf(word[k], i);
      if (next === -1) { indices.length = 0; break; }
      let pick = next;
      if (next !== i) {
        for (let j = next; j !== -1; j = lower.indexOf(word[k], j + 1)) { if (isBoundary(text, j)) { pick = j; break; } }
      }
      indices.push(pick);
      i = pick + 1;
    }
    if (indices.length === word.length) consider(indices);
  }
  return best;
}

// Number of contiguous runs in sorted indices: [0, 1, 4] -> 2.
const runs = (idx) => idx.reduce((n, i, k) => n + (k === 0 || i !== idx[k - 1] + 1 ? 1 : 0), 0);

/**
 * fuzzyMatch('Run the behaviour checks', 'beh chk') -> { score, indices: [8, 9, 10, 18, 19, 23] } or null.
 * Every word of the query must match (in any order); letters of a word in order, gaps allowed.
 * Case-insensitive; word starts, runs and an early first match score higher.
 */
export function fuzzyMatch(text, query) {
  const t = String(text || '');
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { score: 0, indices: [] };
  const lower = t.toLowerCase();
  let score = 0;
  const all = new Set();
  for (const w of words) {
    const m = matchWord(t, lower, w);
    // Too scattered to mean anything ("release" in "Routines today"): no match.
    if (!m || (w.length >= 3 && (m.score < w.length * 1.4 || runs(m.indices) > Math.ceil(w.length / 3) + 1))) return null;
    score += m.score;
    m.indices.forEach((i) => all.add(i));
  }
  // Shorter texts win ties: "Usage" over "Usage records".
  score -= Math.min(t.length, 60) * 0.02;
  return { score, indices: [...all].sort((a, b) => a - b) };
}

/** Text split into [{ text, hit }] runs from sorted match indices, for <mark> rendering. */
export function highlightParts(text, indices = []) {
  const t = String(text || '');
  if (!indices.length) return [{ text: t, hit: false }];
  const hits = new Set(indices);
  const parts = [];
  for (let i = 0; i < t.length; i += 1) {
    const hit = hits.has(i);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += t[i];
    else parts.push({ text: t[i], hit });
  }
  return parts;
}

/** Excerpt split into [{ text, hit }] where any query word appears (whole-substring, case-insensitive). */
export function termParts(text, query) {
  const t = String(text || '');
  const words = String(query || '').split(/\s+/).filter((w) => w.length >= 2).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length || !t) return [{ text: t, hit: false }];
  // split() with one capture group alternates: text, match, text, match…
  return t.split(new RegExp(`(${words.join('|')})`, 'i')).map((x, i) => ({ text: x, hit: i % 2 === 1 })).filter((x) => x.text !== '');
}

/**
 * Rank palette items for a query. An item: { id, label, keywords?, group, … }. The label match gives
 * the highlight; keywords and the group only help an item be found (half weight, no highlight).
 * Returns [{ ...item, score, indices }], best first, ties keep the given order.
 */
export function rankItems(items, query, { limit = Infinity } = {}) {
  const q = String(query || '').trim();
  if (!q) return items.slice(0, limit).map((it) => ({ ...it, score: 0, indices: [] }));
  const out = [];
  items.forEach((it, order) => {
    const onLabel = fuzzyMatch(it.label, q);
    const onRest = onLabel ? null : fuzzyMatch(`${it.label} ${it.keywords || ''} ${it.group || ''}`, q);
    if (!onLabel && !onRest) return;
    out.push({ ...it, score: onLabel ? onLabel.score + 2 : onRest.score * 0.5, indices: onLabel ? onLabel.indices : [], order });
  });
  out.sort((a, b) => b.score - a.score || a.order - b.order);
  return out.slice(0, limit).map(({ order, ...it }) => it);
}

/** Group a flat ranked list into [{ group, items }] keeping first-seen group order. */
export function groupItems(items) {
  const groups = [];
  const by = new Map();
  for (const it of items) {
    if (!by.has(it.group)) { const g = { group: it.group, items: [] }; by.set(it.group, g); groups.push(g); }
    by.get(it.group).items.push(it);
  }
  return groups;
}

/* ---------- Recent items (stored by the component in localStorage) ---------- */

export const RECENT_KEY = 'cairn.palette.recent';
export const RECENT_MAX = 6;

/** Newest first, one entry per id. An entry: { id, kind: 'command' | 'note', note? }. */
export function pushRecent(list, entry, max = RECENT_MAX) {
  if (!entry || !entry.id) return list || [];
  return [entry, ...(list || []).filter((x) => x && x.id !== entry.id)].slice(0, max);
}

export function readRecent(raw) {
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list.filter((x) => x && typeof x.id === 'string').slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

/**
 * The recent items as the shortcuts sheet lists them: [{ id, label, kind }] (newest first, at most `max`).
 * A command keeps its label since this version; an older entry without one is left out rather than shown as an id.
 */
export function recentRows(list, max = 5) {
  return (Array.isArray(list) ? list : [])
    .map((x) => (x && x.kind === 'note' && x.note && x.note.title ? { id: x.id, label: String(x.note.title), kind: 'note' }
      : x && typeof x.label === 'string' && x.label.trim() ? { id: x.id, label: x.label.trim(), kind: 'command' } : null))
    .filter(Boolean)
    .slice(0, max);
}

/**
 * What the not-found screen offers to search for: the last segment of an unknown address, as words
 * ("#/notes/retry-policy" -> "retry policy"). Null when there is nothing worth searching.
 */
export function searchTermFromPath(raw) {
  const path = String(raw || '').split('?')[0];
  const segs = path.split('/').filter(Boolean);
  const last = segs.length ? segs[segs.length - 1] : '';
  const words = last.replace(/\.(md|html?)$/i, '').replace(/[-_+.]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return words.length >= 2 ? words : null;
}

/* ---------- Global note search ---------- */

const TYPE_WORD = { concept: 'Concept', decision: 'Decision', procedure: 'Procedure', gotcha: 'Gotcha', person: 'Person', project: 'Project', source: 'Source', log: 'Log' };

export const noteId = (n) => `note:${n.brain || 'own'}:${n.path}`;

/**
 * GET /api/brain/search/all envelope -> { hits, brains, skipped, hidden, filter }.
 * `brainNames` maps brain id ('own' for the main vault) to a display name (from brainsModel).
 * `only` keeps hits of one brain (`in:<id>`), matched on id or display name, case-insensitive.
 */
export function searchAllModel(env, { brainNames = {}, only = null } = {}) {
  const data = (env && env.data) || {};
  const nameOf = (id) => brainNames[id || 'own'] || (id ? id : 'Main vault');
  const want = only ? String(only).toLowerCase() : null;
  const keep = (id) => !want || (id || 'own').toLowerCase() === want || nameOf(id).toLowerCase().startsWith(want);
  const hits = (data.results || []).filter((r) => keep(r.brain)).map((r) => ({
    id: noteId(r),
    kind: 'note',
    group: 'Notes',
    label: r.title || r.path,
    title: r.title || r.path,
    path: r.path,
    summary: r.summary || '',
    type: r.type || null,
    typeLabel: TYPE_WORD[r.type] || (r.type ? r.type[0].toUpperCase() + r.type.slice(1) : null),
    brain: r.brain || null,
    brainKey: r.brain || 'own',
    brainName: nameOf(r.brain),
    active: r.activeBrain === true || (r.activeBrain === undefined && (r.brain || null) === (data.active || null)),
    classification: r.classification || null,
    updated: r.updated || null,
  }));
  const hidden = (data.brains || []).reduce((s, b) => s + (b.hidden || 0), 0);
  return {
    hits,
    brains: (data.brains || []).map((b) => ({ id: b.id || 'own', name: nameOf(b.id), hits: b.hits || 0 })),
    skipped: (data.skipped || []).map((s) => ({ id: s.id, name: nameOf(s.id), reason: s.reason || '' })),
    hidden,
    filter: want ? { id: want, matched: (data.brains || []).some((b) => keep(b.id)) } : null,
  };
}
